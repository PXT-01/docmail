import crypto from 'node:crypto';
import { config } from '../config.js';
import { hmacSign, hmacVerify } from './cryptoBox.js';
import { storage } from './storage.js';
import { seedTokenCache, clearTokenCache } from './oauth.js';
import { redactSensitive } from '../utils/logger.js';

const STATE_PURPOSE = 'ms-oauth-state-v1';
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OAUTH_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'https://graph.microsoft.com/User.Read',
  'https://graph.microsoft.com/Mail.Read',
].join(' ');

// Pending one-time OAuth states: nonce -> { telegramUserId, chatId, lang, codeVerifier, expiresAt }
const pendingStates = new Map();

function pruneExpiredStates() {
  const now = Date.now();
  for (const [nonce, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) {
      pendingStates.delete(nonce);
    }
  }
}

function generatePkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function isMicrosoftOAuthConfigured() {
  return Boolean(config.msClientId);
}

/**
 * Create a signed one-time Microsoft OAuth2 Authorization Code + PKCE session
 * strictly bound to a specific Telegram User ID.
 */
export function createMicrosoftAuthSession({ telegramUserId, chatId, lang = 'vi' }) {
  if (!config.msClientId) {
    throw new Error('MS_CLIENT_ID chưa được cấu hình trên máy chủ.');
  }
  if (!telegramUserId) {
    throw new Error('Thiếu Telegram User ID.');
  }

  pruneExpiredStates();

  const nonce = crypto.randomBytes(16).toString('hex');
  const uidStr = String(telegramUserId);
  const sig = hmacSign(`${nonce}:${uidStr}`, STATE_PURPOSE);
  const state = `${nonce}.${uidStr}.${sig}`;
  const { codeVerifier, codeChallenge } = generatePkcePair();

  pendingStates.set(nonce, {
    nonce,
    telegramUserId: uidStr,
    chatId: String(chatId || uidStr),
    lang,
    codeVerifier,
    expiresAt: Date.now() + STATE_TTL_MS,
  });

  const authorizeParams = new URLSearchParams({
    client_id: config.msClientId,
    response_type: 'code',
    redirect_uri: config.msRedirectUri,
    response_mode: 'query',
    scope: OAUTH_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });

  const authorizeUrl = `https://login.microsoftonline.com/${config.msTenant}/oauth2/v2.0/authorize?${authorizeParams.toString()}`;
  const startUrl = `${config.publicUrl}/auth/microsoft/start?state=${encodeURIComponent(state)}`;

  return { state, startUrl, authorizeUrl };
}

function parseAndVerifyState(state, { consume = false } = {}) {
  pruneExpiredStates();
  if (!state || typeof state !== 'string') {
    throw new Error('Tham số state không hợp lệ.');
  }

  const parts = state.split('.');
  if (parts.length !== 3) {
    throw new Error('Định dạng state không hợp lệ.');
  }

  const [nonce, uidStr, sig] = parts;
  if (!hmacVerify(`${nonce}:${uidStr}`, sig, STATE_PURPOSE)) {
    throw new Error('Chữ ký bảo mật state không hợp lệ.');
  }

  const entry = pendingStates.get(nonce);
  if (!entry || entry.telegramUserId !== uidStr || entry.expiresAt <= Date.now()) {
    if (entry) pendingStates.delete(nonce);
    throw new Error('Phiên đăng nhập đã hết hạn hoặc đã được sử dụng. Vui lòng tạo liên kết mới trong Telegram.');
  }

  if (consume) {
    pendingStates.delete(nonce);
  }

  return entry;
}

/**
 * Resolve redirect URL to Microsoft without consuming the one-time state yet
 * (protects against chat link-preview crawlers invalidating the link before user clicks).
 */
export function resolveMicrosoftStartUrl(state) {
  const entry = parseAndVerifyState(state, { consume: false });
  const codeChallenge = crypto
    .createHash('sha256')
    .update(entry.codeVerifier)
    .digest('base64url');

  const authorizeParams = new URLSearchParams({
    client_id: config.msClientId,
    response_type: 'code',
    redirect_uri: config.msRedirectUri,
    response_mode: 'query',
    scope: OAUTH_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });

  return {
    lang: entry.lang,
    authorizeUrl: `https://login.microsoftonline.com/${config.msTenant}/oauth2/v2.0/authorize?${authorizeParams.toString()}`,
  };
}

export function peekStateLang(state) {
  try {
    const entry = parseAndVerifyState(state, { consume: false });
    return entry.lang || 'vi';
  } catch {
    return 'vi';
  }
}

/**
 * Exchange authorization code, fetch verified Microsoft Graph profile,
 * and store encrypted refresh_token strictly bound to `tg:<telegramUserId>`.
 */
export async function completeMicrosoftOAuthCallback({
  code,
  state,
  storageInstance = storage,
}) {
  if (!code || typeof code !== 'string') {
    throw new Error('Thiếu mã xác thực (authorization code) từ Microsoft.');
  }

  // Consume one-time state atomically to prevent replay attacks
  const pending = parseAndVerifyState(state, { consume: true });

  const tokenUrl = `https://login.microsoftonline.com/${config.msTenant}/oauth2/v2.0/token`;
  const params = new URLSearchParams({
    client_id: config.msClientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.msRedirectUri,
    code_verifier: pending.codeVerifier,
    scope: OAUTH_SCOPES,
  });
  if (config.msClientSecret) {
    params.set('client_secret', config.msClientSecret);
  }

  const tokenRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: params.toString(),
  });

  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    const desc = redactSensitive(
      tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`,
    );
    throw new Error(`Đổi mã xác thực Microsoft thất bại: ${desc}`);
  }

  if (!tokenData.refresh_token) {
    throw new Error('Microsoft không trả về refresh_token (hãy đảm bảo quyền offline_access).');
  }

  // Fetch verified user profile via Microsoft Graph
  const profileRes = await fetch(
    'https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName',
    {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json',
      },
    },
  );

  const profile = await profileRes.json().catch(() => ({}));
  if (!profileRes.ok) {
    throw new Error('Không thể đọc thông tin tài khoản Microsoft Graph (/me).');
  }

  const rawEmail = String(profile.mail || profile.userPrincipalName || '').trim();
  if (!rawEmail || !rawEmail.includes('@')) {
    throw new Error('Không xác định được địa chỉ email của tài khoản Microsoft này.');
  }

  const ownerId = `tg:${pending.telegramUserId}`;

  // Clear cached tokens for any previous mailbox of this Telegram user
  const prevBoxes = await storageInstance.getRawListByOwner(ownerId);
  for (const prev of prevBoxes) {
    clearTokenCache(prev.id);
  }

  const savedMailbox = await storageInstance.saveOfficialOAuthMailbox(ownerId, {
    email: rawEmail.toLowerCase(),
    displayEmail: rawEmail,
    refreshToken: tokenData.refresh_token,
    clientId: config.msClientId,
    protocol: 'graph',
    replaceExisting: true,
  });

  seedTokenCache(savedMailbox.id, 'graph', {
    accessToken: tokenData.access_token,
    scope: tokenData.scope || OAUTH_SCOPES,
    expiresIn: tokenData.expires_in || 3600,
  });

  return {
    mailbox: storageInstance.sanitize(savedMailbox),
    telegramUserId: pending.telegramUserId,
    chatId: pending.chatId,
    lang: pending.lang || 'vi',
  };
}
