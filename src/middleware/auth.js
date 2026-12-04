import crypto from 'node:crypto';
import { config } from '../config.js';
import { ADMIN_OWNER_ID } from '../services/storage.js';
import { hmacSign, hmacVerify, timingSafeEqualStr } from '../services/cryptoBox.js';

export const SESSION_COOKIE_NAME = 'mbx_sid';
export const ADMIN_COOKIE_NAME = 'mbx_admin';
export const GRANT_COOKIE_NAME = 'mbx_grant';
const SESSION_PURPOSE = 'web-session-v1';
const ADMIN_PURPOSE = 'web-admin-v1';
const GRANT_PURPOSE = 'web-grant-v1';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days
const GRANT_MAX_AGE_SECONDS = 60 * 60 * 12; // 12 hours
const MAX_GRANTED_IDS_PER_SESSION = 30;

export function parseCookies(cookieHeader = '') {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function createSignedSessionToken(sessionId = crypto.randomBytes(16).toString('hex')) {
  const sig = hmacSign(sessionId, SESSION_PURPOSE);
  return `${sessionId}.${sig}`;
}

export function verifySignedSessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const sessionId = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!/^[a-f0-9]{16,64}$/i.test(sessionId)) return null;
  if (!hmacVerify(sessionId, sig, SESSION_PURPOSE)) return null;
  return sessionId;
}

function adminPassFingerprint() {
  return crypto
    .createHash('sha256')
    .update(String(config.adminPassword || ''))
    .digest('hex')
    .slice(0, 16);
}

export function createAdminCookieToken() {
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = `${nonce}:${adminPassFingerprint()}`;
  const sig = hmacSign(payload, ADMIN_PURPOSE);
  return `${payload}.${sig}`;
}

export function verifyAdminCookieToken(token) {
  if (!token || typeof token !== 'string' || !config.adminPassword) return false;
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx <= 0) return false;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!hmacVerify(payload, sig, ADMIN_PURPOSE)) return false;
  const [, fp] = payload.split(':');
  return timingSafeEqualStr(fp || '', adminPassFingerprint());
}

function isSecureRequest(req) {
  return (
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    config.publicUrl.startsWith('https://')
  );
}

export function appendCookieHeader(res, cookieStr) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) {
    res.setHeader('Set-Cookie', [cookieStr]);
  } else if (Array.isArray(prev)) {
    res.setHeader('Set-Cookie', [...prev, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(prev), cookieStr]);
  }
}

export function setAdminSessionCookie(req, res) {
  const token = createAdminCookieToken();
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  appendCookieHeader(res, parts.join('; '));
}

export function clearAdminSessionCookie(res) {
  appendCookieHeader(res, `${ADMIN_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export function getGrantedMailboxIds(req) {
  const sessionId = req.webSessionId;
  if (!sessionId) return new Set();
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[GRANT_COOKIE_NAME];
  if (!rawToken || typeof rawToken !== 'string') return new Set();

  const dotIdx = rawToken.lastIndexOf('.');
  if (dotIdx <= 0) return new Set();
  const payload = rawToken.slice(0, dotIdx);
  const sig = rawToken.slice(dotIdx + 1);
  if (!hmacVerify(payload, sig, GRANT_PURPOSE)) return new Set();

  const sepIdx = payload.indexOf(':');
  if (sepIdx <= 0) return new Set();
  const boundSid = payload.slice(0, sepIdx);
  if (!timingSafeEqualStr(boundSid, sessionId)) return new Set();

  const idList = payload
    .slice(sepIdx + 1)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[a-f0-9]{12,40}$/i.test(s));
  return new Set(idList);
}

export function grantMailboxIds(req, res, newIds = []) {
  const sessionId = req.webSessionId;
  if (!sessionId) return;
  const current = Array.from(getGrantedMailboxIds(req));
  const merged = [];
  for (const id of [...newIds, ...current]) {
    const clean = String(id || '').trim();
    if (/^[a-f0-9]{12,40}$/i.test(clean) && !merged.includes(clean)) {
      merged.push(clean);
    }
    if (merged.length >= MAX_GRANTED_IDS_PER_SESSION) break;
  }

  const payload = `${sessionId}:${merged.join(',')}`;
  const sig = hmacSign(payload, GRANT_PURPOSE);
  const token = `${payload}.${sig}`;

  const parts = [
    `${GRANT_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${GRANT_MAX_AGE_SECONDS}`,
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  appendCookieHeader(res, parts.join('; '));
}

export function clearGrantedMailboxIds(res) {
  appendCookieHeader(res, `${GRANT_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function setSessionCookie(req, res, token) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  appendCookieHeader(res, parts.join('; '));
}

export function ensureWebSessionCookie(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const existing = verifySignedSessionToken(cookies[SESSION_COOKIE_NAME]);
  if (existing) {
    req.webSessionId = existing;
    return next();
  }

  const newSessionId = crypto.randomBytes(16).toString('hex');
  const signed = createSignedSessionToken(newSessionId);
  setSessionCookie(req, res, signed);
  req.webSessionId = newSessionId;
  next();
}

export function verifyCsrfForMutation(req) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  if (req.headers['x-requested-with']) {
    return true;
  }

  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * True ONLY when ADMIN_PASSWORD is configured AND request carries a valid Admin credential.
 * Fails closed (false) if ADMIN_PASSWORD is empty so warehouse operations are never exposed anonymously.
 */
export function isRequestAdminAuthenticated(req) {
  if (!config.adminPassword) {
    return false;
  }

  const headerKey =
    req.headers['x-api-key'] ||
    (req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '');
  if (headerKey && timingSafeEqualStr(String(headerKey), config.adminPassword)) {
    return true;
  }

  const cookies = parseCookies(req.headers.cookie);
  return verifyAdminCookieToken(cookies[ADMIN_COOKIE_NAME]);
}

/**
 * Validates Web session + CSRF (or Admin credentials).
 * Normal visitors start with a blank view and can ONLY unlock individual mailboxes
 * by knowing the exact email address or importing tokens.
 */
export function requireWebAuth(req, res, next) {
  if (!verifyCsrfForMutation(req)) {
    return res.status(403).json({
      error: 'Yêu cầu bị từ chối để bảo vệ chống giả mạo (CSRF).',
      code: 'csrf_blocked',
    });
  }

  const isAdmin = isRequestAdminAuthenticated(req);
  const cookies = parseCookies(req.headers.cookie);
  const sessionId = verifySignedSessionToken(cookies[SESSION_COOKIE_NAME]);

  if (!isAdmin && !sessionId) {
    return res.status(401).json({
      error: 'Phiên truy cập chưa được xác thực. Vui lòng mở hoặc tải lại trang web.',
      code: 'unauthorized',
    });
  }

  req.webSessionId = sessionId || 'admin';
  req.ownerId = ADMIN_OWNER_ID;
  req.isAdmin = isAdmin;
  next();
}

/**
 * Strictly restricts warehouse-level operations (full list, .txt token export, database deletion)
 * to authenticated Admin (`ADMIN_PASSWORD`).
 */
export function requireAdminAuth(req, res, next) {
  if (!config.adminPassword) {
    return res.status(403).json({
      error: 'Chức năng quản trị kho bị khóa vì chưa cấu hình ADMIN_PASSWORD trên máy chủ.',
      code: 'admin_not_configured',
    });
  }
  if (!req.isAdmin && !isRequestAdminAuthenticated(req)) {
    return res.status(401).json({
      error: 'Cần đăng nhập mật khẩu Admin để truy cập kho dữ liệu.',
      code: 'admin_login_required',
    });
  }
  req.isAdmin = true;
  next();
}
