import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { detectProvider, formatAccountLine, parseTokenLine } from './tokenParser.js';
import { encryptSecret, decryptSecret } from './cryptoBox.js';
import { logger } from '../utils/logger.js';

const KV_STORE_KEY = 'outlook_mail_reader_unified_store_v3';
const KV_TIMEOUT_MS = 12_000;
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

function normalizeStoredOwnerId(rawOwnerId, storeVersion = 3) {
  if (!rawOwnerId || rawOwnerId === 'legacy:unclaimed') {
    return ADMIN_OWNER_ID;
  }
  const str = String(rawOwnerId);
  // Preserve all pre-v3 Website session accounts under unified 'admin' owner even when upgrading in production
  if (storeVersion < 3 && str.startsWith('web:')) {
    return ADMIN_OWNER_ID;
  }
  return str;
}

async function fetchKvCommand(kvUrl, kvToken, commandArray) {
  let lastErr = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), KV_TIMEOUT_MS);

    try {
      const res = await fetch(kvUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${kvToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(commandArray),
        signal: controller.signal,
      });

      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const detail = data?.error || `HTTP ${res.status}`;
        const httpErr = new Error(`Upstash Redis lỗi (${detail})`);
        httpErr.status = res.status;
        // Do not retry 401/403 credential errors
        if (res.status === 401 || res.status === 403) {
          throw httpErr;
        }
        lastErr = httpErr;
      } else if (data && data.error) {
        throw new Error(`Upstash Redis từ chối lệnh: ${data.error}`);
      } else if (!data || typeof data !== 'object') {
        lastErr = new Error('Phản hồi từ Upstash Redis không hợp lệ.');
      } else {
        return data;
      }
    } catch (err) {
      if (err.status === 401 || err.status === 403 || String(err.message).includes('từ chối lệnh')) {
        throw err;
      }
      lastErr =
        err.name === 'AbortError'
          ? new Error('Timeout kết nối tới Upstash Redis.')
          : err;
    } finally {
      clearTimeout(timer);
    }

    if (attempt === 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  throw lastErr || new Error('Không thể kết nối tới Upstash Redis.');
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
    this.loadingPromise = null;
    this.writeQueue = Promise.resolve();
  }

  hasRemoteKv() {
    return Boolean(this.kvUrl && this.kvToken);
  }

  async readRawStore() {
    // 1. When Upstash Redis KV is configured, it is the primary source of truth.
    // Never silently ignore a KV read error (otherwise an empty state could later overwrite Redis!).
    if (this.hasRemoteKv()) {
      const data = await fetchKvCommand(this.kvUrl, this.kvToken, ['GET', KV_STORE_KEY]);
      if (typeof data.result === 'string' && data.result.trim()) {
        return { parsed: JSON.parse(data.result), fromKv: true };
      }
      // data.result === null -> Redis key is genuinely uninitialized; check local disk once to migrate existing data up to Redis
    }

    // 2. Local persistent file (or OS temp fallback)
    for (const candidate of [this.filePath, this.fallbackFilePath]) {
      try {
        const raw = await fs.readFile(candidate, 'utf8');
        if (raw && raw.trim()) {
          return { parsed: JSON.parse(raw), fromKv: false };
        }
      } catch (err) {
        if (err.code !== 'ENOENT') {
          logger.error('[storage] Failed reading local store file:', err);
        }
      }
    }
    return { parsed: null, fromKv: false };
  }

  async writeRawStore(payloadStr) {
    // 1. If Upstash Redis is configured, write MUST succeed and return "OK", otherwise throw!
    if (this.hasRemoteKv()) {
      const data = await fetchKvCommand(this.kvUrl, this.kvToken, [
        'SET',
        KV_STORE_KEY,
        payloadStr,
      ]);
      if (data.result !== 'OK') {
        throw new Error(`Ghi dữ liệu lên Upstash Redis thất bại (result=${String(data.result)}).`);
      }
    }

    // 2. Best-effort local disk cache / primary local file storage
    let wroteLocal = false;
    let lastLocalErr = null;
    for (const targetPath of [this.filePath, this.fallbackFilePath]) {
      try {
        const dir = path.dirname(targetPath);
        await fs.mkdir(dir, { recursive: true });
        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
        await fs.writeFile(tmpPath, payloadStr, { encoding: 'utf8', mode: 0o600 });
        await fs.rename(tmpPath, targetPath);
        wroteLocal = true;
        break;
      } catch (err) {
        lastLocalErr = err;
      }
    }

    if (!wroteLocal && !this.hasRemoteKv()) {
      logger.warn(
        '[storage] Local filesystem is read-only and no Redis KV configured; changes live in memory only:',
        lastLocalErr?.message || '',
      );
    }
  }

  async ensureLoaded() {
    if (this.loaded) return;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      try {
        const { parsed, fromKv } = await this.readRawStore();
        let migrated = false;

        if (parsed && typeof parsed === 'object') {
          const storeVersion = Number(parsed.version || 1);
          const list = Array.isArray(parsed.mailboxes) ? parsed.mailboxes : [];

          for (const item of list) {
            try {
              const rawOwner = item.ownerId;
              const ownerId = normalizeStoredOwnerId(rawOwner, storeVersion);
              if (ownerId !== rawOwner) {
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

        // Sync local disk data up to Redis if Redis was initially empty, or if legacy records were migrated
        if (migrated || (this.hasRemoteKv() && !fromKv && this.mailboxes.size > 0)) {
          await this.persist().catch((err) => {
            logger.error('[storage] Initial migration persist warning:', err);
          });
        }
      } finally {
        this.loadingPromise = null;
      }
    })();

    return this.loadingPromise;
  }

  async persist() {
    const runWrite = async () => {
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
    };

    const nextOp = this.writeQueue.then(runWrite, runWrite);
    // Prevent a failed write from permanently poisoning future writes in the queue,
    // while still propagating the rejection to the current caller!
    this.writeQueue = nextOp.catch(() => {});
    return nextOp;
  }

  async persistWithRollback(mutateFn) {
    const snapshotMailboxes = new Map(this.mailboxes);
    const result = mutateFn();
    try {
      await this.persist();
      return result;
    } catch (err) {
      this.mailboxes = snapshotMailboxes;
      const wrapped = new Error(`Lưu trữ dữ liệu thất bại: ${err.message}`);
      wrapped.status = 502;
      wrapped.code = 'storage_persist_failed';
      throw wrapped;
    }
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

  canTelegramUserAccess(mb, telegramUserId) {
    if (!mb || !mb.refreshToken || !telegramUserId) return false;
    const uid = String(telegramUserId).trim();
    if (!uid) return false;

    if (mb.ownerId === `tg:${uid}`) {
      return true;
    }

    const isWebOrAdminOwned =
      mb.ownerId === ADMIN_OWNER_ID ||
      (typeof mb.ownerId === 'string' && mb.ownerId.startsWith('web:'));

    if (isWebOrAdminOwned) {
      if (Array.isArray(mb.grantedTelegramIds) && mb.grantedTelegramIds.includes(uid)) {
        return true;
      }
      if (config.adminTelegramIds.includes(uid)) {
        return true;
      }
    }

    return false;
  }

  async findAccessibleByEmailForTelegram(email, telegramUserId) {
    await this.ensureLoaded();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const uid = String(telegramUserId || '').trim();
    if (!cleanEmail || !uid) return null;

    const selfId = generateMailboxId(`tg:${uid}`, cleanEmail);
    const selfBox = this.mailboxes.get(selfId);
    if (selfBox && this.canTelegramUserAccess(selfBox, uid)) {
      return selfBox;
    }

    const adminId = generateMailboxId(ADMIN_OWNER_ID, cleanEmail);
    const adminBox = this.mailboxes.get(adminId);
    if (adminBox && this.canTelegramUserAccess(adminBox, uid)) {
      return adminBox;
    }

    for (const mb of this.mailboxes.values()) {
      if (mb.email.toLowerCase() === cleanEmail && this.canTelegramUserAccess(mb, uid)) {
        return mb;
      }
    }

    return null;
  }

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
    return this.persistWithRollback(() => {
      const next = {
        ...existing,
        grantedTelegramIds: normalized,
        updatedAt: new Date().toISOString(),
      };
      this.mailboxes.set(id, next);
      return this.sanitize(next);
    });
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
    await this.persist().catch((err) => {
      logger.warn('[storage] Background metadata persist failed:', err.message);
    });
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
    const extraGrants = normalizeTelegramIdList(grantedTelegramIds);

    return this.persistWithRollback(() => {
      let created = 0;
      let updated = 0;
      const saved = [];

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

      return { created, updated, mailboxes: saved };
    });
  }

  async importRawTextForCustomer(telegramUserId, rawText) {
    const uid = String(telegramUserId || '').trim();
    if (!uid) {
      throw new Error('Thiếu Telegram User ID.');
    }
    const ownerId = `tg:${uid}`;
    await this.ensureLoaded();

    const lines = String(rawText || '').split(/\r?\n/);
    const snapshotMailboxes = new Map(this.mailboxes);
    const seenInBatch = new Set();
    const createdEmails = [];
    const duplicateEmails = [];
    const failedLines = [];
    let mutated = false;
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

      if (seenInBatch.has(cleanEmail) || this.mailboxes.has(id)) {
        duplicateEmails.push(acc.displayEmail || cleanEmail);
        seenInBatch.add(cleanEmail);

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
          mutated = true;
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
      mutated = true;
    }

    if (mutated) {
      try {
        await this.persist();
      } catch (err) {
        this.mailboxes = snapshotMailboxes;
        const wrapped = new Error(`Lưu trữ dữ liệu thất bại: ${err.message}`);
        wrapped.status = 502;
        wrapped.code = 'storage_persist_failed';
        throw wrapped;
      }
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

    return this.persistWithRollback(() => {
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
      return record;
    });
  }

  async removeForOwner(id, ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    const existing = this.mailboxes.get(id);
    if (!existing || existing.ownerId !== ownerId) {
      return false;
    }
    return this.persistWithRollback(() => {
      this.mailboxes.delete(id);
      return true;
    });
  }

  async clearOwner(ownerId) {
    assertOwnerId(ownerId);
    await this.ensureLoaded();
    const toRemove = [];
    for (const [id, mb] of this.mailboxes.entries()) {
      if (mb.ownerId === ownerId) {
        toRemove.push(id);
      }
    }
    if (toRemove.length === 0) return 0;

    return this.persistWithRollback(() => {
      for (const id of toRemove) {
        this.mailboxes.delete(id);
      }
      return toRemove.length;
    });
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

  async setTelegramPrefs(telegramUserId, patch, { strictPersist = false } = {}) {
    await this.ensureLoaded();
    const key = String(telegramUserId);
    const prev = this.telegramPrefs.get(key) || {};
    const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
    this.telegramPrefs.set(key, next);
    if (strictPersist) {
      try {
        await this.persist();
      } catch (err) {
        this.telegramPrefs.set(key, prev);
        throw err;
      }
    } else {
      await this.persist().catch((err) => {
        logger.warn('[storage] Telegram prefs persist warning:', err.message);
      });
    }
    return next;
  }
}

export const storage = new MailboxStorage();
export { MailboxStorage };
