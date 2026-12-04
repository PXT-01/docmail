import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { MailboxStorage } from '../src/services/storage.js';
import { isEncryptedValue } from '../src/services/cryptoBox.js';
import { redactSensitive } from '../src/utils/logger.js';
import { createApp } from '../src/server.js';
import { invokeApp } from './helpers/invokeApp.js';

const DUMMY_REFRESH_TOKEN =
  'M.C504_SN1.0.U.MsaArtifacts.-TEST_SECRET_REFRESH_TOKEN_1234567890ABCDEFGHIJKLMN$';
const CLIENT_ID = '9e5f94bc-e8a4-4e73-b8be-63364c29d753';

function extractCookieMap(res, existing = {}) {
  const next = { ...existing };
  const raw = res.headers.raw['set-cookie'];
  if (!raw) return next;
  const list = Array.isArray(raw) ? raw : [String(raw)];
  for (const c of list) {
    const pair = c.split(';')[0];
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (v) next[k] = v;
      else delete next[k];
    }
  }
  return next;
}

function serializeCookieMap(map) {
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

test('encrypts credentials at rest, preserves legacy data without re-importing, and persists permanently via Upstash Redis KV', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xtmail-kv-test-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const legacyFile = path.join(tmpDir, 'legacy.json');
  await fs.writeFile(
    legacyFile,
    JSON.stringify({
      version: 1,
      mailboxes: [
        {
          id: 'old123',
          email: 'legacy_account@outlook.com',
          provider: 'outlook',
          password: 'OldPassword1',
          refreshToken: DUMMY_REFRESH_TOKEN,
          clientId: CLIENT_ID,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    }),
    'utf8',
  );

  const kvMemory = new Map();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url) === 'https://fake-kv.upstash.io') {
      const cmd = JSON.parse(opts.body);
      if (cmd[0] === 'GET') {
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
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const secret = 'my-super-secret-storage-key-1234567890';
  const store1 = new MailboxStorage({
    filePath: legacyFile,
    secret,
    kvUrl: 'https://fake-kv.upstash.io',
    kvToken: 'fake-kv-token',
  });

  const allBoxes = await store1.listAll();
  assert.equal(allBoxes.length, 1);
  assert.equal(allBoxes[0].email, 'legacy_account@outlook.com');
  // Sanitized record never leaks tokenPreview, password, or clientId
  assert.equal('tokenPreview' in allBoxes[0], false);
  assert.equal('clientId' in allBoxes[0], false);

  const rawDisk = await fs.readFile(legacyFile, 'utf8');
  assert.equal(rawDisk.includes(DUMMY_REFRESH_TOKEN), false);
  assert.equal(rawDisk.includes('OldPassword1'), false);
  assert.equal(isEncryptedValue(JSON.parse(rawDisk).mailboxes[0].refreshToken), true);

  const emptyDiskFile = path.join(tmpDir, 'after-redeploy', 'mailboxes.json');
  const storeAfterRedeploy = new MailboxStorage({
    filePath: emptyDiskFile,
    secret,
    kvUrl: 'https://fake-kv.upstash.io',
    kvToken: 'fake-kv-token',
  });

  const foundUserA = await storeAfterRedeploy.findByEmail('legacy_account@outlook.com');
  assert.ok(foundUserA);
  assert.equal(foundUserA.refreshToken, DUMMY_REFRESH_TOKEN);
});

test('redacts tokens, secrets, and auth codes from log messages', () => {
  const dirty = `Error calling Graph with Bearer eyJhbGciOiJIUzI1NiJ9.abc.def and refresh_token=${DUMMY_REFRESH_TOKEN}&code=M.C504_AUTH_CODE_SECRET_12345678901234567890 bot 123456789:AAH_secret_bot_token_123456789012345`;
  const clean = redactSensitive(dirty);

  assert.equal(clean.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(clean.includes(DUMMY_REFRESH_TOKEN), false);
  assert.equal(clean.includes('AAH_secret_bot_token'), false);
  assert.ok(clean.includes('[REDACTED]'));
});

test('Web blank-by-default & anti-dump security: visitors cannot list, export, or delete warehouse; unlocking 1 email grants ONLY that email; ADMIN_PASSWORD unlocks warehouse', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xtmail-warehouse-sec-'));
  const prevAdminPass = config.adminPassword;
  config.adminPassword = 'TopSecretAdminPass2026';

  const store = new MailboxStorage({
    filePath: path.join(tmpDir, 'mailboxes.json'),
    secret: 'unit-test-32-byte-encryption-secret-key!!',
  });
  await store.importRawTextUnified(
    [
      `secret1@outlook.com|pass1|${DUMMY_REFRESH_TOKEN}|${CLIENT_ID}`,
      `secret2@outlook.com|pass2|${DUMMY_REFRESH_TOKEN}|${CLIENT_ID}`,
    ].join('\n'),
  );
  const allStored = await store.listAll();
  const secret1Id = allStored.find((m) => m.email === 'secret1@outlook.com').id;
  const secret2Id = allStored.find((m) => m.email === 'secret2@outlook.com').id;

  const { app } = createApp({ storageInstance: store, webhookSecret: 'wh-sec' });

  t.after(async () => {
    config.adminPassword = prevAdminPass;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. Visitor opens homepage -> gets session cookie, sees BLANK mailbox list (0 accounts leaked!)
  const homeRes = await invokeApp(app, '/');
  let visitorCookies = extractCookieMap(homeRes);

  const listRes = await invokeApp(app, '/api/mailboxes', {
    headers: { Cookie: serializeCookieMap(visitorCookies) },
  });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.deepEqual(listData.mailboxes, []);

  // 2. Visitor CANNOT view ?warehouse=1, CANNOT export .txt, CANNOT delete accounts (401)
  const warehouseTry = await invokeApp(app, '/api/mailboxes?warehouse=1', {
    headers: { Cookie: serializeCookieMap(visitorCookies) },
  });
  assert.equal(warehouseTry.status, 401);

  const exportTry = await invokeApp(app, '/api/mailboxes/export', {
    headers: { Cookie: serializeCookieMap(visitorCookies) },
  });
  assert.equal(exportTry.status, 401);

  const deleteAllTry = await invokeApp(app, '/api/mailboxes', {
    method: 'DELETE',
    headers: {
      Cookie: serializeCookieMap(visitorCookies),
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  assert.equal(deleteAllTry.status, 401);

  const deleteOneTry = await invokeApp(app, `/api/mailboxes/${secret1Id}`, {
    method: 'DELETE',
    headers: {
      Cookie: serializeCookieMap(visitorCookies),
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  assert.equal(deleteOneTry.status, 401);

  // 3. Visitor CANNOT access /api/mailboxes/:id/folders directly by guessing ID without looking up email first (403)
  const directIdTry = await invokeApp(app, `/api/mailboxes/${secret1Id}/folders`, {
    headers: { Cookie: serializeCookieMap(visitorCookies) },
  });
  assert.equal(directIdTry.status, 403);

  // 4. Visitor enters exact email "secret1@outlook.com" -> unlocks ONLY secret1 (NOT secret2!)
  const lookupRes = await invokeApp(app, '/api/mailboxes/by-email/secret1@outlook.com', {
    headers: { Cookie: serializeCookieMap(visitorCookies) },
  });
  assert.equal(lookupRes.status, 200);
  visitorCookies = extractCookieMap(lookupRes, visitorCookies);
  assert.ok(visitorCookies.mbx_grant);

  // secret2 is STILL forbidden (403) even with secret1 unlocked!
  const otherIdTry = await invokeApp(app, `/api/mailboxes/${secret2Id}/folders`, {
    headers: { Cookie: serializeCookieMap(visitorCookies) },
  });
  assert.equal(otherIdTry.status, 403);

  // 5. Importing 1 new account returns ONLY that 1 account (never leaks secret1/secret2!)
  const impRes = await invokeApp(app, '/api/mailboxes/import', {
    method: 'POST',
    headers: {
      Cookie: serializeCookieMap(visitorCookies),
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: {
      rawText: `visitornew@outlook.com|pass3|${DUMMY_REFRESH_TOKEN}|${CLIENT_ID}`,
    },
  });
  assert.equal(impRes.status, 201);
  const impJson = await impRes.json();
  assert.equal(impJson.mailboxes.length, 1);
  assert.equal(impJson.mailboxes[0].email, 'visitornew@outlook.com');

  // 6. Admin logs in with ADMIN_PASSWORD -> unlocks full warehouse (3 accounts) & .txt export!
  const okLogin = await invokeApp(app, '/api/auth/admin-login', {
    method: 'POST',
    headers: {
      Cookie: serializeCookieMap(visitorCookies),
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: { password: 'TopSecretAdminPass2026' },
  });
  assert.equal(okLogin.status, 200);
  const adminCookies = extractCookieMap(okLogin, visitorCookies);

  const adminWarehouse = await invokeApp(app, '/api/mailboxes?warehouse=1', {
    headers: { Cookie: serializeCookieMap(adminCookies) },
  });
  assert.equal(adminWarehouse.status, 200);
  const whJson = await adminWarehouse.json();
  assert.equal(whJson.mailboxes.length, 3);

  const adminExport = await invokeApp(app, '/api/mailboxes/export', {
    headers: { Cookie: serializeCookieMap(adminCookies) },
  });
  assert.equal(adminExport.status, 200);
  assert.ok((await adminExport.text()).includes('secret1@outlook.com'));
});

test('enforces HTTP rate limiting (429) and supports bot-only APP_MODE', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xtmail-rate-test-'));
  const prevAuthLimit = config.authRateLimitPerMin;
  const prevEnableWeb = config.enableWeb;
  const prevAppMode = config.appMode;

  config.authRateLimitPerMin = 2;
  const store = new MailboxStorage({
    filePath: path.join(tmpDir, 'mailboxes.json'),
    secret: 'rate-test-32-byte-encryption-secret!!',
  });
  const { app } = createApp({ storageInstance: store });

  t.after(async () => {
    config.authRateLimitPerMin = prevAuthLimit;
    config.enableWeb = prevEnableWeb;
    config.appMode = prevAppMode;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const homeRes = await invokeApp(app, '/');
  const cookie = serializeCookieMap(extractCookieMap(homeRes));

  await invokeApp(app, '/api/mailboxes/preview', {
    method: 'POST',
    headers: { Cookie: cookie, 'X-Requested-With': 'XMLHttpRequest' },
    body: { rawText: '' },
  });
  await invokeApp(app, '/api/mailboxes/preview', {
    method: 'POST',
    headers: { Cookie: cookie, 'X-Requested-With': 'XMLHttpRequest' },
    body: { rawText: '' },
  });
  const r3 = await invokeApp(app, '/api/mailboxes/preview', {
    method: 'POST',
    headers: { Cookie: cookie, 'X-Requested-With': 'XMLHttpRequest' },
    body: { rawText: '' },
  });
  assert.equal(r3.status, 429);

  config.enableWeb = false;
  config.appMode = 'bot';
  const { app: botOnlyApp } = createApp({ storageInstance: store });
  const healthRes = await invokeApp(botOnlyApp, '/api/health');
  assert.equal(healthRes.status, 200);
  const disabledWebApi = await invokeApp(botOnlyApp, '/api/mailboxes', {
    headers: { Cookie: cookie },
  });
  assert.equal(disabledWebApi.status, 404);
});
