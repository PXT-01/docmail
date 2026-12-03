import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { storage as defaultStorage } from './services/storage.js';
import { createApiRouter } from './routes/api.js';
import { createAuthRouter } from './routes/auth.js';
import { createTelegramImportRouter } from './routes/tgImport.js';
import { ensureWebSessionCookie } from './middleware/auth.js';
import { createTelegramBot } from './telegram/bot.js';
import { createTelegramWebhookRouter } from './telegram/webhookRoute.js';
import { logger, redactSensitive } from './utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../public');

export function createApp({
  storageInstance = defaultStorage,
  telegramBot,
  webhookSecret = config.telegramWebhookSecret,
} = {}) {
  const app = express();
  const bot = telegramBot || createTelegramBot({ storageInstance });

  // Trust Render / reverse-proxy X-Forwarded-For & X-Forwarded-Proto headers
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  // Security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Secure Customer Import interface for Telegram Bot (/tg-import)
  app.use(
    '/tg-import',
    createTelegramImportRouter({
      storageInstance,
      onCustomerImported: (payload) => bot.notifyCustomerImported(payload),
    }),
  );

  // Optional Microsoft OAuth2 routes
  app.use(
    '/auth',
    createAuthRouter({
      storageInstance,
      onTelegramConnected: (payload) => bot.notifyOAuthConnected(payload),
    }),
  );

  // Telegram Webhook endpoint
  if (config.enableBot) {
    app.use(
      config.telegramWebhookPath,
      createTelegramWebhookRouter({ bot, webhookSecret }),
    );
  }

  // REST API (includes public /api/health + protected Web mailbox endpoints)
  app.use('/api', createApiRouter({ storageInstance }));

  if (config.enableWeb) {
    // Issue signed HttpOnly session cookie on root HTML load before static middleware
    app.get('/', ensureWebSessionCookie, (_req, res) => {
      res.sendFile(path.join(publicDir, 'index.html'));
    });

    app.use(express.static(publicDir, { index: false }));

    // SPA fallback (e.g. /:email direct route) — issues session cookie if needed
    app.get('*', (req, res, next) => {
      if (
        req.path.startsWith('/api/') ||
        req.path.startsWith('/auth/') ||
        req.path.startsWith('/tg-import') ||
        req.path.startsWith(config.telegramWebhookPath)
      ) {
        return next();
      }
      return ensureWebSessionCookie(req, res, () => {
        res.sendFile(path.join(publicDir, 'index.html'));
      });
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        ok: true,
        mode: config.appMode,
        service: 'outlook-telegram-mail-bot',
      });
    });
  }

  // Centralized safe JSON error handler (never leaks tokens)
  app.use((err, _req, res, _next) => {
    const status = Number(err.status) >= 400 && Number(err.status) < 600 ? err.status : 500;
    if (status >= 500) {
      logger.error('[server] Internal error:', err);
    }
    res.status(status).json({
      error: redactSensitive(err.message || 'Lỗi hệ thống không xác định'),
      code: err.code || 'internal_error',
    });
  });

  return { app, bot };
}

// Start HTTP server only when executed directly (not when imported by unit tests)
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const { app, bot } = createApp();
  const server = app.listen(config.port, config.host, async () => {
    logger.info(
      `\n  [Outlook Mail Server] Mode=${config.appMode} listening at http://${config.host}:${config.port}`,
    );
    if (config.enableBot) {
      await bot.initializeDelivery();
    }
  });

  const shutdown = () => {
    bot.stopPolling();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
