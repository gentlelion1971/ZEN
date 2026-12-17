import test from 'node:test';
import assert from 'node:assert/strict';
import { ApprovalRegistry, MOBILE_REMOTE_HTML, PairingGuard, REMOTE_SECURITY_HEADERS, timingSafeEqualText } from '../../dist/main/phone-remote.js';

test('pairing guard locks out after repeated failures and clears on success', () => {
  let now = 1000;
  const guard = new PairingGuard(() => now);
  for (let i = 0; i < PairingGuard.MAX_FAILURES - 1; i++) guard.recordFailure('phone');
  assert.equal(guard.retryAfterMs('phone'), 0);
  guard.recordFailure('phone');
  assert.ok(guard.retryAfterMs('phone') > 0);
  assert.equal(guard.retryAfterMs('other'), 0);
  now += PairingGuard.LOCKOUT_MS + 1;
  assert.equal(guard.retryAfterMs('phone'), 0);
  guard.recordFailure('phone');
  guard.recordSuccess('phone');
  assert.equal(guard.retryAfterMs('phone'), 0);
});

test('timing-safe compare handles equal, different and different-length codes', () => {
  assert.equal(timingSafeEqualText('ABCD2345', 'ABCD2345'), true);
  assert.equal(timingSafeEqualText('ABCD2345', 'ABCD2346'), false);
  assert.equal(timingSafeEqualText('ABCD2345', 'ABC'), false);
  assert.equal(timingSafeEqualText('', ''), true);
});

test('approval registry resolves exactly once and lists pending approvals', () => {
  const registry = new ApprovalRegistry();
  const seen = [];
  registry.add('a1', 'email_send', 'Send email', (approved) => seen.push(approved));
  registry.add('a2', 'file_delete', 'Delete file', (approved) => seen.push(approved));
  assert.deepEqual(registry.list().map((a) => a.id), ['a1', 'a2']);
  assert.equal(registry.resolve('a1', true), true);
  assert.equal(registry.resolve('a1', true), false);
  assert.equal(registry.resolve('missing', true), false);
  registry.remove('a2');
  assert.deepEqual(registry.list(), []);
  assert.deepEqual(seen, [true]);
});

test('mobile remote page pairs, sends tasks and answers approvals without external assets', () => {
  for (const marker of ['/api/pair', '/api/chats', '/api/approvals', '/api/notifications', 'zenRemoteToken']) {
    assert.ok(MOBILE_REMOTE_HTML.includes(marker), marker);
  }
  assert.ok(!/https?:\/\//.test(MOBILE_REMOTE_HTML), 'no external assets');
  assert.equal(REMOTE_SECURITY_HEADERS['X-Frame-Options'], 'DENY');
});
