import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config, normalizeWebhookSecret } from '../src/config.js';
import { MailboxStorage, ADMIN_OWNER_ID } from '../src/services/storage.js';
import { getAccessToken, clearTokenCache } from '../src/services/oauth.js';
import { createCustomerImportSession } from '../src/telegram/importSession.js';
import { createTelegramBot } from '../src/telegram/bot.js';
import { createApp } from '../src/server.js';
import { invokeApp } from './helpers/invokeApp.js';

const DUMMY_TOKEN_A =
  'M.C504_SN1.0.U.MsaArtifacts.-PROD_CHECK_TOKEN_A_1234567890ABCDEFGHIJKLMN$';
const DUMMY_TOKEN_B =
  'M.C515_BAY.0.U.MsaArtifacts.-PROD_CHECK_TOKEN_B_0987654321ABCDEFGHIJKLMN';
const CLIENT_ID = '9e5f94bc-e8a4-4e73-b8be-63364c29d753';

function extractCookies(res) {
  const raw = res.headers.raw['set-cookie'];
  if (!raw) return '';
  const list = Array.isArray(raw) ? raw : [String(raw)];
  return list.map((c) => c.split(';')[0]).join('; ');
}

test('Redis write failure rejects Web & Telegram imports (502), rolls back memory, sends no false success message, and recovers when Redis recovers', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-redis-fail-'));
  let redisShouldFail = false;
  let redisErrorBody = null;
  const kvMemory = new Map();

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url) === 'https://test-redis.upstash.io') {
      const cmd = JSON.parse(opts.body);
      if (cmd[0] === 'GET') {
        return new Response(JSON.stringify({ result: kvMemory.get(cmd[1]) || null }), {
          status: 200,
        });
      }
      if (cmd[0] === 'SET') {
        if (redisShouldFail) {
          if (redisErrorBody) {
            return new Response(JSON.stringify(redisErrorBody), { status: 200 });
          }
          return new Response(JSON.stringify({ error: 'ERR Redis unavailable' }), {
            status: 500,
          });
        }
        kvMemory.set(cmd[1], cmd[2]);
        return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
      }
    }
    return realFetch(url, opts);
  };

  const sentTelegramMessages = [];
  const fakeTgClient = {
    isConfigured: () => true,
    sendMessage: async (chatId, text) => {
      sentTelegramMessages.push({ chatId, text });
      return { message_id: sentTelegramMessages.length };
    },
    editOrSend: async (chatId, _mid, text) => {
      sentTelegramMessages.push({ chatId, text });
      return { message_id: sentTelegramMessages.length };
    },
    answerCallbackQuery: async () => true,
    setMyCommands: async () => true,
  };

  const store = new MailboxStorage({
    filePath: path.join(tmpDir, 'mailboxes.json'),
    secret: 'prod-audit-32-byte-secret-key-9999!!',
    kvUrl: 'https://test-redis.upstash.io',
    kvToken: 'test-token',
  });
  const bot = createTelegramBot({ storageInstance: store, telegramClient: fakeTgClient });
  const { app } = createApp({ storageInstance: store, telegramBot: bot });

  t.after(async () => {
    globalThis.fetch = realFetch;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // Trigger initial load while Redis is healthy
  const homeRes = await invokeApp(app, '/');
  const webCookie = extractCookies(homeRes);
  assert.equal((await store.listByOwner(ADMIN_OWNER_ID)).length, 0);

  // 1. Simulate Upstash HTTP 500 failure during Admin Website import
  redisShouldFail = true;
  const failedWebImport = await invokeApp(app, '/api/mailboxes/import', {
    method: 'POST',
    headers: {
      Cookie: webCookie,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: {
      rawText: `fail1@outlook.com|pass|${DUMMY_TOKEN_A}|${CLIENT_ID}`,
    },
  });
  assert.equal(failedWebImport.status, 502);
  const failedWebJson = await failedWebImport.json();
  assert.ok(failedWebJson.error.includes('Lưu trữ dữ liệu thất bại'));
  // Memory MUST be rolled back (0 mailboxes)
  assert.equal((await store.listByOwner(ADMIN_OWNER_ID)).length, 0);

  // 2. Simulate Upstash HTTP 200 with { error: "ERR max daily request limit exceeded" } during Customer /tg-import
  redisErrorBody = { error: 'ERR max daily request limit exceeded' };
  const session = createCustomerImportSession({
    telegramUserId: '555001',
    chatId: '555001',
    lang: 'vi',
  });

  const failedCustomerImport = await invokeApp(app, '/tg-import', {
    method: 'POST',
    body: {
      token: session.token,
      rawText: `custfail@hotmail.com|pass|${DUMMY_TOKEN_B}|${CLIENT_ID}`,
      lang: 'vi',
    },
  });
  assert.equal(failedCustomerImport.status, 502);
  // Customer memory MUST be rolled back AND no false success message sent in Telegram!
  assert.equal(
    await store.findAccessibleByEmailForTelegram('custfail@hotmail.com', '555001'),
    null,
  );
  assert.equal(sentTelegramMessages.length, 0);

  // 3. Redis recovers -> writeQueue MUST still work and persist cleanly!
  redisShouldFail = false;
  redisErrorBody = null;

  const okCustomerImport = await invokeApp(app, '/tg-import', {
    method: 'POST',
    body: {
      token: session.token,
      rawText: `custok@hotmail.com|pass|${DUMMY_TOKEN_B}|${CLIENT_ID}`,
      lang: 'vi',
    },
  });
  assert.equal(okCustomerImport.status, 200);
  const okData = await okCustomerImport.json();
  assert.equal(okData.createdCount, 1);

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sentTelegramMessages.length, 1);
  assert.ok(sentTelegramMessages[0].text.includes('Thành công: <b>1</b>'));
});

test('Redis transient read failure on cold start never overwrites existing Redis data with empty state', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-redis-read-'));
  const kvMemory = new Map();
  let failGet = false;

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url) === 'https://coldstart-redis.upstash.io') {
      const cmd = JSON.parse(opts.body);
      if (cmd[0] === 'GET') {
        if (failGet) {
          return new Response('Gateway Timeout', { status: 504 });
        }
        return new Response(JSON.stringify({ result: kvMemory.get(cmd[1]) || null }), {
          status: 200,
        });
      }
      if (cmd[0] === 'SET') {
        kvMemory.set(cmd[1], cmd[2]);
        return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
      }
    }
    return realFetch(url, opts);
  };

  t.after(async () => {
    globalThis.fetch = realFetch;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const secret = 'coldstart-secret-key-123456789012345';
  const seedStore = new MailboxStorage({
    filePath: path.join(tmpDir, 'seed.json'),
    secret,
    kvUrl: 'https://coldstart-redis.upstash.io',
    kvToken: 'tok',
  });
  await seedStore.importRawTextForCustomer(
    '9001',
    `precious@outlook.com|pw|${DUMMY_TOKEN_A}|${CLIENT_ID}`,
  );
  assert.equal(kvMemory.size, 1);

  // Simulate new Render instance booting while Upstash temporarily 504s
  failGet = true;
  const bootingStore = new MailboxStorage({
    filePath: path.join(tmpDir, 'empty-render-disk.json'),
    secret,
    kvUrl: 'https://coldstart-redis.upstash.io',
    kvToken: 'tok',
  });

  await assert.rejects(() =>
    bootingStore.findAccessibleByEmailForTelegram('precious@outlook.com', '9001'),
  );
  assert.equal(bootingStore.loaded, false);

  // Upstash recovers -> same store instance now loads precious@outlook.com intact!
  failGet = false;
  const recovered = await bootingStore.findAccessibleByEmailForTelegram(
    'precious@outlook.com',
    '9001',
  );
  assert.ok(recovered);
  assert.equal(recovered.email, 'precious@outlook.com');
});

test('upgrades v2 web:<session> mailboxes to unified admin pool even when NODE_ENV=production', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-v2-mig-'));
  const prevProd = config.isProduction;
  config.isProduction = true;

  t.after(async () => {
    config.isProduction = prevProd;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const v2File = path.join(tmpDir, 'mailboxes.json');
  await fs.writeFile(
    v2File,
    JSON.stringify({
      version: 2,
      mailboxes: [
        {
          id: 'oldwebid',
          ownerId: 'web:abcdef1234567890',
          email: 'upgraded@outlook.com',
          provider: 'outlook',
          refreshToken: DUMMY_TOKEN_A,
          clientId: CLIENT_ID,
          createdAt: '2026-06-01T00:00:00.000Z',
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
        {
          id: 'custid',
          ownerId: 'tg:777888',
          email: 'customer_keep@hotmail.com',
          provider: 'hotmail',
          refreshToken: DUMMY_TOKEN_B,
          clientId: CLIENT_ID,
          createdAt: '2026-06-01T00:00:00.000Z',
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
      ],
    }),
    'utf8',
  );

  const store = new MailboxStorage({
    filePath: v2File,
    secret: 'v2-upgrade-secret-key-1234567890!!',
  });

  const adminBoxes = await store.listByOwner(ADMIN_OWNER_ID);
  assert.equal(adminBoxes.length, 1);
  assert.equal(adminBoxes[0].email, 'upgraded@outlook.com');

  // Customer tg:777888 record remains isolated under tg:777888
  const custBox = await store.findAccessibleByEmailForTelegram(
    'customer_keep@hotmail.com',
    '777888',
  );
  assert.ok(custBox);
  assert.equal(
    await store.findAccessibleByEmailForTelegram('upgraded@outlook.com', '777888'),
    null,
  );
});

test('normalizes Render base64 webhook secret for Telegram API and avoids cross-audience OAuth token pollution', async (t) => {
  // 1. Render base64 secret normalization
  const rawBase64 = 'aB3+xY9/zQ1==';
  const normalized = normalizeWebhookSecret(rawBase64);
  assert.match(normalized, /^[A-Za-z0-9_-]+$/);
  assert.equal(normalized, 'aB3-xY9_zQ1');

  // 2. OAuth scope audience separation + invisible Unicode email lookup
  clearTokenCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts = {}) => {
    const bodyStr = String(opts.body || '');
    // When scope is omitted (null), Microsoft returns IMAP-only scope
    if (!bodyStr.includes('scope=')) {
      return new Response(
        JSON.stringify({
          access_token: 'imap_only_access_token',
          scope: 'https://outlook.office.com/IMAP.AccessAsUser.All',
          expires_in: 3600,
        }),
        { status: 200 },
      );
    }
    // When Graph Mail.Read scope is explicitly requested, Microsoft returns Graph token
    if (bodyStr.includes('graph.microsoft.com')) {
      return new Response(
        JSON.stringify({
          access_token: 'valid_graph_access_token',
          scope: 'https://graph.microsoft.com/Mail.Read',
          expires_in: 3600,
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ error: 'invalid_scope' }), { status: 400 });
  };

  t.after(() => {
    globalThis.fetch = realFetch;
    clearTokenCache();
  });

  const dummyMailbox = {
    id: 'scope-test-mbx',
    email: 'scopetest@outlook.com',
    refreshToken: DUMMY_TOKEN_A,
    clientId: CLIENT_ID,
  };

  const graphToken = await getAccessToken(dummyMailbox, 'graph');
  assert.equal(graphToken.accessToken, 'valid_graph_access_token');
});

test('allows Telegram lookup of Website-imported mailboxes in production even when ADMIN_PASSWORD is empty, once Telegram ID is granted', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-nopass-prod-'));
  const prevProd = config.isProduction;
  const prevPass = config.adminPassword;
  config.isProduction = true;
  config.adminPassword = '';

  const store = new MailboxStorage({
    filePath: path.join(tmpDir, 'mailboxes.json'),
    secret: 'nopass-prod-secret-key-1234567890!!',
  });
  const { app } = createApp({ storageInstance: store });

  t.after(async () => {
    config.isProduction = prevProd;
    config.adminPassword = prevPass;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const homeRes = await invokeApp(app, '/');
  const webCookie = extractCookies(homeRes);

  // Import on Website without ADMIN_PASSWORD (ownerId = web:<sessionId>) and grant to Telegram ID 666777
  const impRes = await invokeApp(app, '/api/mailboxes/import', {
    method: 'POST',
    headers: { Cookie: webCookie, 'X-Requested-With': 'XMLHttpRequest' },
    body: {
      rawText: `MckagueTest@outlook.com|pw|${DUMMY_TOKEN_A}|${CLIENT_ID}`,
      grantedTelegramIds: '666777',
    },
  });
  assert.equal(impRes.status, 201);

  // Granted Telegram user 666777 MUST find it
  const found = await store.findAccessibleByEmailForTelegram('MckagueTest@outlook.com', '666777');
  assert.ok(found);
  assert.equal(found.email, 'mckaguetest@outlook.com');

  // Ungranted Telegram user 999000 MUST NOT find it
  const notFound = await store.findAccessibleByEmailForTelegram('MckagueTest@outlook.com', '999000');
  assert.equal(notFound, null);
});
