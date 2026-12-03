import { extractOtpCodes, stripHtml } from './otpExtractor.js';

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0/me';
const MAX_FULL_MESSAGES = 500;

const WELL_KNOWN_MAP = {
  inbox: 'inbox',
  junk: 'junkemail',
  spam: 'junkemail',
  sent: 'sentitems',
  drafts: 'drafts',
  trash: 'deleteditems',
  deleted: 'deleteditems',
};

async function graphFetchUrl(accessToken, fullUrl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(fullUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        Prefer: 'outlook.body-content-type="html"',
      },
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data?.error?.message || `Graph API HTTP ${res.status}`;
      const err = new Error(message);
      err.status = res.status;
      err.code = data?.error?.code || `graph_${res.status}`;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('Timeout kết nối tới Microsoft Graph API');
      timeoutErr.code = 'graph_timeout';
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function graphFetch(accessToken, urlPath) {
  return graphFetchUrl(accessToken, `${GRAPH_BASE}${urlPath}`);
}

function classifyFolderRole(displayName = '') {
  const lower = displayName.toLowerCase();
  if (lower === 'inbox' || lower.includes('hộp thư đến')) return 'inbox';
  if (lower.includes('junk') || lower.includes('spam') || lower.includes('rác')) return 'junk';
  if (lower.includes('sent') || lower.includes('đã gửi')) return 'sent';
  if (lower.includes('draft') || lower.includes('nháp')) return 'drafts';
  if (lower.includes('deleted') || lower.includes('trash') || lower.includes('đã xóa')) return 'trash';
  if (lower.includes('archive') || lower.includes('lưu trữ')) return 'archive';
  return 'other';
}

function mapGraphMessageSummary(msg, folder) {
  const preview = msg.bodyPreview || '';
  return {
    id: msg.id,
    folder,
    subject: msg.subject || '(Không có tiêu đề)',
    from: {
      name: msg.from?.emailAddress?.name || '',
      address: msg.from?.emailAddress?.address || '',
    },
    to: (msg.toRecipients || []).map((r) => ({
      name: r.emailAddress?.name || '',
      address: r.emailAddress?.address || '',
    })),
    date: msg.receivedDateTime || null,
    isRead: Boolean(msg.isRead),
    hasAttachments: Boolean(msg.hasAttachments),
    preview,
    otpCodes: extractOtpCodes(msg.subject || '', preview, ''),
  };
}

export async function listGraphFolders(accessToken) {
  const data = await graphFetch(accessToken, '/mailFolders?$top=50');
  const folders = (data.value || []).map((f) => ({
    id: f.id,
    name: f.displayName,
    role: classifyFolderRole(f.displayName),
    unreadCount: f.unreadItemCount ?? 0,
    totalCount: f.totalItemCount ?? 0,
  }));

  const order = { inbox: 0, junk: 1, sent: 2, drafts: 3, trash: 4, archive: 5, other: 6 };
  folders.sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9));
  return folders;
}

export async function listGraphMessages(
  accessToken,
  { folder = 'inbox', page = 1, limit = 100, search = '', all = false } = {},
) {
  const folderKey = String(folder || 'inbox').toLowerCase();
  const select = 'id,subject,from,toRecipients,receivedDateTime,isRead,hasAttachments,bodyPreview';

  // Fetch ALL messages across all folders (/me/messages) or a specific folder
  const basePath =
    folderKey === 'all'
      ? '/messages'
      : `/mailFolders/${WELL_KNOWN_MAP[folderKey] || encodeURIComponent(folder)}/messages`;

  if (all && !search.trim()) {
    const collected = [];
    let nextUrl = `${GRAPH_BASE}${basePath}?$top=100&$select=${select}&$orderby=receivedDateTime%20desc&$count=true`;
    let total = null;

    while (nextUrl && collected.length < MAX_FULL_MESSAGES) {
      const data = await graphFetchUrl(accessToken, nextUrl);
      if (total === null && typeof data['@odata.count'] === 'number') {
        total = data['@odata.count'];
      }
      const batch = (data.value || []).map((m) => mapGraphMessageSummary(m, folder));
      collected.push(...batch);
      nextUrl = data['@odata.nextLink'] || null;
    }

    return {
      protocol: 'graph',
      folder,
      page: 1,
      limit: collected.length,
      total: total ?? collected.length,
      hasMore: Boolean(nextUrl),
      messages: collected.slice(0, MAX_FULL_MESSAGES),
    };
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);
  const skip = (safePage - 1) * safeLimit;

  let url;
  if (search && search.trim()) {
    const q = encodeURIComponent(`"${search.trim().replace(/"/g, '')}"`);
    url = `${basePath}?$top=${safeLimit}&$search=${q}&$select=${select}`;
  } else {
    url = `${basePath}?$top=${safeLimit}&$skip=${skip}&$select=${select}&$orderby=receivedDateTime%20desc&$count=true`;
  }

  const data = await graphFetch(accessToken, url);
  const items = (data.value || []).map((msg) => mapGraphMessageSummary(msg, folder));
  const total = typeof data['@odata.count'] === 'number' ? data['@odata.count'] : items.length;
  const hasMore = Boolean(data['@odata.nextLink']);

  return {
    protocol: 'graph',
    folder,
    page: safePage,
    limit: safeLimit,
    total,
    hasMore,
    messages: items,
  };
}

export async function getGraphMessage(accessToken, { messageId }) {
  const encodedId = encodeURIComponent(messageId);
  const msg = await graphFetch(accessToken, `/messages/${encodedId}`);

  let attachments = [];
  if (msg.hasAttachments) {
    const attData = await graphFetch(
      accessToken,
      `/messages/${encodedId}/attachments?$select=id,name,contentType,size,isInline`,
    ).catch(() => ({ value: [] }));

    attachments = (attData.value || [])
      .filter((a) => !a.isInline)
      .map((a) => ({
        id: a.id,
        filename: a.name || 'attachment',
        contentType: a.contentType || 'application/octet-stream',
        size: a.size || 0,
      }));
  }

  const isHtml = (msg.body?.contentType || '').toLowerCase() === 'html';
  const html = isHtml ? msg.body?.content || '' : '';
  const text = isHtml ? stripHtml(html) : msg.body?.content || msg.bodyPreview || '';

  return {
    protocol: 'graph',
    id: msg.id,
    subject: msg.subject || '(Không có tiêu đề)',
    from: {
      name: msg.from?.emailAddress?.name || '',
      address: msg.from?.emailAddress?.address || '',
    },
    to: (msg.toRecipients || []).map((r) => ({
      name: r.emailAddress?.name || '',
      address: r.emailAddress?.address || '',
    })),
    cc: (msg.ccRecipients || []).map((r) => ({
      name: r.emailAddress?.name || '',
      address: r.emailAddress?.address || '',
    })),
    date: msg.receivedDateTime || null,
    isRead: Boolean(msg.isRead),
    html,
    text,
    attachments,
    otpCodes: extractOtpCodes(msg.subject || '', text, html),
  };
}

export async function getGraphAttachment(accessToken, { messageId, attachmentId }) {
  const encodedMsg = encodeURIComponent(messageId);
  const encodedAtt = encodeURIComponent(attachmentId);
  const att = await graphFetch(accessToken, `/messages/${encodedMsg}/attachments/${encodedAtt}`);

  if (!att.contentBytes) {
    throw new Error('Không tìm thấy dữ liệu tệp đính kèm');
  }

  return {
    filename: att.name || 'attachment',
    contentType: att.contentType || 'application/octet-stream',
    buffer: Buffer.from(att.contentBytes, 'base64'),
  };
}
