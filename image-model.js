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
import { spawnSync } from 'node:child_process';
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { findOllamaBinary } from './ollama-heal.js';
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
/** Files the diffusers pipeline needs, with approximate sizes (bytes)
 *  for progress weighting. The safety checker is NOT downloaded: the
 *  model_index for this repo lists safety_checker as null, and the
 *  sidecar runs with safety_checker=None. */
export const IMAGE_MODEL_FILES = [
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
export const IMAGE_TORCH_PACKAGES = ['torch'];
export const IMAGE_TORCH_INDEX_URL = 'https://download.pytorch.org/whl/cu121';
export const IMAGE_DIFFUSERS_PACKAGE = 'diffusers==0.35.1';
export const IMAGE_TRANSFORMERS_PACKAGE = 'transformers==4.57.1';
export const IMAGE_PIP_PACKAGES = [
    IMAGE_DIFFUSERS_PACKAGE,
    IMAGE_TRANSFORMERS_PACKAGE,
    'accelerate',
    'huggingface_hub',
];
/** App data folder for image generation (models + temp files). */
export function imageDataDir() {
    return path.join(app.getPath('userData'), 'image');
}
export function imageModelsDir() {
    return path.join(imageDataDir(), 'models');
}
export function imageModelDir() {
    return path.join(imageModelsDir(), IMAGE_MODEL_DIR_NAME);
}
/** Key files the pipeline needs — the readiness check. */
export function imageModelRequiredFiles(dir = imageModelDir()) {
    return [
        path.join(dir, 'model_index.json'),
        path.join(dir, 'unet', 'diffusion_pytorch_model.safetensors'),
        path.join(dir, 'vae', 'diffusion_pytorch_model.safetensors'),
        path.join(dir, 'text_encoder', 'model.safetensors'),
    ];
}
/** True when the model files are all present. */
export function imageModelReady(dir = imageModelDir()) {
    return imageModelRequiredFiles(dir).every((f) => {
        try {
            return fs.statSync(f).isFile();
        }
        catch {
            return false;
        }
    });
}
/** Missing model files (relative paths) — the download list. */
export function missingImageModelFiles(dir = imageModelDir()) {
    return IMAGE_MODEL_FILES.filter((f) => {
        try {
            return !fs.statSync(path.join(dir, f.path)).isFile();
        }
        catch {
            return true;
        }
    }).map((f) => f.path);
}
function hfResolveUrl(relativePath) {
    return `https://huggingface.co/${IMAGE_MODEL_REPO}/resolve/main/${relativePath}`;
}
/** Download one file with progress, writing to a .part file and
 *  renaming on success (a killed download never leaves a file that
 *  looks complete). Never throws without a plain reason. */
export async function downloadImageModelFile(relativePath, dir, onFileProgress, fetchImpl = fetch) {
    const dest = path.join(dir, relativePath);
    const part = `${dest}.part`;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const res = await fetchImpl(hfResolveUrl(relativePath), { redirect: 'follow' });
    if (!res.ok || !res.body) {
        throw new Error(`Download failed (HTTP ${res.status}): ${relativePath}`);
    }
    const total = Number(res.headers.get('content-length') || 0);
    let done = 0;
    const fileStream = createWriteStream(part);
    const progressStream = new Transform({
        transform(chunk, _encoding, callback) {
            done += chunk.byteLength;
            onFileProgress(done, total);
            callback(null, chunk);
        },
    });
    await pipeline(Readable.fromWeb(res.body), progressStream, fileStream);
    fs.renameSync(part, dest);
}
/** Download every missing model file, with overall progress across
 *  all files. Files already present are skipped (a re-run after a
 *  killed download resumes where it left off). */
export async function downloadImageModelFiles(onProgress, fetchImpl = fetch, dir = imageModelDir()) {
    const missing = missingImageModelFiles(dir);
    if (missing.length === 0) {
        onProgress({ progress: 1, detail: 'Picture model is already downloaded.' });
        return;
    }
    const totalBytes = IMAGE_MODEL_FILES.reduce((sum, f) => sum + f.sizeBytes, 0);
    let doneBase = IMAGE_MODEL_FILES.filter((f) => !missing.includes(f.path)).reduce((sum, f) => sum + f.sizeBytes, 0);
    for (const relativePath of missing) {
        const entry = IMAGE_MODEL_FILES.find((f) => f.path === relativePath);
        const expected = entry?.sizeBytes ?? 0;
        logSetup(`Downloading picture model file ${relativePath} from Hugging Face.`);
        await downloadImageModelFile(relativePath, dir, (done, total) => {
            const fileTotal = total > 0 ? total : expected;
            const overall = totalBytes > 0 ? (doneBase + done) / totalBytes : null;
            onProgress({
                progress: overall,
                detail: fileTotal > 0
                    ? `${relativePath}: ${(done / 1024 / 1024).toFixed(1)} MB of ${(fileTotal / 1024 / 1024).toFixed(1)} MB`
                    : `${relativePath}: ${(done / 1024 / 1024).toFixed(1)} MB downloaded`,
            });
        }, fetchImpl);
        doneBase += expected;
        logSetup(`Downloaded picture model file ${relativePath}.`);
        onProgress({ progress: totalBytes > 0 ? doneBase / totalBytes : null, detail: `Downloaded ${relativePath}.` });
    }
}
/** Portable Python the sidecars use (installed by the voice setup).
 *  Null when it is not there yet — picture generation then needs the
 *  voice engine installed first (one click in Settings). */
export function imagePythonExe() {
    const exe = path.join(voicePythonDir(), 'python.exe');
    try {
        return fs.existsSync(exe) ? exe : null;
    }
    catch {
        return null;
    }
}
/** Run the image sidecar --check (fast, no model load) to see whether
 *  the engine packages import. Returns the sidecar's verdict. */
export function checkImagePackages(pythonExe, scriptPath) {
    try {
        const result = spawnSync(pythonExe, [scriptPath, '--check'], {
            encoding: 'utf8',
            timeout: 120_000,
            windowsHide: true,
        });
        const out = `${result.stdout ?? ''}`.trim();
        try {
            const parsed = JSON.parse(out);
            if (parsed.ok)
                return { ok: true, detail: 'Picture engine is installed.' };
            return { ok: false, detail: parsed.error ?? 'The picture engine is not installed yet.' };
        }
        catch {
            return { ok: false, detail: out || 'The picture engine check gave no answer.' };
        }
    }
    catch (e) {
        return { ok: false, detail: `Could not run the picture engine check: ${e instanceof Error ? e.message : String(e ?? '')}` };
    }
}
/** Turn a failed pip run into a plain error for the user. runCommand's
 *  error carries the full command line ("... -m pip install ...") —
 *  that text must never reach the chat, the trace panel, or a toast,
 *  so it is reduced here to the exit code + a pointer at the install
 *  log (which already holds the full output). Pure, unit-tested. */
export function plainImageInstallError(e) {
    const raw = e instanceof Error ? e.message : String(e ?? '');
    const code = raw.match(/exited with code (\d+)/)?.[1];
    return new Error(code
        ? `The picture-engine install failed (exit ${code}). See setup-log.txt for the full output.`
        : 'The picture-engine install failed. See setup-log.txt for the full output.');
}
/** Install the image engine packages with pip into the portable
 *  Python. Torch first (CUDA wheel index), then the rest from PyPI —
 *  including transformers, pinned (see IMAGE_PIP_PACKAGES: diffusers
 *  never installs it on its own). pip skips already-satisfied
 *  packages, so a re-run repairs a partial install instead of
 *  starting over. Throws a plain error (plainImageInstallError) —
 *  never the raw command line. */
export async function installImagePackages(onProgress) {
    const pythonExe = imagePythonExe();
    if (!pythonExe) {
        throw new Error('Picture generation needs the portable Python the voice engine uses. Install the voice engine from Settings first, then ask for a picture again.');
    }
    const pyDir = voicePythonDir();
    logSetup('Installing picture engine packages (torch CUDA, diffusers, transformers)…');
    try {
        await runCommand(pythonExe, ['-m', 'pip', 'install', '--no-warn-script-location', '--disable-pip-version-check', '--index-url', IMAGE_TORCH_INDEX_URL, ...IMAGE_TORCH_PACKAGES], pyDir, onProgress, 'image', 'Installing the picture engine (torch)… This takes several minutes — the install is still working while no new lines appear.');
        await runCommand(pythonExe, ['-m', 'pip', 'install', '--no-warn-script-location', '--disable-pip-version-check', ...IMAGE_PIP_PACKAGES], pyDir, onProgress, 'image', 'Installing the picture engine (diffusers, transformers)…');
    }
    catch (e) {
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
export async function repairImagePackages(onProgress) {
    const pythonExe = imagePythonExe();
    if (!pythonExe) {
        throw new Error('Picture generation needs the portable Python the voice engine uses. Install the voice engine from Settings first, then ask for a picture again.');
    }
    logSetup('Repairing the picture engine (upgrading transformers + diffusers to the pinned versions)…');
    try {
        await runCommand(pythonExe, ['-m', 'pip', 'install', '--upgrade', '--no-warn-script-location', '--disable-pip-version-check', IMAGE_TRANSFORMERS_PACKAGE, IMAGE_DIFFUSERS_PACKAGE], voicePythonDir(), onProgress, 'image', 'Repairing the picture engine (transformers, diffusers)…');
    }
    catch (e) {
        throw plainImageInstallError(e);
    }
    logSetup('Picture engine repair done (transformers==4.57.1, diffusers==0.35.1).');
}
/** Models Ollama currently has loaded in VRAM (GET /api/ps), or []
 *  when Ollama is not answering — unloading is best-effort, never a
 *  blocker. `fetchImpl` is a test seam. */
export async function listLoadedOllamaModels(baseUrl = 'http://127.0.0.1:11434', fetchImpl = fetch) {
    try {
        const res = await fetchImpl(`${baseUrl}/api/ps`, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok)
            return [];
        const json = (await res.json());
        return (json.models ?? []).map((m) => m.name ?? '').filter(Boolean);
    }
    catch {
        return [];
    }
}
/** Unload every Ollama model from VRAM (`ollama stop <name>`) so the
 *  ~4 GB image model fits next to nothing on a 12 GB card. Best
 *  effort: a model that cannot be stopped is logged and skipped —
 *  generation then either still fits or fails plainly with an
 *  out-of-memory message. Returns the names that were stopped. */
export async function unloadOllamaModels(fetchImpl = fetch, spawnFn = (binary, args) => spawnSync(binary, args, { encoding: 'utf8', timeout: 60_000, windowsHide: true })) {
    const binary = findOllamaBinary();
    if (!binary) {
        logSetup('Could not unload Ollama models before drawing: the ollama binary was not found.');
        return [];
    }
    const loaded = await listLoadedOllamaModels('http://127.0.0.1:11434', fetchImpl);
    const stopped = [];
    for (const name of loaded) {
        try {
            const result = spawnFn(binary, ['stop', name]);
            if (result.status === 0) {
                stopped.push(name);
                logSetup(`Unloaded Ollama model ${name} to free video memory for picture generation.`);
            }
            else {
                logSetup(`Could not unload Ollama model ${name} (ollama stop exit ${String(result.status)}). Continuing anyway.`);
            }
        }
        catch (e) {
            logSetup(`Could not unload Ollama model ${name}: ${e instanceof Error ? e.message : String(e ?? '')}. Continuing anyway.`);
        }
    }
    return stopped;
}
/** Dated filename for a generated picture in OpenBuddy Files. */
export function imageFileName(now = new Date()) {
    const stamp = now
        .toISOString()
        .replace(/[-:]/g, '')
        .replace('T', '-')
        .slice(0, 15);
    return `${IMAGE_FILE_PREFIX}${stamp}.png`;
}
/** Where a generated picture is saved (the dedicated output folder). */
export function imageOutputPath(now = new Date()) {
    const folder = resolveOutputFolder().folder;
    return path.join(folder, imageFileName(now));
}
