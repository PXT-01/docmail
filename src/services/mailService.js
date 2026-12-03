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
import { redactSensitive } from '../utils/logger.js';

function getProtocolOrder(mailbox, requestedProtocol) {
  if (!config.imapEnabled) {
    return ['graph'];
  }
  if (mailbox.authType === 'ms_oauth') {
    return ['graph'];
  }
  const pref = (requestedProtocol || mailbox.protocol || config.defaultProtocol || 'auto').toLowerCase();
  if (pref === 'imap') return ['imap', 'graph'];
  if (pref === 'graph') return ['graph', 'imap'];
  return ['auto'];
}

async function executeWithFallback(
  mailbox,
  handlers,
  { forceProtocol, storageInstance = storage } = {},
) {
  const order = getProtocolOrder(mailbox, forceProtocol);
  const errors = [];

  let protocolsToTry = order;
  if (order[0] === 'auto') {
    try {
      const autoToken = await getAccessToken(mailbox, 'auto', { storageInstance });
      const primary = autoToken.protocolHint === 'graph' ? 'graph' : 'imap';
      protocolsToTry = config.imapEnabled
        ? primary === 'graph'
          ? ['graph', 'imap']
          : ['imap', 'graph']
        : ['graph'];
    } catch (err) {
      errors.push(`auto: ${redactSensitive(err.message)}`);
      protocolsToTry = config.imapEnabled ? ['imap', 'graph'] : ['graph'];
    }
  }

  for (const protocol of protocolsToTry) {
    if (protocol === 'imap' && !config.imapEnabled) continue;

    try {
      const tokenInfo = await getAccessToken(mailbox, protocol, { storageInstance });
      const result = await handlers[protocol](tokenInfo.accessToken);

      if (mailbox.status !== 'live' || mailbox.protocol !== protocol || mailbox.lastError) {
        await storageInstance.updateInternal(mailbox.id, {
          status: 'live',
          protocol,
          lastError: null,
          lastCheckedAt: new Date().toISOString(),
        });
      }
      return { protocol, result };
    } catch (err) {
      const isAuthErr =
        err.status === 401 ||
        /auth|token|expired|unauthorized/i.test(err.message || '');

      if (isAuthErr) {
        try {
          clearTokenCache(mailbox.id);
          const refreshed = await getAccessToken(mailbox, protocol, {
            forceRefresh: true,
            storageInstance,
          });
          const result = await handlers[protocol](refreshed.accessToken);
          await storageInstance.updateInternal(mailbox.id, {
            status: 'live',
            protocol,
            lastError: null,
            lastCheckedAt: new Date().toISOString(),
          });
          return { protocol, result };
        } catch (retryErr) {
          errors.push(`${protocol}: ${redactSensitive(retryErr.message)}`);
          continue;
        }
      }

      errors.push(`${protocol}: ${redactSensitive(err.message)}`);
    }
  }

  const combinedError = errors.join(' | ');
  await storageInstance.updateInternal(mailbox.id, {
    status: 'error',
    lastError: combinedError,
    lastCheckedAt: new Date().toISOString(),
  });
  throw new Error(combinedError);
}

export async function checkMailboxHealth(mailbox, { storageInstance = storage } = {}) {
  const { protocol, result: folders } = await executeWithFallback(
    mailbox,
    {
      graph: (token) => listGraphFolders(token),
      imap: (token) => listImapFolders(mailbox.email, token),
    },
    { storageInstance },
  );

  const inbox = folders.find((f) => f.role === 'inbox');
  const updated = await storageInstance.updateInternal(mailbox.id, {
    status: 'live',
    protocol,
    unreadCount: inbox?.unreadCount ?? 0,
    lastError: null,
    lastCheckedAt: new Date().toISOString(),
  });

  return { mailbox: updated, protocol, folders };
}

export async function fetchFolders(mailbox, { storageInstance = storage } = {}) {
  const { protocol, result: folders } = await executeWithFallback(
    mailbox,
    {
      graph: (token) => listGraphFolders(token),
      imap: (token) => listImapFolders(mailbox.email, token),
    },
    { storageInstance },
  );

  const inbox = folders.find((f) => f.role === 'inbox');
  if (inbox && typeof inbox.unreadCount === 'number') {
    await storageInstance
      .updateInternal(mailbox.id, { unreadCount: inbox.unreadCount })
      .catch(() => {});
  }

  return { protocol, folders };
}

export async function fetchMessages(
  mailbox,
  { folder = 'inbox', page = 1, limit = 100, search = '', all = false, storageInstance = storage } = {},
) {
  const { result } = await executeWithFallback(
    mailbox,
    {
      graph: (token) => listGraphMessages(token, { folder, page, limit, search, all }),
      imap: (token) => listImapMessages(mailbox.email, token, { folder, page, limit, search, all }),
    },
    { storageInstance },
  );
  return result;
}

export async function fetchMessageDetail(
  mailbox,
  { folder = 'inbox', messageId, storageInstance = storage } = {},
) {
  const { result } = await executeWithFallback(
    mailbox,
    {
      graph: (token) => getGraphMessage(token, { messageId }),
      imap: (token) => getImapMessage(mailbox.email, token, { folder, messageId }),
    },
    { storageInstance },
  );
  return result;
}

export async function fetchAttachment(
  mailbox,
  { folder = 'inbox', messageId, attachmentId, storageInstance = storage } = {},
) {
  const { result } = await executeWithFallback(
    mailbox,
    {
      graph: (token) => getGraphAttachment(token, { messageId, attachmentId }),
      imap: (token) =>
        getImapAttachment(mailbox.email, token, { folder, messageId, attachmentId }),
    },
    { storageInstance },
  );
  return result;
}
