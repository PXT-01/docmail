import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { MailboxStorage, ADMIN_OWNER_ID } from '../src/services/storage.js';
import { parseTokenLine } from '../src/services/tokenParser.js';
import { createTelegramBot } from '../src/telegram/bot.js';
import { createApp } from '../src/server.js';
import { invokeApp } from './helpers/invokeApp.js';

const DUMMY_TOKEN_1 =
  'M.C504_SN1.0.U.MsaArtifacts.-ADMIN_IMPORTED_TOKEN_1234567890ABCDEFGHIJKLMN$';
const DUMMY_TOKEN_2 =
  'M.C515_BAY.0.U.MsaArtifacts.-CUSTOMER_IMPORTED_TOKEN_0987654321ABCDEFGHIJK';
const CLIENT_ID = '9e5f94bc-e8a4-4e73-b8be-63364c29d753';

class MockTelegramClient {
  constructor() {
    this.calls = [];
  }

  isConfigured() {
    return true;
  }

  async sendMessage(chatId, text, opts = {}) {
    const record = { method: 'sendMessage', chatId, text, ...opts };
    this.calls.push(record);
    return { message_id: this.calls.length, chat: { id: chatId }, text };
  }

  async editOrSend(chatId, messageId, text, opts = {}) {
    const record = {
      method: messageId ? 'editMessageText' : 'sendMessage',
      chatId,
      messageId,
      text,
      ...opts,
    };
    this.calls.push(record);
    return { message_id: messageId || this.calls.length, chat: { id: chatId }, text };
  }

  async answerCallbackQuery(callbackQueryId, opts = {}) {
    this.calls.push({ method: 'answerCallbackQuery', callbackQueryId, ...opts });
    return true;
  }

  async setMyCommands() {
    return true;
  }

  lastMessage() {
    for (let i = this.calls.length - 1; i >= 0; i--) {
      if (this.calls[i].method === 'sendMessage' || this.calls[i].method === 'editMessageText') {
        return this.calls[i];
      }
    }
    return null;
  }
}

function createFakeGraphMailFetch() {
  const realFetch = globalThis.fetch;

  const sampleEmails = Array.from({ length: 7 }, (_, i) => ({
    id: `AQMk_GRAPH_MSG_LONG_ID_${'X'.repeat(70)}_${i + 1}`,
    subject: i === 0 ? 'Your verification code' : `Order Update #${i + 1}`,
    from: {
      emailAddress: {
        name: `Sender ${i + 1}`,
        address: `sender${i + 1}@example.com`,
      },
    },
    toRecipients: [{ emailAddress: { name: 'Customer', address: 'vip1@outlook.com' } }],
    receivedDateTime: new Date(Date.UTC(2026, 11, 3, 14, 30 - i, 0)).toISOString(),
    isRead: i > 1,
    hasAttachments: false,
    bodyPreview: i === 0 ? 'Security code: 849201' : `Preview #${i + 1}`,
    body: {
      contentType: 'html',
      content:
        i === 0
          ? '<p>Your security code is <b>849201</b>.</p>'
          : `<p>Body content for email #${i + 1}</p>`,
    },
  }));

  const mockFn = async (url) => {
    const urlStr = String(url);

    // Token refresh exchange -> return Graph scope so mailService uses Graph HTTP 443
    if (urlStr.includes('login.microsoftonline.com') || urlStr.includes('login.live.com')) {
      return new Response(
        JSON.stringify({
          token_type: 'Bearer',
          scope: 'https://graph.microsoft.com/Mail.Read offline_access',
          expires_in: 3600,
          access_token: 'fake_access_token_xyz',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.startsWith('https://graph.microsoft.com/v1.0/me/messages/AQMk_')) {
      const idPart = decodeURIComponent(urlStr.split('/me/messages/')[1]);
      const found = sampleEmails.find((m) => m.id === idPart) || sampleEmails[0];
      return new Response(JSON.stringify(found), {
        status: 200,
        headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (urlStr.includes('https://graph.microsoft.com/v1.0/me/')) {
      const parsedUrl = new URL(urlStr);
      const top = Number(parsedUrl.searchParams.get('$top') || 5);
      const skip = Number(parsedUrl.searchParams.get('$skip') || 0);
      const isJunk = urlStr.includes('/junkemail/');
      const source = isJunk ? sampleEmails.slice(0, 2) : sampleEmails;
      const slice = source.slice(skip, skip + top);
      const hasMore = skip + top < source.length;

      return new Response(
        JSON.stringify({
          '@odata.count': source.length,
          ...(hasMore ? { '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/next' } : {}),
          value: slice,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    throw new Error(`Unexpected external fetch: ${urlStr}`);
  };

  return { mockFn, realFetch };
}

test('Telegram Bot workflow: Admin-granted email lookup, Inbox/Junk/Refresh/Back/Pagination/Detail, Customer self-import (success/duplicate/failed), and strict isolation', async (t) => {
  const prevPublicUrl = config.publicUrl;
  config.publicUrl = 'https://docmail.onrender.com';

  const { mockFn, realFetch } = createFakeGraphMailFetch();
  globalThis.fetch = mockFn;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-tgflow-'));
  const store = new MailboxStorage({
    filePath: path.join(tmpDir, 'mailboxes.json'),
    secret: 'tg-flow-encryption-secret-32-chars!!',
  });

  // Admin imports 2 mailboxes into unified store; grants ONLY vip1@outlook.com to Customer 1001
  const acc1 = parseTokenLine(`vip1@outlook.com|pass1|${DUMMY_TOKEN_1}|${CLIENT_ID}`).account;
  const acc2 = parseTokenLine(`vip2@outlook.com|pass2|${DUMMY_TOKEN_1}|${CLIENT_ID}`).account;
  await store.upsertManyForOwner(ADMIN_OWNER_ID, [acc1], { grantedTelegramIds: ['1001'] });
  await store.upsertManyForOwner(ADMIN_OWNER_ID, [acc2], { grantedTelegramIds: [] });

  const tgClient = new MockTelegramClient();
  const bot = createTelegramBot({
    storageInstance: store,
    telegramClient: tgClient,
    rateMaxPerMin: 60,
  });

  const webhookSecret = 'tg-secret-999';
  const { app } = createApp({
    storageInstance: store,
    telegramBot: bot,
    webhookSecret,
  });

  t.after(async () => {
    globalThis.fetch = realFetch;
    config.publicUrl = prevPublicUrl;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. Webhook secret check
  const unauthorizedHook = await invokeApp(app, '/telegram/webhook', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'invalid' },
    body: { update_id: 1 },
  });
  assert.equal(unauthorizedHook.status, 401);

  // 2. /start shows Main Menu with Import Data + Language buttons
  await bot.handleUpdate({
    message: {
      message_id: 1,
      from: { id: 1001, language_code: 'vi' },
      chat: { id: 1001, type: 'private' },
      text: '/start',
    },
  });
  assert.ok(JSON.stringify(tgClient.lastMessage().replyMarkup).includes('Import dữ liệu'));

  // 3. Multilingual switch (VI -> PT-BR -> EN)
  await bot.handleUpdate({
    callback_query: {
      id: 'cb-pt',
      from: { id: 1001 },
      message: { message_id: 2, chat: { id: 1001, type: 'private' } },
      data: 'l:pt-BR',
    },
  });
  assert.ok(JSON.stringify(tgClient.lastMessage().replyMarkup).includes('Importar dados'));

  await bot.handleUpdate({
    callback_query: {
      id: 'cb-en',
      from: { id: 1001 },
      message: { message_id: 2, chat: { id: 1001, type: 'private' } },
      data: 'l:en',
    },
  });
  assert.ok(JSON.stringify(tgClient.lastMessage().replyMarkup).includes('Import Data'));

  // 4. Customer 1001 sends granted email "vip1@outlook.com" -> found immediately, no login required!
  await bot.handleUpdate({
    message: {
      message_id: 3,
      from: { id: 1001 },
      chat: { id: 1001, type: 'private' },
      text: 'VIP1@outlook.com',
    },
  });
  const foundCard = tgClient.lastMessage();
  assert.ok(foundCard.text.includes('Account Available'));
  assert.ok(foundCard.text.includes('vip1@outlook.com'));

  const cardButtons = foundCard.replyMarkup.inline_keyboard.flat();
  const inboxCb = cardButtons.find((b) => b.text.includes('Inbox'))?.callback_data;
  const junkCb = cardButtons.find((b) => b.text.includes('Junk Mail'))?.callback_data;
  const refreshCb = cardButtons.find((b) => b.text.includes('Refresh'))?.callback_data;
  const backCb = cardButtons.find((b) => b.text.includes('Back'))?.callback_data;
  assert.ok(inboxCb && junkCb && refreshCb && backCb);

  // 5. Customer 1001 sends ungranted email "vip2@outlook.com" -> "No Data Found"
  await bot.handleUpdate({
    message: {
      message_id: 4,
      from: { id: 1001 },
      chat: { id: 1001, type: 'private' },
      text: 'vip2@outlook.com',
    },
  });
  assert.ok(tgClient.lastMessage().text.includes('No Data Found'));

  // 6. Customer 1001 opens Inbox -> reads 5 newest, paginates to page 2, opens Email #1 detail
  await bot.handleUpdate({
    callback_query: {
      id: 'cb-in-1',
      from: { id: 1001 },
      message: { message_id: 5, chat: { id: 1001, type: 'private' } },
      data: inboxCb,
    },
  });
  const inboxView = tgClient.lastMessage();
  assert.ok(inboxView.text.includes('Your verification code'));
  assert.ok(inboxView.text.includes('Order Update #5'));
  const firstEmailCb = inboxView.replyMarkup.inline_keyboard[0][0].callback_data;

  // Read full email detail
  await bot.handleUpdate({
    callback_query: {
      id: 'cb-detail-1',
      from: { id: 1001 },
      message: { message_id: 5, chat: { id: 1001, type: 'private' } },
      data: firstEmailCb,
    },
  });
  const detailView = tgClient.lastMessage();
  assert.ok(detailView.text.includes('Sender 1'));
  assert.ok(detailView.text.includes('849201'));

  // Open Junk Mail
  await bot.handleUpdate({
    callback_query: {
      id: 'cb-jk-1',
      from: { id: 1001 },
      message: { message_id: 5, chat: { id: 1001, type: 'private' } },
      data: junkCb,
    },
  });
  assert.ok(tgClient.lastMessage().text.includes('Junk Mail'));

  // 7. Customer 2002 CANNOT look up vip1@outlook.com or hijack 1001's buttons
  await bot.handleUpdate({
    message: {
      message_id: 20,
      from: { id: 2002, language_code: 'vi' },
      chat: { id: 2002, type: 'private' },
      text: 'vip1@outlook.com',
    },
  });
  assert.ok(tgClient.lastMessage().text.includes('Không có dữ liệu'));

  await bot.handleUpdate({
    callback_query: {
      id: 'cb-hijack',
      from: { id: 2002, language_code: 'vi' },
      message: { message_id: 21, chat: { id: 2002, type: 'private' } },
      data: firstEmailCallbackOr(firstEmailCb),
    },
  });
  assert.equal(tgClient.lastMessage().text.includes('849201'), false);

  // 8. Customer 2002 uses "Import dữ liệu" button -> Secure Import Form (/tg-import)
  await bot.handleUpdate({
    callback_query: {
      id: 'cb-imp-2002',
      from: { id: 2002, language_code: 'vi' },
      message: { message_id: 22, chat: { id: 2002, type: 'private' } },
      data: 'm:imp',
    },
  });
  const impBtn = tgClient.lastMessage().replyMarkup.inline_keyboard[0][0];
  const impUrl = new URL(impBtn.url);
  const impToken = impUrl.searchParams.get('token');
  assert.ok(impToken);

  // GET /tg-import renders secure import HTML page
  const getFormRes = await invokeApp(app, `/tg-import?token=${encodeURIComponent(impToken)}`);
  assert.equal(getFormRes.status, 200);

  // POST /tg-import with 1 new valid line, 1 duplicate line, and 1 invalid line
  const batchText = [
    `CustomerOwn@hotmail.com|pass99|${DUMMY_TOKEN_2}|${CLIENT_ID}`,
    `customerown@hotmail.com|pass99|${DUMMY_TOKEN_2}|${CLIENT_ID}`,
    'invalid-line-missing-token',
  ].join('\n');

  const postImportRes = await invokeApp(app, '/tg-import', {
    method: 'POST',
    body: { token: impToken, rawText: batchText, lang: 'vi' },
  });
  assert.equal(postImportRes.status, 200);
  const importSummary = await postImportRes.json();
  assert.equal(importSummary.createdCount, 1);
  assert.equal(importSummary.duplicateCount, 1);
  assert.equal(importSummary.failedCount, 1);

  await new Promise((r) => setTimeout(r, 25));
  // Bot notifies Customer 2002 with success/duplicate/failed summary
  const notifyMsg = tgClient.lastMessage();
  assert.equal(notifyMsg.chatId, '2002');
  assert.ok(notifyMsg.text.includes('Thành công: <b>1</b>'));
  assert.ok(notifyMsg.text.includes('Trùng lặp: <b>1</b>'));
  assert.ok(notifyMsg.text.includes('Thất bại: <b>1</b>'));

  // 9. Customer 2002 sends "CustomerOwn@hotmail.com" -> immediately finds & reads it!
  await bot.handleUpdate({
    message: {
      message_id: 25,
      from: { id: 2002, language_code: 'vi' },
      chat: { id: 2002, type: 'private' },
      text: 'CustomerOwn@hotmail.com',
    },
  });
  assert.ok(tgClient.lastMessage().text.includes('Tìm thấy tài khoản khả dụng'));

  // 10. Customer 1001 CANNOT access Customer 2002's self-imported email!
  await bot.handleUpdate({
    message: {
      message_id: 26,
      from: { id: 1001, language_code: 'en' },
      chat: { id: 1001, type: 'private' },
      text: 'CustomerOwn@hotmail.com',
    },
  });
  assert.ok(tgClient.lastMessage().text.includes('No Data Found'));
});

function firstEmailCallbackOr(cb) {
  return cb;
}

test('Telegram Bot enforces per-user rate limit', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mbx-tgrate-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const store = new MailboxStorage({
    filePath: path.join(tmpDir, 'mailboxes.json'),
    secret: 'rate-limit-test-secret-32-chars!!',
  });
  const tgClient = new MockTelegramClient();
  const bot = createTelegramBot({
    storageInstance: store,
    telegramClient: tgClient,
    rateMaxPerMin: 2,
  });

  for (let i = 0; i < 3; i++) {
    await bot.handleUpdate({
      message: {
        message_id: i + 1,
        from: { id: 7777, language_code: 'en' },
        chat: { id: 7777, type: 'private' },
        text: '/start',
      },
    });
  }

  assert.ok(tgClient.lastMessage().text.includes('Too many requests'));
});
