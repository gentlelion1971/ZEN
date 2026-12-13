// First-run hardware survey + automatic model selection (v0.2.25).
//
// User call (2026-11-29): qwen3:8b is not good, qwen3:14b is good — 14b
// should be the default. Better: OpenBuddy should ALWAYS evaluate first —
// check the computer (OS, hardware condition, GPU installed + capability,
// CPU + RAM, disks + which disk has most free space), then automatically
// select the appropriate model. Create the needed folders, write all this
// information into the install log (setup-log.txt).
//
// Rules:
// - The survey runs on first run (SetupWizard) and can be re-run from
//   Settings ("Re-check my computer"). It is fast (a few seconds, no model
//   downloads inside the survey itself) and never blocks the chat UI — the
//   caller shows a plain-language progress line while it runs.
// - The survey only PICKS the default when no model has been chosen yet
//   (fresh install) or when the user explicitly re-runs it and accepts the
//   recommendation. An existing install keeps its selected model; if the
//   selected model does not fit the hardware, Settings says so plainly and
//   offers the fitting alternative — never a silent downgrade mid-chat.
// - Model-choice table (documented here and in BUILD_STATUS.md). VRAM is
//   the deciding factor — the chat model lives in video memory:
//     VRAM >= 11 GB  -> qwen3:14b (~9 GB) — best quality, fits with room
//     VRAM 6–11 GB   -> qwen3:8b  (~5 GB) — 14b would not fit
//     VRAM < 6 GB, or no GPU -> qwen3:4b (~2.5 GB) — smallest model that
//       still answers well; on CPU-only machines it runs on the CPU.
//     VRAM unknown but a GPU is present -> qwen3:8b (middle ground;
//       Ollama offloads to CPU what does not fit, so it still runs).
//   The vision model (qwen2.5vl:3b, ~2 GB) and the voice engine do not
//   depend on this table: vision runs sequentially (Ollama swaps models),
//   voice runs on the CPU sidecar.
// - GPU probing: nvidia-smi first (ships with the NVIDIA driver, usually
//   at C:\Windows\System32\nvidia-smi.exe); WMI fallback for AMD/Intel
//   cards (names only — Win32_VideoController.AdapterRAM is a 32-bit value
//   and reports 4294967295 for any card over 4 GB, so its VRAM is
//   untrustworthy and recorded as unknown). No GPU at all is recorded
//   plainly, never as an error.
// - Folders: the survey creates the needed folders through the existing
//   resolveOutputFolder() ("OpenBuddy Files" on the disk with the most
//   free space, v0.2.23 rule) and the app data dir; the full result is
//   written to setup-log.txt in plain readable lines, and a one-or-two-line
//   summary is shown in the UI.
// All code, comments, log messages and docs in this project are English only.

import { spawnSync } from './background-process.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatFreeSpace, resolveOutputFolder } from './output-folder.js';
import { logSetup } from './setup.js';

/** Video memory thresholds (bytes) for the model-choice table. */
export const VRAM_FOR_14B_BYTES = 11 * 1024 * 1024 * 1024;
export const VRAM_FOR_8B_BYTES = 6 * 1024 * 1024 * 1024;

export interface GpuInfo {
  /** e.g. "NVIDIA GeForce RTX 3060". */
  name: string;
  /** Total video memory in bytes, or null when it could not be read. */
  vramBytes: number | null;
}

export interface DiskInfo {
  /** Drive letter with colon, e.g. "C:". */
  drive: string;
  totalBytes: number;
  freeBytes: number;
}

export interface HardwareSurvey {
  os: { label: string; platform: string; release: string };
  cpu: { model: string; cores: number };
  /** Total system RAM in bytes. */
  ramBytes: number;
  gpus: GpuInfo[];
  disks: DiskInfo[];
  /** Drive with the most free space, or null when no disk answered. */
  bestDisk: string | null;
  /** Recommended chat model tag, e.g. "qwen3:14b". */
  recommendedModel: string;
  /** Plain-language reason for the recommendation. */
  recommendedReason: string;
  /** ISO timestamp of the survey. */
  surveyedAt: string;
}

/** Dependencies of the survey, injectable so unit tests can drive every
 *  branch without real hardware. Production passes the real ones. */
export interface SurveyDeps {
  platform?: NodeJS.Platform;
  /** os.release(), e.g. "10.0.26100". */
  release?: string;
  /** os.type(), e.g. "Windows_NT". */
  osType?: string;
  cpuModel?: string;
  cpuCount?: number;
  totalMemBytes?: number;
  /** Run a command synchronously and return its stdout, or null when it
   *  cannot run / fails / times out. Defaults to spawnSync. */
  execFile?: (cmd: string, args: string[]) => string | null;
  /** Node statfs record (blocks/bsize/bavail). Defaults to fs.statfsSync. */
  statfs?: (p: string) => { blocks: number; bavail: number; bsize: number };
}

export function defaultExecFile(cmd: string, args: string[]): string | null {
  try {
    const result = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15_000, windowsHide: true });
    if (result.error || result.status !== 0) return null;
    return typeof result.stdout === 'string' ? result.stdout : null;
  } catch {
    return null;
  }
}

function defaultStatfs(p: string): { blocks: number; bavail: number; bsize: number } {
  return fs.statfsSync(p);
}

/** Human-readable OS label from platform + release. Windows build 22000+
 *  is Windows 11; 10240+ is Windows 10. Anything else keeps the raw
 *  platform + release so the log never invents a version. Pure, unit-tested. */
export function osLabel(platform: NodeJS.Platform, release: string, osType: string): string {
  if (platform === 'win32') {
    const build = Number.parseInt(release.split('.')[2] ?? '', 10);
    if (!Number.isNaN(build) && build >= 22000) return 'Windows 11';
    if (!Number.isNaN(build) && build >= 10240) return 'Windows 10';
    return `Windows (build ${release})`;
  }
  return `${osType} ${release}`.trim();
}

/** Parse nvidia-smi CSV output ("name, memory.total", no header) into GPU
 *  records. Lines look like "NVIDIA GeForce RTX 3060, 12288 MiB". Pure,
 *  unit-tested. */
export function parseNvidiaSmi(csv: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const rawLine of csv.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(.*?),\s*([\d.]+)\s*MiB\s*$/);
    if (!match) continue;
    const name = match[1].trim();
    const mib = Number.parseFloat(match[2]);
    if (!name || Number.isNaN(mib)) continue;
    gpus.push({ name, vramBytes: Math.round(mib * 1024 * 1024) });
  }
  return gpus;
}

/** Parse `wmic path win32_VideoController get name,AdapterRAM /format:csv`
 *  output into GPU records. The CSV is "Node,Name,AdapterRAM". AdapterRAM
 *  is a 32-bit value: 0 or 4294967295 means "over 4 GB / unknown", so VRAM
 *  is recorded as null in that case (never a wrong number). Pure,
 *  unit-tested. */
export function parseWmicVideoControllers(csv: string): GpuInfo[] {
  const gpus: GpuInfo[] = [];
  for (const rawLine of csv.split('\n')) {
    const line = rawLine.trim();
    if (!line || /^node,/i.test(line)) continue;
    const parts = line.split(',');
    if (parts.length < 2) continue;
    const ramRaw = parts[parts.length - 1].trim();
    const name = parts.slice(1, parts.length - 1).join(',').trim();
    if (!name) continue;
    const ram = Number.parseInt(ramRaw, 10);
    const vramBytes = !Number.isNaN(ram) && ram > 0 && ram < 4294967295 ? ram : null;
    gpus.push({ name, vramBytes });
  }
  return gpus;
}

/** Probe the GPUs on this machine: nvidia-smi first (exact VRAM), then
 *  WMI for other cards (names, VRAM usually unknown). Returns [] when no
 *  GPU is found or no probe works — that is a result, not an error. */
export function probeGpus(deps: SurveyDeps): GpuInfo[] {
  const execFile = deps.execFile ?? defaultExecFile;
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') {
    const smiCandidates = ['nvidia-smi', path.join('C:', 'Windows', 'System32', 'nvidia-smi.exe')];
    for (const cmd of smiCandidates) {
      const out = execFile(cmd, ['--query-gpu=name,memory.total', '--format=csv,noheader']);
      const parsed = out ? parseNvidiaSmi(out) : [];
      if (parsed.length > 0) return parsed;
    }
    const wmic = execFile('wmic', ['path', 'win32_VideoController', 'get', 'name,AdapterRAM', '/format:csv']);
    const wmicParsed = wmic ? parseWmicVideoControllers(wmic) : [];
    if (wmicParsed.length > 0) return wmicParsed;
    return [];
  }
  // Non-Windows: nvidia-smi only (the dev machine path — no WMI here).
  const out = execFile('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader']);
  return out ? parseNvidiaSmi(out) : [];
}

/** Free + total space of every Windows drive that answers, C: through Z:.
 *  Drives that error (no media, no permission) are skipped. Pure-ish,
 *  unit-tested with a fake statfs. On non-Windows platforms this returns
 *  [] (the output folder falls back to Documents / app data dir there). */
export function listDiskInfo(
  statfs: (p: string) => { blocks: number; bavail: number; bsize: number },
  platform: NodeJS.Platform = process.platform,
): DiskInfo[] {
  if (platform !== 'win32') return [];
  const disks: DiskInfo[] = [];
  for (let code = 'C'.charCodeAt(0); code <= 'Z'.charCodeAt(0); code += 1) {
    const drive = String.fromCharCode(code);
    try {
      const stats = statfs(`${drive}:\\`);
      disks.push({
        drive: `${drive}:`,
        totalBytes: stats.blocks * stats.bsize,
        freeBytes: stats.bavail * stats.bsize,
      });
    } catch {
      // No such drive, or no media in it — skip silently.
    }
  }
  return disks;
}

/** The most video memory on any GPU, or null when no GPU reports VRAM. */
export function maxVramBytes(gpus: GpuInfo[]): number | null {
  let best: number | null = null;
  for (const gpu of gpus) {
    if (gpu.vramBytes !== null && (best === null || gpu.vramBytes > best)) best = gpu.vramBytes;
  }
  return best;
}

/** Pick the recommended chat model from the hardware. Pure, unit-tested.
 *  The reason is plain language with the numbers that decided it. */
export function chooseChatModel(gpus: GpuInfo[]): { tag: string; reason: string } {
  const vram = maxVramBytes(gpus);
  if (vram !== null && vram >= VRAM_FOR_14B_BYTES) {
    return {
      tag: 'qwen3:14b',
      reason: `This PC has ${formatFreeSpace(vram)} of video memory, so qwen3:14b (about 9 GB) fits and gives the best answers.`,
    };
  }
  if (vram !== null && vram >= VRAM_FOR_8B_BYTES) {
    return {
      tag: 'qwen3:8b',
      reason: `This PC has ${formatFreeSpace(vram)} of video memory — qwen3:14b needs about 9 GB, so qwen3:8b (about 5 GB) is the largest model that fits.`,
    };
  }
  if (vram !== null) {
    return {
      tag: 'qwen3:4b',
      reason: `This PC has only ${formatFreeSpace(vram)} of video memory, so qwen3:4b (about 2.5 GB) is the largest model that fits comfortably.`,
    };
  }
  if (gpus.length > 0) {
    return {
      tag: 'qwen3:8b',
      reason: `A graphics card was found (${gpus.map((g) => g.name).join(', ')}), but its video memory could not be read, so qwen3:8b (about 5 GB) is the safe middle choice — a larger model would only be slow if it does not fit.`,
    };
  }
  return {
    tag: 'qwen3:4b',
    reason: 'No graphics card was found, so qwen3:4b (about 2.5 GB) is the choice — it runs on the CPU and still answers well.',
  };
}

/** Validate a stored hardware survey before it reaches the renderer
 *  (v0.2.32): Settings renders `survey.os.label`, `survey.cpu.model`
 *  and `survey.gpus.map` with only a `survey` truthiness guard, so a
 *  stored survey that is missing those fields throws during render —
 *  and with no error boundary that unmounts the whole app into a
 *  black window. The stored JSON is returned unvalidated by
 *  `setup:hardware-survey-get`; an invalid survey is treated as "not
 *  checked yet" instead of crashing Settings. Pure, unit-tested. */
export function isValidSurvey(value: unknown): value is HardwareSurvey {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Partial<HardwareSurvey>;
  if (!s.os || typeof s.os !== 'object' || typeof (s.os as { label?: unknown }).label !== 'string') return false;
  if (!s.cpu || typeof s.cpu !== 'object' || typeof (s.cpu as { model?: unknown }).model !== 'string') return false;
  if (typeof (s.cpu as { cores?: unknown }).cores !== 'number') return false;
  if (typeof s.ramBytes !== 'number') return false;
  if (!Array.isArray(s.gpus)) return false;
  if (!s.gpus.every((g) => g && typeof g === 'object' && typeof (g as { name?: unknown }).name === 'string')) return false;
  if (!Array.isArray(s.disks)) return false;
  if (typeof s.recommendedModel !== 'string' || !s.recommendedModel) return false;
  if (typeof s.recommendedReason !== 'string') return false;
  if (typeof s.surveyedAt !== 'string' || !s.surveyedAt) return false;
  return true;
}

/** Collect the survey (no folders, no logging, no persistence — the
 *  caller in runHardwareSurvey adds those). Never throws for a single
 *  failed probe: a probe that fails records "unknown" and the survey
 *  continues. */
export function collectHardwareSurvey(deps: SurveyDeps = {}): HardwareSurvey {
  const platform = deps.platform ?? process.platform;
  const release = deps.release ?? os.release();
  const osType = deps.osType ?? os.type();
  let cpuModel = deps.cpuModel ?? '';
  let cpuCount = deps.cpuCount ?? 0;
  if (!cpuModel || cpuCount === 0) {
    try {
      const cpus = os.cpus();
      cpuModel = cpuModel || cpus[0]?.model || 'Unknown CPU';
      cpuCount = cpuCount || cpus.length;
    } catch {
      cpuModel = cpuModel || 'Unknown CPU';
      cpuCount = cpuCount || 0;
    }
  }
  const ramBytes = deps.totalMemBytes ?? os.totalmem();
  let gpus: GpuInfo[] = [];
  try {
    gpus = probeGpus(deps);
  } catch {
    gpus = [];
  }
  const disks = listDiskInfo(deps.statfs ?? defaultStatfs, platform);
  const bestDisk = disks.length > 0 ? disks.reduce((b, d) => (d.freeBytes > b.freeBytes ? d : b)).drive : null;
  const choice = chooseChatModel(gpus);
  return {
    os: { label: osLabel(platform, release, osType), platform, release },
    cpu: { model: cpuModel, cores: cpuCount },
    ramBytes,
    gpus,
    disks,
    bestDisk,
    recommendedModel: choice.tag,
    recommendedReason: choice.reason,
    surveyedAt: new Date().toISOString(),
  };
}

/** One-or-two-line plain-language summary for the UI (setup screen and
 *  Settings). Example: "Your PC: Windows 11, NVIDIA GeForce RTX 3060
 *  (12.0 GB video memory), 32 GB RAM — using qwen3:14b". Pure, unit-tested. */
export function formatSurveySummary(survey: HardwareSurvey): string {
  const gpuPart =
    survey.gpus.length === 0
      ? 'no graphics card detected'
      : survey.gpus
          .map((g) => `${g.name}${g.vramBytes !== null ? ` (${formatFreeSpace(g.vramBytes)} video memory)` : ''}`)
          .join(' + ');
  return `Your PC: ${survey.os.label}, ${gpuPart}, ${formatFreeSpace(survey.ramBytes)} RAM — using ${survey.recommendedModel}`;
}

/** Full plain-readable log lines for setup-log.txt (the install log). */
export function formatSurveyLogLines(survey: HardwareSurvey): string[] {
  const lines: string[] = [
    `=== Hardware survey (${survey.surveyedAt}) ===`,
    `OS: ${survey.os.label} (${survey.os.platform}, release ${survey.os.release})`,
    `CPU: ${survey.cpu.model} (${survey.cpu.cores} cores)`,
    `RAM: ${formatFreeSpace(survey.ramBytes)}`,
  ];
  if (survey.gpus.length === 0) {
    lines.push('GPU: none detected');
  } else {
    for (const gpu of survey.gpus) {
      lines.push(
        `GPU: ${gpu.name} — ${gpu.vramBytes !== null ? `${formatFreeSpace(gpu.vramBytes)} video memory` : 'video memory could not be read'}`,
      );
    }
  }
  if (survey.disks.length === 0) {
    lines.push('Disks: no Windows drives answered (non-Windows or statfs unavailable)');
  } else {
    for (const disk of survey.disks) {
      lines.push(`Disk ${disk.drive} ${formatFreeSpace(disk.totalBytes)} total, ${formatFreeSpace(disk.freeBytes)} free`);
    }
    lines.push(`Most free space: ${survey.bestDisk}`);
  }
  lines.push(`Recommended chat model: ${survey.recommendedModel} — ${survey.recommendedReason}`);
  return lines;
}

/** Does a model fit the surveyed hardware? The caller passes the model's
 *  VRAM need in GB (from the model catalog, or null for a tag the catalog
 *  does not know). 'unknown' when either side cannot be read — an unknown
 *  must never block the user. Pure, unit-tested. */
export function modelFitsHardware(
  modelVramGb: number | null,
  maxVram: number | null,
): 'fits' | 'too-big' | 'unknown' {
  if (modelVramGb === null || maxVram === null) return 'unknown';
  return modelVramGb * 1024 * 1024 * 1024 <= maxVram ? 'fits' : 'too-big';
}

export interface RunSurveyDeps extends SurveyDeps {
  /** Defaults to logSetup (setup-log.txt). */
  log?: (msg: string) => void;
  /** Defaults to resolveOutputFolder() from output-folder.ts (creates the
   *  folder). The survey records the folder it landed in. */
  resolveOutputFolder?: () => { folder: string; drive: string | null };
  /** Defaults to a no-op (the caller in main.ts persists via settings). */
  saveSurvey?: (survey: HardwareSurvey) => void;
}

/** Run the full survey: collect the hardware, create the needed folders,
 *  write the full result to the install log, persist it, and return it.
 *  Never throws for a failed probe — the survey records "unknown" instead. */
export function runHardwareSurvey(deps: RunSurveyDeps = {}): HardwareSurvey {
  const survey = collectHardwareSurvey(deps);
  const log = deps.log ?? logSetup;
  let outputFolder = '';
  try {
    const resolved = (deps.resolveOutputFolder ?? resolveOutputFolder)();
    outputFolder = resolved.folder;
  } catch (e) {
    log(`Hardware survey: could not create the output folder: ${e instanceof Error ? e.message : String(e ?? '')}`);
  }
  for (const line of formatSurveyLogLines(survey)) log(line);
  if (outputFolder) log(`Output folder: ${outputFolder}`);
  deps.saveSurvey?.(survey);
  return survey;
}
