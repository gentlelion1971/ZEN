// Picture-turn decisions (v0.2.27): what the main process does after an
// image-generation attempt, in one place, so the turn NEVER ends with a
// silent description.
//
// Layering (the user's rule, 2026-11-29): the image_generate tool stays
// offered to the chat model — the orchestrator can still call it, and
// qwen3:14b as the orchestrator stays able to plug and play different
// tools and models. The deterministic main-process draw is a guarantee
// layered ON TOP of the tool, not a replacement for it: the model may
// call the tool; if it does, a second call in the same turn returns the
// picture already drawn instead of drawing twice; if it does not, the
// main process draws anyway.
//
// Standing ethic (user, 2026-11-29 14:48): ZEN tries its best to
// complete the request — simply saying "I cannot do it" / "I cannot
// find it" is not encouraged. When something fails, try alternatives,
// explain what was tried, and say what happens next; never give up
// with a bare refusal. So every no-picture outcome below states what
// is happening (still downloading, with live progress) or what failed
// (the real error) AND what happens next when there is one (ask again
// when ready, the background repair, the missing file downloading
// now) — never a bare refusal, and never a promised retry that is not
// actually running (v0.2.33: the 2026-11-29 19:02 failure showed the
// same error on every retry because nothing was progressing).
// All code, comments, log messages and docs in this project are English only.

import type { ImageGenerationOutcome } from './tools/image.js';
import type { CreatedFile } from './tools/types.js';

/** The picture engine + model download size, for the user-facing line. */
export const IMAGE_SETUP_TOTAL_SIZE = 'about 6.5 GB';

/** What the main process must do after one image-generation attempt. */
export interface ImageTurnDecision {
  /** Picture file to attach when one was drawn. */
  file?: { path: string; filename: string; size: number };
  /** Text for the assistant message when no picture was drawn. Always
   *  states what is happening and what happens next — never a bare
   *  refusal. */
  answerText?: string;
  /** True when the turn is answered without calling the chat model
   *  (still downloading, or setup failed) — the model has nothing
   *  useful to add to a download status or a setup error. */
  answerWithoutModel: boolean;
  /** Trace tool event for image_generate — always recorded, so the
   *  trace panel never shows (0) tools for a picture turn. */
  traceTool: { name: 'image_generate'; ok: boolean; error?: string };
  /** Trace download event (setting-up only), so the trace panel shows
   *  the download instead of DOWNLOADS (0). */
  traceDownload?: { kind: 'image'; label: string; state: 'downloading'; message: string };
}

/** Plain line for a picture turn whose engine/model is still
 *  downloading: what is happening, how far along it is when known,
 *  and what happens next.
 *
 *  v0.2.34 — progress and state must AGREE: a download that is still
 *  running is NEVER "100% downloaded". The 2026-11-30 09:11 screenshot
 *  showed "(100% downloaded — Picture engine is ready.)" next to
 *  "still downloading" — the percentage came from a stale progress
 *  value (1) while the model was not ready. So: a progress of 1 while
 *  not ready means only a tiny file is left — say "almost ready" with
 *  no percentage and no stale detail; any other progress is capped
 *  at 99% for display (0.9999 rounds to 100 but is not done). */
export function imageSettingUpMessage(progress: number | null, detail?: string): string {
  if (progress !== null && progress >= 1) {
    return (
      `The picture engine and model (${IMAGE_SETUP_TOTAL_SIZE}) are almost ready — finishing the last small file in the background. ` +
      `I will let you know when it is ready — ask me to draw the picture again then.`
    );
  }
  const pct =
    progress !== null && progress >= 0 && progress <= 1
      ? ` (${Math.min(Math.round(progress * 100), 99)}% downloaded${detail ? ` — ${detail}` : ''})`
      : '';
  return (
    `The picture engine and model (${IMAGE_SETUP_TOTAL_SIZE}) are still downloading in the background${pct}. ` +
    `I will let you know when it is ready — ask me to draw the picture again then.`
  );
}

/** Plain line for a picture turn whose model is ready but whose
 *  engine check never completed (v0.2.34): the engine verdict is
 *  UNKNOWN, not broken — the check is still running or stalled, and
 *  the app is setting it up in the background. Never "still
 *  downloading": nothing is downloading when the model files are
 *  already on disk. */
export const IMAGE_ENGINE_CHECKING_MESSAGE =
  'The picture model is ready. The picture engine is still being checked — I am setting it up in the background. Ask me to draw the picture again in a moment.';

/** Input for the fresh draw-time verdict (v0.2.34): real files,
 *  the cached engine verdict, and the download manager's LIVE
 *  status — never a stale progress value or a persisted state file. */
export interface ImageNotReadyInput {
  /** Real files on disk right now. */
  modelReady: boolean;
  /** Cached engine verdict: true = checked OK, false = known broken,
   *  null = the check never completed. */
  engineOk: boolean | null;
  /** The download manager's LIVE state. */
  managerState: 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';
  /** The manager's LIVE overall progress (0..1), or null. */
  managerProgress: number | null;
  /** The manager's LIVE plain-language message, or ''. */
  managerMessage: string;
  /** Relative paths still missing on disk (real files). */
  missingFiles: string[];
}

/** What a draw that cannot run yet says. Pure, unit-tested. */
export interface ImageNotReadyDecision {
  /** Full answer text for the chat. */
  message: string;
  /** Short detail for the trace download entry. */
  traceDetail: string;
  /** Plain-language line for the trace MODELS section (v0.2.35):
   *  which model is missing and what happens next — so a turn that
   *  could not draw still explains itself in the panel instead of a
   *  silent "TOOLS USED (0)". */
  modelWaitingDetail: string;
  /** True when the model files are ready and only the engine blocks. */
  engineOnlyBlocker: boolean;
}

/** Decide what a draw that cannot run yet says, from a FRESH verdict
 *  (v0.2.34): the real files, the engine verdict, and the manager's
 *  live status. The three cases the old gate conflated into one
 *  "still downloading" line:
 *  - model ready + engine known broken → name the ENGINE, repair in
 *    the background (v0.2.32 wording, kept).
 *  - model ready + engine never checked → name the ENGINE check as
 *    the blocker (new) — never "still downloading" at 100%.
 *  - model not ready → the live download state: the manager's real
 *    progress (capped below 100% while downloading), the missing
 *    files named when there are only one or two left, or the plain
 *    failure message when the download failed. A manager progress of
 *    1 while the model is not ready is the contradictory state — the
 *    message says "almost ready", never "100% downloaded". */
export function resolveImageNotReadyMessage(input: ImageNotReadyInput): ImageNotReadyDecision {
  if (input.modelReady && input.engineOk === false) {
    return {
      message:
        'The picture model is ready. The picture engine needs a repair — I am fixing it in the background. Ask me to draw the picture again in a few minutes.',
      traceDetail: 'The picture engine needs a repair.',
      modelWaitingDetail: 'ready on disk — the picture engine needs a repair; I am fixing it in the background',
      engineOnlyBlocker: true,
    };
  }
  if (input.modelReady && input.engineOk === null) {
    return {
      message: IMAGE_ENGINE_CHECKING_MESSAGE,
      traceDetail: 'The picture engine is still being checked.',
      modelWaitingDetail: 'ready on disk — the picture engine is still being checked; ask me to draw the picture again in a moment',
      engineOnlyBlocker: true,
    };
  }
  if (input.managerState === 'failed' && input.managerMessage) {
    return {
      message: `${input.managerMessage} I'll keep trying in the background — ask me to draw the picture again in a little while.`,
      traceDetail: input.managerMessage,
      modelWaitingDetail: `not ready yet — ${input.managerMessage} I will keep trying in the background`,
      engineOnlyBlocker: false,
    };
  }
  const detail =
    input.missingFiles.length > 0 && input.missingFiles.length <= 2
      ? `only ${input.missingFiles.join(', ')} left to download`
      : input.managerMessage || undefined;
  return {
    message: imageSettingUpMessage(input.managerProgress, detail),
    traceDetail: input.managerMessage || 'Downloading the picture engine and model…',
    modelWaitingDetail: detail
      ? `not ready yet — ${detail}; ask me to draw the picture again when it is ready`
      : 'not ready yet — still downloading in the background; ask me to draw the picture again when it is ready',
    engineOnlyBlocker: false,
  };
}

/** Plain-language message for a missing image-processor settings
 *  file (v0.2.33): the 342-byte preprocessor_config.json the
 *  diffusers loader demands (see image-model.ts). The app downloads
 *  it itself — the message says what is missing and what happens
 *  next, never a Windows path or a hub URL. The Python sidecar
 *  carries the same string (python/sidecar/image.py); keep the two
 *  identical. */
export const IMAGE_MISSING_PREPROCESSOR_MESSAGE =
  'The picture model is missing a small settings file (preprocessor_config.json). I am downloading it now — ask me to draw the picture again in a moment.';

/** True when a generation failure is diffusers' loader refusing to
 *  start because the image-processor settings file
 *  (preprocessor_config.json) is missing from the model folder —
 *  the 2026-11-29 19:02 failure on v0.2.32 ("Can't load image
 *  processor for '...\\sd-1.5' ... make sure '...\\sd-1.5' is the
 *  correct path to a directory containing a preprocessor_config.json
 *  file"). Such a failure is a missing small file the app downloads
 *  itself, never an engine failure — the caller must start the
 *  download and say so plainly. Pure, unit-tested. */
export function isImageMissingFileError(message: string): boolean {
  const text = String(message ?? '').toLowerCase();
  if (!text) return false;
  if (
    text.includes("can't load image processor") ||
    text.includes('cannot load image processor') ||
    text.includes('could not load image processor') ||
    text.includes("couldn't load image processor")
  ) {
    return true;
  }
  return (
    text.includes('preprocessor_config.json') &&
    (text.includes('image processor') ||
      text.includes('feature_extractor') ||
      text.includes('correct path to a directory'))
  );
}

/** Strip anything that tells the USER to run a command from a picture
 *  error. This is the TypeScript mirror of image.py's
 *  sanitize_error_message (same rules, same order): diffusers' own
 *  version-gate error says "You can install it with pip: `pip install
 *  -U 'transformers>=4.41.2'`" and runCommand's failure text carries
 *  the full "... -m pip install ..." command line — the app installs
 *  things itself, so no user-visible text may carry a pip instruction.
 *  The version requirement itself is kept ("needs transformers 4.41.2
 *  or newer" says what is missing, not what to type). A plain
 *  description ("the picture-engine install failed") is kept as-is.
 *
 *  v0.2.33: the loader error for a missing image-processor config is
 *  mapped to a fixed plain message (a Windows path and a hub URL are
 *  never user-facing text), and any other error class has its Windows
 *  paths and hub URLs stripped as a backstop.
 *  Pure, unit-tested. */
export function sanitizeImageError(error: string): string {
  let out = String(error ?? '');
  // "pip install failed ..." describes what failed — keep the meaning,
  // drop the command name.
  out = out.replace(/pip install failed/gi, 'the picture-engine install failed');
  // Backticked commands: `pip install -U 'transformers>=4.41.2'`.
  // (First: a version number like 4.41.2 contains periods, so a
  // sentence-based removal run first would stop at the first period
  // and leave a fragment behind.)
  out = out.replace(/`pip install[^`]*`/gi, '');
  // "You can install it with pip: ..." sentences, whatever is left of
  // them after the backticked command is gone.
  out = out.replace(/you can install it with pip[^.\n]*\.?/gi, '');
  out = out.replace(/install it with pip[^.\n]*\.?/gi, '');
  // Any remaining bare "pip install ..." fragment, to the end of the
  // line or sentence.
  out = out.replace(/pip install[^\n.;]*/gi, '');
  // A raw runCommand failure line ("... -m pip install ... exited with
  // code 1 ...") that survived the fragment removal: drop the command
  // invocation, keep the exit code.
  out = out.replace(/-m pip install\b.*?(exited with code \d+)/gi, '$1');
  // v0.2.33 — a missing image-processor settings file: name the
  // missing piece in plain language, never the loader's Windows path
  // or hub URL (the 2026-11-29 19:02 screenshot showed both).
  if (isImageMissingFileError(out)) return IMAGE_MISSING_PREPROCESSOR_MESSAGE;
  // Backstop for any other error class: a Windows path or a hub URL
  // is still never user-facing text — strip them, keep the rest.
  out = out.replace(/[A-Za-z]:\\[^\s'")\]]+/g, 'the picture model folder');
  out = out.replace(/https?:\/\/[^\s'")\]]+/gi, '');
  // Tidy up: collapse whitespace, drop spaces before punctuation,
  // collapse doubled periods left behind by the removals.
  out = out.replace(/\s+/g, ' ').trim();
  out = out.replace(/\s+([.,;:])/g, '$1');
  out = out.replace(/\.{2,}/g, '.');
  out = out.replace(/\(\s*\)/g, '');
  out = out.replace(/\s+/g, ' ').trim();
  return out;
}

/** True when a generation failure is a missing/stale engine
 *  dependency (transformers, diffusers, torch) rather than a bad
 *  prompt or an out-of-memory failure. Such a failure means the setup
 *  check passed but the environment is still broken — the caller must
 *  repair the engine in the background and say so plainly, never show
 *  the raw import error as the whole answer. Pure, unit-tested. */
export function isImageDependencyError(message: string): boolean {
  const text = String(message ?? '');
  return (
    /transformers/i.test(text) ||
    /diffusers/i.test(text) ||
    /requires\s+['"][^'"]*>=/i.test(text) ||
    /not found in your environment/i.test(text) ||
    /No module named\s+'(torch|diffusers|transformers|accelerate|huggingface_hub)'/i.test(text)
  );
}

/** The deterministic caption for a picture turn (v0.2.33): the
 *  picture was drawn by the main process, so the saved message must
 *  say so in plain words — the model's own caption alone does not.
 *  On 2026-11-29 the model answered "Would you like a text-based
 *  drawing of a cat or instructions on how to draw one?" for a
 *  picture it had already drawn, and a later "when you drew the cat"
 *  was answered "I can't recall drawing a cat" — the picture was
 *  nowhere in the model's visible history, because the saved text
 *  never said a picture was drawn and the file card is not part of
 *  the history the model sees. */
export const IMAGE_DRAWN_CAPTION = 'Here is the picture you asked for.';

/** True when the model's own words read like a caption for a picture
 *  that already exists (a plain description), rather than an offer to
 *  draw one, a question, or a refusal. */
function isUsablePictureCaption(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  // An offer, a question, or a refusal is not a caption.
  if (/\?/.test(t)) return false;
  if (/would you like/i.test(t)) return false;
  if (/i (can't|cannot|am not able)/i.test(t)) return false;
  if (/text-based drawing/i.test(t)) return false;
  if (/instructions on how to draw/i.test(t)) return false;
  if (/cannot draw|can't draw|unable to draw/i.test(t)) return false;
  // v0.2.35 (H): a caption that claims the picture is still
  // downloading — or not ready yet — contradicts the picture that
  // was just drawn. The model can parrot the old "still downloading"
  // sentence straight out of the chat history (old assistant
  // messages carry it verbatim), so a caption carrying it is
  // dropped, never saved next to the picture it contradicts.
  if (/still downloading|not downloaded yet|downloading in the background|not ready yet/i.test(t)) return false;
  return true;
}

/** The saved text for a picture turn (v0.2.33): the deterministic
 *  line first — the history must state the picture was drawn — then
 *  the model's own caption when it actually reads like one. A model
 *  offer, refusal, or question is dropped, never saved next to the
 *  picture it contradicts. A text that already starts with the
 *  deterministic line is kept as-is (never doubled). Pure,
 *  unit-tested. */
export function pictureTurnAnswer(modelText: string): string {
  const text = (modelText ?? '').trim();
  if (text.startsWith(IMAGE_DRAWN_CAPTION)) return text;
  if (!isUsablePictureCaption(text)) return IMAGE_DRAWN_CAPTION;
  return `${IMAGE_DRAWN_CAPTION}\n\n${text}`;
}

/** Plain line for a picture turn whose setup FAILED: the real error,
 *  plus what happens next — and ONLY what is actually happening next.
 *  The voice-missing error already tells the user what to do
 *  (install the voice engine from Settings), so it needs no extra
 *  line; a message that already says what happens next (the
 *  background repair, the missing-file download) gets no second line.
 *  v0.2.29: the error is sanitized first (no pip instruction, ever)
 *  and a leading "Could not draw the picture:" is stripped before the
 *  "I could not draw the picture:" prefix is added — v0.2.28 showed
 *  the prefix DOUBLED ("Could not draw the picture: Could not draw
 *  the picture: ...") because the sidecar's error already carried it.
 *  v0.2.33: the old blanket "I will keep trying to set the picture
 *  engine up in the background" line is GONE — it was false for plain
 *  failures (nothing was progressing, as the 2026-11-29 19:02
 *  screenshot proved: the same error, retry after retry). Only an
 *  engine-dependency failure gets a background-repair line, because
 *  the generation path really does kick off a repair for that class;
 *  every other failure stands on its own plain message. */
export function imageSetupFailedMessage(error: string): string {
  // Strip a leading prefix first — "Could not draw the picture:" (the
  // sidecar's wording) or "I could not draw the picture:" (an already
  // formatted message) — so a caller passing an already-formatted
  // message can never double the prefix (v0.2.28).
  const clean = sanitizeImageError(error)
    .replace(/^(i\s+)?(could not draw the picture:\s*)+/i, '')
    .trim();
  const base = `I could not draw the picture: ${clean || 'the picture engine failed without a reason.'}`;
  if (/install the voice engine from settings/i.test(clean)) return base;
  if (/in the background/i.test(clean) || /ask me to draw/i.test(clean)) return base;
  if (isImageDependencyError(error) || isImageDependencyError(clean)) {
    return `${base}\n\nThe picture engine needs a repair — I am fixing it in the background. Ask me to draw the picture again in a few minutes.`;
  }
  return base;
}

/** Turn one image-generation outcome into the turn decision. Pure,
 *  unit-tested. */
export function resolveImageTurn(outcome: ImageGenerationOutcome): ImageTurnDecision {
  if (outcome.ok) {
    return {
      file: { path: outcome.path, filename: outcome.filename, size: outcome.size },
      answerWithoutModel: false,
      traceTool: { name: 'image_generate', ok: true },
    };
  }
  if (outcome.settingUp) {
    return {
      answerText: outcome.error,
      answerWithoutModel: true,
      traceTool: { name: 'image_generate', ok: false, error: outcome.error },
      traceDownload: {
        kind: 'image',
        label: 'stable-diffusion-v1-5',
        state: 'downloading',
        message: outcome.progressDetail ?? 'Downloading the picture engine and model…',
      },
    };
  }
  return {
    answerText: imageSetupFailedMessage(outcome.error),
    answerWithoutModel: true,
    // The trace shows the same sanitized error as the answer (no pip
    // instruction, no doubled prefix) — never the raw sidecar text.
    traceTool: { name: 'image_generate', ok: false, error: sanitizeImageError(outcome.error) },
  };
}

/** Append a created file to a turn's list, ignoring a file whose path
 *  is already listed. The model may call image_generate after the
 *  main process already drew the picture — the per-turn cache returns
 *  the same path, and the chat must show ONE card, not two. Pure,
 *  unit-tested. */
export function appendCreatedFile(files: CreatedFile[], file: CreatedFile): CreatedFile[] {
  if (files.some((f) => f.path === file.path)) return files;
  return [...files, file];
}

// Keep the approved prompt alive while a first-time setup finishes. Stop
// releases the chat turn immediately, without queuing a later draw.
export async function waitForPictureSetup(setup:Promise<void>,signal:AbortSignal,limitMs=30*60_000) {
  if(signal.aborted)return 'stopped';
  return new Promise<'ready'|'failed'|'timeout'|'stopped'>(resolve=>{
    const stop=()=>finish('stopped');
    const timer=setTimeout(()=>finish('timeout'),limitMs);
    function finish(state:'ready'|'failed'|'timeout'|'stopped'){
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      resolve(state);
    }
    signal.addEventListener('abort',stop,{once:true});
    setup.then(()=>finish('ready'),()=>finish('failed'));
  });
}
