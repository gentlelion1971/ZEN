import {defaultWindowsProvider,inspectOllamaStorage} from './ollama-storage.js';
// First-run setup wizard backend.
// Checks for Ollama, installs it from the bundled installer when missing
// (or downloads it when the package was built without one), pulls the
// default model with progress, and installs the voice sidecar
// (embeddable Python + faster-whisper + Piper) with one click.
// The user never installs Python or packages by hand, and never touches
// a command line: the Ollama installer runs silently.
// All code, comments, log messages and docs in this project are English only.

import { app } from 'electron';
import { installedRuntime, runtimeAsset, startRuntime, unpackRuntime, verifyRuntime } from './ollama-runtime.js';
import { spawn } from './background-process.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { createWriteStream } from 'node:fs';
import { ollamaBaseUrl } from './ollama.js';
import {resourceDir,checkResourceSpace,resourceInfo,configureFreshOllama} from './resource-storage.js';
import { resolveDataDir } from './data-dir.js';
import { runSelfCheck, probeCameraBinding, formatSelfCheckLog, type SelfCheckReport } from './self-check.js';
import { probeManagedBrowser } from './browser-setup.js';
import { isEncryptionAvailable } from './credentials.js';
import { describeDownloadError } from './download-errors.js';
import {
  ALTERNATE_OLLAMA_REGISTRY,
  alternateRegistryTag,
  findInstalledTagName,
  isInstalledModelTag,
  shouldTryAlternateRegistry,
} from './ollama-registry.js';

export const OLLAMA_INSTALLER_URL = runtimeAsset('win32', 'x64').url;
/** Inno Setup silent-install flags for OllamaSetup.exe (no GUI, no restart
 *  prompt). The official install.ps1 uses the same switches. */
export const OLLAMA_SILENT_ARGS = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'];
/** File name of the Ollama installer bundled inside the app package
 *  (resources/OllamaSetup.exe, fetched at build time — never committed). */
export const BUNDLED_OLLAMA_INSTALLER = 'OllamaSetup.exe';
export const DEFAULT_MODEL = 'qwen3:14b';
export const PYTHON_EMBED_URL =
  'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip';
export const GET_PIP_URL = 'https://bootstrap.pypa.io/get-pip.py';
/** OCR language data (tesseract fast model). English ~5 MB, Simplified
 *  Chinese ~12 MB, Traditional Chinese ~12 MB — about 30 MB total.
 *  Downloaded once during setup (or later in Settings) so image text
 *  recognition works offline. Chinese was added in v0.2.24: English-only
 *  OCR returned garbage ASCII for a photo of handwritten Chinese. */
export const OCR_DATA_URLS: ReadonlyArray<{ code: string; url: string; label: string; size: string }> = [
  { code: 'eng', url: 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata', label: 'English', size: 'about 5 MB' },
  { code: 'chi_sim', url: 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_sim.traineddata', label: 'Simplified Chinese', size: 'about 12 MB' },
  { code: 'chi_tra', url: 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_tra.traineddata', label: 'Traditional Chinese', size: 'about 12 MB' },
];
/** Kept for the unit test, which downloads the English file directly. */
export const OCR_DATA_URL = OCR_DATA_URLS[0].url;
export const OCR_LANG_FILE = 'eng.traineddata';

export const PIPER_VOICES = [
  {
    id: 'zh_CN-huayan-medium',
    label: 'Chinese (Huayan, medium)',
    onnx: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/zh/zh_CN/huayan/medium/zh_CN-huayan-medium.onnx',
    json: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/zh/zh_CN/huayan/medium/zh_CN-huayan-medium.onnx.json',
  },
  {
    id: 'en_US-lessac-medium',
    label: 'English (Lessac, medium)',
    onnx: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx',
    json: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json',
  },
];

/** Default read-aloud voice (Chinese). */
export const DEFAULT_TTS_VOICE = 'zh_CN-huayan-medium';

/** Pick the Piper voice for a read-aloud request. Prefers an explicitly
 *  requested voice, then the saved 'tts_voice' setting, then the default.
 *  Unknown ids never reach the sidecar (it would raise "Unknown voice") —
 *  they fall through to the default instead. Pure function, unit-tested. */
export function resolveTtsVoice(
  requested: string | null | undefined,
  stored: string | null | undefined,
): string {
  const known = (id: string | null | undefined): string | null =>
    id && PIPER_VOICES.some((v) => v.id === id) ? id : null;
  return known(requested) ?? known(stored) ?? DEFAULT_TTS_VOICE;
}

export interface SetupProgress {
  stage: string;
  detail: string;
  /** 0..1 when a download/pull reports progress, otherwise null. */
  progress: number | null;
  /** Voice install step (1..totalSteps) when this event belongs to a
   *  numbered multi-step install; absent for unstepped progress. */
  step?: number;
  /** Total steps of the install this event belongs to. */
  totalSteps?: number;
}

/** Step labels for the voice install, in order. The UI renders these as a
 *  step indicator (Step N of 4) so a long install never looks dead. */
export const VOICE_INSTALL_STEPS = [
  'Portable Python',
  'pip',
  'Voice packages (faster-whisper, Piper)',
  'Piper voice models',
] as const;
export const VOICE_INSTALL_TOTAL_STEPS = VOICE_INSTALL_STEPS.length;

/** Path of the persistent setup/install log, in the app data dir
 *  (Settings > Data folder opens that folder). Every install step, command
 *  run, exit code and failure is written here with a timestamp, because the
 *  packaged app has no visible console — without this log a failed install
 *  cannot be diagnosed at all. */
export function setupLogPath(): string {
  return path.join(resolveDataDir(), 'setup-log.txt');
}

/** Append one timestamped line to the setup log. Best-effort: logging must
 *  never break an install. Pure enough to unit-test (the electron stub maps
 *  userData to a temp dir). */
export function logSetup(message: string): void {
  try {
    const file = setupLogPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Diagnostics must never break an install.
  }
}

export interface OllamaStatus {
  available: boolean;
  models: string[];
  baseUrl: string;
  /** Human-readable reason the check failed (fetch error, HTTP status). */
  error?: string;
}

/** Check whether Ollama answers, with retries: a freshly started Ollama
 *  can be slow to answer its first /api/tags, and a single 5 s attempt
 *  reported "not running" for a server that was in fact up. The last error
 *  is returned so the UI can show the real reason instead of a bare
 *  "not running". */
export async function checkOllama(): Promise<OllamaStatus> {
  const baseUrl = ollamaBaseUrl();
  let lastError = 'no response from Ollama';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) return { available: false, models: [], baseUrl, error: `Ollama returned HTTP ${res.status}` };
      const data = (await res.json()) as { models?: { name: string }[] };
      return { available: true, models: (data.models ?? []).map((m) => m.name), baseUrl };
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  console.error(`[setup] Ollama check failed for ${baseUrl}: ${lastError}`);
  return { available: false, models: [], baseUrl, error: lastError };
}

async function downloadFile(
  url: string,
  destPath: string,
  onProgress: (p: SetupProgress) => void,
  stage: string,
  meta?: { step?: number; totalSteps?: number; label?: string },
): Promise<void> {
  const label = meta?.label ?? path.basename(destPath);
  logSetup(`Downloading ${label} from ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    const err = `Download failed (${res.status}): ${url}`;
    logSetup(`FAILED ${label}: ${err}`);
    throw new Error(err);
  }
  const total = Number(res.headers.get('content-length') || 0);
  let done = 0;
  const fileStream = createWriteStream(destPath);
  const progressStream = new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: (err?: Error | null, data?: unknown) => void) {
      done += chunk.byteLength;
      if (total > 0) {
        onProgress({
          stage,
          detail: `${label}: ${(done / 1024 / 1024).toFixed(1)} MB of ${(total / 1024 / 1024).toFixed(1)} MB`,
          progress: done / total,
          step: meta?.step,
          totalSteps: meta?.totalSteps,
        });
      }
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as unknown as Parameters<typeof Readable.fromWeb>[0]), progressStream, fileStream);
  logSetup(`Downloaded ${label} (${(done / 1024 / 1024).toFixed(1)} MB)`);
}

/** Path of the Ollama installer bundled inside the app package, or null
 *  when the package was built without one (dev builds, Linux builds). */
export function bundledOllamaInstallerPath(): string | null {
  try {
    const candidate = path.join(process.resourcesPath, BUNDLED_OLLAMA_INSTALLER);
    return fs.existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

let installing: Promise<string> | undefined;
export function installOllama(onProgress: (p: SetupProgress) => void): Promise<string> {
  installing ??= installLocalRuntime(onProgress).finally(() => { installing = undefined; });
  return installing;
}

async function installLocalRuntime(onProgress: (p: SetupProgress) => void): Promise<string> {
  if (!['http://localhost:11434','http://127.0.0.1:11434'].includes(ollamaBaseUrl()))
    throw Error('The configured Ollama server is managed separately. Its settings were preserved.');
  const root = app.getPath('userData');
  const asset = runtimeAsset();
  const existing = installedRuntime(root);
  if (existing) {
    await startRuntime(existing);
    return existing;
  }
  const bundled = process.platform === 'win32' ? bundledOllamaInstallerPath() : null;
  const stagingRoot=resourceInfo().root??root;
  if(!bundled)await checkResourceSpace(stagingRoot,asset.size*3);
  const stage = await fs.promises.mkdtemp(path.join(stagingRoot, 'runtime-download-'));
  const cleanup = () => fs.promises.rm(stage, {recursive:true,force:true}).catch(() => {});
  try {
    const archive = bundled ?? path.join(stage, asset.name);
    if (!bundled) {
      const space = await fs.promises.statfs(stagingRoot);
      if (space.bavail * space.bsize < asset.size * 3)
        throw Error('Free up space for the Ollama download and extraction, then try again.');
      onProgress({stage:'ollama',detail:'Downloading the local Ollama runtime…',progress:null});
      await downloadFile(asset.url, archive, onProgress, 'ollama');
    }
    onProgress({stage:'ollama',detail:'Verifying and installing Ollama…',progress:null});
    if (process.platform === 'win32') {
      await verifyRuntime(archive, asset);
      await configureFreshOllama();
      await new Promise<void>((resolve,reject) => {
        const child = spawn(archive, OLLAMA_SILENT_ARGS, {stdio:'ignore', windowsHide:true});
        child.once('error',reject);
        child.once('exit',code => code === 0 ? resolve() : reject(Error('Ollama setup exited with code ' + code)));
      });
      return archive;
    }
    const exe = await unpackRuntime(root, archive);
    await startRuntime(exe);
    return exe;
  } finally { await cleanup(); }
}

/** Poll until Ollama answers or the timeout expires. The default allows
 *  five minutes: a silent install of the ~2 GB Ollama package can take a
 *  few minutes on a slow disk. */
export async function waitForOllama(timeoutMs = 300_000, onProgress?: (p: SetupProgress) => void): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await checkOllama();
    if (status.available) return true;
    onProgress?.({ stage: 'ollama', detail: 'Waiting for Ollama to start…', progress: null });
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

/** Pull a model from Ollama with streaming progress. Any Ollama tag works —
 *  the caller (setup wizard, Settings) passes whatever the user typed.
 *  Ollama reports pull failures as `error` events in the stream; those must
 *  surface with Ollama's own message instead of falling through to the
 *  misleading "not found after pulling" check below.
 *  A failed pull is reported to the user in plain English (the raw error
 *  goes to the setup log only) — an ordinary user must never see a raw
 *  "dial tcp … i/o timeout" dump.
 *  Registry fallback: when the pull fails because the default registry
 *  (registry.ollama.ai) is unreachable — a retryable network error — the
 *  pull is retried once against registry.ollama.com (see
 *  ollama-registry.ts). The model then installs under the full
 *  registry.ollama.com/library/... name; the exact installed tag is
 *  recorded in the setup log, and callers resolve it from /api/tags. */
export async function pullModel(model: string, onProgress: (p: SetupProgress) => void): Promise<void> {
  const clean = model.trim();
  if (!clean) throw new Error('Enter an Ollama model tag, e.g. qwen3:14b.');
  // Same tag rule as models.ts validateLocalTag (kept inline: setup.ts cannot
  // import models.ts, which imports DEFAULT_MODEL from here).
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(clean)) {
    throw new Error(`"${clean}" is not a valid Ollama model tag.`);
  }
  if(process.platform==='win32' && defaultWindowsProvider(ollamaBaseUrl())){
    const {folder}=await inspectOllamaStorage(ollamaBaseUrl());
    if(!folder)throw Error('Cannot verify the Ollama model drive. Check the running service and OLLAMA_MODELS before downloading.');
    const sizes:Record<string,number>={'qwen3:1.7b':3,'qwen3:4b':5,'qwen3:8b':8,'qwen3:14b':13,'qwen2.5:7b':8};
    await checkResourceSpace(folder,(sizes[clean]??9)*1024**3);
  }
  try {
    await pullModelOnce(clean, onProgress);
    return;
  } catch (firstError) {
    const alternate = alternateRegistryTag(clean);
    if (!alternate || !shouldTryAlternateRegistry(firstError)) {
      throw new Error(describeDownloadError(firstError, 'foreground').message);
    }
    const firstRaw = firstError instanceof Error ? firstError.message : String(firstError ?? '');
    logSetup(
      `Model pull of ${clean} failed on the default registry (${firstRaw}); retrying via ${ALTERNATE_OLLAMA_REGISTRY}.`,
    );
    try {
      await pullModelOnce(alternate, onProgress);
    } catch (secondError) {
      const secondRaw = secondError instanceof Error ? secondError.message : String(secondError ?? '');
      logSetup(`Model pull of ${clean} also failed via ${ALTERNATE_OLLAMA_REGISTRY}: ${secondRaw}`);
      throw new Error(describeDownloadError(firstError, 'foreground').message);
    }
    // Record the exact tag that actually got installed, so the vision
    // resolution (and any other /api/tags lookup) finds it.
    const installed = await findInstalledTag(clean);
    logSetup(
      `Model pull of ${clean} succeeded via ${ALTERNATE_OLLAMA_REGISTRY}; installed as ${installed ?? alternate}.`,
    );
  }
}

/** Exact installed tag for a model, from Ollama's tag list — the full
 *  registry-qualified name when that is how it was installed, otherwise
 *  the short name. Null when not installed (or when Ollama cannot be
 *  reached). */
export async function findInstalledTag(model: string): Promise<string | null> {
  try {
    return findInstalledTagName((await checkOllama()).models, model);
  } catch {
    return null;
  }
}

/** One pull attempt against one registry name. Throws the RAW error (never
 *  the plain-language translation) so the caller can decide whether a
 *  retry against the alternate registry is worth trying. */
async function pullModelOnce(model: string, onProgress: (p: SetupProgress) => void): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${ollamaBaseUrl()}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: model, stream: true }),
    });
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e ?? '');
    logSetup(`Model pull FAILED for ${model}: ${raw}`);
    throw e instanceof Error ? e : new Error(raw);
  }
  if (!res.ok || !res.body) {
    const raw = `Model pull failed (${res.status}): ${model}`;
    logSetup(raw);
    throw new Error(raw);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let evt: { status?: string; total?: number; completed?: number; error?: string };
      try {
        evt = JSON.parse(line) as typeof evt;
      } catch {
        // Ignore malformed progress lines.
        continue;
      }
      if (evt.error) {
        logSetup(`Model pull FAILED for ${model}: ${evt.error}`);
        throw new Error(evt.error);
      }
      const pct = evt.total ? evt.completed ?? 0 : 0;
      onProgress({
        stage: 'model',
        detail: evt.status ?? 'Pulling model…',
        progress: evt.total ? pct / evt.total : null,
      });
    }
  }
  const status = await checkOllama();
  if (!isInstalledModelTag(status.models, model)) {
    throw new Error(`Model ${model} was not found after pulling.`);
  }
}

// ---- Voice sidecar ----

export function voiceDataDir(): string {
  return resourceDir(resolveDataDir(), 'voice');
}

export function voicePythonDir(): string {
  const existing=path.join(resolveDataDir(),'voice','python');
  if(process.platform==='win32' && fs.existsSync(path.join(existing,'python.exe')))return existing;
  return path.join(voiceDataDir(), 'python');
}

/** Path of a prebuilt frozen sidecar exe, when the installer bundled one. */
export function bundledSidecarExe(): string | null {
  const candidates = [
    path.join(process.resourcesPath, 'python', 'voice-sidecar.exe'),
    path.join(app.getAppPath(), 'python', 'voice-sidecar.exe'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function sidecarEntryPoint(): { kind: 'exe' | 'python'; path: string } | null {
  const exe = bundledSidecarExe();
  if (exe) return { kind: 'exe', path: exe };
  const script = findSidecarScript(process.resourcesPath, app.getAppPath());
  if (!script) {
    // Log the exact paths checked: a future "not installed" must never
    // again be a mystery about which location was (not) searched.
    logSetup(
      `Voice sidecar script not found. Checked: ${sidecarScriptCandidates(process.resourcesPath, app.getAppPath()).join(' ; ')}`,
    );
    return null;
  }
  const pythonExe = path.join(voicePythonDir(), 'python.exe');
  if (fs.existsSync(pythonExe)) return { kind: 'python', path: script };
  return null;
}

/** Candidate locations for the Python voice sidecar script, in preference
 *  order. electron-builder.yml puts the python folder in extraResources, so
 *  in a packaged app the script lives at <resources>/python/sidecar/voice.py
 *  (process.resourcesPath) — NOT inside app.asar (app.getAppPath()). An
 *  earlier version looked only inside app.asar, so in every packaged
 *  Windows build the sidecar was "not installed" even though the voice
 *  install itself had fully succeeded (Python + packages + voice models all
 *  on disk). In dev the script lives under the project root
 *  (app.getAppPath()), so that stays as the fallback. */
export function sidecarScriptCandidates(resourcesPath: string, appPath: string): string[] {
  return [
    path.join(resourcesPath, 'python', 'sidecar', 'voice.py'),
    path.join(appPath, 'python', 'sidecar', 'voice.py'),
  ];
}

/** Resolve the Python voice sidecar script: first existing candidate wins.
 *  Pure (paths are arguments) so the preference order is unit-testable —
 *  this is the check that must catch a dev-vs-packaged path bug before a
 *  user does. */
export function findSidecarScript(resourcesPath: string, appPath: string): string | null {
  for (const candidate of sidecarScriptCandidates(resourcesPath, appPath)) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export interface VoiceStatus {
  ready: boolean;
  mode: 'bundled-exe' | 'embeddable-python' | 'missing';
  detail: string;
}

/** File names of the Piper voice models that must be on disk for voice to
 *  work (each voice needs its .onnx model and its .onnx.json config). */
export function piperModelFileNames(): string[] {
  const names: string[] = [];
  for (const voice of PIPER_VOICES) {
    names.push(`${voice.id}.onnx`, `${voice.id}.onnx.json`);
  }
  return names;
}

/** Piper model files missing from the given models dir (pure, unit-tested). */
export function missingPiperModelFiles(modelsDir: string): string[] {
  return piperModelFileNames().filter((name) => !fs.existsSync(path.join(modelsDir, name)));
}

/** Piper model files that are missing OR corrupt: absent, zero-size
 *  (truncated/interrupted download), or a config that no longer parses.
 *  Existence alone used to count as installed, so a corrupt model was
 *  skipped by every repair run and voice could never recover. Pure,
 *  unit-tested. */
export function invalidPiperModelFiles(modelsDir: string): string[] {
  return piperModelFileNames().filter((name) => {
    const file = path.join(modelsDir, name);
    try {
      if (!fs.statSync(file).size) return true;
      if (name.endsWith('.json')) JSON.parse(fs.readFileSync(file, 'utf8'));
      return false;
    } catch {
      return true;
    }
  });
}

/** Core files of the CPython 3.12 embeddable Windows build. An interrupted
 *  extraction can leave python.exe in place with its DLLs or stdlib zip
 *  missing; existence of python.exe alone must not count as installed. */
export const PORTABLE_PYTHON_CORE_FILES = [
  'python.exe', 'pythonw.exe', 'python3.dll', 'python312.dll',
  'python312.zip', 'python312._pth', 'vcruntime140.dll', 'vcruntime140_1.dll',
] as const;

/** Portable Python core files missing or zero-size in the given dir
 *  (pure, unit-tested). Empty means the bootstrap extraction completed. */
export function portablePythonMissingFiles(pyDir: string): string[] {
  return PORTABLE_PYTHON_CORE_FILES.filter((name) => {
    try { return !fs.statSync(path.join(pyDir, name)).size; }
    catch { return true; }
  });
}

/** Human-readable summary of what is missing from a partial voice install,
 *  naming each missing piece so the user knows what "Install again" will do
 *  (pure, unit-tested). */
export function formatMissingVoice(missing: string[]): string {
  return `Voice engine is incomplete. Missing: ${missing.join('; ')}. Run Install again to finish it — already-downloaded parts are skipped.`;
}

export interface VoicePackageCheck {
  ok: boolean;
  /** Missing pieces, e.g. ["faster-whisper package: No module named ..."]. */
  missing: string[];
  detail: string;
  /** Installed PyAV version reported by the sidecar's --check, when known. */
  avVersion?: string;
}

/** True when an installed PyAV version works with faster-whisper 1.2.1:
 *  major version below 19. Unparseable or unknown versions fail open —
 *  the sidecar's own --check is the primary gate, and an unknown string
 *  must not block a working install. Pure function, unit-tested. */
export function isCompatibleAvVersion(version: string | null | undefined): boolean {
  if (!version) return true;
  const major = Number.parseInt(version.trim().split('.')[0] ?? '', 10);
  if (Number.isNaN(major)) return true;
  return major < 19;
}

/** Parse the sidecar's `--check` JSON output into a package check. Pure
 *  function, unit-tested. The sidecar prints {"ok": true, "av_version":
 *  "18.1.0"} or {"ok": false, "error": "...", "av_version": "19.0.2"};
 *  the "error" field was previously dropped here, so a failing check
 *  reported only a generic "packages are missing" and the real reason
 *  never reached Settings. An av_version of 19+ is incompatible even
 *  when the sidecar says ok (defense in depth against a stale sidecar):
 *  the version is named in the missing entry so Settings shows the real
 *  problem instead of a generic failure. */
export function parseVoiceCheckOutput(stdout: string, exitCode: number | null, stderr: string): VoicePackageCheck {
  const text = stdout.trim();
  try {
    const parsed = JSON.parse(text) as {
      ok?: boolean;
      detail?: string;
      message?: string;
      error?: string;
      av_version?: string;
      decoder_verified?: boolean;
    };
    const avVersion = typeof parsed.av_version === 'string' ? parsed.av_version : undefined;
    if (parsed.ok) {
      if (parsed.decoder_verified !== true && !isCompatibleAvVersion(avVersion)) {
        const detail = `PyAV ${avVersion} is too new for faster-whisper 1.2.1 (voice input needs PyAV below 19 — run Install again to downgrade it)`;
        return { ok: false, missing: [detail], detail, avVersion };
      }
      return { ok: true, missing: [], detail: parsed.detail ?? 'faster-whisper and piper-tts are importable', avVersion };
    }
    const detail = parsed.detail ?? parsed.message ?? parsed.error ?? 'Voice packages are missing.';
    return { ok: false, missing: [detail], detail, avVersion };
  } catch {
    return {
      ok: false,
      missing: [
        `voice package check gave no usable output (exit ${exitCode})${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : ''}`,
      ],
      detail: 'Voice package check gave no usable output.',
    };
  }
}

/** Verify faster-whisper and piper-tts are actually importable by running
 *  the sidecar's own `--check` mode (python/sidecar/voice.py --check prints
 *  {"ok": true} or a JSON error). This is the only honest check: file
 *  existence alone cannot tell a broken native dependency from a working
 *  one. Times out after 120 s (a first import can be slow on a cold disk). */
export async function checkVoicePackages(timeoutMs = 120_000, speech?:'offline'|'provision', candidate?:string): Promise<VoicePackageCheck> {
  const entry = sidecarEntryPoint();
  if (!entry) {
    return { ok: false, missing: ['voice sidecar (python.exe / voice.py)'], detail: 'Voice sidecar is not installed yet.' };
  }
  const pythonExe = path.join(voicePythonDir(), 'python.exe');
  return new Promise((resolve) => {
    const done = (result: VoicePackageCheck) => resolve(result);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result: VoicePackageCheck) => {
      if (settled) return;
      settled = true;
      done(result);
    };
    let child;
    try {
      const script=findSidecarScript(process.resourcesPath,app.getAppPath());
      if(speech&&!script)throw Error('The voice verification sample is unavailable.');
      const args=speech?['--check-speech',path.join(path.dirname(script!),'voice-check.webm'),
        ...(candidate?['--candidate',candidate]:[]),
        ...(speech==='provision'?['--provision']:[])]:['--check'];
      child = spawn(entry.kind==='python'?pythonExe:entry.path, entry.kind==='python'?[entry.path,...args]:args, {
        env:{...process.env,VOICE_DATA_DIR:voiceDataDir()},
        cwd: entry.kind==='python'?voicePythonDir():path.dirname(entry.path),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (e) {
      finish({ ok: false, missing: [`voice package check could not start: ${e instanceof Error ? e.message : String(e)}`], detail: 'Voice package check could not start.' });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      finish({
        ok: false,
        missing: [`voice check timed out after ${timeoutMs/1000} s (check setup-log.txt)`],
        detail: 'Voice package check timed out.',
      });
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      finish({ ok: false, missing: [`voice package check failed to run: ${e.message}`], detail: 'Voice package check failed to run.' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const result = parseVoiceCheckOutput(stdout, code, stderr);
      if (result.avVersion) logSetup(`Voice package check: PyAV ${result.avVersion} installed.`);
      if(speech&&result.ok){
        const proof=JSON.parse(stdout);
        if(code!==0||proof.speech_verified!==true||proof.tts_verified!==true){
          const detail='The installed voice engine did not verify speech. Repair Voice in Settings.';
          return finish({ok:false,missing:[detail],detail});
        }
      }
      finish(result);
    });
  });
}

/** Verify the voice install properly: python.exe + voice.py on disk, the
 *  ML packages importable, and every Piper model file present. Reports
 *  exactly what is missing instead of a bare "not installed". Async because
 *  the package check runs the sidecar's --check mode; fast file checks run
 *  first so the common "packages missing" case answers immediately without
 *  spawning Python. */
let verifiedVoice:{key:string;until:number;status:VoiceStatus}|undefined;
let voiceProbe:Promise<VoiceStatus>|undefined;
export async function checkVoice(provision=false):Promise<VoiceStatus>{
  const key=JSON.stringify([voiceDataDir(),sidecarEntryPoint()]);
  if(!provision&&verifiedVoice?.key===key&&verifiedVoice.until>Date.now())return verifiedVoice.status;
  if(voiceProbe){
    const pending=await voiceProbe;
    if(!provision&&key===JSON.stringify([voiceDataDir(),sidecarEntryPoint()]))return pending;
    return checkVoice(provision);
  }
  verifiedVoice=undefined;
  voiceProbe=verifyVoice(provision);
  try{
    const status=await voiceProbe;
    if(status.ready)verifiedVoice={key,status,until:Date.now()+60_000};
    return status;
  }finally{voiceProbe=undefined;}
}

async function verifyVoice(provision:boolean): Promise<VoiceStatus> {
  const entry = sidecarEntryPoint();
  if (!entry) {
    // Name exactly what is missing, including the paths that were checked
    // for the sidecar script — a bare "not installed" hid a wrong-path bug
    // for every packaged build, because the install itself had succeeded.
    const missing: string[] = [];
    const script = findSidecarScript(process.resourcesPath, app.getAppPath());
    if (!script) {
      missing.push(
        `voice sidecar script (voice.py — checked ${sidecarScriptCandidates(process.resourcesPath, app.getAppPath()).join(' and ')})`,
      );
    }
    if (!fs.existsSync(path.join(voicePythonDir(), 'python.exe'))) missing.push('portable Python (python.exe)');
    logSetup(`Voice check: sidecar not usable. Missing: ${missing.join('; ') || 'unknown reason'}`);
    return {
      ready: false,
      mode: 'missing',
      detail: formatMissingVoice(missing.length > 0 ? missing : ['voice sidecar (python.exe / voice.py)']),
    };
  }

  const missing: string[] = [];
  if (entry.kind==='python') {
    const incomplete = portablePythonMissingFiles(voicePythonDir());
    if (incomplete.length) missing.push(`portable Python (incomplete: ${incomplete.join(', ')})`);
  }
  if (!fs.existsSync(entry.path)) missing.push('voice sidecar script (voice.py)');
  const modelsDir = path.join(voiceDataDir(), 'models');
  missing.push(...invalidPiperModelFiles(modelsDir).map((f) => `Piper voice model file ${f} (missing or corrupt)`));
  if (missing.length > 0) {
    return { ready: false, mode: 'missing', detail: formatMissingVoice(missing) };
  }
  const packages = await checkVoicePackages(provision?300_000:120_000,provision?'provision':'offline');
  if (!packages.ok) {
    return { ready: false, mode: 'missing', detail: formatMissingVoice(packages.missing) };
  }
  return { ready: true, mode: entry.kind==='exe'?'bundled-exe':'embeddable-python', detail: 'Speech recognition and synthesis verified with local samples.' };
}

/** Run a command with its output captured (never stdio:'ignore'): stdout and
 *  stderr lines go to the setup log, the last line is forwarded as progress
 *  detail, and a heartbeat event fires every 15 s while the command runs so
 *  a long silent step (pip install takes several minutes) is visibly alive
 *  instead of looking dead. On failure the error carries the exit code and
 *  the last lines of output — never a bare "exited with code N".
 *
 *  v0.2.34 — bounded: a command that produces no output AND never exits
 *  (a hung pip install, a broken venv that stalls on startup) used to
 *  hang the caller forever — ensureImageSetup never reached a verdict,
 *  imagePackagesOk stayed null, and every draw fell through to "still
 *  downloading". timeoutMs (default 30 minutes — generous for a multi-GB
 *  pip install on a slow link) kills the child and rejects with a plain
 *  timeout error, so setup always reaches a verdict. */
export function runCommand(
  cmd: string,
  args: string[],
  cwd: string,
  onProgress: (p: SetupProgress) => void,
  stage: string,
  detail: string,
  meta?: { step?: number; totalSteps?: number },
  timeoutMs: number = 30 * 60_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const commandLine = `${cmd} ${args.join(' ')}`;
    logSetup(`Running: ${commandLine}`);
    onProgress({ stage, detail, progress: null, step: meta?.step, totalSteps: meta?.totalSteps });
    const started = Date.now();
    const tail: string[] = [];
    let lastLine = '';
    let settled = false;
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearInterval(heartbeat);
      try {
        child.kill();
      } catch {
        // Already gone — the close handler below is a no-op (settled).
      }
      const elapsed = Math.round((Date.now() - started) / 1000);
      const err = `${commandLine} timed out after ${elapsed}s with no exit — the install step was stopped so setup can report the failure instead of hanging. See setup-log.txt for the full output.`;
      logSetup(`TIMEOUT ${commandLine}: no exit after ${elapsed}s.`);
      reject(new Error(err));
    }, timeoutMs);
    timeout.unref?.();
    const feed = (chunk: Buffer) => {
      // pip writes progress with \r as well as \n; split on both.
      for (const raw of chunk.toString().split(/[\r\n]+/)) {
        const line = raw.trim();
        if (!line) continue;
        lastLine = line;
        tail.push(line);
        if (tail.length > 40) tail.shift();
        logSetup(`[${cmd}] ${line}`);
        onProgress({
          stage,
          detail: `${detail} ${line.slice(0, 120)}`,
          progress: null,
          step: meta?.step,
          totalSteps: meta?.totalSteps,
        });
      }
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    const heartbeat = setInterval(() => {
      const elapsed = Math.round((Date.now() - started) / 1000);
      const msg = `${detail} Still working… ${elapsed}s elapsed.${lastLine ? ` Last output: ${lastLine.slice(0, 120)}` : ''}`;
      logSetup(`[heartbeat] ${msg}`);
      onProgress({ stage, detail: msg, progress: null, step: meta?.step, totalSteps: meta?.totalSteps });
    }, 15_000);
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      logSetup(`FAILED ${commandLine}: ${e.message}`);
      reject(new Error(`${commandLine} failed to start: ${e.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      const elapsed = Math.round((Date.now() - started) / 1000);
      if (code === 0) {
        logSetup(`Finished (${elapsed}s, exit 0): ${commandLine}`);
        resolve();
      } else {
        const last = tail.slice(-5).join(' | ');
        const err = `${commandLine} exited with code ${code} after ${elapsed}s.${last ? ` Last output: ${last}` : ''} See setup-log.txt for the full output.`;
        logSetup(`FAILED ${commandLine}: exit ${code}. Last output: ${last}`);
        reject(new Error(err));
      }
    });
  });
}

/** Keep new installations compatible with older faster-whisper file decoders.
 * Existing PyAV 19 environments can use the verified PCM path in voice.py. */
export const VOICE_PIP_PACKAGES = ['faster-whisper', 'piper-tts', 'av<19'] as const;

// Picture generation and speech share the interpreter, not their model assets.
let pythonInstall:Promise<void>|undefined;
export function ensurePortablePython(onProgress:(p:SetupProgress)=>void):Promise<void>{
  return pythonInstall ??= preparePython(onProgress).finally(()=>{pythonInstall=undefined;});
}
async function preparePython(onProgress:(p:SetupProgress)=>void){
  const step = (n:number,detail:string,progress:number|null=null) =>
    onProgress({stage:'voice',detail,progress,step:n,totalSteps:VOICE_INSTALL_TOTAL_STEPS});
  const pyDir=voicePythonDir();
  const dataDir=path.dirname(pyDir);
  fs.mkdirSync(dataDir,{recursive:true});
  await checkResourceSpace(dataDir,2*1024**3);
  const stage=await fs.promises.mkdtemp(path.join(dataDir,'zen-python-'));
  try {
    // 1. Embeddable Python.
    const zipPath = path.join(stage, 'python-embed.zip');
    // An interrupted extraction leaves python.exe behind with core files
    // missing; re-extract over the top (Expand-Archive -Force restores the
    // core files and preserves installed packages and voice-active.txt).
    const incomplete = portablePythonMissingFiles(pyDir);
    if (incomplete.length) {
      if (incomplete.length < PORTABLE_PYTHON_CORE_FILES.length) {
        logSetup(`Portable Python is incomplete (missing: ${incomplete.join(', ')}) — repairing by re-extracting.`);
      }
      step(1, 'Downloading portable Python…');
      await downloadFile(PYTHON_EMBED_URL, zipPath, onProgress, 'voice', { step: 1, totalSteps: VOICE_INSTALL_TOTAL_STEPS, label: 'portable Python (python-3.12.10-embed-amd64.zip)' });
      step(1, 'Extracting portable Python…');
      fs.mkdirSync(pyDir, { recursive: true });
      await runCommand('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath.replace(/'/g,"''")}' -DestinationPath '${pyDir.replace(/'/g,"''")}' -Force`], dataDir, onProgress, 'voice', 'Extracting portable Python…', { step: 1, totalSteps: VOICE_INSTALL_TOTAL_STEPS });
      const stillMissing = portablePythonMissingFiles(pyDir);
      if (stillMissing.length) throw Error(`Portable Python extraction is still incomplete (missing: ${stillMissing.join(', ')}).`);
      logSetup('Step 1/4 done: portable Python downloaded and extracted.');
    } else {
      step(1, 'Portable Python already downloaded — skipping.', 1);
      logSetup('Step 1/4 skipped: portable Python already downloaded.');
    }
    // Enable site-packages in the embeddable build (needed for pip). Done
    // on every run, not only on first download: a killed first run could
    // have left python.exe in place with the patch never applied.
    const pth = path.join(pyDir, 'python312._pth');
    if (fs.existsSync(pth)) {
      const text = fs.readFileSync(pth, 'utf8');
      if (text.includes('#import site')) {
        fs.writeFileSync(pth, text.replace('#import site', 'import site'));
        logSetup('Enabled site-packages in python312._pth.');
      }
    }

    const pythonExe = path.join(pyDir, 'python.exe');
    // 2. pip.
    const getPip = path.join(pyDir, 'get-pip.py');
    const pipExe = path.join(pyDir, 'Scripts', 'pip.exe');
    if (!fs.existsSync(pipExe) || !fs.statSync(pipExe).size) {
      step(2, 'Downloading get-pip.py…');
      await downloadFile(GET_PIP_URL, getPip, onProgress, 'voice', { step: 2, totalSteps: VOICE_INSTALL_TOTAL_STEPS, label: 'get-pip.py' });
      step(2, 'Installing pip…');
      await runCommand(pythonExe, [getPip], pyDir, onProgress, 'voice', 'Installing pip…', { step: 2, totalSteps: VOICE_INSTALL_TOTAL_STEPS });
      logSetup('Step 2/4 done: pip installed.');
    } else {
      step(2, 'pip already installed — skipping.', 1);
      logSetup('Step 2/4 skipped: pip already installed.');
    }
  } finally {
    await fs.promises.rm(stage,{recursive:true,force:true}).catch(()=>undefined);
  }
}

/** One-click voice install: embeddable Python + pip + faster-whisper + Piper,
 *  plus the two Piper voice models. Runs entirely in the app data folder.
 *  Resumable/idempotent: every step is skipped explicitly when its output
 *  already exists (a re-run after a killed or partial install picks up
 *  where it left off), the pip install always re-runs (pip itself skips
 *  satisfied packages), and the install is only reported as done after a
 *  final verification — a failed step throws with the exact error and the
 *  log path, never a silent "success". Every step is logged to setup-log.txt
 *  with its number (1/4 .. 4/4) so the UI can show real progress. */
let voiceRepair: Promise<void> | undefined;
export function installVoice(onProgress: (p: SetupProgress) => void): Promise<void> {
  voiceRepair ??= repairVoice(onProgress).finally(() => {
    verifiedVoice = undefined;
    voiceRepair = undefined;
  });
  return voiceRepair;
}

async function repairVoice(onProgress: (p: SetupProgress) => void): Promise<void> {
  const step = (n: number, detail: string, progress: number | null = null) =>
    onProgress({ stage: 'voice', detail: `Step ${n}/${VOICE_INSTALL_TOTAL_STEPS} — ${VOICE_INSTALL_STEPS[n - 1]}: ${detail}`, progress, step: n, totalSteps: VOICE_INSTALL_TOTAL_STEPS });
  const dataDir = voiceDataDir();
  const pyDir = voicePythonDir();
  const modelsDir = path.join(dataDir, 'models');
  verifiedVoice = undefined;
  if ((await checkVoice()).ready) {
    onProgress({ stage: 'voice', detail: 'Existing voice engine verified.', progress: 1 });
    return;
  }
  const bundled = bundledSidecarExe();
  const reuse = (await checkVoicePackages()).ok;
  if (bundled && !reuse) throw Error('Bundled voice engine failed its check. Repair the application installation.');
  if (!reuse) await checkResourceSpace(pyDir, 3 * 1024 ** 3);
  await checkResourceSpace(dataDir, 256 * 1024 ** 2);
  fs.mkdirSync(modelsDir, { recursive: true });
  let candidate: string | undefined;
  try {
    if (!reuse) {
      await ensurePortablePython(onProgress);
      const script = findSidecarScript(process.resourcesPath, app.getAppPath());
      if (!script) throw Error('Voice installation manifest is unavailable.');
      const pins = path.join(path.dirname(script), 'requirements.txt');
      // Never let pip uninstall packages used by another running sidecar.
      candidate = fs.mkdtempSync(path.join(pyDir, 'voice-packages-'));
      step(3, 'Installing isolated voice packages…');
      await runCommand(
        path.join(pyDir, 'python.exe'),
        ['-m', 'pip', 'install', '--target', candidate, '--no-warn-script-location',
          '--disable-pip-version-check', '--only-binary=:all:', '-c', pins, ...VOICE_PIP_PACKAGES],
        pyDir, onProgress, 'voice', 'Installing voice packages…', { step: 3, totalSteps: VOICE_INSTALL_TOTAL_STEPS },
      );
    }
    // 4. Piper voice models.
    let skippedModels = 0;
    let downloadedModels = 0;
    const invalidModels = new Set(invalidPiperModelFiles(modelsDir));
    for (const voice of PIPER_VOICES) {
      for (const [url, name] of [[voice.onnx, `${voice.id}.onnx`], [voice.json, `${voice.id}.onnx.json`]] as const) {
        const dest = path.join(modelsDir, name);
        if (invalidModels.has(name)) {
          // Missing or corrupt: download to staging, validate, then rename
          // over the destination so a failed download never destroys the
          // existing file and a corrupt file never blocks repair forever.
          step(4, `Downloading voice model ${name}…`);
          const staging = fs.mkdtempSync(path.join(modelsDir, '.download-'));
          try {
            const temp = path.join(staging, name);
            await downloadFile(url, temp, onProgress, 'voice', { step: 4, totalSteps: VOICE_INSTALL_TOTAL_STEPS, label: name });
            if (!fs.statSync(temp).size) throw Error('Empty voice model download');
            if (name.endsWith('.json')) JSON.parse(fs.readFileSync(temp, 'utf8'));
            fs.renameSync(temp, dest);
          } finally {
            fs.rmSync(staging, { recursive: true, force: true });
          }
          downloadedModels++;
        } else {
          skippedModels++;
        }
      }
    }
    logSetup(`Step 4/4 done: Piper voice models (${downloadedModels} downloaded, ${skippedModels} already present — skipped).`);
    // Final verification: never report success when a step actually failed.
    // A missing package or model file throws with exactly what is missing.
    step(4,'Verifying local speech recognition and synthesis. Missing Whisper weights may download.');
    const result = await checkVoicePackages(300_000, 'provision', candidate && path.basename(candidate));
    if (!result.ok) throw Error('Voice verification failed: ' + result.detail);
    if (candidate) {
      const pointer = candidate + '.txt';
      try {
        fs.writeFileSync(pointer, path.basename(candidate), { flag: 'wx', flush: true });
        fs.renameSync(pointer, path.join(pyDir, 'voice-active.txt'));
        candidate = undefined;
      } finally {
        fs.rmSync(pointer, { force: true });
      }
    }
    logSetup('=== Voice install complete — verification passed ===');
    onProgress({ stage: 'voice', detail: 'Voice engine installed.', progress: 1, step: VOICE_INSTALL_TOTAL_STEPS, totalSteps: VOICE_INSTALL_TOTAL_STEPS });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logSetup(`=== Voice install FAILED: ${msg} ===`);
    throw e;
  } finally {
    if (candidate) {
      try { fs.rmSync(candidate, { recursive: true, force: true }); }
      catch { logSetup('Inactive voice package cleanup deferred.'); }
    }
  }
}

export interface SetupStatus {
  ollama: OllamaStatus;
  voice: VoiceStatus;
  ocr: OcrStatus;
  setupComplete: boolean;
  /** Post-install/repair functional self-check (Stage 5, Lane E). */
  selfCheck: SelfCheckReport;
}

/** Verify actual functionality after install or repair. Read-only: it
 *  never downloads or repairs by itself; failing items name the repair
 *  and whether it needs a download (and therefore approval). The full
 *  report is appended to setup-log.txt for diagnosis. */
export async function runSetupSelfCheck(snapshot?: {ollama: OllamaStatus; voice: VoiceStatus}): Promise<SelfCheckReport> {
  const report = await runSelfCheck({
    ollama: async () => snapshot?.ollama ?? checkOllama(),
    acceptableModels: ['qwen3.5:9b', 'qwen3:14b', 'qwen3:8b', 'qwen3:4b', 'qwen3:1.7b', 'qwen2.5:7b', 'qwen3:0.6b', 'qwen2.5:1.5b', 'qwen2.5:0.5b'],
    voice: async () => snapshot?.voice ?? checkVoice(false),
    cameraBinding: probeCameraBinding,
    browser: () => probeManagedBrowser(),
    dataDir: resolveDataDir(),
    installDir: (() => { try { return app.getAppPath(); } catch { return undefined; } })(),
    credentials: () => isEncryptionAvailable(),
  });
  for (const line of formatSelfCheckLog(report)) logSetup(line);
  return report;
}

export interface OcrStatus {
  ready: boolean;
  detail: string;
}

/** Folder holding the OCR language data (eng/chi_sim/chi_tra.traineddata). */
export function ocrDataDir(): string {
  return resourceDir(resolveDataDir(), 'ocr');
}

/** Whether all OCR language data files are present on disk (English +
 *  Simplified and Traditional Chinese, v0.2.24). */
export function checkOcr(): OcrStatus {
  const missing = OCR_DATA_URLS.filter((entry) => !fs.existsSync(path.join(ocrDataDir(), `${entry.code}.traineddata`)));
  if (missing.length === 0) {
    return { ready: true, detail: 'OCR language data is installed (English, Simplified and Traditional Chinese).' };
  }
  return { ready: false, detail: `OCR language data is not downloaded yet (${missing.map((m) => m.label).join(', ')} missing).` };
}

/** Download the OCR language data files that are missing (English,
 *  Simplified and Traditional Chinese — about 30 MB total). Files
 *  already on disk are skipped, so a machine that already has English
 *  only downloads the two Chinese files. After this, image text
 *  recognition works fully offline. */
export async function installOcrData(onProgress: (p: SetupProgress) => void): Promise<void> {
  const dir = ocrDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const missing = OCR_DATA_URLS.filter((entry) => !fs.existsSync(path.join(dir, `${entry.code}.traineddata`)));
  if (missing.length === 0) {
    onProgress({ stage: 'ocr', detail: 'OCR language data is already installed.', progress: 1 });
    return;
  }
  for (const entry of missing) {
    onProgress({ stage: 'ocr', detail: `Downloading OCR language data (${entry.label}, ${entry.size})…`, progress: null });
    await downloadFile(entry.url, path.join(dir, `${entry.code}.traineddata`), onProgress, 'ocr');
  }
  onProgress({ stage: 'ocr', detail: 'OCR language data installed.', progress: 1 });
}

export async function getSetupStatus(setupComplete: boolean): Promise<SetupStatus> {
  // Reuse failures too. A second cold speech probe could otherwise double the timeout.
  const snapshot = { ollama: await checkOllama(), voice: await checkVoice(false) };
  return { ...snapshot, ocr: checkOcr(), setupComplete, selfCheck: await runSetupSelfCheck(snapshot) };
}
