// Unit tests for the Hotmail login UX (v0.2.41, Scope E).
// Microsoft turned off password login for Hotmail/Outlook IMAP in
// 2023, so any plain LOGIN is refused with "Login is disabled" —
// correct password or not, app password or not. The app must never
// show that raw server text: the main process translates it at the
// source (translateLoginDisabledError in src/main/tools/email.ts),
// the add-account form gates the password field and password-based
// Test/Save for the Outlook / Hotmail preset, and the Settings
// Microsoft sign-in card carries the five Azure registration steps.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MS_PASSWORD_LOGIN_DISABLED_MESSAGE,
  translateLoginDisabledError,
} from '../../dist/main/tools/email.js';

const PLAIN = MS_PASSWORD_LOGIN_DISABLED_MESSAGE;

test('plain message: names the Microsoft sign-in path and the Settings location, never the raw server text', () => {
  assert.ok(PLAIN.includes('Sign in with Microsoft'));
  assert.ok(PLAIN.includes('Settings'));
  assert.ok(!/login is disabled/i.test(PLAIN), 'the plain message must not repeat the raw server text');
});

test('translateLoginDisabledError: the exact server refusal is translated', () => {
  assert.equal(translateLoginDisabledError(new Error('Login is disabled')).message, PLAIN);
});

test('translateLoginDisabledError: casing and surrounding text variants are translated', () => {
  assert.equal(translateLoginDisabledError(new Error('LOGIN IS DISABLED')).message, PLAIN);
  assert.equal(translateLoginDisabledError(new Error('Login is Disabled')).message, PLAIN);
  assert.equal(translateLoginDisabledError(new Error('535 5.7.8 Login is disabled')).message, PLAIN);
  assert.equal(translateLoginDisabledError(new Error('Login is disabled (Failure)')).message, PLAIN);
  assert.equal(translateLoginDisabledError(new Error('LOGIN disabled')).message, PLAIN);
  assert.equal(translateLoginDisabledError('Login is disabled').message, PLAIN);
});

test('translateLoginDisabledError: unrelated errors pass through untouched', () => {
  const wrongPassword = new Error('Invalid credentials');
  assert.equal(translateLoginDisabledError(wrongPassword), wrongPassword);
  const timeout = new Error('Connection timed out');
  assert.equal(translateLoginDisabledError(timeout), timeout);
  const noPassword = new Error('No stored password for account "Gmail". Reconnect the account in Settings.');
  assert.equal(translateLoginDisabledError(noPassword), noPassword);
  // A message that merely mentions a login without the refusal is not rewritten.
  const other = new Error('Login failed: check the username and try again.');
  assert.equal(translateLoginDisabledError(other), other);
});

function readSource(relativePath) {
  return fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('Settings Microsoft sign-in card: contains all five Azure registration steps', () => {
  const src = readSource('../../src/renderer/src/components/SettingsView.tsx');
  const card = src.slice(src.indexOf('Microsoft sign-in (Outlook / Hotmail)'));
  assert.ok(card.length > 500, 'the Microsoft sign-in card was not found');
  // Step 1: portal + sign in.
  assert.match(card, /portal\.azure\.com/);
  // Step 2: App registrations -> New registration, personal accounts only.
  assert.match(card, /App registrations/);
  assert.match(card, /New registration/);
  assert.match(card, /Personal Microsoft accounts only/);
  // Step 3: allow public client flows.
  assert.match(card, /Allow public client flows/);
  // Step 4: API permissions for Exchange Online, delegated IMAP + SMTP.
  assert.match(card, /Office 365 Exchange Online/);
  assert.match(card, /IMAP\.AccessAsUser\.All/);
  assert.match(card, /SMTP\.Send/);
  // Step 5: copy the Application (client) ID.
  assert.match(card, /Application \(client\) ID/);
});

test('Settings Microsoft sign-in card: the Client ID field is stored under ms_client_id', () => {
  const src = readSource('../../src/renderer/src/components/SettingsView.tsx');
  assert.match(src, /ms_client_id/);
});

test('EmailView: the Outlook preset gates the password field and password-based Test/Save', () => {
  const src = readSource('../../src/renderer/src/components/EmailView.tsx');
  // The gate exists and covers the Outlook preset (OAuth accounts exempt).
  assert.match(src, /passwordLoginBlocked = provider === 'outlook' && editingAccount\?\.authKind !== 'oauth'/);
  // The password field is only rendered when the gate is off; the
  // Outlook preset shows the Microsoft sign-in setup message instead.
  assert.match(src, /passwordLoginBlocked \? \(/);
  assert.match(src, /Hotmail needs Microsoft sign-in — one-time Client ID setup in Settings → Microsoft sign-in/);
  // Test connection and Save are only rendered when the gate is off.
  assert.match(src, /!passwordLoginBlocked && \(/);
  // The form still translates any residual raw server text at display time.
  assert.match(src, /translateLoginDisabledText/);
  // Gmail and Yahoo presets still offer the app-password path: their
  // hints name app passwords and nothing gates them.
  assert.match(src, /Gmail: turn on 2-step verification first, then use an app password/);
  assert.match(src, /Yahoo: turn on 2-step verification first, then use an app password/);
  assert.ok(!/passwordLoginBlocked = provider === '(gmail|yahoo)'/.test(src), 'Gmail/Yahoo must not be gated');
});

test('No-Client-ID errors point at Settings → Microsoft sign-in (main + OAuth helper)', () => {
  const main = readSource('../../src/main/main.ts');
  assert.match(main, /No Microsoft Client ID is set\. Enter it in Settings → Microsoft sign-in first/);
  const oauth = readSource('../../src/main/tools/microsoft-oauth.ts');
  assert.match(oauth, /No Microsoft Client ID is set\. Enter it in Settings → Microsoft sign-in first/);
});
