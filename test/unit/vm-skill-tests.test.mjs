// VM skill harness regression anchors (2026-12-17): the electron stub must
// expose shell so computer tools load in plain Node, and extracted PDF
// text must not contain NUL padding from Identity-H PDFs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shell, shellCalls } from './electron-stub.mjs';
import { buildPdf, extractPdfText } from '../../dist/main/tools/files.js';

test('electron stub shell records calls without a desktop', async () => {
  await shell.openExternal('https://example.com');
  assert.deepEqual(shellCalls.at(-1), ['openExternal', 'https://example.com']);
});

test('extractPdfText strips NUL padding from ZEN-written PDFs', async () => {
  const text = await extractPdfText(buildPdf(['Hello VM skill test.']));
  assert.ok(!text.includes('\u0000'), JSON.stringify(text));
  assert.match(text, /Hello VM skill test/);
});
