export const BOT_LANGUAGES = [
  { code: 'vi', label: '🇻🇳 Tiếng Việt', locale: 'vi-VN' },
  { code: 'en', label: '🇬🇧 English', locale: 'en-US' },
  { code: 'pt-BR', label: '🇧🇷 Português (BR)', locale: 'pt-BR' },
];

export const BOT_STRINGS = {
  vi: {
    welcomeTitle: '📬 <b>Outlook / Hotmail Mail Bot</b>',
    welcomeBody:
      'Gửi trực tiếp <b>địa chỉ email</b> (ví dụ: <code>example@outlook.com</code>) vào cuộc trò chuyện này để tra cứu và đọc nhanh hòm thư bạn được phép sử dụng.\n\n🆔 Telegram ID của bạn: <code>{uid}</code>',

    btnImportData: '📥 Import dữ liệu',
    btnOpenImportForm: '🔐 Mở giao diện Import bảo mật',
    btnInbox: '📥 Inbox',
    btnJunk: '🛡️ Junk Mail',
    btnRefresh: '🔄 Làm mới',
    btnBack: '⬅️ Quay lại',
    btnMainMenu: '🏠 Menu chính',
    btnPrev: '⬅️ Trước',
    btnNext: 'Tiếp ➡️',
    btnPartPrev: '◀️ Phần trước',
    btnPartNext: 'Phần sau ▶️',
    btnLanguage: '🌐 Ngôn ngữ',

    mailboxFoundTitle: '✅ <b>Tìm thấy tài khoản khả dụng</b>',
    mailboxFoundBody:
      '📧 Email: <code>{email}</code>\n\nChọn thư mục bên dưới để đọc thư ngay (không cần đăng nhập lại):',
    mailboxNotFound:
      '❌ <b>Không có dữ liệu</b>\n\nKhông tìm thấy tài khoản khả dụng cho <code>{email}</code> hoặc email này chưa được cấp quyền cho Telegram ID <code>{uid}</code>.',
    invalidInputHint:
      '💡 Vui lòng gửi một <b>địa chỉ email hợp lệ</b> (ví dụ: <code>name@outlook.com</code>) để tra cứu hòm thư, hoặc nhấn <b>Import dữ liệu</b> bên dưới.',

    importPromptTitle: '📥 <b>Import dữ liệu tài khoản</b>',
    importPromptBody:
      'Nhấn nút bên dưới để mở giao diện nhập liệu bảo mật (hỗ trợ dán nhiều dòng hoặc tải file <code>.txt</code> theo định dạng <code>email|password|refresh_token|client_id</code>).\n\n🔒 Dữ liệu bạn import chỉ thuộc phạm vi sử dụng của riêng bạn.',
    importLocalUrlNote: '\n\n🔗 Liên kết nhập liệu:\n{url}',
    importNotifyTitle: '📥 <b>Kết quả Import dữ liệu</b>',
    importNotifyStats:
      '• Thành công: <b>{created}</b>\n• Trùng lặp: <b>{duplicates}</b>\n• Thất bại: <b>{failed}</b>',
    importNotifyReady:
      '\n💡 Gửi bất kỳ địa chỉ email nào vừa import vào cuộc trò chuyện này để đọc thư ngay!',

    privateChatOnly:
      '🔒 Để bảo mật hòm thư, vui lòng chỉ sử dụng bot trong cuộc trò chuyện riêng tư (Private Chat).',
    tokenPasteRejected:
      '🛡️ <b>Bảo mật:</b> Không dán trực tiếp chuỗi mật khẩu/token vào khung chat Telegram.\nVui lòng xóa tin nhắn vừa gửi và nhấn nút <b>Import dữ liệu</b> để nhập qua giao diện bảo mật.',
    rateLimited: '⏳ Bạn thao tác quá nhanh. Vui lòng thử lại sau {seconds} giây.',

    folderInboxTitle: '📥 <b>Inbox</b>',
    folderJunkTitle: '🛡️ <b>Junk Mail</b>',
    pageInfo: 'Trang {page}',
    emptyFolder: '📭 Không có email nào trong thư mục này.',
    selectEmailHint: 'Nhấn nút số bên dưới để xem nội dung email:',

    detailFrom: 'Người gửi',
    detailSubject: 'Tiêu đề',
    detailTime: 'Thời gian',
    detailOtp: 'Mã OTP',
    detailPartInfo: '<i>(Phần {part}/{totalParts})</i>',
    detailNoSubject: '(Không có tiêu đề)',
    detailUnknownSender: '(Không rõ)',
    detailEmptyBody: '(Email không có nội dung văn bản)',

    langTitle: '🌐 <b>Chọn ngôn ngữ / Select language / Escolha o idioma:</b>',
    langUpdated: '✅ Đã chuyển sang Tiếng Việt.',

    errFetchMail: '⚠️ Không thể tải email lúc này ({reason}).',
    errMessageExpired: 'Phiên tra cứu đã hết hạn hoặc bạn không còn quyền truy cập tài khoản này.',
    refreshedToast: 'Đã làm mới!',
  },

  en: {
    welcomeTitle: '📬 <b>Outlook / Hotmail Mail Bot</b>',
    welcomeBody:
      'Send an <b>email address</b> directly in this chat (e.g. <code>example@outlook.com</code>) to look up and read any mailbox you have access to.\n\n🆔 Your Telegram ID: <code>{uid}</code>',

    btnImportData: '📥 Import Data',
    btnOpenImportForm: '🔐 Open Secure Import Form',
    btnInbox: '📥 Inbox',
    btnJunk: '🛡️ Junk Mail',
    btnRefresh: '🔄 Refresh',
    btnBack: '⬅️ Back',
    btnMainMenu: '🏠 Main Menu',
    btnPrev: '⬅️ Prev',
    btnNext: 'Next ➡️',
    btnPartPrev: '◀️ Prev Part',
    btnPartNext: 'Next Part ▶️',
    btnLanguage: '🌐 Language',

    mailboxFoundTitle: '✅ <b>Account Available</b>',
    mailboxFoundBody:
      '📧 Email: <code>{email}</code>\n\nChoose a folder below to read emails immediately (no re-login required):',
    mailboxNotFound:
      '❌ <b>No Data Found</b>\n\nNo accessible mailbox found for <code>{email}</code> for your Telegram ID <code>{uid}</code>.',
    invalidInputHint:
      '💡 Please send a valid <b>email address</b> (e.g. <code>name@outlook.com</code>) to look up a mailbox, or tap <b>Import Data</b> below.',

    importPromptTitle: '📥 <b>Import Account Data</b>',
    importPromptBody:
      'Tap below to open the secure import interface (supports pasting lines or uploading <code>.txt</code> in <code>email|password|refresh_token|client_id</code> format).\n\n🔒 Imported accounts belong exclusively to your Telegram user.',
    importLocalUrlNote: '\n\n🔗 Import URL:\n{url}',
    importNotifyTitle: '📥 <b>Import Summary</b>',
    importNotifyStats:
      '• Succeeded: <b>{created}</b>\n• Duplicates: <b>{duplicates}</b>\n• Failed: <b>{failed}</b>',
    importNotifyReady:
      '\n💡 Send any imported email address in this chat to start reading emails!',

    privateChatOnly: '🔒 For your privacy, please use this bot in a direct Private Chat.',
    tokenPasteRejected:
      '🛡️ <b>Security Notice:</b> Please do not paste raw passwords or tokens directly into chat.\nDelete that message and tap <b>Import Data</b> to use the secure import interface.',
    rateLimited: '⏳ Too many requests. Please wait {seconds}s and try again.',

    folderInboxTitle: '📥 <b>Inbox</b>',
    folderJunkTitle: '🛡️ <b>Junk Mail</b>',
    pageInfo: 'Page {page}',
    emptyFolder: '📭 No emails found in this folder.',
    selectEmailHint: 'Tap a number button below to read the full email:',

    detailFrom: 'From',
    detailSubject: 'Subject',
    detailTime: 'Date',
    detailOtp: 'OTP Code',
    detailPartInfo: '<i>(Part {part}/{totalParts})</i>',
    detailNoSubject: '(No subject)',
    detailUnknownSender: '(Unknown)',
    detailEmptyBody: '(No plain text content)',

    langTitle: '🌐 <b>Select language / Chọn ngôn ngữ / Escolha o idioma:</b>',
    langUpdated: '✅ Language switched to English.',

    errFetchMail: '⚠️ Unable to fetch emails ({reason}).',
    errMessageExpired: 'This lookup session expired or you no longer have access to this mailbox.',
    refreshedToast: 'Refreshed!',
  },

  'pt-BR': {
    welcomeTitle: '📬 <b>Bot de E-mail Outlook / Hotmail</b>',
    welcomeBody:
      'Envie diretamente o <b>endereço de e-mail</b> neste chat (ex.: <code>exemplo@outlook.com</code>) para consultar e ler rapidamente a caixa autorizada.\n\n🆔 Seu Telegram ID: <code>{uid}</code>',

    btnImportData: '📥 Importar dados',
    btnOpenImportForm: '🔐 Abrir formulário seguro de Importação',
    btnInbox: '📥 Inbox',
    btnJunk: '🛡️ Junk Mail',
    btnRefresh: '🔄 Atualizar',
    btnBack: '⬅️ Voltar',
    btnMainMenu: '🏠 Menu principal',
    btnPrev: '⬅️ Anterior',
    btnNext: 'Próxima ➡️',
    btnPartPrev: '◀️ Parte ant.',
    btnPartNext: 'Próx. parte ▶️',
    btnLanguage: '🌐 Idioma',

    mailboxFoundTitle: '✅ <b>Conta Disponível</b>',
    mailboxFoundBody:
      '📧 E-mail: <code>{email}</code>\n\nEscolha uma pasta abaixo para ler os e-mails imediatamente (sem precisar fazer login novamente):',
    mailboxNotFound:
      '❌ <b>Sem dados</b>\n\nNenhuma conta disponível encontrada para <code>{email}</code> para o seu Telegram ID <code>{uid}</code>.',
    invalidInputHint:
      '💡 Envie um <b>endereço de e-mail válido</b> (ex.: <code>nome@outlook.com</code>) para consultar a caixa ou toque em <b>Importar dados</b> abaixo.',

    importPromptTitle: '📥 <b>Importar Dados de Contas</b>',
    importPromptBody:
      'Toque abaixo para abrir a interface segura de importação (suporta colar linhas ou enviar arquivo <code>.txt</code> no formato <code>email|password|refresh_token|client_id</code>).\n\n🔒 Os dados importados pertencem exclusivamente a você.',
    importLocalUrlNote: '\n\n🔗 Link de importação:\n{url}',
    importNotifyTitle: '📥 <b>Resultado da Importação</b>',
    importNotifyStats:
      '• Sucesso: <b>{created}</b>\n• Duplicadas: <b>{duplicates}</b>\n• Falhas: <b>{failed}</b>',
    importNotifyReady:
      '\n💡 Envie qualquer endereço de e-mail importado neste chat para ler as mensagens!',

    privateChatOnly: '🔒 Para sua privacidade, use este bot apenas em conversa privada.',
    tokenPasteRejected:
      '🛡️ <b>Segurança:</b> Não cole senhas ou tokens diretamente no chat.\nApague a mensagem e use o botão <b>Importar dados</b> abaixo.',
    rateLimited: '⏳ Muitas solicitações. Aguarde {seconds}s e tente novamente.',

    folderInboxTitle: '📥 <b>Inbox</b>',
    folderJunkTitle: '🛡️ <b>Junk Mail</b>',
    pageInfo: 'Página {page}',
    emptyFolder: '📭 Nenhum e-mail encontrado nesta pasta.',
    selectEmailHint: 'Toque em um número abaixo para abrir o e-mail:',

    detailFrom: 'De',
    detailSubject: 'Assunto',
    detailTime: 'Data',
    detailOtp: 'Código OTP',
    detailPartInfo: '<i>(Parte {part}/{totalParts})</i>',
    detailNoSubject: '(Sem assunto)',
    detailUnknownSender: '(Desconhecido)',
    detailEmptyBody: '(Sem conteúdo em texto)',

    langTitle: '🌐 <b>Escolha o idioma / Select language / Chọn ngôn ngữ:</b>',
    langUpdated: '✅ Idioma alterado para Português (Brasil).',

    errFetchMail: '⚠️ Não foi possível carregar os e-mails ({reason}).',
    errMessageExpired: 'Esta sessão expirou ou você não tem mais acesso a esta conta.',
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
