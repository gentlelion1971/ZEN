// Agent tool: generate a picture from a description (v0.2.26). The
// model kept answering "I can't draw images directly, but I can
// describe a scene" because there was no tool for it — now a "draw a
// cat catching a mouse" actually draws the picture with the local
// Stable Diffusion model and shows it in the chat.
//
// The heavy work (engine install, model download, VRAM unload,
// sidecar call) lives in main.ts behind the injected generateImage
// function, so this module stays a thin tool definition and the unit
// tests can drive it with a fake. The picture is saved to ZEN
// Files by the generator; main.ts attaches it to the assistant
// message (inline image + file card with the real path).
// All code, comments, log messages and docs in this project are English only.

import { imagePromptFromRequest } from '../orchestrator.js';
import { sanitizeImageError } from '../image-turn.js';
import type { ToolDefinition } from './types.js';

/** What the injected generator returns. `settingUp` means the first-run
 *  engine/model setup is still downloading in the background — the
 *  model must tell the user that plainly and ask them to try again
 *  when it is ready, never claim a picture was drawn. `setupFailed`
 *  means the setup itself failed (never "still setting up"): the
 *  error is the real reason, and the caller must print it, not the
 *  setting-up line. `progress` / `progressDetail` carry the live
 *  download state for the setting-up message (v0.2.27). */
export type ImageGenerationOutcome =
  | { ok: true; path: string; filename: string; size: number }
  | { ok: false; error: string; settingUp?: boolean; setupFailed?: boolean; progress?: number | null; progressDetail?: string };

export interface ImageToolDeps {
  /** Draw the picture for this prompt. Implemented in main.ts. */
  generateImage: (prompt: string) => Promise<ImageGenerationOutcome>;
}

/** Largest prompt the tool accepts (the image model ignores anything
 *  past a few dozen words anyway; a cap keeps a pasted essay from
 *  becoming a nonsense prompt). */
export const IMAGE_PROMPT_MAX_CHARS = 500;

/** Clean a user-supplied picture description into a prompt for the
 *  image model: trim, drop a trailing question mark, cap the length.
 *  The "draw a picture of" wrapper is stripped by
 *  imagePromptFromRequest in the orchestrator. Pure, unit-tested. */
export function cleanImagePrompt(raw: string): string {
  const text = imagePromptFromRequest(raw).trim();
  if (!text) return '';
  return text.slice(0, IMAGE_PROMPT_MAX_CHARS);
}

export function createImageTools(deps: ImageToolDeps): ToolDefinition[] {
  return [
    {
      name: 'image_generate',
      description:
        'Draw/generate a picture, image, photo, illustration or artwork (a cat, animal, portrait, landscape, realistic or cartoon) from a text description with the local image model (Stable Diffusion, fully offline). Call it when the user asks you to draw, paint, sketch, generate or create a picture or image — never claim you cannot draw and never just describe the scene instead; charts are only for data. The picture is saved to the ZEN Files folder and shown in the chat. Takes the description of the picture to draw.',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Description of the picture to draw, e.g. "a cat catching a mouse in a sunny living room".',
          },
        },
        required: ['prompt'],
      },
      requiresConfirmation: false,
      handler: async (args, ctx) => {
        const prompt = cleanImagePrompt(typeof args.prompt === 'string' ? args.prompt : '');
        if (!prompt) {
          return { ok: false, error: 'No picture description was given. Ask the user what picture to draw.' };
        }
        const result = await deps.generateImage(prompt);
        if (!result.ok) {
          // v0.2.32: the tool result is what the chat model READS — a
          // raw error here (a pip instruction, a doubled "Could not
          // draw the picture:" prefix) is echoed straight into the
          // answer, and the model can even re-invent the pip command
          // from it. Sanitize at this boundary, like every other
          // user-visible path, and strip the lead-in the model keeps
          // doubling.
          const clean = sanitizeImageError(result.error)
            .replace(/^(could not draw the picture:\s*)+/i, '')
            .replace(/^(i could not draw the picture:\s*)+/i, '')
            .trim();
          return { ok: false, error: clean || 'The picture could not be drawn.', ...(result.settingUp ? { data: { settingUp: true } } : {}) };
        }
        // Report the created file through the context (v0.2.23): the
        // main process attaches it to the assistant message (inline
        // image + file card with the real path) right away, so it
        // survives even when the turn is aborted afterwards.
        ctx.createdFiles.push({
          path: result.path,
          filename: result.filename,
          mimeType: 'image/png',
          size: result.size,
        });
        return {
          ok: true,
          data: {
            path: result.path,
            filename: result.filename,
            message: `The picture was drawn and saved to ${result.path}. It is shown in the chat below.`,
          },
        };
      },
    },
  ];
}
