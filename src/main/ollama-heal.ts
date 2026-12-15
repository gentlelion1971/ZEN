// Self-healing for the chat model at send time (v0.2.24).
//
// Fresh-machine failure (user screenshot, second PC, 2026-11-29): the
// selected chat model was not installed there, so the turn died with a
// raw "Error: Ollama chat failed (404)". Product principle: ZEN
// solves it on its own instead of asking the user to step in. So before
// a chat turn runs, this module makes sure the model is usable:
//   1. Ollama not running -> start it (ollama serve) and wait for it.
//   2. Selected model not installed -> pull it automatically, with
//      plain-language progress, and retry the turn with it.
//   2b. Selected model installed but NOT LOADED (v0.2.35) -> load it
//      now with a minimal chat call, with plain progress. A
//      stopped-but-installed model used to pass the /api/tags check
//      and then 404/500 on the turn's /api/chat — on 2026-12-01 the
//      chat model was unloaded for a draw and never came back, so the
//      very next message failed with "couldn't be reached". A load
//      that fails frees the picture pipeline's video memory and tries
//      once more before failing plainly.
//   3. Pull fails -> fall back to an installed model that fits, and say
//      plainly which model answered instead.
//   4. Nothing installed and no pull -> a plain-language error, never a
//      raw 404.
// The registry-qualified install name counts as installed (a pull via
// registry.ollama.com installs under the full name — see
// ollama-registry.ts), and the EXACT installed tag is what the chat call
// must use.
// All code, comments, log messages and docs in this project are English only.

import { spawn } from './background-process.js';
import fs from 'node:fs';
import path from 'node:path';
import { findInstalledTagName } from './ollama-registry.js';
import { mapOllamaChatError, ollamaBaseUrl, DEFAULT_NUM_CTX } from './ollama.js';
import { checkOllama, findInstalledTag, waitForOllama } from './setup.js';
import { pullModel } from './setup.js';
import { DEFAULT_MODEL } from './setup.js';
import { logSetup } from './setup.js';

/** Dependencies of ensureChatModelReady, injectable so unit tests can
 *  drive every branch without Ollama. Production passes the real ones. */
export interface HealDeps {
  checkOllama: () => Promise<{ available: boolean; models: string[] }>;
  waitForOllama: (
    timeoutMs: number,
    onProgress?: (p: { stage: string; detail: string; progress: number | null }) => void,
  ) => Promise<boolean>;
  pullModel: (
    model: string,
    onProgress: (p: { stage: string; detail: string; progress: number | null }) => void,
  ) => Promise<void>;
  findInstalledTag: (model: string) => Promise<string | null>;
  /** Start the Ollama server. Defaults to startOllamaServer. */
  startServer?: () => boolean;
  /** Models currently loaded in VRAM (GET /api/ps, cheap).
   *  Defaults to the real /api/ps call. */
  listLoaded?: () => Promise<string[]>;
  /** Load a model with a minimal chat call — proves it ANSWERS, not
   *  just that it is listed. Defaults to a ping chat call (3 min
   *  timeout). */
  loadModel?: (model: string, signal?: AbortSignal) => Promise<void>;
  /** Free the picture pipeline's video memory before retrying a
   *  failed load (v0.2.35). Defaults to none — the main process
   *  passes the image sidecar's release. Best effort. */
  releaseImagePipeline?: () => Promise<void>;
}

export const realHealDeps: HealDeps = {
  checkOllama,
  waitForOllama,
  pullModel,
  findInstalledTag,
  startServer: () => startOllamaServer(),
  listLoaded: () => listLoadedOllamaModels(),
  loadModel: (model, signal) => loadModelWithoutGeneration(model, signal),
};

export interface HealResult {
  /** Exact tag to use for the chat call (the installed tag, which may
   *  be registry-qualified, or a fallback model). */
  model: string;
  /** True when this call downloaded the model first. */
  downloaded: boolean;
  /** The requested model when a different installed model answered
   *  instead (null when the requested model itself is used). */
  fallbackFrom: string | null;
  /** True when this call LOADED the model into VRAM first (v0.2.35)
   *  — false when it was already loaded and answering. */
  loaded: boolean;
}

/** Models currently loaded in VRAM (GET /api/ps, cheap). [] on any
 *  failure — the caller then tries a load instead of failing. Kept
 *  here (not imported from image-model.ts) because image-model.ts
 *  imports findOllamaBinary from this module — importing it back
 *  would be a cycle. */
async function listLoadedOllamaModels(): Promise<string[]> {
  try {
    const res = await fetch(ollamaBaseUrl() + '/api/ps', { redirect:'error', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return [];
    const json = (await res.json()) as { models?: Array<{ name?: string }> };
    return (json.models ?? []).map((m) => m.name ?? '').filter(Boolean);
  } catch {
    return [];
  }
}

// An empty Ollama chat loads the runner without generating a reply to a
// synthetic prompt. Check the same server the executor will actually use.
async function loadModelWithoutGeneration(model: string, signal?: AbortSignal): Promise<void> {
  const timeout = AbortSignal.timeout(180_000);
  const response = await fetch(ollamaBaseUrl() + '/api/chat', {
    method:'POST', redirect:'error', headers:{'Content-Type':'application/json'},
    signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
    body:JSON.stringify({model, messages:[], stream:false, options:{num_ctx:DEFAULT_NUM_CTX}}),
  });
  if (!response.ok) throw Error('Ollama load failed (HTTP ' + response.status + ')');
  const data = await response.json() as {done?: boolean; error?: string};
  if (data.done !== true || data.error) throw Error('Ollama did not confirm the load');
}

/** Make sure the resolved model is LOADED in VRAM, not just
 *  installed (v0.2.35): a stopped-but-installed model passes the
 *  /api/tags check and then the turn's /api/chat fails — on
 *  2026-12-01 the chat model was unloaded for a draw and never came
 *  back, so the very next message failed with "couldn't be reached".
 *  Returns true when this call loaded it, false when it was already
 *  loaded. A load that fails frees the picture pipeline's video
 *  memory and tries once more; a second failure throws the plain
 *  mapped message (404 = not loaded, 500 = graphics driver), never
 *  the raw dump. Throws Error('Chat model setup was stopped.') when
 *  the abort signal fires. */
async function ensureModelLoaded(
  model: string,
  onProgress: (detail: string, progress: number | null) => void,
  deps: HealDeps,
  signal?: AbortSignal,
): Promise<boolean> {
  const listLoaded = deps.listLoaded ?? listLoadedOllamaModels;
  const loadModel = deps.loadModel ?? loadModelWithoutGeneration;
  let loaded: string[] = [];
  try {
    loaded = await listLoaded();
  } catch {
    loaded = [];
  }
  const isLoaded = loaded.some(
    (name) => name === model || name.startsWith(`${model}:`) || model.startsWith(`${name}:`),
  );
  if (isLoaded) return false;
  onProgress(`Loading the chat model ${model}…`, null);
  try {
    await loadModel(model, signal);
    return true;
  } catch (e) {
    if (signal?.aborted) throw new Error('Chat model setup was stopped.');
    // The load may have failed because the picture pipeline still
    // holds video memory after a draw — free it and try once more.
    try {
      await deps.releaseImagePipeline?.();
    } catch {
      // Best effort — the retry runs either way.
    }
    onProgress(`Loading the chat model ${model}…`, null);
    try {
      await loadModel(model, signal);
      return true;
    } catch (e2) {
      if (signal?.aborted) throw new Error('Chat model setup was stopped.');
      const raw = e2 instanceof Error ? e2.message : String(e2 ?? '');
      const mapped = mapOllamaChatError(raw);
      throw new Error(mapped ? mapped.userMessage : raw);
    }
  }
}

/** Pick a fallback chat model from the installed list. Prefers the
 *  default model, then any qwen3 model, then whatever is installed
 *  first. Any installed model can answer chat (vision models included).
 *  Null when nothing is installed. Pure function, unit-tested. */
export function pickFallbackModel(installed: string[], preferred: string = DEFAULT_MODEL): string | null {
  if (installed.length === 0) return null;
  const exact = findInstalledTagName(installed, preferred);
  if (exact) return exact;
  const qwen = installed.find((t) => {
    const last = t.split('/').pop() ?? t;
    return last.startsWith('qwen3');
  });
  if (qwen) return qwen;
  return installed[0];
}

/** Locate the Ollama binary: on PATH first, then the default Windows
 *  install locations. Null when it cannot be found (Ollama was never
 *  installed on this machine). */
export function findOllamaBinary(): string | null {
  const exe = process.platform === 'win32' ? 'ollama.exe' : 'ollama';
  const pathEnv = process.env.PATH ?? '';
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Unreadable PATH entry — keep looking.
    }
  }
  if (process.platform === 'win32') {
    const candidates = [
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe')
        : '',
      process.env.PROGRAMFILES ? path.join(process.env.PROGRAMFILES, 'Ollama', 'ollama.exe') : '',
    ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        // Keep looking.
      }
    }
  }
  return null;
}

/** Start the Ollama server in the background (ollama serve, detached,
 *  no console window). Returns false when Ollama is not installed or
 *  the server could not be spawned — the caller then fails plainly
 *  instead of hanging on a wait. */
export function startOllamaServer(): boolean {
  const binary = findOllamaBinary();
  if (!binary) {
    logSetup('Could not start Ollama automatically: the ollama binary was not found on this machine.');
    return false;
  }
  try {
    const child = spawn(binary, ['serve'], { detached: process.platform !== 'win32', windowsHide:true, stdio: 'ignore' });
    child.once('error', e => logSetup('Ollama background launch failed: '+(e instanceof Error?e.message:String(e))));
    child.unref();
    logSetup(`Started Ollama in the background (${binary} serve).`);
    return true;
  } catch (e) {
    logSetup(`Could not start Ollama automatically: ${e instanceof Error ? e.message : String(e ?? '')}`);
    return false;
  }
}

/** How long to wait for a freshly started Ollama to answer (2 min). */
export const WAIT_FOR_OLLAMA_MS = 120_000;

/** Make sure the requested chat model can answer a turn right now.
 *  Never throws a raw Ollama error: every failure is a plain-language
 *  message saying what was tried and what to do next. Throws
 *  Error('Chat model setup was stopped.') when the abort signal fires
 *  (the caller treats that as a user Stop, not an error). */
export async function ensureChatModelReady(
  model: string,
  onProgress: (detail: string, progress: number | null) => void,
  deps: HealDeps = realHealDeps,
  signal?: AbortSignal,
): Promise<HealResult> {
  const checkAborted = (): void => {
    if (signal?.aborted) throw new Error('Chat model setup was stopped.');
  };
  const startServer = deps.startServer ?? (() => startOllamaServer());

  // 1. Ollama itself: start it when it is not running, then wait.
  let status = await deps.checkOllama();
  if (!status.available) {
    onProgress('Ollama is not running — starting it…', null);
    if (!startServer()) {
      throw new Error(
        "Ollama isn't running, and I couldn't start it automatically. Start Ollama and try again — or restart ZEN.",
      );
    }
    const ok = await deps.waitForOllama(WAIT_FOR_OLLAMA_MS, (p) =>
      onProgress(p.detail || 'Waiting for Ollama to start…', p.progress ?? null),
    );
    checkAborted();
    if (!ok) {
      throw new Error(
        "Ollama didn't start in time. Start Ollama and try again — or restart ZEN.",
      );
    }
    status = await deps.checkOllama();
    if (!status.available) {
      throw new Error(
        "Ollama isn't answering. Start Ollama and try again — or restart ZEN.",
      );
    }
  }

  // 2. The selected model, by its exact installed tag.
  const installed = findInstalledTagName(status.models, model);
  if (installed) {
    // v0.2.35: installed is not loaded — a model stopped for a draw
    // passes this check and then the turn's /api/chat fails.
    const loaded = await ensureModelLoaded(installed, onProgress, deps, signal);
    return { model: installed, downloaded: false, fallbackFrom: null, loaded };
  }

  // 3. Not installed: pull it now, with progress. Progress ticks are
  // throttled to 5-point steps so the chat is not spammed with them.
  checkAborted();
  onProgress(`Downloading the chat model ${model}…`, null);
  let lastPct = -1;
  try {
    await deps.pullModel(model, (p) => {
      if (signal?.aborted) return;
      const pct = p.progress;
      if (pct === null || pct === undefined) return;
      if (pct - lastPct >= 0.05 || pct >= 1) {
        lastPct = pct;
        onProgress(`Downloading the chat model ${model}… ${Math.round(pct * 100)}%`, pct);
      }
    });
  } catch (e) {
    // 4. Pull failed: fall back to an installed model, or fail plainly.
    // The fallback is installed too — it still needs the loaded check.
    const fallback = await fallbackOrThrow(model, e, deps);
    const loaded = await ensureModelLoaded(fallback.model, onProgress, deps, signal);
    return { ...fallback, loaded };
  }
  checkAborted();
  const after = await deps.findInstalledTag(model);
  if (after) {
    const loaded = await ensureModelLoaded(after, onProgress, deps, signal);
    return { model: after, downloaded: true, fallbackFrom: null, loaded };
  }
  // The pull reported success but the model still is not there.
  const fallback = await fallbackOrThrow(
    model,
    new Error(`The model ${model} was not found after downloading.`),
    deps,
  );
  const loaded = await ensureModelLoaded(fallback.model, onProgress, deps, signal);
  return { ...fallback, loaded };
}

async function fallbackOrThrow(model: string, cause: unknown, deps: HealDeps): Promise<Omit<HealResult, 'loaded'>> {
  const reason = cause instanceof Error ? cause.message : String(cause ?? '');
  logSetup(`Chat-model self-heal: ${model} could not be prepared (${reason}); looking for a fallback model.`);
  let models: string[] = [];
  try {
    models = (await deps.checkOllama()).models;
  } catch {
    models = [];
  }
  const fallback = pickFallbackModel(models);
  if (fallback) {
    return { model: fallback, downloaded: false, fallbackFrom: model };
  }
  throw new Error(
    `The chat model ${model} is not installed on this computer, and I couldn't download it: ${reason} Check your internet connection and try again — or open Settings → Models to pick a model that is already on this computer.`,
  );
}
