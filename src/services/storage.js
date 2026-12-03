import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { detectProvider, formatAccountLine, parseTokenLine } from './tokenParser.js';
import { encryptSecret, decryptSecret } from './cryptoBox.js';
import { logger } from '../utils/logger.js';

const KV_STORE_KEY = 'outlook_mail_reader_unified_store_v3';
export const ADMIN_OWNER_ID = 'admin';

export function normalizeTelegramIdList(input) {
  if (!input) return [];
  const rawArr = Array.isArray(input)
    ? input
    : String(input).split(/[,;\s]+/);

  const seen = new Set();
  for (const item of rawArr) {
    const clean = String(item || '').trim().replace(/^@/, '');
    if (/^\d{4,20}$/.test(clean)) {
      seen.add(clean);
    }
  }
  return Array.from(seen);
}

export function generateMailboxId(ownerId, email) {
  return crypto
    .createHash('sha256')
    .update(`${ownerId}:${String(email).toLowerCase()}`)
    .digest('hex')
    .slice(0, 20);
}

function assertOwnerId(ownerId) {
  if (!ownerId || typeof ownerId !== 'string') {
    const err = new Error('Thiếu thông tin định danh người dùng (ownerId).');
    err.status = 401;
    throw err;
  }
}

/**
 * Normalize legacy ownerIds from earlier versions so 100% of previously imported
 * Website accounts remain available to Admin without re-importing.
 */
function normalizeStoredOwnerId(rawOwnerId) {
  if (!rawOwnerId || rawOwnerId === 'legacy:unclaimed') {
    return ADMIN_OWNER_ID;
  }
  return String(rawOwnerId);
}

class MailboxStorage {
  constructor({
    filePath = config.dataFile,
    secret,
    kvUrl = config.kvRestApiUrl,
    kvToken = config.kvRestApiToken,
  } = {}) {
    this.filePath = filePath;
    this.fallbackFilePath = path.join(config.fallbackTmpDir, 'mailboxes.json');
    this.secret = secret;
    this.kvUrl = kvUrl;
    this.kvToken = kvToken;
    this.mailboxes = new Map();
    this.telegramPrefs = new Map();
    this.loaded = false;
    this.writeQueue = Promise.resolve();
  }

  hasRemoteKv() {
    return Boolean(this.kvUrl && this.kvToken);
  }

  async readRawStore() {
    // 1. Prefer cloud REST KV (e.g. Upstash Redis Free Tier) when configured so data survives Render redeploys/spin-downs
    if (this.hasRemoteKv()) {
      try {
        const res = await fetch(this.kvUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.kvToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(['GET', KV_STORE_KEY]),
        });
        if (res.ok) {
          const data = await res.json();
          if (data && typeof data.result === 'string' && data.result.trim()) {
            return JSON.parse(data.result);
          }
        }
      } catch (err) {
        logger.warn('[storage] Remote KV read failed, falling back to local file:', err);
      }
    }

    // 2. Local persistent file (or OS temp fallback)
    for (const candidate of [this.filePath, this.fallbackFilePath]) {
      try {
        const raw = await fs.readFile(candidate, 'utf8');
        if (raw && raw.trim()) {
          return JSON.parse(raw);
        }
      } catch (err) {
        if (err.code !== 'ENOENT') {
          logger.error('[storage] Failed reading store file:', err);
        }
      }
    }
    return null;
  }

  async writeRawStore(payloadStr) {
    if (this.hasRemoteKv()) {
      try {
        const res = await fetch(this.kvUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.kvToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(['SET', KV_STORE_KEY, payloadStr]),
        });
        if (!res.ok) {
          logger.error(`[storage] Remote KV write returned HTTP ${res.status}`);
        }
      } catch (err) {
        logger.error('[storage] Remote KV write failed:', err);
      }
    }

    for (const targetPath of [this.filePath, this.fallbackFilePath]) {
      try {
        const dir = path.dirname(targetPath);
        await fs.mkdir(dir, { recursive: true });
        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
        await fs.writeFile(tmpPath, payloadStr, { encoding: 'utf8', mode: 0o600 });
        await fs.rename(tmpPath, targetPath);
        return;
      } catch {
        if (targetPath === this.fallbackFilePath) {
          logger.warn('[storage] Local filesystem is read-only; operating in memory/KV.');
        }
      }
    }
  }

  async ensureLoaded() {
    if (this.loaded) return;
    const parsed = await this.readRawStore();
    let migrated = false;

    if (parsed && typeof parsed === 'object') {
      const list = Array.isArray(parsed.mailboxes) ? parsed.mailboxes : [];
      for (const item of list) {
        try {
          const rawOwner = item.ownerId;
          // Migrate legacy ownerless or local single-user web records into unified 'admin' pool
          // while keeping tg:<id> customer-imported records strictly isolated!
          let ownerId = normalizeStoredOwnerId(rawOwner);
          if (
            !config.isProduction &&
            typeof ownerId === 'string' &&
            ownerId.startsWith('web:') &&
            parsed.version < 3
          ) {
            ownerId = ADMIN_OWNER_ID;
            migrated = true;
          } else if (!rawOwner || rawOwner === 'legacy:unclaimed') {
            migrated = true;
          }

          const cleanEmail = String(item.email || '').toLowerCase();
          if (!cleanEmail) continue;

          const id =
            ownerId === rawOwner && item.id
              ? item.id
              : generateMailboxId(ownerId, cleanEmail);

          const plainRefresh = decryptSecret(item.refreshToken, this.secret);
          const plainPass = decryptSecret(item.password, this.secret);

          // If both admin & legacy had the same email, keep the newest one
          const prev = this.mailboxes.get(id);
          if (prev && new Date(prev.updatedAt || 0) > new Date(item.updatedAt || 0)) {
            continue;
          }

          this.mailboxes.set(id, {
            ...item,
            id,
            ownerId,
            email: cleanEmail,
            displayEmail: item.displayEmail || item.email || cleanEmail,
            grantedTelegramIds: normalizeTelegramIdList(item.grantedTelegramIds),
            refreshToken: plainRefresh,
            password: plainPass,
          });
        } catch (err) {
          logger.error('[storage] Skipping undecryptable mailbox record:', err);
        }
      }

      if (parsed.telegramPrefs && typeof parsed.telegramPrefs === 'object') {
        for (const [uid, pref] of Object.entries(parsed.telegramPrefs)) {
          this.telegramPrefs.set(String(uid), pref);
        }
      }
    }

    this.loaded = true;

    // Persist once if legacy records were migrated or remote KV needs initial sync from disk
    if (migrated || (this.hasRemoteKv() && this.mailboxes.size > 0)) {
      await this.persist().catch(() => {});
    }
  }

  async persist() {
    this.writeQueue = this.writeQueue.then(async () => {
      const serialized = Array.from(this.mailboxes.values()).map((mb) => ({
        ...mb,
        grantedTelegramIds: normalizeTelegramIdList(mb.grantedTelegramIds),
        refreshToken: encryptSecret(mb.refreshToken, this.secret),
        password: encryptSecret(mb.password, this.secret),
      }));

      const prefsObj = Object.fromEntries(this.telegramPrefs.entries());
      const payload = JSON.stringify(
        {
          version: 3,
          updatedAt: new Date().toISOString(),
          mailboxes: serialized,
          telegramPrefs: prefsObj,
        },
        null,
        2,
      );

      await this.writeRawStore(payload);
    });

    return this.writeQueue;
  }

  sanitize(mb) {
    if (!mb) return null;
    const displayEmail = mb.displayEmail || mb.email;
    return {
      id: mb.id,
      email: mb.email,
      displayEmail,
      urlPath: `/${displayEmail}`,
      provider: mb.provider,
      clientId: mb.clientId,
      authType: mb.authType || 'token_import',
      recoveryEmail: mb.recoveryEmail || '',
      hasPassword: Boolean(mb.password),
      tokenPreview: mb.refreshToken
        ? `${mb.refreshToken.slice(0, 8)}...${mb.refreshToken.slice(-4)}`
        : '',
      grantedTelegramIds: normalizeTelegramIdList(mb.grantedTelegramIds),
      status: mb.status || 'untested',
      protocol: mb.protocol || null,
      lastError: mb.lastError || null,
      lastCheckedAt: mb.lastCheckedAt || null,
      unreadCount: mb.unreadCount ?? null,
      createdAt: mb.createdAt,
      updatedAt: mb.updatedAt,
    };
  }

  async listByOwner(ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    return Array.from(this.mailboxes.values())
      .filter((mb) => mb.ownerId === ownerId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((mb) => this.sanitize(mb));
  }

  async getRawListByOwner(ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    return Array.from(this.mailboxes.values())
      .filter((mb) => mb.ownerId === ownerId)
      .sort(
        (a, b) =>
          new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt),
      );
  }

  async getByIdForOwner(id, ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    const mb = this.mailboxes.get(id);
    if (!mb || mb.ownerId !== ownerId) {
      return null;
    }
    return mb;
  }

  /**
   * Check if a Telegram User ID is allowed to read a given mailbox:
   * 1. Customer owns the mailbox themselves (`mb.ownerId === "tg:<uid>"`), OR
   * 2. Admin imported the mailbox (`mb.ownerId === "admin"`) AND granted permission to `<uid>`, OR
   * 3. `<uid>` is listed in `ADMIN_TELEGRAM_IDS` and mailbox belongs to `"admin"`.
   */
  canTelegramUserAccess(mb, telegramUserId) {
    if (!mb || !mb.refreshToken || !telegramUserId) return false;
    const uid = String(telegramUserId).trim();
    if (!uid) return false;

    if (mb.ownerId === `tg:${uid}`) {
      return true;
    }

    if (mb.ownerId === ADMIN_OWNER_ID) {
      if (Array.isArray(mb.grantedTelegramIds) && mb.grantedTelegramIds.includes(uid)) {
        return true;
      }
      if (config.adminTelegramIds.includes(uid)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Look up a mailbox by email address for a specific Telegram User ID.
   * Prefers the customer's own self-imported copy if both exist, then Admin-granted mailbox.
   * Returns null if not found OR not authorized for this Telegram User ID.
   */
  async findAccessibleByEmailForTelegram(email, telegramUserId) {
    await this.ensureLoaded();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const uid = String(telegramUserId || '').trim();
    if (!cleanEmail || !uid) return null;

    // 1. Check customer's own self-imported scope (`tg:<uid>`)
    const selfId = generateMailboxId(`tg:${uid}`, cleanEmail);
    const selfBox = this.mailboxes.get(selfId);
    if (selfBox && this.canTelegramUserAccess(selfBox, uid)) {
      return selfBox;
    }

    // 2. Check Admin-imported scope (`admin`) with granted permission
    const adminId = generateMailboxId(ADMIN_OWNER_ID, cleanEmail);
    const adminBox = this.mailboxes.get(adminId);
    if (adminBox && this.canTelegramUserAccess(adminBox, uid)) {
      return adminBox;
    }

    // 3. Fallback scan in case of custom IDs
    for (const mb of this.mailboxes.values()) {
      if (mb.email.toLowerCase() === cleanEmail && this.canTelegramUserAccess(mb, uid)) {
        return mb;
      }
    }

    return null;
  }

  /**
   * Retrieve a mailbox by ID ONLY if accessible to the given Telegram User ID.
   */
  async getByIdForTelegram(id, telegramUserId) {
    await this.ensureLoaded();
    const mb = this.mailboxes.get(id);
    if (!mb || !this.canTelegramUserAccess(mb, telegramUserId)) {
      return null;
    }
    return mb;
  }

  async setTelegramPermissions(id, ownerId, telegramUserIds) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    const existing = this.mailboxes.get(id);
    if (!existing || existing.ownerId !== ownerId) {
      return null;
    }

    const normalized = normalizeTelegramIdList(telegramUserIds);
    const next = {
      ...existing,
      grantedTelegramIds: normalized,
      updatedAt: new Date().toISOString(),
    };
    this.mailboxes.set(id, next);
    await this.persist();
    return this.sanitize(next);
  }

  async updateInternal(id, patch) {
    await this.ensureLoaded();
    const existing = this.mailboxes.get(id);
    if (!existing) return null;

    const {
      ownerId: _ignoreOwner,
      id: _ignoreId,
      grantedTelegramIds: _ignoreGrants,
      ...safePatch
    } = patch || {};

    const next = {
      ...existing,
      ...safePatch,
      updatedAt: new Date().toISOString(),
    };
    this.mailboxes.set(id, next);
    await this.persist();
    return this.sanitize(next);
  }

  async getByEmailForOwner(email, ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return null;

    const expectedId = generateMailboxId(ownerId, clean);
    const direct = this.mailboxes.get(expectedId);
    if (direct && direct.ownerId === ownerId) {
      return direct;
    }

    for (const mb of this.mailboxes.values()) {
      if (mb.ownerId === ownerId && mb.email.toLowerCase() === clean) {
        return mb;
      }
    }
    return null;
  }

  async upsertManyForOwner(ownerId, accounts, { grantedTelegramIds } = {}) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    const now = new Date().toISOString();
    let created = 0;
    let updated = 0;
    const saved = [];
    const extraGrants = normalizeTelegramIdList(grantedTelegramIds);

    for (const acc of accounts) {
      const cleanEmail = acc.email.toLowerCase();
      const id = generateMailboxId(ownerId, cleanEmail);
      const existing = this.mailboxes.get(id);

      if (existing && existing.ownerId === ownerId) {
        const mergedGrants = normalizeTelegramIdList([
          ...(existing.grantedTelegramIds || []),
          ...extraGrants,
        ]);
        const next = {
          ...existing,
          ownerId,
          email: cleanEmail,
          displayEmail: acc.displayEmail || existing.displayEmail || cleanEmail,
          provider: acc.provider || detectProvider(cleanEmail),
          password: acc.password || existing.password || '',
          refreshToken: acc.refreshToken,
          clientId: acc.clientId || existing.clientId,
          authType: acc.authType || existing.authType || 'token_import',
          recoveryEmail: acc.recoveryEmail || existing.recoveryEmail || '',
          grantedTelegramIds: mergedGrants,
          status: 'untested',
          lastError: null,
          updatedAt: now,
        };
        this.mailboxes.set(id, next);
        saved.push(this.sanitize(next));
        updated += 1;
      } else {
        const next = {
          id,
          ownerId,
          email: cleanEmail,
          displayEmail: acc.displayEmail || cleanEmail,
          provider: acc.provider || detectProvider(cleanEmail),
          password: acc.password || '',
          refreshToken: acc.refreshToken,
          clientId: acc.clientId,
          authType: acc.authType || 'token_import',
          recoveryEmail: acc.recoveryEmail || '',
          grantedTelegramIds: extraGrants,
          status: 'untested',
          protocol: acc.protocol || null,
          lastError: null,
          lastCheckedAt: null,
          unreadCount: null,
          createdAt: now,
          updatedAt: now,
        };
        this.mailboxes.set(id, next);
        saved.push(this.sanitize(next));
        created += 1;
      }
    }

    await this.persist();
    return { created, updated, mailboxes: saved };
  }

  /**
   * Import raw multiline text for a specific Telegram customer (`ownerId = "tg:<uid>"`),
   * tracking exact `created` (thành công), `duplicates` (trùng lặp), and `failed` (thất bại) counts!
   */
  async importRawTextForCustomer(telegramUserId, rawText) {
    const uid = String(telegramUserId || '').trim();
    if (!uid) {
      throw new Error('Thiếu Telegram User ID.');
    }
    const ownerId = `tg:${uid}`;
    await this.ensureLoaded();

    const lines = String(rawText || '').split(/\r?\n/);
    const seenInBatch = new Set();
    const createdEmails = [];
    const duplicateEmails = [];
    const failedLines = [];
    const now = new Date().toISOString();

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
        continue;
      }

      const parsed = parseTokenLine(trimmed);
      if (!parsed) continue;

      if (!parsed.ok) {
        failedLines.push({
          lineNumber: i + 1,
          error: parsed.error,
        });
        continue;
      }

      const acc = parsed.account;
      const cleanEmail = acc.email.toLowerCase();
      const id = generateMailboxId(ownerId, cleanEmail);

      // Duplicate either within the pasted batch or already imported by this customer
      if (seenInBatch.has(cleanEmail) || this.mailboxes.has(id)) {
        duplicateEmails.push(acc.displayEmail || cleanEmail);
        seenInBatch.add(cleanEmail);

        // Still refresh stored token if customer pasted a newer refreshToken for their existing email
        const existing = this.mailboxes.get(id);
        if (existing && existing.ownerId === ownerId && acc.refreshToken !== existing.refreshToken) {
          this.mailboxes.set(id, {
            ...existing,
            refreshToken: acc.refreshToken,
            clientId: acc.clientId || existing.clientId,
            password: acc.password || existing.password || '',
            status: 'untested',
            lastError: null,
            updatedAt: now,
          });
        }
        continue;
      }

      seenInBatch.add(cleanEmail);
      this.mailboxes.set(id, {
        id,
        ownerId,
        email: cleanEmail,
        displayEmail: acc.displayEmail || cleanEmail,
        provider: acc.provider || detectProvider(cleanEmail),
        password: acc.password || '',
        refreshToken: acc.refreshToken,
        clientId: acc.clientId,
        authType: 'token_import',
        recoveryEmail: acc.recoveryEmail || '',
        grantedTelegramIds: [],
        status: 'untested',
        protocol: null,
        lastError: null,
        lastCheckedAt: null,
        unreadCount: null,
        createdAt: now,
        updatedAt: now,
      });
      createdEmails.push(acc.displayEmail || cleanEmail);
    }

    if (createdEmails.length > 0 || duplicateEmails.length > 0) {
      await this.persist();
    }

    return {
      createdCount: createdEmails.length,
      duplicateCount: duplicateEmails.length,
      failedCount: failedLines.length,
      createdEmails,
      duplicateEmails,
      failedLines,
    };
  }

  async saveOfficialOAuthMailbox(
    ownerId,
    { email, displayEmail, refreshToken, clientId, protocol = 'graph', replaceExisting = false },
  ) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();

    if (replaceExisting) {
      for (const [key, mb] of this.mailboxes.entries()) {
        if (mb.ownerId === ownerId && mb.email.toLowerCase() !== email.toLowerCase()) {
          this.mailboxes.delete(key);
        }
      }
    }

    const cleanEmail = email.toLowerCase();
    const id = generateMailboxId(ownerId, cleanEmail);
    const now = new Date().toISOString();
    const existing = this.mailboxes.get(id);

    const record = {
      id,
      ownerId,
      email: cleanEmail,
      displayEmail: displayEmail || email,
      provider: detectProvider(cleanEmail),
      password: '',
      refreshToken,
      clientId,
      authType: 'ms_oauth',
      recoveryEmail: '',
      grantedTelegramIds: existing?.grantedTelegramIds || [],
      status: 'live',
      protocol,
      lastError: null,
      lastCheckedAt: now,
      unreadCount: existing?.unreadCount ?? 0,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    this.mailboxes.set(id, record);
    await this.persist();
    return record;
  }

  async removeForOwner(id, ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    const existing = this.mailboxes.get(id);
    if (!existing || existing.ownerId !== ownerId) {
      return false;
    }
    this.mailboxes.delete(id);
    await this.persist();
    return true;
  }

  async clearOwner(ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    let removedCount = 0;
    for (const [id, mb] of this.mailboxes.entries()) {
      if (mb.ownerId === ownerId) {
        this.mailboxes.delete(id);
        removedCount += 1;
      }
    }
    if (removedCount > 0) {
      await this.persist();
    }
    return removedCount;
  }

  async exportTextForOwner(ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    return Array.from(this.mailboxes.values())
      .filter((mb) => mb.ownerId === ownerId)
      .map((mb) => formatAccountLine(mb))
      .join('\n');
  }

  async getTelegramPrefs(telegramUserId) {
    await this.ensureLoaded();
    return this.telegramPrefs.get(String(telegramUserId)) || null;
  }

  async setTelegramPrefs(telegramUserId, patch) {
    await this.ensureLoaded();
    const key = String(telegramUserId);
    const prev = this.telegramPrefs.get(key) || {};
    const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
    this.telegramPrefs.set(key, next);
    await this.persist();
    return next;
  }
}

export const storage = new MailboxStorage();
export { MailboxStorage };
