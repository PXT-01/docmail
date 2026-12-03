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
    'https://graph.microsoft.com/Mail.Read offline_access',
    'https://outlook.office.com/IMAP.AccessAsUser.All offline_access',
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
  const hasGraph =
    lower.includes('graph.microsoft.com') ||
    /(^|\s)mail\.read(\s|$)/.test(lower);
  const hasImap =
    lower.includes('imap.accessasuser.all') || lower.includes('outlook.office.com');

  // Prefer Graph over HTTPS 443 when supported (faster & cloud-friendly), else IMAP
  if (hasGraph && (!hasImap || !config.imapEnabled || config.isProduction)) {
    return 'graph';
  }
  if (hasImap && config.imapEnabled) {
    return 'imap';
  }
  if (hasGraph) {
    return 'graph';
  }
  return null;
}

function isScopeCompatibleWithProtocol(grantedScope = '', targetProtocol = 'auto') {
  if (targetProtocol === 'auto' || !grantedScope) return true;
  const lower = String(grantedScope).toLowerCase();

  if (targetProtocol === 'graph') {
    // Reject tokens explicitly scoped ONLY to outlook.office.com IMAP without Graph Mail.Read
    if (
      (lower.includes('outlook.office.com') || lower.includes('imap.accessasuser.all')) &&
      !lower.includes('graph.microsoft.com')
    ) {
      return false;
    }
    return true;
  }

  if (targetProtocol === 'imap') {
    // Reject tokens explicitly scoped ONLY to graph.microsoft.com without IMAP
    if (
      lower.includes('graph.microsoft.com') &&
      !lower.includes('imap.accessasuser.all') &&
      !lower.includes('outlook.office.com')
    ) {
      return false;
    }
    return true;
  }

  return true;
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

        if (!isScopeCompatibleWithProtocol(grantedScope || scope || '', effectiveProtocol)) {
          lastError = {
            errorCode: 'incompatible_scope',
            errorMessage: `Token không hỗ trợ giao thức ${effectiveProtocol.toUpperCase()}`,
          };
          continue;
        }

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
    }
  }

  const errMsg = lastError
    ? `${lastError.errorCode}: ${lastError.errorMessage}`
    : 'Không thể lấy access_token từ Microsoft OAuth2';
  const error = new Error(errMsg);
  error.code = lastError?.errorCode || 'oauth_failed';
  throw error;
}
