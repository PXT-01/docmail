import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';

const ENC_PREFIX = 'enc:v1:';
let cachedAutoSecret = null;
let warnedMissingSecret = false;

function resolveMasterSecret(explicitSecret) {
  if (explicitSecret) return explicitSecret;
  if (config.storageSecret) return config.storageSecret;

  // Fallback derivation if STORAGE_SECRET was omitted (use stable TELEGRAM_BOT_TOKEN so rotating webhook secret won't break decryption)
  if (config.telegramBotToken && config.telegramBotToken.length >= 20) {
    if (!warnedMissingSecret) {
      warnedMissingSecret = true;
      logger.warn(
        '[security] STORAGE_SECRET chưa được đặt riêng — đang dẫn xuất khóa mã hóa từ TELEGRAM_BOT_TOKEN. Khuyến nghị đặt STORAGE_SECRET cố định (>= 32 ký tự) trước khi chạy production!',
      );
    }
    return `derived:${config.telegramBotToken}`;
  }

  if (cachedAutoSecret) return cachedAutoSecret;

  // Local/ephemeral fallback key file so credentials on disk are ALWAYS encrypted
  const candidateDirs = [path.dirname(config.dataFile), config.fallbackTmpDir];
  for (const dir of candidateDirs) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const keyFile = path.join(dir, '.storage.key');
      if (fs.existsSync(keyFile)) {
        const existing = fs.readFileSync(keyFile, 'utf8').trim();
        if (existing.length >= 32) {
          cachedAutoSecret = existing;
          return cachedAutoSecret;
        }
      }
      const generated = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(keyFile, generated, { encoding: 'utf8', mode: 0o600 });
      cachedAutoSecret = generated;
      if (!warnedMissingSecret) {
        warnedMissingSecret = true;
        logger.warn(
          '[security] Đã tự tạo khóa mã hóa cục bộ (.storage.key). Trên Render/Production hãy cấu hình biến môi trường STORAGE_SECRET!',
        );
      }
      return cachedAutoSecret;
    } catch {
      // Try next writable directory
    }
  }

  cachedAutoSecret = crypto.randomBytes(32).toString('hex');
  return cachedAutoSecret;
}

function deriveKey(purpose, explicitSecret) {
  const master = resolveMasterSecret(explicitSecret);
  return crypto.createHmac('sha256', master).update(`purpose:${purpose}`).digest();
}

export function isEncryptedValue(val) {
  return typeof val === 'string' && val.startsWith(ENC_PREFIX);
}

/**
 * Encrypt sensitive string with AES-256-GCM. Always encrypts non-empty strings.
 */
export function encryptSecret(plain, explicitSecret) {
  if (!plain) return '';
  if (isEncryptedValue(plain)) return plain;

  const key = deriveKey('aes-256-gcm-storage', explicitSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypt AES-256-GCM ciphertext. Transparently passes through legacy plaintext so it gets encrypted on next save.
 */
export function decryptSecret(stored, explicitSecret) {
  if (!stored || typeof stored !== 'string') return '';
  if (!stored.startsWith(ENC_PREFIX)) {
    return stored;
  }

  const payload = stored.slice(ENC_PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted credential payload.');
  }

  const [ivB64, tagB64, dataB64] = parts;
  const key = deriveKey('aes-256-gcm-storage', explicitSecret);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/**
 * Compute URL-safe HMAC-SHA256 signature with domain separation.
 */
export function hmacSign(payload, purpose = 'default', explicitSecret) {
  const key = deriveKey(`hmac:${purpose}`, explicitSecret);
  return crypto.createHmac('sha256', key).update(String(payload)).digest('base64url');
}

/**
 * Verify URL-safe HMAC-SHA256 signature in constant time.
 */
export function hmacVerify(payload, signature, purpose = 'default', explicitSecret) {
  if (!signature || typeof signature !== 'string') return false;
  const expected = hmacSign(payload, purpose, explicitSecret);
  return timingSafeEqualStr(expected, signature);
}

/**
 * Constant-time string comparison.
 */
export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
