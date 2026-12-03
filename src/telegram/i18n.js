export const BOT_LANGUAGES = [
  { code: 'vi', label: '🇻🇳 Tiếng Việt', locale: 'vi-VN' },
  { code: 'en', label: '🇬🇧 English', locale: 'en-US' },
  { code: 'pt-BR', label: '🇧🇷 Português (BR)', locale: 'pt-BR' },
];

export const BOT_STRINGS = {
  vi: {
    welcomeTitle: '📬 <b>XTMail Bot</b>',
    welcomeBody:
      '• Gửi trực tiếp <b>địa chỉ email</b> (ví dụ: <code>example@outlook.com</code>) để tra cứu và đọc hòm thư ngay.\n• Hoặc <b>dán trực tiếp dữ liệu token</b> (1 hoặc nhiều dòng <code>email|password|refresh_token|client_id</code>, hoặc gửi file <code>.txt</code>) ngay trong khung chat này để import luôn mà không cần ra web.',

    btnImportData: '📥 Import dữ liệu',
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
      '❌ <b>Không tìm thấy dữ liệu</b>\n\nEmail <code>{email}</code> chưa được import vào hệ thống.\n💡 Dán trực tiếp dòng token <code>email|password|refresh_token|client_id</code> vào chat này để import ngay!',
    invalidInputHint:
      '💡 Gửi <b>địa chỉ email</b> (ví dụ: <code>name@outlook.com</code>) để đọc thư, hoặc dán trực tiếp dòng token <code>email|password|refresh_token|client_id</code> vào khung chat để import ngay.',

    importPromptTitle: '📥 <b>Import dữ liệu trực tiếp trên Telegram</b>',
    importPromptBody:
      'Dán trực tiếp <b>1 hoặc nhiều dòng</b> tài khoản ngay vào khung chat này (hoặc gửi file <code>.txt</code> / <code>.csv</code>):\n\n<code>email@outlook.com|password|refresh_token|client_id</code>\n\n✅ Không cần mở trình duyệt web — hệ thống tự động nhận tất cả và đồng bộ chung với XTMail.',
    importNotifyTitle: '📥 <b>Kết quả Import dữ liệu</b>',
    importNotifyStats:
      '• Thành công: <b>{created}</b>\n• Trùng lặp: <b>{duplicates}</b>\n• Thất bại: <b>{failed}</b>',
    importNotifyReady:
      '\n💡 Gửi bất kỳ địa chỉ email nào vừa import vào cuộc trò chuyện này để đọc thư ngay!',
    errFileTooLarge:
      '⚠️ File quá lớn (tối đa 2MB). Vui lòng chia nhỏ file hoặc dán trực tiếp vào chat.',

    privateChatOnly:
      '🔒 Để bảo mật hòm thư, vui lòng chỉ sử dụng bot trong cuộc trò chuyện riêng tư (Private Chat).',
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

    errFetchMail: '⚠️ Không thể xử lý lúc này ({reason}).',
    errMessageExpired: 'Phiên tra cứu đã hết hạn hoặc tài khoản không còn tồn tại.',
    refreshedToast: 'Đã làm mới!',
  },

  en: {
    welcomeTitle: '📬 <b>XTMail Bot</b>',
    welcomeBody:
      '• Send an <b>email address</b> directly (e.g. <code>example@outlook.com</code>) to look up and read its mailbox.\n• Or <b>paste token lines directly</b> in this chat (1 or multiple <code>email|password|refresh_token|client_id</code> lines, or send a <code>.txt</code> file) to import immediately without opening the web.',

    btnImportData: '📥 Import Data',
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
      '❌ <b>No Data Found</b>\n\n<code>{email}</code> has not been imported yet.\n💡 Paste its <code>email|password|refresh_token|client_id</code> line directly into this chat to import right away!',
    invalidInputHint:
      '💡 Send a valid <b>email address</b> (e.g. <code>name@outlook.com</code>) to read mail, or paste <code>email|password|refresh_token|client_id</code> directly in chat to import.',

    importPromptTitle: '📥 <b>Direct Import in Telegram</b>',
    importPromptBody:
      'Paste <b>one or more account lines</b> directly into this chat (or send a <code>.txt</code> / <code>.csv</code> file):\n\n<code>email@outlook.com|password|refresh_token|client_id</code>\n\n✅ No browser needed — all imported accounts are available immediately across Telegram Bot and XTMail Web.',
    importNotifyTitle: '📥 <b>Import Summary</b>',
    importNotifyStats:
      '• Succeeded: <b>{created}</b>\n• Duplicates: <b>{duplicates}</b>\n• Failed: <b>{failed}</b>',
    importNotifyReady:
      '\n💡 Send any imported email address in this chat to start reading emails!',
    errFileTooLarge:
      '⚠️ File is too large (max 2MB). Please split the file or paste lines directly.',

    privateChatOnly: '🔒 For your privacy, please use this bot in a direct Private Chat.',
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

    errFetchMail: '⚠️ Unable to process request ({reason}).',
    errMessageExpired: 'This lookup session expired or the mailbox was removed.',
    refreshedToast: 'Refreshed!',
  },

  'pt-BR': {
    welcomeTitle: '📬 <b>XTMail Bot</b>',
    welcomeBody:
      '• Envie diretamente o <b>endereço de e-mail</b> (ex.: <code>exemplo@outlook.com</code>) para abrir e ler a caixa.\n• Ou <b>cole os tokens diretamente</b> neste chat (1 ou várias linhas <code>email|password|refresh_token|client_id</code>, ou envie um arquivo <code>.txt</code>) para importar na hora sem precisar abrir o site.',

    btnImportData: '📥 Importar dados',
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
      '❌ <b>Sem dados</b>\n\nO e-mail <code>{email}</code> ainda não foi importado.\n💡 Cole a linha <code>email|password|refresh_token|client_id</code> diretamente neste chat para importar agora!',
    invalidInputHint:
      '💡 Envie um <b>endereço de e-mail</b> (ex.: <code>nome@outlook.com</code>) para ler e-mails, ou cole <code>email|password|refresh_token|client_id</code> diretamente no chat para importar.',

    importPromptTitle: '📥 <b>Importação Direta no Telegram</b>',
    importPromptBody:
      'Cole <b>uma ou mais linhas de conta</b> diretamente neste chat (ou envie um arquivo <code>.txt</code> / <code>.csv</code>):\n\n<code>email@outlook.com|password|refresh_token|client_id</code>\n\n✅ Sem precisar abrir navegador — todas as contas ficam disponíveis imediatamente no Bot e no XTMail Web.',
    importNotifyTitle: '📥 <b>Resultado da Importação</b>',
    importNotifyStats:
      '• Sucesso: <b>{created}</b>\n• Duplicadas: <b>{duplicates}</b>\n• Falhas: <b>{failed}</b>',
    importNotifyReady:
      '\n💡 Envie qualquer endereço de e-mail importado neste chat para ler as mensagens!',
    errFileTooLarge:
      '⚠️ Arquivo muito grande (máx. 2MB). Divida o arquivo ou cole as linhas diretamente.',

    privateChatOnly: '🔒 Para sua privacidade, use este bot apenas em conversa privada.',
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

    errFetchMail: '⚠️ Não foi possível processar ({reason}).',
    errMessageExpired: 'Esta sessão expirou ou a conta foi removida.',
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
