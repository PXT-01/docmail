import express from 'express';
import { parseBulkTokens } from '../services/tokenParser.js';
import { storage } from '../services/storage.js';
import { clearTokenCache } from '../services/oauth.js';
import {
  checkMailboxHealth,
  fetchFolders,
  fetchMessages,
  fetchMessageDetail,
  fetchAttachment,
} from '../services/mailService.js';

export const apiRouter = express.Router();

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

apiRouter.get('/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

// List all imported mailboxes (sanitized)
apiRouter.get(
  '/mailboxes',
  asyncHandler(async (_req, res) => {
    const mailboxes = await storage.list();
    res.json({ mailboxes });
  }),
);

// Lookup a saved mailbox by email address (case-insensitive) for direct URL routing: /:email
apiRouter.get(
  '/mailboxes/by-email/:email',
  asyncHandler(async (req, res) => {
    const emailParam = decodeURIComponent(req.params.email || '').trim();
    const mb = await storage.getByEmail(emailParam);
    if (!mb) {
      return res.status(404).json({
        error: `Email "${emailParam}" chưa được import vào hệ thống.`,
      });
    }
    res.json({ mailbox: storage.sanitize(mb) });
  }),
);

// Parse preview without saving
apiRouter.post('/mailboxes/preview', (req, res) => {
  const { rawText = '' } = req.body || {};
  const { accounts, errors } = parseBulkTokens(rawText);
  const preview = accounts.map((acc) => ({
    email: acc.email,
    provider: acc.provider,
    clientId: acc.clientId,
    recoveryEmail: acc.recoveryEmail,
    hasPassword: Boolean(acc.password),
    tokenPreview: `${acc.refreshToken.slice(0, 14)}...${acc.refreshToken.slice(-6)}`,
  }));
  res.json({ count: preview.length, accounts: preview, errors });
});

// Import token lines into mailboxes
apiRouter.post(
  '/mailboxes/import',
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

    const result = await storage.upsertMany(accounts);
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
apiRouter.post(
  '/mailboxes/connect',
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

    const saved = await storage.upsertMany(accounts);
    for (const mb of saved.mailboxes) {
      clearTokenCache(mb.id);
    }

    // Connect to the first imported account and load its full mailbox immediately
    const targetId = saved.mailboxes[0].id;
    const rawMailbox = await storage.getById(targetId);

    const [folderRes, msgRes] = await Promise.all([
      fetchFolders(rawMailbox).catch(() => ({ folders: [], protocol: null })),
      fetchMessages(rawMailbox, { folder, all: true }),
    ]);

    const updatedMailbox = storage.sanitize(await storage.getById(targetId));
    const allMailboxes = await storage.list();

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

// Check live status of all (or selected) mailboxes
apiRouter.post(
  '/mailboxes/check-all',
  asyncHandler(async (req, res) => {
    const { ids } = req.body || {};
    const allSanitized = await storage.list();
    const targetIds = Array.isArray(ids) && ids.length > 0 ? ids : allSanitized.map((m) => m.id);

    const results = await mapWithConcurrency(targetIds, 4, async (id) => {
      const mb = await storage.getById(id);
      if (!mb) return { id, ok: false, error: 'Not found' };
      try {
        const checked = await checkMailboxHealth(mb);
        return {
          id,
          ok: true,
          protocol: checked.protocol,
          mailbox: checked.mailbox,
        };
      } catch (err) {
        const updated = await storage.getById(id);
        return {
          id,
          ok: false,
          error: err.message,
          mailbox: storage.sanitize(updated),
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

// Export mailboxes as pipe-delimited .txt
apiRouter.get(
  '/mailboxes/export',
  asyncHandler(async (_req, res) => {
    const content = await storage.exportText();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="mailboxes-export.txt"');
    res.send(content);
  }),
);

// Clear all mailboxes
apiRouter.delete(
  '/mailboxes',
  asyncHandler(async (_req, res) => {
    await storage.clearAll();
    clearTokenCache();
    res.json({ ok: true });
  }),
);

// Delete single mailbox
apiRouter.delete(
  '/mailboxes/:id',
  asyncHandler(async (req, res) => {
    const removed = await storage.remove(req.params.id);
    clearTokenCache(req.params.id);
    if (!removed) {
      return res.status(404).json({ error: 'Không tìm thấy hòm thư.' });
    }
    res.json({ ok: true });
  }),
);

// Middleware helper to resolve mailbox
async function requireMailbox(req, res) {
  const mb = await storage.getById(req.params.id);
  if (!mb) {
    res.status(404).json({ error: 'Không tìm thấy hòm thư.' });
    return null;
  }
  return mb;
}

// Check single mailbox health & folders
apiRouter.post(
  '/mailboxes/:id/check',
  asyncHandler(async (req, res) => {
    const mb = await requireMailbox(req, res);
    if (!mb) return;

    const result = await checkMailboxHealth(mb);
    res.json(result);
  }),
);

// List folders of a mailbox
apiRouter.get(
  '/mailboxes/:id/folders',
  asyncHandler(async (req, res) => {
    const mb = await requireMailbox(req, res);
    if (!mb) return;

    const data = await fetchFolders(mb);
    res.json(data);
  }),
);

// List messages of a mailbox folder (supports ?all=true to load full mailbox)
apiRouter.get(
  '/mailboxes/:id/messages',
  asyncHandler(async (req, res) => {
    const mb = await requireMailbox(req, res);
    if (!mb) return;

    const folder = String(req.query.folder || 'inbox');
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 100);
    const search = String(req.query.search || '');
    const all = req.query.all === '1' || req.query.all === 'true';

    const data = await fetchMessages(mb, { folder, page, limit, search, all });
    res.json(data);
  }),
);

// Get full message detail
apiRouter.get(
  '/mailboxes/:id/messages/:messageId',
  asyncHandler(async (req, res) => {
    const mb = await requireMailbox(req, res);
    if (!mb) return;

    const folder = String(req.query.folder || 'inbox');
    const messageId = req.params.messageId;

    const message = await fetchMessageDetail(mb, { folder, messageId });
    res.json({ message });
  }),
);

// Download attachment
apiRouter.get(
  '/mailboxes/:id/messages/:messageId/attachments/:attachmentId',
  asyncHandler(async (req, res) => {
    const mb = await requireMailbox(req, res);
    if (!mb) return;

    const folder = String(req.query.folder || 'inbox');
    const { messageId, attachmentId } = req.params;

    const att = await fetchAttachment(mb, { folder, messageId, attachmentId });
    const safeFilename = encodeURIComponent(att.filename || 'attachment');
    res.setHeader('Content-Type', att.contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${safeFilename}`);
    res.send(att.buffer);
  }),
);
