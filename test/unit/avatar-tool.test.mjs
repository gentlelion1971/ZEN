// Unit tests for the v0.2.24 avatar_set tool (src/main/tools/avatar.ts):
// a picture the user sent in chat plus "use this as your avatar" must
// actually change the avatar, through the same setAvatar path Settings
// uses — and the sidebar is told at once via the onAvatarChanged
// callback. Paths outside the chat-attachments folder, non-images and
// oversized pictures are refused, so the model can never point the
// avatar at an arbitrary file on disk.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAvatarTools, resolveAvatarSource } from '../../dist/main/tools/avatar.js';
import { AVATAR_MAX_BYTES, clearAvatar, getAvatarDataUrl } from '../../dist/main/avatar.js';
import { __dataDir } from './store-stub.mjs';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DATA_DIR = __dataDir();
const CTX = { projectId: null, permissions: {}, createdFiles: [] };

function writeAttachment(relPath, base64) {
  const full = path.join(DATA_DIR, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.from(base64, 'base64'));
  return full;
}

test('avatar_set: a picture sent in chat becomes the avatar', async () => {
  clearAvatar();
  const pic = writeAttachment('chat-attachments/msg-1/photo.png', TINY_PNG_BASE64);
  const seen = [];
  const [tool] = createAvatarTools((url) => seen.push(url));
  assert.equal(tool.name, 'avatar_set');
  assert.equal(tool.requiresConfirmation, false);
  const result = await tool.handler({ imagePath: pic }, CTX);
  assert.equal(result.ok, true);
  assert.equal(result.data.changed, true);
  assert.equal(getAvatarDataUrl(), `data:image/png;base64,${TINY_PNG_BASE64}`);
  assert.deepEqual(seen, [`data:image/png;base64,${TINY_PNG_BASE64}`]);
  clearAvatar();
});

test('avatar_set: refuses a picture outside the chat-attachments folder', async () => {
  const outside = writeAttachment('other/photo.png', TINY_PNG_BASE64);
  const [tool] = createAvatarTools(() => {
    throw new Error('onAvatarChanged must not fire for a refused picture');
  });
  const result = await tool.handler({ imagePath: outside }, CTX);
  assert.equal(result.ok, false);
  assert.match(result.error, /not a picture the user sent in this chat/);
  assert.equal(getAvatarDataUrl(), null);
});

test('avatar_set: refuses a non-image attachment', async () => {
  const doc = writeAttachment('chat-attachments/msg-2/notes.txt', Buffer.from('hello').toString('base64'));
  const [tool] = createAvatarTools(() => {});
  const result = await tool.handler({ imagePath: doc }, CTX);
  assert.equal(result.ok, false);
  assert.match(result.error, /not a picture the user sent in this chat/);
});

test('avatar_set: refuses a missing file and a missing path', async () => {
  const [tool] = createAvatarTools(() => {});
  const missing = await tool.handler(
    { imagePath: path.join(DATA_DIR, 'chat-attachments/msg-3/gone.png') },
    CTX,
  );
  assert.equal(missing.ok, false);
  const empty = await tool.handler({}, CTX);
  assert.equal(empty.ok, false);
  assert.match(empty.error, /send the picture in chat first/);
});

test('avatar_set: refuses a picture over 25 MB', async () => {
  const big = Buffer.alloc(AVATAR_MAX_BYTES + 1, 0).toString('base64');
  const pic = writeAttachment('chat-attachments/msg-4/big.png', big);
  const [tool] = createAvatarTools(() => {});
  const result = await tool.handler({ imagePath: pic }, CTX);
  assert.equal(result.ok, false);
  assert.match(result.error, /under 25 MB/);
});

test('resolveAvatarSource: only attached images under chat-attachments resolve', () => {
  const pic = writeAttachment('chat-attachments/msg-5/a.webp', TINY_PNG_BASE64);
  assert.equal(resolveAvatarSource(DATA_DIR, pic), pic);
  assert.equal(resolveAvatarSource(DATA_DIR, ''), null);
  assert.equal(resolveAvatarSource(DATA_DIR, '/etc/passwd'), null);
  assert.equal(resolveAvatarSource(DATA_DIR, path.join(DATA_DIR, 'chat-attachments/msg-5/nope.jpg')), null);
});

test('avatar_set: an animated GIF sent in chat becomes the avatar', async () => {
  clearAvatar();
  const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const pic = writeAttachment('chat-attachments/msg-6/plasma.gif', gif);
  const seen = [];
  const [tool] = createAvatarTools((url) => seen.push(url));
  const result = await tool.handler({ imagePath: pic }, CTX);
  assert.equal(result.ok, true);
  assert.equal(getAvatarDataUrl(), `data:image/gif;base64,${gif}`);
  assert.deepEqual(seen, [`data:image/gif;base64,${gif}`]);
  clearAvatar();
});
