import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { formatAccountLine } from './tokenParser.js';

const ENC_PREFIX = 'enc:v1:';

function deriveKey(secret) {
  return crypto.createHash('sha256').update(secret).digest();
}

function encryptValue(plain) {
  if (!plain || !config.storageSecret) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(config.storageSecret), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptValue(stored) {
  if (!stored || typeof stored !== 'string' || !stored.startsWith(ENC_PREFIX)) {
    return stored || '';
  }
  if (!config.storageSecret) {
    throw new Error('STORAGE_SECRET is required to decrypt saved tokens.');
  }
  const payload = stored.slice(ENC_PREFIX.length);
  const [ivB64, tagB64, dataB64] = payload.split(':');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    deriveKey(config.storageSecret),
    Buffer.from(ivB64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function generateId(email) {
  return crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 16);
}

class MailboxStorage {
  constructor(filePath = config.dataFile) {
    this.filePath = filePath;
    this.mailboxes = new Map();
    this.loaded = false;
    this.writeQueue = Promise.resolve();
  }

  async ensureLoaded() {
    if (this.loaded) return;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed.mailboxes) ? parsed.mailboxes : [];
      for (const item of list) {
        this.mailboxes.set(item.id, {
          ...item,
          refreshToken: decryptValue(item.refreshToken),
          password: decryptValue(item.password),
        });
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error('[storage] Failed to load mailboxes file:', err.message);
      }
    }
    this.loaded = true;
  }

  async persist() {
    this.writeQueue = this.writeQueue.then(async () => {
      const dir = path.dirname(this.filePath);
      await fs.mkdir(dir, { recursive: true });

      const serialized = Array.from(this.mailboxes.values()).map((mb) => ({
        ...mb,
        refreshToken: encryptValue(mb.refreshToken),
        password: encryptValue(mb.password),
      }));

      const payload = JSON.stringify(
        {
          version: 1,
          updatedAt: new Date().toISOString(),
          mailboxes: serialized,
        },
        null,
        2,
      );

      const tmpPath = `${this.filePath}.tmp`;
      await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmpPath, this.filePath);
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
      recoveryEmail: mb.recoveryEmail || '',
      hasPassword: Boolean(mb.password),
      tokenPreview: mb.refreshToken
        ? `${mb.refreshToken.slice(0, 14)}...${mb.refreshToken.slice(-6)}`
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

  async list() {
    await this.ensureLoaded();
    return Array.from(this.mailboxes.values())
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((mb) => this.sanitize(mb));
  }

  async getById(id) {
    await this.ensureLoaded();
    return this.mailboxes.get(id) || null;
  }

  async getByEmail(email) {
    await this.ensureLoaded();
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return null;
    const id = generateId(clean);
    if (this.mailboxes.has(id)) {
      return this.mailboxes.get(id);
    }
    for (const mb of this.mailboxes.values()) {
      if (mb.email.toLowerCase() === clean) return mb;
    }
    return null;
  }

  async upsertMany(accounts) {
    await this.ensureLoaded();
    const now = new Date().toISOString();
    let created = 0;
    let updated = 0;
    const saved = [];

    for (const acc of accounts) {
      const id = generateId(acc.email);
      const existing = this.mailboxes.get(id);

      if (existing) {
        const next = {
          ...existing,
          email: acc.email,
          displayEmail: acc.displayEmail || existing.displayEmail || acc.email,
          provider: acc.provider,
          password: acc.password || existing.password || '',
          refreshToken: acc.refreshToken,
          clientId: acc.clientId || existing.clientId,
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
          email: acc.email,
          displayEmail: acc.displayEmail || acc.email,
          provider: acc.provider,
          password: acc.password || '',
          refreshToken: acc.refreshToken,
          clientId: acc.clientId,
          recoveryEmail: acc.recoveryEmail || '',
          status: 'untested',
          protocol: null,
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

  async update(id, patch) {
    await this.ensureLoaded();
    const existing = this.mailboxes.get(id);
    if (!existing) return null;

    const next = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.mailboxes.set(id, next);
    await this.persist();
    return this.sanitize(next);
  }

  async remove(id) {
    await this.ensureLoaded();
    const existed = this.mailboxes.delete(id);
    if (existed) {
      await this.persist();
    }
    return existed;
  }

  async clearAll() {
    await this.ensureLoaded();
    this.mailboxes.clear();
    await this.persist();
  }

  async exportText() {
    await this.ensureLoaded();
    return Array.from(this.mailboxes.values())
      .map((mb) => formatAccountLine(mb))
      .join('\n');
  }
}

export const storage = new MailboxStorage();
export { MailboxStorage };
