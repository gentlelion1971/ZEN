// Assistant avatar: a custom picture the user picks in Settings, stored
// as a single file under the app data dir. The renderer never touches the
// file directly — it asks the main process for a data URL (avatar:get) and
// sends a new picture as base64 (avatar:set). No remote images, no user
// photos are used without the user picking one.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from './store.js';
import { optimizeAvatar } from './avatar-optimize.js';

export { AVATAR_STORED_MAX_BYTES } from './avatar-optimize.js';

/** Image types the avatar picker accepts. */
export const AVATAR_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
/** Largest avatar upload accepted before automatic optimization.
 *  Bigger pictures are resized/recompressed in the background (animated
 *  GIFs keep their animation); only truly huge files are refused. */
export const AVATAR_MAX_BYTES = 25 * 1024 * 1024;

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** Pure validation for an avatar upload. Returns an error message, or null
 *  when the upload is fine. Kept pure so unit tests can cover it without
 *  touching the filesystem. */
export function validateAvatarUpload(mimeType: string, byteLength: number): string | null {
  if (!(AVATAR_MIME_TYPES as readonly string[]).includes(mimeType)) {
    return `That file is a ${mimeType || 'unknown type'} — pick a PNG, JPG, WebP or GIF image.`;
  }
  if (!Number.isFinite(byteLength) || byteLength <= 0) {
    return 'That file looks empty — pick a different image.';
  }
  if (byteLength > AVATAR_MAX_BYTES) {
    return `That image is ${(byteLength / 1024 / 1024).toFixed(1)} MB — pick one under 25 MB (large pictures are shrunk automatically).`;
  }
  return null;
}

/** True when the bytes really are the declared image type (magic bytes),
 *  so a mislabeled file is rejected with a clear message instead of being
 *  stored and silently failing to render. Animated GIFs pass through
 *  untouched — the stored file keeps every frame. */
export function avatarBytesMatchType(mimeType: string, bytes: Buffer): boolean {
  switch (mimeType) {
    case 'image/gif':
      return bytes.length >= 6 && (bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a');
    case 'image/png':
      return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/jpeg':
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/webp':
      return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    default:
      return false;
  }
}

/** File name for a stored avatar of the given MIME type. */
export function avatarFileName(mimeType: string): string {
  return `avatar.${MIME_EXTENSIONS[mimeType] ?? 'png'}`;
}

/** Absolute path of the stored avatar file, if one is set. Any of the
 *  supported extensions counts — the file is stored under a single name
 *  per type, so at most one avatar file exists at a time. */
export function avatarFilePath(dataDir: string): string | null {
  for (const ext of ['gif', 'png', 'jpg', 'webp']) {
    const candidate = path.join(dataDir, `avatar.${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Data URL of the stored avatar, or null when the user has not set one
 *  (the UI then shows the built-in default avatar). */
export function getAvatarDataUrl(): string | null {
  const file = avatarFilePath(getDataDir());
  if (!file) return null;
  try {
    const ext = path.extname(file).slice(1);
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  } catch {
    return null;
  }
}

/** Store a new avatar picture (base64 bytes + MIME type) and return its
 *  data URL. Replaces any previously stored avatar. Throws a plain-language
 *  error when the upload is invalid. */
export async function setAvatar(base64: string, mimeType: string): Promise<string> {
  const uploaded = Buffer.from(base64, 'base64');
  const problem = validateAvatarUpload(mimeType, uploaded.length);
  if (problem) throw new Error(problem);
  if (!avatarBytesMatchType(mimeType, uploaded)) {
    throw new Error('That file does not look like a real image of its type — pick a PNG, JPG, WebP or GIF picture.');
  }
  // Large pictures (e.g. a 4.6 MB animated GIF) are optimized
  // automatically — no manual shrinking by the user.
  const { bytes, mimeType: storedMime } = await optimizeAvatar(uploaded, mimeType);
  mimeType = storedMime;
  const dir = getDataDir();
  const target = path.join(dir, avatarFileName(mimeType));
  // Write the new picture first, then remove any avatar stored under a
  // different extension, so a failed write never loses the old avatar
  // and a stale file can never shadow the new one after a restart.
  fs.writeFileSync(target, bytes);
  for (const ext of Object.values(MIME_EXTENSIONS)) {
    const stale = path.join(dir, `avatar.${ext}`);
    if (stale !== target) {
      try { fs.unlinkSync(stale); } catch { /* already gone */ }
    }
  }
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}

/** Remove the stored avatar (if any). The UI falls back to the default. */
export function clearAvatar(): void {
  const dir = getDataDir();
  for (const ext of Object.values(MIME_EXTENSIONS)) {
    try {
      fs.unlinkSync(path.join(dir, `avatar.${ext}`));
    } catch {
      // Already gone (or locked) — the fallback avatar shows either way.
    }
  }
}
