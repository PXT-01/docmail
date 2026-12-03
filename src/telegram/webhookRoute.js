import express from 'express';
import { config } from '../config.js';
import { timingSafeEqualStr } from '../services/cryptoBox.js';
import { createHttpRateLimiter } from '../middleware/rateLimit.js';
import { logger } from '../utils/logger.js';

export function createTelegramWebhookRouter({
  bot,
  webhookSecret = config.telegramWebhookSecret,
} = {}) {
  const router = express.Router();

  const webhookLimiter = createHttpRateLimiter({
    windowMs: 60_000,
    max: 300,
    keyPrefix: 'tg-webhook',
  });

  router.post('/', webhookLimiter, (req, res) => {
    if (!config.enableBot) {
      return res.status(404).json({ error: 'Telegram Bot is disabled.' });
    }

    // Require webhook secret verification in production or whenever TELEGRAM_WEBHOOK_SECRET is configured
    if (webhookSecret) {
      const provided = String(req.headers['x-telegram-bot-api-secret-token'] || '');
      if (!provided || !timingSafeEqualStr(provided, webhookSecret)) {
        return res.status(401).json({ error: 'Invalid Telegram webhook secret token.' });
      }
    } else if (config.isProduction) {
      logger.error(
        '[security] TELEGRAM_WEBHOOK_SECRET is missing in production — rejecting unverified webhook.',
      );
      return res.status(503).json({ error: 'Webhook secret not configured.' });
    }

    // Acknowledge receipt immediately so Telegram does not retry while Graph/IMAP executes
    res.status(200).json({ ok: true });

    Promise.resolve(bot.handleUpdate(req.body)).catch((err) => {
      logger.error('[telegram] Webhook update execution failed:', err);
    });
  });

  return router;
}
