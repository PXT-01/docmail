import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from '../config.js';
import { extractOtpCodes, stripHtml } from './otpExtractor.js';

const MAX_FULL_MESSAGES = 500;

function createImapClient(email, accessToken) {
  return new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: true,
    auth: {
      user: email,
      accessToken,
    },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
}

function normalizeImapError(err) {
  if (!err) return new Error('Lỗi kết nối IMAP không xác định');

  if (err.authenticationFailed || err.serverResponseCode === 'AUTHENTICATIONFAILED') {
    const detail = err.responseText || err.message || 'AUTHENTICATE failed';
    const authErr = new Error(`Xác thực IMAP XOAUTH2 thất bại (${detail})`);
    authErr.status = 401;
    authErr.code = 'imap_auth_failed';
    return authErr;
  }

  if (
    err.code === 'ETIMEDOUT' ||
    err.code === 'ECONNREFUSED' ||
    err.code === 'ENETUNREACH' ||
    err.code === 'EHOSTUNREACH' ||
    /timeout/i.test(err.message || '')
  ) {
    const netErr = new Error(
      `Không thể kết nối IMAP ${config.imapHost}:${config.imapPort} (${err.code || err.message})`,
    );
    netErr.status = 504;
    netErr.code = err.code || 'imap_network_error';
    return netErr;
  }

  if (err.responseText && err.message === 'Command failed') {
    const cmdErr = new Error(`IMAP lỗi: ${err.responseText}`);
    cmdErr.code = err.serverResponseCode || 'imap_command_failed';
    return cmdErr;
  }

  return err;
}

async function withImapClient(email, accessToken, fn) {
  const client = createImapClient(email, accessToken);
  client.on('error', () => {
    // Prevent unhandled EventEmitter crashes on transient IMAP disconnects
  });

  try {
    await client.connect();
    return await fn(client);
  } catch (err) {
    throw normalizeImapError(err);
  } finally {
    try {
      if (client.usable) {
        await client.logout();
      } else {
        client.close();
      }
    } catch {
      try {
        client.close();
      } catch {
        // ignore
      }
    }
  }
}

function mapImapRole(mailboxInfo) {
  const special = (mailboxInfo.specialUse || '').toLowerCase();
  if (special === '\\inbox') return 'inbox';
  if (special === '\\junk') return 'junk';
  if (special === '\\sent') return 'sent';
  if (special === '\\drafts') return 'drafts';
  if (special === '\\trash') return 'trash';
  if (special === '\\archive') return 'archive';

  const lower = (mailboxInfo.name || mailboxInfo.path || '').toLowerCase();
  if (lower === 'inbox') return 'inbox';
  if (lower.includes('junk') || lower.includes('spam')) return 'junk';
  if (lower.includes('sent')) return 'sent';
  if (lower.includes('draft')) return 'drafts';
  if (lower.includes('deleted') || lower.includes('trash')) return 'trash';
  if (lower.includes('archive')) return 'archive';
  return 'other';
}

function hasAttachmentsInStructure(structure) {
  if (!structure) return false;
  if (
    structure.disposition &&
    String(structure.disposition).toLowerCase() === 'attachment'
  ) {
    return true;
  }
  if (Array.isArray(structure.childNodes)) {
    return structure.childNodes.some((child) => hasAttachmentsInStructure(child));
  }
  return false;
}

function normalizeAddresses(list = []) {
  return (list || []).map((addr) => ({
    name: addr.name || '',
    address: addr.address || '',
  }));
}

async function resolveFolderPath(client, requestedFolder = 'inbox') {
  if (!requestedFolder || requestedFolder.toLowerCase() === 'inbox') {
    return 'INBOX';
  }

  const list = await client.list();
  const reqLower = requestedFolder.toLowerCase();

  const exact = list.find(
    (m) => m.path === requestedFolder || m.path.toLowerCase() === reqLower,
  );
  if (exact) return exact.path;

  const byRole = list.find((m) => mapImapRole(m) === reqLower);
  if (byRole) return byRole.path;

  return requestedFolder;
}

async function fetchFolderHeaders(client, folderPath, { page, limit, search, all }) {
  const lock = await client.getMailboxLock(folderPath);
  try {
    const totalInBox = client.mailbox.exists || 0;
    if (totalInBox === 0) {
      return { total: 0, hasMore: false, items: [] };
    }

    const items = [];
    let total = totalInBox;
    let hasMore = false;

    if (search && search.trim()) {
      const q = search.trim();
      let uids = [];
      try {
        uids = await client.search(
          { or: [{ subject: q }, { from: q }, { body: q }] },
          { uid: true },
        );
      } catch {
        uids = await client.search({ text: q }, { uid: true });
      }

      uids.sort((a, b) => b - a);
      total = uids.length;
      const effectiveLimit = all ? MAX_FULL_MESSAGES : limit;
      const startIdx = all ? 0 : (page - 1) * effectiveLimit;
      const pageUids = uids.slice(startIdx, startIdx + effectiveLimit);
      hasMore = startIdx + effectiveLimit < total;

      if (pageUids.length > 0) {
        for await (const msg of client.fetch(
          pageUids,
          {
            uid: true,
            envelope: true,
            flags: true,
            internalDate: true,
            bodyStructure: true,
          },
          { uid: true },
        )) {
          const fromAddr = msg.envelope?.from?.[0] || {};
          const subject = msg.envelope?.subject || '(Không có tiêu đề)';
          items.push({
            id: String(msg.uid),
            folder: folderPath,
            subject,
            from: {
              name: fromAddr.name || '',
              address: fromAddr.address || '',
            },
            to: normalizeAddresses(msg.envelope?.to),
            date: (msg.envelope?.date || msg.internalDate || null)?.toISOString?.() || null,
            isRead: msg.flags?.has('\\Seen') || false,
            hasAttachments: hasAttachmentsInStructure(msg.bodyStructure),
            preview: '',
            otpCodes: extractOtpCodes(subject, '', ''),
          });
        }
        items.sort((a, b) => Number(b.id) - Number(a.id));
      }
    } else {
      const effectiveLimit = all ? MAX_FULL_MESSAGES : limit;
      const endSeq = all ? totalInBox : totalInBox - (page - 1) * effectiveLimit;
      if (endSeq >= 1) {
        const startSeq = Math.max(1, endSeq - effectiveLimit + 1);
        hasMore = startSeq > 1;

        for await (const msg of client.fetch(`${startSeq}:${endSeq}`, {
          uid: true,
          envelope: true,
          flags: true,
          internalDate: true,
          bodyStructure: true,
        })) {
          const fromAddr = msg.envelope?.from?.[0] || {};
          const subject = msg.envelope?.subject || '(Không có tiêu đề)';
          items.push({
            id: String(msg.uid),
            folder: folderPath,
            subject,
            from: {
              name: fromAddr.name || '',
              address: fromAddr.address || '',
            },
            to: normalizeAddresses(msg.envelope?.to),
            date: (msg.envelope?.date || msg.internalDate || null)?.toISOString?.() || null,
            isRead: msg.flags?.has('\\Seen') || false,
            hasAttachments: hasAttachmentsInStructure(msg.bodyStructure),
            preview: '',
            otpCodes: extractOtpCodes(subject, '', ''),
          });
        }
        items.sort((a, b) => Number(b.id) - Number(a.id));
      }
    }

    return { total, hasMore, items };
  } finally {
    lock.release();
  }
}

export async function listImapFolders(email, accessToken) {
  return withImapClient(email, accessToken, async (client) => {
    const rawList = await client.list({
      statusQuery: { messages: true, unseen: true },
    });

    const folders = rawList
      .filter((m) => !m.flags?.has('\\Noselect'))
      .map((m) => ({
        id: m.path,
        name: m.name || m.path,
        role: mapImapRole(m),
        unreadCount: m.status?.unseen ?? 0,
        totalCount: m.status?.messages ?? 0,
      }));

    const order = { inbox: 0, junk: 1, sent: 2, drafts: 3, trash: 4, archive: 5, other: 6 };
    folders.sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9));
    return folders;
  });
}

export async function listImapMessages(
  email,
  accessToken,
  { folder = 'inbox', page = 1, limit = 100, search = '', all = false } = {},
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), MAX_FULL_MESSAGES);
  const safePage = Math.max(Number(page) || 1, 1);

  return withImapClient(email, accessToken, async (client) => {
    // Combined "all" view: merges Inbox + Junk so verification emails in Spam are never missed
    if (String(folder).toLowerCase() === 'all') {
      const list = await client.list();
      const targetFolders = list.filter((m) => {
        if (m.flags?.has('\\Noselect')) return false;
        const role = mapImapRole(m);
        return role === 'inbox' || role === 'junk';
      });

      const paths =
        targetFolders.length > 0 ? targetFolders.map((m) => m.path) : ['INBOX'];
      const merged = [];
      let total = 0;

      for (const path of paths) {
        const res = await fetchFolderHeaders(client, path, {
          page: 1,
          limit: MAX_FULL_MESSAGES,
          search,
          all: true,
        });
        total += res.total;
        merged.push(...res.items);
      }

      merged.sort((a, b) => {
        const ta = a.date ? new Date(a.date).getTime() : 0;
        const tb = b.date ? new Date(b.date).getTime() : 0;
        return tb - ta;
      });

      if (all) {
        return {
          protocol: 'imap',
          folder: 'all',
          page: 1,
          limit: merged.length,
          total,
          hasMore: false,
          messages: merged.slice(0, MAX_FULL_MESSAGES),
        };
      }

      const startIdx = (safePage - 1) * safeLimit;
      const sliced = merged.slice(startIdx, startIdx + safeLimit);
      return {
        protocol: 'imap',
        folder: 'all',
        page: safePage,
        limit: safeLimit,
        total: merged.length,
        hasMore: startIdx + safeLimit < merged.length,
        messages: sliced,
      };
    }

    const folderPath = await resolveFolderPath(client, folder);
    const { total, hasMore, items } = await fetchFolderHeaders(client, folderPath, {
      page: safePage,
      limit: safeLimit,
      search,
      all,
    });

    return {
      protocol: 'imap',
      folder: folderPath,
      page: safePage,
      limit: all ? items.length : safeLimit,
      total,
      hasMore,
      messages: items,
    };
  });
}

function inlineCidImages(html, attachments = []) {
  if (!html || !attachments.length) return html;
  let result = html;
  for (const att of attachments) {
    if (att.cid && att.content && att.contentType?.startsWith('image/')) {
      const cleanCid = att.cid.replace(/^<|>$/g, '');
      const dataUri = `data:${att.contentType};base64,${att.content.toString('base64')}`;
      result = result.replaceAll(`cid:${cleanCid}`, dataUri);
    }
  }
  return result;
}

export async function getImapMessage(
  email,
  accessToken,
  { folder = 'inbox', messageId } = {},
) {
  const uid = Number(messageId);
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new Error('IMAP message UID không hợp lệ');
  }

  return withImapClient(email, accessToken, async (client) => {
    const folderPath = await resolveFolderPath(client, folder);
    const lock = await client.getMailboxLock(folderPath);

    try {
      const fetched = await client.fetchOne(
        String(uid),
        { uid: true, source: true, flags: true, envelope: true, internalDate: true },
        { uid: true },
      );

      if (!fetched || !fetched.source) {
        const err = new Error('Không tìm thấy email này trong thư mục hiện tại');
        err.status = 404;
        throw err;
      }

      const parsed = await simpleParser(fetched.source);
      const html = parsed.html ? inlineCidImages(String(parsed.html), parsed.attachments) : '';
      const text = parsed.text || stripHtml(html);

      const fromVal = parsed.from?.value?.[0] || fetched.envelope?.from?.[0] || {};
      const toList = parsed.to?.value || fetched.envelope?.to || [];
      const ccList = parsed.cc?.value || fetched.envelope?.cc || [];

      const attachments = (parsed.attachments || [])
        .map((att, index) => ({
          id: String(index),
          filename: att.filename || `attachment-${index + 1}`,
          contentType: att.contentType || 'application/octet-stream',
          size: att.size || att.content?.length || 0,
          isInline: att.contentDisposition === 'inline' && Boolean(att.cid),
        }))
        .filter((att) => !att.isInline);

      const subject = parsed.subject || fetched.envelope?.subject || '(Không có tiêu đề)';
      return {
        protocol: 'imap',
        id: String(uid),
        folder: folderPath,
        subject,
        from: {
          name: fromVal.name || '',
          address: fromVal.address || '',
        },
        to: normalizeAddresses(toList),
        cc: normalizeAddresses(ccList),
        date: (parsed.date || fetched.internalDate || null)?.toISOString?.() || null,
        isRead: fetched.flags?.has('\\Seen') || false,
        html,
        text,
        attachments,
        otpCodes: extractOtpCodes(subject, text, html),
      };
    } finally {
      lock.release();
    }
  });
}

export async function getImapAttachment(
  email,
  accessToken,
  { folder = 'inbox', messageId, attachmentId } = {},
) {
  const uid = Number(messageId);
  const idx = Number(attachmentId);
  if (!Number.isInteger(uid) || !Number.isInteger(idx) || idx < 0) {
    throw new Error('Thông số tệp đính kèm không hợp lệ');
  }

  return withImapClient(email, accessToken, async (client) => {
    const folderPath = await resolveFolderPath(client, folder);
    const lock = await client.getMailboxLock(folderPath);

    try {
      const fetched = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!fetched?.source) {
        throw new Error('Không tìm thấy email chứa tệp đính kèm');
      }

      const parsed = await simpleParser(fetched.source);
      const att = parsed.attachments?.[idx];
      if (!att) {
        throw new Error('Không tìm thấy tệp đính kèm');
      }

      return {
        filename: att.filename || `attachment-${idx + 1}`,
        contentType: att.contentType || 'application/octet-stream',
        buffer: att.content,
      };
    } finally {
      lock.release();
    }
  });
}
