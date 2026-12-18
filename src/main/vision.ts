// Local vision: describe a camera photo (or an uploaded image) with a
// small local Ollama vision model, plus OCR for printed text in the photo.
// Everything stays on this machine — the photo is never sent anywhere
// except to the local Ollama server on 127.0.0.1:11434.
//
// VRAM: the vision model runs SEQUENTIALLY with the chat model, never
// alongside it. Ollama loads one model at a time on the 12 GB card and
// swaps the other out, so after a vision call the chat model loads again
// on the next chat turn. That is why the vision model is qwen2.5vl:3b
// (~2 GB), not the 7B version (~5 GB), which would not fit next to the
// chat model qwen3:14b (~9 GB).
// The model actually used is resolved at call time from the models
// already installed in Ollama (see vision-models.ts): a model pulled
// under a full registry name (registry.ollama.com/library/qwen2.5vl:3b)
// is installed under that name, and only that exact tag matches it.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import { listOllamaModels, ollamaBaseUrl } from './ollama.js';
import { logSetup } from './setup.js';
import { VISION_MODEL } from './orchestrator.js';
import { resolveVisionModel, pickVisionModel, VISION_MODEL_PREFERENCE, parseVisionTag } from './vision-models.js';
import { recognizeImage } from './tools/ocr.js';
import { ollamaResidency } from './model-residency.js';

export { VISION_MODEL };
export { resolveVisionModel } from './vision-models.js';

/** Folder for camera photos, under the app data dir. */
export function photosDir(): string {
  return path.join(store.getDataDir(), 'photos');
}

function safePhotoName(name: string): string {
  const clean = (name.split(/[\\/]/).pop() ?? 'photo.jpg').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'photo.jpg';
  return clean;
}

/** Save a photo's bytes and return its path. */
export function savePhoto(base64: string, filename: string): string {
  const dir = photosDir();
  fs.mkdirSync(dir, { recursive: true });
  const name = safePhotoName(filename);
  let candidate = path.join(dir, name);
  let n = 2;
  while (fs.existsSync(candidate)) {
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    candidate = path.join(dir, `${stem} (${n})${ext}`);
    n += 1;
  }
  fs.writeFileSync(candidate, Buffer.from(base64, 'base64'));
  return candidate;
}

/** Exact installed tag of the best vision model already in Ollama, or
 *  null when none is installed. The tag is used verbatim for the /api/chat
 *  call: a model pulled as registry.ollama.com/library/qwen2.5vl:3b is
 *  installed under that full name, and only that name matches it.
 *  Capability-aware (v0.2.24): a tag whose Ollama /api/show capabilities
 *  are known and do NOT include 'vision' is skipped — Ollama silently
 *  drops the images array for such a model, so it answers as though
 *  nothing was attached. That is what gemma4:e4b did on the second PC
 *  (2026-11-29): a Gemma 4 build without its projector file is
 *  vision-dead, and /api/show reports capabilities ['completion'] only.
 *  A vision-dead model no longer counts as "installed", so the
 *  background download of qwen2.5vl:3b starts for it instead. */
export async function getInstalledVisionModel(preferred?:string): Promise<string | null> {
  try {
    const tags = await listOllamaModels();
    if(preferred&&tags.includes(preferred)&&!/cloud/i.test(preferred)&&
       (await ollamaShowCapabilities(preferred))?.includes('vision'))return preferred;
    // Only probe tags that match a vision preference — the rest can
    // never be picked anyway.
    const candidates = tags.filter((tag) => {
      const parsed = parseVisionTag(tag);
      if (!parsed) return false;
      return VISION_MODEL_PREFERENCE.some(
        (pref) => parsed.name === pref.name && (pref.tag === null || parsed.tag === pref.tag),
      );
    });
    const capabilities = new Map<string, string[] | null>();
    for (const tag of candidates) {
      capabilities.set(tag, await ollamaShowCapabilities(tag));
    }
    return pickVisionModel(tags, capabilities);
  } catch {
    return null;
  }
}

/** Capabilities of one installed Ollama model, from POST /api/show
 *  (e.g. ['completion', 'vision'] for a working vision model,
 *  ['completion'] only for a vision-dead build). Null when the probe
 *  fails for any reason — unknown means "trust the preference order".
 *  Never throws. */
export async function ollamaShowCapabilities(model: string): Promise<string[] | null> {
  try {
    const res = await fetch(`${ollamaBaseUrl()}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { capabilities?: unknown };
    if (!Array.isArray(body.capabilities)) return null;
    return body.capabilities.filter((c): c is string => typeof c === 'string');
  } catch {
    return null;
  }
}

/** True when a vision-model answer is a refusal to look at the photo
 *  ("I have not provided a photo" / "I cannot see the image" / empty
 *  / near-empty), i.e. the images array was dropped or never arrived.
 *  Pure function, unit-tested. A genuine short description ("A red
 *  bicycle.") is not a refusal. */
export function isVisionRefusal(description: string): boolean {
  const text = description.trim();
  if (text.length === 0) return true;
  const lower = text.toLowerCase();
  const refusalPhrases = [
    'have not provided',
    'has not provided',
    'no photo',
    'no image',
    'not provided a photo',
    'not provided an image',
    'cannot see',
    "can't see",
    'unable to see',
    'no image was',
    'no photo was',
    'did not provide',
    "didn't provide",
    'without an image',
    'without a photo',
    'cannot view',
    "can't view",
  ];
  if (refusalPhrases.some((phrase) => lower.includes(phrase))) return true;
  // A one-word answer carries no usable description either.
  if (text.length < 12 && !/[.!?。]/.test(text)) return true;
  return false;
}

/** True when any usable vision model is already downloaded in Ollama. */
export async function visionModelInstalled(): Promise<boolean> {
  return (await getInstalledVisionModel()) !== null;
}

/** Time budget for one vision /api/chat call (model load + inference).
 *  A first camera use after a chat turn can be slow — Ollama unloads the
 *  chat model and loads the vision model — but the call must NEVER hang
 *  forever: on v0.2.14 a stuck photo left the UI on "Looking at the
 *  photo…" with no error and no return. The timeout aborts the fetch and
 *  describeVisionError turns it into a plain-language retry message. */
export const VISION_CHAT_TIMEOUT_MS = 300_000;
/** Time budget for the OCR step of one photo. recognizeImage already caps
 *  recognition at 120 s, but creating the worker (WASM + language data)
 *  is unbounded — this outer race bounds the whole step. OCR is
 *  best-effort: on timeout the vision description still returns, with
 *  empty OCR text. */
export const VISION_OCR_TIMEOUT_MS = 150_000;

/** Plain-language message for a failed vision call. Never contains raw
 *  technical text (no status codes, no "model not found" dumps, no
 *  "TimeoutError"). `status` is the HTTP status when the call got a
 *  response at all. Exported for unit tests and used by the main-process
 *  camera handler — the download-error wording is wrong here (this is not
 *  a download). */
export function describeVisionError(error: unknown, status?: number): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const text = raw.toLowerCase();
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError' || name === 'AbortError' || /timed out|timeout|operation timed out/.test(text)) {
    return 'Looking at the photo took too long — the camera model may still be loading. Try taking the photo again.';
  }
  if (status === 404 || /model .* not found|not found/.test(text)) {
    return "The camera model couldn't be loaded right now. Try taking the photo again — if it keeps failing, restart ZEN.";
  }
  if (/econnrefused|connection refused/.test(text)) {
    return "Ollama isn't running, so the camera can't look at the photo. Start Ollama and try again.";
  }
  return "I couldn't look at the photo this time. Try taking the photo again.";
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Vision step timed out.')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
export class VisionNotReadyError extends Error {
  constructor() {
    super('The camera model is not installed yet.');
    this.name = 'VisionNotReadyError';
  }
}

export interface VisionResult {
  /** What the vision model saw, in plain text. */
  description: string;
  /** Printed text OCRed from the photo — populated ONLY when the vision
   *  model refused the photo (v0.2.41): when vision succeeded, the
   *  garbled handwriting OCR ("Ss ey is fi 1 AN aN...") poisoned the
   *  model context on the 2026-12-01 MATHCOUNTS photo, so OCR no
   *  longer runs at all on the success path. Empty when vision
   *  succeeded, when the photo has no text, or when OCR is unavailable. */
  ocrText: string;
  model: string;
  photoPath: string;
  /** True when the vision model refused the photo ("no photo provided")
   *  on both attempts, so the description is empty and the chat model
   *  must answer from the OCR text only — never from the refusal. */
  visionRefused: boolean;
}

/** Describe one photo: vision model first, OCR only when vision
 *  refused (v0.2.41 — OCR is the failure fallback, never an addition
 *  to a good vision description). The chat model answers from this
 *  result — it never sees the image itself. The vision model must
 *  already be installed: the background download manager downloads it
 *  at app startup, so by the time the user first opens the camera it
 *  is usually already there. The model actually used is the best one
 *  already installed, resolved from /api/tags by its exact installed
 *  tag (see vision-models.ts) — never the assumed short name.
 *  Every step is bounded: the /api/chat fetch has a 5-minute timeout and
 *  the OCR step has its own timeout, and every failure surfaces as a
 *  plain-language error — the call can never hang the UI forever. OCR
 *  failure stays non-fatal: the vision description returns with empty
 *  OCR text (v0.2.16: a broken OCR worker must never lose the photo
 *  description). */
/** One vision /api/chat call with the photo attached. The image bytes
 *  ARE sent for every vision model — base64 in the `images` array, the
 *  shape Ollama documents. (The 2026-11-29 gemma4:e4b failure was not
 *  a missing image: Ollama silently drops the array for a model with
 *  no vision capability, and the model answers as though nothing was
 *  attached. That is caught by the capability check in
 *  getInstalledVisionModel and by the refusal retry below.) */
async function callVisionOnce(model: string, base64: string, prompt: string, signal?:AbortSignal,transcription=false): Promise<string> {
  let res: {status:number;ok:boolean;body:any};
  try {
    res = await ollamaResidency.chat({base:ollamaBaseUrl(),model,
      signal: signal?AbortSignal.any([signal,AbortSignal.timeout(VISION_CHAT_TIMEOUT_MS)]):AbortSignal.timeout(VISION_CHAT_TIMEOUT_MS)}, {
        ...(transcription?{format:{type:'object',required:['lines'],additionalProperties:false,properties:{lines:{type:'array',items:{type:'string'}}}},options:{temperature:0}}:{}),
        messages: [
          {
            role: 'user',
            content: prompt,
            images: [base64],
          },
        ],
        stream: false,
        think: false,
    });
  } catch (e) {
    // Fetch aborted by the timeout, or the connection dropped: plain
    // language, never a raw TimeoutError and never a silent hang.
    throw new Error(describeVisionError(e));
  }
  if (!res.ok) {
    // Ollama answers a missing model promptly with 404 + a JSON error
    // ("model '...' not found") — surface that as a plain-language
    // retry message, never as a raw status dump.
    let detail = '';
    try {
      const body = res.body as { error?: string };
      detail = body.error ?? '';
    } catch {
      detail = '';
    }
    throw new Error(describeVisionError(new Error(detail || `Vision model failed (${res.status})`), res.status));
  }
  const data = res.body as { message?: { content?: string }; error?: string; done?:boolean; done_reason?:string };
  signal?.throwIfAborted();
  if (data.error) throw new Error(describeVisionError(new Error(data.error)));
  if(data.done===false||data.done_reason==='length')return '';
  const content=(data.message?.content??'').trim();
  if(!transcription)return content;
  let lines:unknown;
  try{lines=JSON.parse(content)?.lines;}catch{return '';}
  if(!Array.isArray(lines)||!lines.every(line=>typeof line==='string'))return '';
  const text=lines.join('\n').trim();
  if(/^(?:there (?:is|are) |i (?:see|can see) )?no (?:visible |readable |legible )?text\b|^(?:\u6ca1\u6709|\u6c92\u6709)(?:\u53ef\u89c1|\u53ef\u898b|\u6e05\u6670|\u53ef\u8bfb|\u53ef\u8b80)?(?:\u6587\u5b57|\u6587\u672c)/iu.test(text))return '';
  return text;
}

export async function describePhoto(photoPath: string, prompt: string, input?:{bytes:Buffer;signal?:AbortSignal;transcription?:boolean;verifiedModel?:string}): Promise<VisionResult> {
  const model = input?.verifiedModel??await getInstalledVisionModel();
  if (!model) throw new VisionNotReadyError();
  input?.signal?.throwIfAborted();
  const base64 = (input?.bytes??fs.readFileSync(photoPath)).toString('base64');
  // A vision-dead model answers "you have not provided a photo" even
  // though the image was attached — retry once with the image
  // re-attached (a transient drop), then fall back to OCR text only
  // and NEVER pass the refusal through as the answer.
  let description = await callVisionOnce(model, base64, prompt,input?.signal,input?.transcription);
  let visionRefused = false;
  if (!input?.transcription && isVisionRefusal(description)) {
    logSetup(`Vision model ${model} refused the photo — retrying once with the image re-attached.`);
    try {
      description = await callVisionOnce(model, base64, prompt,input?.signal,input?.transcription);
    } catch (e) {
      // The retry itself failed: treat it as a refusal, not a crash —
      // the OCR fallback below still answers from the photo's text.
      logSetup(`Vision retry failed (${e instanceof Error ? e.message : String(e ?? '')}) — falling back to OCR text.`);
      description = '';
    }
  }
  // Structured transcription can legitimately be a single digit, word,
  // or a literal printed refusal phrase. Do not classify its source text
  // using the free-form image-description heuristic.
  if (input?.transcription ? !description.trim() : isVisionRefusal(description)) {
    logSetup(`Vision model ${model} could not read the photo on either attempt — answering from OCR text only.`);
    description = '';
    visionRefused = true;
  }
  // OCR is the vision-FAILURE fallback only (v0.2.41): it runs only
  // when the vision model refused the photo on both attempts, and its
  // text is then the only context. When vision succeeded, the
  // description is the context — running OCR as well pasted the garbled
  // tesseract handwriting output into the model context and poisoned it
  // (2026-12-01 MATHCOUNTS photo: "Ss ey is fi 1 AN aN..."). Skipping
  // OCR on the success path also skips its up-to-150 s cost. OCR
  // failure stays non-fatal: a photo with no text, missing OCR language
  // data, a broken OCR worker, or a slow worker still returns the
  // vision description, with empty OCR text.
  let ocrText = '';
  input?.signal?.throwIfAborted();
  if (visionRefused && !input) {
    try {
      ocrText = (await withTimeout(recognizeImage(photoPath), VISION_OCR_TIMEOUT_MS)).text;
    } catch {
      ocrText = '';
    }
  }
  return { description, ocrText, model, photoPath, visionRefused };
}
