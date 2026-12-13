// Unit tests for chat message attachments (src/main/chat-attachments.ts):
// the ORIGINAL file is stored as-is, images get a derived thumbnail, paths
// stay inside the chat-attachments dir, and nothing is trusted blindly.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CHAT_ATTACHMENTS_DIR,
  attachmentKind,
  mimeTypeForStoredPath,
  readChatAttachment,
  resolveChatAttachmentPath,
  saveChatAttachment,
} from '../../dist/main/chat-attachments.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'openbuddy-chat-att-'));
}

const tinyPngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('chat-attachments: saving stores the original and a thumbnail for images', () => {
  const dir = tempDir();
  const thumb = Buffer.from('thumbnail-bytes').toString('base64');
  const saved = saveChatAttachment(dir, 'msg-1', {
    filename: 'photo.jpg',
    mimeType: 'image/jpeg',
    base64: Buffer.from('original-bytes').toString('base64'),
    thumbnailBase64: thumb,
  });
  assert.equal(saved.kind, 'image');
  assert.equal(saved.filename, 'photo.jpg');
  assert.equal(saved.size, Buffer.from('original-bytes').length);
  assert.equal(saved.storedPath, `${CHAT_ATTACHMENTS_DIR}/msg-1/photo.jpg`);
  assert.equal(saved.thumbnailPath, `${CHAT_ATTACHMENTS_DIR}/msg-1/thumb-photo.jpg`);
  // The original file holds the ORIGINAL bytes, not the thumbnail.
  assert.equal(fs.readFileSync(path.join(dir, saved.storedPath), 'utf8'), 'original-bytes');
  assert.equal(fs.readFileSync(path.join(dir, saved.thumbnailPath), 'utf8'), 'thumbnail-bytes');
});

test('chat-attachments: documents store the original as-is, with no thumbnail', () => {
  const dir = tempDir();
  const saved = saveChatAttachment(dir, 'msg-2', {
    filename: 'notes.txt',
    mimeType: 'text/plain',
    base64: Buffer.from('hello document').toString('base64'),
  });
  assert.equal(saved.kind, 'file');
  assert.equal(saved.thumbnailPath, undefined);
  assert.equal(fs.readFileSync(path.join(dir, saved.storedPath), 'utf8'), 'hello document');
});

test('chat-attachments: read returns the original as a data URL', () => {
  const dir = tempDir();
  const saved = saveChatAttachment(dir, 'msg-3', {
    filename: 'photo.png',
    mimeType: 'image/png',
    base64: tinyPngBase64,
    thumbnailBase64: tinyPngBase64,
  });
  const read = readChatAttachment(dir, saved.storedPath);
  assert.ok(read);
  assert.equal(read.mimeType, 'image/png');
  assert.equal(read.dataUrl, `data:image/png;base64,${tinyPngBase64}`);
  // The thumbnail reads back too.
  const thumb = readChatAttachment(dir, saved.thumbnailPath);
  assert.ok(thumb);
  assert.equal(thumb.dataUrl, `data:image/jpeg;base64,${tinyPngBase64}`);
});

test('chat-attachments: read returns null for a missing file', () => {
  const dir = tempDir();
  assert.equal(readChatAttachment(dir, `${CHAT_ATTACHMENTS_DIR}/nope/photo.jpg`), null);
});

test('chat-attachments: stored paths cannot escape the attachments dir', () => {
  const dir = tempDir();
  assert.equal(resolveChatAttachmentPath(dir, '../../etc/passwd'), null);
  assert.equal(resolveChatAttachmentPath(dir, '/etc/passwd'), null);
  assert.equal(resolveChatAttachmentPath(dir, `${CHAT_ATTACHMENTS_DIR}/msg-1/photo.jpg`)?.endsWith('photo.jpg'), true);
});

test('chat-attachments: empty and oversized attachments are rejected', () => {
  const dir = tempDir();
  assert.throws(() => saveChatAttachment(dir, 'm', { filename: 'x.jpg', mimeType: 'image/jpeg', base64: '' }), /empty/);
  const big = Buffer.alloc(26 * 1024 * 1024).toString('base64');
  assert.throws(
    () => saveChatAttachment(dir, 'm', { filename: 'x.jpg', mimeType: 'image/jpeg', base64: big }),
    /25 MB/,
  );
});

test('chat-attachments: kind comes from MIME type or extension', () => {
  assert.equal(attachmentKind('photo.jpg', 'image/jpeg'), 'image');
  assert.equal(attachmentKind('photo.png', 'application/octet-stream'), 'image');
  assert.equal(attachmentKind('doc.pdf', 'application/pdf'), 'file');
  assert.equal(attachmentKind('notes.txt', 'text/plain'), 'file');
});

test('chat-attachments: MIME type is inferred from the stored extension', () => {
  assert.equal(mimeTypeForStoredPath('a/b/photo.jpg'), 'image/jpeg');
  assert.equal(mimeTypeForStoredPath('a/b/doc.pdf'), 'application/pdf');
  assert.equal(mimeTypeForStoredPath('a/b/notes.txt'), 'text/plain');
  assert.equal(mimeTypeForStoredPath('a/b/weird.xyz'), 'application/octet-stream');
});
