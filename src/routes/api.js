import express from 'express';
import { config } from '../config.js';
import { parseBulkTokens } from '../services/tokenParser.js';
import { storage as defaultStorage } from '../services/storage.js';
import { clearTokenCache } from '../services/oauth.js';
import { timingSafeEqualStr } from '../services/cryptoBox.js';
import {
  checkMailboxHealth,
  fetchFolders,
  fetchMessages,
  fetchMessageDetail,
  fetchAttachment,
} from '../services/mailService.js';
import {
  requireWebAuth,
  requireAdminAuth,
  isRequestAdminAuthenticated,
  setAdminSessionCookie,
  clearAdminSessionCookie,
  getGrantedMailboxIds,
  grantMailboxIds,
  clearGrantedMailboxIds,
  verifyCsrfForMutation,
} from '../middleware/auth.js';
import { createHttpRateLimiter } from '../middleware/rateLimit.js';

const EMAIL_LOOKUP_REGEX = /^[^\s@|<>]+@[^\s@|<>]+\.[^\s@|<>]+$/i;

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function run() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => run());
  await Promise.all(runners);
  return results;
}

export function createApiRouter({ storageInstance = defaultStorage } = {}) {
  const router = express.Router();

  const apiLimiter = createHttpRateLimiter({
    windowMs: 60_000,
    max: config.apiRateLimitPerMin,
    keyPrefix: 'api',
  });

  const importLimiter = createHttpRateLimiter({
    windowMs: 60_000,
    max: config.authRateLimitPerMin,
    keyPrefix: 'api-import',
  });

  const lookupLimiter = createHttpRateLimiter({
    windowMs: 60_000,
    max: Math.min(config.authRateLimitPerMin, 20),
    keyPrefix: 'api-email-lookup',
  });

  // Public health check for Render / Docker / monitoring
  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      mode: config.appMode,
      persistentStorage: storageInstance.hasRemoteKv(),
      timestamp: new Date().toISOString(),
    });
  });

  // If running in bot-only mode, disable all web mailbox management routes
  router.use((req, res, next) => {
    if (!config.enableWeb) {
      return res.status(404).json({ error: 'Web API is disabled in bot-only mode.' });
    }
    next();
  });

  router.use(apiLimiter);

  // Admin auth status & login endpoints
  router.get('/auth/status', (req, res) => {
    res.json({
      adminPasswordConfigured: Boolean(config.adminPassword),
      authenticated: isRequestAdminAuthenticated(req),
    });
  });

  router.post('/auth/admin-login', importLimiter, (req, res) => {
    if (!verifyCsrfForMutation(req)) {
      return res.status(403).json({ error: 'CSRF blocked', code: 'csrf_blocked' });
    }
    if (!config.adminPassword) {
      return res.status(403).json({
        error: 'Chưa cấu hình ADMIN_PASSWORD trên máy chủ.',
        code: 'admin_not_configured',
      });
    }
    const password = String(req.body?.password || '').trim();
    if (!password || !timingSafeEqualStr(password, config.adminPassword)) {
      return res.status(401).json({
        error: 'Mật khẩu Admin không chính xác.',
        code: 'invalid_password',
      });
    }
    setAdminSessionCookie(req, res);
    res.json({ ok: true, authenticated: true });
  });

  router.post('/auth/logout', (req, res) => {
    if (!verifyCsrfForMutation(req)) {
      return res.status(403).json({ error: 'CSRF blocked', code: 'csrf_blocked' });
    }
    clearAdminSessionCookie(res);
    clearGrantedMailboxIds(res);
    res.json({ ok: true });
  });

  // Require signed Web session (or Admin auth) + CSRF protection on all routes below
  router.use(requireWebAuth);

  // Blank-by-default mailbox list:
  // NEVER exposes the warehouse unless Admin explicitly requests ?warehouse=1 with valid ADMIN_PASSWORD!
  router.get(
    '/mailboxes',
    asyncHandler(async (req, res) => {
      if (req.query.warehouse === '1') {
        if (!req.isAdmin) {
          return res.status(401).json({
            error: 'Cần đăng nhập mật khẩu Admin để xem toàn bộ kho dữ liệu.',
            code: 'admin_login_required',
          });
        }
        const mailboxes = await storageInstance.listAll();
        return res.json({ mailboxes, isAdminWarehouse: true });
      }
      // Blank screen by default so no visitor can scrape or see the warehouse
      res.json({ mailboxes: [] });
    }),
  );

  // Clear ONLY current browser session's unlocked mailbox grants (never deletes from database)
  router.post('/mailboxes/session-clear', (_req, res) => {
    clearGrantedMailboxIds(res);
    res.json({ ok: true });
  });

  // Exact single-email lookup (rate-limited; unlocks ONLY this 1 mailbox for the current session)
  router.get(
    '/mailboxes/by-email/:email',
    lookupLimiter,
    asyncHandler(async (req, res) => {
      const emailParam = decodeURIComponent(req.params.email || '').trim();
      if (!EMAIL_LOOKUP_REGEX.test(emailParam)) {
        return res.status(400).json({ error: 'Địa chỉ email không hợp lệ.' });
      }
      const mb = await storageInstance.findByEmail(emailParam);
      if (!mb) {
        return res.status(404).json({
          error: `Email "${emailParam}" chưa được import vào hệ thống.`,
        });
      }
      grantMailboxIds(req, res, [mb.id]);
      res.json({ mailbox: storageInstance.sanitize(mb) });
    }),
  );

  // Parse preview without saving
  router.post('/mailboxes/preview', importLimiter, (req, res) => {
    const { rawText = '' } = req.body || {};
    const { accounts, errors } = parseBulkTokens(rawText);
    const preview = accounts.map((acc) => ({
      email: acc.email,
      displayEmail: acc.displayEmail || acc.email,
      provider: acc.provider,
    }));
    res.json({ count: preview.length, accounts: preview, errors });
  });

  // Import token lines into permanent storage; returns ONLY the accounts imported in this request
  router.post(
    '/mailboxes/import',
    importLimiter,
    asyncHandler(async (req, res) => {
      const { rawText = '' } = req.body || {};
      if (!String(rawText).trim()) {
        return res.status(400).json({ error: 'Vui lòng dán ít nhất 1 dòng dữ liệu token.' });
      }

      const { accounts, errors } = parseBulkTokens(rawText);
      if (accounts.length === 0) {
        return res.status(400).json({
          error: 'Không tìm thấy dòng token hợp lệ nào.',
          errors,
        });
      }

      const result = await storageInstance.upsertMany(accounts);
      for (const mb of result.mailboxes) {
        clearTokenCache(mb.id);
      }
      grantMailboxIds(
        req,
        res,
        result.mailboxes.map((m) => m.id),
      );

      res.status(201).json({
        created: result.created,
        updated: result.updated,
        totalImported: result.mailboxes.length,
        mailboxes: result.mailboxes,
        errors,
      });
    }),
  );

  // One-step import + verify connection + load mailbox; returns ONLY newly imported accounts (never dumps warehouse!)
  router.post(
    '/mailboxes/connect',
    importLimiter,
    asyncHandler(async (req, res) => {
      const { rawText = '', folder = 'all' } = req.body || {};
      if (!String(rawText).trim()) {
        return res.status(400).json({ error: 'Vui lòng dán dữ liệu token tài khoản.' });
      }

      const { accounts, errors } = parseBulkTokens(rawText);
      if (accounts.length === 0) {
        return res.status(400).json({
          error: errors[0]?.error || 'Không tìm thấy chuỗi token hợp lệ.',
          errors,
        });
      }

      const saved = await storageInstance.upsertMany(accounts);
      for (const mb of saved.mailboxes) {
        clearTokenCache(mb.id);
      }
      grantMailboxIds(
        req,
        res,
        saved.mailboxes.map((m) => m.id),
      );

      const targetId = saved.mailboxes[0].id;
      const rawMailbox = await storageInstance.getById(targetId);

      const [folderRes, msgRes] = await Promise.all([
        fetchFolders(rawMailbox, { storageInstance }).catch(() => ({ folders: [], protocol: null })),
        fetchMessages(rawMailbox, { folder, all: true, storageInstance }),
      ]);

      const updatedMailbox = storageInstance.sanitize(
        await storageInstance.getById(targetId),
      );
      const sessionMailboxes = saved.mailboxes.map((m) =>
        m.id === updatedMailbox.id ? updatedMailbox : m,
      );

      res.json({
        ok: true,
        created: saved.created,
        updated: saved.updated,
        totalImported: saved.mailboxes.length,
        errors,
        connectedMailbox: updatedMailbox,
        mailboxes: sessionMailboxes,
        protocol: msgRes.protocol || folderRes.protocol,
        folders: folderRes.folders || [],
        messages: msgRes.messages || [],
        total: msgRes.total ?? (msgRes.messages || []).length,
        folder: msgRes.folder || folder,
      });
    }),
  );

  // ============================================================================
  // STRICT ADMIN-ONLY WAREHOUSE ENDPOINTS (Requires ADMIN_PASSWORD)
  // ============================================================================

  router.post(
    '/mailboxes/check-all',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const { ids } = req.body || {};
      const allSanitized = await storageInstance.listAll();
      const ownedIds = new Set(allSanitized.map((m) => m.id));
      const targetIds =
        Array.isArray(ids) && ids.length > 0
          ? ids.filter((id) => ownedIds.has(id))
          : allSanitized.map((m) => m.id);

      const results = await mapWithConcurrency(targetIds, 4, async (id) => {
        const mb = await storageInstance.getById(id);
        if (!mb) return { id, ok: false, error: 'Not found' };
        try {
          const checked = await checkMailboxHealth(mb, { storageInstance });
          return {
            id,
            ok: true,
            protocol: checked.protocol,
            mailbox: checked.mailbox,
          };
        } catch (err) {
          const updated = await storageInstance.getById(id);
          return {
            id,
            ok: false,
            error: err.message,
            mailbox: storageInstance.sanitize(updated),
          };
        }
      });

      res.json({
        checked: results.length,
        live: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok).length,
        results,
      });
    }),
  );

  // Export tokens (.txt) — STRICT ADMIN ONLY so nobody can ever steal tokens!
  router.get(
    '/mailboxes/export',
    requireAdminAuth,
    asyncHandler(async (_req, res) => {
      const content = await storageInstance.exportText();
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="xtmail-export.txt"');
      res.send(content);
    }),
  );

  // Wipe database — STRICT ADMIN ONLY!
  router.delete(
    '/mailboxes',
    requireAdminAuth,
    asyncHandler(async (_req, res) => {
      const existing = await storageInstance.listAll();
      await storageInstance.clearAll();
      for (const mb of existing) {
        clearTokenCache(mb.id);
      }
      res.json({ ok: true });
    }),
  );

  // Delete single mailbox from database — STRICT ADMIN ONLY!
  router.delete(
    '/mailboxes/:id',
    requireAdminAuth,
    asyncHandler(async (req, res) => {
      const removed = await storageInstance.remove(req.params.id);
      if (!removed) {
        return res.status(404).json({ error: 'Không tìm thấy hòm thư.' });
      }
      clearTokenCache(req.params.id);
      res.json({ ok: true });
    }),
  );

  // ============================================================================
  // SINGLE-MAILBOX READING ENDPOINTS (Requires session grant via email/import OR Admin)
  // ============================================================================

  async function requireGrantedMailbox(req, res) {
    const targetId = String(req.params.id || '');
    if (!req.isAdmin) {
      const granted = getGrantedMailboxIds(req);
      if (!granted.has(targetId)) {
        res.status(403).json({
          error: 'Bạn chưa mở khóa hòm thư này. Vui lòng nhập địa chỉ email hoặc import token trước.',
          code: 'mailbox_not_granted',
        });
        return null;
      }
    }

    const mb = await storageInstance.getById(targetId);
    if (!mb) {
      res.status(404).json({ error: 'Không tìm thấy hòm thư.' });
      return null;
    }
    return mb;
  }

  router.post(
    '/mailboxes/:id/check',
    asyncHandler(async (req, res) => {
      const mb = await requireGrantedMailbox(req, res);
      if (!mb) return;
      const result = await checkMailboxHealth(mb, { storageInstance });
      res.json(result);
    }),
  );

  router.get(
    '/mailboxes/:id/folders',
    asyncHandler(async (req, res) => {
      const mb = await requireGrantedMailbox(req, res);
      if (!mb) return;
      const data = await fetchFolders(mb, { storageInstance });
      res.json(data);
    }),
  );

  router.get(
    '/mailboxes/:id/messages',
    asyncHandler(async (req, res) => {
      const mb = await requireGrantedMailbox(req, res);
      if (!mb) return;

      const folder = String(req.query.folder || 'inbox');
      const page = Number(req.query.page || 1);
      const limit = Number(req.query.limit || 100);
      const search = String(req.query.search || '');
      const all = req.query.all === '1' || req.query.all === 'true';

      const data = await fetchMessages(mb, { folder, page, limit, search, all, storageInstance });
      res.json(data);
    }),
  );

  router.get(
    '/mailboxes/:id/messages/:messageId',
    asyncHandler(async (req, res) => {
      const mb = await requireGrantedMailbox(req, res);
      if (!mb) return;

      const folder = String(req.query.folder || 'inbox');
      const messageId = req.params.messageId;

      const message = await fetchMessageDetail(mb, { folder, messageId, storageInstance });
      res.json({ message });
    }),
  );

  router.get(
    '/mailboxes/:id/messages/:messageId/attachments/:attachmentId',
    asyncHandler(async (req, res) => {
      const mb = await requireGrantedMailbox(req, res);
      if (!mb) return;

      const folder = String(req.query.folder || 'inbox');
      const { messageId, attachmentId } = req.params;

      const att = await fetchAttachment(mb, { folder, messageId, attachmentId, storageInstance });
      const safeFilename = encodeURIComponent(att.filename || 'attachment');
      res.setHeader('Content-Type', att.contentType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${safeFilename}`);
      res.send(att.buffer);
    }),
  );

  return router;
}

export const apiRouter = createApiRouter();
