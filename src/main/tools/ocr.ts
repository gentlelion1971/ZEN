// OCR for image files (tesseract.js, pure JS/WASM, runs fully locally).
// Reads printed text out of PNG/JPG images, e.g. a photo of a swim schedule
// or a scanned school letter attached to an email. No cloud, no uploads.
// The language data (eng ~5 MB, chi_sim ~12 MB, chi_tra ~12 MB) is
// downloaded once during first-run setup (or later in Settings, or by the
// background downloader) and stored under the app data folder; after that
// OCR works offline.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Worker } from 'tesseract.js';

// tesseract.js v7 is a CommonJS module whose entry re-exports through a
// spread (`...Tesseract`), so Node's ESM loader cannot resolve named
// imports from it: `import { createWorker }` throws at startup and kills
// the whole main process. Load it through createRequire instead, which
// returns the full exports object regardless of static analysability.
const require = createRequire(import.meta.url);
const { createWorker } = require('tesseract.js') as typeof import('tesseract.js');
import {resourceDir} from '../resource-storage.js';
import * as store from '../store.js';

// OCR languages: English + Simplified and Traditional Chinese.
// English-only OCR returned garbage ASCII for a photo of handwritten
// Chinese (user screenshot, second PC, 2026-11-29). The vision model
// is still the primary reader for Chinese text in photos — it reads
// Chinese — OCR is the backup, and it must at least try in Chinese.
// Honest limit: this is PRINTED Chinese. Handwritten Chinese still
// defeats tesseract most of the time; the vision path is the one that
// must work for handwriting.
export const OCR_LANG = 'eng+chi_sim+chi_tra';
export const OCR_LANG_CODES = ['eng', 'chi_sim', 'chi_tra'] as const;
/** Legacy constant; OCR output is no longer truncated. */
export const OCR_TEXT_LIMIT = 6000;
/** Per-image OCR time budget; a stuck worker is dropped and recreated. */
const OCR_TIMEOUT_MS = 120_000;

/** Folder holding the OCR language data (eng/chi_sim/chi_tra.traineddata). */
export function ocrDataDir(): string {
  return resourceDir(store.getDataDir(), 'ocr');
}

/** True when all OCR language data files are present on disk. The
 *  download is per-language, so a machine that already has eng (from
 *  an older version) still downloads chi_sim and chi_tra on the next
 *  check. */
export function ocrDataReady(): boolean {
  try {
    return OCR_LANG_CODES.every((code) => fs.existsSync(path.join(ocrDataDir(), `${code}.traineddata`)));
  } catch {
    return false;
  }
}

/**
 * Resolve the tesseract.js node worker script to a real filesystem path.
 * In a packaged Electron app the package lives inside app.asar, but
 * worker_threads cannot load a script from inside an asar archive, so
 * electron-builder unpacks tesseract.js (see asarUnpack) and the path is
 * rewritten to app.asar.unpacked. Returns undefined when the script cannot
 * be found, in which case the caller must fail cleanly: falling back to
 * tesseract's default (asar) worker path does NOT work — the worker thread
 * cannot resolve the worker script's relative requires (e.g.
 * `./utils/dump`) from inside an asar archive, and that failure escapes as
 * an uncaught exception that kills the whole main process (v0.2.2 on the
 * user's machine: "Cannot find module './utils/dump'"). The check covers
 * both the worker script and its `utils/dump.js`, the file that actually
 * failed to resolve there, so a partially extracted install is caught here
 * instead of crashing the app.
 */
function resolveWorkerPath(): string | undefined {
  try {
    const req = createRequire(import.meta.url);
    const pkgJson = req.resolve('tesseract.js/package.json');
    const workerScriptDir = path.join(
      path.dirname(pkgJson),
      'src',
      'worker-script',
    );
    const workerPath = path.join(workerScriptDir, 'node', 'index.js');
    const dumpPath = path.join(workerScriptDir, 'utils', 'dump.js');
    const asar = `app.asar${path.sep}`;
    const rewrite = (p: string): string =>
      p.includes(asar) ? p.replace(asar, `app.asar.unpacked${path.sep}`) : p;
    const unpackedWorker = rewrite(workerPath);
    const unpackedDump = rewrite(dumpPath);
    if (fs.existsSync(unpackedWorker) && fs.existsSync(unpackedDump)) {
      return unpackedWorker;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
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

let cachedWorker: Worker | null = null;
let prepareData:(()=>Promise<boolean>)|undefined;
export function setOcrDataProvider(provider:()=>Promise<boolean>){prepareData=provider;}

/** Lazily create (and reuse) one OCR worker. The worker loads the WASM
 *  core and the language data (English + Chinese) once, then stays warm
 *  for later images in the same session. */
async function getWorker(): Promise<Worker> {
  if (cachedWorker) return cachedWorker;
  if (!ocrDataReady() && prepareData)await prepareData();
  if (!ocrDataReady()) {
    throw new Error(
      'OCR language data is not downloaded yet. Download it in Settings (Email attachments) ' +
        'or run the first-run setup again — it needs internet once, then works offline.',
    );
  }
  const options: Parameters<typeof createWorker>[2] = {
    // Setup already stores the data locally. Never load or write a second copy in the working directory.
    cacheMethod: 'none',
    langPath: ocrDataDir(),
    gzip: false,
  };
  const workerPath = resolveWorkerPath();
  if (!workerPath) {
    // Do NOT let tesseract.js fall back to its default worker path: in a
    // packaged app that points inside app.asar, and a worker thread cannot
    // resolve the worker script's relative requires from there — the load
    // failure escapes as an uncaught exception and kills the whole app
    // (v0.2.2: "Cannot find module './utils/dump'"). A missing worker
    // script means the install is incomplete; fail this OCR call cleanly
    // so the app keeps running, and tell the user to re-extract the app.
    throw new Error(
      'OCR worker files are missing from this install (the app folder was ' +
        'probably extracted incompletely). Delete the app folder, extract ' +
        'the downloaded ZIP again, and relaunch ZEN.',
    );
  }
  options.workerPath = workerPath;
  cachedWorker = await createWorker(OCR_LANG, undefined, options);
  return cachedWorker;
}

/** Extract the printed text of an image file, plus tesseract's confidence
 *  (0-100). Returns full text with original extracted whitespace. */
export async function recognizeImage(imagePath: string | Buffer): Promise<{ text: string; confidence: number }> {
  const worker = await getWorker().catch((error: unknown) => {
    cachedWorker = null;
    throw error;
  });
  try {
    const result = await withTimeout(
      worker.recognize(imagePath,Buffer.isBuffer(imagePath)?{rotateAuto:true}:{}),
      OCR_TIMEOUT_MS,
      'OCR timed out after 120 seconds.',
    );
    const raw = (result.data.text ?? '');
    return {
      text: raw,
      confidence: result.data.confidence ?? 0,
    };
  } catch (error) {
    // A failed worker is unusable afterwards; drop it so the next call
    // starts fresh instead of failing the same way.
    try {
      await worker.terminate();
    } catch {
      // Ignore termination errors.
    }
    cachedWorker = null;
    throw error;
  }
}

/** Shut the cached OCR worker down (called on app quit). */
export async function terminateOcr(): Promise<void> {
  if (cachedWorker) {
    try {
      await cachedWorker.terminate();
    } catch {
      // Ignore termination errors.
    }
    cachedWorker = null;
  }
}
