import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config, normalizeWebhookSecret } from '../src/config.js';
import { MailboxStorage } from '../src/services/storage.js';
import { getAccessToken, clearTokenCache } from '../src/services/oauth.js';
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

test('Redis write failure rejects Web & Telegram direct imports, rolls back memory, sends no false success message, and recovers cleanly', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xtmail-redis-fail-'));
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

  const homeRes = await invokeApp(app, '/');
  const webCookie = extractCookies(homeRes);
  assert.equal((await store.listAll()).length, 0);

  // 1. Simulate Upstash HTTP 500 failure during Website import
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
  assert.equal((await store.listAll()).length, 0);

  // 2. Simulate Upstash HTTP 200 with { error: ... } during direct Telegram token paste
  redisErrorBody = { error: 'ERR max daily request limit exceeded' };
  await bot.handleUpdate({
    message: {
      message_id: 1,
      from: { id: 555001, language_code: 'vi' },
      chat: { id: 555001, type: 'private' },
      text: `tgfail@hotmail.com|pass|${DUMMY_TOKEN_B}|${CLIENT_ID}`,
    },
  });

  assert.equal(await store.findByEmail('tgfail@hotmail.com'), null);
  assert.equal(sentTelegramMessages.length, 1);
  assert.equal(sentTelegramMessages[0].text.includes('Thành công'), false);
  assert.ok(sentTelegramMessages[0].text.includes('Lưu trữ dữ liệu thất bại'));

  // 3. Redis recovers -> direct Telegram token paste succeeds & persists!
  redisShouldFail = false;
  redisErrorBody = null;

  await bot.handleUpdate({
    message: {
      message_id: 2,
      from: { id: 555001, language_code: 'vi' },
      chat: { id: 555001, type: 'private' },
      text: `tgok@hotmail.com|pass|${DUMMY_TOKEN_B}|${CLIENT_ID}`,
    },
  });
  assert.ok(await store.findByEmail('tgok@hotmail.com'));
  assert.ok(sentTelegramMessages[1].text.includes('Thành công: <b>1</b>'));
});

test('Redis transient read failure on cold start never overwrites existing Redis data with empty state', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xtmail-redis-read-'));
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
  await seedStore.importRawTextUnified(
    `precious@outlook.com|pw|${DUMMY_TOKEN_A}|${CLIENT_ID}`,
  );
  assert.equal(kvMemory.size, 1);

  failGet = true;
  const bootingStore = new MailboxStorage({
    filePath: path.join(tmpDir, 'empty-render-disk.json'),
    secret,
    kvUrl: 'https://coldstart-redis.upstash.io',
    kvToken: 'tok',
  });

  await assert.rejects(() => bootingStore.findByEmail('precious@outlook.com'));
  assert.equal(bootingStore.loaded, false);

  failGet = false;
  const recovered = await bootingStore.findByEmail('precious@outlook.com');
  assert.ok(recovered);
  assert.equal(recovered.email, 'precious@outlook.com');
});

test('migrates v2/v3 multi-owner records (web:<sid>, tg:<uid>, admin) into one unified pool so all previously imported accounts work everywhere', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xtmail-unify-mig-'));
  const prevProd = config.isProduction;
  config.isProduction = true;

  t.after(async () => {
    config.isProduction = prevProd;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const v3File = path.join(tmpDir, 'mailboxes.json');
  await fs.writeFile(
    v3File,
    JSON.stringify({
      version: 3,
      mailboxes: [
        {
          id: 'oldwebid',
          ownerId: 'web:abcdef1234567890',
          email: 'mckaguewhiteman5441@outlook.com',
          displayEmail: 'MckagueWhiteman5441@outlook.com',
          provider: 'outlook',
          refreshToken: DUMMY_TOKEN_A,
          clientId: CLIENT_ID,
          grantedTelegramIds: [],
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
    filePath: v3File,
    secret: 'v3-unify-secret-key-1234567890!!',
  });

  const allBoxes = await store.listAll();
  assert.equal(allBoxes.length, 2);

  // Previously ungranted web:<sid> mailbox is now immediately accessible by email in Telegram!
  const mckague = await store.findByEmail('MckagueWhiteman5441@outlook.com');
  assert.ok(mckague);
  assert.equal(mckague.refreshToken, DUMMY_TOKEN_A);

  const cust = await store.findByEmail('customer_keep@hotmail.com');
  assert.ok(cust);
  assert.equal(cust.refreshToken, DUMMY_TOKEN_B);
});

test('normalizes Render base64 webhook secret for Telegram API and avoids cross-audience OAuth token pollution', async (t) => {
  const rawBase64 = 'aB3+xY9/zQ1==';
  const normalized = normalizeWebhookSecret(rawBase64);
  assert.match(normalized, /^[A-Za-z0-9_-]+$/);
  assert.equal(normalized, 'aB3-xY9_zQ1');

  clearTokenCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts = {}) => {
    const bodyStr = String(opts.body || '');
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
