import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { detectProvider, formatAccountLine, parseTokenLine } from './tokenParser.js';
import { encryptSecret, decryptSecret } from './cryptoBox.js';
import { logger } from '../utils/logger.js';

const KV_STORE_KEY = 'outlook_mail_reader_unified_store_v3';
const KV_TIMEOUT_MS = 12_000;
export const UNIFIED_OWNER_ID = 'shared';
// Keep alias for backward-compatible imports
export const ADMIN_OWNER_ID = UNIFIED_OWNER_ID;

export function generateMailboxId(email) {
  return crypto
    .createHash('sha256')
    .update(String(email || '').trim().toLowerCase())
    .digest('hex')
    .slice(0, 20);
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
    if (this.hasRemoteKv()) {
      const data = await fetchKvCommand(this.kvUrl, this.kvToken, ['GET', KV_STORE_KEY]);
      if (typeof data.result === 'string' && data.result.trim()) {
        return { parsed: JSON.parse(data.result), fromKv: true };
      }
    }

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
          const list = Array.isArray(parsed.mailboxes) ? parsed.mailboxes : [];

          for (const item of list) {
            try {
              const cleanEmail = String(item.email || '').trim().toLowerCase();
              if (!cleanEmail) continue;

              const id = generateMailboxId(cleanEmail);
              if (item.id !== id || item.ownerId !== UNIFIED_OWNER_ID) {
                migrated = true;
              }

              const plainRefresh = decryptSecret(item.refreshToken, this.secret);
              const plainPass = decryptSecret(item.password, this.secret);

              const prev = this.mailboxes.get(id);
              if (prev && new Date(prev.updatedAt || 0) > new Date(item.updatedAt || 0)) {
                continue;
              }

              this.mailboxes.set(id, {
                ...item,
                id,
                ownerId: UNIFIED_OWNER_ID,
                email: cleanEmail,
                displayEmail: item.displayEmail || item.email || cleanEmail,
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
        ownerId: UNIFIED_OWNER_ID,
        refreshToken: encryptSecret(mb.refreshToken, this.secret),
        password: encryptSecret(mb.password, this.secret),
      }));

      const prefsObj = Object.fromEntries(this.telegramPrefs.entries());
      const payload = JSON.stringify(
        {
          version: 4,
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
      status: mb.status || 'untested',
      protocol: mb.protocol || null,
      lastError: mb.lastError || null,
      lastCheckedAt: mb.lastCheckedAt || null,
      unreadCount: mb.unreadCount ?? null,
      createdAt: mb.createdAt,
      updatedAt: mb.updatedAt,
    };
  }

  async listAll() {
    await this.ensureLoaded();
    return Array.from(this.mailboxes.values())
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((mb) => this.sanitize(mb));
  }

  async listByOwner() {
    return this.listAll();
  }

  async getRawListByOwner() {
    await this.ensureLoaded();
    return Array.from(this.mailboxes.values());
  }

  async saveOfficialOAuthMailbox(
    _ownerId,
    { email, displayEmail, refreshToken, clientId, protocol = 'graph' },
  ) {
    await this.ensureLoaded();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const id = generateMailboxId(cleanEmail);
    const now = new Date().toISOString();

    return this.persistWithRollback(() => {
      const existing = this.mailboxes.get(id);
      const record = {
        id,
        ownerId: UNIFIED_OWNER_ID,
        email: cleanEmail,
        displayEmail: displayEmail || cleanEmail,
        provider: detectProvider(cleanEmail),
        password: existing?.password || '',
        refreshToken,
        clientId,
        authType: 'ms_oauth',
        recoveryEmail: existing?.recoveryEmail || '',
        status: 'live',
        protocol,
        lastError: null,
        lastCheckedAt: now,
        unreadCount: existing?.unreadCount ?? null,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      this.mailboxes.set(id, record);
      return record;
    });
  }

  async getById(id) {
    await this.ensureLoaded();
    return this.mailboxes.get(id) || null;
  }

  async getByIdForOwner(id) {
    return this.getById(id);
  }

  async getByIdForTelegram(id) {
    return this.getById(id);
  }

  async findByEmail(email) {
    await this.ensureLoaded();
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) return null;

    const direct = this.mailboxes.get(generateMailboxId(cleanEmail));
    if (direct && direct.refreshToken) {
      return direct;
    }

    for (const mb of this.mailboxes.values()) {
      if (mb.email.toLowerCase() === cleanEmail && mb.refreshToken) {
        return mb;
      }
    }
    return null;
  }

  async getByEmailForOwner(email) {
    return this.findByEmail(email);
  }

  async findAccessibleByEmailForTelegram(email) {
    return this.findByEmail(email);
  }

  async updateInternal(id, patch) {
    await this.ensureLoaded();
    const existing = this.mailboxes.get(id);
    if (!existing) return null;

    const { id: _ignoreId, ownerId: _ignoreOwner, ...safePatch } = patch || {};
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

  async upsertMany(accounts) {
    await this.ensureLoaded();
    const now = new Date().toISOString();

    return this.persistWithRollback(() => {
      let created = 0;
      let updated = 0;
      const saved = [];

      for (const acc of accounts) {
        const cleanEmail = acc.email.toLowerCase();
        const id = generateMailboxId(cleanEmail);
        const existing = this.mailboxes.get(id);

        if (existing) {
          const next = {
            ...existing,
            ownerId: UNIFIED_OWNER_ID,
            email: cleanEmail,
            displayEmail: acc.displayEmail || existing.displayEmail || cleanEmail,
            provider: acc.provider || detectProvider(cleanEmail),
            password: acc.password || existing.password || '',
            refreshToken: acc.refreshToken,
            clientId: acc.clientId || existing.clientId,
            authType: acc.authType || existing.authType || 'token_import',
            recoveryEmail: acc.recoveryEmail || existing.recoveryEmail || '',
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
            ownerId: UNIFIED_OWNER_ID,
            email: cleanEmail,
            displayEmail: acc.displayEmail || cleanEmail,
            provider: acc.provider || detectProvider(cleanEmail),
            password: acc.password || '',
            refreshToken: acc.refreshToken,
            clientId: acc.clientId,
            authType: acc.authType || 'token_import',
            recoveryEmail: acc.recoveryEmail || '',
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

  async upsertManyForOwner(_ownerId, accounts) {
    return this.upsertMany(accounts);
  }

  /**
   * Import raw multiline text directly into the unified mailbox pool
   * (used by Telegram direct paste/file import AND /tg-import),
   * reporting exact created, duplicate, and failed counts.
   */
  async importRawTextUnified(rawText) {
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
      const id = generateMailboxId(cleanEmail);

      if (seenInBatch.has(cleanEmail) || this.mailboxes.has(id)) {
        duplicateEmails.push(acc.displayEmail || cleanEmail);
        seenInBatch.add(cleanEmail);

        const existing = this.mailboxes.get(id);
        if (existing && acc.refreshToken !== existing.refreshToken) {
          this.mailboxes.set(id, {
            ...existing,
            ownerId: UNIFIED_OWNER_ID,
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
        ownerId: UNIFIED_OWNER_ID,
        email: cleanEmail,
        displayEmail: acc.displayEmail || cleanEmail,
        provider: acc.provider || detectProvider(cleanEmail),
        password: acc.password || '',
        refreshToken: acc.refreshToken,
        clientId: acc.clientId,
        authType: 'token_import',
        recoveryEmail: acc.recoveryEmail || '',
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

  async importRawTextForCustomer(_telegramUserId, rawText) {
    return this.importRawTextUnified(rawText);
  }

  async remove(id) {
    await this.ensureLoaded();
    if (!this.mailboxes.has(id)) {
      return false;
    }
    return this.persistWithRollback(() => {
      this.mailboxes.delete(id);
      return true;
    });
  }

  async removeForOwner(id) {
    return this.remove(id);
  }

  async clearAll() {
    await this.ensureLoaded();
    const count = this.mailboxes.size;
    if (count === 0) return 0;
    return this.persistWithRollback(() => {
      this.mailboxes.clear();
      return count;
    });
  }

  async clearOwner() {
    return this.clearAll();
  }

  async exportText() {
    await this.ensureLoaded();
    return Array.from(this.mailboxes.values())
      .map((mb) => formatAccountLine(mb))
      .join('\n');
  }

  async exportTextForOwner() {
    return this.exportText();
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
    await this.persist().catch((err) => {
      logger.warn('[storage] Telegram prefs persist warning:', err.message);
    });
    return next;
  }
}

export const storage = new MailboxStorage();
export { MailboxStorage };
