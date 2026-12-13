// Unit tests for the v0.2.23 file-creation fixes (src/main/tools/files.ts):
// file_create_docx / file_create_xlsx no longer require an absolute path
// the model must invent — with no path the file goes in the dedicated
// "OpenBuddy Files" folder, the result carries the real path, and the
// created file is recorded in the turn context for the chat card.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkPathAccess, filesTools, isPlaceholderPath } from '../../dist/main/tools/files.js';
import { MAIN_CHAT_PERMISSIONS } from '../../dist/main/tools/types.js';
import { resolveOutputFolder } from '../../dist/main/output-folder.js';

const MAIN_CTX = () => ({ projectId: null, permissions: MAIN_CHAT_PERMISSIONS, createdFiles: [] });
const docxTool = filesTools.find((t) => t.name === 'file_create_docx');
const xlsxTool = filesTools.find((t) => t.name === 'file_create_xlsx');

// This dev machine's root filesystem has under 1 GB free, so the real
// disk-space check would (correctly) refuse every save. Fake a roomy
// disk for the success tests — the refusal / warning tests below
// re-patch statfsSync for their own case. Process-scoped: each test
// file runs in its own process.
const roomyStatfs = () => ({ bavail: 100, bsize: 1024 * 1024 * 1024 });
fs.statfsSync = roomyStatfs;

// The real output folder in this test environment is under the stubbed
// app data dir (/tmp/openbuddy-test/OpenBuddy Files on Linux). Remove
// anything the tests create so runs stay hermetic.
function cleanupOutputFolder() {
  const folder = resolveOutputFolder().folder;
  try {
    fs.rmSync(folder, { recursive: true, force: true });
  } catch {
    // Already gone.
  }
  try {
    fs.rmSync(path.join('/tmp/openbuddy-test-user-data', 'output-folder.json'), { force: true });
  } catch {
    // Already gone.
  }
}

test('file_create_docx: no path saves in the output folder with the real path + created flag', async (t) => {
  t.after(cleanupOutputFolder);
  const ctx = MAIN_CTX();
  const result = await docxTool.handler({ paragraphs: ['The answer is k = 86.'] }, ctx);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.created, true);
  assert.match(result.data.path, /OpenBuddy Files/);
  assert.match(result.data.path, /\.docx$/);
  assert.ok(fs.existsSync(result.data.path), result.data.path);
  assert.equal(ctx.createdFiles.length, 1);
  assert.equal(ctx.createdFiles[0].path, result.data.path);
  assert.match(ctx.createdFiles[0].mimeType, /wordprocessingml/);
  assert.ok(ctx.createdFiles[0].size > 0);
});

test('file_create_docx: a given filename lands in the output folder', async (t) => {
  t.after(cleanupOutputFolder);
  const ctx = MAIN_CTX();
  const result = await docxTool.handler({ filename: 'USAMO solution.docx', paragraphs: ['k = 86'] }, ctx);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.path, path.join(resolveOutputFolder().folder, 'USAMO solution.docx'));
  assert.equal(ctx.createdFiles[0].filename, 'USAMO solution.docx');
});

test('file_create_docx: a second file with the same name is uniquified, never overwritten', async (t) => {
  t.after(cleanupOutputFolder);
  const ctx = MAIN_CTX();
  const first = await docxTool.handler({ filename: 'answer.docx', paragraphs: ['one'] }, ctx);
  const second = await docxTool.handler({ filename: 'answer.docx', paragraphs: ['two'] }, ctx);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.data.path, second.data.path);
  assert.match(second.data.path, /answer \(2\)\.docx$/);
});

test('file_create_docx: an explicit path is still used as-is', async (t) => {
  const dir = fs.mkdtempSync(path.join('/tmp', 'openbuddy-docx-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = MAIN_CTX();
  const target = path.join(dir, 'custom.docx');
  const result = await docxTool.handler({ path: target, paragraphs: ['explicit'] }, ctx);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.path, target);
  assert.equal(ctx.createdFiles[0].path, target);
});

test('file_create_docx: empty paragraphs are refused, no file is created', async () => {
  const ctx = MAIN_CTX();
  const result = await docxTool.handler({ paragraphs: [] }, ctx);
  assert.equal(result.ok, false);
  assert.match(result.error, /paragraph/);
  assert.equal(ctx.createdFiles.length, 0);
});

test('file_create_xlsx: no path saves an xlsx in the output folder', async (t) => {
  t.after(cleanupOutputFolder);
  const ctx = MAIN_CTX();
  const result = await xlsxTool.handler({ sheets: [{ name: 'Prices', rows: [['Date', 'Close'], ['2026-11-02', 150.49]] }] }, ctx);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.created, true);
  assert.match(result.data.path, /OpenBuddy Files/);
  assert.match(result.data.path, /\.xlsx$/);
  assert.ok(fs.existsSync(result.data.path));
  assert.equal(ctx.createdFiles.length, 1);
  assert.match(ctx.createdFiles[0].mimeType, /spreadsheetml/);
});

test('file_create_docx: under 1 GB free the save is refused in plain language', async (t) => {
  t.after(() => {
    fs.statfsSync = roomyStatfs;
  });
  fs.statfsSync = () => ({ bavail: 500, bsize: 1024 * 1024 });
  const ctx = MAIN_CTX();
  const result = await docxTool.handler({ paragraphs: ['x'] }, ctx);
  assert.equal(result.ok, false);
  assert.match(result.error, /almost no free space left/);
  assert.match(result.error, /Free some space before saving/);
  assert.equal(ctx.createdFiles.length, 0);
});

test('file_create_docx: under 5 GB free the save works but carries a plain warning', async (t) => {
  t.after(() => {
    fs.statfsSync = roomyStatfs;
    cleanupOutputFolder();
  });
  fs.statfsSync = () => ({ bavail: 3, bsize: 1024 * 1024 * 1024 });
  const ctx = MAIN_CTX();
  const result = await docxTool.handler({ paragraphs: ['x'] }, ctx);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.data.warning, /Low disk space/);
  assert.ok(fs.existsSync(result.data.path));
});

test('checkPathAccess: a project may write inside the output folder even when it is not allowed', () => {
  const projectCtx = {
    projectId: 'proj-1',
    permissions: { ...MAIN_CHAT_PERMISSIONS, allowedFolders: [] },
    createdFiles: [],
  };
  const inside = path.join(resolveOutputFolder().folder, 'answer.docx');
  assert.equal(checkPathAccess(inside, projectCtx, true), null);
  assert.equal(checkPathAccess('/tmp/somewhere-else/answer.docx', projectCtx, true) !== null, true);
});

// ---- v0.2.41: invented / placeholder paths are refused in plain language
// (Scope C). The 2026-12-01 MATHCOUNTS follow-up called file_read_image
// with the hallucinated 'D:\OpenBuddy\path\to\the\math\question\image.png'
// and got a raw OS ENOENT back.

test('isPlaceholderPath: the exact hallucinated MATHCOUNTS path is a placeholder', () => {
  assert.equal(
    isPlaceholderPath('D:\\OpenBuddy\\path\\to\\the\\math\\question\\image.png'),
    true,
  );
  assert.equal(isPlaceholderPath('/path/to/answer.docx'), true);
  assert.equal(isPlaceholderPath('C:/Users/example-user/your-file.png'), true);
  assert.equal(isPlaceholderPath('/tmp/<my-file>.png'), true);
});

test('isPlaceholderPath: real app-saved paths are not placeholders', () => {
  assert.equal(isPlaceholderPath('D:\\OpenBuddy Files\\USAMO solution.docx'), false);
  assert.equal(isPlaceholderPath('/home/example-user/photos/photo.jpg'), false);
  assert.equal(isPlaceholderPath('/tmp/openbuddy-test/photo.jpg'), false);
});

test('file_read_image: the hallucinated MATHCOUNTS path is refused in plain language, never ENOENT', async () => {
  const tool = filesTools.find((t) => t.name === 'file_read_image');
  const result = await tool.handler(
    { path: 'D:\\OpenBuddy\\path\\to\\the\\math\\question\\image.png' },
    MAIN_CTX(),
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /placeholder/i);
  assert.doesNotMatch(result.error, /ENOENT/i);
});

test('file_read_image: a real-looking path with no file behind it is a plain-language miss, never ENOENT', async () => {
  const tool = filesTools.find((t) => t.name === 'file_read_image');
  const result = await tool.handler({ path: '/tmp/openbuddy-test/no-such-photo.png' }, MAIN_CTX());
  assert.equal(result.ok, false);
  assert.match(result.error, /could not find a file/i);
  assert.doesNotMatch(result.error, /ENOENT/i);
});

test('file_read: a placeholder path is refused before the filesystem is consulted', async () => {
  const tool = filesTools.find((t) => t.name === 'file_read');
  const result = await tool.handler({ path: '/path/to/notes.txt' }, MAIN_CTX());
  assert.equal(result.ok, false);
  assert.match(result.error, /placeholder/i);
  assert.doesNotMatch(result.error, /ENOENT/i);
});
