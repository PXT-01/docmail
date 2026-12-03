import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { MailboxStorage, ADMIN_OWNER_ID } from '../src/services/storage.js';
import { isEncryptedValue } from '../src/services/cryptoBox.js';
import { redactSensitive } from '../src/utils/logger.js';
import { createApp } from '../src/server.js';
import { parseTokenLine } from '../src/services/tokenParser.js';
import { invokeApp } from './helpers/invokeApp.js';

const DUMMY_REFRESH_TOKEN =
  'M.C504_SN1.0.U.MsaArtifacts.-TEST_SECRET_REFRESH_TOKEN_1234567890ABCDEFGHIJKLMN$';
const CLIENT_ID = '9e5f94bc-e8a4-4e73-b8be-63364c29d753';

function extractCookies(res) {
  const raw = res.headers.raw['set-cookie'];
  if (!raw) return '';
  const list = Array.isArray(raw) ? raw : [String(raw)];
  return list.map((c) => c.split(';')[0]).join('; ');
}

test('encrypts credentials at rest, preserves legacy data without re-importing, and survives redeploy via cloud KV', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-kv-test-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  // 1. Write a v1 legacy mailboxes.json (no ownerId, plaintext token) to verify zero-loss migration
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

  // Mock Upstash Redis REST KV in memory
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

  const adminList = await store1.listByOwner(ADMIN_OWNER_ID);
  assert.equal(adminList.length, 1);
  assert.equal(adminList[0].email, 'legacy_account@outlook.com');

  // Grant permission to Telegram User 88888
  await store1.setTelegramPermissions(adminList[0].id, ADMIN_OWNER_ID, ['88888']);

  // Verify disk file is now encrypted (never plaintext)
  const rawDisk = await fs.readFile(legacyFile, 'utf8');
  assert.equal(rawDisk.includes(DUMMY_REFRESH_TOKEN), false);
  assert.equal(rawDisk.includes('OldPassword1'), false);
  assert.equal(isEncryptedValue(JSON.parse(rawDisk).mailboxes[0].refreshToken), true);

  // 2. Simulate Render redeploy (brand new empty container disk, loading from remote KV!)
  const emptyDiskFile = path.join(tmpDir, 'after-redeploy', 'mailboxes.json');
  const storeAfterRedeploy = new MailboxStorage({
    filePath: emptyDiskFile,
    secret,
    kvUrl: 'https://fake-kv.upstash.io',
    kvToken: 'fake-kv-token',
  });

  const foundForTg = await storeAfterRedeploy.findAccessibleByEmailForTelegram(
    'legacy_account@outlook.com',
    '88888',
  );
  assert.ok(foundForTg);
  assert.equal(foundForTg.refreshToken, DUMMY_REFRESH_TOKEN);

  // Unauthorized Telegram User 99999 cannot access it
  const blockedTg = await storeAfterRedeploy.findAccessibleByEmailForTelegram(
    'legacy_account@outlook.com',
    '99999',
  );
  assert.equal(blockedTg, null);
});

test('redacts tokens, secrets, and auth codes from log messages', () => {
  const dirty = `Error calling Graph with Bearer eyJhbGciOiJIUzI1NiJ9.abc.def and refresh_token=${DUMMY_REFRESH_TOKEN}&code=M.C504_AUTH_CODE_SECRET_12345678901234567890 bot 123456789:AAH_secret_bot_token_123456789012345`;
  const clean = redactSensitive(dirty);

  assert.equal(clean.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(clean.includes(DUMMY_REFRESH_TOKEN), false);
  assert.equal(clean.includes('AAH_secret_bot_token'), false);
  assert.ok(clean.includes('[REDACTED]'));
});

test('protects Admin Web API with ADMIN_PASSWORD, blocks CSRF, and manages Telegram permissions', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-admin-test-'));
  const prevAdminPass = config.adminPassword;
  config.adminPassword = 'TopSecretAdminPass2026';

  const store = new MailboxStorage({
    filePath: path.join(tmpDir, 'mailboxes.json'),
    secret: 'unit-test-32-byte-encryption-secret-key!!',
  });
  const { app } = createApp({ storageInstance: store, webhookSecret: 'wh-sec' });

  t.after(async () => {
    config.adminPassword = prevAdminPass;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. Unauthenticated visitor cannot list or read mailboxes by email (401)
  const unauthList = await invokeApp(app, '/api/mailboxes');
  assert.equal(unauthList.status, 401);

  const unauthByEmail = await invokeApp(app, '/api/mailboxes/by-email/alice@outlook.com');
  assert.equal(unauthByEmail.status, 401);

  // 2. Wrong Admin password fails with 401
  const wrongLogin = await invokeApp(app, '/api/auth/admin-login', {
    method: 'POST',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    body: { password: 'wrong' },
  });
  assert.equal(wrongLogin.status, 401);

  // 3. Correct Admin password sets signed HttpOnly admin cookie
  const okLogin = await invokeApp(app, '/api/auth/admin-login', {
    method: 'POST',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    body: { password: 'TopSecretAdminPass2026' },
  });
  assert.equal(okLogin.status, 200);
  const adminCookie = extractCookies(okLogin);
  assert.ok(adminCookie.includes('mbx_admin='));

  // 4. Mutation without CSRF header is blocked (403)
  const csrfRes = await invokeApp(app, '/api/mailboxes/import', {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: { rawText: `alice@outlook.com|pass|${DUMMY_REFRESH_TOKEN}|${CLIENT_ID}` },
  });
  assert.equal(csrfRes.status, 403);

  // 5. Admin imports mailbox and assigns Telegram User IDs
  const importRes = await invokeApp(app, '/api/mailboxes/import', {
    method: 'POST',
    headers: {
      Cookie: adminCookie,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: {
      rawText: `alice@outlook.com|pass|${DUMMY_REFRESH_TOKEN}|${CLIENT_ID}`,
      grantedTelegramIds: '1001, 2002',
    },
  });
  assert.equal(importRes.status, 201);
  const imported = await importRes.json();
  assert.deepEqual(imported.mailboxes[0].grantedTelegramIds, ['1001', '2002']);

  // 6. Admin updates permissions via PATCH /api/mailboxes/:id/permissions
  const mbId = imported.mailboxes[0].id;
  const patchRes = await invokeApp(app, `/api/mailboxes/${mbId}/permissions`, {
    method: 'PATCH',
    headers: {
      Cookie: adminCookie,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: { telegramUserIds: '1001' },
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.deepEqual(patched.mailbox.grantedTelegramIds, ['1001']);
});

test('enforces HTTP rate limiting (429) and supports bot-only APP_MODE', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-rate-test-'));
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
  const cookie = extractCookies(homeRes);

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
