import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

function cleanUrl(url = '') {
  return String(url || '').trim().replace(/\/+$/, '');
}

function parseIdList(raw = '') {
  return String(raw || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));
}

const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
const defaultHost = isProduction ? '0.0.0.0' : '127.0.0.1';

const publicUrl = cleanUrl(
  process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${port}`,
);

const appModeRaw = (process.env.APP_MODE || 'both').toLowerCase();
const appMode = ['both', 'web', 'bot'].includes(appModeRaw) ? appModeRaw : 'both';

export const config = {
  isProduction,
  appMode, // 'both' | 'web' | 'bot'
  enableWeb: appMode === 'both' || appMode === 'web',
  enableBot: appMode === 'both' || appMode === 'bot',

  port,
  host: process.env.HOST || defaultHost,
  publicUrl,

  // Unified Storage & Encryption
  dataFile: path.resolve(
    process.cwd(),
    process.env.DATA_FILE || './data/mailboxes.json',
  ),
  fallbackTmpDir: path.join(os.tmpdir(), 'outlook-token-mail-reader'),
  storageSecret: process.env.STORAGE_SECRET || '',
  kvRestApiUrl: cleanUrl(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || ''),
  kvRestApiToken: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '',

  // Admin Web Password / API Key (protects Admin Web UI & API on public hosting)
  adminPassword: (process.env.ADMIN_PASSWORD || process.env.WEB_API_KEY || '').trim(),
  webApiKey: (process.env.WEB_API_KEY || '').trim(),
  adminTelegramIds: parseIdList(process.env.ADMIN_TELEGRAM_IDS || ''),

  // Default Microsoft OAuth2 Client ID for token-based mail reading
  defaultClientId:
    process.env.DEFAULT_CLIENT_ID || '9e5f94bc-e8a4-4e73-b8be-63364c29d753',
  defaultProtocol: (process.env.DEFAULT_PROTOCOL || 'auto').toLowerCase(),

  // Mail protocol settings
  imapEnabled: process.env.IMAP_ENABLED !== 'false',
  imapHost: process.env.IMAP_HOST || 'outlook.office365.com',
  imapPort: Number(process.env.IMAP_PORT || 993),

  // Optional Microsoft OAuth App credentials (if used)
  msClientId: (process.env.MS_CLIENT_ID || '').trim(),
  msClientSecret: (process.env.MS_CLIENT_SECRET || '').trim(),
  msTenant: (process.env.MS_TENANT_ID || 'common').trim(),
  get msRedirectUri() {
    return (
      (process.env.MS_REDIRECT_URI || '').trim() ||
      `${this.publicUrl}/auth/microsoft/callback`
    );
  },

  // Telegram Bot configuration
  telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),
  telegramWebhookSecret: (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim(),
  telegramWebhookPath: process.env.TELEGRAM_WEBHOOK_PATH || '/telegram/webhook',
  telegramMode: (process.env.TELEGRAM_MODE || 'webhook').toLowerCase(), // 'webhook' | 'polling'
  telegramAutoSetWebhook: process.env.TELEGRAM_AUTO_SET_WEBHOOK !== 'false',
  telegramBotUsername: (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, ''),

  // Rate limits
  apiRateLimitPerMin: Number(process.env.API_RATE_LIMIT_PER_MIN || 120),
  authRateLimitPerMin: Number(process.env.AUTH_RATE_LIMIT_PER_MIN || 25),
  telegramRateLimitPerMin: Number(process.env.TELEGRAM_RATE_LIMIT_PER_MIN || 35),
};
