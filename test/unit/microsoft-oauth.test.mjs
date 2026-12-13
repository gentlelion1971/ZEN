// Unit tests for the Microsoft OAuth helpers (src/main/tools/microsoft-oauth.ts).
// The live device-code flow needs a real Microsoft sign-in, so only the
// pure helpers are tested here.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { MS_SCOPES, decodeIdTokenEmail } from '../../dist/main/tools/microsoft-oauth.js';

function fakeIdToken(payload) {
  const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64url({ alg: 'none' })}.${b64url(payload)}.signature`;
}

test('decodeIdTokenEmail: reads preferred_username from the id_token payload', () => {
  assert.equal(decodeIdTokenEmail(fakeIdToken({ preferred_username: 'user@example.com' })), 'user@example.com');
});

test('decodeIdTokenEmail: falls back to email, rejects garbage', () => {
  assert.equal(decodeIdTokenEmail(fakeIdToken({ email: 'user@example.com' })), 'user@example.com');
  assert.equal(decodeIdTokenEmail(null), null);
  assert.equal(decodeIdTokenEmail('not-a-jwt'), null);
  assert.equal(decodeIdTokenEmail(fakeIdToken({ preferred_username: 'not-an-email' })), null);
});

test('MS_SCOPES: requests IMAP + SMTP access and offline access', () => {
  assert.ok(MS_SCOPES.includes('https://outlook.office365.com/IMAP.AccessAsUser.All'));
  assert.ok(MS_SCOPES.includes('https://outlook.office365.com/SMTP.Send'));
  assert.ok(MS_SCOPES.includes('offline_access'));
  assert.ok(MS_SCOPES.includes('openid'));
});
