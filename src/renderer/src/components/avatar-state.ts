// Living avatar state (v0.2.41): the sidebar avatar acts like a real
// person instead of bouncing up and down. This module is framework-free
// (no React, no DOM) so the unit tests can drive the exact behaviour:
// which face the avatar shows for each app state, how wide the mouth
// opens for a given speech level or streamed token, when it yawns, and
// — new in v0.2.41 — how the PHOTO ITSELF deforms (Live2D-style mesh
// warp) for each state. The face is animated by Avatar.tsx, which draws
// the photo onto a canvas subdivided into a triangle grid and displaces
// the vertices near the eye / mouth anchors; this module only decides
// WHAT the face should do and HOW FAR each vertex moves, never how it
// is drawn — so a drift between this module and the component shows up
// as a wrong state here, not a silent visual. There are NO overlay
// shapes any more: the v0.2.36 eyelid / mouth overlays pasted on top of
// the photo looked fake, so they were deleted — the eyes close and the
// mouth opens as part of the face itself.
// All code, comments, log messages and docs in this project are English only.

/** What the assistant is doing right now — drives the avatar face. */
export type AvatarActivity =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'working'
  | 'yawning'
  | 'greeting';

/** How long the app must sit untouched before the avatar yawns. */
export const AVATAR_YAWN_IDLE_MS = 180_000;
/** How long one yawn lasts on screen. */
export const AVATAR_YAWN_MS = 4_000;
/** How long the greeting smile lasts after a successful turn. */
export const AVATAR_GREETING_MS = 2_500;

/** Plain-language label for each activity, shown under the expanded avatar. */
export const AVATAR_ACTIVITY_LABELS: Record<AvatarActivity, string> = {
  idle: 'Idle',
  listening: 'Listening…',
  thinking: 'Thinking…',
  speaking: 'Speaking…',
  working: 'Working…',
  yawning: 'Yawning…',
  greeting: 'Hello!',
};

/**
 * Where the eyes and mouth sit on a front-facing square portrait,
 * as fractions of the avatar box. Measured on the user's office-lady
 * portrait (visual grounding on the 256 px fixture): eyes at y 0.44,
 * x 0.39 / 0.61; mouth centre (0.50, 0.675). The Avatar component
 * warps the photo around these numbers, so there is one source
 * of truth. Another front-facing close-up is close enough; a
 * different crop or angle will be approximate, never broken.
 */
export const FACE_ANCHORS = {
  /** Vertical centre of the eyes. */
  eyeY: 0.44,
  /** Horizontal centre of the left / right eye. */
  eyeLeftX: 0.39,
  eyeRightX: 0.61,
  /** Width of one eye, as a fraction of the box. */
  eyeW: 0.12,
  /** Height of one eyelid overlay, as a fraction of the box. */
  eyeH: 0.055,
  /** Horizontal centre of the mouth. */
  mouthX: 0.5,
  /** Vertical centre of the mouth. */
  mouthY: 0.675,
  /** Width of the mouth, as a fraction of the box. */
  mouthW: 0.15,
  /** Height of the closed mouth, as a fraction of the box. */
  mouthH: 0.06,
};

/** True when the avatar is a photo (a custom picture) rather than the
 *  built-in robot: only a photo gets the mesh-warp face (blink, mouth,
 *  smile). The robot gets the CSS expressions instead — a warped mouth
 *  on a robot would look broken. */
export function isPhotoAvatar(imageUrl: string | null): boolean {
  return imageUrl !== null && imageUrl !== '';
}

/** True for an animated GIF avatar. A GIF must render as a plain <img>
 *  so the browser plays its frames — drawing it onto the mesh-warp
 *  canvas would freeze it on the first frame. */
export function isAnimatedAvatar(imageUrl: string | null): boolean {
  return typeof imageUrl === 'string' && /^data:image\/gif[;,]/i.test(imageUrl);
}

/**
 * RMS level of one analyser frame (Uint8 time-domain data, 128 =
 * silence). Pure: the speech-amplitude driver feeds it live analyser
 * frames, the unit tests feed synthetic ones.
 */
export function rmsFromTimeDomain(data: Uint8Array): number {
  if (data.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / data.length);
}

/**
 * One smoothing step for a mouth level: attack is fast (the mouth
 * opens at once when speech starts), release is slower (it closes
 * gently, never snaps). Shared by the TTS-amplitude path and the
 * streamed-token path so both close the same way.
 */
export function smoothMouthLevel(target: number, prev: number): number {
  const t = Math.min(1, Math.max(0, target));
  const p = Math.min(1, Math.max(0, prev));
  const next = t > p ? p + (t - p) * 0.6 : p + (t - p) * 0.25;
  return Math.min(1, Math.max(0, next));
}

/**
 * Mouth openness (0 closed … 1 wide open) for a speech level, smoothed
 * against the previous openness so the mouth does not jitter frame to
 * frame. Levels under the noise floor read as silence; speech RMS from
 * Piper audio is typically 0.05–0.3, so a gain of ~2.2 maps normal
 * speech across the range. Pure — the unit tests drive it frame by frame.
 */
export function mouthOpenFromRms(rms: number, prev: number): number {
  const NOISE_FLOOR = 0.02;
  const GAIN = 2.2;
  const clamped = Math.min(1, Math.max(0, rms));
  const target = clamped < NOISE_FLOOR ? 0 : Math.min(1, clamped * GAIN);
  return smoothMouthLevel(target, prev);
}

/** Inputs for the activity decision — one boolean per live condition. */
export interface AvatarActivityInput {
  /** TTS audio is playing (a call answer or Read aloud). */
  speaking: boolean;
  /** A microphone is live (dictation or a call). */
  listening: boolean;
  /** A turn is running and a tool / download is active, but no answer
   *  text has streamed yet — the app is working, not just thinking. */
  working: boolean;
  /** A turn is running (streaming thinking or answer text). */
  thinking: boolean;
  /** The greeting smile window is open (a turn just finished well). */
  greeting: boolean;
}

/**
 * Which face the avatar shows. Priority is fixed and total — two
 * conditions never fight: speaking beats listening (the mic is never
 * live while the assistant speaks), listening beats working, working
 * beats thinking (tools run before the answer streams), thinking beats
 * the greeting smile, and idle is the fall-through. Pure.
 */
export function deriveAvatarActivity(input: AvatarActivityInput): AvatarActivity {
  if (input.speaking) return 'speaking';
  if (input.listening) return 'listening';
  if (input.working) return 'working';
  if (input.thinking) return 'thinking';
  if (input.greeting) return 'greeting';
  return 'idle';
}

/**
 * True when the avatar should yawn: the app has sat untouched for at
 * least `yawnAfterMs` (default AVATAR_YAWN_IDLE_MS) AND nothing is
 * happening right now. A turn starting, a mic going live, or the user
 * touching the app all cancel it — a yawn never interrupts real work.
 */
export function shouldYawn(
  lastInteractMs: number,
  nowMs: number,
  activity: AvatarActivity,
  yawnAfterMs: number = AVATAR_YAWN_IDLE_MS,
): boolean {
  if (activity !== 'idle') return false;
  return nowMs - lastInteractMs >= yawnAfterMs;
}

// ---------------------------------------------------------------------------
// Mesh warp (v0.2.41): the photo itself moves — no overlay shapes.
//
// The renderer draws the photo onto a canvas subdivided into a triangle
// grid and displaces each vertex with warpVertex(). The deformation is
// deliberately small and local: the eyes close by pulling the skin
// above and below each eye toward the eye line, the mouth opens by
// pushing the lips apart, a smile lifts the mouth corners, and the
// whole head tilts by rotating the mesh about the face centre. Fully
// offline, no video model — this is photo deformation, not video, so a
// blink is a real deformation of the photographed eye, never a lid
// pasted on top of it.
// ---------------------------------------------------------------------------

/** Triangle-grid segments per side for the warp mesh (16 → 512 triangles). */
export const WARP_GRID_SEGMENTS = 16;

/** How far the face is deformed right now — the warp's single input. */
export interface FaceWarp {
  /** 0 eyes open … 1 eyes shut. */
  eyeClose: number;
  /** 0 mouth closed … 1 mouth wide open. */
  mouthOpen: number;
  /** Head tilt in degrees (negative = tilt left). */
  tiltDeg: number;
  /** 0 no smile … 1 full greeting smile (mouth corners lifted). */
  smile: number;
}

/** Inputs for the warp decision. `activityStartMs` is the clock time
 *  (same clock as `nowMs`) when the current activity began — the yawn
 *  envelope and the working nod both run from it. */
export interface FaceWarpInput {
  activity: AvatarActivity;
  /** Combined mouth level (0 … 1): the louder of the TTS amplitude
   *  level and the streamed-token level. */
  mouthLevel: number;
  nowMs: number;
  activityStartMs: number;
}

/** Smoothstep 0 → 1 between two edges (clamped). */
function smoothstep(x: number, edge0: number, edge1: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * How shut the eyes are at `nowMs` from the idle blink cycle: one
 * ~120 ms blink every `periodMs` (4.8 s normally, 7 s while thinking).
 * Pure — the unit tests pick times inside and outside the blink window.
 */
export function blinkClose(nowMs: number, periodMs: number): number {
  const phase = ((nowMs % periodMs) + periodMs) % periodMs / periodMs;
  return smoothstep(phase, 0.915, 0.93) * (1 - smoothstep(phase, 0.95, 0.965));
}

/**
 * The warp for one frame: eye close, mouth open, head tilt and smile
 * for the activity. The mouth follows `mouthLevel` in EVERY state
 * except yawning (whose envelope owns the mouth): a text turn reports
 * `thinking` while its answer streams, so a thinking-only mouth would
 * never move in text chat — the tokens stream during thinking, and the
 * mouth must move with them. That level already comes from the real
 * TTS audio OR the streamed reply tokens (see mouthOpenFromToken),
 * never a fake timer. Pure.
 */
export function computeFaceWarp(input: FaceWarpInput): FaceWarp {
  const { activity } = input;
  const mouth = Math.min(1, Math.max(0, input.mouthLevel));
  const blinkPeriod = activity === 'thinking' ? 7000 : 4800;
  const blink = blinkClose(input.nowMs, blinkPeriod);
  switch (activity) {
    case 'thinking':
      return { eyeClose: blink, mouthOpen: mouth, tiltDeg: -4, smile: 0 };
    case 'speaking':
      return { eyeClose: blink, mouthOpen: mouth, tiltDeg: 0, smile: 0 };
    case 'listening':
      return { eyeClose: blink, mouthOpen: mouth, tiltDeg: 0, smile: 0 };
    case 'working': {
      // Nod: a slow ±1.5° oscillation from when the work started.
      const t = (input.nowMs - input.activityStartMs) / 1800;
      return { eyeClose: blink, mouthOpen: mouth, tiltDeg: Math.sin(t * Math.PI * 2) * 1.5, smile: 0 };
    }
    case 'greeting':
      return { eyeClose: blink, mouthOpen: mouth, tiltDeg: 2, smile: 1 };
    case 'yawning': {
      // One 4 s yawn from when the yawn started: eyes shut, mouth
      // opens wide, head tips back — then everything settles again.
      const phase = Math.min(1, Math.max(0, (input.nowMs - input.activityStartMs) / AVATAR_YAWN_MS));
      const open = smoothstep(phase, 0, 0.15) * (1 - smoothstep(phase, 0.75, 1));
      const gape = smoothstep(phase, 0.1, 0.3) * (1 - smoothstep(phase, 0.55, 0.85));
      const tip = smoothstep(phase, 0.15, 0.3) * (1 - smoothstep(phase, 0.6, 0.9));
      return { eyeClose: Math.max(blink, open), mouthOpen: gape * 0.95, tiltDeg: -3 * tip, smile: 0 };
    }
    case 'idle':
    default:
      return { eyeClose: blink, mouthOpen: mouth, tiltDeg: 0, smile: 0 };
  }
}

/**
 * Displace one mesh vertex (normalised 0 … 1 photo coordinates) by the
 * warp. Local deformations run first in face coordinates, then the
 * whole mesh rotates about the face centre for the head tilt. The
 * identity warp returns the vertex unchanged. Pure — the unit tests
 * move vertices above / below each eye and lip and check they travel
 * toward or away from the anchor line.
 */
export function warpVertex(x: number, y: number, warp: FaceWarp): { x: number; y: number } {
  const a = FACE_ANCHORS;
  let nx = x;
  let ny = y;
  if (warp.eyeClose > 0) {
    // Eyes close: the upper lid slides DOWN over the eye (and the
    // lower lid rises slightly to meet it), so the photographed eye
    // itself shuts — lid skin covers the iris. A collapse toward the
    // eye line alone does NOT shut the eye: the vertex on the line
    // never moves, so the iris stays visible as a slit and a blink
    // reads as squinting, not shutting. The lid translation is what
    // makes a blink read at 64 px, where the eye is only a few pixels
    // tall. The brow above dips only slightly (the field falls off
    // fast upward).
    for (const cx of [a.eyeLeftX, a.eyeRightX]) {
      const dx = (nx - cx) / 0.09;
      const upper = Math.exp(-(dx * dx + Math.pow((ny - a.eyeY) / 0.05, 2)));
      const lower = Math.exp(-(dx * dx + Math.pow((ny - (a.eyeY + 0.03)) / 0.05, 2)));
      ny += warp.eyeClose * (0.035 * upper - 0.012 * lower);
    }
  }
  if (warp.mouthOpen > 0) {
    // Mouth opens: the lips are pushed apart vertically (and the mouth
    // widens slightly), so the photographed mouth itself opens — the
    // dark lip line stretches into the opening instead of a shape
    // being pasted over it. Strong enough to read at 64 px: at full
    // open the lip band is about twice its resting height.
    const dx = (nx - a.mouthX) / 0.12;
    const dy = (ny - a.mouthY) / 0.07;
    const falloff = Math.exp(-(dx * dx + dy * dy));
    ny = a.mouthY + (ny - a.mouthY) * (1 + warp.mouthOpen * 1.5 * falloff);
    nx = a.mouthX + (nx - a.mouthX) * (1 + warp.mouthOpen * 0.3 * falloff);
  }
  if (warp.smile > 0) {
    // Smile: the mouth corners lift while the centre stays put.
    const dx = (nx - a.mouthX) / 0.09;
    const dy = (ny - a.mouthY) / 0.04;
    const falloff = Math.exp(-(dx * dx + dy * dy));
    const corner = Math.min(1, Math.abs(nx - a.mouthX) / 0.05);
    ny -= warp.smile * 0.018 * falloff * corner;
  }
  if (warp.tiltDeg !== 0) {
    const rad = (warp.tiltDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = nx - 0.5;
    const cy = ny - 0.5;
    nx = 0.5 + cx * cos - cy * sin;
    ny = 0.5 + cx * sin + cy * cos;
  }
  return { x: nx, y: ny };
}

// ---------------------------------------------------------------------------
// Streamed-token lip-sync (v0.2.41): the mouth also moves during a TEXT
// chat, while the reply streams — not only when TTS audio plays. Each
// arriving reply token opens the mouth by an amount read from the
// token itself (its vowel / syllable density: a vowel-heavy token
// opens wider than a punctuation-only one), and the mouth closes
// gently between tokens. The Avatar subscribes to the same
// `agent:token` events ChatView renders from, so no ChatView change
// is needed — the token IS the reply, not a timer pretending to be it.
// ---------------------------------------------------------------------------

/** Rough syllable count of one streamed token: Latin vowel letters
 *  plus one per CJK character (each is one spoken syllable). */
export function countTokenSyllables(token: string): number {
  const vowels = (token.match(/[aeiouAEIOU]/g) || []).length;
  const cjk = (token.match(/[\u4e00-\u9fff]/g) || []).length;
  return vowels + cjk;
}

/**
 * Mouth-openness target (0 … 1) for one streamed token, from the token
 * itself: punctuation-only tokens barely part the lips, vowel-heavy
 * tokens open wider. Pure.
 */
export function mouthTargetFromToken(token: string): number {
  if (!token) return 0;
  const letters = token.replace(/[^A-Za-z\u4e00-\u9fff]/g, '').length;
  if (letters === 0) return 0.15;
  const ratio = countTokenSyllables(token) / letters;
  return Math.min(1, Math.max(0, 0.25 + ratio * 1.1));
}

/**
 * How long one token holds the mouth open (ms): a base hold plus a
 * little per syllable, so long tokens keep the mouth open longer than
 * short ones and the rhythm follows the reply text.
 */
export function tokenHoldMs(token: string): number {
  return 120 + 20 * Math.min(10, countTokenSyllables(token));
}

/**
 * Mouth openness after one streamed token arrives, smoothed against
 * the previous openness (same attack / release as the TTS path, so
 * the two never move differently). Pass an empty token for a silent
 * frame to let the mouth close gently. Pure.
 */
export function mouthOpenFromToken(token: string, prev: number): number {
  return smoothMouthLevel(token ? mouthTargetFromToken(token) : 0, prev);
}
