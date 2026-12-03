import { config } from '../config.js';
import { storage as defaultStorage, generateMailboxId } from '../services/storage.js';
import { clearTokenCache } from '../services/oauth.js';
import { fetchMessages, fetchMessageDetail } from '../services/mailService.js';
import { SlidingWindowLimiter } from '../middleware/rateLimit.js';
import { logger, redactSensitive } from '../utils/logger.js';
import { BOT_LANGUAGES, bt, detectTelegramLang, getBotLocale } from './i18n.js';
import { TelegramApiClient } from './telegramApi.js';
import { MessageRefStore } from './refStore.js';

const PAGE_SIZE = 5;
const BODY_CHUNK_CHARS = 2200;
const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024; // 2MB
const EMAIL_ONLY_REGEX = /^[^\s@|<>]+@[^\s@|<>]+\.[^\s@|<>]+$/i;
const DIVIDER = '━━━━━━━━━━━━━━━━━━';

const NAMED_HTML_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  ndash: '–',
  mdash: '—',
  bull: '•',
  middot: '·',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  zwnj: '',
  zwj: '',
  shy: '',
};

const ACTION_LINK_KEYWORDS =
  /\b(verify|confirm|reset|activate|login|sign\s*in|approve|security|unlock|recover|code|xác\s*minh|xác\s*nhận|kích\s*hoạt|đặt\s*lại|đăng\s*nhập|bảo\s*mật|mở\s*khóa|confirmar|verificar|ativar|redefinir)\b/i;

function stripInvisibleSpacers(str = '') {
  return String(str || '').replace(
    /[\u034F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+/g,
    '',
  );
}

function decodeHtmlEntities(input = '') {
  return String(input || '').replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,10});/g, (full, ent) => {
    const lower = ent.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)) {
      return NAMED_HTML_ENTITIES[lower];
    }
    if (lower.startsWith('#x')) {
      const code = parseInt(lower.slice(2), 16);
      if (Number.isFinite(code) && code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return '';
    }
    if (lower.startsWith('#')) {
      const code = parseInt(lower.slice(1), 10);
      if (code === 9 || code === 10) return '\n';
      if (Number.isFinite(code) && code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return '';
    }
    return full;
  });
}

function normalizeMultiParagraphText(raw = '') {
  const cleaned = stripInvisibleSpacers(decodeHtmlEntities(raw)).replace(/\r\n?/g, '\n');
  const lines = cleaned.split('\n').map((line) => line.replace(/[ \t\f\v\u00A0]+/g, ' ').trim());

  const out = [];
  let blankStreak = 0;
  let prevLine = '';

  for (const line of lines) {
    if (!line) {
      if (out.length > 0 && blankStreak === 0) {
        out.push('');
        blankStreak = 1;
      }
      continue;
    }
    // Avoid repeating identical decorative divider lines back-to-back
    if (/^[─━\-_=*]{5,}$/.test(line) && /^[─━\-_=*]{5,}$/.test(prevLine)) {
      continue;
    }
    out.push(line);
    blankStreak = 0;
    prevLine = line;
  }

  while (out.length > 0 && out[out.length - 1] === '') {
    out.pop();
  }

  return out.join('\n');
}

function htmlToReadableText(html = '') {
  if (!html || !String(html).trim()) return '';

  let s = String(html);

  // 1. Remove comments (including Outlook <!--[if mso]>...<![endif]-->) and non-visible blocks
  s = s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script|noscript|svg|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(meta|link)\b[^>]*\/?>/gi, '');

  // 2. Preserve important action/verification links while keeping marketing footers clean
  s = s.replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, rawHref, inner) => {
    const href = decodeHtmlEntities(rawHref).trim();
    const label = normalizeMultiParagraphText(String(inner).replace(/<[^>]+>/g, ' ')).replace(/\n+/g, ' ').trim();

    if (!/^https?:\/\//i.test(href)) {
      return label ? ` ${label} ` : ' ';
    }
    if (!label) {
      return href.length <= 120 ? ` ${href} ` : ' ';
    }
    if (label.includes('http://') || label.includes('https://')) {
      return ` ${label} `;
    }
    if (ACTION_LINK_KEYWORDS.test(label) && href.length <= 600) {
      return `\n${label}: ${href}\n`;
    }
    if (href.length <= 80 && !/unsubscribe|privacy|terms|preferences|opt[-_]?out/i.test(href + ' ' + label)) {
      return ` ${label} (${href}) `;
    }
    return ` ${label} `;
  });

  // 3. Convert structural HTML elements into natural line & paragraph breaks
  s = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\b[^>]*\/?>/gi, '\n───────────────\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/(td|th)>/gi, '   ')
    .replace(/<\/?(p|div|section|article|header|footer|main|blockquote|pre|h[1-6]|tr|table|ul|ol)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');

  return normalizeMultiParagraphText(s);
}

function formatEmailBodyText(detail) {
  if (detail?.html && String(detail.html).trim()) {
    const fromHtml = htmlToReadableText(detail.html);
    if (fromHtml) return fromHtml;
  }
  if (detail?.text && String(detail.text).trim()) {
    return normalizeMultiParagraphText(detail.text);
  }
  return '';
}

function escapeTgHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(str = '') {
  return escapeTgHtml(str).replace(/"/g, '&quot;');
}

/**
 * Escapes plain text safely for Telegram HTML mode while turning long raw URLs
 * into sleek 1-line clickable links (`🔗 domain.com/...`) so they never wrap across 8+ lines.
 */
function renderChunkAsTelegramHtml(chunk = '', lang = 'vi') {
  const text = String(chunk || '');
  if (!text) return '';

  const urlRegex = /https?:\/\/[^\s<>"']+/gi;
  let out = '';
  let lastIdx = 0;
  let match;

  while ((match = urlRegex.exec(text)) !== null) {
    out += escapeTgHtml(text.slice(lastIdx, match.index));

    let rawUrl = match[0];
    let trailing = '';
    const trailMatch = rawUrl.match(/[).,;:!?]+$/);
    if (trailMatch) {
      trailing = trailMatch[0];
      rawUrl = rawUrl.slice(0, -trailing.length);
    }

    if (rawUrl.length > 68) {
      try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.replace(/^www\./i, '');
        const label = `${bt(lang, 'openLinkLabel')} (${host})`;
        out += `<a href="${escapeAttr(rawUrl)}">🔗 ${escapeTgHtml(label)}</a>${escapeTgHtml(trailing)}`;
      } catch {
        out += escapeTgHtml(match[0]);
      }
    } else {
      out += escapeTgHtml(match[0]);
    }

    lastIdx = match.index + match[0].length;
  }

  out += escapeTgHtml(text.slice(lastIdx));
  return out;
}

function normalizeEmailCandidate(raw = '') {
  return stripInvisibleSpacers(raw)
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/^<+|>+$/g, '')
    .trim();
}

function truncateStr(str = '', maxLen = 70) {
  const clean = stripInvisibleSpacers(decodeHtmlEntities(str)).replace(/\s+/g, ' ').trim();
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
    let splitAt = normalized.lastIndexOf('\n\n', cursor + chunkSize);
    if (splitAt <= cursor + Math.floor(chunkSize * 0.45)) {
      splitAt = normalized.lastIndexOf('\n', cursor + chunkSize);
    }
    if (splitAt <= cursor + Math.floor(chunkSize * 0.45)) {
      splitAt = normalized.lastIndexOf(' ', cursor + chunkSize);
    }
    if (splitAt <= cursor) {
      splitAt = cursor + chunkSize;
    }
    chunks.push(normalized.slice(cursor, splitAt).trim());
    cursor = splitAt + 1;
    while (cursor < normalized.length && normalized[cursor] === '\n') {
      cursor += 1;
    }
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

function formatShortListTime(iso, lang) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(getBotLocale(lang), {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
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
        [
          { text: bt(lang, 'btnImportData'), callback_data: 'm:imp' },
          { text: bt(lang, 'btnLanguage'), callback_data: 'm:lang' },
        ],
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
          { text: bt(lang, 'btnMainMenu'), callback_data: 'm:home' },
        ],
      ],
    };
  }

  async function showMainMenu({ chatId, messageId = null, lang }) {
    const text = `${bt(lang, 'welcomeTitle')}\n${bt(lang, 'welcomeBody')}`;
    const replyMarkup = buildMainMenuMarkup(lang);
    return telegramClient.editOrSend(chatId, messageId, text, { replyMarkup });
  }

  async function showImportPrompt({ chatId, messageId = null, lang }) {
    const text = `${bt(lang, 'importPromptTitle')}\n${bt(lang, 'importPromptBody')}`;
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

    if (validEmails.length === 1) {
      const mb = await storageInstance.findByEmail(validEmails[0]);
      if (mb) {
        const mbRef = refStore.putMailbox(telegramUserId, mb.id);
        const label = escapeTgHtml(mb.displayEmail || mb.email);
        const text = `${bt(lang, 'importNotifyTitle')}\n${statsText}\n\n${bt(lang, 'mailboxFoundCard', { email: label })}`;
        return telegramClient.sendMessage(chatId, text, {
          replyMarkup: buildMailboxCardMarkup(lang, mbRef),
        });
      }
    }

    let extraBlock = '';
    if (validEmails.length > 0) {
      const sample = validEmails
        .slice(0, 8)
        .map((e, i) => `${i + 1}. <code>${escapeTgHtml(e)}</code>`)
        .join('\n');
      const moreCount = validEmails.length - 8;
      const moreLine = moreCount > 0 ? `\n<i>… (+${moreCount})</i>` : '';
      extraBlock = `\n\n${sample}${moreLine}\n\n${bt(lang, 'importNotifyReady')}`;
    } else if (summary.failedLines.length > 0) {
      const firstErr = escapeTgHtml(
        truncateStr(redactSensitive(summary.failedLines[0].error || ''), 120),
      );
      extraBlock = firstErr ? `\n\n⚠️ ${firstErr}` : '';
    }

    const fullText = `${bt(lang, 'importNotifyTitle')}\n${statsText}${extraBlock}`;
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
            [
              { text: bt(lang, 'btnImportData'), callback_data: 'm:imp' },
              { text: bt(lang, 'btnMainMenu'), callback_data: 'm:home' },
            ],
          ],
        },
      });
    }

    const mbRef = refStore.putMailbox(telegramUserId, mb.id);
    const label = escapeTgHtml(mb.displayEmail || mb.email);
    const text = `${bt(lang, 'mailboxFoundTitle')}\n${bt(lang, 'mailboxFoundCard', { email: label })}`;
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
          inline_keyboard: [[{ text: bt(lang, 'btnMainMenu'), callback_data: 'm:home' }]],
        },
      });
    }

    const label = escapeTgHtml(mb.displayEmail || mb.email);
    const text = `${bt(lang, 'mailboxFoundTitle')}\n${bt(lang, 'mailboxFoundCard', { email: label })}`;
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
          inline_keyboard: [[{ text: bt(lang, 'btnMainMenu'), callback_data: 'm:home' }]],
        },
      });
    }

    const safePage = Math.max(1, Number(page) || 1);
    const folder = mode === 'jk' ? 'junk' : 'inbox';
    const titleKey = mode === 'jk' ? 'folderJunkTitle' : 'folderInboxTitle';
    const otherMode = mode === 'jk' ? 'in' : 'jk';
    const switchLabelKey = mode === 'jk' ? 'btnSwitchInbox' : 'btnSwitchJunk';
    const currentListCb = `b:${mbRef}:${mode}:${safePage}`;
    const switchFolderCb = `b:${mbRef}:${otherMode}:1`;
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
      const totalNum = typeof data.total === 'number' ? data.total : null;
      const totalPages =
        totalNum !== null && totalNum > 0 ? Math.max(1, Math.ceil(totalNum / PAGE_SIZE)) : null;

      const metaParts = [];
      if (totalNum !== null) {
        metaParts.push(bt(lang, 'folderTotalLabel', { total: totalNum }));
      }
      metaParts.push(
        totalPages
          ? bt(lang, 'pageOfTotal', { page: safePage, totalPages })
          : bt(lang, 'pageInfo', { page: safePage }),
      );

      const headerBlock = [
        bt(lang, titleKey),
        `📧 <code>${escapeTgHtml(mb.displayEmail || mb.email)}</code>`,
        `📊 ${metaParts.join('  ·  ')}`,
        DIVIDER,
      ].join('\n');

      const itemBlocks = [];
      const itemButtons = [];

      if (messages.length === 0) {
        itemBlocks.push(bt(lang, 'emptyFolder'));
      } else {
        messages.forEach((msg, idx) => {
          const num = idx + 1;
          const statusDot = msg.isRead ? '⚪' : '🔵';
          const attachIcon = msg.hasAttachments ? '📎 ' : '';
          const sender = truncateStr(
            msg.from?.name || msg.from?.address || bt(lang, 'detailUnknownSender'),
            30,
          );
          const subject = truncateStr(msg.subject || bt(lang, 'detailNoSubject'), 62);
          const timeStr = formatShortListTime(msg.date, lang);
          const firstOtp = msg.otpCodes?.[0] || '';
          const snippet = !firstOtp ? truncateStr(msg.preview || '', 56) : '';

          const rowLines = [
            `<b>${num}.</b> ${statusDot} ${attachIcon}<b>${escapeTgHtml(subject)}</b>`,
            `   👤 ${escapeTgHtml(sender)}${timeStr ? `  ·  <i>${escapeTgHtml(timeStr)}</i>` : ''}`,
          ];

          if (firstOtp) {
            rowLines.push(
              `   🔑 OTP: <code>${escapeTgHtml(firstOtp)}</code> <i>(${escapeTgHtml(bt(lang, 'otpCopyHint'))})</i>`,
            );
          } else if (snippet) {
            rowLines.push(`   💬 <i>${escapeTgHtml(snippet)}</i>`);
          }

          itemBlocks.push(rowLines.join('\n'));

          const shortRef = refStore.put(telegramUserId, {
            mailboxId: mb.id,
            folder: msg.folder || folder,
            messageId: msg.id,
            backData: currentListCb,
          });
          itemButtons.push({
            text: firstOtp ? `🔑 ${num}` : `📩 ${num}`,
            callback_data: `v:${shortRef}`,
          });
        });
      }

      const footerHint =
        messages.length > 0 ? `\n${DIVIDER}\n${bt(lang, 'selectEmailHint')}` : '';
      const fullListText = `${headerBlock}\n\n${itemBlocks.join('\n\n')}${footerHint}`;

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
      keyboard.push([
        { text: bt(lang, switchLabelKey), callback_data: switchFolderCb },
        { text: bt(lang, 'btnBack'), callback_data: backToCardCb },
      ]);

      return telegramClient.editOrSend(chatId, messageId, fullListText, {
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
          inline_keyboard: [[{ text: bt(lang, 'btnMainMenu'), callback_data: 'm:home' }]],
        },
      });
    }

    const mb = await storageInstance.getById(ref.mailboxId);
    if (!mb) {
      return telegramClient.editOrSend(chatId, messageId, bt(lang, 'errMessageExpired'), {
        replyMarkup: {
          inline_keyboard: [[{ text: bt(lang, 'btnMainMenu'), callback_data: 'm:home' }]],
        },
      });
    }

    try {
      const detail = await fetchMessageDetail(mb, {
        folder: ref.folder,
        messageId: ref.messageId,
        storageInstance,
      });

      const fromStr =
        detail.from?.name && detail.from?.address && detail.from.name !== detail.from.address
          ? `${detail.from.name} <${detail.from.address}>`
          : detail.from?.address || detail.from?.name || bt(lang, 'detailUnknownSender');
      const subjectStr =
        stripInvisibleSpacers(decodeHtmlEntities(detail.subject || '')).trim() ||
        bt(lang, 'detailNoSubject');
      const dateStr = formatTelegramTime(detail.date, lang);
      const mailboxLabel = mb.displayEmail || mb.email;

      const cleanBody = formatEmailBodyText(detail) || bt(lang, 'detailEmptyBody');
      const chunks = splitBodyIntoChunks(cleanBody, BODY_CHUNK_CHARS);
      const totalParts = chunks.length;
      const safePart = Math.min(Math.max(1, Number(part) || 1), totalParts);

      const metaLines = [
        `👤 <b>${escapeTgHtml(bt(lang, 'detailFrom'))}:</b> ${escapeTgHtml(fromStr)}`,
        `📥 <b>${escapeTgHtml(bt(lang, 'detailTo'))}:</b> <code>${escapeTgHtml(mailboxLabel)}</code>`,
      ];
      if (dateStr) {
        metaLines.push(
          `🕒 <b>${escapeTgHtml(bt(lang, 'detailTime'))}:</b> ${escapeTgHtml(dateStr)}`,
        );
      }
      if (detail.attachments?.length > 0) {
        const attNames = detail.attachments
          .slice(0, 3)
          .map((a) => escapeTgHtml(a.filename || 'file'))
          .join(', ');
        metaLines.push(
          `📎 <b>${escapeTgHtml(bt(lang, 'detailAttachments'))}:</b> ${attNames}`,
        );
      }

      const topBlocks = [
        `📨 <b>${escapeTgHtml(subjectStr)}</b>`,
        `<blockquote>${metaLines.join('\n')}</blockquote>`,
      ];

      if (detail.otpCodes?.length > 0) {
        const otpHtml = detail.otpCodes
          .map((c) => `<code>${escapeTgHtml(c)}</code>`)
          .join('   ');
        topBlocks.push(
          `🔑 <b>${escapeTgHtml(bt(lang, 'detailOtp'))}:</b>  ${otpHtml}  <i>(${escapeTgHtml(bt(lang, 'otpCopyHint'))})</i>`,
        );
      }

      if (totalParts > 1) {
        topBlocks.push(bt(lang, 'detailPartInfo', { part: safePart, totalParts }));
      }

      topBlocks.push(DIVIDER);

      const bodyHtml = renderChunkAsTelegramHtml(
        chunks[safePart - 1] || bt(lang, 'detailEmptyBody'),
        lang,
      );
      const fullText = `${topBlocks.join('\n')}\n\n${bodyHtml}`;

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

    if (looksLikeImportPayload(rawText)) {
      await handleDirectImport({ telegramUserId, chatId, lang, rawText });
      return;
    }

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
      .map((e, i) => `${i + 1}. <code>${escapeTgHtml(e)}</code>`)
      .join('\n');
    const sampleBlock = sampleEmails ? `\n\n${sampleEmails}` : '';

    const fullText = `${bt(lang, 'importNotifyTitle')}\n${statsText}${sampleBlock}\n\n${bt(lang, 'importNotifyReady')}`;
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
