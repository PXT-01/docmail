import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTokenLine,
  parseBulkTokens,
  formatAccountLine,
} from '../src/services/tokenParser.js';
import { extractOtpCodes } from '../src/services/otpExtractor.js';

const DUMMY_TOKEN_A =
  'M.C504_SN1.0.U.MsaArtifacts.-DUMMYTOKENEXAMPLE1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ$';
const DUMMY_TOKEN_B =
  'M.C515_BAY.0.U.MsaArtifacts.-ANOTHERDUMMYTOKEN0987654321ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const THUNDERBIRD_CLIENT_ID = '9e5f94bc-e8a4-4e73-b8be-63364c29d753';

test('parses 4-column format: email|password|refresh_token|client_id', () => {
  const line = `JacquesLucetta369@outlook.com|Secret123|${DUMMY_TOKEN_A}|${THUNDERBIRD_CLIENT_ID}`;
  const res = parseTokenLine(line);

  assert.equal(res.ok, true);
  assert.equal(res.account.email, 'jacqueslucetta369@outlook.com');
  assert.equal(res.account.displayEmail, 'JacquesLucetta369@outlook.com');
  assert.equal(res.account.password, 'Secret123');
  assert.equal(res.account.refreshToken, DUMMY_TOKEN_A);
  assert.equal(res.account.clientId, THUNDERBIRD_CLIENT_ID);
  assert.equal(res.account.recoveryEmail, '');
  assert.equal(res.account.provider, 'outlook');
});

test('parses 5-column format with recovery email', () => {
  const line = `bob@hotmail.com|Pass456|${DUMMY_TOKEN_B}|${THUNDERBIRD_CLIENT_ID}|bob.backup@example.com`;
  const res = parseTokenLine(line);

  assert.equal(res.ok, true);
  assert.equal(res.account.email, 'bob@hotmail.com');
  assert.equal(res.account.password, 'Pass456');
  assert.equal(res.account.refreshToken, DUMMY_TOKEN_B);
  assert.equal(res.account.clientId, THUNDERBIRD_CLIENT_ID);
  assert.equal(res.account.recoveryEmail, 'bob.backup@example.com');
  assert.equal(res.account.provider, 'hotmail');
});

test('parses 3-column format without password', () => {
  const line = `carol@live.com|${DUMMY_TOKEN_A}|${THUNDERBIRD_CLIENT_ID}`;
  const res = parseTokenLine(line);

  assert.equal(res.ok, true);
  assert.equal(res.account.email, 'carol@live.com');
  assert.equal(res.account.password, '');
  assert.equal(res.account.refreshToken, DUMMY_TOKEN_A);
  assert.equal(res.account.clientId, THUNDERBIRD_CLIENT_ID);
  assert.equal(res.account.provider, 'live');
});

test('deduplicates bulk import and reports invalid lines', () => {
  const text = [
    '# Comment line',
    `alice@outlook.com|pass1|${DUMMY_TOKEN_A}|${THUNDERBIRD_CLIENT_ID}`,
    `alice@outlook.com|pass2|${DUMMY_TOKEN_B}|${THUNDERBIRD_CLIENT_ID}`,
    'invalid-line-without-token',
    `bob@hotmail.com|pass3|${DUMMY_TOKEN_B}|${THUNDERBIRD_CLIENT_ID}|backup@example.com`,
  ].join('\n');

  const res = parseBulkTokens(text);
  assert.equal(res.accounts.length, 2);
  assert.equal(res.errors.length, 1);
  assert.equal(res.accounts[0].password, 'pass2');
  assert.equal(formatAccountLine(res.accounts[1]), `bob@hotmail.com|pass3|${DUMMY_TOKEN_B}|${THUNDERBIRD_CLIENT_ID}|backup@example.com`);
});

test('extracts OTP codes from Vietnamese and English verification emails', () => {
  const codes1 = extractOtpCodes(
    'Your Microsoft verification code',
    'Use security code 482910 to verify your account in 2026.',
  );
  assert.deepEqual(codes1, ['482910']);

  const codes2 = extractOtpCodes(
    'Mã xác nhận đăng nhập',
    'Mã OTP của bạn là: 739104. Có hiệu lực trong 5 phút.',
  );
  assert.deepEqual(codes2, ['739104']);
});
