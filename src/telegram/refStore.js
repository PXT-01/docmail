import { hmacSign } from '../services/cryptoBox.js';

const REF_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const MAX_ENTRIES = 3000;

/**
 * Per-user short reference store mapping compact IDs inside Telegram callback_data (<= 64B)
 * to mailbox IDs and full Graph/IMAP message IDs.
 * Strictly keyed by `${telegramUserId}:${ref}` so User B can NEVER resolve User A's refs.
 */
export class MessageRefStore {
  constructor() {
    this.map = new Map();
    this.mailboxRefs = new Map();
  }

  prune() {
    const now = Date.now();
    for (const [k, v] of this.map.entries()) {
      if (v.expiresAt <= now) this.map.delete(k);
    }
    for (const [k, v] of this.mailboxRefs.entries()) {
      if (v.expiresAt <= now) this.mailboxRefs.delete(k);
    }
    if (this.map.size > MAX_ENTRIES) {
      let dropped = 0;
      const toDrop = this.map.size - MAX_ENTRIES;
      for (const k of this.map.keys()) {
        this.map.delete(k);
        if (++dropped >= toDrop) break;
      }
    }
  }

  putMailbox(telegramUserId, mailboxId) {
    this.prune();
    const uid = String(telegramUserId);
    const mbRef = hmacSign(`${uid}:mb:${mailboxId}`, 'tg-mb-ref').slice(0, 10);
    this.mailboxRefs.set(`${uid}:${mbRef}`, {
      mailboxId,
      expiresAt: Date.now() + REF_TTL_MS,
    });
    return mbRef;
  }

  getMailbox(telegramUserId, mbRef) {
    this.prune();
    const uid = String(telegramUserId);
    const entry = this.mailboxRefs.get(`${uid}:${mbRef}`);
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) this.mailboxRefs.delete(`${uid}:${mbRef}`);
      return null;
    }
    return entry.mailboxId;
  }

  put(telegramUserId, { mailboxId, folder, messageId, backData }) {
    this.prune();
    const uid = String(telegramUserId);
    const shortRef = hmacSign(
      `${uid}:${mailboxId}:${folder}:${messageId}`,
      'tg-msg-ref',
    ).slice(0, 12);

    this.map.set(`${uid}:${shortRef}`, {
      mailboxId,
      folder,
      messageId,
      backData,
      expiresAt: Date.now() + REF_TTL_MS,
    });
    return shortRef;
  }

  get(telegramUserId, shortRef) {
    this.prune();
    const uid = String(telegramUserId);
    const entry = this.map.get(`${uid}:${shortRef}`);
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) this.map.delete(`${uid}:${shortRef}`);
      return null;
    }
    return entry;
  }

  clearUser(telegramUserId) {
    const prefix = `${String(telegramUserId)}:`;
    for (const k of this.map.keys()) {
      if (k.startsWith(prefix)) this.map.delete(k);
    }
    for (const k of this.mailboxRefs.keys()) {
      if (k.startsWith(prefix)) this.mailboxRefs.delete(k);
    }
  }
}
