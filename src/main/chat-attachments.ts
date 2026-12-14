import {createHash} from 'node:crypto';
// Chat message attachments: photos and files sent with a user message.
//
// When the user takes a camera photo or uploads a document, the picture /
// file itself is saved with the message — not just the description text —
// so scrolling back through history still shows what the question was
// about. Files live under the app data dir in `chat-attachments/` (one
// folder per message), referenced by a data-dir-relative path; base64
// blobs are never stored in the database. This folder is deliberately
// separate from the email `attachments/` folder, whose 60-day retention
// cleanup would otherwise delete chat history pictures.
//
// The ORIGINAL file is always stored as-is. For images the renderer also
// sends a small derived thumbnail (max ~480 px, JPEG): the bubble shows
// the thumbnail, and clicking it opens the full original in an in-app
// viewer. Documents open in-app where the app can render them (plain
// text), otherwise with the system's default application.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import { safeFilename } from './tools/attachments.js';

/** One file attached to a message. Persisted as JSON in the messages table. */
export interface MessageAttachment {
  kind: 'image' | 'file';
  filename: string;
  mimeType: string;
  /** File size in bytes (of the original file). */
  size: number;
  sha256?: string;
  attachmentId?: string;
  draftId?: string;
  /** Path of the ORIGINAL file, relative to the app data dir,
   *  e.g. chat-attachments/<messageId>/photo.jpg. */
  storedPath: string;
  /** Path of the derived thumbnail (images only), relative to the app
   *  data dir. The bubble shows this; clicking opens the original. */
  thumbnailPath?: string;
  /** A file ZEN itself created this turn (v0.2.23): `storedPath`
   *  is then the ABSOLUTE path in the "ZEN Files" folder, not a
   *  path relative to the app data dir, and the chat opens it through
   *  the output-file IPC (which checks the output folder), never
   *  through the chat-attachments path confinement. */
  createdFile?: boolean;
}

/** A file the renderer is sending with a message (base64, not yet stored). */
export interface NewAttachmentInput {
  draftId?: string;
  filename: string;
  mimeType: string;
  /** The ORIGINAL file bytes (never downscaled). */
  base64: string;
  /** Derived thumbnail bytes (images only), JPEG, max ~480 px. */
  thumbnailBase64?: string;
}

/** Top-level folder for chat attachments, under the app data dir. */
export const CHAT_ATTACHMENTS_DIR = 'chat-attachments';
/** Largest single attachment accepted (same cap as the upload flow). */
export const CHAT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/** Longest side, in pixels, of the derived thumbnail (enforced by the renderer). */
export const CHAT_ATTACHMENT_THUMBNAIL_PX = 480;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);

/** Image (thumbnail) or generic file card, from MIME type or extension. */
export function attachmentKind(filename: string, mimeType: string): 'image' | 'file' {
  if (mimeType.toLowerCase().startsWith('image/')) return 'image';
  return IMAGE_EXTS.has(path.extname(filename).toLowerCase()) ? 'image' : 'file';
}

/** Absolute folder holding one message's attachments. */
export function chatAttachmentsDir(dataDir: string, messageId: string): string {
  return path.join(dataDir, CHAT_ATTACHMENTS_DIR, messageId);
}

/**
 * Resolve a stored (data-dir-relative) path to an absolute file, or null
 * when the path escapes the chat-attachments dir — a stored path is never
 * trusted blindly.
 */
export function resolveChatAttachmentPath(dataDir: string, storedPath: string): string | null {
  const base = path.resolve(dataDir, CHAT_ATTACHMENTS_DIR);
  // Stored paths are relative to the DATA DIR (they already start with
  // chat-attachments/...), so resolve against dataDir, then check the
  // result still sits inside the attachments dir.
  const resolved = path.resolve(dataDir, storedPath);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

/**
 * Store one attachment: the ORIGINAL file as-is under its message's
 * folder, plus the derived thumbnail for images. Returns the persisted
 * record (data-dir-relative paths). Throws on empty or oversized input.
 */
export function attachmentId(a: Pick<MessageAttachment,'storedPath'|'attachmentId'>):string { return a.attachmentId || 'att-'+createHash('sha256').update(a.storedPath).digest('hex').slice(0,24); }

export function saveChatAttachment(
  dataDir: string,
  messageId: string,
  input: NewAttachmentInput,
): MessageAttachment {
  const buffer = Buffer.from(input.base64, 'base64');
  if (buffer.length === 0) throw new Error('Attachment is empty.');
  if (buffer.length > CHAT_ATTACHMENT_MAX_BYTES) {
    throw new Error('Attachment is larger than the 25 MB cap.');
  }
  const dir = chatAttachmentsDir(dataDir, messageId);
  fs.mkdirSync(dir, { recursive: true });
  const safe = safeFilename(input.filename || 'attachment');
  const stored = writeUniqueFile(dir, safe, buffer);
  const kind = attachmentKind(input.filename, input.mimeType);
  const record: MessageAttachment = {
    kind,
    filename: safe,
    mimeType: input.mimeType || 'application/octet-stream',
    size: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    storedPath: path.relative(dataDir, stored).split(path.sep).join('/'),
  };
  // Correlation only. Storage and selection always use the main process ID.
  if(typeof input.draftId==="string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.draftId))record.draftId=input.draftId;
  record.attachmentId = attachmentId(record);
  // The thumbnail is a second, smaller file next to the original. The
  // bubble shows it; the original is what opens on click.
  if (kind === 'image' && input.thumbnailBase64) {
    const thumbBuffer = Buffer.from(input.thumbnailBase64, 'base64');
    if (thumbBuffer.length > 0) {
      const ext = path.extname(safe);
      const stem = safe.slice(0, safe.length - ext.length);
      const thumbName = `thumb-${stem || 'photo'}.jpg`;
      const thumbPath = writeUniqueFile(dir, thumbName, thumbBuffer);
      record.thumbnailPath = path.relative(dataDir, thumbPath).split(path.sep).join('/');
    }
  }
  return record;
}

/** Copy a file ZEN itself created (e.g. a generated picture saved
 *  in ZEN Files) into one message's attachments folder, so the
 *  chat can show it inline (the file card with the real ZEN Files
 *  path is attached separately). Returns the persisted record
 *  (data-dir-relative paths), or null when the source is not an image
 *  file that exists. The copy is what the lightbox opens; the original
 *  in ZEN Files stays the deliverable. */
export function copyFileToChatAttachments(
  dataDir: string,
  messageId: string,
  absolutePath: string,
): MessageAttachment | null {
  let buffer: Buffer;
  try {
    const stat = fs.statSync(absolutePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > CHAT_ATTACHMENT_MAX_BYTES) return null;
    buffer = fs.readFileSync(absolutePath);
  } catch {
    return null;
  }
  const filename = path.basename(absolutePath);
  const kind = attachmentKind(filename, mimeTypeForStoredPath(absolutePath));
  if (kind !== 'image') return null;
  const dir = chatAttachmentsDir(dataDir, messageId);
  fs.mkdirSync(dir, { recursive: true });
  const safe = safeFilename(filename);
  const stored = writeUniqueFile(dir, safe, buffer);
  return {
    kind: 'image',
    filename: safe,
    mimeType: mimeTypeForStoredPath(absolutePath),
    size: buffer.length,
    storedPath: path.relative(dataDir, stored).split(path.sep).join('/'),
  };
}

/** Write a buffer to a unique filename inside a folder (adds " (2)", ...). */
function writeUniqueFile(dir: string, filename: string, buffer: Buffer): string {
  const ext = path.extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  let candidate = path.join(dir, filename);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} (${n})${ext}`);
    n += 1;
  }
  fs.writeFileSync(candidate, buffer);
  return candidate;
}

/** MIME type for a stored file, by extension (used for the data URL). */
export function mimeTypeForStoredPath(storedPath: string): string {
  switch (path.extname(storedPath).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.bmp':
      return 'image/bmp';
    case '.pdf':
      return 'application/pdf';
    case '.txt':
    case '.md':
    case '.csv':
      return 'text/plain';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Read a stored attachment back as a data URL for display, or null when
 * the path is invalid or the file is gone (e.g. the user deleted it).
 */
export function readChatAttachment(
  dataDir: string,
  storedPath: string,
): { dataUrl: string; mimeType: string } | null {
  const resolved = resolveChatAttachmentPath(dataDir, storedPath);
  if (!resolved || !fs.existsSync(resolved)) return null;
  const buffer = fs.readFileSync(resolved);
  const mimeType = mimeTypeForStoredPath(storedPath);
  return { dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`, mimeType };
}
