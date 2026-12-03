export const BOT_LANGUAGES = [
  { code: 'vi', label: '🇻🇳 Tiếng Việt', locale: 'vi-VN' },
  { code: 'en', label: '🇬🇧 English', locale: 'en-US' },
  { code: 'pt-BR', label: '🇧🇷 Português (BR)', locale: 'pt-BR' },
];

export const BOT_STRINGS = {
  vi: {
    welcomeTitle: '📬 <b>XTMail</b>',
    welcomeBody:
      '━━━━━━━━━━━━━━━━━━\nTra cứu & đọc hòm thư nhanh ngay trên Telegram:\n\n1️⃣ <b>Đọc hòm thư:</b> Gửi địa chỉ email\n   <code>example@outlook.com</code>\n\n2️⃣ <b>Import nhanh:</b> Dán trực tiếp token hoặc gửi file <code>.txt</code>\n   <code>email|pass|refresh_token|client_id</code>',

    btnImportData: '📥 Import dữ liệu',
    btnInbox: '📥 Hộp thư đến',
    btnJunk: '🛡️ Thư rác (Junk)',
    btnSwitchInbox: '📥 Sang Hộp thư đến',
    btnSwitchJunk: '🛡️ Sang Thư rác',
    btnRefresh: '🔄 Làm mới',
    btnBack: '⬅️ Quay lại',
    btnMainMenu: '🏠 Menu chính',
    btnPrev: '⬅️ Trước',
    btnNext: 'Tiếp ➡️',
    btnPartPrev: '◀️ Phần trước',
    btnPartNext: 'Phần sau ▶️',
    btnLanguage: '🌐 Ngôn ngữ',

    mailboxFoundTitle: '📬 <b>HÒM THƯ SẴN SÀNG</b>',
    mailboxFoundCard:
      '<blockquote>📧 <code>{email}</code>\n🟢 Trạng thái: <b>Đã kết nối</b></blockquote>\nChọn thư mục bên dưới để mở danh sách email:',
    mailboxFoundBody:
      '<blockquote>📧 <code>{email}</code>\n🟢 Trạng thái: <b>Đã kết nối</b></blockquote>\nChọn thư mục bên dưới để mở danh sách email:',
    mailboxNotFound:
      '❌ <b>CHƯA CÓ TRONG HỆ THỐNG</b>\n<blockquote>📧 <code>{email}</code></blockquote>\n💡 Dán trực tiếp dòng token <code>email|pass|refresh_token|client_id</code> vào khung chat này để import và đọc ngay!',
    invalidInputHint:
      '💡 Gửi <b>địa chỉ email</b> (ví dụ: <code>name@outlook.com</code>) để đọc thư, hoặc dán trực tiếp dòng token <code>email|pass|refresh_token|client_id</code> vào chat để import.',

    importPromptTitle: '📥 <b>IMPORT TRỰC TIẾP TRÊN TELEGRAM</b>',
    importPromptBody:
      '━━━━━━━━━━━━━━━━━━\nDán <b>1 hoặc nhiều dòng</b> tài khoản ngay vào khung chat này (hoặc gửi file <code>.txt</code> / <code>.csv</code>):\n\n<blockquote><code>email@outlook.com|pass|refresh_token|client_id</code></blockquote>\n✅ Tự động lưu & đồng bộ chung giữa Telegram Bot và XTMail Web.',
    importNotifyTitle: '✅ <b>KẾT QUẢ IMPORT DỮ LIỆU</b>',
    importNotifyStats:
      '<blockquote>• Mới: <b>{created}</b>   ·   Trùng: <b>{duplicates}</b>   ·   Lỗi: <b>{failed}</b></blockquote>',
    importNotifyReady:
      '💡 Chạm vào email phía trên để copy rồi gửi vào chat để mở hòm thư ngay!',
    errFileTooLarge:
      '⚠️ File quá lớn (tối đa 2MB). Vui lòng chia nhỏ file hoặc dán trực tiếp vào chat.',

    privateChatOnly:
      '🔒 Để bảo mật hòm thư, vui lòng chỉ sử dụng bot trong cuộc trò chuyện riêng tư (Private Chat).',
    rateLimited: '⏳ Bạn thao tác quá nhanh. Vui lòng thử lại sau {seconds} giây.',

    folderInboxTitle: '📥 <b>HỘP THƯ ĐẾN (INBOX)</b>',
    folderJunkTitle: '🛡️ <b>THƯ RÁC (JUNK MAIL)</b>',
    folderTotalLabel: 'Tổng: <b>{total}</b> thư',
    pageInfo: 'Trang <b>{page}</b>',
    pageOfTotal: 'Trang <b>{page}/{totalPages}</b>',
    emptyFolder: '📭 <i>Thư mục này hiện chưa có email nào.</i>',
    selectEmailHint: '👇 Chạm nút số bên dưới để mở đọc nội dung chi tiết:',
    otpCopyHint: 'chạm để copy',
    openLinkLabel: 'Mở liên kết',

    detailFrom: 'Từ',
    detailTo: 'Hòm thư',
    detailSubject: 'Tiêu đề',
    detailTime: 'Thời gian',
    detailAttachments: 'Đính kèm',
    detailOtp: 'MÃ OTP',
    detailPartInfo: '📄 <i>Đang xem phần {part}/{totalParts}</i>',
    detailNoSubject: '(Không có tiêu đề)',
    detailUnknownSender: '(Không rõ người gửi)',
    detailEmptyBody: '(Email không có nội dung văn bản)',

    langTitle: '🌐 <b>Chọn ngôn ngữ / Select language / Escolha o idioma:</b>',
    langUpdated: '✅ Đã chuyển sang Tiếng Việt.',

    errFetchMail: '⚠️ Không thể xử lý lúc này ({reason}).',
    errMessageExpired: '⚠️ Phiên xem thư đã hết hạn. Vui lòng gửi lại địa chỉ email.',
    refreshedToast: 'Đã làm mới!',
  },

  en: {
    welcomeTitle: '📬 <b>XTMail</b>',
    welcomeBody:
      '━━━━━━━━━━━━━━━━━━\nLook up & read mailboxes directly in Telegram:\n\n1️⃣ <b>Read Mail:</b> Send an email address\n   <code>example@outlook.com</code>\n\n2️⃣ <b>Quick Import:</b> Paste tokens or upload a <code>.txt</code> file\n   <code>email|pass|refresh_token|client_id</code>',

    btnImportData: '📥 Import Data',
    btnInbox: '📥 Inbox',
    btnJunk: '🛡️ Junk Mail',
    btnSwitchInbox: '📥 Go to Inbox',
    btnSwitchJunk: '🛡️ Go to Junk',
    btnRefresh: '🔄 Refresh',
    btnBack: '⬅️ Back',
    btnMainMenu: '🏠 Main Menu',
    btnPrev: '⬅️ Prev',
    btnNext: 'Next ➡️',
    btnPartPrev: '◀️ Prev Part',
    btnPartNext: 'Next Part ▶️',
    btnLanguage: '🌐 Language',

    mailboxFoundTitle: '📬 <b>MAILBOX READY</b>',
    mailboxFoundCard:
      '<blockquote>📧 <code>{email}</code>\n🟢 Status: <b>Connected</b></blockquote>\nSelect a folder below to view messages:',
    mailboxFoundBody:
      '<blockquote>📧 <code>{email}</code>\n🟢 Status: <b>Connected</b></blockquote>\nSelect a folder below to view messages:',
    mailboxNotFound:
      '❌ <b>MAILBOX NOT FOUND</b>\n<blockquote>📧 <code>{email}</code></blockquote>\n💡 Paste its <code>email|pass|refresh_token|client_id</code> line directly in this chat to import right away!',
    invalidInputHint:
      '💡 Send an <b>email address</b> (e.g. <code>name@outlook.com</code>) to read mail, or paste <code>email|pass|refresh_token|client_id</code> directly in chat to import.',

    importPromptTitle: '📥 <b>DIRECT IMPORT IN TELEGRAM</b>',
    importPromptBody:
      '━━━━━━━━━━━━━━━━━━\nPaste <b>one or more lines</b> directly in this chat (or upload a <code>.txt</code> / <code>.csv</code> file):\n\n<blockquote><code>email@outlook.com|pass|refresh_token|client_id</code></blockquote>\n✅ Automatically saved & synced across Telegram Bot and XTMail Web.',
    importNotifyTitle: '✅ <b>IMPORT SUMMARY</b>',
    importNotifyStats:
      '<blockquote>• Added: <b>{created}</b>   ·   Duplicate: <b>{duplicates}</b>   ·   Failed: <b>{failed}</b></blockquote>',
    importNotifyReady:
      '💡 Tap any email above to copy and send it here to read messages!',
    errFileTooLarge:
      '⚠️ File is too large (max 2MB). Please split the file or paste lines directly.',

    privateChatOnly: '🔒 For your privacy, please use this bot in a direct Private Chat.',
    rateLimited: '⏳ Too many requests. Please wait {seconds}s and try again.',

    folderInboxTitle: '📥 <b>INBOX</b>',
    folderJunkTitle: '🛡️ <b>JUNK MAIL</b>',
    folderTotalLabel: 'Total: <b>{total}</b>',
    pageInfo: 'Page <b>{page}</b>',
    pageOfTotal: 'Page <b>{page}/{totalPages}</b>',
    emptyFolder: '📭 <i>No emails in this folder right now.</i>',
    selectEmailHint: '👇 Tap a number below to open the full email:',
    otpCopyHint: 'tap to copy',
    openLinkLabel: 'Open link',

    detailFrom: 'From',
    detailTo: 'Mailbox',
    detailSubject: 'Subject',
    detailTime: 'Time',
    detailAttachments: 'Attachments',
    detailOtp: 'OTP CODE',
    detailPartInfo: '📄 <i>Reading part {part}/{totalParts}</i>',
    detailNoSubject: '(No subject)',
    detailUnknownSender: '(Unknown sender)',
    detailEmptyBody: '(No plain text content)',

    langTitle: '🌐 <b>Select language / Chọn ngôn ngữ / Escolha o idioma:</b>',
    langUpdated: '✅ Language switched to English.',

    errFetchMail: '⚠️ Unable to process request ({reason}).',
    errMessageExpired: '⚠️ Session expired. Please send the email address again.',
    refreshedToast: 'Refreshed!',
  },

  'pt-BR': {
    welcomeTitle: '📬 <b>XTMail</b>',
    welcomeBody:
      '━━━━━━━━━━━━━━━━━━\nConsulte e leia e-mails direto no Telegram:\n\n1️⃣ <b>Ler E-mail:</b> Envie o endereço\n   <code>exemplo@outlook.com</code>\n\n2️⃣ <b>Importar Rápido:</b> Cole tokens ou envie arquivo <code>.txt</code>\n   <code>email|pass|refresh_token|client_id</code>',

    btnImportData: '📥 Importar dados',
    btnInbox: '📥 Caixa de Entrada',
    btnJunk: '🛡️ Lixo Eletrônico',
    btnSwitchInbox: '📥 Ver Entrada',
    btnSwitchJunk: '🛡️ Ver Lixo Eletr.',
    btnRefresh: '🔄 Atualizar',
    btnBack: '⬅️ Voltar',
    btnMainMenu: '🏠 Menu principal',
    btnPrev: '⬅️ Anterior',
    btnNext: 'Próxima ➡️',
    btnPartPrev: '◀️ Parte ant.',
    btnPartNext: 'Próx. parte ▶️',
    btnLanguage: '🌐 Idioma',

    mailboxFoundTitle: '📬 <b>CAIXA PRONTA</b>',
    mailboxFoundCard:
      '<blockquote>📧 <code>{email}</code>\n🟢 Status: <b>Conectada</b></blockquote>\nEscolha uma pasta abaixo para ver os e-mails:',
    mailboxFoundBody:
      '<blockquote>📧 <code>{email}</code>\n🟢 Status: <b>Conectada</b></blockquote>\nEscolha uma pasta abaixo para ver os e-mails:',
    mailboxNotFound:
      '❌ <b>CONTA NÃO ENCONTRADA</b>\n<blockquote>📧 <code>{email}</code></blockquote>\n💡 Cole a linha <code>email|pass|refresh_token|client_id</code> neste chat para importar na hora!',
    invalidInputHint:
      '💡 Envie um <b>endereço de e-mail</b> (ex.: <code>nome@outlook.com</code>) para ler, ou cole <code>email|pass|refresh_token|client_id</code> no chat para importar.',

    importPromptTitle: '📥 <b>IMPORTAÇÃO DIRETA NO TELEGRAM</b>',
    importPromptBody:
      '━━━━━━━━━━━━━━━━━━\nCole <b>uma ou mais linhas</b> diretamente neste chat (ou envie um arquivo <code>.txt</code> / <code>.csv</code>):\n\n<blockquote><code>email@outlook.com|pass|refresh_token|client_id</code></blockquote>\n✅ Salvo e sincronizado automaticamente entre o Bot e o XTMail Web.',
    importNotifyTitle: '✅ <b>RESULTADO DA IMPORTAÇÃO</b>',
    importNotifyStats:
      '<blockquote>• Novas: <b>{created}</b>   ·   Duplicadas: <b>{duplicates}</b>   ·   Falhas: <b>{failed}</b></blockquote>',
    importNotifyReady:
      '💡 Toque em qualquer e-mail acima para copiar e envie aqui para abrir!',
    errFileTooLarge:
      '⚠️ Arquivo muito grande (máx. 2MB). Divida o arquivo ou cole as linhas diretamente.',

    privateChatOnly: '🔒 Para sua privacidade, use este bot apenas em conversa privada.',
    rateLimited: '⏳ Muitas solicitações. Aguarde {seconds}s e tente novamente.',

    folderInboxTitle: '📥 <b>CAIXA DE ENTRADA (INBOX)</b>',
    folderJunkTitle: '🛡️ <b>LIXO ELETRÔNICO (JUNK)</b>',
    folderTotalLabel: 'Total: <b>{total}</b>',
    pageInfo: 'Página <b>{page}</b>',
    pageOfTotal: 'Página <b>{page}/{totalPages}</b>',
    emptyFolder: '📭 <i>Nenhum e-mail nesta pasta no momento.</i>',
    selectEmailHint: '👇 Toque no número abaixo para abrir o e-mail completo:',
    otpCopyHint: 'toque p/ copiar',
    openLinkLabel: 'Abrir link',

    detailFrom: 'De',
    detailTo: 'Caixa',
    detailSubject: 'Assunto',
    detailTime: 'Data',
    detailAttachments: 'Anexos',
    detailOtp: 'CÓDIGO OTP',
    detailPartInfo: '📄 <i>Lendo parte {part}/{totalParts}</i>',
    detailNoSubject: '(Sem assunto)',
    detailUnknownSender: '(Remetente desconhecido)',
    detailEmptyBody: '(Sem conteúdo em texto)',

    langTitle: '🌐 <b>Escolha o idioma / Select language / Chọn ngôn ngữ:</b>',
    langUpdated: '✅ Idioma alterado para Português (Brasil).',

    errFetchMail: '⚠️ Não foi possível processar ({reason}).',
    errMessageExpired: '⚠️ Sessão expirada. Envie o endereço de e-mail novamente.',
    refreshedToast: 'Atualizado!',
  },
};

export function detectTelegramLang(code = '') {
  const lower = String(code || '').toLowerCase();
  if (lower.startsWith('vi')) return 'vi';
  if (lower.startsWith('pt')) return 'pt-BR';
  if (lower.startsWith('en')) return 'en';
  return 'vi';
}

export function getBotLocale(lang) {
  return BOT_LANGUAGES.find((l) => l.code === lang)?.locale || 'vi-VN';
}

export function bt(lang, key, vars = {}) {
  const dict = BOT_STRINGS[lang] || BOT_STRINGS.vi;
  let str = dict[key] ?? BOT_STRINGS.vi[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}
