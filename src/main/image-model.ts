// Local image generation (v0.2.26): text-to-image with Stable
// Diffusion 1.5, fully offline, on the user's own GPU.
//
// Model: sd-legacy/stable-diffusion-v1-5 — the canonical SD 1.5
// weights as an UNGATED Hugging Face repo (runwayml's copy needs a
// licence click, this one does not), verified 2026-11-29 from this
// machine (model_index.json answers HTTP 200). ~4 GB, downloaded file
// by file over HTTPS with progress + retry, like the voice/vision
// downloads — no command line, no manual setup.
//
// Engine: the Python image sidecar (python/sidecar/image.py), same
// stdio JSON pattern as the voice sidecar, running in the portable
// Python the voice engine uses. Packages: diffusers + torch (CUDA
// 12.1 wheel) + accelerate + huggingface_hub, installed by pip into
// that same Python.
//
// VRAM: the chat model (qwen3:14b, ~9 GB) and SD 1.5 (~4 GB) do not
// fit together on a 12 GB card, so the chat model (and any other
// Ollama model) is unloaded with `ollama stop` before generating,
// and Ollama reloads it lazily on the next chat turn.
//
// First use is slow on purpose and honest about it: the engine
// (~2.5 GB) plus the model (~4 GB) download in the background and
// the user is told plainly to ask again when it is ready — a single
// turn must never hang for ten minutes on a download.
// All code, comments, log messages and docs in this project are English only.

import { spawn, spawnSync } from './background-process.js';
import fs from 'node:fs';
import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import {resourceDir,checkResourceSpace} from './resource-storage.js';
import { resolveDataDir } from './data-dir.js';
import { findOllamaBinary } from './ollama-heal.js';
import { ollamaChatStream } from './ollama.js';
import { sanitizeImageError } from './image-turn.js';
import { logSetup } from './setup.js';
import { runCommand, voicePythonDir } from './setup.js';
import { resolveOutputFolder } from './output-folder.js';

/** Hugging Face repo with the ungated SD 1.5 weights. */
export const IMAGE_MODEL_REPO = 'sd-legacy/stable-diffusion-v1-5';
/** Display name for the UI / trace / log. */
export const IMAGE_MODEL_NAME = 'stable-diffusion-v1-5';
/** Folder name under <data>/image/models. */
export const IMAGE_MODEL_DIR_NAME = 'sd-1.5';
/** Where the generated pictures go (the dedicated output folder). */
export const IMAGE_FILE_PREFIX = 'image-';

/** The image-processor settings file (v0.2.33): its path inside the
 *  repo, and the copy the app also keeps at the model root.
 *
 *  Verified against the real repo 2026-11-29 (never guessed):
 *  sd-legacy/stable-diffusion-v1-5 has NO preprocessor_config.json
 *  at the repo root — the file lives at
 *  feature_extractor/preprocessor_config.json (342 bytes,
 *  CLIPFeatureExtractor: crop_size 224, image_mean
 *  [0.48145466, 0.4578275, 0.40821073], image_std
 *  [0.26862954, 0.26130258, 0.27577711], size 224), and the repo's
 *  model_index.json lists feature_extractor as
 *  ["transformers", "CLIPImageProcessor"]. The 12-file download list
 *  never included it, so on 2026-11-29 19:02 the user's first draw on
 *  v0.2.32 failed with diffusers' loader error ("Can't load image
 *  processor for '...\\sd-1.5' ... a directory containing a
 *  preprocessor_config.json file") even though the 12 files were 100%
 *  complete and the engine imported fine.
 *
 *  Verified against the diffusers 0.35.1 wheel source
 *  (pipeline_loading_utils.py, load_sub_model): for a component the
 *  loader looks in <model_dir>/<name>/ FIRST when that directory
 *  exists, and only falls back to the model root when it does not —
 *  so feature_extractor/preprocessor_config.json alone satisfies the
 *  loader. The root copy is belt-and-braces: it is the location the
 *  19:02 error message itself names, and the file the user was
 *  already given to place there by hand. The downloader fetches the
 *  file once, from its canonical repo path, and mirrors it to the
 *  root (ensureImageModelPreprocessorMirror) — a machine that
 *  already has the 12 files downloads only these 342 bytes. */
export const IMAGE_PREPROCESSOR_SUB_PATH = 'feature_extractor/preprocessor_config.json';
export const IMAGE_PREPROCESSOR_ROOT_PATH = 'preprocessor_config.json';
export const IMAGE_PREPROCESSOR_SIZE_BYTES = 342;

/** Files the diffusers pipeline needs, with approximate sizes (bytes)
 *  for progress weighting. The safety checker is NOT downloaded: the
 *  sidecar runs with safety_checker=None +
 *  requires_safety_checker=False, so no safety-checker files are
 *  needed (the repo's model_index.json lists safety_checker as
 *  ["stable_diffusion", "StableDiffusionSafetyChecker"], not null —
 *  the old comment saying null was wrong). */
export const IMAGE_MODEL_FILES: Array<{ path: string; sizeBytes: number }> = [
  { path: 'model_index.json', sizeBytes: 1024 },
  { path: 'scheduler/scheduler_config.json', sizeBytes: 1024 },
  { path: 'text_encoder/config.json', sizeBytes: 1024 },
  { path: 'text_encoder/model.safetensors', sizeBytes: 492 * 1024 * 1024 },
  { path: 'tokenizer/tokenizer_config.json', sizeBytes: 1024 },
  { path: 'tokenizer/vocab.json', sizeBytes: 1024 * 1024 },
  { path: 'tokenizer/merges.txt', sizeBytes: 525 * 1024 },
  { path: 'tokenizer/special_tokens_map.json', sizeBytes: 1024 },
  { path: 'unet/config.json', sizeBytes: 1024 },
  { path: 'unet/diffusion_pytorch_model.safetensors', sizeBytes: 3440 * 1024 * 1024 },
  { path: 'vae/config.json', sizeBytes: 1024 },
  { path: 'vae/diffusion_pytorch_model.safetensors', sizeBytes: 335 * 1024 * 1024 },
  { path: IMAGE_PREPROCESSOR_SUB_PATH, sizeBytes: IMAGE_PREPROCESSOR_SIZE_BYTES },
];

/** pip packages for the image engine. Torch comes from the CUDA 12.1
 *  wheel index (the default PyPI wheel is CPU-only); the rest come
 *  from PyPI.
 *
 *  v0.2.29 — `transformers` is installed EXPLICITLY, pinned:
 *  diffusers does NOT declare transformers as a hard dependency, so a
 *  bare `pip install diffusers` never installs it. Verified from PyPI
 *  metadata 2026-11-29: in diffusers 0.35.1 AND 0.43.0 (latest),
 *  transformers appears only under the test/dev extras
 *  ("transformers>=4.41.2; extra == \"test\""), never in the core
 *  requires_dist — and Hugging Face's own install docs install it
 *  separately (`pip install diffusers["torch"] transformers`). v0.2.28
 *  installed bare `diffusers` and checked only that torch + diffusers
 *  import (both succeed with transformers absent, because diffusers
 *  imports transformers lazily), so setup reported "ready" on a
 *  machine with no transformers at all and the first draw failed with
 *  diffusers' raw "requires transformers>=4.41.2 ... install it with
 *  pip" error.
 *
 *  Pins (both verified to exist on PyPI 2026-11-29): diffusers 0.35.1
 *  + transformers 4.57.1 — the SD 1.5 pipeline API the sidecar uses
 *  (from_pretrained with torch_dtype / safety_checker=None /
 *  requires_safety_checker=False, attention + VAE slicing) is as it
 *  was in this line, and Python 3.12 + torch 2.5.1 (CUDA 12.1 index)
 *  satisfy both (transformers 4.57.1 needs Python 3.9+ / torch 2.1+;
 *  diffusers 0.35.1 needs Python 3.8+). */
export const IMAGE_TORCH_PACKAGES = ['torch'] as const;
export const IMAGE_TORCH_INDEX_URL = 'https://download.pytorch.org/whl/cu121';
export const IMAGE_DIFFUSERS_PACKAGE = 'diffusers==0.35.1';
export const IMAGE_TRANSFORMERS_PACKAGE = 'transformers==4.57.1';
export const IMAGE_PIP_PACKAGES = [
  IMAGE_DIFFUSERS_PACKAGE,
  IMAGE_TRANSFORMERS_PACKAGE,
  'accelerate',
  'huggingface_hub',
] as const;

/** App data folder for image generation (models + temp files). */
export function imageDataDir(): string {
  return resourceDir(resolveDataDir(), 'image');
}

export function imageModelsDir(): string {
  return path.join(imageDataDir(), 'models');
}

export function imageModelDir(): string {
  return path.join(imageModelsDir(), IMAGE_MODEL_DIR_NAME);
}

/** File the app writes with the exact byte size of every model file
 *  it downloaded (from the server's Content-Length), next to the
 *  models folder — the Python sidecar reads the same file. A file
 *  that stopped 1 KB short must count as incomplete, not ready. */
export const IMAGE_EXPECTED_SIZES_FILE = 'expected-sizes.json';

/** Expected byte sizes by relative model path, recorded during
 *  download. {} when nothing was ever recorded (files downloaded by
 *  hand have no recorded size — existence is all there is to go on).
 *  The file lives INSIDE the model folder for the given model dir
 *  (an extra file the pipeline ignores), keyed to that folder — never
 *  a global path, so tests with a temp dir never read or pollute the
 *  real one. The Python sidecar reads the same file. */
export function expectedSizesPathFor(dir: string = imageModelDir()): string {
  return path.join(dir, IMAGE_EXPECTED_SIZES_FILE);
}

export function readExpectedSizes(dir: string = imageModelDir()): Record<string, number> {
  try {
    const file = expectedSizesPathFor(dir);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Record the exact size a model file must reach (server-reported
 *  total). Overwritten on every download start, so a changed upstream
 *  file self-corrects instead of leaving a stale expectation. */
export function recordExpectedSize(dir: string, relativePath: string, totalBytes: number): void {
  try {
    const file = expectedSizesPathFor(dir);
    const current = readExpectedSizes(dir);
    current[relativePath] = totalBytes;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
  } catch {
    // Diagnostics must never break a download.
  }
}

/** True when a model file exists and is complete: at least its
 *  recorded expected size when one is known, otherwise any non-empty
 *  file. A file 1 KB short of its expected size is incomplete. */
export function isModelFileComplete(
  absolutePath: string,
  expectedBytes: number | null,
): boolean {
  try {
    const size = fs.statSync(absolutePath).size;
    if (expectedBytes !== null && expectedBytes > 0) return size >= expectedBytes;
    return size > 0;
  } catch {
    return false;
  }
}

/** Key files the pipeline needs — the readiness check. v0.2.33:
 *  the image-processor settings file is required (its canonical
 *  repo path, feature_extractor/preprocessor_config.json): without
 *  it the loader refuses to start at all, as the 2026-11-29 19:02
 *  failure proved — a model with the 12 old files complete but this
 *  one missing is NOT ready. v0.2.34: the settings file counts at
 *  EITHER location (see isPreprocessorFileComplete) — the loader
 *  looks in feature_extractor/ first and falls back to the model
 *  root, and the root copy is the file the user was already given to
 *  place there by hand, so a root-only file is a ready model, not a
 *  missing one. */
export function imageModelRequiredFiles(dir: string = imageModelDir()): string[] {
  return [
    path.join(dir, 'model_index.json'),
    path.join(dir, 'unet', 'diffusion_pytorch_model.safetensors'),
    path.join(dir, 'vae', 'diffusion_pytorch_model.safetensors'),
    path.join(dir, 'text_encoder', 'model.safetensors'),
    path.join(dir, ...IMAGE_PREPROCESSOR_SUB_PATH.split('/')),
  ];
}

/** True when the image-processor settings file is present and complete
 *  at EITHER location the loader accepts (v0.2.34): the canonical
 *  feature_extractor/ path, or the model root.
 *
 *  Why either/or: diffusers 0.35.1 load_sub_model looks in
 *  <model_dir>/feature_extractor/ FIRST and only falls back to the
 *  model root when that subfolder is absent — so a root-only file
 *  satisfies the loader (proven 2026-11-29 19:15: the cat drew with
 *  ONLY the root file the user placed by hand). The v0.2.33 readiness
 *  check required the subfolder file only, so that same machine was
 *  judged "not ready" and the app sat at "still downloading" while
 *  the model would have loaded fine. A recorded expected size is
 *  honoured at each location when one is known; otherwise any
 *  non-empty file counts. Pure apart from the file stats. */
export function isPreprocessorFileComplete(dir: string, expected: Record<string, number>): boolean {
  return (
    isModelFileComplete(path.join(dir, ...IMAGE_PREPROCESSOR_SUB_PATH.split('/')), expected[IMAGE_PREPROCESSOR_SUB_PATH] ?? null) ||
    isModelFileComplete(path.join(dir, IMAGE_PREPROCESSOR_ROOT_PATH), expected[IMAGE_PREPROCESSOR_ROOT_PATH] ?? null)
  );
}

/** Copy the image-processor settings file between its two locations
 *  so BOTH are present (v0.2.34: two-way, was subfolder→root only in
 *  v0.2.33):
 *  - subfolder → root when the root copy is missing or incomplete —
 *    the location the 19:02 loader error itself names, and the file
 *    the user was already given to place there by hand.
 *  - root → subfolder when the subfolder copy is missing or
 *    incomplete — a root-only file (the hand-placed one) then also
 *    satisfies the canonical path, so every readiness check passes
 *    either way and no download is needed for it at all.
 *  Only a COMPLETE file is mirrored (a partial download must never
 *  become the other copy). Records the mirrored file's expected size
 *  so a later readiness check judges it by size, not existence.
 *  Returns true when the settings file is present and complete at
 *  either location afterwards. Never throws — a failed mirror is a
 *  missed convenience, never a broken download. */
export function ensureImageModelPreprocessorMirror(dir: string = imageModelDir()): boolean {
  try {
    const sub = path.join(dir, ...IMAGE_PREPROCESSOR_SUB_PATH.split('/'));
    const root = path.join(dir, IMAGE_PREPROCESSOR_ROOT_PATH);
    const expected = readExpectedSizes(dir);
    const subComplete = isModelFileComplete(sub, expected[IMAGE_PREPROCESSOR_SUB_PATH] ?? null);
    const rootComplete = isModelFileComplete(root, expected[IMAGE_PREPROCESSOR_ROOT_PATH] ?? null);
    if (subComplete && rootComplete) return true;
    if (subComplete) {
      const size = fs.statSync(sub).size;
      fs.mkdirSync(path.dirname(root), { recursive: true });
      fs.copyFileSync(sub, root);
      recordExpectedSize(dir, IMAGE_PREPROCESSOR_ROOT_PATH, size);
      logSetup(`Mirrored the picture-model image-processor settings to ${IMAGE_PREPROCESSOR_ROOT_PATH}.`);
      return true;
    }
    if (rootComplete) {
      const size = fs.statSync(root).size;
      fs.mkdirSync(path.dirname(sub), { recursive: true });
      fs.copyFileSync(root, sub);
      recordExpectedSize(dir, IMAGE_PREPROCESSOR_SUB_PATH, size);
      logSetup(`Mirrored the picture-model image-processor settings to ${IMAGE_PREPROCESSOR_SUB_PATH}.`);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Human-readable byte size for download progress — a 342-byte
 *  settings file reads "342 B of 342 B", not "0.0 MB of 0.0 MB". */
export function formatImageFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/** True when the model files are all present AND complete (v0.2.32:
 *  a file 1 KB short of its recorded size is not ready — the user's
 *  downloader stalled on the last ~1 KB of every file while the app
 *  still called the model ready). The verdict comes from the real
 *  files on disk, never from a stale download-state file. v0.2.34:
 *  the image-processor settings file counts at either location
 *  (isPreprocessorFileComplete) — a root-only file is ready. */
export function imageModelReady(dir: string = imageModelDir()): boolean {
  const expected = readExpectedSizes(dir);
  return imageModelRequiredFiles(dir).every((f) => {
    const rel = path.relative(dir, f).split(path.sep).join('/');
    if (rel === IMAGE_PREPROCESSOR_SUB_PATH) return isPreprocessorFileComplete(dir, expected);
    return isModelFileComplete(f, expected[rel] ?? null);
  });
}

/** Missing model files (relative paths) — the download list. A file
 *  counts as missing when it is absent OR short of its recorded
 *  expected size, so a truncated destination file is resumed instead
 *  of being reported as ready and left stalled. v0.2.34: the
 *  image-processor settings file is missing only when NEITHER
 *  location has a complete copy — a root-only file needs no download. */
export function missingImageModelFiles(dir: string = imageModelDir()): string[] {
  const expected = readExpectedSizes(dir);
  return IMAGE_MODEL_FILES.filter((f) => {
    if (f.path === IMAGE_PREPROCESSOR_SUB_PATH) return !isPreprocessorFileComplete(dir, expected);
    return !isModelFileComplete(path.join(dir, f.path), expected[f.path] ?? null);
  }).map((f) => f.path);
}

export interface ImageDownloadProgress {
  /** 0..1 overall (across all files). */
  progress: number | null;
  /** Plain-language detail for the UI, e.g. "unet (1.2 GB of 3.4 GB)". */
  detail: string;
}

function hfResolveUrl(relativePath: string): string {
  return `https://huggingface.co/${IMAGE_MODEL_REPO}/resolve/main/${relativePath}`;
}

/** The model-index URL the reachability check probes: the smallest
 *  file in the model (1 KB), fetched with a 1-byte Range. */
export const HF_MODEL_INDEX_URL = `https://huggingface.co/${IMAGE_MODEL_REPO}/resolve/main/model_index.json`;
/** How long the reachability check waits for an answer. */
export const HF_CHECK_TIMEOUT_MS = 15_000;
/** How long a model-file download may go without receiving any data
 *  before it is treated as stalled and retried (v0.2.31 Part D): a
 *  fetch with no timeout hangs forever on a stalled connection, so the
 *  background manager never gets the error it needs to retry — on the
 *  user's machine the ~4 GB download sat with no progress and no
 *  failure at all. */
export const IMAGE_DOWNLOAD_STALL_TIMEOUT_MS = 60_000;

export interface HuggingFaceCheck {
  reachable: boolean;
  /** Plain-language detail — never a URL, IP, or raw network error. */
  detail: string;
}

/** Verify the actual model source (Hugging Face) is reachable before
 *  the app declares anything about the picture download (v0.2.31 Part
 *  D). The model downloads from Hugging Face, NOT from Ollama — an
 *  Ollama check cannot verify this link, and the user must never be
 *  asked to check it by hand. A 1-byte Range GET is enough: any 2xx
 *  means the site answers. Pure except for the injected fetch. */
export async function checkHuggingFaceReachable(
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = HF_CHECK_TIMEOUT_MS,
): Promise<HuggingFaceCheck> {
  try {
    const res = await fetchImpl(HF_MODEL_INDEX_URL, {
      method: 'GET',
      headers: { Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    });
    if (res.ok) return { reachable: true, detail: 'The picture download site is reachable.' };
    if (res.status === 404) {
      return { reachable: false, detail: 'The picture model files are not available on the download site right now.' };
    }
    return { reachable: false, detail: `The picture download site answered with an error (HTTP ${res.status}).` };
  } catch {
    return {
      reachable: false,
      detail: 'I could not reach the picture download site — the internet connection or the site itself may be down.',
    };
  }
}

export interface ImageDownloadFileOptions {
  /** Stall-timeout override (unit tests use a short one). */
  stallTimeoutMs?: number;
}

/** Download one file with progress, writing to a .part file and
 *  renaming on success (a killed download never leaves a file that
 *  looks complete). Never throws without a plain reason.
 *
 *  v0.2.31 Part D — resume + stall detection:
 *  - A partial .part file resumes with an HTTP Range request instead
 *    of restarting from byte 0: the 3.4 GB unet file no longer loses
 *    hours of progress to a dropped connection. A server that ignores
 *    Range (200 instead of 206) or rejects it (416) restarts the file
 *    from zero.
 *  - No data for IMAGE_DOWNLOAD_STALL_TIMEOUT_MS aborts the fetch, so
 *    a stalled connection fails fast and the background manager retries
 *    instead of hanging forever with no progress and no error.
 *  - The finished file's size is checked against the size the server
 *    reported: a truncated download is an error (retried), never a
 *    file that looks complete and then fails at load time. */
export async function downloadImageModelFile(
  relativePath: string,
  dir: string,
  onFileProgress: (doneBytes: number, totalBytes: number) => void,
  fetchImpl: typeof fetch = fetch,
  opts: ImageDownloadFileOptions = {},
): Promise<void> {
  const dest = path.join(dir, relativePath);
  const part = `${dest}.part`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const stallTimeoutMs = opts.stallTimeoutMs ?? IMAGE_DOWNLOAD_STALL_TIMEOUT_MS;

  // A truncated DESTINATION file is resumed, not left stalled and not
  // reported as ready (v0.2.32): the user's downloader stopped 1 KB
  // short of every file, leaving complete-looking destinations the old
  // existence-only check called ready. When the recorded expected size
  // proves the destination is short, its own bytes become the partial
  // file, then the HTTP Range resumes from there. With no recorded
  // size (a file downloaded by hand) a present file is the best
  // evidence of completeness there is — it is left alone.
  const recorded = readExpectedSizes(dir)[relativePath] ?? null;
  let startByte = 0;
  try {
    const destSize = fs.statSync(dest).size;
    if (recorded === null && destSize > 0) {
      // No expected size on record: the present file counts as
      // complete (the missing-list judges it the same way).
      onFileProgress(destSize, destSize);
      return;
    }
    if (recorded !== null && destSize >= recorded) {
      // Already complete (a re-run racing a finished file) — nothing
      // to download.
      onFileProgress(destSize, recorded);
      return;
    }
    if (destSize > 0) {
      fs.renameSync(dest, part);
      startByte = destSize;
    }
  } catch {
    // No destination file — resume from the .part file instead.
    try {
      startByte = fs.statSync(part).size;
    } catch {
      startByte = 0;
    }
  }
  if (startByte === 0) {
    try {
      startByte = fs.statSync(part).size;
    } catch {
      startByte = 0;
    }
  }
  const controller = new AbortController();
  let stallTimer: NodeJS.Timeout | null = null;
  const armStallTimer = (): void => {
    if (stallTimer) clearTimeout(stallTimer);
    // Keep the deadline alive even when a stalled stream has no active handles.
    stallTimer = setTimeout(() => {
      controller.abort(
        new Error(`The download timed out — no data arrived for ${Math.round(stallTimeoutMs / 1000)} seconds.`),
      );
    }, stallTimeoutMs);
  };
  try {
    armStallTimer();
    const headers: Record<string, string> = {};
    if (startByte > 0) headers.Range = `bytes=${startByte}-`;
    let res = await fetchImpl(hfResolveUrl(relativePath), {
      redirect: 'follow',
      headers,
      signal: controller.signal,
    });
    if (res.status === 416 && startByte > 0) {
      // Range past EOF with a part at/over the recorded size means
      // the part IS the complete file (e.g. a prior size check
      // rejected it against a compressed content-length). Promote
      // it instead of re-downloading the whole file every draw.
      const recordedSize = readExpectedSizes(dir)[relativePath] ?? null;
      if (recordedSize !== null && startByte >= recordedSize) {
        fs.renameSync(part, dest);
        onFileProgress(startByte, startByte);
        return;
      }
      // The server cannot resume this range (the file changed, or the
      // part is longer than the file) — start the file over.
      try {
        fs.rmSync(part, { force: true });
      } catch {
        // Overwritten below.
      }
      startByte = 0;
      res = await fetchImpl(hfResolveUrl(relativePath), { redirect: 'follow', signal: controller.signal });
    }
    if (!res.ok || !res.body) {
      throw new Error(`Download failed (HTTP ${res.status}): ${relativePath}`);
    }
    const resumed = res.status === 206 && startByte > 0;
    if (!resumed) startByte = 0;
    // Content-Encoding (gzip/br): fetch yields decompressed bytes
    // but content-length counts compressed ones, so it is NOT the
    // file size. Trusting it rejected complete small files forever
    // (owner 2026-12-18: SD 1.5 "almost ready - last small file" on
    // every draw). Encoded responses get no size verdict; the
    // actual byte count is recorded on completion instead.
    const encoded = !!(res.headers.get('content-encoding') || '').trim();
    const reportedLength = encoded ? 0 : Number(res.headers.get('content-length') || 0);
    const total = reportedLength + startByte;
    // The server-reported total is the exact size this file must
    // reach — record it now, so a later restart judges completeness
    // against the real size instead of guessing from existence.
    if (total > 0) recordExpectedSize(dir, relativePath, total);
    // Report the resumed bytes at once: a 3.4 GB file resumed at 2 GB
    // shows its real progress immediately instead of 0% until the
    // next chunk arrives.
    onFileProgress(startByte, total);
    let done = startByte;
    const fileStream = createWriteStream(part, { flags: resumed ? 'a' : 'w' });
    const progressStream = new Transform({
      transform(chunk: Buffer, _encoding: BufferEncoding, callback: (err?: Error | null, data?: unknown) => void) {
        done += chunk.byteLength;
        armStallTimer();
        onFileProgress(done, total);
        callback(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
      progressStream,
      fileStream,
    );
    if (reportedLength > 0) {
      const finalSize = fs.statSync(part).size;
      if (finalSize !== total) {
        throw new Error(`Downloaded ${relativePath} is incomplete (${finalSize} of ${total} bytes) — retrying.`);
      }
    }
    const finalSize = fs.statSync(part).size;
    if (finalSize > 0) recordExpectedSize(dir, relativePath, finalSize);
    fs.renameSync(part, dest);
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
  }
}

/** Download every missing model file, with overall progress across
 *  all files. Files already present are skipped (a re-run after a
 *  killed download resumes where it left off). */
export async function downloadImageModelFiles(
  onProgress: (p: ImageDownloadProgress) => void,
  fetchImpl: typeof fetch = fetch,
  dir: string = imageModelDir(),
): Promise<void> {
  // v0.2.33: keep the root copy of the image-processor settings in
  // place even when nothing needs downloading — a machine that
  // already has the subfolder file still wants the root fallback.
  ensureImageModelPreprocessorMirror(dir);
  const missing = missingImageModelFiles(dir);
  if (missing.length === 0) {
    onProgress({ progress: 1, detail: 'Picture model is already downloaded.' });
    return;
  }
  const totalBytes = IMAGE_MODEL_FILES.reduce((sum, f) => sum + f.sizeBytes, 0);
  const remaining=IMAGE_MODEL_FILES.filter(f=>missing.includes(f.path));
  await checkResourceSpace(dir,remaining.reduce((n,f)=>n+f.sizeBytes,0)+Math.max(...remaining.map(f=>f.sizeBytes)));
  let doneBase = IMAGE_MODEL_FILES.filter((f) => !missing.includes(f.path)).reduce(
    (sum, f) => sum + f.sizeBytes,
    0,
  );
  for (const relativePath of missing) {
    const entry = IMAGE_MODEL_FILES.find((f) => f.path === relativePath);
    const expected = entry?.sizeBytes ?? 0;
    logSetup(`Downloading picture model file ${relativePath} from Hugging Face.`);
    await downloadImageModelFile(
      relativePath,
      dir,
      (done, total) => {
        const fileTotal = total > 0 ? total : expected;
        const overall = totalBytes > 0 ? (doneBase + done) / totalBytes : null;
        onProgress({
          progress: overall,
          detail:
            fileTotal > 0
              ? `${relativePath}: ${formatImageFileSize(done)} of ${formatImageFileSize(fileTotal)}`
              : `${relativePath}: ${formatImageFileSize(done)} downloaded`,
        });
      },
      fetchImpl,
    );
    doneBase += expected;
    logSetup(`Downloaded picture model file ${relativePath}.`);
    onProgress({ progress: totalBytes > 0 ? doneBase / totalBytes : null, detail: `Downloaded ${relativePath}.` });
  }
  // v0.2.33: a fresh download of the image-processor settings gets
  // its root mirror at once, so the next draw finds the file in both
  // places the loader looks.
  ensureImageModelPreprocessorMirror(dir);
}

/** Portable Python the sidecars use (installed by the voice setup).
 *  Null when it is not there yet — picture generation then needs the
 *  voice engine installed first (one click in Settings). */
export function imagePythonExe(): string | null {
  const exe = path.join(voicePythonDir(), 'python.exe');
  try {
    return fs.existsSync(exe) ? exe : null;
  } catch {
    return null;
  }
}

/** Transformers evidence the sidecar's --check reports (v0.2.32):
 *  the package actually imported, where it lives, what pip believes
 *  is installed, and every transformers copy on sys.path. The repair
 *  is driven by this evidence — pip saying "already satisfied" while
 *  the import fails means a stale copy shadows the installed one. */
export interface ImageEngineDiagnostics {
  importable?: boolean;
  file?: string | null;
  version?: string | null;
  dist_version?: string | null;
  purelib?: string | null;
  sys_path?: string[];
  packages?: Array<{ path: string; version: string | null }>;
  dist_infos?: Array<{ path: string; version: string | null }>;
  shadowed?: boolean;
  shadow_path?: string | null;
  reason?: string;
  engine_ok?: boolean;
  model_ready?: boolean;
}

/** Verdict of the image sidecar --check (v0.2.32): the engine
 *  verdict and the model verdict are SEPARATE — the old check
 *  conflated them, so a missing model looked like a broken engine and
 *  setup ran pip install / repair (no-ops for a missing model) and
 *  threw before the download manager ever started. */
export interface ImagePackagesCheck {
  /** Engine + model both ready (the old single verdict). */
  ok: boolean;
  /** torch + transformers + StableDiffusionPipeline really import. */
  engineOk: boolean;
  /** The model files are present and complete. */
  modelReady: boolean;
  /** Plain detail — sanitized, never a pip instruction. */
  detail: string;
  /** Transformers evidence (may be absent when the check itself
   *  could not run). */
  diagnostics: ImageEngineDiagnostics | null;
}

/** Run the image sidecar --check (fast, no model load) to see whether
 *  the engine packages import and the model files are ready. The
 *  detail is sanitized here (a non-JSON check output carries the raw
 *  sidecar text) — no caller may see a pip instruction. */
export function checkImagePackages(pythonExe: string, scriptPath: string): ImagePackagesCheck {
  try {
    const result = spawnSync(pythonExe, [scriptPath, '--check'], {
      encoding: 'utf8',
      timeout: 120_000,
      windowsHide: true,
    });
    const out = `${result.stdout ?? ''}`.trim();
    try {
      const parsed = JSON.parse(out) as {
        ok?: boolean;
        engineOk?: boolean;
        modelReady?: boolean;
        error?: string;
        diagnostics?: ImageEngineDiagnostics;
      };
      const diagnostics = (parsed.diagnostics ?? null) as ImageEngineDiagnostics | null;
      const engineOk = parsed.engineOk ?? parsed.ok ?? false;
      const modelReady = parsed.modelReady ?? false;
      if (parsed.ok) {
        return { ok: true, engineOk: true, modelReady: true, detail: 'Picture engine is installed.', diagnostics };
      }
      return {
        ok: false,
        engineOk,
        modelReady,
        detail: sanitizeImageError(parsed.error ?? 'The picture engine is not installed yet.'),
        diagnostics,
      };
    } catch {
      return {
        ok: false,
        engineOk: false,
        modelReady: false,
        detail: sanitizeImageError(out || 'The picture engine check gave no answer.'),
        diagnostics: null,
      };
    }
  } catch (e) {
    return {
      ok: false,
      engineOk: false,
      modelReady: false,
      detail: `Could not run the picture engine check: ${e instanceof Error ? e.message : String(e ?? '')}`,
      diagnostics: null,
    };
  }
}

/** Decide from the check's diagnostics whether a stale transformers
 *  copy shadows the installed one (v0.2.32). Pure, unit-tested. The
 *  sidecar computes the same verdict; this recomputes it from the
 *  reported fields so the repair never trusts a single flag. */
export function diagnoseEngineFailure(diagnostics: ImageEngineDiagnostics | null): {
  shadowed: boolean;
  reason: string;
  shadowPath: string | null;
} {
  const d = diagnostics ?? {};
  const noShadow = { shadowed: false, reason: '', shadowPath: null as string | null };
  if (!d || typeof d !== 'object') return noShadow;
  if (d.shadowed === true) {
    return {
      shadowed: true,
      reason: d.reason || 'A stale transformers copy shadows the installed one.',
      shadowPath: typeof d.shadow_path === 'string' ? d.shadow_path : null,
    };
  }
  const file = typeof d.file === 'string' ? d.file : null;
  const purelib = typeof d.purelib === 'string' ? d.purelib : null;
  const version = typeof d.version === 'string' ? d.version : null;
  const distVersion = typeof d.dist_version === 'string' ? d.dist_version : null;
  // The precise rule (mirrors the sidecar): the dist-info for the
  // installed version names the site-packages it belongs to — the
  // importable package must live in that same directory. Only when no
  // dist-info names the installed version do we fall back to the
  // purelib check.
  if (file && distVersion) {
    const matching = (d.dist_infos ?? []).find((x) => x?.version === distVersion);
    if (matching) {
      const expectedPkgDir = path.join(path.dirname(matching.path), 'transformers');
      const actualPkgDir = path.dirname(file);
      if (path.normalize(actualPkgDir) !== path.normalize(expectedPkgDir)) {
        return {
          shadowed: true,
          reason: `The transformers being imported lives at ${file}, but the installed transformers ${distVersion} lives at ${expectedPkgDir} — a stale copy shadows the installed one.`,
          shadowPath: actualPkgDir,
        };
      }
    } else if (purelib) {
      const normFile = path.normalize(file);
      const normLib = path.normalize(purelib);
      if (normFile !== normLib && !normFile.startsWith(normLib + path.sep)) {
        return {
          shadowed: true,
          reason: `The transformers being imported lives outside the Python site-packages (${file}) — a stale copy shadows the installed one.`,
          shadowPath: path.dirname(file),
        };
      }
    }
  }
  if (version && distVersion && version !== distVersion) {
    return {
      shadowed: true,
      reason: `The importable transformers is ${version} but the installed package is ${distVersion} — the importable copy is stale.`,
      shadowPath: file ? path.dirname(file) : null,
    };
  }
  const versions = new Set(
    (d.dist_infos ?? []).map((x) => x?.version).filter((v): v is string => typeof v === 'string' && !!v),
  );
  if (versions.size > 1) {
    return {
      shadowed: true,
      reason: `Several transformers installs exist with different versions: ${[...versions].sort().join(', ')}.`,
      shadowPath: null,
    };
  }
  return noShadow;
}

/** Repair a shadowed / stale transformers (v0.2.32): when the
 *  diagnostics name a shadowing transformers directory OUTSIDE the
 *  portable Python, remove that directory first — pip's --upgrade
 *  installs into site-packages and can never dislodge a copy that
 *  sits earlier on sys.path, which is exactly why "Requirement
 *  already satisfied: transformers==4.57.1" left the import failing.
 *  A stale package INSIDE site-packages is left for the force-upgrade
 *  below (pip overwrites it). Then force-upgrade the pinned pair.
 *  The caller re-runs the check in a FRESH sidecar process afterwards
 *  (checkImagePackages always spawns a new process) — ready is only
 *  reported after a real import succeeds. */
export async function repairShadowedTransformers(
  pythonExe: string,
  diagnostics: ImageEngineDiagnostics | null,
  onProgress: (p: { stage: string; detail: string; progress: number | null }) => void,
): Promise<void> {
  const found = diagnoseEngineFailure(diagnostics);
  if (found.shadowed && found.shadowPath) {
    const shadowDir = found.shadowPath;
    const pyDir = voicePythonDir();
    const insidePython =
      path.normalize(shadowDir) === path.normalize(pyDir) ||
      path.normalize(shadowDir).startsWith(path.normalize(pyDir) + path.sep);
    if (!insidePython && path.basename(shadowDir) === 'transformers') {
      try {
        if (fs.existsSync(shadowDir) && fs.statSync(shadowDir).isDirectory()) {
          logSetup(`Removing the shadowing transformers copy at ${shadowDir} (outside the portable Python).`);
          fs.rmSync(shadowDir, { recursive: true, force: true });
        }
      } catch (e) {
        logSetup(`Could not remove the shadowing transformers copy at ${shadowDir}: ${e instanceof Error ? e.message : String(e ?? '')}`);
      }
    } else {
      logSetup('The shadowing transformers lives inside the portable Python — the force-upgrade below overwrites it.');
    }
  }
  await repairImagePackages(onProgress);
}

/** Turn a failed pip run into a plain error for the user. runCommand's
 *  error carries the full command line ("... -m pip install ...") —
 *  that text must never reach the chat, the trace panel, or a toast,
 *  so it is reduced here to the exit code + a pointer at the install
 *  log (which already holds the full output). Pure, unit-tested. */
export function plainImageInstallError(e: unknown): Error {
  const raw = e instanceof Error ? e.message : String(e ?? '');
  const code = raw.match(/exited with code (\d+)/)?.[1];
  return new Error(
    code
      ? `The picture-engine install failed (exit ${code}). See setup-log.txt for the full output.`
      : 'The picture-engine install failed. See setup-log.txt for the full output.',
  );
}

/** Install the image engine packages with pip into the portable
 *  Python. Torch first (CUDA wheel index), then the rest from PyPI —
 *  including transformers, pinned (see IMAGE_PIP_PACKAGES: diffusers
 *  never installs it on its own). pip skips already-satisfied
 *  packages, so a re-run repairs a partial install instead of
 *  starting over. Throws a plain error (plainImageInstallError) —
 *  never the raw command line. */
export async function installImagePackages(
  onProgress: (p: { stage: string; detail: string; progress: number | null }) => void,
): Promise<void> {
  await checkResourceSpace(voicePythonDir(),5*1024**3);
  const pythonExe = imagePythonExe();
  if (!pythonExe) {
    throw new Error(
      'Picture generation needs the portable Python the voice engine uses. Install the voice engine from Settings first, then ask for a picture again.',
    );
  }
  const pyDir = voicePythonDir();
  logSetup('Installing picture engine packages (torch CUDA, diffusers, transformers)…');
  try {
    await runCommand(
      pythonExe,
      ['-m', 'pip', 'install', '--no-warn-script-location', '--disable-pip-version-check', '--index-url', IMAGE_TORCH_INDEX_URL, ...IMAGE_TORCH_PACKAGES],
      pyDir,
      onProgress,
      'image',
      'Installing the picture engine (torch)… This takes several minutes — the install is still working while no new lines appear.',
    );
    await runCommand(
      pythonExe,
      ['-m', 'pip', 'install', '--no-warn-script-location', '--disable-pip-version-check', ...IMAGE_PIP_PACKAGES],
      pyDir,
      onProgress,
      'image',
      'Installing the picture engine (diffusers, transformers)…',
    );
  } catch (e) {
    throw plainImageInstallError(e);
  }
  logSetup('Picture engine packages installed (torch, diffusers==0.35.1, transformers==4.57.1, accelerate, huggingface_hub).');
}

/** Repair a broken picture engine (v0.2.29): force-upgrade the two
 *  pinned packages. This is what fixes a machine where an earlier
 *  setup left diffusers installed but transformers missing or stale
 *  (v0.2.28's setup did exactly that): the plain install above may
 *  report success while a shadowing old transformers survives, so the
 *  repair re-asserts the pinned pair explicitly. Same plain-error
 *  rule as the install. */
export async function repairImagePackages(
  onProgress: (p: { stage: string; detail: string; progress: number | null }) => void,
): Promise<void> {
  const pythonExe = imagePythonExe();
  if (!pythonExe) {
    throw new Error(
      'Picture generation needs the portable Python the voice engine uses. Install the voice engine from Settings first, then ask for a picture again.',
    );
  }
  logSetup('Repairing the picture engine (upgrading transformers + diffusers to the pinned versions)…');
  try {
    await runCommand(
      pythonExe,
      ['-m', 'pip', 'install', '--upgrade', '--no-warn-script-location', '--disable-pip-version-check', IMAGE_TRANSFORMERS_PACKAGE, IMAGE_DIFFUSERS_PACKAGE],
      voicePythonDir(),
      onProgress,
      'image',
      'Repairing the picture engine (transformers, diffusers)…',
    );
  } catch (e) {
    throw plainImageInstallError(e);
  }
  logSetup('Picture engine repair done (transformers==4.57.1, diffusers==0.35.1).');
}

/** Models Ollama currently has loaded in VRAM (GET /api/ps), or []
 *  when Ollama is not answering — unloading is best-effort, never a
 *  blocker. `fetchImpl` is a test seam. */
export async function listLoadedOllamaModels(
  baseUrl = 'http://127.0.0.1:11434',
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  try {
    const res = await fetchImpl(`${baseUrl}/api/ps`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return [];
    const json = (await res.json()) as { models?: Array<{ name?: string }> };
    return (json.models ?? []).map((m) => m.name ?? '').filter(Boolean);
  } catch {
    return [];
  }
}

/** Unload every Ollama model from VRAM (`ollama stop <name>`) so the
 *  ~4 GB image model fits next to nothing on a 12 GB card. Best
 *  effort: a model that cannot be stopped is logged and skipped —
 *  generation then either still fits or fails plainly with an
 *  out-of-memory message. Returns the names that were stopped. */
export async function unloadOllamaModels(
  fetchImpl: typeof fetch = fetch,
  spawnFn: (binary: string, args: string[]) => { status: number | null } = (binary, args) =>
    spawnSync(binary, args, { encoding: 'utf8', timeout: 60_000, windowsHide: true }),
): Promise<string[]> {
  const binary = findOllamaBinary();
  if (!binary) {
    logSetup('Could not unload Ollama models before drawing: the ollama binary was not found.');
    return [];
  }
  const loaded = await listLoadedOllamaModels('http://127.0.0.1:11434', fetchImpl);
  const stopped: string[] = [];
  for (const name of loaded) {
    try {
      const result = spawnFn(binary, ['stop', name]);
      if (result.status === 0) {
        stopped.push(name);
        logSetup(`Unloaded Ollama model ${name} to free video memory for picture generation.`);
      } else {
        logSetup(`Could not unload Ollama model ${name} (ollama stop exit ${String(result.status)}). Continuing anyway.`);
      }
    } catch (e) {
      logSetup(`Could not unload Ollama model ${name}: ${e instanceof Error ? e.message : String(e ?? '')}. Continuing anyway.`);
    }
  }
  return stopped;
}

/** Reload the chat model after picture generation (v0.2.33): drawing
 *  unloads the chat model with `ollama stop` to free VRAM, and the
 *  caption call right after then 404s ("Ollama chat failed (404)")
 *  because the lazy reload has not happened — on 2026-11-29 19:22
 *  that 404 turned a successfully drawn picture into a red error
 *  bubble and the user never saw his picture. Check whether the model
 *  is loaded first (GET /api/ps, cheap); only when it is not, trigger
 *  a load with a minimal chat call, retrying once on a 404 (the load
 *  may still be spinning up). Returns true when a load was triggered,
 *  false when the model was already loaded or the warm-up failed — it
 *  never throws, so a failed warm-up degrades to the plain-caption
 *  safety net in the turn handler instead of failing the turn. Deps
 *  are injectable for unit tests. v0.2.35: when the warm call fails,
 *  the picture pipeline is the prime suspect (it still holds ~4 GB
 *  VRAM after the draw — on 2026-12-01 the next chat turn failed for
 *  exactly this reason), so a failed attempt first releases the
 *  picture pipeline (releaseImagePipeline) and tries once more
 *  instead of giving up silently. */
export interface WarmChatModelDeps {
  listLoaded?: () => Promise<string[]>;
  warmCall?: (model: string, signal?: AbortSignal) => Promise<unknown>;
  retryDelayMs?: number;
  onReloading?: () => void;
  /** Free the picture pipeline's video memory before a retry
   *  (v0.2.35): the pipeline still holds ~4 GB after a draw, and the
   *  9.3 GB chat model cannot load back onto a 12 GB card while it
   *  does. Best effort — a release that fails is logged, not fatal. */
  releaseImagePipeline?: () => Promise<void>;
}

export async function warmChatModelAfterImage(
  model: string,
  signal?: AbortSignal,
  deps: WarmChatModelDeps = {},
): Promise<boolean> {
  const listLoaded = deps.listLoaded ?? listLoadedOllamaModels;
  const warmCall =
    deps.warmCall ??
    ((m: string, s?: AbortSignal) => {
      const timeout = AbortSignal.timeout(180_000);
      const combined = s ? AbortSignal.any([s, timeout]) : timeout;
      return ollamaChatStream({ model: m, messages: [{ role: 'user', content: 'ping' }], signal: combined });
    });
  const retryDelayMs = deps.retryDelayMs ?? 2000;
  try {
    const loaded = await listLoaded();
    const isLoaded = loaded.some(
      (name) => name === model || name.startsWith(`${model}:`) || model.startsWith(`${name}:`),
    );
    if (isLoaded) return false;
    deps.onReloading?.();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await warmCall(model, signal);
        return true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e ?? '');
        if (attempt === 0) {
          // First attempt failed: the picture pipeline may still hold
          // the video memory the chat model needs (v0.2.35 — the
          // 2026-12-01 "couldn't be reached" after a draw). Free it
          // and try once more; without a release hook, only a 404
          // (the load still spinning up) earns the retry.
          if (deps.releaseImagePipeline) {
            try {
              await deps.releaseImagePipeline();
            } catch {
              // Best effort — the retry runs either way.
            }
            logSetup('Chat model reload failed — freed the picture model video memory, retrying once.');
          } else if (/Ollama chat failed \(404\)/.test(msg)) {
            logSetup('Chat model reload hit a 404 — the load may still be spinning up, retrying once.');
          } else {
            throw e;
          }
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
          continue;
        }
        throw e;
      }
    }
    // Unreachable in practice (the second attempt either returns or
    // throws) — kept so the function always returns a boolean.
    return false;
  } catch (e) {
    logSetup(
      `Could not reload the chat model after drawing (the caption may fall back to a plain line): ${e instanceof Error ? e.message : String(e ?? '')}`,
    );
    return false;
  }
}

/** Dated filename for a generated picture in ZEN Files. */
export function imageFileName(now: Date = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .slice(0, 15);
  return `${IMAGE_FILE_PREFIX}${stamp}.png`;
}

/** Where a generated picture is saved (the dedicated output folder). */
export function imageOutputPath(now: Date = new Date()): string {
  const folder = resolveOutputFolder().folder;
  return path.join(folder, imageFileName(now));
}
