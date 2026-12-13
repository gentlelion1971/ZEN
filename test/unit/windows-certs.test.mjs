// Unit tests for the Windows certificate store helpers
// (src/main/tools/windows-certs.ts). The PowerShell export only runs on
// Windows; on Linux getTlsOptions must fall back to Node's defaults.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { derBase64ToPem, getTlsOptions, getSystemRootCAs } from '../../dist/main/tools/windows-certs.js';

test('derBase64ToPem: wraps base64 DER in 64-char lines with PEM markers', () => {
  const b64 = 'A'.repeat(200);
  const pem = derBase64ToPem(b64);
  const lines = pem.split('\n');
  assert.equal(lines[0], '-----BEGIN CERTIFICATE-----');
  assert.equal(lines[lines.length - 1], '-----END CERTIFICATE-----');
  assert.equal(lines[1].length, 64);
  assert.equal(lines[2].length, 64);
  assert.equal(lines[3].length, 64);
  assert.equal(lines[4].length, 8);
  assert.equal(lines.slice(1, -1).join(''), b64);
});

test('derBase64ToPem: ignores whitespace in the input', () => {
  const pem = derBase64ToPem('QUJD\nREVG');
  assert.ok(pem.includes('QUJDREVG'));
});

test('getSystemRootCAs / getTlsOptions: fall back to defaults off Windows', async () => {
  if (process.platform === 'win32') return; // The real export only runs on Windows.
  assert.deepEqual(await getSystemRootCAs(), []);
  assert.deepEqual(await getTlsOptions(), {});
});
