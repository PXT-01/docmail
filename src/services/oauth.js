import { config } from '../config.js';
import { storage } from './storage.js';
import { redactSensitive } from '../utils/logger.js';

const DEFAULT_TOKEN_ENDPOINTS = [
  'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
  'https://login.microsoftonline.com/common/oauth2/v2.0/token',
  'https://login.live.com/oauth20_token.srf',
];

const SCOPE_PROFILES = {
  imap: [
    'https://outlook.office.com/IMAP.AccessAsUser.All offline_access',
    'https://outlook.office.com/.default offline_access',
    null,
  ],
  graph: [
    'https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/User.Read offline_access',
    'https://graph.microsoft.com/Mail.Read offline_access',
    'https://graph.microsoft.com/.default offline_access',
    null,
  ],
  auto: [
    null,
    'https://outlook.office.com/IMAP.AccessAsUser.All offline_access',
    'https://graph.microsoft.com/Mail.Read offline_access',
  ],
};

// In-memory cache: key -> { accessToken, scope, protocolHint, expiresAt }
const tokenCache = new Map();

export function seedTokenCache(mailboxId, protocol, { accessToken, scope = '', expiresIn = 3600 }) {
  if (!mailboxId || !accessToken) return;
  const entry = {
    accessToken,
    scope,
    protocolHint: protocol,
    expiresAt: Date.now() + Math.max((Number(expiresIn) || 3600) - 60, 60) * 1000,
  };
  tokenCache.set(`${mailboxId}:${protocol}`, entry);
  tokenCache.set(`${mailboxId}:auto`, entry);
}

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

async function requestToken(endpoint, { clientId, clientSecret, refreshToken, scope }) {
  const params = new URLSearchParams({
    client_id: clientId || config.defaultClientId,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  if (clientSecret) {
    params.set('client_secret', clientSecret);
  }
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
    const desc = redactSensitive(data.error_description || data.message || `HTTP ${res.status}`);
    return { ok: false, errorCode: code, errorMessage: desc };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'network_error',
      errorMessage:
        err.name === 'AbortError'
          ? 'Timeout kết nối tới Microsoft OAuth2'
          : redactSensitive(err.message),
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Exchange refresh_token for an access_token.
 * Supports both official Azure OAuth2 apps (with optional client_secret) and token-imported accounts.
 */
export async function getAccessToken(
  mailbox,
  targetProtocol = 'auto',
  { forceRefresh = false, storageInstance = storage } = {},
) {
  const isOfficialOAuth =
    mailbox.authType === 'ms_oauth' ||
    (config.msClientId && mailbox.clientId === config.msClientId);

  const effectiveProtocol =
    isOfficialOAuth && targetProtocol === 'auto' ? 'graph' : targetProtocol;

  const cacheKey = `${mailbox.id}:${effectiveProtocol}`;
  if (!forceRefresh) {
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }
  }

  const endpoints = isOfficialOAuth
    ? [`https://login.microsoftonline.com/${config.msTenant}/oauth2/v2.0/token`]
    : DEFAULT_TOKEN_ENDPOINTS;

  const clientSecret = isOfficialOAuth && config.msClientSecret ? config.msClientSecret : '';
  const scopes = SCOPE_PROFILES[effectiveProtocol] || SCOPE_PROFILES.auto;
  let lastError = null;

  for (const scope of scopes) {
    for (const endpoint of endpoints) {
      if (endpoint.includes('login.live.com') && scope && scope.includes('.default')) {
        continue;
      }

      const result = await requestToken(endpoint, {
        clientId: mailbox.clientId || config.defaultClientId,
        clientSecret,
        refreshToken: mailbox.refreshToken,
        scope,
      });

      if (result.ok) {
        const {
          access_token: accessToken,
          expires_in: expiresIn,
          scope: grantedScope,
          refresh_token: newRefreshToken,
        } = result.data;

        if (newRefreshToken && newRefreshToken !== mailbox.refreshToken) {
          mailbox.refreshToken = newRefreshToken;
          await storageInstance
            .updateInternal(mailbox.id, { refreshToken: newRefreshToken })
            .catch(() => {});
        }

        const protocolHint =
          effectiveProtocol === 'auto'
            ? inferProtocolFromScope(grantedScope || scope || '') ||
              (config.imapEnabled ? 'imap' : 'graph')
            : effectiveProtocol;

        const entry = {
          accessToken,
          scope: grantedScope || scope || '',
          protocolHint,
          endpoint,
          expiresAt: Date.now() + Math.max((Number(expiresIn) || 3600) - 60, 60) * 1000,
        };

        tokenCache.set(cacheKey, entry);
        if (protocolHint && protocolHint !== effectiveProtocol) {
          tokenCache.set(`${mailbox.id}:${protocolHint}`, entry);
        }
        return entry;
      }

      lastError = result;
      const isScopeError =
        result.errorCode === 'invalid_scope' ||
        result.errorCode === 'consent_required' ||
        result.errorCode === 'interaction_required';
      if (isScopeError) {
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
