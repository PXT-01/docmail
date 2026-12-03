import express from 'express';
import { config } from '../config.js';
import { storage as defaultStorage, generateMailboxId } from '../services/storage.js';
import { clearTokenCache } from '../services/oauth.js';
import { verifyCustomerImportToken } from '../telegram/importSession.js';
import { createHttpRateLimiter } from '../middleware/rateLimit.js';
import { logger, redactSensitive } from '../utils/logger.js';

const UI_STRINGS = {
  vi: {
    pageTitle: 'Import Dữ Liệu Hòm Thư Bảo Mật',
    subTitle:
      'Dữ liệu bạn nhập được mã hóa AES-256-GCM và chỉ thuộc phạm vi tài khoản Telegram của riêng bạn.',
    scopeBadge: 'Telegram ID: {uid}',
    uploadBtn: 'Chọn file .txt / .csv',
    placeholder:
      'Dán mỗi tài khoản trên 1 dòng, ví dụ:\nemail@outlook.com|password|M.C504_...REFRESH_TOKEN|9e5f94bc-e8a4-4e73-b8be-63364c29d753',
    submitBtn: 'Import dữ liệu',
    submittingBtn: 'Đang xử lý...',
    backTgBtn: 'Quay lại Telegram Bot',
    emptyErr: 'Vui lòng dán ít nhất 1 dòng dữ liệu tài khoản.',
    resultTitle: 'Kết quả Import',
    lblSuccess: 'Thành công (mới)',
    lblDuplicate: 'Trùng lặp',
    lblFailed: 'Thất bại',
    nextHint: 'Hoàn tất! Hãy quay lại Telegram Bot và gửi địa chỉ email vào chat để đọc thư ngay.',
    invalidLinkTitle: 'Liên kết không hợp lệ hoặc đã hết hạn',
  },
  en: {
    pageTitle: 'Secure Mailbox Data Import',
    subTitle:
      'Your credentials are encrypted with AES-256-GCM and restricted exclusively to your Telegram account.',
    scopeBadge: 'Telegram ID: {uid}',
    uploadBtn: 'Upload .txt / .csv',
    placeholder:
      'Paste one account per line, e.g.:\nemail@outlook.com|password|M.C504_...REFRESH_TOKEN|9e5f94bc-e8a4-4e73-b8be-63364c29d753',
    submitBtn: 'Import Accounts',
    submittingBtn: 'Importing...',
    backTgBtn: 'Return to Telegram Bot',
    emptyErr: 'Please paste at least one account line.',
    resultTitle: 'Import Summary',
    lblSuccess: 'Succeeded (new)',
    lblDuplicate: 'Duplicates',
    lblFailed: 'Failed',
    nextHint: 'Done! Return to the Telegram Bot and send any imported email address to read its mail.',
    invalidLinkTitle: 'Invalid or Expired Import Link',
  },
  'pt-BR': {
    pageTitle: 'Importação Segura de Contas',
    subTitle:
      'Seus dados são criptografados com AES-256-GCM e pertencem exclusivamente ao seu Telegram.',
    scopeBadge: 'Telegram ID: {uid}',
    uploadBtn: 'Enviar .txt / .csv',
    placeholder:
      'Cole uma conta por linha, ex.:\nemail@outlook.com|password|M.C504_...REFRESH_TOKEN|9e5f94bc-e8a4-4e73-b8be-63364c29d753',
    submitBtn: 'Importar Dados',
    submittingBtn: 'Importando...',
    backTgBtn: 'Voltar ao Bot do Telegram',
    emptyErr: 'Cole pelo menos uma linha de conta.',
    resultTitle: 'Resultado da Importação',
    lblSuccess: 'Sucesso (novas)',
    lblDuplicate: 'Duplicadas',
    lblFailed: 'Falhas',
    nextHint: 'Pronto! Volte ao Bot no Telegram e envie o endereço de e-mail para ler as mensagens.',
    invalidLinkTitle: 'Link inválido ou expirado',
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

function renderImportPage({ token, telegramUserId, initialLang = 'vi', errorMessage = '' }) {
  const tgDeepLink = config.telegramBotUsername
    ? `https://t.me/${config.telegramBotUsername}`
    : 'tg://';

  if (errorMessage) {
    const s = UI_STRINGS[initialLang] || UI_STRINGS.vi;
    return `<!DOCTYPE html>
<html lang="${escapeHtml(initialLang)}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(s.invalidLinkTitle)}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px; background: #f5f5f5; color: #0a0a0a; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; }
    .card { max-width: 460px; width: 100%; background: #fff; border: 1px solid #e5e5e5; border-radius: 14px; padding: 28px; text-align: center; box-shadow: 0 6px 24px rgba(0,0,0,0.06); }
    h1 { margin: 0 0 10px; font-size: 18px; }
    p { margin: 0 0 20px; font-size: 13.5px; color: #525252; line-height: 1.5; }
    a.btn { display: inline-block; padding: 10px 18px; border-radius: 8px; background: #0a0a0a; color: #fff; text-decoration: none; font-size: 13px; font-weight: 600; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(s.invalidLinkTitle)}</h1>
    <p>${escapeHtml(errorMessage)}</p>
    <a class="btn" href="${escapeHtml(tgDeepLink)}">${escapeHtml(s.backTgBtn)}</a>
  </main>
</body>
</html>`;
  }

  return `<!DOCTYPE html>
<html lang="${escapeHtml(initialLang)}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Import Mailbox — Telegram</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      padding: 24px 16px;
      background: #f5f5f5;
      color: #0a0a0a;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      display: flex;
      justify-content: center;
      align-items: flex-start;
    }
    .sheet {
      width: min(680px, 100%);
      background: #ffffff;
      border: 1px solid #e5e5e5;
      border-radius: 14px;
      padding: 24px;
      box-shadow: 0 8px 30px rgba(0, 0, 0, 0.06);
    }
    .top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .scope-pill {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
      background: #f5f5f5;
      border: 1px solid #d4d4d4;
    }
    .langs {
      display: inline-flex;
      background: #f5f5f5;
      border: 1px solid #e5e5e5;
      border-radius: 8px;
      padding: 2px;
      gap: 2px;
    }
    .langs button {
      border: none;
      background: transparent;
      padding: 4px 9px;
      border-radius: 6px;
      font-size: 11.5px;
      font-weight: 600;
      color: #737373;
      cursor: pointer;
    }
    .langs button.active {
      background: #ffffff;
      color: #0a0a0a;
      box-shadow: 0 1px 2px rgba(0,0,0,0.06);
    }
    h1 { margin: 0 0 6px; font-size: 19px; letter-spacing: -0.02em; }
    .sub { margin: 0 0 16px; font-size: 13px; color: #525252; line-height: 1.5; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; gap: 8px; }
    .btn-outline, .btn-solid {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 36px;
      padding: 0 15px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
    }
    .btn-outline { background: #fff; color: #0a0a0a; border: 1px solid #d4d4d4; }
    .btn-outline:hover { background: #f5f5f5; border-color: #0a0a0a; }
    .btn-solid { background: #0a0a0a; color: #fff; border: 1px solid #0a0a0a; }
    .btn-solid:hover:not(:disabled) { background: #262626; }
    .btn-solid:disabled { opacity: 0.55; cursor: wait; }
    textarea {
      width: 100%;
      min-height: 170px;
      resize: vertical;
      padding: 12px;
      border-radius: 10px;
      border: 1px solid #d4d4d4;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      line-height: 1.5;
      outline: none;
    }
    textarea:focus { border-color: #0a0a0a; }
    .actions {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-top: 14px;
      flex-wrap: wrap;
    }
    .result-box {
      margin-top: 18px;
      padding: 16px;
      border-radius: 10px;
      background: #fafafa;
      border: 1px solid #e5e5e5;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      margin: 10px 0;
    }
    .stat-card {
      background: #fff;
      border: 1px solid #e5e5e5;
      border-radius: 8px;
      padding: 10px;
      text-align: center;
    }
    .stat-num { font-size: 20px; font-weight: 700; }
    .stat-lbl { font-size: 11.5px; color: #525252; margin-top: 2px; }
    .hint { font-size: 12.5px; color: #262626; margin-top: 10px; font-weight: 500; }
    .err { margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; font-size: 12.5px; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main class="sheet">
    <div class="top">
      <span class="scope-pill" id="scope-badge"></span>
      <div class="langs" id="lang-bar">
        <button type="button" data-lang="vi">VI</button>
        <button type="button" data-lang="en">EN</button>
        <button type="button" data-lang="pt-BR">PT-BR</button>
      </div>
    </div>

    <h1 id="title-el"></h1>
    <p class="sub" id="sub-el"></p>

    <div class="toolbar">
      <label class="btn-outline">
        <span id="upload-lbl"></span>
        <input type="file" id="file-input" accept=".txt,.csv" hidden />
      </label>
    </div>

    <textarea id="raw-input" spellcheck="false"></textarea>

    <div id="err-box" class="err" hidden></div>

    <div class="actions">
      <a class="btn-outline" href="${escapeHtml(tgDeepLink)}" id="back-btn"></a>
      <button type="button" class="btn-solid" id="submit-btn"></button>
    </div>

    <div id="result-box" class="result-box" hidden>
      <strong id="res-title"></strong>
      <div class="stats">
        <div class="stat-card">
          <div class="stat-num" id="num-ok">0</div>
          <div class="stat-lbl" id="lbl-ok"></div>
        </div>
        <div class="stat-card">
          <div class="stat-num" id="num-dup">0</div>
          <div class="stat-lbl" id="lbl-dup"></div>
        </div>
        <div class="stat-card">
          <div class="stat-num" id="num-fail">0</div>
          <div class="stat-lbl" id="lbl-fail"></div>
        </div>
      </div>
      <div class="hint" id="res-hint"></div>
    </div>
  </main>

  <script>
    const STRINGS = ${JSON.stringify(UI_STRINGS)};
    const TOKEN = ${JSON.stringify(token)};
    const UID = ${JSON.stringify(telegramUserId)};
    let lang = ${JSON.stringify(UI_STRINGS[initialLang] ? initialLang : 'vi')};

    const $ = (id) => document.getElementById(id);
    function renderLang() {
      const s = STRINGS[lang] || STRINGS.vi;
      document.documentElement.lang = lang;
      $('scope-badge').textContent = s.scopeBadge.replace('{uid}', UID);
      $('title-el').textContent = s.pageTitle;
      $('sub-el').textContent = s.subTitle;
      $('upload-lbl').textContent = s.uploadBtn;
      $('raw-input').placeholder = s.placeholder;
      $('submit-btn').textContent = s.submitBtn;
      $('back-btn').textContent = s.backTgBtn;
      $('res-title').textContent = s.resultTitle;
      $('lbl-ok').textContent = s.lblSuccess;
      $('lbl-dup').textContent = s.lblDuplicate;
      $('lbl-fail').textContent = s.lblFailed;
      $('res-hint').textContent = s.nextHint;
      document.querySelectorAll('#lang-bar button').forEach((b) => {
        b.classList.toggle('active', b.dataset.lang === lang);
      });
    }

    $('lang-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-lang]');
      if (!btn) return;
      lang = btn.dataset.lang;
      renderLang();
    });

    $('file-input').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      $('raw-input').value = await f.text();
      e.target.value = '';
    });

    $('submit-btn').addEventListener('click', async () => {
      const s = STRINGS[lang] || STRINGS.vi;
      const rawText = $('raw-input').value.trim();
      $('err-box').hidden = true;
      if (!rawText) {
        $('err-box').textContent = s.emptyErr;
        $('err-box').hidden = false;
        return;
      }

      $('submit-btn').disabled = true;
      $('submit-btn').textContent = s.submittingBtn;
      try {
        const res = await fetch('/tg-import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: TOKEN, rawText, lang }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));

        $('num-ok').textContent = String(data.createdCount || 0);
        $('num-dup').textContent = String(data.duplicateCount || 0);
        $('num-fail').textContent = String(data.failedCount || 0);
        $('result-box').hidden = false;
        if (data.createdCount > 0) {
          $('raw-input').value = '';
        }
      } catch (err) {
        $('err-box').textContent = err.message;
        $('err-box').hidden = false;
      } finally {
        $('submit-btn').disabled = false;
        $('submit-btn').textContent = s.submitBtn;
      }
    });

    renderLang();
  </script>
</body>
</html>`;
}

export function createTelegramImportRouter({
  storageInstance = defaultStorage,
  onCustomerImported,
} = {}) {
  const router = express.Router();
  const limiter = createHttpRateLimiter({
    windowMs: 60_000,
    max: config.authRateLimitPerMin,
    keyPrefix: 'tg-import',
  });

  router.use(limiter);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  router.get('/', (req, res) => {
    const token = String(req.query.token || '');
    try {
      const session = verifyCustomerImportToken(token);
      res.status(200).send(
        renderImportPage({
          token,
          telegramUserId: session.telegramUserId,
          initialLang: session.lang,
        }),
      );
    } catch (err) {
      res.status(400).send(
        renderImportPage({
          token: '',
          telegramUserId: '',
          initialLang: 'vi',
          errorMessage: redactSensitive(err.message),
        }),
      );
    }
  });

  router.post('/', async (req, res) => {
    const token = String(req.body?.token || '');
    const rawText = String(req.body?.rawText || '');

    let session;
    try {
      session = verifyCustomerImportToken(token);
    } catch (err) {
      return res.status(401).json({ error: redactSensitive(err.message) });
    }

    if (!rawText.trim()) {
      return res.status(400).json({ error: 'Vui lòng dán ít nhất 1 dòng dữ liệu tài khoản.' });
    }

    try {
      const summary = await storageInstance.importRawTextForCustomer(
        session.telegramUserId,
        rawText,
      );

      if (
        summary.createdCount === 0 &&
        summary.duplicateCount === 0 &&
        summary.failedCount === 0
      ) {
        return res.status(400).json({ error: 'Vui lòng dán ít nhất 1 dòng dữ liệu tài khoản.' });
      }

      // Clear cached access tokens for any updated emails of this customer
      for (const email of [...summary.createdEmails, ...summary.duplicateEmails]) {
        clearTokenCache(generateMailboxId(`tg:${session.telegramUserId}`, email));
      }

      if (typeof onCustomerImported === 'function') {
        Promise.resolve(
          onCustomerImported({
            telegramUserId: session.telegramUserId,
            chatId: session.chatId,
            lang: req.body?.lang || session.lang,
            summary,
          }),
        ).catch((notifyErr) => {
          logger.warn('[tg-import] Failed notifying Telegram chat:', notifyErr.message);
        });
      }

      return res.json({ ok: true, ...summary });
    } catch (err) {
      logger.error('[tg-import] Customer import failed:', err);
      const status = Number(err.status) >= 400 && Number(err.status) < 600 ? err.status : 500;
      return res.status(status).json({
        error: redactSensitive(err.message),
        code: err.code || 'import_failed',
      });
    }
  });

  return router;
}
