import crypto from 'node:crypto';
import { config } from '../config.js';
import { hmacSign, hmacVerify } from '../services/cryptoBox.js';

const IMPORT_PURPOSE = 'tg-customer-import-v1';
const IMPORT_TTL_MS = 20 * 60 * 1000; // 20 minutes

export function createCustomerImportSession({ telegramUserId, chatId, lang = 'vi' }) {
  const uid = String(telegramUserId || '').trim();
  if (!uid) {
    throw new Error('Missing Telegram User ID');
  }

  const payloadObj = {
    uid,
    cid: String(chatId || uid),
    lang,
    exp: Date.now() + IMPORT_TTL_MS,
    n: crypto.randomBytes(8).toString('hex'),
  };

  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = hmacSign(payloadB64, IMPORT_PURPOSE);
  const token = `${payloadB64}.${sig}`;
  const url = `${config.publicUrl}/tg-import?token=${encodeURIComponent(token)}`;

  return { token, url, expiresInMinutes: 20 };
}

export function verifyCustomerImportToken(token) {
  if (!token || typeof token !== 'string') {
    throw new Error('Liên kết import không hợp lệ.');
  }

  const dotIdx = token.lastIndexOf('.');
  if (dotIdx <= 0) {
    throw new Error('Định dạng mã xác thực import không hợp lệ.');
  }

  const payloadB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!hmacVerify(payloadB64, sig, IMPORT_PURPOSE)) {
    throw new Error('Chữ ký bảo mật liên kết import không hợp lệ.');
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Dữ liệu phiên import bị lỗi.');
  }

  if (!parsed?.uid || !parsed?.exp || parsed.exp <= Date.now()) {
    throw new Error('Liên kết import đã hết hạn. Vui lòng bấm lại nút Import dữ liệu trong Telegram Bot.');
  }

  return {
    telegramUserId: String(parsed.uid),
    chatId: String(parsed.cid || parsed.uid),
    lang: parsed.lang || 'vi',
  };
}
