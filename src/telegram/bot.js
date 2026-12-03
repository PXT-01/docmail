import { config } from '../config.js';
import { storage as defaultStorage, generateMailboxId } from '../services/storage.js';
import { clearTokenCache } from '../services/oauth.js';
import { fetchMessages, fetchMessageDetail } from '../services/mailService.js';
import { stripHtml } from '../services/otpExtractor.js';
import { SlidingWindowLimiter } from '../middleware/rateLimit.js';
import { logger, redactSensitive } from '../utils/logger.js';
import { BOT_LANGUAGES, bt, detectTelegramLang, getBotLocale } from './i18n.js';
import { TelegramApiClient } from './telegramApi.js';
import { MessageRefStore } from './refStore.js';

const PAGE_SIZE = 5;
const BODY_CHUNK_CHARS = 2600;
const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024; // 2MB
const EMAIL_ONLY_REGEX = /^[^\s@|<>]+@[^\s@|<>]+\.[^\s@|<>]+$/i;

function normalizeEmailCandidate(raw = '') {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/^<+|>+$/g, '')
    .trim();
}

function escapeTgHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function truncateStr(str = '', maxLen = 70) {
  const clean = String(str).replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function splitBodyIntoChunks(text = '', chunkSize = BODY_CHUNK_CHARS) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [''];

  const chunks = [];
  let cursor = 0;
  while (cursor < normalized.length) {
    if (normalized.length - cursor <= chunkSize) {
      chunks.push(normalized.slice(cursor));
      break;
    }
    let splitAt = normalized.lastIndexOf('\n', cursor + chunkSize);
    if (splitAt <= cursor + Math.floor(chunkSize * 0.5)) {
      splitAt = normalized.lastIndexOf(' ', cursor + chunkSize);
    }
    if (splitAt <= cursor) {
      splitAt = cursor + chunkSize;
    }
    chunks.push(normalized.slice(cursor, splitAt).trim());
    cursor = splitAt + 1;
  }
  return chunks.length > 0 ? chunks : [''];
}

function looksLikeImportPayload(text = '') {
  const s = String(text || '').trim();
  if (!s || s.startsWith('/')) return false;
  if (s.includes('|') || s.includes('\t')) return true;
  const nonEmptyLines = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmptyLines.length > 1 && nonEmptyLines.some((l) => l.includes('@'))) {
    return true;
  }
  return false;
}

function formatTelegramTime(iso, lang) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(getBotLocale(lang), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function createTelegramBot({
  storageInstance = defaultStorage,
  telegramClient = new TelegramApiClient(),
  rateMaxPerMin = config.telegramRateLimitPerMin,
} = {}) {
  const userLimiter = new SlidingWindowLimiter({
    windowMs: 60_000,
    max: rateMaxPerMin,
  });
  const refStore = new MessageRefStore();
  let pollingActive = false;
  let pollingOffset = 0;

  async function resolveUserLang(telegramUserId, tgLanguageCode = '') {
    const prefs = await storageInstance.getTelegramPrefs(telegramUserId);
    if (prefs?.lang && BOT_LANGUAGES.some((l) => l.code === prefs.lang)) {
      return prefs.lang;
    }
    const detected = detectTelegramLang(tgLanguageCode);
    await storageInstance.setTelegramPrefs(telegramUserId, { lang: detected });
    return detected;
  }

  function buildMainMenuMarkup(lang) {
    return {
      inline_keyboard: [
        [{ text: bt(lang, 'btnImportData'), callback_data: 'm:imp' }],
        [{ text: bt(lang, 'btnLanguage'), callback_data: 'm:lang' }],
      ],
    };
  }

  function buildMailboxCardMarkup(lang, mbRef) {
    return {
      inline_keyboard: [
        [
          { text: bt(lang, 'btnInbox'), callback_data: `b:${mbRef}:in:1` },
          { text: bt(lang, 'btnJunk'), callback_data: `b:${mbRef}:jk:1` },
        ],
        [
          { text: bt(lang, 'btnRefresh'), callback_data: `b:${mbRef}:card` },
          { text: bt(lang, 'btnBack'), callback_data: 'm:home' },
        ],
      ],
    };
  }

  async function showMainMenu({ chatId, messageId = null, lang }) {
    const text = `${bt(lang, 'welcomeTitle')}\n\n${bt(lang, 'welcomeBody')}`;
    const replyMarkup = buildMainMenuMarkup(lang);
    return telegramClient.editOrSend(chatId, messageId, text, { replyMarkup });
  }

  async function showImportPrompt({ chatId, messageId = null, lang }) {
    const text = `${bt(lang, 'importPromptTitle')}\n\n${bt(lang, 'importPromptBody')}`;
    const replyMarkup = {
      inline_keyboard: [[{ text: bt(lang, 'btnBack'), callback_data: 'm:home' }]],
    };
    return telegramClient.editOrSend(chatId, messageId, text, { replyMarkup });
  }

  async function showLanguageMenu({ chatId, messageId = null, lang }) {
    const rows = BOT_LANGUAGES.map((item) => [
      {
        text: `${item.code === lang ? '✓ ' : ''}${item.label}`,
        callback_data: `l:${item.code}`,
      },
    ]);
    rows.push([{ text: bt(lang, 'btnBack'), callback_data: 'm:home' }]);

    return telegramClient.editOrSend(chatId, messageId, bt(lang, 'langTitle'), {
      replyMarkup: { inline_keyboard: rows },
    });
  }

  async function handleDirectImport({ telegramUserId, chatId, lang, rawText }) {
    let summary;
    try {
      summary = await storageInstance.importRawTextUnified(rawText);
    } catch (err) {
      logger.error('[telegram] Direct import failed:', err);
      const errText = bt(lang, 'errFetchMail', {
        reason: escapeTgHtml(truncateStr(redactSensitive(err.message), 140)),
      });
      return telegramClient.sendMessage(chatId, errText, {
        replyMarkup: buildMainMenuMarkup(lang),
      });
    }

    if (
      summary.createdCount === 0 &&
      summary.duplicateCount === 0 &&
      summary.failedCount === 0
    ) {
      return telegramClient.sendMessage(chatId, bt(lang, 'invalidInputHint'), {
        replyMarkup: buildMainMenuMarkup(lang),
      });
    }

    const validEmails = Array.from(
      new Set([...summary.createdEmails, ...summary.duplicateEmails]),
    );
    for (const email of validEmails) {
      clearTokenCache(generateMailboxId(email));
    }

    const statsText = bt(lang, 'importNotifyStats', {
      created: summary.createdCount,
      duplicates: summary.duplicateCount,
      failed: summary.failedCount,
    });

    // If a single valid account was pasted, attach its Inbox / Junk Mail buttons immediately!
    if (validEmails.length === 1) {
      const mb = await storageInstance.findByEmail(validEmails[0]);
      if (mb) {
        const mbRef = refStore.putMailbox(telegramUserId, mb.id);
        const label = escapeTgHtml(mb.displayEmail || mb.email);
        const text = `${bt(lang, 'importNotifyTitle')}\n\n${statsText}\n\n${bt(lang, 'mailboxFoundBody', { email: label })}`;
        return telegramClient.sendMessage(chatId, text, {
          replyMarkup: buildMailboxCardMarkup(lang, mbRef),
        });
      }
    }

    let extraBlock = '';
    if (validEmails.length > 0) {
      const sample = validEmails
        .slice(0, 8)
        .map((e) => `  • <code>${escapeTgHtml(e)}</code>`)
        .join('\n');
      const moreCount = validEmails.length - 8;
      const moreLine = moreCount > 0 ? `\n  <i>(+${moreCount})</i>` : '';
      extraBlock = `\n\n${sample}${moreLine}\n${bt(lang, 'importNotifyReady')}`;
    } else if (summary.failedLines.length > 0) {
      const firstErr = escapeTgHtml(
        truncateStr(redactSensitive(summary.failedLines[0].error || ''), 120),
      );
      extraBlock = firstErr ? `\n\n⚠️ ${firstErr}` : '';
    }

    const fullText = `${bt(lang, 'importNotifyTitle')}\n\n${statsText}${extraBlock}`;
    return telegramClient.sendMessage(chatId, fullText, {
      replyMarkup: buildMainMenuMarkup(lang),
    });
  }

  async function handleEmailLookup({ telegramUserId, chatId, messageId = null, lang, emailQuery }) {
    let mb;
    try {
      mb = await storageInstance.findByEmail(emailQuery);
    } catch (err) {
      logger.error('[telegram] Storage lookup error:', err);
      const errText = bt(lang, 'errFetchMail', {
        reason: escapeTgHtml(truncateStr(redactSensitive(err.message), 120)),
      });
      return telegramClient.editOrSend(chatId, messageId, errText, {
        replyMarkup: buildMainMenuMarkup(lang),
      });
    }

    if (!mb) {
      const text = bt(lang, 'mailboxNotFound', {
        email: escapeTgHtml(emailQuery.trim()),
      });
      return telegramClient.editOrSend(chatId, messageId, text, {
        replyMarkup: {
          inline_keyboard: [
            [{ text: bt(lang, 'btnImportData'), callback_data: 'm:imp' }],
            [{ text: bt(lang, 'btnBack'), callback_data: 'm:home' }],
          ],
        },
      });
    }

    const mbRef = refStore.putMailbox(telegramUserId, mb.id);
    const label = escapeTgHtml(mb.displayEmail || mb.email);
    const text = `${bt(lang, 'mailboxFoundTitle')}\n\n${bt(lang, 'mailboxFoundBody', { email: label })}`;
    return telegramClient.editOrSend(chatId, messageId, text, {
      replyMarkup: buildMailboxCardMarkup(lang, mbRef),
    });
  }

  async function showMailboxCardByRef({ telegramUserId, chatId, messageId = null, lang, mbRef }) {
    const mailboxId = refStore.getMailbox(telegramUserId, mbRef);
    const mb = mailboxId ? await storageInstance.getById(mailboxId) : null;

    if (!mb) {
      return telegramClient.editOrSend(chatId, messageId, bt(lang, 'errMessageExpired'), {
        replyMarkup: {
          inline_keyboard: [[{ text: bt(lang, 'btnBack'), callback_data: 'm:home' }]],
        },
      });
    }

    const label = escapeTgHtml(mb.displayEmail || mb.email);
    const text = `${bt(lang, 'mailboxFoundTitle')}\n\n${bt(lang, 'mailboxFoundBody', { email: label })}`;
    return telegramClient.editOrSend(chatId, messageId, text, {
      replyMarkup: buildMailboxCardMarkup(lang, mbRef),
    });
  }

  async function showFolderView({
    telegramUserId,
    chatId,
    messageId = null,
    lang,
    mbRef,
    mode, // 'in' | 'jk'
    page = 1,
  }) {
    const mailboxId = refStore.getMailbox(telegramUserId, mbRef);
    const mb = mailboxId ? await storageInstance.getById(mailboxId) : null;

    if (!mb) {
      return telegramClient.editOrSend(chatId, messageId, bt(lang, 'errMessageExpired'), {
        replyMarkup: {
          inline_keyboard: [[{ text: bt(lang, 'btnBack'), callback_data: 'm:home' }]],
        },
      });
    }

    const safePage = Math.max(1, Number(page) || 1);
    const folder = mode === 'jk' ? 'junk' : 'inbox';
    const titleKey = mode === 'jk' ? 'folderJunkTitle' : 'folderInboxTitle';
    const currentListCb = `b:${mbRef}:${mode}:${safePage}`;
    const backToCardCb = `b:${mbRef}:card`;

    try {
      const data = await fetchMessages(mb, {
        folder,
        page: safePage,
        limit: PAGE_SIZE,
        all: false,
        storageInstance,
      });

      const messages = (data.messages || []).slice(0, PAGE_SIZE);
      const lines = [
        `${bt(lang, titleKey)} — <code>${escapeTgHtml(mb.displayEmail || mb.email)}</code>`,
        `<i>${escapeTgHtml(bt(lang, 'pageInfo', { page: safePage }))}</i>`,
        '',
      ];

      const itemButtons = [];

      if (messages.length === 0) {
        lines.push(bt(lang, 'emptyFolder'));
      } else {
        messages.forEach((msg, idx) => {
          const num = idx + 1;
          const dot = msg.isRead ? '⚪' : '🔵';
          const sender = truncateStr(
            msg.from?.name || msg.from?.address || bt(lang, 'detailUnknownSender'),
            36,
          );
          const subject = truncateStr(msg.subject || bt(lang, 'detailNoSubject'), 68);
          const timeStr = formatTelegramTime(msg.date, lang);
          const otpBadge = msg.otpCodes?.[0]
            ? ` · 🔑 <code>${escapeTgHtml(msg.otpCodes[0])}</code>`
            : '';

          lines.push(
            `<b>${num}.</b> ${dot} <b>${escapeTgHtml(subject)}</b>\n    👤 ${escapeTgHtml(sender)}${timeStr ? ` · 🕒 ${escapeTgHtml(timeStr)}` : ''}${otpBadge}`,
          );

          const shortRef = refStore.put(telegramUserId, {
            mailboxId: mb.id,
            folder: msg.folder || folder,
            messageId: msg.id,
            backData: currentListCb,
          });
          itemButtons.push({
            text: `📧 ${num}`,
            callback_data: `v:${shortRef}`,
          });
        });

        lines.push(`\n<i>${escapeTgHtml(bt(lang, 'selectEmailHint'))}</i>`);
      }

      const keyboard = [];
      if (itemButtons.length > 0) {
        keyboard.push(itemButtons);
      }

      const navRow = [];
      if (safePage > 1) {
        navRow.push({
          text: bt(lang, 'btnPrev'),
          callback_data: `b:${mbRef}:${mode}:${safePage - 1}`,
        });
      }
      navRow.push({ text: bt(lang, 'btnRefresh'), callback_data: currentListCb });
      if (data.hasMore) {
        navRow.push({
          text: bt(lang, 'btnNext'),
          callback_data: `b:${mbRef}:${mode}:${safePage + 1}`,
        });
      }
      keyboard.push(navRow);
      keyboard.push([{ text: bt(lang, 'btnBack'), callback_data: backToCardCb }]);

      return telegramClient.editOrSend(chatId, messageId, lines.join('\n'), {
        replyMarkup: { inline_keyboard: keyboard },
      });
    } catch (err) {
      logger.warn('[telegram] Mail list fetch failed:', err.message);
      const errText = bt(lang, 'errFetchMail', {
        reason: escapeTgHtml(truncateStr(redactSensitive(err.message), 120)),
      });
      return telegramClient.editOrSend(chatId, messageId, errText, {
        replyMarkup: {
          inline_keyboard: [
            [
              { text: bt(lang, 'btnRefresh'), callback_data: currentListCb },
              { text: bt(lang, 'btnBack'), callback_data: backToCardCb },
            ],
          ],
        },
      });
    }
  }

  async function showMessageDetail({
    telegramUserId,
    chatId,
    messageId = null,
    lang,
    shortRef,
    part = 1,
  }) {
    const ref = refStore.get(telegramUserId, shortRef);
    if (!ref) {
      return telegramClient.editOrSend(chatId, messageId, bt(lang, 'errMessageExpired'), {
        replyMarkup: {
          inline_keyboard: [[{ text: bt(lang, 'btnBack'), callback_data: 'm:home' }]],
        },
      });
    }

    const mb = await storageInstance.getById(ref.mailboxId);
    if (!mb) {
      return telegramClient.editOrSend(chatId, messageId, bt(lang, 'errMessageExpired'), {
        replyMarkup: {
          inline_keyboard: [[{ text: bt(lang, 'btnBack'), callback_data: 'm:home' }]],
        },
      });
    }

    try {
      const detail = await fetchMessageDetail(mb, {
        folder: ref.folder,
        messageId: ref.messageId,
        storageInstance,
      });

      const fromStr = detail.from?.name
        ? `${detail.from.name} <${detail.from.address}>`
        : detail.from?.address || bt(lang, 'detailUnknownSender');
      const subjectStr = detail.subject || bt(lang, 'detailNoSubject');
      const dateStr = formatTelegramTime(detail.date, lang);
      const rawBody = detail.text || stripHtml(detail.html) || bt(lang, 'detailEmptyBody');
      const chunks = splitBodyIntoChunks(rawBody, BODY_CHUNK_CHARS);
      const totalParts = chunks.length;
      const safePart = Math.min(Math.max(1, Number(part) || 1), totalParts);

      const headerLines = [
        `📧 <b>${escapeTgHtml(subjectStr)}</b>`,
        `👤 <b>${escapeTgHtml(bt(lang, 'detailFrom'))}:</b> ${escapeTgHtml(fromStr)}`,
      ];
      if (dateStr) {
        headerLines.push(
          `🕒 <b>${escapeTgHtml(bt(lang, 'detailTime'))}:</b> ${escapeTgHtml(dateStr)}`,
        );
      }
      if (detail.otpCodes?.length > 0) {
        const otpHtml = detail.otpCodes.map((c) => `<code>${escapeTgHtml(c)}</code>`).join('  ');
        headerLines.push(`🔑 <b>${escapeTgHtml(bt(lang, 'detailOtp'))}:</b> ${otpHtml}`);
      }
      if (totalParts > 1) {
        headerLines.push(bt(lang, 'detailPartInfo', { part: safePart, totalParts }));
      }

      const bodyHtml = escapeTgHtml(chunks[safePart - 1] || bt(lang, 'detailEmptyBody'));
      const fullText = `${headerLines.join('\n')}\n\n${bodyHtml}`;

      const keyboard = [];
      if (totalParts > 1) {
        const partRow = [];
        if (safePart > 1) {
          partRow.push({
            text: bt(lang, 'btnPartPrev'),
            callback_data: `vb:${shortRef}:${safePart - 1}`,
          });
        }
        if (safePart < totalParts) {
          partRow.push({
            text: bt(lang, 'btnPartNext'),
            callback_data: `vb:${shortRef}:${safePart + 1}`,
          });
        }
        if (partRow.length > 0) keyboard.push(partRow);
      }

      keyboard.push([
        { text: bt(lang, 'btnRefresh'), callback_data: `vb:${shortRef}:${safePart}` },
        { text: bt(lang, 'btnBack'), callback_data: ref.backData || 'm:home' },
      ]);

      return telegramClient.editOrSend(chatId, messageId, fullText, {
        replyMarkup: { inline_keyboard: keyboard },
      });
    } catch (err) {
      logger.warn('[telegram] Message detail fetch failed:', err.message);
      const errText = bt(lang, 'errFetchMail', {
        reason: escapeTgHtml(truncateStr(redactSensitive(err.message), 120)),
      });
      return telegramClient.editOrSend(chatId, messageId, errText, {
        replyMarkup: {
          inline_keyboard: [
            [{ text: bt(lang, 'btnBack'), callback_data: ref.backData || 'm:home' }],
          ],
        },
      });
    }
  }

  async function handleDocumentImport({ telegramUserId, chatId, lang, doc }) {
    if (Number(doc.file_size || 0) > MAX_IMPORT_FILE_BYTES) {
      return telegramClient.sendMessage(chatId, bt(lang, 'errFileTooLarge'), {
        replyMarkup: buildMainMenuMarkup(lang),
      });
    }

    try {
      const fileInfo = await telegramClient.getFile(doc.file_id);
      if (!fileInfo?.file_path) {
        throw new Error('Không đọc được đường dẫn file từ Telegram.');
      }
      const content = await telegramClient.downloadFileText(fileInfo.file_path);
      return await handleDirectImport({
        telegramUserId,
        chatId,
        lang,
        rawText: content,
      });
    } catch (err) {
      logger.warn('[telegram] Document import failed:', err.message);
      const errText = bt(lang, 'errFetchMail', {
        reason: escapeTgHtml(truncateStr(redactSensitive(err.message), 120)),
      });
      return telegramClient.sendMessage(chatId, errText, {
        replyMarkup: buildMainMenuMarkup(lang),
      });
    }
  }

  async function handleMessage(msg) {
    if (!msg?.from?.id || !msg?.chat?.id) return;

    const telegramUserId = String(msg.from.id);
    const chatId = msg.chat.id;
    const lang = await resolveUserLang(telegramUserId, msg.from.language_code);

    if (msg.chat.type && msg.chat.type !== 'private') {
      await telegramClient.sendMessage(chatId, bt(lang, 'privateChatOnly'));
      return;
    }

    const rate = userLimiter.check(telegramUserId);
    if (!rate.allowed) {
      await telegramClient.sendMessage(
        chatId,
        bt(lang, 'rateLimited', { seconds: rate.retryAfterSec }),
      );
      return;
    }

    // 1. Direct .txt / .csv file upload in Telegram chat
    if (msg.document?.file_id) {
      const fileName = String(msg.document.file_name || '').toLowerCase();
      const mimeType = String(msg.document.mime_type || '').toLowerCase();
      if (
        fileName.endsWith('.txt') ||
        fileName.endsWith('.csv') ||
        mimeType.startsWith('text/')
      ) {
        await handleDocumentImport({ telegramUserId, chatId, lang, doc: msg.document });
        return;
      }
    }

    const rawText = String(msg.text || '').trim();
    if (!rawText) {
      await telegramClient.sendMessage(chatId, bt(lang, 'invalidInputHint'), {
        replyMarkup: buildMainMenuMarkup(lang),
      });
      return;
    }

    // 2. Slash commands (/start, /menu, /import [optional lines], /lang)
    if (rawText.startsWith('/')) {
      const firstToken = rawText.split(/\s+/)[0];
      const cmd = firstToken.split('@')[0].toLowerCase();
      const remainder = rawText.slice(firstToken.length).trim();

      switch (cmd) {
        case '/start':
        case '/menu':
          await showMainMenu({ chatId, lang });
          return;
        case '/import':
          if (remainder && looksLikeImportPayload(remainder)) {
            await handleDirectImport({ telegramUserId, chatId, lang, rawText: remainder });
          } else {
            await showImportPrompt({ chatId, lang });
          }
          return;
        case '/lang':
        case '/language':
          await showLanguageMenu({ chatId, lang });
          return;
        default:
          await telegramClient.sendMessage(chatId, bt(lang, 'invalidInputHint'), {
            replyMarkup: buildMainMenuMarkup(lang),
          });
          return;
      }
    }

    // 3. Direct token paste in chat (single or multiline email|password|refresh_token|client_id)
    if (looksLikeImportPayload(rawText)) {
      await handleDirectImport({ telegramUserId, chatId, lang, rawText });
      return;
    }

    // 4. Direct email lookup when user sends an email address
    const emailCandidate = normalizeEmailCandidate(rawText);
    if (EMAIL_ONLY_REGEX.test(emailCandidate)) {
      await handleEmailLookup({
        telegramUserId,
        chatId,
        lang,
        emailQuery: emailCandidate,
      });
      return;
    }

    await telegramClient.sendMessage(chatId, bt(lang, 'invalidInputHint'), {
      replyMarkup: buildMainMenuMarkup(lang),
    });
  }

  async function handleCallbackQuery(cb) {
    if (!cb?.from?.id || !cb?.message?.chat?.id) return;

    const telegramUserId = String(cb.from.id);
    const chatId = cb.message.chat.id;
    const messageId = cb.message.message_id;
    const lang = await resolveUserLang(telegramUserId, cb.from.language_code);

    if (cb.message.chat.type && cb.message.chat.type !== 'private') {
      await telegramClient.answerCallbackQuery(cb.id, {
        text: bt(lang, 'privateChatOnly'),
        showAlert: true,
      });
      return;
    }

    const rate = userLimiter.check(telegramUserId);
    if (!rate.allowed) {
      await telegramClient.answerCallbackQuery(cb.id, {
        text: bt(lang, 'rateLimited', { seconds: rate.retryAfterSec }),
        showAlert: true,
      });
      return;
    }

    const data = String(cb.data || '');

    if (data === 'm:home') {
      await telegramClient.answerCallbackQuery(cb.id);
      await showMainMenu({ chatId, messageId, lang });
      return;
    }

    if (data === 'm:imp') {
      await telegramClient.answerCallbackQuery(cb.id);
      await showImportPrompt({ chatId, messageId, lang });
      return;
    }

    if (data === 'm:lang') {
      await telegramClient.answerCallbackQuery(cb.id);
      await showLanguageMenu({ chatId, messageId, lang });
      return;
    }

    if (data.startsWith('l:')) {
      const nextLang = data.slice(2);
      if (BOT_LANGUAGES.some((l) => l.code === nextLang)) {
        await storageInstance.setTelegramPrefs(telegramUserId, { lang: nextLang });
        await telegramClient.answerCallbackQuery(cb.id, {
          text: bt(nextLang, 'langUpdated'),
        });
        await showMainMenu({ chatId, messageId, lang: nextLang });
      }
      return;
    }

    // Mailbox card & folder actions: b:<mbRef>:card | b:<mbRef>:in:<page> | b:<mbRef>:jk:<page>
    if (data.startsWith('b:')) {
      const parts = data.split(':');
      const mbRef = parts[1];
      const action = parts[2];

      if (action === 'card') {
        await telegramClient.answerCallbackQuery(cb.id, {
          text: bt(lang, 'refreshedToast'),
        });
        await showMailboxCardByRef({ telegramUserId, chatId, messageId, lang, mbRef });
        return;
      }

      if (action === 'in' || action === 'jk') {
        await telegramClient.answerCallbackQuery(cb.id);
        await showFolderView({
          telegramUserId,
          chatId,
          messageId,
          lang,
          mbRef,
          mode: action,
          page: Number(parts[3]) || 1,
        });
        return;
      }
    }

    if (data.startsWith('v:')) {
      const shortRef = data.slice(2);
      await telegramClient.answerCallbackQuery(cb.id);
      await showMessageDetail({
        telegramUserId,
        chatId,
        messageId,
        lang,
        shortRef,
        part: 1,
      });
      return;
    }

    if (data.startsWith('vb:')) {
      const [, shortRef, partStr] = data.split(':');
      await telegramClient.answerCallbackQuery(cb.id, {
        text: bt(lang, 'refreshedToast'),
      });
      await showMessageDetail({
        telegramUserId,
        chatId,
        messageId,
        lang,
        shortRef,
        part: Number(partStr) || 1,
      });
      return;
    }

    await telegramClient.answerCallbackQuery(cb.id);
  }

  async function handleUpdate(update) {
    if (!update || typeof update !== 'object') return;
    try {
      if (update.message) {
        await handleMessage(update.message);
      } else if (update.callback_query) {
        await handleCallbackQuery(update.callback_query);
      }
    } catch (err) {
      logger.error('[telegram] Unhandled update error:', err);
    }
  }

  async function notifyCustomerImported({ telegramUserId, chatId, lang: formLang, summary }) {
    if (!telegramClient.isConfigured()) return;
    const lang = formLang || (await resolveUserLang(telegramUserId));

    const statsText = bt(lang, 'importNotifyStats', {
      created: summary.createdCount,
      duplicates: summary.duplicateCount,
      failed: summary.failedCount,
    });

    const sampleEmails = summary.createdEmails
      .slice(0, 5)
      .map((e) => `  • <code>${escapeTgHtml(e)}</code>`)
      .join('\n');
    const sampleBlock = sampleEmails ? `\n\n${sampleEmails}` : '';

    const fullText = `${bt(lang, 'importNotifyTitle')}\n\n${statsText}${sampleBlock}\n${bt(lang, 'importNotifyReady')}`;
    await telegramClient.sendMessage(chatId, fullText, {
      replyMarkup: buildMainMenuMarkup(lang),
    });
  }

  async function notifyOAuthConnected({ telegramUserId, chatId, lang: stateLang, mailbox }) {
    if (!telegramClient.isConfigured() || !mailbox) return;
    const lang = stateLang || (await resolveUserLang(telegramUserId));
    await handleEmailLookup({
      telegramUserId,
      chatId,
      lang,
      emailQuery: mailbox.displayEmail || mailbox.email,
    });
  }

  async function initializeDelivery() {
    if (!config.enableBot || !telegramClient.isConfigured()) {
      return;
    }

    await telegramClient.setMyCommands().catch((err) => {
      logger.warn('[telegram] Could not register bot commands:', err.message);
    });

    if (config.telegramMode === 'polling') {
      await telegramClient.deleteWebhook().catch(() => {});
      startPolling();
      logger.info('[telegram] Bot started in long-polling mode.');
      return;
    }

    if (config.telegramAutoSetWebhook && config.publicUrl.startsWith('https://')) {
      const webhookUrl = `${config.publicUrl}${config.telegramWebhookPath}`;
      try {
        await telegramClient.setWebhook(webhookUrl, config.telegramWebhookSecret);
        logger.info(`[telegram] Webhook registered at ${webhookUrl}`);
      } catch (err) {
        logger.error('[telegram] Automatic setWebhook failed:', err);
      }
    } else if (config.telegramMode === 'webhook') {
      logger.info(
        `[telegram] Webhook endpoint ready at ${config.telegramWebhookPath} (set PUBLIC_URL=https://... to auto-register with Telegram).`,
      );
    }
  }

  function startPolling() {
    if (pollingActive) return;
    pollingActive = true;

    const loop = async () => {
      while (pollingActive) {
        try {
          const updates = await telegramClient.getUpdates({
            offset: pollingOffset,
            timeoutSec: 20,
          });
          for (const upd of updates || []) {
            pollingOffset = Math.max(pollingOffset, (upd.update_id || 0) + 1);
            await handleUpdate(upd);
          }
        } catch (err) {
          logger.warn('[telegram] Polling error, retrying in 4s:', err.message);
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
    };
    loop();
  }

  function stopPolling() {
    pollingActive = false;
  }

  return {
    handleUpdate,
    notifyCustomerImported,
    notifyOAuthConnected,
    initializeDelivery,
    startPolling,
    stopPolling,
    refStore,
  };
}
