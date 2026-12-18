// English-only repository guard (owner 2026-12-18): ZEN is for users
// worldwide, so tracked files must not contain literal CJK characters.
// Functional Chinese-language handling (user-input regexes, i18n reply
// strings, test fixtures) stays, written as \uXXXX escapes with English
// comments, so behavior is identical and every file stays readable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// CJK Unified Ideographs + Extension A + compatibility, Hiragana,
// Katakana, Hangul syllables. Written as escapes so this file passes itself.
const LEGACY_BRAND = /open\s?buddy/i; // pre-ZEN name; migration code assembles it from parts
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;

test('no literal CJK characters in tracked files', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean);
  const offenders = [];
  for (const file of files) {
    let text;
    try { text = readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    if (text.includes('\0')) continue; // binary asset
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (CJK.test(lines[i]) || LEGACY_BRAND.test(lines[i])) offenders.push(`${file}:${i + 1}`);
    }
  }
  assert.deepEqual(offenders, [],
    'Literal CJK or legacy brand found; use English/ZEN, or \\uXXXX escapes for functional Chinese handling: ' +
    offenders.join(', '));
});
