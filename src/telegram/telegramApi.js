import { config } from '../config.js';
import { logger } from '../utils/logger.js';

export class TelegramApiClient {
  constructor(botToken = config.telegramBotToken) {
    this.botToken = botToken;
  }

  isConfigured() {
    return Boolean(this.botToken);
  }

  async call(method, payload = {}) {
    if (!this.botToken) {
      throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);

    try {
      const res = await fetch(`https://api.telegram.org/bot${this.botToken}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const desc = data.description || `Telegram HTTP ${res.status}`;
        const err = new Error(desc);
        err.status = res.status;
        throw err;
      }
      return data.result;
    } finally {
      clearTimeout(timeout);
    }
  }

  async sendMessage(chatId, text, { replyMarkup, parseMode = 'HTML' } = {}) {
    return this.call('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: parseMode,
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }

  async editOrSend(chatId, messageId, text, { replyMarkup, parseMode = 'HTML' } = {}) {
    if (messageId) {
      try {
        return await this.call('editMessageText', {
          chat_id: chatId,
          message_id: messageId,
          text,
          parse_mode: parseMode,
          disable_web_page_preview: true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
      } catch (err) {
        if (/message is not modified/i.test(err.message || '')) {
          return null;
        }
        // Fallback to sending a fresh message if original cannot be edited
      }
    }
    return this.sendMessage(chatId, text, { replyMarkup, parseMode });
  }

  async answerCallbackQuery(callbackQueryId, { text = '', showAlert = false } = {}) {
    if (!callbackQueryId) return null;
    try {
      return await this.call('answerCallbackQuery', {
        callback_query_id: callbackQueryId,
        ...(text ? { text: String(text).slice(0, 190) } : {}),
        show_alert: showAlert,
      });
    } catch (err) {
      logger.warn('[telegram] answerCallbackQuery failed:', err.message);
      return null;
    }
  }

  async setWebhook(url, secretToken) {
    return this.call('setWebhook', {
      url,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
      ...(secretToken ? { secret_token: secretToken } : {}),
    });
  }

  async deleteWebhook() {
    return this.call('deleteWebhook', { drop_pending_updates: false });
  }

  async getUpdates({ offset = 0, timeoutSec = 20 } = {}) {
    return this.call('getUpdates', {
      offset,
      timeout: timeoutSec,
      allowed_updates: ['message', 'callback_query'],
    });
  }

  async getFile(fileId) {
    return this.call('getFile', { file_id: fileId });
  }

  async downloadFileText(filePath) {
    if (!this.botToken) {
      throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(
        `https://api.telegram.org/file/bot${this.botToken}/${String(filePath).replace(/^\/+/, '')}`,
        { signal: controller.signal },
      );
      if (!res.ok) {
        throw new Error(`Telegram file download HTTP ${res.status}`);
      }
      return await res.text();
    } finally {
      clearTimeout(timeout);
    }
  }

  async setMyCommands() {
    return this.call('setMyCommands', {
      commands: [
        { command: 'start', description: 'Main Menu / Menu chính / Menu principal' },
        { command: 'import', description: 'Import Data / Import dữ liệu / Importar dados' },
        { command: 'lang', description: 'Language / Ngôn ngữ / Idioma' },
      ],
    });
  }
}
