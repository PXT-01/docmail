import express from 'express';
import { config } from '../config.js';
import {
  resolveMicrosoftStartUrl,
  completeMicrosoftOAuthCallback,
  peekStateLang,
} from '../services/msOAuth.js';
import { createHttpRateLimiter } from '../middleware/rateLimit.js';
import { logger, redactSensitive } from '../utils/logger.js';

const PAGE_COPY = {
  vi: {
    previewTitle: 'Kết nối tài khoản Hotmail / Outlook',
    previewDesc: 'Nhấn nút bên dưới để tiếp tục đăng nhập trên trang chính thức của Microsoft.',
    previewBtn: 'Tiếp tục tới Microsoft',
    okTitle: 'Kết nối thành công!',
    okDesc: 'Tài khoản {email} đã được liên kết an toàn với Telegram của bạn. Bạn có thể đóng cửa sổ này và quay lại Telegram.',
    errTitle: 'Kết nối không thành công',
    backBtn: 'Quay lại Telegram',
  },
  en: {
    previewTitle: 'Connect Hotmail / Outlook Account',
    previewDesc: 'Click below to sign in securely on Microsoft’s official login page.',
    previewBtn: 'Continue to Microsoft',
    okTitle: 'Account Connected!',
    okDesc: '{email} has been securely linked to your Telegram account. You can close this tab and return to Telegram.',
    errTitle: 'Connection Failed',
    backBtn: 'Return to Telegram',
  },
  'pt-BR': {
    previewTitle: 'Conectar conta Hotmail / Outlook',
    previewDesc: 'Clique abaixo para entrar com segurança na página oficial da Microsoft.',
    previewBtn: 'Continuar para a Microsoft',
    okTitle: 'Conta conectada!',
    okDesc: '{email} foi vinculado com segurança ao seu Telegram. Você já pode fechar esta janela e voltar ao Telegram.',
    errTitle: 'Falha na conexão',
    backBtn: 'Voltar ao Telegram',
  },
};

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isLinkPreviewBot(userAgent = '') {
  return /TelegramBot|Twitterbot|Slackbot|WhatsApp|Discordbot|facebookexternalhit/i.test(
    userAgent,
  );
}

function renderStatusPage({ lang = 'vi', ok = true, title, message, actionUrl = '', actionLabel = '' }) {
  const c = PAGE_COPY[lang] || PAGE_COPY.vi;
  const tgDeepLink =
    actionUrl ||
    (config.telegramBotUsername ? `https://t.me/${config.telegramBotUsername}` : 'tg://');
  const btnText = actionLabel || c.backBtn;

  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 20px;
      background: #f5f5f5;
      color: #0a0a0a;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    }
    .card {
      max-width: 440px;
      width: 100%;
      background: #ffffff;
      border: 1px solid #e5e5e5;
      border-radius: 14px;
      padding: 28px 26px;
      box-shadow: 0 8px 28px rgba(0,0,0,0.06);
      text-align: center;
    }
    .badge {
      width: 44px;
      height: 44px;
      margin: 0 auto 14px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      font-size: 20px;
      background: ${ok ? '#0a0a0a' : '#fef2f2'};
      color: ${ok ? '#ffffff' : '#b91c1c'};
      border: 1px solid ${ok ? '#0a0a0a' : '#fecaca'};
    }
    h1 { margin: 0 0 10px; font-size: 19px; letter-spacing: -0.02em; }
    p { margin: 0 0 22px; font-size: 14px; line-height: 1.55; color: #525252; word-break: break-word; }
    a.btn {
      display: inline-block;
      padding: 10px 20px;
      border-radius: 9px;
      background: #0a0a0a;
      color: #ffffff;
      text-decoration: none;
      font-size: 13.5px;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">${ok ? '✓' : '!'}</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a class="btn" href="${escapeHtml(tgDeepLink)}">${escapeHtml(btnText)}</a>
  </main>
</body>
</html>`;
}

export function createAuthRouter({ storageInstance, onTelegramConnected } = {}) {
  const router = express.Router();
  const authLimiter = createHttpRateLimiter({
    windowMs: 60_000,
    max: config.authRateLimitPerMin,
    keyPrefix: 'ms-auth',
  });

  router.use(authLimiter);

  router.get('/microsoft/start', (req, res) => {
    const state = String(req.query.state || '');
    const lang = peekStateLang(state);
    const c = PAGE_COPY[lang] || PAGE_COPY.vi;

    // Do not follow redirect for link-preview crawlers
    if (req.method === 'HEAD' || isLinkPreviewBot(req.headers['user-agent'])) {
      return res
        .status(200)
        .send(
          renderStatusPage({
            lang,
            ok: true,
            title: c.previewTitle,
            message: c.previewDesc,
            actionUrl: req.originalUrl,
            actionLabel: c.previewBtn,
          }),
        );
    }

    try {
      const { authorizeUrl } = resolveMicrosoftStartUrl(state);
      return res.redirect(302, authorizeUrl);
    } catch (err) {
      return res
        .status(400)
        .send(
          renderStatusPage({
            lang,
            ok: false,
            title: c.errTitle,
            message: redactSensitive(err.message),
          }),
        );
    }
  });

  router.get('/microsoft/callback', async (req, res) => {
    const state = String(req.query.state || '');
    const code = String(req.query.code || '');
    const oauthError = String(req.query.error_description || req.query.error || '');
    const lang = peekStateLang(state);
    const c = PAGE_COPY[lang] || PAGE_COPY.vi;

    if (oauthError) {
      return res
        .status(400)
        .send(
          renderStatusPage({
            lang,
            ok: false,
            title: c.errTitle,
            message: redactSensitive(oauthError),
          }),
        );
    }

    try {
      const result = await completeMicrosoftOAuthCallback({
        code,
        state,
        storageInstance,
      });

      if (typeof onTelegramConnected === 'function') {
        Promise.resolve(onTelegramConnected(result)).catch((notifyErr) => {
          logger.error('[oauth] Failed to notify Telegram user after OAuth:', notifyErr);
        });
      }

      const copy = PAGE_COPY[result.lang] || c;
      return res.status(200).send(
        renderStatusPage({
          lang: result.lang,
          ok: true,
          title: copy.okTitle,
          message: copy.okDesc.replace(
            '{email}',
            result.mailbox.displayEmail || result.mailbox.email,
          ),
        }),
      );
    } catch (err) {
      logger.warn('[oauth] Microsoft callback rejected:', err.message);
      return res
        .status(400)
        .send(
          renderStatusPage({
            lang,
            ok: false,
            title: c.errTitle,
            message: redactSensitive(err.message),
          }),
        );
    }
  });

  return router;
}
