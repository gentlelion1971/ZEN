// Agent tool: set the assistant avatar from a picture the user sent in
// chat (v0.2.24). The model kept answering "I don't have an avatar"
// because there was no tool for it — Settings could change the picture,
// but the chat agent could not. Now a picture sent in chat plus "use this
// as your avatar" actually changes it, through the same setAvatar path
// Settings uses (avatar.ts), and the sidebar updates at once via the
// avatar:changed event the main process sends after the tool runs.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import { AVATAR_MAX_BYTES, setAvatar } from '../avatar.js';
import { CHAT_ATTACHMENTS_DIR } from '../chat-attachments.js';
import { getDataDir } from '../store.js';
import type { ToolDefinition } from './types.js';

/** Image types the avatar accepts, by file extension. */
const AVATAR_IMAGE_EXTENSIONS: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** Resolve a candidate picture to an absolute file the avatar tool may
 *  use, or null when it is not one. The picture must be a PNG, JPG,
 *  WebP or GIF file the user sent in this chat — i.e. a file under the
 *  chat-attachments folder in the app data dir. Anything else (an
 *  invented path, a file outside the attachments folder, a document) is
 *  refused, so the model can never point the avatar at an arbitrary
 *  file on disk. */
export function resolveAvatarSource(dataDir: string, imagePath: string): string | null {
  if (typeof imagePath !== 'string' || !imagePath.trim()) return null;
  const base = path.resolve(dataDir, CHAT_ATTACHMENTS_DIR);
  const resolved = path.resolve(imagePath);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
  if (!AVATAR_IMAGE_EXTENSIONS[path.extname(resolved).toLowerCase()]) return null;
  try {
    if (!fs.statSync(resolved).isFile()) return null;
  } catch {
    return null;
  }
  return resolved;
}

/** The avatar tools. onAvatarChanged fires with the new data URL (or
 *  null) so the main process can tell the renderer to update the
 *  sidebar picture at once. */
export function createAvatarTools(onAvatarChanged: (url: string | null) => void): ToolDefinition[] {
  return [
    {
      name: 'avatar_set',
      description:
        'Set the assistant avatar — the picture shown in the sidebar next to "ZEN" — from a picture the user sent in this chat. Call it when the user sends a picture and asks you to use it as your avatar. Takes the absolute path of the picture; the path is given to you in the turn when a picture is attached. Only pictures the user sent in chat can be used, never a path you guessed.',
      parameters: {
        type: 'object',
        properties: {
          imagePath: {
            type: 'string',
            description:
              'Absolute path of the PNG, JPG, WebP or GIF picture the user sent in this chat (from the attached-pictures list in this turn).',
          },
        },
        required: ['imagePath'],
      },
      requiresConfirmation: false,
      handler: async (args) => {
        const imagePath = args.imagePath;
        if (typeof imagePath !== 'string' || !imagePath.trim()) {
          return {
            ok: false,
            error: 'No picture path was given. Ask the user to send the picture in chat first.',
          };
        }
        const resolved = resolveAvatarSource(getDataDir(), imagePath);
        if (!resolved) {
          return {
            ok: false,
            error:
              'That file is not a picture the user sent in this chat. Ask the user to send the picture in chat, then use the path from the attached-pictures list.',
          };
        }
        let bytes: Buffer;
        try {
          bytes = fs.readFileSync(resolved);
        } catch {
          return { ok: false, error: 'I could not read that picture file.' };
        }
        if (bytes.length > AVATAR_MAX_BYTES) {
          return {
            ok: false,
            error: `That picture is ${(bytes.length / 1024 / 1024).toFixed(1)} MB — pick one under 25 MB (large pictures are shrunk automatically).`,
          };
        }
        const mimeType = AVATAR_IMAGE_EXTENSIONS[path.extname(resolved).toLowerCase()];
        try {
          const url = await setAvatar(bytes.toString('base64'), mimeType);
          onAvatarChanged(url);
          return { ok: true, data: { changed: true } };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      },
    },
  ];
}
