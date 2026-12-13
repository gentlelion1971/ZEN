// Static tests for the v0.2.41 mesh-warp avatar (no DOM needed): the
// photo face must contain NO overlay elements and NO idle bounce —
// the v0.2.36 eyelid / mouth overlays and the avatar-bob keyframes were
// deleted, and the warp is driven from the token subscription and the
// warp helpers instead. Reads the source files as text and asserts the
// deleted technique is really gone and the new one is wired in. The
// rendered deformation itself is verified in the preview harness.
// Run: npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const avatarTsx = readFileSync(new URL('../../src/renderer/src/components/Avatar.tsx', import.meta.url), 'utf8');
const avatarState = readFileSync(new URL('../../src/renderer/src/components/avatar-state.ts', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../../src/renderer/src/styles.css', import.meta.url), 'utf8');

test('avatar-no-overlays: no overlay element or class survives in the avatar component', () => {
  for (const name of ['avatar-eyelid', 'avatar-mouth', 'avatar-smile']) {
    assert.ok(!avatarTsx.includes(name), `Avatar.tsx still mentions ${name}`);
    assert.ok(!styles.includes(name), `styles.css still mentions ${name}`);
  }
});

test('avatar-no-overlays: the idle bounce is gone from the stylesheet', () => {
  assert.ok(!styles.includes('avatar-bob'), 'styles.css still mentions avatar-bob');
  assert.ok(!styles.includes('@keyframes avatar-bob'), 'avatar-bob keyframes still present');
  assert.ok(!avatarTsx.includes('avatar-bob'), 'Avatar.tsx still mentions avatar-bob');
});

test('avatar-no-overlays: the photo face is a canvas mesh warp', () => {
  assert.ok(avatarTsx.includes('<canvas'), 'Avatar.tsx has no canvas for the photo face');
  assert.ok(avatarTsx.includes('computeFaceWarp'), 'Avatar.tsx does not compute the warp');
  assert.ok(avatarTsx.includes('warpVertex'), 'Avatar.tsx does not displace mesh vertices');
  assert.ok(avatarTsx.includes('drawWarpedFace'), 'Avatar.tsx does not draw the warped photo');
  assert.ok(avatarTsx.includes('WARP_GRID_SEGMENTS'), 'Avatar.tsx does not use the warp grid');
});

test('avatar-no-overlays: the mouth is driven by streamed tokens as well as TTS', () => {
  assert.ok(avatarTsx.includes('onToken'), 'Avatar.tsx does not subscribe to streamed tokens');
  assert.ok(avatarTsx.includes('mouthTargetFromToken'), 'Avatar.tsx does not read the token mouth target');
  assert.ok(avatarTsx.includes('tokenHoldMs'), 'Avatar.tsx does not hold the mouth per token');
  assert.ok(avatarState.includes('mouthOpenFromToken'), 'avatar-state.ts has no token mouth function');
});

test('avatar-no-overlays: the robot still answers states with CSS only (never a warp)', () => {
  assert.ok(styles.includes('.avatar--robot.avatar--thinking'), 'robot thinking tilt rule missing');
  assert.ok(styles.includes('avatar-robot-blink'), 'robot blink rule missing');
  assert.ok(styles.includes('avatar-robot-yawn'), 'robot yawn rule missing');
  // The photo face must never be rotated by CSS on top of its warp:
  // the unscoped head-move rules are gone, only robot-scoped ones remain.
  assert.ok(!/^\.avatar--thinking \.avatar-face/m.test(styles), 'unscoped thinking face rule still present');
  assert.ok(!/^\.avatar--working \.avatar-face/m.test(styles), 'unscoped working face rule still present');
  assert.ok(!/^\.avatar--greeting \.avatar-face/m.test(styles), 'unscoped greeting face rule still present');
});

test('avatar-no-overlays: state priority is unchanged (speaking > listening > working > thinking > greeting > idle)', () => {
  assert.ok(avatarState.includes('if (input.speaking) return \'speaking\';'), 'speaking-first priority changed');
  assert.ok(avatarState.includes('if (input.listening) return \'listening\';'), 'listening priority changed');
  assert.ok(avatarState.includes('if (input.working) return \'working\';'), 'working priority changed');
  assert.ok(avatarState.includes('if (input.thinking) return \'thinking\';'), 'thinking priority changed');
  assert.ok(avatarState.includes('if (input.greeting) return \'greeting\';'), 'greeting priority changed');
});
