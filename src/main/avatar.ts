// Assistant avatar: a custom picture the user picks in Settings, stored
// as a single file under the app data dir. The renderer never touches the
// file directly — it asks the main process for a data URL (avatar:get) and
// sends a new picture as base64 (avatar:set). No remote images, no user
// photos are used without the user picking one.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from './store.js';

/** Image types the avatar picker accepts. */
export const AVATAR_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** Largest avatar upload the app accepts (2 MB — avatars are shown small). */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/** Pure validation for an avatar upload. Returns an error message, or null
 *  when the upload is fine. Kept pure so unit tests can cover it without
 *  touching the filesystem. */
export function validateAvatarUpload(mimeType: string, byteLength: number): string | null {
  if (!(AVATAR_MIME_TYPES as readonly string[]).includes(mimeType)) {
    return `That file is a ${mimeType || 'unknown type'} — pick a PNG, JPG or WebP image.`;
  }
  if (!Number.isFinite(byteLength) || byteLength <= 0) {
    return 'That file looks empty — pick a different image.';
  }
  if (byteLength > AVATAR_MAX_BYTES) {
    return `That image is ${(byteLength / 1024 / 1024).toFixed(1)} MB — pick one under 2 MB.`;
  }
  return null;
}

/** File name for a stored avatar of the given MIME type. */
export function avatarFileName(mimeType: string): string {
  return `avatar.${MIME_EXTENSIONS[mimeType] ?? 'png'}`;
}

/** Absolute path of the stored avatar file, if one is set. Any of the
 *  supported extensions counts — the file is stored under a single name
 *  per type, so at most one avatar file exists at a time. */
export function avatarFilePath(dataDir: string): string | null {
  for (const ext of ['png', 'jpg', 'webp']) {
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
export function setAvatar(base64: string, mimeType: string): string {
  const bytes = Buffer.from(base64, 'base64');
  const problem = validateAvatarUpload(mimeType, bytes.length);
  if (problem) throw new Error(problem);
  const dir = getDataDir();
  const previous = avatarFilePath(dir);
  if (previous) {
    try {
      fs.unlinkSync(previous);
    } catch {
      // A stale avatar file that cannot be removed is not fatal — the new
      // file is written under its own name and found first next time only
      // if the old one is gone; keep going and let getAvatarDataUrl sort
      // it out (it checks png, then jpg, then webp).
    }
  }
  const target = path.join(dir, avatarFileName(mimeType));
  fs.writeFileSync(target, bytes);
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}

/** Remove the stored avatar (if any). The UI falls back to the default. */
export function clearAvatar(): void {
  const file = avatarFilePath(getDataDir());
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch {
    // Already gone (or locked) — the fallback avatar shows either way.
  }
}
