const SENSITIVE_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /(refresh_token|access_token|client_secret|code_verifier|code)=([^&\s"']+)/gi,
  /\bM\.[A-Za-z0-9_.*!-]{25,}\$?/g,
  /\b[01]\.A[A-Za-z0-9_.-]{30,}/g,
  /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g,
  /enc:v1:[A-Za-z0-9+/=:]+/g,
];

/**
 * Redact tokens, secrets, and authorization codes from any string before logging.
 */
export function redactSensitive(input) {
  if (input === null || input === undefined) return '';
  let text = typeof input === 'string' ? input : String(input.message || input);
  for (const pattern of SENSITIVE_PATTERNS) {
    text = text.replace(pattern, (match, key) => {
      if (typeof key === 'string' && match.includes('=')) {
        return `${key}=[REDACTED]`;
      }
      if (match.toLowerCase().startsWith('bearer ')) {
        return 'Bearer [REDACTED]';
      }
      return '[REDACTED]';
    });
  }
  return text;
}

export const logger = {
  info(msg, meta = '') {
    console.log(redactSensitive(msg), meta ? redactSensitive(meta) : '');
  },
  warn(msg, meta = '') {
    console.warn(redactSensitive(msg), meta ? redactSensitive(meta) : '');
  },
  error(msg, err = '') {
    const detail = err instanceof Error ? err.message : err;
    console.error(redactSensitive(msg), detail ? redactSensitive(detail) : '');
  },
};
