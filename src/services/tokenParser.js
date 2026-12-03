import { config } from '../config.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MS_TOKEN_REGEX = /^(M\.[A-Za-z0-9_.-]+|[01]\.[A-Za-z0-9_.-]{30,})/;

/**
 * Detect email provider label from email domain.
 */
export function detectProvider(email) {
  const domain = (email.split('@')[1] || '').toLowerCase();
  if (domain.includes('hotmail')) return 'hotmail';
  if (domain.includes('outlook')) return 'outlook';
  if (domain.includes('live') || domain.includes('msn')) return 'live';
  return 'microsoft';
}

/**
 * Parse a single token line in common formats:
 *   email|password|refresh_token|client_id
 *   email|password|refresh_token|client_id|recovery_email
 *   email|refresh_token|client_id
 *   email|password|refresh_token
 *   (also supports tab-delimited lines)
 */
export function parseTokenLine(rawLine, defaultClientId = config.defaultClientId) {
  const line = String(rawLine || '').trim();
  if (!line || line.startsWith('#') || line.startsWith('//')) {
    return null;
  }

  const delimiter = line.includes('|') ? '|' : line.includes('\t') ? '\t' : '|';
  const parts = line.split(delimiter).map((part) => part.trim());

  if (parts.length < 2) {
    return {
      ok: false,
      raw: line,
      error: 'Định dạng không hợp lệ (cần tối thiểu email và refresh_token ngăn cách bởi "|")',
    };
  }

  let email = '';
  let displayEmail = '';
  let emailIdx = -1;
  let clientId = '';
  let clientIdIdx = -1;
  let refreshToken = '';
  let tokenIdx = -1;
  let recoveryEmail = '';
  let recoveryIdx = -1;

  // 1. Find primary email and optional recovery email
  parts.forEach((part, idx) => {
    if (EMAIL_REGEX.test(part)) {
      if (!email) {
        displayEmail = part;
        email = part.toLowerCase();
        emailIdx = idx;
      } else if (!recoveryEmail && part.toLowerCase() !== email) {
        recoveryEmail = part.toLowerCase();
        recoveryIdx = idx;
      }
    }
  });

  // 2. Find client_id (UUID)
  parts.forEach((part, idx) => {
    if (idx === emailIdx || idx === recoveryIdx) return;
    if (!clientId && UUID_REGEX.test(part)) {
      clientId = part.toLowerCase();
      clientIdIdx = idx;
    }
  });

  // 3. Find refresh_token (starts with M. / 0. / 1. or longest token-like string >= 40 chars)
  parts.forEach((part, idx) => {
    if (idx === emailIdx || idx === recoveryIdx || idx === clientIdIdx) return;
    if (MS_TOKEN_REGEX.test(part) && part.length >= 40) {
      if (!refreshToken || part.length > refreshToken.length) {
        refreshToken = part;
        tokenIdx = idx;
      }
    }
  });

  if (!refreshToken) {
    parts.forEach((part, idx) => {
      if (idx === emailIdx || idx === recoveryIdx || idx === clientIdIdx) return;
      if (part.length >= 40 && !/\s/.test(part)) {
        if (!refreshToken || part.length > refreshToken.length) {
          refreshToken = part;
          tokenIdx = idx;
        }
      }
    });
  }

  // 4. Identify optional password & extra fields
  let password = '';
  const extras = [];
  parts.forEach((part, idx) => {
    if (!part) return;
    if (
      idx === emailIdx ||
      idx === recoveryIdx ||
      idx === clientIdIdx ||
      idx === tokenIdx
    ) {
      return;
    }
    if (!password && idx === 1) {
      password = part;
    } else if (!password && parts.length >= 3 && idx < tokenIdx) {
      password = part;
    } else {
      extras.push(part);
    }
  });

  if (!email) {
    return {
      ok: false,
      raw: line,
      error: 'Không tìm thấy địa chỉ email hợp lệ',
    };
  }

  if (!refreshToken) {
    return {
      ok: false,
      raw: line,
      error: `Không tìm thấy refresh_token hợp lệ cho ${email}`,
    };
  }

  return {
    ok: true,
    account: {
      email,
      displayEmail: displayEmail || email,
      password,
      refreshToken,
      clientId: clientId || defaultClientId,
      recoveryEmail,
      extras,
      provider: detectProvider(email),
    },
  };
}

/**
 * Parse multiline text containing many accounts.
 */
export function parseBulkTokens(text, defaultClientId = config.defaultClientId) {
  const lines = String(text || '').split(/\r?\n/);
  const accounts = [];
  const errors = [];
  const seen = new Map();

  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return;

    const result = parseTokenLine(trimmed, defaultClientId);
    if (!result) return;

    if (!result.ok) {
      errors.push({
        lineNumber: index + 1,
        error: result.error,
        preview: trimmed.slice(0, 80),
      });
      return;
    }

    const emailKey = result.account.email.toLowerCase();
    if (seen.has(emailKey)) {
      // Keep the latest occurrence in the pasted batch
      const prevIdx = seen.get(emailKey);
      accounts[prevIdx] = result.account;
    } else {
      seen.set(emailKey, accounts.length);
      accounts.push(result.account);
    }
  });

  return { accounts, errors };
}

/**
 * Format an account back to pipe-delimited string for export.
 */
export function formatAccountLine(account) {
  const cols = [
    account.email,
    account.password || '',
    account.refreshToken,
    account.clientId || config.defaultClientId,
  ];
  if (account.recoveryEmail) {
    cols.push(account.recoveryEmail);
  }
  return cols.join('|');
}
