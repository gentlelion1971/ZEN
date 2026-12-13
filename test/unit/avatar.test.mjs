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
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('avatar: png/jpeg/webp under 2 MB are valid', () => {
  for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
    assert.equal(validateAvatarUpload(mime, 1024), null);
  }
});

test('avatar: other types are rejected by name', () => {
  const problem = validateAvatarUpload('image/gif', 1024);
  assert.match(problem, /PNG, JPG or WebP/);
  assert.equal(validateAvatarUpload('', 1024) !== null, true);
});

test('avatar: empty and oversized uploads are rejected', () => {
  assert.match(validateAvatarUpload(PNG, 0), /empty/);
  assert.match(validateAvatarUpload(PNG, AVATAR_MAX_BYTES + 1), /under 2 MB/);
  assert.equal(validateAvatarUpload(PNG, AVATAR_MAX_BYTES), null);
});

test('avatar: file names follow the MIME type', () => {
  assert.equal(avatarFileName('image/png'), 'avatar.png');
  assert.equal(avatarFileName('image/jpeg'), 'avatar.jpg');
  assert.equal(avatarFileName('image/webp'), 'avatar.webp');
});

test('avatar: set then get round-trips the picture', () => {
  clearAvatar();
  assert.equal(getAvatarDataUrl(), null);
  const url = setAvatar(TINY_PNG_BASE64, PNG);
  assert.match(url, /^data:image\/png;base64,/);
  assert.equal(getAvatarDataUrl(), url);
});

test('avatar: replacing the picture swaps the stored file', () => {
  const first = setAvatar(TINY_PNG_BASE64, PNG);
  const second = setAvatar(TINY_PNG_BASE64, 'image/jpeg');
  assert.match(second, /^data:image\/jpeg;base64,/);
  assert.notEqual(second, first);
  assert.equal(getAvatarDataUrl(), second);
});

test('avatar: clear removes the picture and get returns null', () => {
  setAvatar(TINY_PNG_BASE64, PNG);
  clearAvatar();
  assert.equal(getAvatarDataUrl(), null);
  clearAvatar(); // clearing twice is a no-op, not an error
  assert.equal(getAvatarDataUrl(), null);
});

test('avatar: set rejects an invalid upload without storing anything', () => {
  clearAvatar();
  assert.throws(() => setAvatar(TINY_PNG_BASE64, 'image/gif'), /PNG, JPG or WebP/);
  assert.equal(getAvatarDataUrl(), null);
});
