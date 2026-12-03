import { config } from '../config.js';
import { getAccessToken, clearTokenCache } from './oauth.js';
import {
  listGraphFolders,
  listGraphMessages,
  getGraphMessage,
  getGraphAttachment,
} from './graphClient.js';
import {
  listImapFolders,
  listImapMessages,
  getImapMessage,
  getImapAttachment,
} from './imapClient.js';
import { storage } from './storage.js';

/**
 * Determine ordered protocol candidates for a mailbox.
 * Remembered working protocol goes first, then fallback to the other protocol.
 */
function getProtocolOrder(mailbox, requestedProtocol) {
  const pref = (requestedProtocol || mailbox.protocol || config.defaultProtocol || 'auto').toLowerCase();
  if (pref === 'imap') return ['imap', 'graph'];
  if (pref === 'graph') return ['graph', 'imap'];
  // For Outlook/Hotmail Thunderbird client ID tokens, IMAP XOAUTH2 is the most common;
  // we inspect the token scope first via auto, or try imap -> graph.
  return ['auto'];
}

/**
 * Execute a mail operation with automatic Graph <-> IMAP fallback and status tracking.
 */
async function executeWithFallback(mailbox, handlers, { forceProtocol } = {}) {
  const order = getProtocolOrder(mailbox, forceProtocol);
  const errors = [];

  // Expand 'auto' dynamically by checking what scope the token actually has first
  let protocolsToTry = order;
  if (order[0] === 'auto') {
    try {
      const autoToken = await getAccessToken(mailbox, 'auto');
      protocolsToTry =
        autoToken.protocolHint === 'graph' ? ['graph', 'imap'] : ['imap', 'graph'];
    } catch (err) {
      // If unscoped token fails, try explicit imap then graph scopes
      errors.push(`auto: ${err.message}`);
      protocolsToTry = ['imap', 'graph'];
    }
  }

  for (const protocol of protocolsToTry) {
    try {
      const tokenInfo = await getAccessToken(mailbox, protocol);
      const result = await handlers[protocol](tokenInfo.accessToken);

      if (mailbox.status !== 'live' || mailbox.protocol !== protocol || mailbox.lastError) {
        await storage.update(mailbox.id, {
          status: 'live',
          protocol,
          lastError: null,
          lastCheckedAt: new Date().toISOString(),
        });
      }
      return { protocol, result };
    } catch (err) {
      // If token expired unexpectedly (401 / auth error), retry once with forced token refresh
      const isAuthErr =
        err.status === 401 ||
        /auth|token|expired|unauthorized/i.test(err.message || '');

      if (isAuthErr) {
        try {
          clearTokenCache(mailbox.id);
          const refreshed = await getAccessToken(mailbox, protocol, { forceRefresh: true });
          const result = await handlers[protocol](refreshed.accessToken);
          await storage.update(mailbox.id, {
            status: 'live',
            protocol,
            lastError: null,
            lastCheckedAt: new Date().toISOString(),
          });
          return { protocol, result };
        } catch (retryErr) {
          errors.push(`${protocol}: ${retryErr.message}`);
          continue;
        }
      }

      errors.push(`${protocol}: ${err.message}`);
    }
  }

  const combinedError = errors.join(' | ');
  await storage.update(mailbox.id, {
    status: 'error',
    lastError: combinedError,
    lastCheckedAt: new Date().toISOString(),
  });
  throw new Error(combinedError);
}

export async function checkMailboxHealth(mailbox) {
  const { protocol, result: folders } = await executeWithFallback(mailbox, {
    graph: (token) => listGraphFolders(token),
    imap: (token) => listImapFolders(mailbox.email, token),
  });

  const inbox = folders.find((f) => f.role === 'inbox');
  const updated = await storage.update(mailbox.id, {
    status: 'live',
    protocol,
    unreadCount: inbox?.unreadCount ?? 0,
    lastError: null,
    lastCheckedAt: new Date().toISOString(),
  });

  return { mailbox: updated, protocol, folders };
}

export async function fetchFolders(mailbox) {
  const { protocol, result: folders } = await executeWithFallback(mailbox, {
    graph: (token) => listGraphFolders(token),
    imap: (token) => listImapFolders(mailbox.email, token),
  });

  const inbox = folders.find((f) => f.role === 'inbox');
  if (inbox && typeof inbox.unreadCount === 'number') {
    await storage.update(mailbox.id, { unreadCount: inbox.unreadCount }).catch(() => {});
  }

  return { protocol, folders };
}

export async function fetchMessages(
  mailbox,
  { folder = 'inbox', page = 1, limit = 100, search = '', all = false } = {},
) {
  const { result } = await executeWithFallback(mailbox, {
    graph: (token) => listGraphMessages(token, { folder, page, limit, search, all }),
    imap: (token) => listImapMessages(mailbox.email, token, { folder, page, limit, search, all }),
  });
  return result;
}

export async function fetchMessageDetail(mailbox, { folder = 'inbox', messageId } = {}) {
  const { result } = await executeWithFallback(mailbox, {
    graph: (token) => getGraphMessage(token, { messageId }),
    imap: (token) => getImapMessage(mailbox.email, token, { folder, messageId }),
  });
  return result;
}

export async function fetchAttachment(mailbox, { folder = 'inbox', messageId, attachmentId } = {}) {
  const { result } = await executeWithFallback(mailbox, {
    graph: (token) => getGraphAttachment(token, { messageId, attachmentId }),
    imap: (token) =>
      getImapAttachment(mailbox.email, token, { folder, messageId, attachmentId }),
  });
  return result;
}
