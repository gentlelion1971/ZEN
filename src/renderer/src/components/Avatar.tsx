// Assistant avatar (v0.2.23, living face v0.2.36, mesh warp v0.2.41):
// a round portrait shown ONCE, in the sidebar header. Shows the user's
// custom picture when one is set (a data URL from avatar:get), otherwise
// the built-in default — a generated friendly teal robot buddy with
// glowing eyes and an antenna (not a real person's photo, and
// deliberately unlike the old fluffy white character), bundled with the
// app so it never needs a remote image. If the bundled picture fails to
// load for any reason, the drawn mark below shows instead.
//
// v0.2.41 — the face moves the way the user asked: the PHOTO ITSELF
// deforms, Live2D-style. The photo is drawn onto a <canvas> subdivided
// into a triangle grid, and the vertices near the eye / mouth anchors
// are displaced every frame (eyes close, mouth opens, head tilts, the
// greeting smile lifts the mouth corners) — the deformation is part of
// the face, never a shape pasted on top of it. The v0.2.36 eyelid and
// mouth overlays are gone: the user rejected them as fake ("it is fake
// using image overlapping, you should do the animation style
// movement"). The idle bounce is gone too — the avatar sits still when
// nothing is happening. The mouth is driven two ways: by the REAL TTS
// audio amplitude (ChatView's speech driver, via mouthLevelRef) AND by
// the STREAMING REPLY TOKENS during a text chat (this component
// subscribes to the same agent:token events ChatView renders from, so
// the mouth visibly moves while a text reply streams, with no TTS at
// all). The robot keeps CSS-only expressions (it never had overlays and
// a warped mouth on a robot would look broken). Click the avatar to see
// it large: the same warped face at 280 px. Honest limit: fully
// offline, no video model — this is photo deformation, not video.
// All animation is canvas / CSS, CPU-only — no video, no network, no
// GPU load while the chat model is using the GPU.
// All code, comments, log messages and docs in this project are English only.

import React, { useEffect, useRef, useState } from 'react';
import defaultAvatarUrl from '../assets/default-avatar.png';
import {
  AVATAR_ACTIVITY_LABELS,
  WARP_GRID_SEGMENTS,
  computeFaceWarp,
  isAnimatedAvatar,
  isPhotoAvatar,
  mouthTargetFromToken,
  smoothMouthLevel,
  tokenHoldMs,
  warpVertex,
} from './avatar-state';

export type { AvatarActivity } from './avatar-state';
import type { AvatarActivity, FaceWarp } from './avatar-state';

/** The built-in default avatar: a friendly assistant mark on a blue→violet
 *  gradient. Drawn as SVG so it stays crisp at any size. */
export function DefaultAvatarMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="ZEN">
      <defs>
        <linearGradient id="ob-avatar-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#7c3aed" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#ob-avatar-grad)" />
      {/* Speech bubble */}
      <path
        d="M32 14c-9.9 0-18 7.2-18 16.1 0 5.4 3 10 7.6 13.1L19 52l9.5-4.9c1.1.2 2.3.3 3.5.3 9.9 0 18-7.2 18-16.1S41.9 14 32 14z"
        fill="#ffffff"
      />
      {/* Two eyes + smile inside the bubble */}
      <circle cx="25.5" cy="29" r="2.6" fill="#2563eb" />
      <circle cx="38.5" cy="29" r="2.6" fill="#2563eb" />
      <path d="M26 35.5c2 2.4 4 3.6 6 3.6s4-1.2 6-3.6" fill="none" stroke="#2563eb" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

/** Shared token-driven mouth state, written by the token subscription
 *  in Avatar (one place) and read by every face's animation frame:
 *  the openness target of the latest streamed token, when it arrived,
 *  and how long it holds the mouth open. The smoothed level itself
 *  lives per face, so the sidebar and the expanded face never fight
 *  over one number. */
export interface TokenMouthState {
  target: number;
  atMs: number;
  holdMs: number;
}

/** Draw one textured triangle: the source triangle of the photo mapped
 *  onto the displaced destination triangle. The clip runs in device
 *  coordinates (identity transform) and the image is drawn through the
 *  affine map from the source triangle to the destination one. */
function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  size: number,
  s0: { x: number; y: number },
  s1: { x: number; y: number },
  s2: { x: number; y: number },
  d0: { x: number; y: number },
  d1: { x: number; y: number },
  d2: { x: number; y: number },
): void {
  const e1x = s1.x - s0.x;
  const e1y = s1.y - s0.y;
  const e2x = s2.x - s0.x;
  const e2y = s2.y - s0.y;
  const det = e1x * e2y - e1y * e2x;
  if (Math.abs(det) < 1e-6) return;
  const f1x = d1.x - d0.x;
  const f1y = d1.y - d0.y;
  const f2x = d2.x - d0.x;
  const f2y = d2.y - d0.y;
  // Affine map M with M * e1 = f1 and M * e2 = f2 (M = [f1 f2] * [e1 e2]^-1).
  const a = (f1x * e2y - f2x * e1y) / det;
  const b = (f1y * e2y - f2y * e1y) / det;
  const c = (f2x * e1x - f1x * e2x) / det;
  const d = (f2y * e1x - f1y * e2x) / det;
  const e = d0.x - (a * s0.x + c * s0.y);
  const f = d0.y - (b * s0.x + d * s0.y);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(d0.x, d0.y);
  ctx.lineTo(d1.x, d1.y);
  ctx.lineTo(d2.x, d2.y);
  ctx.closePath();
  ctx.clip();
  ctx.setTransform(a, b, c, d, e, f);
  ctx.drawImage(img, 0, 0, size, size);
  ctx.restore();
}

/** Draw the photo onto the canvas with the warp applied: a triangle
 *  grid over the photo, each vertex displaced by warpVertex(), each
 *  cell drawn as two textured triangles. */
function drawWarpedFace(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  size: number,
  warp: FaceWarp,
): void {
  const n = WARP_GRID_SEGMENTS;
  // Displaced destination grid, in canvas pixels.
  const dest: { x: number; y: number }[][] = [];
  for (let j = 0; j <= n; j++) {
    const row: { x: number; y: number }[] = [];
    for (let i = 0; i <= n; i++) {
      const p = warpVertex(i / n, j / n, warp);
      row.push({ x: p.x * size, y: p.y * size });
    }
    dest.push(row);
  }
  ctx.clearRect(0, 0, size, size);
  // Base layer: the photo undisplaced. Triangle edges are
  // anti-aliased, so without this the hairline gaps between triangles
  // would show the transparent canvas as a visible wireframe lattice
  // over the whole face. A gap now reveals the identical undisplaced
  // photo underneath instead — invisible at rest, a sub-pixel
  // difference while warped.
  ctx.drawImage(img, 0, 0, size, size);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const s00 = { x: (i / n) * size, y: (j / n) * size };
      const s10 = { x: ((i + 1) / n) * size, y: (j / n) * size };
      const s01 = { x: (i / n) * size, y: ((j + 1) / n) * size };
      const s11 = { x: ((i + 1) / n) * size, y: ((j + 1) / n) * size };
      const d00 = dest[j][i];
      const d10 = dest[j][i + 1];
      const d01 = dest[j + 1][i];
      const d11 = dest[j + 1][i + 1];
      drawTexturedTriangle(ctx, img, size, s00, s10, s11, d00, d10, d11);
      drawTexturedTriangle(ctx, img, size, s00, s11, s01, d00, d11, d01);
    }
  }
}

/**
 * One living face: the warped photo on a canvas, or the robot image
 * with CSS expressions. Used twice — small in the sidebar and large
 * in the expanded view — so both always show the same state. The warp
 * is recomputed every animation frame from the activity, the combined
 * mouth level (TTS amplitude OR streamed tokens, whichever is louder)
 * and the clock; the canvas is only redrawn when the quantised warp
 * actually changed, so an idle face costs almost no CPU between
 * blinks. The current warp is also written to data attributes on the
 * canvas (eye close / mouth open / tilt / smile) so the preview
 * harness can assert the deformation without reading pixels.
 */
function AvatarFace({
  src,
  size,
  activity,
  mouthLevelRef,
  tokenMouthRef,
  isPhoto,
  onImageError,
}: {
  src: string | null;
  size: number;
  activity: AvatarActivity;
  mouthLevelRef?: { current: number };
  tokenMouthRef?: { current: TokenMouthState };
  isPhoto: boolean;
  onImageError: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  /** The photo failed to load — fall back to the drawn mark. */
  const [photoFailed, setPhotoFailed] = useState(false);
  /** Bumps when the photo finishes loading, so the frame loop draws it. */
  const [imgReady, setImgReady] = useState(0);
  const activityStartRef = useRef(performance.now());
  const lastActivityRef = useRef(activity);
  const tokenLevelRef = useRef(0);
  const lastWarpRef = useRef('');

  useEffect(() => {
    setPhotoFailed(false);
    imgRef.current = null;
    if (!isPhoto || !src) return;
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setImgReady((v) => v + 1);
    };
    img.onerror = () => {
      // A custom photo that cannot be decoded shows the drawn mark;
      // the bundled robot image failing is reported up instead.
      if (src === defaultAvatarUrl) onImageError();
      else setPhotoFailed(true);
    };
    img.src = src;
    if (img.complete && img.naturalWidth > 0) {
      imgRef.current = img;
      setImgReady((v) => v + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, isPhoto]);

  useEffect(() => {
    if (!isPhoto) return;
    let raf = 0;
    const tick = () => {
      const now = performance.now();
      if (lastActivityRef.current !== activity) {
        lastActivityRef.current = activity;
        activityStartRef.current = now;
        // A yawn's envelope runs from its start; any other activity
        // change resets the nod clock the same way.
        tokenLevelRef.current = 0;
      }
      const canvas = canvasRef.current;
      const img = imgRef.current;
      if (canvas && img) {
        // Token-driven mouth: the latest token holds the mouth open
        // for its hold time, then it closes gently. The TTS level
        // (real audio amplitude) wins whenever it is louder — the two
        // never fight, the louder one is the mouth.
        const token = tokenMouthRef?.current;
        const tokenTarget = token && now - token.atMs < token.holdMs ? token.target : 0;
        tokenLevelRef.current = smoothMouthLevel(tokenTarget, tokenLevelRef.current);
        const mouth = Math.max(mouthLevelRef?.current ?? 0, tokenLevelRef.current);
        const warp = computeFaceWarp({
          activity,
          mouthLevel: mouth,
          nowMs: now,
          activityStartMs: activityStartRef.current,
        });
        const q = (v: number) => Math.round(v * 100) / 100;
        const key = `${q(warp.eyeClose)},${q(warp.mouthOpen)},${q(warp.tiltDeg)},${q(warp.smile)}`;
        canvas.setAttribute('data-eye-close', String(q(warp.eyeClose)));
        canvas.setAttribute('data-mouth-open', String(q(warp.mouthOpen)));
        canvas.setAttribute('data-tilt', String(q(warp.tiltDeg)));
        canvas.setAttribute('data-smile', String(q(warp.smile)));
        if (key !== lastWarpRef.current) {
          lastWarpRef.current = key;
          const ctx = canvas.getContext('2d');
          if (ctx) drawWarpedFace(ctx, img, size, warp);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPhoto, activity, mouthLevelRef, tokenMouthRef, size, imgReady]);

  const radius = Math.round(size / 2);
  return (
    <span className={`avatar-face avatar-face--${activity}`} style={{ width: size, height: size, borderRadius: radius }}>
      {isPhoto && isAnimatedAvatar(src) ? (
        // Animated GIF: plain <img> so every frame plays; the canvas
        // mesh warp would freeze it. Falls back to the mark on error.
        photoFailed || !src ? (
          <DefaultAvatarMark size={size} />
        ) : (
          <img
            src={src}
            alt=""
            width={size}
            height={size}
            data-animated-avatar="gif"
            onError={() => setPhotoFailed(true)}
            style={{ borderRadius: radius, objectFit: 'cover', display: 'block', width: size, height: size }}
          />
        )
      ) : isPhoto ? (
        photoFailed || !src ? (
          <DefaultAvatarMark size={size} />
        ) : (
          <canvas
            ref={canvasRef}
            width={size}
            height={size}
            role="img"
            aria-label="ZEN"
            data-eye-close="0"
            data-mouth-open="0"
            data-tilt="0"
            data-smile="0"
            style={{ borderRadius: radius, display: 'block', width: size, height: size }}
          />
        )
      ) : src ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          onError={onImageError}
          style={{ borderRadius: radius, objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <DefaultAvatarMark size={size} />
      )}
    </span>
  );
}

export default function Avatar({
  imageUrl,
  size,
  activity = 'idle',
  mouthLevelRef,
}: {
  imageUrl: string | null;
  size: number;
  activity?: AvatarActivity;
  /** Shared mouth level (0 closed … 1 wide open), written by the speech
   *  amplitude driver. A ref, not state, so lip-sync never re-renders. */
  mouthLevelRef?: { current: number };
}) {
  const radius = Math.round(size / 2);
  /** The bundled portrait failed to load — fall back to the drawn mark. */
  const [defaultFailed, setDefaultFailed] = useState(false);
  /** Click the avatar to see the living face large. */
  const [expanded, setExpanded] = useState(false);
  const src = imageUrl ?? (defaultFailed ? null : defaultAvatarUrl);
  const photo = isPhotoAvatar(imageUrl);
  /** Streamed-token mouth state (v0.2.41): the Avatar itself listens
   *  to the same agent:token events ChatView renders the reply from,
   *  so the mouth moves while a TEXT reply streams — no ChatView change
   *  and no TTS needed. Each token sets its target from its own vowel
   *  density; the per-face frame loop smooths and decays it. */
  const tokenMouthRef = useRef<TokenMouthState>({ target: 0, atMs: 0, holdMs: 0 });
  useEffect(() => {
    const agent = (window as unknown as { agent?: { agent?: { onToken?: (cb: (chatId: string, token: string) => void) => () => void } } }).agent;
    const onToken = agent?.agent?.onToken;
    if (!onToken) return;
    const off = onToken((_chatId, token) => {
      tokenMouthRef.current = {
        target: mouthTargetFromToken(token),
        atMs: performance.now(),
        holdMs: tokenHoldMs(token),
      };
    });
    return off;
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);
  const handleImageError = () => {
    if (!imageUrl) setDefaultFailed(true);
  };
  return (
    <>
      <button
        type="button"
        className="avatar-btn"
        onClick={() => setExpanded(true)}
        aria-label="Show avatar larger"
        title="Show avatar larger"
      >
        <span
          className={`avatar avatar--${activity} ${photo ? 'avatar--photo' : 'avatar--robot'}`}
          style={{ width: size, height: size, borderRadius: radius }}
          role="img"
          aria-label="ZEN"
        >
          <AvatarFace
            src={src}
            size={size}
            activity={activity}
            mouthLevelRef={mouthLevelRef}
            tokenMouthRef={tokenMouthRef}
            isPhoto={photo}
            onImageError={handleImageError}
          />
        </span>
      </button>
      {expanded && (
        <div className="avatar-expanded-backdrop" onClick={() => setExpanded(false)}>
          <div
            className="avatar-expanded"
            role="dialog"
            aria-label={`ZEN avatar — ${AVATAR_ACTIVITY_LABELS[activity]}`}
            onClick={(e) => e.stopPropagation()}
          >
            <AvatarFace
              src={src}
              size={280}
              activity={activity}
              mouthLevelRef={mouthLevelRef}
              tokenMouthRef={tokenMouthRef}
              isPhoto={photo}
              onImageError={handleImageError}
            />
            <div className="avatar-expanded-label">{AVATAR_ACTIVITY_LABELS[activity]}</div>
            <div className="avatar-expanded-hint">Click anywhere to close</div>
            <button type="button" className="avatar-expanded-close" onClick={() => setExpanded(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}
