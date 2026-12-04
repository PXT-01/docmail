import { LANGUAGES, translate, getLocaleForLang } from './i18n.js';

const AUTO_REFRESH_SECONDS = 5;
const STORAGE_KEYS = {
  LANG: 'mailbox_lang_v1',
  THEME: 'mailbox_theme_v1',
  LAST_MAILBOX: 'mailbox_last_id_v1',
  HISTORY: 'mailbox_local_history_v1',
  VISITS: 'mailbox_visits_v1',
  READ_KEYS: 'mailbox_read_keys_v1',
};

const EMAIL_ONLY_REGEX = /^[^\s@|<>]+@[^\s@|<>]+\.[^\s@|<>]+$/i;

const state = {
  lang: loadLocal(STORAGE_KEYS.LANG, 'vi'),
  theme: loadLocal(STORAGE_KEYS.THEME, 'light'),
  isAdmin: false,
  adminPasswordConfigured: false,
  activeRailTab: 'accounts', // 'accounts' | 'history'
  mailboxes: [],
  accountsSearch: '',
  selectedMailboxId: null,
  selectedFolder: 'all',
  messages: [],
  totalMessages: 0,
  filterQuery: '',
  selectedMessageKey: null,
  currentMessage: null,
  viewMode: 'html',
  autoRefreshEnabled: true,
  countdown: AUTO_REFRESH_SECONDS,
  countdownTimer: null,
  isFetching: false,
  lastUpdatedTime: null,
  history: loadLocal(STORAGE_KEYS.HISTORY, []),
  visits: loadLocal(STORAGE_KEYS.VISITS, {}),
  readKeys: loadLocal(STORAGE_KEYS.READ_KEYS, {}),
};

const $ = (id) => document.getElementById(id);

const els = {
  brandHome: $('brand-home'),
  activeUrlBar: $('active-url-bar'),
  connStatusDot: $('conn-status-dot'),
  activeEmailText: $('active-email-text'),
  protoBadge: $('proto-badge'),
  btnCopyEmail: $('btn-copy-email'),
  btnCopyLink: $('btn-copy-link'),
  folderTabs: $('folder-tabs'),
  langSwitcher: $('lang-switcher'),
  btnTheme: $('btn-theme'),
  themeLabel: $('theme-label'),
  btnAdminLock: $('btn-admin-lock'),
  adminLockIcon: $('admin-lock-icon'),
  btnToggleImport: $('btn-toggle-import'),
  importPanel: $('import-panel'),
  btnCloseImportPanel: $('btn-close-import-panel'),
  importFileInput: $('import-file-input'),
  importTextarea: $('import-textarea'),
  btnConnect: $('btn-connect'),
  btnConnectText: $('btn-connect-text'),
  importFeedback: $('import-feedback'),
  railTabs: $('rail-tabs'),
  accountsCount: $('accounts-count'),
  historyCount: $('history-count'),
  railAccountsPane: $('rail-accounts-pane'),
  railHistoryPane: $('rail-history-pane'),
  accountsSearchWrap: $('accounts-search-wrap'),
  accountsSearchInput: $('accounts-search-input'),
  accountsList: $('accounts-list'),
  btnCopyAllLinks: $('btn-copy-all-links'),
  btnExport: $('btn-export'),
  btnClearHistory: $('btn-clear-history'),
  historyList: $('history-list'),
  btnRefresh: $('btn-refresh'),
  btnClearAll: $('btn-clear-all'),
  inboxLabel: $('inbox-label'),
  inboxCount: $('inbox-count'),
  inboxSearchWrap: $('inbox-search-wrap'),
  inboxFilterInput: $('inbox-filter-input'),
  emailList: $('email-list'),
  syncRing: $('sync-ring'),
  lastUpdatedText: $('last-updated-text'),
  btnAutoToggle: $('btn-auto-toggle'),
  readerEmpty: $('reader-empty'),
  readerArticle: $('reader-article'),
  readerSubject: $('reader-subject'),
  readerFrom: $('reader-from'),
  readerTo: $('reader-to'),
  readerDate: $('reader-date'),
  btnViewHtml: $('btn-view-html'),
  btnViewText: $('btn-view-text'),
  otpBar: $('otp-bar'),
  otpChips: $('otp-chips'),
  attachmentsRow: $('attachments-row'),
  attachmentChips: $('attachment-chips'),
  readerIframe: $('reader-iframe'),
  readerText: $('reader-text'),
  adminLoginModal: $('admin-login-modal'),
  adminLoginForm: $('admin-login-form'),
  adminPasswordInput: $('admin-password-input'),
  btnCloseAdminModal: $('btn-close-admin-modal'),
  btnCancelAdminModal: $('btn-cancel-admin-modal'),
  toastContainer: $('toast-container'),
};

// ============================================================================
// LocalStorage Persistence Helpers
// ============================================================================
function loadLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota / privacy mode errors
  }
}

function t(key, vars = {}) {
  return translate(state.lang, key, vars);
}

function locale() {
  return getLocaleForLang(state.lang);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 3600);
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label}: ${text}`, 'success');
  } catch {
    showToast(t('errCopyFailed'), 'error');
  }
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.code === 'admin_login_required' && els.adminLoginModal) {
      els.adminLoginModal.hidden = false;
      els.adminPasswordInput?.focus();
    }
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.code = data.code;
    throw err;
  }
  return data;
}

// ============================================================================
// Formatting & Local History Recording
// ============================================================================
function formatClock(date = new Date()) {
  return date.toLocaleTimeString(locale(), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatDateShort(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' });
}

function formatDateFull(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(locale());
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function recordLocalHistory(entry) {
  const nowIso = new Date().toISOString();
  const item = { ...entry, timestamp: nowIso };

  // Deduplicate consecutive identical entries
  const filtered = state.history.filter((h) => {
    if (entry.type === 'message' && h.type === 'message') {
      return !(h.mailboxId === entry.mailboxId && h.messageId === entry.messageId);
    }
    if (entry.type === 'mailbox' && h.type === 'mailbox') {
      return h.mailboxId !== entry.mailboxId;
    }
    return true;
  });

  state.history = [item, ...filtered].slice(0, 60);
  saveLocal(STORAGE_KEYS.HISTORY, state.history);

  if (entry.mailboxId) {
    state.visits[entry.mailboxId] = nowIso;
    saveLocal(STORAGE_KEYS.VISITS, state.visits);
  }

  renderHistoryList();
}

function markLocallyRead(mailboxId, msgKey) {
  if (!mailboxId || !msgKey) return;
  const list = Array.isArray(state.readKeys[mailboxId]) ? state.readKeys[mailboxId] : [];
  if (!list.includes(msgKey)) {
    state.readKeys[mailboxId] = [msgKey, ...list].slice(0, 300);
    saveLocal(STORAGE_KEYS.READ_KEYS, state.readKeys);
  }
}

function isLocallyRead(mailboxId, msgKey) {
  return Array.isArray(state.readKeys[mailboxId]) && state.readKeys[mailboxId].includes(msgKey);
}

// ============================================================================
// URL & Account Helpers
// ============================================================================
function getSelectedMailbox() {
  return state.mailboxes.find((m) => m.id === state.selectedMailboxId) || null;
}

function getEmailFromUrl() {
  const raw = window.location.pathname.replace(/^\/+|\/+$/g, '');
  if (!raw) return '';
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.includes('@') ? decoded : '';
  } catch {
    return raw.includes('@') ? raw : '';
  }
}

function getMailboxDirectUrl(mb) {
  if (!mb) return window.location.origin;
  return `${window.location.origin}/${mb.displayEmail || mb.email}`;
}

function syncBrowserUrl(mb, { replace = false } = {}) {
  const targetPath = mb ? `/${mb.displayEmail || mb.email}` : '/';
  let currentDecoded = window.location.pathname;
  try {
    currentDecoded = decodeURIComponent(window.location.pathname);
  } catch {
    // ignore
  }

  if (currentDecoded !== targetPath) {
    const method = replace ? 'replaceState' : 'pushState';
    window.history[method]({ mailboxId: mb?.id || null }, '', targetPath);
  }

  document.title = mb
    ? `${mb.displayEmail || mb.email} — ${t('brandName')}`
    : t('brandName');
}

function getMessageKey(msg) {
  return `${msg.folder || state.selectedFolder}::${msg.id}`;
}

function getFolderHeaderText(folder) {
  if (folder === 'inbox') return t('folderHeaderInbox');
  if (folder === 'junk') return t('folderHeaderJunk');
  if (folder === 'sent') return t('folderHeaderSent');
  return t('folderHeaderAll');
}

function setFeedback(text = '', type = '') {
  if (!text) {
    els.importFeedback.hidden = true;
    els.importFeedback.textContent = '';
    els.importFeedback.className = 'import-feedback';
    return;
  }
  els.importFeedback.hidden = false;
  els.importFeedback.textContent = text;
  els.importFeedback.className = `import-feedback ${type}`;
}

// ============================================================================
// Theme & i18n Application
// ============================================================================
function applyTheme() {
  const mode = state.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', mode);
  els.themeLabel.textContent = mode === 'light' ? t('themeToDark') : t('themeToLight');
  els.btnTheme.title = t('themeTitle');
}

function applyI18n() {
  const validLang = LANGUAGES.some((l) => l.code === state.lang) ? state.lang : 'vi';
  state.lang = validLang;
  document.documentElement.lang = validLang;

  document.querySelectorAll('[data-i18n]').forEach((node) => {
    const key = node.getAttribute('data-i18n');
    if (key) node.textContent = t(key);
  });

  els.importTextarea.placeholder = t('importPlaceholder');
  if (els.adminPasswordInput) els.adminPasswordInput.placeholder = t('adminLoginPlaceholder');
  els.accountsSearchInput.placeholder = t('accountsSearchPlaceholder');
  els.inboxFilterInput.placeholder = t('filterPlaceholder');
  els.btnAutoToggle.title = t('autoToggleTitle');
  els.btnCopyLink.title = t('tooltipCopyDirectLink');
  els.btnCopyEmail.title = t('btnCopyEmail');

  els.langSwitcher.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === state.lang);
  });

  applyTheme();
  updateAutoToggleUI();
  updateLastUpdatedUI();
  syncBrowserUrl(getSelectedMailbox(), { replace: true });
  renderTopBar();
  renderAccountsList();
  renderHistoryList();
  renderEmailList();
  renderReader();
}

function updateLastUpdatedUI() {
  const clock = state.lastUpdatedTime ? formatClock(state.lastUpdatedTime) : '--:--:--';
  els.lastUpdatedText.textContent = t('lastUpdated', { time: clock });
}

function updateAutoToggleUI() {
  els.btnAutoToggle.textContent = state.autoRefreshEnabled ? t('autoOn') : t('autoOff');
  els.btnAutoToggle.classList.toggle('on', state.autoRefreshEnabled);
}

// ============================================================================
// Rendering
// ============================================================================
function renderAdminControls() {
  if (els.btnAdminLock) {
    els.btnAdminLock.hidden = !state.adminPasswordConfigured && !state.isAdmin;
    if (els.adminLockIcon) {
      els.adminLockIcon.textContent = state.isAdmin ? '🔓' : '🔒';
    }
  }
  if (els.btnExport) {
    els.btnExport.hidden = !state.isAdmin;
  }
  const clearSpan = els.btnClearAll?.querySelector('[data-i18n]');
  if (clearSpan) {
    clearSpan.textContent = state.isAdmin ? t('btnClearAllAdmin') : t('btnClearAll');
  }
}

function renderTopBar() {
  renderAdminControls();
  const active = getSelectedMailbox();
  const hasActive = Boolean(active);

  els.activeUrlBar.hidden = !hasActive;
  els.folderTabs.hidden = !hasActive;
  els.btnCloseImportPanel.hidden = !hasActive && state.mailboxes.length === 0;

  if (!hasActive) return;

  els.activeEmailText.textContent = `/${active.displayEmail || active.email}`;
  els.activeEmailText.title = getMailboxDirectUrl(active);
  els.connStatusDot.classList.toggle('error', active.status === 'error');

  if (active.protocol) {
    els.protoBadge.hidden = false;
    els.protoBadge.textContent = active.protocol.toUpperCase();
  } else {
    els.protoBadge.hidden = true;
  }

  els.folderTabs.querySelectorAll('.seg-btn').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.folder === state.selectedFolder);
  });
}

function renderAccountsList() {
  els.accountsCount.textContent = String(state.mailboxes.length);
  els.accountsSearchWrap.hidden = state.mailboxes.length < 4;

  const q = state.accountsSearch.trim().toLowerCase();
  const filtered = q
    ? state.mailboxes.filter((mb) => (mb.displayEmail || mb.email).toLowerCase().includes(q))
    : state.mailboxes;

  if (filtered.length === 0) {
    els.accountsList.innerHTML = `<div class="rail-empty">${escapeHtml(t('accountsEmpty'))}</div>`;
    return;
  }

  els.accountsList.innerHTML = filtered
    .map((mb) => {
      const label = mb.displayEmail || mb.email;
      const isActive = mb.id === state.selectedMailboxId;
      const initial = (label[0] || '?').toUpperCase();
      const statusLabel =
        mb.status === 'live'
          ? t('accountStatusLive')
          : mb.status === 'error'
            ? t('accountStatusError')
            : t('accountStatusUntested');
      const visitedIso = state.visits[mb.id];
      const visitedText = visitedIso
        ? t('accountLastVisited', { time: formatDateShort(visitedIso) })
        : statusLabel;

      return `
        <div class="account-card ${isActive ? 'active' : ''}" data-account-id="${escapeHtml(mb.id)}">
          <div class="account-monogram">${escapeHtml(initial)}</div>
          <div class="account-meta">
            <div class="account-email" title="${escapeHtml(label)}">${escapeHtml(label)}</div>
            <div class="account-sub">
              <span class="dot-mono ${escapeHtml(mb.status)}"></span>
              <span>${escapeHtml(visitedText)}</span>
              ${mb.protocol ? `<span>· ${escapeHtml(mb.protocol.toUpperCase())}</span>` : ''}
            </div>
          </div>
          <div class="account-actions">
            <button class="micro-btn" data-acc-action="copy-link" data-account-id="${escapeHtml(mb.id)}" title="${escapeHtml(t('tooltipCopyDirectLink'))}">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path>
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>
              </svg>
            </button>
            <button class="micro-btn danger" data-acc-action="delete" data-account-id="${escapeHtml(mb.id)}" title="${escapeHtml(t('tooltipDeleteAccount'))}">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderHistoryList() {
  els.historyCount.textContent = String(state.history.length);

  if (state.history.length === 0) {
    els.historyList.innerHTML = `<div class="rail-empty">${escapeHtml(t('historyEmpty'))}</div>`;
    return;
  }

  els.historyList.innerHTML = state.history
    .map((item, idx) => {
      const label = item.displayEmail || item.email || '';
      const sub =
        item.type === 'message'
          ? item.subject || t('readerNoSubject')
          : `/${label}`;
      return `
        <div class="history-entry" data-history-idx="${idx}">
          <div class="history-entry-top">
            <span class="history-email" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
            <span class="history-time">${escapeHtml(formatDateShort(item.timestamp))}</span>
          </div>
          <div class="history-subject" title="${escapeHtml(sub)}">${escapeHtml(sub)}</div>
        </div>
      `;
    })
    .join('');
}

function renderRailTabs() {
  els.railTabs.querySelectorAll('.rail-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.rail === state.activeRailTab);
  });
  els.railAccountsPane.hidden = state.activeRailTab !== 'accounts';
  els.railHistoryPane.hidden = state.activeRailTab !== 'history';
}

function renderEmailList() {
  els.inboxLabel.textContent = getFolderHeaderText(state.selectedFolder);
  const mb = getSelectedMailbox();

  if (!mb) {
    els.inboxCount.textContent = '0';
    els.inboxSearchWrap.hidden = true;
    els.emailList.innerHTML = `
      <div class="inbox-empty">
        <div class="inbox-empty-glyph" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8">
            <polyline points="22 12 16 12 14 15 10 15 8 12 2 12"></polyline>
            <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"></path>
          </svg>
        </div>
        <div class="inbox-empty-title">${escapeHtml(t('inboxEmptyTitle'))}</div>
        <div class="inbox-empty-sub">${escapeHtml(t('inboxEmptyConnect'))}</div>
      </div>
    `;
    return;
  }

  const q = state.filterQuery.trim().toLowerCase();
  const filtered = q
    ? state.messages.filter((m) => {
        const hay = `${m.subject || ''} ${m.from?.name || ''} ${m.from?.address || ''} ${m.preview || ''} ${(m.otpCodes || []).join(' ')}`.toLowerCase();
        return hay.includes(q);
      })
    : state.messages;

  els.inboxCount.textContent = String(
    q ? filtered.length : state.totalMessages || state.messages.length,
  );
  els.inboxSearchWrap.hidden = state.messages.length === 0;

  if (filtered.length === 0) {
    const isFilterMiss = state.messages.length > 0;
    const subText = isFilterMiss
      ? t('inboxNoMatchSub')
      : state.autoRefreshEnabled
        ? t('inboxEmptyCountdown', { seconds: Math.max(state.countdown, 1) })
        : t('inboxEmptyManual');

    els.emailList.innerHTML = `
      <div class="inbox-empty">
        <div class="inbox-empty-glyph" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8">
            <polyline points="22 12 16 12 14 15 10 15 8 12 2 12"></polyline>
            <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"></path>
          </svg>
        </div>
        <div class="inbox-empty-title">${escapeHtml(isFilterMiss ? t('inboxNoMatchTitle') : t('inboxEmptyTitle'))}</div>
        <div class="inbox-empty-sub" id="auto-refresh-hint">${escapeHtml(subText)}</div>
      </div>
    `;
    return;
  }

  els.emailList.innerHTML = filtered
    .map((msg) => {
      const key = getMessageKey(msg);
      const isActive = key === state.selectedMessageKey;
      const read = msg.isRead || isLocallyRead(mb.id, key);
      const sender = msg.from?.name || msg.from?.address || t('readerUnknownSender');
      const firstOtp = msg.otpCodes?.[0];
      const isJunk =
        state.selectedFolder === 'all' && /junk|spam/i.test(String(msg.folder || ''));

      return `
        <div
          class="email-item ${read ? '' : 'unread'} ${isActive ? 'active' : ''}"
          data-msg-id="${escapeHtml(msg.id)}"
          data-msg-folder="${escapeHtml(msg.folder || state.selectedFolder)}"
        >
          <div class="email-item-top">
            <span class="email-sender" title="${escapeHtml(msg.from?.address || '')}">${escapeHtml(sender)}</span>
            <span class="email-time">${escapeHtml(formatDateShort(msg.date))}</span>
          </div>
          <div class="email-subject">${msg.hasAttachments ? '📎 ' : ''}${escapeHtml(msg.subject || t('readerNoSubject'))}</div>
          <div class="email-item-bottom">
            <span class="email-snippet">${escapeHtml(msg.preview || msg.from?.address || '')}</span>
            <span class="email-tags">
              ${isJunk ? '<span class="tag-junk">Junk</span>' : ''}
              ${firstOtp ? `<span class="tag-otp">OTP ${escapeHtml(firstOtp)}</span>` : ''}
            </span>
          </div>
        </div>
      `;
    })
    .join('');
}

function wrapEmailHtml(html) {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<base target="_blank" />
<style>
  body {
    margin: 0;
    padding: 24px;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.62;
    color: #0a0a0a;
    background: #ffffff;
    word-wrap: break-word;
  }
  img { max-width: 100%; height: auto; }
  pre, code { white-space: pre-wrap; }
  a { color: #0a0a0a; text-decoration: underline; }
</style>
</head>
<body>${html}</body>
</html>`;
}

function renderReader() {
  const msg = state.currentMessage;
  if (!msg) {
    els.readerArticle.hidden = true;
    els.readerEmpty.hidden = false;
    els.readerEmpty.innerHTML = `
      <div class="reader-empty-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7">
          <rect x="3" y="5" width="18" height="14" rx="2.5"></rect>
          <path d="M3 7.5 12 13.5 21 7.5"></path>
        </svg>
      </div>
      <h2>${escapeHtml(t('readerEmptyTitle'))}</h2>
      <p>${escapeHtml(t('readerEmptySub'))}</p>
    `;
    return;
  }

  els.readerEmpty.hidden = true;
  els.readerArticle.hidden = false;

  els.readerSubject.textContent = msg.subject || t('readerNoSubject');
  els.readerFrom.textContent = msg.from?.name
    ? `${msg.from.name} <${msg.from.address}>`
    : msg.from?.address || t('readerUnknownSender');
  els.readerTo.textContent =
    (msg.to || [])
      .map((r) => (r.name ? `${r.name} <${r.address}>` : r.address))
      .filter(Boolean)
      .join(', ') ||
    getSelectedMailbox()?.displayEmail ||
    getSelectedMailbox()?.email ||
    '';
  els.readerDate.textContent = formatDateFull(msg.date);

  if (msg.otpCodes && msg.otpCodes.length > 0) {
    els.otpBar.hidden = false;
    els.otpChips.innerHTML = msg.otpCodes
      .map(
        (code) =>
          `<button class="otp-chip" data-otp="${escapeHtml(code)}" title="${escapeHtml(t('readerClickCopyOtp'))}">${escapeHtml(code)}</button>`,
      )
      .join('');
  } else {
    els.otpBar.hidden = true;
  }

  if (msg.attachments && msg.attachments.length > 0) {
    els.attachmentsRow.hidden = false;
    const folderQ = encodeURIComponent(msg.folder || state.selectedFolder);
    const msgIdEnc = encodeURIComponent(msg.id);
    els.attachmentChips.innerHTML = msg.attachments
      .map((att) => {
        const href = `/api/mailboxes/${encodeURIComponent(state.selectedMailboxId)}/messages/${msgIdEnc}/attachments/${encodeURIComponent(att.id)}?folder=${folderQ}`;
        return `<a class="attachment-link" href="${href}" target="_blank" rel="noopener">📎 ${escapeHtml(att.filename)} (${formatBytes(att.size)})</a>`;
      })
      .join('');
  } else {
    els.attachmentsRow.hidden = true;
  }

  const hasHtml = Boolean(msg.html && msg.html.trim());
  if (!hasHtml) state.viewMode = 'text';
  els.btnViewHtml.disabled = !hasHtml;
  els.btnViewHtml.classList.toggle('active', state.viewMode === 'html');
  els.btnViewText.classList.toggle('active', state.viewMode === 'text');

  if (state.viewMode === 'html' && hasHtml) {
    els.readerIframe.hidden = false;
    els.readerText.hidden = true;
    els.readerIframe.srcdoc = wrapEmailHtml(msg.html);
  } else {
    els.readerIframe.hidden = true;
    els.readerText.hidden = false;
    els.readerText.textContent = msg.text || t('readerNoText');
  }
}

// ============================================================================
// Auto-Refresh 5s Countdown
// ============================================================================
function startCountdownLoop() {
  if (state.countdownTimer) clearInterval(state.countdownTimer);
  state.countdown = AUTO_REFRESH_SECONDS;

  state.countdownTimer = setInterval(() => {
    if (!state.selectedMailboxId || !state.autoRefreshEnabled || state.isFetching) {
      return;
    }

    state.countdown -= 1;
    const hint = document.getElementById('auto-refresh-hint');
    if (hint && state.messages.length === 0) {
      hint.textContent = t('inboxEmptyCountdown', { seconds: Math.max(state.countdown, 1) });
    }

    if (state.countdown <= 0) {
      state.countdown = AUTO_REFRESH_SECONDS;
      loadFullMailbox({ silent: true });
    }
  }, 1000);
}

// ============================================================================
// Core Actions
// ============================================================================
async function switchToMailbox(id, { replaceUrl = false, openMsg = null } = {}) {
  const mb = state.mailboxes.find((m) => m.id === id);
  if (!mb) return;

  state.selectedMailboxId = mb.id;
  saveLocal(STORAGE_KEYS.LAST_MAILBOX, mb.id);
  state.messages = [];
  state.totalMessages = 0;
  state.selectedMessageKey = null;
  state.currentMessage = null;
  state.filterQuery = '';
  els.inboxFilterInput.value = '';
  els.importPanel.hidden = true;
  setFeedback('');

  syncBrowserUrl(mb, { replace: replaceUrl });
  recordLocalHistory({
    type: 'mailbox',
    mailboxId: mb.id,
    email: mb.email,
    displayEmail: mb.displayEmail || mb.email,
  });

  renderTopBar();
  renderAccountsList();
  renderEmailList();
  renderReader();

  await loadFullMailbox();
  startCountdownLoop();

  if (openMsg && openMsg.messageId) {
    await openMessage(openMsg.messageId, openMsg.folder || state.selectedFolder);
  }
}

async function connectFromImport() {
  const rawText = els.importTextarea.value.trim();
  if (!rawText) {
    setFeedback(t('errEmptyInput'), 'error');
    return;
  }

  setFeedback('');
  els.btnConnect.disabled = true;
  els.btnConnectText.textContent = t('btnConnecting');
  els.syncRing.classList.add('spinning');

  try {
    // 1. If user entered a single email address (no pipe/tab token), look up that mailbox directly!
    const nonEmptyLines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const singleCandidate =
      nonEmptyLines.length === 1 &&
      !nonEmptyLines[0].includes('|') &&
      !nonEmptyLines[0].includes('\t')
        ? nonEmptyLines[0].replace(/^mailto:/i, '').trim()
        : '';

    if (singleCandidate && EMAIL_ONLY_REGEX.test(singleCandidate)) {
      const opened = await openMailboxByEmailRoute(singleCandidate, { replaceUrl: false });
      if (opened) {
        els.importTextarea.value = '';
      }
      return;
    }

    // 2. Otherwise import token line(s) permanently and open only the newly imported mailbox(es)
    const res = await api('/api/mailboxes/connect', {
      method: 'POST',
      body: JSON.stringify({
        rawText,
        folder: state.selectedFolder,
      }),
    });

    const newlyImported = res.mailboxes || [];
    const newIds = new Set(newlyImported.map((m) => m.id));
    state.mailboxes = [
      ...newlyImported,
      ...state.mailboxes.filter((m) => !newIds.has(m.id)),
    ];

    const connected = res.connectedMailbox || newlyImported[0] || state.mailboxes[0] || null;
    state.selectedMailboxId = connected?.id || null;

    state.messages = res.messages || [];
    state.totalMessages = res.total ?? state.messages.length;
    state.selectedMessageKey = null;
    state.currentMessage = null;
    state.filterQuery = '';
    els.inboxFilterInput.value = '';
    els.importTextarea.value = '';
    state.countdown = AUTO_REFRESH_SECONDS;
    state.lastUpdatedTime = new Date();

    els.importPanel.hidden = true;
    setFeedback('');
    syncBrowserUrl(connected);
    if (connected) {
      recordLocalHistory({
        type: 'mailbox',
        mailboxId: connected.id,
        email: connected.email,
        displayEmail: connected.displayEmail || connected.email,
      });
    }

    updateLastUpdatedUI();
    renderTopBar();
    renderAccountsList();
    renderEmailList();
    renderReader();
    startCountdownLoop();

    showToast(
      t('toastConnected', {
        email: connected?.displayEmail || connected?.email || '',
        count: state.messages.length,
      }),
      'success',
    );
  } catch (err) {
    const msg = t('errConnectFailed', { error: err.message });
    setFeedback(msg, 'error');
    showToast(msg, 'error');
  } finally {
    els.btnConnect.disabled = false;
    els.btnConnectText.textContent = t('btnConnect');
    els.syncRing.classList.remove('spinning');
  }
}

async function loadFullMailbox({ silent = false } = {}) {
  const id = state.selectedMailboxId;
  if (!id || state.isFetching) return;

  state.isFetching = true;
  els.syncRing.classList.add('spinning');
  if (!silent) {
    els.btnRefresh.disabled = true;
    els.btnRefresh.querySelector('.icon-spin-target')?.classList.add('spinning');
    if (state.messages.length === 0) {
      els.emailList.innerHTML = `<div class="list-loading">${escapeHtml(t('inboxLoading'))}</div>`;
    }
  }

  try {
    const data = await api(
      `/api/mailboxes/${encodeURIComponent(id)}/messages?folder=${encodeURIComponent(state.selectedFolder)}&all=true`,
    );
    if (state.selectedMailboxId !== id) return;

    state.messages = data.messages || [];
    state.totalMessages = data.total ?? state.messages.length;
    state.countdown = AUTO_REFRESH_SECONDS;
    state.lastUpdatedTime = new Date();

    const activeIdx = state.mailboxes.findIndex((m) => m.id === id);
    if (activeIdx >= 0) {
      state.mailboxes[activeIdx] = {
        ...state.mailboxes[activeIdx],
        status: 'live',
        protocol: data.protocol || state.mailboxes[activeIdx].protocol,
      };
    }

    updateLastUpdatedUI();
    renderTopBar();
    renderAccountsList();
    renderEmailList();
  } catch (err) {
    if (!silent) {
      els.emailList.innerHTML = `<div class="list-error"><strong>${escapeHtml(t('inboxErrorPrefix'))}</strong><br/>${escapeHtml(err.message)}</div>`;
      showToast(err.message, 'error');
    }
  } finally {
    state.isFetching = false;
    els.syncRing.classList.remove('spinning');
    els.btnRefresh.disabled = false;
    els.btnRefresh.querySelector('.icon-spin-target')?.classList.remove('spinning');
  }
}

async function openMessage(messageId, folder) {
  const id = state.selectedMailboxId;
  const mb = getSelectedMailbox();
  if (!id || !mb) return;

  const targetFolder = folder || state.selectedFolder;
  const key = `${targetFolder}::${messageId}`;
  state.selectedMessageKey = key;
  state.viewMode = 'html';
  markLocallyRead(id, key);
  renderEmailList();

  els.readerArticle.hidden = true;
  els.readerEmpty.hidden = false;
  els.readerEmpty.innerHTML = `<div class="list-loading">${escapeHtml(t('readerLoading'))}</div>`;

  try {
    const data = await api(
      `/api/mailboxes/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}?folder=${encodeURIComponent(targetFolder)}`,
    );
    if (state.selectedMessageKey !== key) return;

    const msgObj = { ...data.message, folder: data.message?.folder || targetFolder };
    state.currentMessage = msgObj;

    const found = state.messages.find((m) => getMessageKey(m) === key);
    if (found) {
      found.isRead = true;
      if (msgObj.otpCodes?.length) found.otpCodes = msgObj.otpCodes;
      renderEmailList();
    }

    recordLocalHistory({
      type: 'message',
      mailboxId: mb.id,
      email: mb.email,
      displayEmail: mb.displayEmail || mb.email,
      messageId: msgObj.id,
      folder: msgObj.folder,
      subject: msgObj.subject || t('readerNoSubject'),
    });

    renderReader();
  } catch (err) {
    els.readerArticle.hidden = true;
    els.readerEmpty.hidden = false;
    els.readerEmpty.innerHTML = `<div class="list-error">${escapeHtml(t('readerErrorPrefix'))} ${escapeHtml(err.message)}</div>`;
  }
}

async function deleteSingleAccount(id) {
  const mb = state.mailboxes.find((m) => m.id === id);
  if (!mb) return;
  const label = mb.displayEmail || mb.email;

  // Non-admin visitors only close the mailbox from their own screen (never deletes from server database)
  if (!state.isAdmin) {
    state.mailboxes = state.mailboxes.filter((m) => m.id !== id);
    showToast(t('toastRemovedSession', { email: label }));
    if (state.selectedMailboxId === id) {
      if (state.mailboxes.length > 0) {
        await switchToMailbox(state.mailboxes[0].id, { replaceUrl: true });
      } else {
        resetScreenToBlank();
      }
    } else {
      renderAccountsList();
    }
    return;
  }

  if (!confirm(t('accountRemoveConfirm', { email: label }))) return;

  try {
    await api(`/api/mailboxes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.mailboxes = state.mailboxes.filter((m) => m.id !== id);
    showToast(t('toastDeletedOne', { email: label }));

    if (state.selectedMailboxId === id) {
      if (state.mailboxes.length > 0) {
        await switchToMailbox(state.mailboxes[0].id, { replaceUrl: true });
      } else {
        resetScreenToBlank();
      }
    } else {
      renderAccountsList();
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function resetScreenToBlank() {
  state.mailboxes = [];
  state.selectedMailboxId = null;
  state.messages = [];
  state.totalMessages = 0;
  state.selectedMessageKey = null;
  state.currentMessage = null;
  state.filterQuery = '';
  state.lastUpdatedTime = null;
  els.inboxFilterInput.value = '';
  els.importPanel.hidden = false;
  saveLocal(STORAGE_KEYS.LAST_MAILBOX, null);
  syncBrowserUrl(null, { replace: true });
  updateLastUpdatedUI();
  renderTopBar();
  renderAccountsList();
  renderEmailList();
  renderReader();
}

async function clearAllMailboxes() {
  if (state.mailboxes.length === 0) return;

  // Non-admin visitors only clear their current browser view (never wipes server database)
  if (!state.isAdmin) {
    await api('/api/mailboxes/session-clear', { method: 'POST' }).catch(() => {});
    resetScreenToBlank();
    showToast(t('toastClearedSession'), 'info');
    return;
  }

  if (!confirm(t('accountClearAllConfirm'))) return;

  try {
    await api('/api/mailboxes', { method: 'DELETE' });
    resetScreenToBlank();
    showToast(t('toastClearedAll'), 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function openMailboxByEmailRoute(urlEmail, { replaceUrl = true } = {}) {
  const lower = urlEmail.toLowerCase();
  let matched = state.mailboxes.find((m) => m.email.toLowerCase() === lower);

  if (!matched) {
    try {
      const lookup = await api(`/api/mailboxes/by-email/${encodeURIComponent(urlEmail)}`);
      if (lookup?.mailbox) {
        matched = lookup.mailbox;
        state.mailboxes = [matched, ...state.mailboxes.filter((m) => m.id !== matched.id)];
      }
    } catch {
      matched = null;
    }
  }

  if (matched) {
    await switchToMailbox(matched.id, { replaceUrl });
    return true;
  }

  state.selectedMailboxId = null;
  state.messages = [];
  state.totalMessages = 0;
  state.selectedMessageKey = null;
  state.currentMessage = null;
  els.importPanel.hidden = false;
  setFeedback(t('errEmailNotImported', { email: urlEmail }), 'error');
  renderTopBar();
  renderAccountsList();
  renderEmailList();
  renderReader();
  return false;
}

async function boot() {
  applyI18n();
  renderRailTabs();
  const urlEmail = getEmailFromUrl();

  try {
    const authStatus = await api('/api/auth/status').catch(() => ({}));
    state.adminPasswordConfigured = Boolean(authStatus.adminPasswordConfigured);
    state.isAdmin = Boolean(authStatus.authenticated);
    renderAdminControls();

    if (state.isAdmin) {
      const data = await api('/api/mailboxes?warehouse=1');
      state.mailboxes = data.mailboxes || [];
      if (urlEmail) {
        await openMailboxByEmailRoute(urlEmail, { replaceUrl: true });
        return;
      }
      if (state.mailboxes.length > 0) {
        await switchToMailbox(state.mailboxes[0].id, { replaceUrl: true });
        return;
      }
    }

    // Blank by default for every visitor unless they explicitly visit /:email
    state.mailboxes = [];
    if (urlEmail) {
      await openMailboxByEmailRoute(urlEmail, { replaceUrl: true });
      return;
    }

    els.importPanel.hidden = false;
    syncBrowserUrl(null, { replace: true });
    renderTopBar();
    renderAccountsList();
    renderEmailList();
    renderReader();
  } catch {
    renderTopBar();
    renderAccountsList();
    renderEmailList();
    renderReader();
  }
}

// ============================================================================
// Event Listeners
// ============================================================================
els.brandHome.addEventListener('click', (e) => {
  e.preventDefault();
  if (state.mailboxes.length > 0) {
    els.importPanel.hidden = !els.importPanel.hidden;
  }
});

els.langSwitcher.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-lang]');
  if (!btn || btn.dataset.lang === state.lang) return;
  state.lang = btn.dataset.lang;
  saveLocal(STORAGE_KEYS.LANG, state.lang);
  applyI18n();
});

els.btnTheme.addEventListener('click', () => {
  state.theme = state.theme === 'light' ? 'dark' : 'light';
  saveLocal(STORAGE_KEYS.THEME, state.theme);
  applyTheme();
});

els.btnToggleImport.addEventListener('click', () => {
  els.importPanel.hidden = !els.importPanel.hidden;
  if (!els.importPanel.hidden) els.importTextarea.focus();
});

els.btnCloseImportPanel.addEventListener('click', () => {
  els.importPanel.hidden = true;
});

els.btnConnect.addEventListener('click', connectFromImport);

els.importTextarea.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    connectFromImport();
  }
});

els.importFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  els.importTextarea.value = await file.text();
  e.target.value = '';
  els.importTextarea.focus();
});

els.railTabs.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-rail]');
  if (!tab) return;
  state.activeRailTab = tab.dataset.rail;
  renderRailTabs();
});

els.accountsSearchInput.addEventListener('input', (e) => {
  state.accountsSearch = e.target.value;
  renderAccountsList();
});

els.accountsList.addEventListener('click', (e) => {
  const actionBtn = e.target.closest('[data-acc-action]');
  if (actionBtn) {
    e.stopPropagation();
    const { accAction, accountId } = actionBtn.dataset;
    const mb = state.mailboxes.find((m) => m.id === accountId);
    if (!mb) return;
    if (accAction === 'copy-link') {
      copyText(getMailboxDirectUrl(mb), t('toastCopiedLink'));
    } else if (accAction === 'delete') {
      deleteSingleAccount(accountId);
    }
    return;
  }

  const card = e.target.closest('.account-card');
  if (card && card.dataset.accountId !== state.selectedMailboxId) {
    switchToMailbox(card.dataset.accountId);
  }
});

els.historyList.addEventListener('click', (e) => {
  const entryEl = e.target.closest('[data-history-idx]');
  if (!entryEl) return;
  const item = state.history[Number(entryEl.dataset.historyIdx)];
  if (!item) return;

  const exists = state.mailboxes.find((m) => m.id === item.mailboxId);
  if (!exists) {
    openMailboxByEmailRoute(item.displayEmail || item.email, { replaceUrl: false });
    return;
  }

  if (item.type === 'message') {
    if (state.selectedMailboxId === exists.id) {
      openMessage(item.messageId, item.folder);
    } else {
      switchToMailbox(exists.id, {
        openMsg: { messageId: item.messageId, folder: item.folder },
      });
    }
  } else {
    switchToMailbox(exists.id);
  }
});

els.btnClearHistory.addEventListener('click', () => {
  state.history = [];
  state.visits = {};
  saveLocal(STORAGE_KEYS.HISTORY, []);
  saveLocal(STORAGE_KEYS.VISITS, {});
  renderHistoryList();
  renderAccountsList();
  showToast(t('historyCleared'));
});

els.btnCopyEmail.addEventListener('click', () => {
  const mb = getSelectedMailbox();
  if (mb) copyText(mb.displayEmail || mb.email, t('toastCopiedEmail'));
});

els.btnCopyLink.addEventListener('click', () => {
  const mb = getSelectedMailbox();
  if (mb) copyText(getMailboxDirectUrl(mb), t('toastCopiedLink'));
});

els.btnCopyAllLinks.addEventListener('click', () => {
  if (state.mailboxes.length === 0) return;
  const links = state.mailboxes.map((mb) => getMailboxDirectUrl(mb)).join('\n');
  copyText(links, t('toastCopiedAllLinks', { count: state.mailboxes.length }));
});

els.btnExport.addEventListener('click', () => {
  if (state.mailboxes.length === 0) return;
  window.location.href = '/api/mailboxes/export';
});

els.folderTabs.addEventListener('click', async (e) => {
  const tab = e.target.closest('[data-folder]');
  if (!tab || tab.dataset.folder === state.selectedFolder) return;
  state.selectedFolder = tab.dataset.folder;
  state.messages = [];
  state.totalMessages = 0;
  state.selectedMessageKey = null;
  state.currentMessage = null;
  renderTopBar();
  renderEmailList();
  renderReader();
  await loadFullMailbox();
});

els.btnRefresh.addEventListener('click', () => {
  if (!state.selectedMailboxId) {
    els.importPanel.hidden = false;
    els.importTextarea.focus();
    return;
  }
  loadFullMailbox({ silent: false });
});

els.btnClearAll.addEventListener('click', clearAllMailboxes);

els.inboxFilterInput.addEventListener('input', (e) => {
  state.filterQuery = e.target.value;
  renderEmailList();
});

els.emailList.addEventListener('click', (e) => {
  const row = e.target.closest('.email-item');
  if (!row) return;
  openMessage(row.dataset.msgId, row.dataset.msgFolder);
});

els.btnAutoToggle.addEventListener('click', () => {
  state.autoRefreshEnabled = !state.autoRefreshEnabled;
  state.countdown = AUTO_REFRESH_SECONDS;
  updateAutoToggleUI();
  renderEmailList();
});

els.btnViewHtml.addEventListener('click', () => {
  state.viewMode = 'html';
  renderReader();
});

els.btnViewText.addEventListener('click', () => {
  state.viewMode = 'text';
  renderReader();
});

els.otpChips.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-otp]');
  if (!chip) return;
  copyText(chip.dataset.otp, t('toastCopiedOtp'));
});

function closeAdminModal() {
  if (els.adminLoginModal) els.adminLoginModal.hidden = true;
  if (els.adminPasswordInput) els.adminPasswordInput.value = '';
}

els.btnAdminLock?.addEventListener('click', async () => {
  if (state.isAdmin) {
    if (!confirm(t('adminLogoutConfirm'))) return;
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.isAdmin = false;
    resetScreenToBlank();
    showToast(t('toastAdminLoggedOut'), 'info');
    return;
  }
  if (els.adminLoginModal) {
    els.adminLoginModal.hidden = false;
    els.adminPasswordInput?.focus();
  }
});

els.btnCloseAdminModal?.addEventListener('click', closeAdminModal);
els.btnCancelAdminModal?.addEventListener('click', closeAdminModal);
els.adminLoginModal?.addEventListener('click', (e) => {
  if (e.target === els.adminLoginModal) closeAdminModal();
});

els.adminLoginForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = els.adminPasswordInput.value.trim();
  if (!password) return;
  try {
    await api('/api/auth/admin-login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    closeAdminModal();
    await boot();
    showToast(t('toastAdminUnlocked', { count: state.mailboxes.length }), 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

window.addEventListener('popstate', () => {
  const urlEmail = getEmailFromUrl();
  if (urlEmail) {
    openMailboxByEmailRoute(urlEmail, { replaceUrl: true });
  } else if (state.mailboxes.length > 0) {
    switchToMailbox(state.mailboxes[0].id, { replaceUrl: true });
  }
});

boot();
