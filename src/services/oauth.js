import { config } from '../config.js';
import { storage } from './storage.js';

const TOKEN_ENDPOINTS = [
  'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
  'https://login.microsoftonline.com/common/oauth2/v2.0/token',
  'https://login.live.com/oauth20_token.srf',
];

const SCOPE_PROFILES = {
  imap: [
    'https://outlook.office.com/IMAP.AccessAsUser.All offline_access',
    'https://outlook.office.com/.default offline_access',
    null, // Let Microsoft return originally granted scopes
  ],
  graph: [
    'https://graph.microsoft.com/Mail.Read offline_access',
    'https://graph.microsoft.com/.default offline_access',
    null,
  ],
  auto: [
    null, // First try default granted scopes so we can inspect what the token supports
    'https://outlook.office.com/IMAP.AccessAsUser.All offline_access',
    'https://graph.microsoft.com/Mail.Read offline_access',
  ],
};

// In-memory cache: key -> { accessToken, scope, protocolHint, expiresAt }
const tokenCache = new Map();

export function clearTokenCache(mailboxId) {
  if (!mailboxId) {
    tokenCache.clear();
    return;
  }
  for (const key of tokenCache.keys()) {
    if (key.startsWith(`${mailboxId}:`)) {
      tokenCache.delete(key);
    }
  }
}

function inferProtocolFromScope(scopeStr = '') {
  const lower = String(scopeStr).toLowerCase();
  if (lower.includes('imap.accessasuser.all') || lower.includes('outlook.office.com')) {
    return 'imap';
  }
  if (lower.includes('graph.microsoft.com') || lower.includes('mail.read')) {
    return 'graph';
  }
  return null;
}

async function requestToken(endpoint, { clientId, refreshToken, scope }) {
  const params = new URLSearchParams({
    client_id: clientId || config.defaultClientId,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  if (scope) {
    params.set('scope', scope);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: params.toString(),
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data.access_token) {
      return { ok: true, data };
    }

    const code = data.error || `http_${res.status}`;
    const desc = data.error_description || data.message || `HTTP ${res.status}`;
    return { ok: false, errorCode: code, errorMessage: desc };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'network_error',
      errorMessage: err.name === 'AbortError' ? 'Timeout kết nối tới Microsoft OAuth2' : err.message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Exchange refresh_token for an access_token.
 * Automatically tries compatible Microsoft endpoints and scopes, caches the token,
 * and saves rotated refresh_token if Microsoft issues a new one.
 */
export async function getAccessToken(mailbox, targetProtocol = 'auto', { forceRefresh = false } = {}) {
  const cacheKey = `${mailbox.id}:${targetProtocol}`;
  if (!forceRefresh) {
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }
  }

  const scopes = SCOPE_PROFILES[targetProtocol] || SCOPE_PROFILES.auto;
  let lastError = null;

  for (const scope of scopes) {
    for (const endpoint of TOKEN_ENDPOINTS) {
      // login.live.com expects empty or live-style scopes; skip v2 .default there
      if (endpoint.includes('login.live.com') && scope && scope.includes('.default')) {
        continue;
      }

      const result = await requestToken(endpoint, {
        clientId: mailbox.clientId || config.defaultClientId,
        refreshToken: mailbox.refreshToken,
        scope,
      });

      if (result.ok) {
        const { access_token: accessToken, expires_in: expiresIn, scope: grantedScope, refresh_token: newRefreshToken } =
          result.data;

        // Persist rotated refresh_token if Microsoft issued a new one
        if (newRefreshToken && newRefreshToken !== mailbox.refreshToken) {
          mailbox.refreshToken = newRefreshToken;
          await storage.update(mailbox.id, { refreshToken: newRefreshToken }).catch(() => {});
        }

        const protocolHint =
          targetProtocol === 'auto'
            ? inferProtocolFromScope(grantedScope || scope || '') || 'imap'
            : targetProtocol;

        const entry = {
          accessToken,
          scope: grantedScope || scope || '',
          protocolHint,
          endpoint,
          expiresAt: Date.now() + Math.max((Number(expiresIn) || 3600) - 60, 60) * 1000,
        };

        tokenCache.set(cacheKey, entry);
        if (protocolHint && protocolHint !== targetProtocol) {
          tokenCache.set(`${mailbox.id}:${protocolHint}`, entry);
        }
        return entry;
      }

      lastError = result;

      // Hard failures (revoked / invalid_grant / locked) won't succeed with another scope on same tenant,
      // except we still try login.live.com once in case it's a legacy MSA artifact token.
      const isScopeError =
        result.errorCode === 'invalid_scope' ||
        result.errorCode === 'consent_required' ||
        result.errorCode === 'interaction_required';
      if (isScopeError) {
        // Move to next scope profile
        break;
      }
    }
  }

  const errMsg = lastError
    ? `${lastError.errorCode}: ${lastError.errorMessage}`
    : 'Không thể lấy access_token từ Microsoft OAuth2';
  const error = new Error(errMsg);
  error.code = lastError?.errorCode || 'oauth_failed';
  throw error;
}
