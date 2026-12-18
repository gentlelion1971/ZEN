// Unit tests for the living avatar state machine (v0.2.36,
// src/renderer/src/components/avatar-state.ts): the activity priority,
// the lip-sync amplitude mapping, the yawn timing, the face anchors,
// and the photo/robot split. The DOM driver (speech-amplitude.ts) and
// the rendered face are verified in the preview harness instead.
// Run: npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AVATAR_GREETING_MS,
  AVATAR_YAWN_IDLE_MS,
  AVATAR_YAWN_MS,
  AVATAR_ACTIVITY_LABELS,
  FACE_ANCHORS,
  WARP_GRID_SEGMENTS,
  blinkClose,
  computeFaceWarp,
  countTokenSyllables,
  deriveAvatarActivity,
  isAnimatedAvatar,
  isPhotoAvatar,
  mouthOpenFromRms,
  mouthOpenFromToken,
  mouthTargetFromToken,
  rmsFromTimeDomain,
  shouldYawn,
  smoothMouthLevel,
  tokenHoldMs,
  warpVertex,
} from '../../src/renderer/src/components/avatar-state.ts';

const idle = { speaking: false, listening: false, working: false, thinking: false, greeting: false };

test('avatar-state: idle is the fall-through when nothing is happening', () => {
  assert.equal(deriveAvatarActivity(idle), 'idle');
});

test('avatar-state: speaking beats every other state', () => {
  assert.equal(deriveAvatarActivity({ ...idle, speaking: true, listening: true, working: true, thinking: true, greeting: true }), 'speaking');
});

test('avatar-state: listening beats working, thinking and greeting', () => {
  assert.equal(deriveAvatarActivity({ ...idle, listening: true, working: true, thinking: true, greeting: true }), 'listening');
});

test('avatar-state: working beats thinking and greeting (tools run before the answer streams)', () => {
  assert.equal(deriveAvatarActivity({ ...idle, working: true, thinking: true, greeting: true }), 'working');
});

test('avatar-state: thinking beats the greeting smile', () => {
  assert.equal(deriveAvatarActivity({ ...idle, thinking: true, greeting: true }), 'thinking');
});

test('avatar-state: greeting beats idle, nothing else', () => {
  assert.equal(deriveAvatarActivity({ ...idle, greeting: true }), 'greeting');
});

test('avatar-state: every activity has a plain-language label', () => {
  for (const a of ['idle', 'listening', 'thinking', 'speaking', 'working', 'yawning', 'greeting']) {
    assert.equal(typeof AVATAR_ACTIVITY_LABELS[a], 'string');
    assert.ok(AVATAR_ACTIVITY_LABELS[a].length > 0, a);
  }
});

test('avatar-state: silence frames read as zero RMS', () => {
  assert.equal(rmsFromTimeDomain(new Uint8Array([128, 128, 128, 128])), 0);
  assert.equal(rmsFromTimeDomain(new Uint8Array([])), 0);
});

test('avatar-state: full-scale frames read near one RMS', () => {
  const full = new Uint8Array([255, 255, 0, 0]);
  const rms = rmsFromTimeDomain(full);
  assert.ok(rms > 0.9 && rms <= 1, `rms=${rms}`);
});

test('avatar-state: a quiet frame reads lower than a loud frame', () => {
  const quiet = rmsFromTimeDomain(new Uint8Array([138, 118, 138, 118]));
  const loud = rmsFromTimeDomain(new Uint8Array([200, 56, 200, 56]));
  assert.ok(quiet < loud, `quiet=${quiet} loud=${loud}`);
  assert.ok(quiet > 0 && loud > 0);
});

test('avatar-state: mouth stays closed below the noise floor', () => {
  assert.equal(mouthOpenFromRms(0, 0), 0);
  assert.equal(mouthOpenFromRms(0.01, 0), 0);
  assert.equal(mouthOpenFromRms(0.019, 0.5), 0.375); // release from 0.5: 0.5 + (0 - 0.5) * 0.25
});

test('avatar-state: mouth opens with speech and saturates at one', () => {
  const open = mouthOpenFromRms(0.2, 0);
  assert.ok(open > 0.2 && open < 0.5, `open=${open}`);
  assert.ok(mouthOpenFromRms(1, 0.9) > 0.95, 'loud speech drives the mouth nearly wide open');
  assert.equal(mouthOpenFromRms(2, 0), 0.6); // clamped to 1, then attack 0.6
});

test('avatar-state: attack is faster than release (no jitter, no snap shut)', () => {
  // Same distance, opposite directions: opening gains 60% of the gap,
  // closing loses only 25% — the mouth opens at once and closes gently.
  const attackGain = mouthOpenFromRms(0.3, 0); // target 0.66, gain 0.396
  const releaseLeft = mouthOpenFromRms(0, 0.66); // drop 0.165
  assert.ok(attackGain > 0.66 - releaseLeft, `attack=${attackGain} releaseLeft=${releaseLeft}`);
  assert.ok(releaseLeft > 0.4, `releaseLeft=${releaseLeft}`);
});

test('avatar-state: mouth never leaves 0..1', () => {
  for (const rms of [-1, 0, 0.5, 1, 5]) {
    for (const prev of [-1, 0, 0.5, 1, 5]) {
      const next = mouthOpenFromRms(rms, prev);
      assert.ok(next >= 0 && next <= 1, `rms=${rms} prev=${prev} next=${next}`);
    }
  }
});

test('avatar-state: no yawn before three idle minutes', () => {
  const now = 1_000_000;
  assert.equal(shouldYawn(now - AVATAR_YAWN_IDLE_MS + 1000, now, 'idle'), false);
  assert.equal(shouldYawn(now - AVATAR_YAWN_IDLE_MS, now, 'idle'), true);
  assert.equal(shouldYawn(now - AVATAR_YAWN_IDLE_MS - 60_000, now, 'idle'), true);
});

test('avatar-state: no yawn while anything is happening', () => {
  const now = 1_000_000;
  for (const a of ['listening', 'thinking', 'speaking', 'working', 'yawning', 'greeting']) {
    assert.equal(shouldYawn(now - AVATAR_YAWN_IDLE_MS - 60_000, now, a), false);
  }
});

test('avatar-state: yawn timing constants are sane', () => {
  assert.equal(AVATAR_YAWN_IDLE_MS, 180_000);
  assert.ok(AVATAR_YAWN_MS >= 3000 && AVATAR_YAWN_MS <= 6000, `yawn=${AVATAR_YAWN_MS}`);
  assert.ok(AVATAR_GREETING_MS >= 1500 && AVATAR_GREETING_MS <= 5000, `greeting=${AVATAR_GREETING_MS}`);
});

test('avatar-state: face anchors are a symmetric front-facing portrait', () => {
  const a = FACE_ANCHORS;
  // Eyes sit above the mouth, left and right eyes mirror each other.
  assert.ok(a.eyeY < a.mouthY, 'eyes above mouth');
  assert.ok(Math.abs((a.eyeLeftX + a.eyeRightX) / 2 - 0.5) < 0.01, 'eyes centred');
  assert.ok(Math.abs(a.mouthX - 0.5) < 0.01, 'mouth centred');
  for (const [k, v] of Object.entries(a)) {
    assert.ok(v > 0 && v < 1, `${k}=${v}`);
  }
});

test('avatar-state: only a set photo gets the warped face', () => {
  assert.equal(isPhotoAvatar(null), false);
  assert.equal(isPhotoAvatar(''), false);
  assert.equal(isPhotoAvatar('data:image/png;base64,AAA'), true);
});

// --- Mesh warp (v0.2.41): the photo itself deforms, no overlays. ---

const NO_WARP = { eyeClose: 0, mouthOpen: 0, tiltDeg: 0, smile: 0 };

test('avatar-warp: the blink closes the eyes inside the blink window only', () => {
  assert.equal(blinkClose(1000, 4800), 0, 'mid-cycle: eyes open');
  assert.ok(blinkClose(4500, 4800) > 0.9, 'inside the blink window: eyes shut');
  assert.equal(blinkClose(1000, 7000), 0, 'thinking blinks slower');
  assert.equal(blinkClose(4500, 7000), 0, 'thinking at 4.5 s is not blinking yet');
});

test('avatar-warp: idle warp is still (no tilt, no smile, mouth shut)', () => {
  const w = computeFaceWarp({ activity: 'idle', mouthLevel: 0, nowMs: 1000, activityStartMs: 0 });
  assert.deepEqual(w, { eyeClose: 0, mouthOpen: 0, tiltDeg: 0, smile: 0 });
});

test('avatar-warp: thinking tilts the head -4 degrees and the mouth still follows the level', () => {
  const w = computeFaceWarp({ activity: 'thinking', mouthLevel: 0.5, nowMs: 1000, activityStartMs: 0 });
  assert.equal(w.tiltDeg, -4);
  // A text turn streams while thinking: the mouth must move with the
  // tokens, not sit shut until TTS plays.
  assert.equal(w.mouthOpen, 0.5);
  assert.equal(w.smile, 0);
});

test('avatar-warp: the mouth follows the level in every non-yawn state', () => {
  for (const activity of ['idle', 'listening', 'working', 'greeting', 'speaking']) {
    const w = computeFaceWarp({ activity, mouthLevel: 0.4, nowMs: 1000, activityStartMs: 0 });
    assert.equal(w.mouthOpen, 0.4, activity);
  }
  const yawn = computeFaceWarp({ activity: 'yawning', mouthLevel: 0.4, nowMs: 1600, activityStartMs: 0 });
  assert.ok(yawn.mouthOpen > 0.4, 'the yawn envelope owns the mouth, not the level');
});

test('avatar-warp: speaking opens the mouth to the combined mouth level', () => {
  const w = computeFaceWarp({ activity: 'speaking', mouthLevel: 0.6, nowMs: 1000, activityStartMs: 0 });
  assert.equal(w.mouthOpen, 0.6);
  assert.equal(w.tiltDeg, 0);
});

test('avatar-warp: greeting tilts +2 degrees and smiles', () => {
  const w = computeFaceWarp({ activity: 'greeting', mouthLevel: 0, nowMs: 1000, activityStartMs: 0 });
  assert.equal(w.tiltDeg, 2);
  assert.equal(w.smile, 1);
  assert.equal(w.mouthOpen, 0);
});

test('avatar-warp: working nods — the tilt oscillates and stays within ±1.5 degrees', () => {
  const at = (t) => computeFaceWarp({ activity: 'working', mouthLevel: 0, nowMs: t, activityStartMs: 0 }).tiltDeg;
  assert.ok(Math.abs(at(450) - 1.5) < 0.01, `nod peak=${at(450)}`);
  assert.ok(Math.abs(at(1350) + 1.5) < 0.01, `nod trough=${at(1350)}`);
  assert.ok(Math.abs(at(900)) < 0.01, `nod crossing=${at(900)}`);
  assert.ok(at(450) !== at(900), 'the nod visibly moves over time');
});

test('avatar-warp: yawning shuts the eyes and opens the mouth wide mid-yawn', () => {
  const start = computeFaceWarp({ activity: 'yawning', mouthLevel: 0, nowMs: 0, activityStartMs: 0 });
  assert.equal(start.eyeClose, 0);
  assert.equal(start.mouthOpen, 0);
  const mid = computeFaceWarp({ activity: 'yawning', mouthLevel: 0, nowMs: 1600, activityStartMs: 0 });
  assert.ok(mid.eyeClose >= 0.9, `yawn eyeClose=${mid.eyeClose}`);
  assert.ok(mid.mouthOpen >= 0.8, `yawn mouthOpen=${mid.mouthOpen}`);
  assert.ok(mid.tiltDeg < 0, `yawn tips the head back tiltDeg=${mid.tiltDeg}`);
  const end = computeFaceWarp({ activity: 'yawning', mouthLevel: 0, nowMs: 5000, activityStartMs: 0 });
  assert.equal(end.eyeClose, 0);
  assert.equal(end.mouthOpen, 0);
});

test('avatar-warp: the identity warp moves no vertex', () => {
  for (const [x, y] of [[0.3, 0.7], [0.5, 0.44], [0.1, 0.9], [0.9, 0.1]]) {
    assert.deepEqual(warpVertex(x, y, NO_WARP), { x, y });
  }
});

test('avatar-warp: eye close slides the upper lid down over the eye', () => {
  const a = FACE_ANCHORS;
  // The vertex ON the eye line moves down past it (lid skin covers
  // the iris) — a collapse onto the line would leave the iris visible
  // as a slit, which reads as squinting, not shutting.
  const onLine = warpVertex(a.eyeLeftX, a.eyeY, { ...NO_WARP, eyeClose: 1 });
  assert.ok(onLine.y > a.eyeY + 0.02, `eye-line vertex slides down y=${onLine.y}`);
  const above = warpVertex(a.eyeLeftX, a.eyeY - 0.04, { ...NO_WARP, eyeClose: 1 });
  assert.ok(above.y > a.eyeY - 0.04, `above eye slides down y=${above.y}`);
  // Far from the face the warp does nothing.
  const far = warpVertex(0.1, 0.1, { ...NO_WARP, eyeClose: 1 });
  assert.ok(Math.abs(far.x - 0.1) < 1e-6 && Math.abs(far.y - 0.1) < 1e-6);
});

test('avatar-warp: mouth open pushes the lips apart', () => {
  const a = FACE_ANCHORS;
  const upper = warpVertex(a.mouthX, a.mouthY - 0.035, { ...NO_WARP, mouthOpen: 1 });
  const lower = warpVertex(a.mouthX, a.mouthY + 0.035, { ...NO_WARP, mouthOpen: 1 });
  assert.ok(upper.y < a.mouthY - 0.035, `upper lip y=${upper.y}`);
  assert.ok(lower.y > a.mouthY + 0.035, `lower lip y=${lower.y}`);
  // Strong enough to read at 64 px: at full open the lip band is
  // about twice its resting height.
  assert.ok(lower.y - upper.y > 0.12, `lip separation=${lower.y - upper.y}`);
});

test('avatar-warp: a smile lifts the mouth corners, not the centre', () => {
  const a = FACE_ANCHORS;
  const corner = warpVertex(a.mouthX + 0.075, a.mouthY, { ...NO_WARP, smile: 1 });
  assert.ok(corner.y < a.mouthY, `corner y=${corner.y}`);
  const centre = warpVertex(a.mouthX, a.mouthY, { ...NO_WARP, smile: 1 });
  assert.ok(Math.abs(centre.y - a.mouthY) < 1e-9, 'the mouth centre does not move');
});

test('avatar-warp: head tilt rotates the mesh about the face centre', () => {
  const p = warpVertex(0.5, 0.1, { ...NO_WARP, tiltDeg: 90 });
  assert.ok(Math.abs(p.x - 0.9) < 1e-9 && Math.abs(p.y - 0.5) < 1e-9, `tilted=${JSON.stringify(p)}`);
});

test('avatar-warp: the mesh grid is fine enough to deform the eyes and mouth', () => {
  // Grid spacing must be smaller than the eye-to-mouth distance, or no
  // vertex would sit near the anchors at all.
  assert.ok(WARP_GRID_SEGMENTS >= 8, `segments=${WARP_GRID_SEGMENTS}`);
  assert.ok(1 / WARP_GRID_SEGMENTS < FACE_ANCHORS.mouthY - FACE_ANCHORS.eyeY);
});

// --- Streamed-token lip-sync (v0.2.41): the mouth moves in text chat. ---

test('avatar-tokens: a vowel-heavy token opens wider than a consonant-only one', () => {
  assert.ok(mouthTargetFromToken('hello') > mouthTargetFromToken('bcdfg'), 'hello vs bcdfg');
  assert.equal(mouthTargetFromToken(''), 0);
  assert.equal(mouthTargetFromToken('...'), 0.15);
  assert.ok(mouthTargetFromToken('hello') > 0.3 && mouthTargetFromToken('hello') <= 1);
});

test('avatar-tokens: CJK characters count as syllables', () => {
  assert.equal(countTokenSyllables('\u4f60\u597d'), 2);
  assert.equal(countTokenSyllables('hello'), 2);
  assert.ok(mouthTargetFromToken('\u4f60\u597d') > mouthTargetFromToken('...'));
});

test('avatar-tokens: the mouth opens on a token and closes gently after silence', () => {
  const open = mouthOpenFromToken('hello world, this is a test', 0);
  assert.ok(open > 0.3, `open=${open}`);
  const closing = mouthOpenFromToken('', 0.8);
  assert.ok(closing < 0.8 && closing > 0.5, `closing=${closing}`);
  assert.equal(mouthOpenFromToken('', 0), 0);
});

test('avatar-tokens: a long token holds the mouth open longer than a short one', () => {
  assert.ok(tokenHoldMs('hello world, this is a test') > tokenHoldMs('hi'), 'long token holds longer');
  assert.ok(tokenHoldMs('hi') >= 120, 'every token holds at least the base time');
});

test('avatar-tokens: smoothing attacks faster than it releases', () => {
  const attack = smoothMouthLevel(1, 0);
  const release = smoothMouthLevel(0, 1);
  assert.ok(attack > 0.5, `attack=${attack}`);
  assert.ok(release > 0.5 && release < 1, `release=${release}`);
  assert.ok(attack > 1 - release, 'opening gains more per frame than closing loses');
});

test('avatar-state: animated GIF avatars are detected for <img> rendering', () => {
  assert.equal(isAnimatedAvatar('data:image/gif;base64,R0lGODlh'), true);
  assert.equal(isAnimatedAvatar('data:image/png;base64,AAA'), false);
  assert.equal(isAnimatedAvatar(null), false);
  assert.equal(isAnimatedAvatar(''), false);
});
