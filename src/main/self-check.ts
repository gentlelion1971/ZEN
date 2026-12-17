// Post-install / post-repair self-check (Stage 5, Lane E).
//
// Installation success used to mean "files were copied". This module
// verifies actual functionality instead: Ollama answers, a usable model
// is present, voice components are valid, the browser launches against a
// loopback page, the per-user data directory is writable (the install
// directory may legitimately be read-only, e.g. under Program Files),
// and OS credential encryption is available.
//
// The check is read-only: it never downloads, installs or repairs by
// itself. Each failing item carries an actionable repair hint and says
// whether that repair needs a download (and therefore user approval).
// All code, comments, log messages and docs in this project are English only.

import {createHash, randomUUID} from 'node:crypto';
import {CameraTurn} from './camera-turn.js';
import fs from 'node:fs';
import path from 'node:path';

export type SelfCheckId =
  | 'ollama'
  | 'model'
  | 'voice'
  | 'camera-binding'
  | 'browser'
  | 'data-dir'
  | 'credentials';

export interface SelfCheckItem {
  id: SelfCheckId;
  label: string;
  ok: boolean;
  detail: string;
  /** What the user (or an approved repair run) should do next. */
  repair?: string;
  /** True when the repair downloads components and needs approval first. */
  repairNeedsDownload?: boolean;
}

export interface SelfCheckReport {
  ok: boolean;
  checkedAt: string;
  items: SelfCheckItem[];
  /** One-line summary suitable for a log line or a status banner. */
  summary: string;
}

export interface SelfCheckProbes {
  /** Ollama reachability plus installed model tags. */
  ollama: () => Promise<{ available: boolean; models: string[]; error?: string }>;
  /** Model tags that count as usable; empty means any installed model. */
  acceptableModels?: string[];
  /** Voice readiness (Whisper/Piper files and sidecar). */
  voice: () => Promise<{ ready: boolean; detail: string }>;
  /** Local attachment isolation only. Never requests access to a camera. */
  cameraBinding?: () => boolean;
  /** Launch the browser headless against a loopback page. */
  browser: () => Promise<boolean>;
  /** Per-user data directory that must be writable. */
  dataDir: string;
  /** Install directory; read-only is acceptable and reported, not failed. */
  installDir?: string;
  /** OS credential encryption (DPAPI/Keychain) availability. */
  credentials: () => boolean;
  now?: () => Date;
}

/** Probe writability by creating and removing a uniquely named file.
 *  Never writes into the install directory: state belongs in the
 *  per-user data directory. */
export function probeDirWritable(dir: string): { ok: boolean; detail: string } {
  const probe = path.join(dir, `.zen-self-check-${randomUUID()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(probe, 'wx', 0o600);
    try { fs.writeFileSync(fd, 'zen self-check\n'); }
    finally {
      try { fs.closeSync(fd); }
      finally { fs.unlinkSync(probe); }
    }
    return { ok: true, detail: `Data folder is writable: ${dir}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `Data folder is not writable: ${dir} (${message})` };
  }
}

function installDirNote(installDir?: string): string {
  if (!installDir) return '';
  try {
    fs.accessSync(installDir, fs.constants.W_OK);
    return ' Install folder is writable.';
  } catch {
    return ' Install folder is read-only, which is fine: ZEN keeps state in the data folder.';
  }
}

/** Exercise the production capture cache with isolated synthetic bytes.
 * Never consume a pending user photo or infer camera permission from this probe. */
export function probeCameraBinding(): boolean {
  const cache = new CameraTurn();
  function capture(label: string) {
    const bytes = Buffer.from(label);
    const file = {kind: 'image', sha256: createHash('sha256').update(bytes).digest('hex')};
    const id = cache.remember(bytes.toString('base64'), {
      model: 'fixture', description: label, photoPath: '', ocrText: '', visionRefused: false,
    }, 0);
    return {id, file};
  }
  const first = capture('first'), second = capture('second'), mismatch = capture('other');
  return cache.take(mismatch.id, [first.file]) === undefined &&
    cache.take(second.id, [second.file])?.answer === 'second' &&
    cache.take(first.id, [first.file])?.answer === 'first' &&
    cache.take(first.id, [first.file]) === undefined;
}

export async function runSelfCheck(probes: SelfCheckProbes): Promise<SelfCheckReport> {
  const items: SelfCheckItem[] = [];

  let models: string[] = [];
  try {
    const status = await probes.ollama();
    models = status.models;
    items.push(status.available
      ? { id: 'ollama', label: 'Local AI engine (Ollama)', ok: true, detail: 'Ollama is answering.' }
      : {
          id: 'ollama', label: 'Local AI engine (Ollama)', ok: false,
          detail: `Ollama is not answering${status.error ? `: ${status.error}` : ''}.`,
          repair: 'Start Ollama, or run Repair in Settings to reinstall it.',
          repairNeedsDownload: true,
        });
  } catch (error) {
    items.push({
      id: 'ollama', label: 'Local AI engine (Ollama)', ok: false,
      detail: `Ollama check failed: ${error instanceof Error ? error.message : String(error)}`,
      repair: 'Start Ollama, or run Repair in Settings to reinstall it.',
      repairNeedsDownload: true,
    });
  }

  const acceptable = probes.acceptableModels ?? [];
  const usable = acceptable.length
    ? models.filter((tag) => acceptable.some((want) => tag === want || tag.startsWith(`${want}:`)))
    : models;
  items.push(usable.length
    ? { id: 'model', label: 'AI model', ok: true, detail: `Usable model installed: ${usable[0]}.` }
    : {
        id: 'model', label: 'AI model', ok: false,
        detail: models.length
          ? `Installed models (${models.join(', ')}) do not include a supported chat model.`
          : 'No AI model is installed yet.',
        repair: 'Download a model in Settings (several GB; ZEN asks before downloading).',
        repairNeedsDownload: true,
      });

  try {
    const voice = await probes.voice();
    items.push(voice.ready
      ? { id: 'voice', label: 'Voice (speech in/out)', ok: true, detail: voice.detail }
      : {
          id: 'voice', label: 'Voice (speech in/out)', ok: false, detail: voice.detail,
          repair: 'Run Repair Voice in Settings; corrupt or incomplete files are replaced automatically.',
          repairNeedsDownload: true,
        });
  } catch (error) {
    items.push({
      id: 'voice', label: 'Voice (speech in/out)', ok: false,
      detail: `Voice check failed: ${error instanceof Error ? error.message : String(error)}`,
      repair: 'Run Repair Voice in Settings.',
      repairNeedsDownload: true,
    });
  }

  if (probes.cameraBinding) {
    let ok = false;
    try { ok = probes.cameraBinding() === true; } catch { /* fail closed */ }
    items.push({
      id: 'camera-binding', label: 'Camera attachment handling', ok,
      detail: ok ? 'Synthetic photo binding and single use verified. Camera hardware and OCR untested.'
        : 'Camera attachment isolation failed. Do not submit photos until repaired.',
      ...(ok ? {} : {repair: 'Restart ZEN and repeat the self-check before attaching photos.', repairNeedsDownload: false}),
    });
  }

  let browserOk = false;
  try { browserOk = await probes.browser(); } catch { browserOk = false; }
  items.push(browserOk
    ? { id: 'browser', label: 'Web browser', ok: true, detail: 'Browser launched and loaded a local test page.' }
    : {
        id: 'browser', label: 'Web browser', ok: false,
        detail: 'The browser did not launch.',
        repair: 'ZEN will offer to download its browser component; approve it in Settings if prompted.',
        repairNeedsDownload: true,
      });

  const data = probeDirWritable(probes.dataDir);
  items.push({
    id: 'data-dir', label: 'Data folder', ok: data.ok,
    detail: data.detail + installDirNote(probes.installDir),
    ...(data.ok ? {} : {
      repair: 'Pick a writable data folder in Settings, or fix permissions on the current one.',
      repairNeedsDownload: false,
    }),
  });

  let credentialsOk = false;
  try { credentialsOk = probes.credentials(); } catch { credentialsOk = false; }
  items.push(credentialsOk
    ? { id: 'credentials', label: 'Credential storage', ok: true, detail: 'OS credential encryption is available.' }
    : {
        id: 'credentials', label: 'Credential storage', ok: false,
        detail: 'OS credential encryption is unavailable, so passwords cannot be stored safely.',
        repair: 'Sign in with your normal Windows account so DPAPI is available, then restart ZEN.',
        repairNeedsDownload: false,
      });

  const failed = items.filter((item) => !item.ok);
  return {
    ok: failed.length === 0,
    checkedAt: (probes.now?.() ?? new Date()).toISOString(),
    items,
    summary: failed.length === 0
      ? 'Self-check passed for local components. Microphone, speaker and camera hardware were not tested.'
      : `Self-check found ${failed.length} problem${failed.length === 1 ? '' : 's'}: ${failed.map((item) => item.label).join(', ')}.`,
  };
}

/** Render the report as plain log lines for setup-log.txt. */
export function formatSelfCheckLog(report: SelfCheckReport): string[] {
  const lines = [`Self-check at ${report.checkedAt}: ${report.summary}`];
  for (const item of report.items) {
    lines.push(`  [${item.ok ? 'ok' : 'FAIL'}] ${item.label}: ${item.detail}`);
    if (!item.ok && item.repair) {
      lines.push(`       Repair: ${item.repair}${item.repairNeedsDownload ? ' (download; approval required)' : ''}`);
    }
  }
  return lines;
}
