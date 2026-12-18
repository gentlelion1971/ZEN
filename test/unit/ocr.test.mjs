// Unit test for offline OCR (src/main/tools/ocr.ts, tesseract.js).
// Generates PNGs with known text (PIL), downloads the language data
// (English + Simplified and Traditional Chinese) once from the same
// URLs the app's setup uses, and checks the text comes back — including
// printed Chinese, which English-only OCR returned as garbage ASCII
// (user screenshot, second PC, 2026-11-29). Needs network once for the
// language data.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { __dataDir } from './store-stub.mjs';
import { OCR_DATA_URLS } from '../../dist/main/setup.js';
import { ocrDataDir, ocrDataReady, recognizeImage, terminateOcr } from '../../dist/main/tools/ocr.js';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));

test.after(async () => {
  await terminateOcr();
});

test('ocrDataReady is false before the language data is downloaded', () => {
  assert.equal(ocrDataReady(), false);
});

/** Download every language file the app ships (same URLs as setup). */
async function downloadAllLanguageData() {
  const dir = ocrDataDir();
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of OCR_DATA_URLS) {
    const langFile = path.join(dir, `${entry.code}.traineddata`);
    if (fs.existsSync(langFile)) continue;
    const res = await fetch(entry.url);
    assert.ok(res.ok, `could not download OCR language data ${entry.code} (${res.status})`);
    fs.writeFileSync(langFile, Buffer.from(await res.arrayBuffer()));
  }
}

test('ocrDataReady needs all three languages, not just English', async () => {
  const dir = ocrDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const engFile = path.join(dir, 'eng.traineddata');
  if (!fs.existsSync(engFile)) {
    const res = await fetch(OCR_DATA_URLS[0].url);
    assert.ok(res.ok, `could not download OCR language data (${res.status})`);
    fs.writeFileSync(engFile, Buffer.from(await res.arrayBuffer()));
  }
  // English alone is NOT enough any more (v0.2.24): the Chinese files
  // are still missing, so OCR must report not-ready.
  assert.equal(ocrDataReady(), false);
});

test('recognizeImage reads printed text from a PNG', async () => {
  await downloadAllLanguageData();
  assert.equal(ocrDataReady(), true);

  const pngPath = path.join(__dataDir(), 'ocr-test.png');
  await execFileAsync('python3', [path.join(here, 'make_ocr_image.py'), pngPath]);
  assert.ok(fs.existsSync(pngPath));

  const { text, confidence } = await recognizeImage(pngPath);
  assert.match(text, /Swim Practice/i);
  assert.match(text, /Monday/i);
  assert.match(text, /Pool B/i);
  assert.ok(confidence > 0, `expected a confidence score, got ${confidence}`);
});

test('recognizeImage reads printed Chinese text from a PNG', async () => {
  await downloadAllLanguageData();
  assert.equal(ocrDataReady(), true);

  const pngPath = path.join(__dataDir(), 'ocr-test-zh.png');
  await execFileAsync('python3', [path.join(here, 'make_ocr_image_zh.py'), pngPath]);
  assert.ok(fs.existsSync(pngPath));

  const { text, confidence } = await recognizeImage(pngPath);
  // Tesseract may insert spaces between CJK characters — strip them.
  const compact = text.replace(/\s+/g, '');
  assert.match(compact, /\u6e38\u6cf3\u8bad\u7ec3/, `expected Chinese text in OCR output, got: ${text}`);
  assert.match(compact, /\u661f\u671f\u4e00/, `expected Chinese text in OCR output, got: ${text}`);
  assert.ok(confidence > 0, `expected a confidence score, got ${confidence}`);
});
