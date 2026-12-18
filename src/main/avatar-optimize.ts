// Automatic avatar optimization: large pictures are resized/recompressed
// in the background so the user never has to shrink a file by hand.
// Animated GIFs keep their animation (frame sampling + resize + palette
// quantization via the mature MIT libraries omggif and gifenc); static
// pictures are resized with @napi-rs/canvas. English only.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Stored avatars are shown small; keep the stored file at most this big. */
export const AVATAR_STORED_MAX_BYTES = 2 * 1024 * 1024;

export interface OptimizedAvatar {
  bytes: Buffer;
  mimeType: string;
  optimized: boolean;
}

interface GifFrameInfo {
  x: number; y: number; width: number; height: number;
  delay: number; disposal: number;
}

/** Downscale an RGBA frame (box-average) to the target size. */
function resizeRgba(src: Uint8ClampedArray, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  if (dw === sw && dh === sh) return src;
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor((y * sh) / dh);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * sh) / dh));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor((x * sw) / dw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * sw) / dw));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * sw + xx) * 4;
          r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3]; n++;
        }
      }
      const o = (y * dw + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return out;
}

/** Re-encode an animated GIF smaller: sample frames, resize, quantize.
 *  Returns null when the GIF cannot be decoded (caller keeps original). */
export function optimizeGif(bytes: Buffer, maxBytes = AVATAR_STORED_MAX_BYTES): Buffer | null {
  try {
    const { GifReader } = require('omggif');
    const { GIFEncoder, quantize, applyPalette } = require('gifenc');
    const reader = new GifReader(new Uint8Array(bytes));
    const width: number = reader.width;
    const height: number = reader.height;
    const frameCount: number = reader.numFrames();
    if (!width || !height || frameCount < 1) return null;
    // Composite every frame onto a full-size canvas (honoring disposal
    // well enough for an avatar), keeping delays.
    const frames: { rgba: Uint8ClampedArray; delay: number }[] = [];
    const canvas = new Uint8ClampedArray(width * height * 4);
    let previous: Uint8ClampedArray | null = null;
    for (let f = 0; f < frameCount; f++) {
      const info: GifFrameInfo = reader.frameInfo(f);
      if (info.disposal === 3) previous = new Uint8ClampedArray(canvas);
      reader.decodeAndBlitFrameRGBA(f, canvas);
      frames.push({ rgba: new Uint8ClampedArray(canvas), delay: Math.max(20, (info.delay || 10) * 10) });
      if (info.disposal === 2) {
        for (let y = info.y; y < info.y + info.height; y++) {
          canvas.fill(0, (y * width + info.x) * 4, (y * width + info.x + info.width) * 4);
        }
      } else if (info.disposal === 3 && previous) {
        canvas.set(previous);
      }
    }
    // Try progressively smaller encodings until one fits the budget.
    for (const maxDim of [256, 192, 160, 128, 96, 64]) {
      for (const maxFrames of [48, 32, 24, 16]) {
        for (const colors of [256, 128, 64]) {
          const scale = Math.min(1, maxDim / Math.max(width, height));
          const dw = Math.max(1, Math.round(width * scale));
          const dh = Math.max(1, Math.round(height * scale));
          const step = Math.max(1, Math.ceil(frames.length / maxFrames));
          const picked = frames.filter((_, i) => i % step === 0);
          const gif = GIFEncoder();
          for (const frame of picked) {
            const rgba = resizeRgba(frame.rgba, width, height, dw, dh);
            const palette = quantize(rgba, colors);
            const index = applyPalette(rgba, palette);
            gif.writeFrame(index, dw, dh, { palette, delay: frame.delay * step });
          }
          gif.finish();
          const out = Buffer.from(gif.bytes());
          if (out.length <= maxBytes) return out;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Resize a static picture with @napi-rs/canvas. Returns null on failure. */
async function optimizeStatic(bytes: Buffer, mimeType: string): Promise<OptimizedAvatar | null> {
  try {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const image = await loadImage(bytes);
    for (const maxDim of [512, 384, 256]) {
      const scale = Math.min(1, maxDim / Math.max(image.width, image.height));
      const dw = Math.max(1, Math.round(image.width * scale));
      const dh = Math.max(1, Math.round(image.height * scale));
      const canvas = createCanvas(dw, dh);
      canvas.getContext('2d').drawImage(image, 0, 0, dw, dh);
      const png = canvas.toBuffer('image/png');
      if (png.length <= AVATAR_STORED_MAX_BYTES) {
        return { bytes: Buffer.from(png), mimeType: 'image/png', optimized: true };
      }
      const jpeg = canvas.toBuffer('image/jpeg', 85);
      if (jpeg.length <= AVATAR_STORED_MAX_BYTES) {
        return { bytes: Buffer.from(jpeg), mimeType: 'image/jpeg', optimized: true };
      }
    }
    void mimeType;
    return null;
  } catch {
    return null;
  }
}

/** Optimize an avatar upload for storage. Small files pass through
 *  untouched; large ones are shrunk automatically. Throws a plain
 *  message only when even optimization cannot make it fit. */
export async function optimizeAvatar(bytes: Buffer, mimeType: string): Promise<OptimizedAvatar> {
  if (bytes.length <= AVATAR_STORED_MAX_BYTES) {
    return { bytes, mimeType, optimized: false };
  }
  if (mimeType === 'image/gif') {
    const optimized = optimizeGif(bytes);
    if (optimized) return { bytes: optimized, mimeType, optimized: true };
    throw new Error('That GIF could not be shrunk automatically — pick a different GIF picture.');
  }
  const optimized = await optimizeStatic(bytes, mimeType);
  if (optimized) return optimized;
  throw new Error('That picture could not be shrunk automatically — pick a different image.');
}
