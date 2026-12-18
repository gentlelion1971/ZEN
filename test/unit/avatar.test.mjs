// Unit tests for the v0.2.19 assistant avatar (src/main/avatar.ts): upload
// validation is pure, and set/get/clear round-trip through the stubbed
// store data dir (see test/unit/store-stub.mjs).
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AVATAR_MAX_BYTES,
  avatarFileName,
  clearAvatar,
  getAvatarDataUrl,
  setAvatar,
  validateAvatarUpload,
} from '../../dist/main/avatar.js';

const PNG = 'image/png';
// 1x1 transparent GIF89a.
const TINY_GIF_BASE64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const TINY_JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooA//2Q==';
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('avatar: png/jpeg/webp/gif uploads are valid', () => {
  for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
    assert.equal(validateAvatarUpload(mime, 1024), null);
  }
});

test('avatar: other types are rejected by name', () => {
  const problem = validateAvatarUpload('image/bmp', 1024);
  assert.match(problem, /PNG, JPG, WebP or GIF/);
  assert.equal(validateAvatarUpload('', 1024) !== null, true);
});

test('avatar: empty and oversized uploads are rejected', () => {
  assert.match(validateAvatarUpload(PNG, 0), /empty/);
  assert.match(validateAvatarUpload(PNG, AVATAR_MAX_BYTES + 1), /under 25 MB/);
  assert.equal(validateAvatarUpload('image/gif', 4.6 * 1024 * 1024), null); // owner 4.6 MB GIF
  assert.equal(validateAvatarUpload(PNG, AVATAR_MAX_BYTES), null);
});

test('avatar: file names follow the MIME type', () => {
  assert.equal(avatarFileName('image/png'), 'avatar.png');
  assert.equal(avatarFileName('image/jpeg'), 'avatar.jpg');
  assert.equal(avatarFileName('image/webp'), 'avatar.webp');
  assert.equal(avatarFileName('image/gif'), 'avatar.gif');
});

test('avatar: set then get round-trips the picture', async () => {
  clearAvatar();
  assert.equal(getAvatarDataUrl(), null);
  const url = await setAvatar(TINY_PNG_BASE64, PNG);
  assert.match(url, /^data:image\/png;base64,/);
  assert.equal(getAvatarDataUrl(), url);
});

test('avatar: replacing the picture swaps the stored file', async () => {
  const first = await setAvatar(TINY_PNG_BASE64, PNG);
  const second = await setAvatar(TINY_JPEG_BASE64, 'image/jpeg');
  assert.match(second, /^data:image\/jpeg;base64,/);
  assert.notEqual(second, first);
  assert.equal(getAvatarDataUrl(), second);
});

test('avatar: clear removes the picture and get returns null', async () => {
  await setAvatar(TINY_PNG_BASE64, PNG);
  clearAvatar();
  assert.equal(getAvatarDataUrl(), null);
  clearAvatar(); // clearing twice is a no-op, not an error
  assert.equal(getAvatarDataUrl(), null);
});

test('avatar: set rejects an invalid upload without storing anything', async () => {
  clearAvatar();
  await assert.rejects(() => setAvatar(TINY_PNG_BASE64, 'image/bmp'), /PNG, JPG, WebP or GIF/);
  assert.equal(getAvatarDataUrl(), null);
});

test('avatar: mislabeled bytes are rejected with a clear error', async () => {
  clearAvatar();
  // PNG bytes claiming to be a GIF must not be stored.
  await assert.rejects(() => setAvatar(TINY_PNG_BASE64, 'image/gif'), /does not look like a real image/);
  assert.equal(getAvatarDataUrl(), null);
});

test('avatar: animated GIF round-trips byte-identical and persists', async () => {
  clearAvatar();
  await setAvatar(TINY_PNG_BASE64, PNG);
  const url = await setAvatar(TINY_GIF_BASE64, 'image/gif');
  assert.match(url, /^data:image\/gif;base64,/);
  // Stored file keeps every frame: get (the restart path) returns the
  // exact same bytes, and the replaced PNG cannot shadow it.
  assert.equal(getAvatarDataUrl(), url);
  assert.equal(Buffer.from(url.split(',')[1], 'base64').toString('base64'), TINY_GIF_BASE64);
  clearAvatar();
  assert.equal(getAvatarDataUrl(), null);
});

test('avatar: a 4.6 MB animated GIF is optimized automatically, animation kept', async () => {
  clearAvatar();
  // Real 2-frame GIF padded with comment extensions to ~4.6 MB, like the
  // owner's plasma GIF that the old 2 MB cap rejected.
  const base = Buffer.from('R0lGODlhQABAAIEAAP8A/wAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAQABAAAAIaQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izagUQEAAh+QQBFAABACwAAAAAQABAAIEA//8AAAAAAAAAAAAIaQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izagUQEAA7', 'base64');
  const chunks = [base.subarray(0, base.length - 1)];
  let size = base.length;
  while (size < 4.6 * 1024 * 1024) {
    const block = Buffer.alloc(3 + 255 + 1, 0x61);
    block[0] = 0x21; block[1] = 0xfe; block[2] = 255; block[block.length - 1] = 0;
    chunks.push(block); size += block.length;
  }
  chunks.push(Buffer.from([0x3b]));
  const big = Buffer.concat(chunks);
  assert.ok(big.length > 4.5 * 1024 * 1024);
  const url = await setAvatar(big.toString('base64'), 'image/gif');
  const stored = Buffer.from(url.split(',')[1], 'base64');
  assert.ok(stored.length <= 2 * 1024 * 1024, `stored ${stored.length} bytes`);
  assert.equal(stored.toString('ascii', 0, 6), 'GIF89a');
  const { GifReader } = await import('omggif');
  assert.ok(new GifReader(new Uint8Array(stored)).numFrames() >= 2, 'animation frames kept');
  assert.equal(getAvatarDataUrl(), url);
  clearAvatar();
});
