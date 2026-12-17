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

import fs from 'node:fs';
import path from 'node:path';

export type SelfCheckId =
  | 'ollama'
  | 'model'
  | 'voice'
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
  const probe = path.join(dir, `.zen-self-check-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, 'zen self-check\n');
    fs.rmSync(probe, { force: true });
    return { ok: true, detail: `Data folder is writable: ${dir}` };
  } catch (error) {
    try { fs.rmSync(probe, { force: true }); } catch { /* best effort */ }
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
      ? 'Self-check passed: engine, model, voice, browser, data folder and credential storage are working.'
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
