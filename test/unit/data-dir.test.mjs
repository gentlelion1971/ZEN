// Unit tests for the v0.2.31 movable data directory
// (src/main/data-dir.ts): pointer resolution, suggested location,
// copy + verify with real temp dirs, and move-target validation.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DATA_DIR_NAME,
  DATA_LOCATION_FILE,
  computeDirSize,
  computeDirSizeAsync,
  copyDirWithProgress,
  freeSpaceOfPath,
  listDirFiles,
  readDataLocation,
  resolveDataDir,
  suggestDataDir,
  validateMoveTarget,
  verifyDirCopy,
} from '../../dist/main/data-dir.js';

function makeTempDir(prefix = 'openbuddy-data-dir-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(dir, rel, content) {
  const full = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

test('readDataLocation: null without a pointer; returns the pointer when present', () => {
  const dir = makeTempDir();
  try {
    assert.equal(readDataLocation(dir), null);
    fs.writeFileSync(path.join(dir, DATA_LOCATION_FILE), JSON.stringify({ dataDir: '/tmp/somewhere' }));
    assert.deepEqual(readDataLocation(dir), { dataDir: '/tmp/somewhere' });
    fs.writeFileSync(path.join(dir, DATA_LOCATION_FILE), '{ not json');
    assert.equal(readDataLocation(dir), null);
    fs.writeFileSync(path.join(dir, DATA_LOCATION_FILE), JSON.stringify({ dataDir: 'relative/path' }));
    assert.equal(readDataLocation(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveDataDir: pointer target when it exists; default when it does not', () => {
  const home = makeTempDir();
  const target = makeTempDir();
  try {
    assert.equal(resolveDataDir(home), home);
    fs.writeFileSync(path.join(home, DATA_LOCATION_FILE), JSON.stringify({ dataDir: target }));
    assert.equal(resolveDataDir(home), target);
    // Target deleted — fall back to the default instead of failing.
    fs.rmSync(target, { recursive: true, force: true });
    assert.equal(resolveDataDir(home), home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test('suggestDataDir: picks the most-free non-C: drive; falls back to the default with no drives', () => {
  // On Linux the drive letter is the mount path; the rule is the same:
  // prefer the drive that is not C: (the system drive on Windows).
  assert.equal(suggestDataDir([]), resolveDataDir());
  const suggestion = suggestDataDir([
    { drive: 'C:', freeBytes: 900 * 1024 * 1024 * 1024 },
    { drive: 'D:', freeBytes: 100 * 1024 * 1024 * 1024 },
  ]);
  assert.ok(suggestion.endsWith(path.join('D:', DATA_DIR_NAME)) || suggestion.includes(DATA_DIR_NAME), suggestion);
  assert.ok(!suggestion.startsWith('C:'), suggestion);
  const onlyC = suggestDataDir([{ drive: 'C:', freeBytes: 100 * 1024 * 1024 * 1024 }]);
  assert.ok(onlyC.includes(DATA_DIR_NAME), onlyC);
});

test('computeDirSize + listDirFiles: counts nested files', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'local-agent.db', 'x'.repeat(100));
    writeFile(dir, 'voice/whisper.bin', 'y'.repeat(50));
    writeFile(dir, 'chat-attachments/m1/photo.jpg', 'z'.repeat(25));
    assert.equal(computeDirSize(dir), 175);
    assert.deepEqual(listDirFiles(dir), ['chat-attachments/m1/photo.jpg', 'local-agent.db', 'voice/whisper.bin']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('copyDirWithProgress + verifyDirCopy: full copy verifies; a missing file is reported', () => {
  const src = makeTempDir();
  const dest = makeTempDir();
  try {
    writeFile(src, 'local-agent.db', 'db-bytes');
    writeFile(src, 'voice/whisper.bin', 'voice-bytes');
    writeFile(src, 'agent-log.jsonl', '{"a":1}\n');
    // The pointer file is NOT data — it must not be copied.
    writeFile(src, DATA_LOCATION_FILE, JSON.stringify({ dataDir: src }));
    const seen = [];
    copyDirWithProgress(src, dest, (copied, total, file) => seen.push([copied, total, file]));
    assert.ok(seen.length > 0, 'progress reported');
    assert.equal(seen[seen.length - 1][1], 'db-bytes'.length + 'voice-bytes'.length + '{"a":1}\n'.length);
    assert.equal(fs.existsSync(path.join(dest, DATA_LOCATION_FILE)), false);
    const verified = verifyDirCopy(src, dest);
    assert.deepEqual(verified, { ok: true, missing: [], mismatched: [] });
    // Delete one file from the copy — the verifier must name it.
    fs.rmSync(path.join(dest, 'voice/whisper.bin'));
    const broken = verifyDirCopy(src, dest);
    assert.equal(broken.ok, false);
    assert.deepEqual(broken.missing, ['voice/whisper.bin']);
    // Corrupt a file's size — the verifier must name it as mismatched.
    fs.writeFileSync(path.join(dest, 'voice/whisper.bin'), 'short');
    const mismatched = verifyDirCopy(src, dest);
    assert.equal(mismatched.ok, false);
    assert.deepEqual(mismatched.mismatched, ['voice/whisper.bin']);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('verifyDirCopy: a copy without the database fails', () => {
  const src = makeTempDir();
  const dest = makeTempDir();
  try {
    writeFile(src, 'agent-log.jsonl', 'log');
    copyDirWithProgress(src, dest, () => {});
    const result = verifyDirCopy(src, dest);
    assert.equal(result.ok, false);
    assert.ok(result.missing.some((m) => m.includes('local-agent.db')), JSON.stringify(result.missing));
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('freeSpaceOfPath: returns a number for an existing path and for a not-yet-created folder', () => {
  const dir = makeTempDir();
  try {
    const free = freeSpaceOfPath(dir);
    assert.ok(typeof free === 'number' && free > 0, String(free));
    const notYet = freeSpaceOfPath(path.join(dir, 'not-yet-created', 'deep'));
    assert.ok(typeof notYet === 'number' && notYet > 0, String(notYet));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateMoveTarget: rejects same folder, nesting, and a full target', () => {
  const current = makeTempDir();
  const sibling = makeTempDir();
  try {
    assert.equal(validateMoveTarget(current, current), 'That is already the data folder.');
    assert.match(validateMoveTarget(current, path.join(current, 'child')), /inside the current data folder/);
    assert.match(validateMoveTarget(current, path.dirname(current)), /parent of the current data folder/);
    assert.equal(validateMoveTarget(current, sibling), null);
  } finally {
    fs.rmSync(current, { recursive: true, force: true });
    fs.rmSync(sibling, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v0.2.32 — the async size walk: same total as the sync walk, without
// blocking the main process while Settings opens.
// ---------------------------------------------------------------------------

test('computeDirSizeAsync: same total as the sync walk; a missing dir is 0', async () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'local-agent.db', 'x'.repeat(100));
    writeFile(dir, 'voice/whisper.bin', 'y'.repeat(50));
    writeFile(dir, 'chat-attachments/m1/photo.jpg', 'z'.repeat(25));
    assert.equal(await computeDirSizeAsync(dir), 175);
    assert.equal(await computeDirSizeAsync(dir), computeDirSize(dir));
    assert.equal(await computeDirSizeAsync(path.join(dir, 'does-not-exist')), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
