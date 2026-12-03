import express from 'express';
import { config } from '../config.js';
import { parseBulkTokens } from '../services/tokenParser.js';
import {
  storage as defaultStorage,
  normalizeTelegramIdList,
} from '../services/storage.js';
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
  isRequestAdminAuthenticated,
  setAdminSessionCookie,
  clearAdminSessionCookie,
  verifyCsrfForMutation,
} from '../middleware/auth.js';
import { createHttpRateLimiter } from '../middleware/rateLimit.js';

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

  // Public health check for Render / Docker / monitoring
  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      mode: config.appMode,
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

  // Admin auth status & login endpoints (used when ADMIN_PASSWORD is enabled on public hosting)
  router.get('/auth/status', (req, res) => {
    res.json({
      adminPasswordRequired: Boolean(config.adminPassword),
      authenticated: isRequestAdminAuthenticated(req),
    });
  });

  router.post('/auth/admin-login', importLimiter, (req, res) => {
    if (!verifyCsrfForMutation(req)) {
      return res.status(403).json({ error: 'CSRF blocked', code: 'csrf_blocked' });
    }
    if (!config.adminPassword) {
      return res.json({ ok: true, authenticated: true });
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
    res.json({ ok: true });
  });

  // Require Web/Admin authentication on all mailbox management & reading routes
  router.use(requireWebAuth);

  // List mailboxes in current authenticated scope
  router.get(
    '/mailboxes',
    asyncHandler(async (req, res) => {
      const mailboxes = await storageInstance.listByOwner(req.ownerId);
      res.json({ mailboxes });
    }),
  );

  // Lookup a saved mailbox by email ONLY within authenticated owner's scope
  router.get(
    '/mailboxes/by-email/:email',
    asyncHandler(async (req, res) => {
      const emailParam = decodeURIComponent(req.params.email || '').trim();
      const mb = await storageInstance.getByEmailForOwner(emailParam, req.ownerId);
      if (!mb) {
        return res.status(404).json({
          error: `Email "${emailParam}" chưa được import vào hệ thống.`,
        });
      }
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
      clientId: acc.clientId,
      recoveryEmail: acc.recoveryEmail,
      hasPassword: Boolean(acc.password),
      tokenPreview: `${acc.refreshToken.slice(0, 8)}...${acc.refreshToken.slice(-4)}`,
    }));
    res.json({ count: preview.length, accounts: preview, errors });
  });

  // Import token lines (supports optional grantedTelegramIds assignment on import)
  router.post(
    '/mailboxes/import',
    importLimiter,
    asyncHandler(async (req, res) => {
      const { rawText = '', grantedTelegramIds } = req.body || {};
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

      const result = await storageInstance.upsertManyForOwner(req.ownerId, accounts, {
        grantedTelegramIds,
      });
      for (const mb of result.mailboxes) {
        clearTokenCache(mb.id);
      }

      res.status(201).json({
        created: result.created,
        updated: result.updated,
        totalImported: result.mailboxes.length,
        mailboxes: result.mailboxes,
        errors,
      });
    }),
  );

  // One-step import + verify connection + load full mailbox immediately
  router.post(
    '/mailboxes/connect',
    importLimiter,
    asyncHandler(async (req, res) => {
      const { rawText = '', folder = 'all', grantedTelegramIds } = req.body || {};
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

      const saved = await storageInstance.upsertManyForOwner(req.ownerId, accounts, {
        grantedTelegramIds,
      });
      for (const mb of saved.mailboxes) {
        clearTokenCache(mb.id);
      }

      const targetId = saved.mailboxes[0].id;
      const rawMailbox = await storageInstance.getByIdForOwner(targetId, req.ownerId);

      const [folderRes, msgRes] = await Promise.all([
        fetchFolders(rawMailbox, { storageInstance }).catch(() => ({ folders: [], protocol: null })),
        fetchMessages(rawMailbox, { folder, all: true, storageInstance }),
      ]);

      const updatedMailbox = storageInstance.sanitize(
        await storageInstance.getByIdForOwner(targetId, req.ownerId),
      );
      const allMailboxes = await storageInstance.listByOwner(req.ownerId);

      res.json({
        ok: true,
        created: saved.created,
        updated: saved.updated,
        totalImported: saved.mailboxes.length,
        errors,
        connectedMailbox: updatedMailbox,
        mailboxes: allMailboxes,
        protocol: msgRes.protocol || folderRes.protocol,
        folders: folderRes.folders || [],
        messages: msgRes.messages || [],
        total: msgRes.total ?? (msgRes.messages || []).length,
        folder: msgRes.folder || folder,
      });
    }),
  );

  // Assign / update allowed Telegram User IDs for a specific mailbox
  router.patch(
    '/mailboxes/:id/permissions',
    asyncHandler(async (req, res) => {
      const rawIds = req.body?.telegramUserIds ?? req.body?.grantedTelegramIds ?? '';
      const normalized = normalizeTelegramIdList(rawIds);
      const updated = await storageInstance.setTelegramPermissions(
        req.params.id,
        req.ownerId,
        normalized,
      );
      if (!updated) {
        return res.status(404).json({ error: 'Không tìm thấy hòm thư hoặc không có quyền.' });
      }
      res.json({ ok: true, mailbox: updated });
    }),
  );

  // Check live status of owner's mailboxes
  router.post(
    '/mailboxes/check-all',
    asyncHandler(async (req, res) => {
      const { ids } = req.body || {};
      const allSanitized = await storageInstance.listByOwner(req.ownerId);
      const ownedIds = new Set(allSanitized.map((m) => m.id));
      const targetIds =
        Array.isArray(ids) && ids.length > 0
          ? ids.filter((id) => ownedIds.has(id))
          : allSanitized.map((m) => m.id);

      const results = await mapWithConcurrency(targetIds, 4, async (id) => {
        const mb = await storageInstance.getByIdForOwner(id, req.ownerId);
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
          const updated = await storageInstance.getByIdForOwner(id, req.ownerId);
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

  // Export ONLY owner's mailboxes
  router.get(
    '/mailboxes/export',
    asyncHandler(async (req, res) => {
      const content = await storageInstance.exportTextForOwner(req.ownerId);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="mailboxes-export.txt"');
      res.send(content);
    }),
  );

  // Clear ONLY owner's mailboxes
  router.delete(
    '/mailboxes',
    asyncHandler(async (req, res) => {
      const existing = await storageInstance.listByOwner(req.ownerId);
      await storageInstance.clearOwner(req.ownerId);
      for (const mb of existing) {
        clearTokenCache(mb.id);
      }
      res.json({ ok: true });
    }),
  );

  // Delete single owned mailbox
  router.delete(
    '/mailboxes/:id',
    asyncHandler(async (req, res) => {
      const removed = await storageInstance.removeForOwner(req.params.id, req.ownerId);
      if (!removed) {
        return res.status(404).json({ error: 'Không tìm thấy hòm thư hoặc không có quyền truy cập.' });
      }
      clearTokenCache(req.params.id);
      res.json({ ok: true });
    }),
  );

  async function requireOwnedMailbox(req, res) {
    const mb = await storageInstance.getByIdForOwner(req.params.id, req.ownerId);
    if (!mb) {
      res.status(404).json({ error: 'Không tìm thấy hòm thư hoặc không có quyền truy cập.' });
      return null;
    }
    return mb;
  }

  router.post(
    '/mailboxes/:id/check',
    asyncHandler(async (req, res) => {
      const mb = await requireOwnedMailbox(req, res);
      if (!mb) return;
      const result = await checkMailboxHealth(mb, { storageInstance });
      res.json(result);
    }),
  );

  router.get(
    '/mailboxes/:id/folders',
    asyncHandler(async (req, res) => {
      const mb = await requireOwnedMailbox(req, res);
      if (!mb) return;
      const data = await fetchFolders(mb, { storageInstance });
      res.json(data);
    }),
  );

  router.get(
    '/mailboxes/:id/messages',
    asyncHandler(async (req, res) => {
      const mb = await requireOwnedMailbox(req, res);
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
      const mb = await requireOwnedMailbox(req, res);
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
      const mb = await requireOwnedMailbox(req, res);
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
