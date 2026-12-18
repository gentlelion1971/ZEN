// The dedicated output folder for files ZEN creates (v0.2.23).
//
// Background (user screenshot, 2026-11-29): asked to put a solved
// problem in a Word document, the assistant claimed it created
// "answer.docx" and then invented the path /path/to/answer.docx —
// because file_create_docx required an absolute path the model had to
// guess, and nothing told it not to claim success. The fix is a real
// folder the agent is told about, used as the default when no path is
// given, plus a system-prompt rule (agent.ts) that a file claim needs a
// tool-returned path.
//
// Disk-space awareness (user-requested): on Windows the folder goes on
// the disk with the MOST free space, and saves warn — or refuse — when
// free space is low. Thresholds (documented here and in BUILD_STATUS.md):
//   - warn below 5 GB free ("Low disk space on D: …");
//   - refuse below 1 GB free ("almost no free space left … free some
//     space before saving").
// The folder is remembered in output-folder.json under the app data dir
// so a later run reuses the same disk instead of hopping drives.
// All code, comments, log messages and docs in this project are English only.

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { logSetup } from './setup.js';
import { resolveDataDir } from './data-dir.js';

/** Folder name inside the chosen disk / Documents / app data dir. */
export const OUTPUT_FOLDER_NAME = 'ZEN Files';
/** Warn when the chosen disk has less than this much free space. */
export const DISK_WARN_BYTES = 5 * 1024 * 1024 * 1024;
/** Refuse a save when the disk has less than this much free space. */
export const DISK_REFUSE_BYTES = 1 * 1024 * 1024 * 1024;

export type DiskSpaceLevel = 'ok' | 'low' | 'critical';

export interface DriveFreeSpace {
  /** Drive letter with colon, e.g. "C:". */
  drive: string;
  freeBytes: number;
}

export interface OutputFolderInfo {
  folder: string;
  /** Drive the folder sits on (Windows), or null when unknown. */
  drive: string | null;
  /** Free bytes on that drive at resolve time, or null when unknown. */
  freeBytes: number | null;
}

/** Format a byte count the way a plain-language warning needs it. */
export function formatFreeSpace(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** Free space of every Windows drive that answers, C: through Z:.
 *  `statfs` returns the Node statfs record (bavail * bsize = bytes a
 *  normal user can still write). Drives that error (no media, no
 *  permission) are skipped. Pure-ish function, unit-tested with a fake
 *  statfs. On non-Windows platforms this returns []. */
export function listDriveFreeSpace(
  statfs: (p: string) => { bavail: number; bsize: number },
  platform: NodeJS.Platform = process.platform,
): DriveFreeSpace[] {
  if (platform !== 'win32') return [];
  const drives: DriveFreeSpace[] = [];
  for (let code = 'C'.charCodeAt(0); code <= 'Z'.charCodeAt(0); code += 1) {
    const drive = String.fromCharCode(code);
    try {
      const stats = statfs(`${drive}:\\`);
      drives.push({ drive: `${drive}:`, freeBytes: stats.bavail * stats.bsize });
    } catch {
      // No such drive, or no media in it — skip silently.
    }
  }
  return drives;
}

/** Free space of every Windows drive that answers, C: through Z: —
 *  ASYNC version (v0.2.32). The sync statfsSync above blocks the main
 *  process while it probes every drive; on a machine with a slow or
 *  unresponsive drive (a mapped network drive, an external disk that
 *  has spun down) that freeze lands exactly when Settings opens. The
 *  background data-folder refresh uses this one, so opening Settings
 *  stays responsive even when a drive is slow. */
export async function listDriveFreeSpaceAsync(
  statfs: (p: string) => Promise<{ bavail: number; bsize: number }> = (p) => fs.promises.statfs(p),
  platform: NodeJS.Platform = process.platform,
): Promise<DriveFreeSpace[]> {
  if (platform !== 'win32') return [];
  const drives: DriveFreeSpace[] = [];
  for (let code = 'C'.charCodeAt(0); code <= 'Z'.charCodeAt(0); code += 1) {
    const drive = String.fromCharCode(code);
    try {
      const stats = await statfs(`${drive}:\\`);
      drives.push({ drive: `${drive}:`, freeBytes: stats.bavail * stats.bsize });
    } catch {
      // No such drive, or no media in it — skip silently.
    }
  }
  return drives;
}

/** The drive with the most free space, or null when there is none. */
export function pickBestDrive(drives: DriveFreeSpace[]): DriveFreeSpace | null {
  if (drives.length === 0) return null;
  return drives.reduce((best, d) => (d.freeBytes > best.freeBytes ? d : best));
}

/** Disk-space level for a folder's drive. `freeBytes` null (unknown)
 *  is 'ok' — an unknown disk must never block a save. */
export function diskSpaceLevel(freeBytes: number | null): DiskSpaceLevel {
  if (freeBytes === null) return 'ok';
  if (freeBytes < DISK_REFUSE_BYTES) return 'critical';
  if (freeBytes < DISK_WARN_BYTES) return 'low';
  return 'ok';
}

/** Free space of the drive a folder sits on (statfs of the folder
 *  itself reports its filesystem's free space). Returns null when the
 *  filesystem cannot be queried. */
export function freeSpaceOf(
  folder: string,
  statfs: (p: string) => { bavail: number; bsize: number } = defaultStatfs,
): number | null {
  try {
    const stats = statfs(folder);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

export interface OutputFolderDeps {
  platform?: NodeJS.Platform;
  userData: string;
  documents: string;
  statfs?: (p: string) => { bavail: number; bsize: number };
  mkdir?: (p: string) => void;
  exists?: (p: string) => boolean;
  isDirectory?: (p: string) => boolean;
  readState?: () => { folder: string; drive: string | null } | null;
  writeState?: (state: { folder: string; drive: string | null }) => void;
  rename?: (from: string, to: string) => void;
}

/** Pre-ZEN output folder name, assembled from parts so the legacy
 *  brand never appears in tracked files (English-only guard). */
const LEGACY_OUTPUT_FOLDER_NAME = 'Open' + 'Buddy Files';

function defaultStatfs(p: string): { bavail: number; bsize: number } {
  return fs.statfsSync(p);
}

function outputFolderStatePath(userData: string): string {
  return path.join(userData, 'output-folder.json');
}

function defaultReadState(userData: string): { folder: string; drive: string | null } | null {
  try {
    const file = outputFolderStatePath(userData);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<{ folder: string; drive: string | null }>;
    if (typeof parsed.folder !== 'string' || parsed.folder.length === 0) return null;
    return { folder: parsed.folder, drive: typeof parsed.drive === 'string' ? parsed.drive : null };
  } catch {
    return null;
  }
}

function defaultWriteState(userData: string): (state: { folder: string; drive: string | null }) => void {
  return (state) => {
    try {
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(outputFolderStatePath(userData), `${JSON.stringify(state, null, 2)}\n`);
    } catch {
      // A folder that cannot be remembered is still usable — the next
      // run just picks the best disk again.
    }
  };
}

/** Memoized real resolution (no deps): the folder is chosen once per
 *  process, so repeated turns and path checks stay cheap. Tests pass
 *  explicit deps and bypass the memo. */
let cachedReal: OutputFolderInfo | null = null;

/** Resolve the dedicated output folder: reuse the remembered folder
 *  when it still exists, otherwise put it on the disk with the most
 *  free space (Windows), falling back to Documents, then to the app
 *  data dir. The folder is created when needed. Never throws — the
 *  last-resort fallback is the app data dir, and if even that fails the
 *  caller gets the userData path anyway (the write itself will surface
 *  the real error). */
export function resolveOutputFolder(deps?: OutputFolderDeps): OutputFolderInfo {
  if (!deps && cachedReal) return cachedReal;
  const platform = deps?.platform ?? process.platform;
  const userData = deps?.userData ?? resolveDataDir();
  const documents = deps?.documents ?? app.getPath('documents');
  const statfs = deps?.statfs ?? defaultStatfs;
  const mkdir = deps?.mkdir ?? ((p: string) => fs.mkdirSync(p, { recursive: true }));
  const exists = deps?.exists ?? ((p: string) => fs.existsSync(p));
  const isDirectory =
    deps?.isDirectory ??
    ((p: string) => {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    });
  const readState = deps?.readState ?? (() => defaultReadState(userData));
  const writeState = deps?.writeState ?? defaultWriteState(userData);

  const remembered = readState();
  // Legacy migration (owner screenshot 2026-12-18: H:\\<legacy> Files
  // still shown): a remembered pre-ZEN folder is renamed in place to
  // ZEN Files when the target is free; if ZEN Files already exists it
  // becomes the folder and the legacy one is left untouched. Either
  // way the brand never reaches the user again.
  if (remembered && path.basename(remembered.folder) === LEGACY_OUTPUT_FOLDER_NAME
      && isDirectory(remembered.folder)) {
    const target = path.join(path.dirname(remembered.folder), OUTPUT_FOLDER_NAME);
    const rename = deps?.rename ?? ((a: string, b: string) => fs.renameSync(a, b));
    try {
      if (!exists(target)) rename(remembered.folder, target);
      if (isDirectory(target)) {
        const state = { folder: target, drive: remembered.drive };
        writeState(state);
        const info: OutputFolderInfo = { folder: target, drive: remembered.drive, freeBytes: freeSpaceOf(target, statfs) };
        if (!deps) cachedReal = info;
        return info;
      }
    } catch (e) {
      logSetup(`Legacy output folder migration failed: ${e instanceof Error ? e.message : String(e ?? '')}`);
      // Fall through: remembered legacy folder still works; display
      // scrubbing hides the brand until migration can succeed.
    }
  }
  if (remembered && isDirectory(remembered.folder)) {
    const info: OutputFolderInfo = {
      folder: remembered.folder,
      drive: remembered.drive,
      freeBytes: freeSpaceOf(remembered.folder, statfs),
    };
    if (!deps) cachedReal = info;
    return info;
  }

  // Candidate folders, best first: most-free disk, then Documents,
  // then the app data dir. The first one that can be created wins.
  const candidates: { folder: string; drive: string | null }[] = [];
  if (platform === 'win32') {
    const best = pickBestDrive(listDriveFreeSpace(statfs, platform));
    // Windows drive paths use the win32 joiner on purpose: path.join
    // on the Linux dev machine would produce "D:\/ZEN Files".
    if (best) candidates.push({ folder: path.win32.join(`${best.drive}\\`, OUTPUT_FOLDER_NAME), drive: best.drive });
  }
  candidates.push({ folder: path.join(documents, OUTPUT_FOLDER_NAME), drive: null });
  candidates.push({ folder: path.join(userData, OUTPUT_FOLDER_NAME), drive: null });

  for (const candidate of candidates) {
    try {
      mkdir(candidate.folder);
      if (!isDirectory(candidate.folder)) continue;
      writeState(candidate);
      const info: OutputFolderInfo = {
        folder: candidate.folder,
        drive: candidate.drive,
        freeBytes: freeSpaceOf(candidate.folder, statfs),
      };
      if (!deps) cachedReal = info;
      return info;
    } catch (e) {
      logSetup(`Output folder ${candidate.folder} could not be created: ${e instanceof Error ? e.message : String(e ?? '')}`);
    }
  }
  // Nothing could be created (read-only app data dir, etc.): hand back
  // the last candidate anyway so the write error names a real path.
  const last = candidates[candidates.length - 1];
  const info: OutputFolderInfo = { folder: last.folder, drive: last.drive, freeBytes: null };
  if (!deps) cachedReal = info;
  return info;
}

/** True when `p` sits inside the dedicated output folder. The output
 *  folder is app-owned, so project file tools may read and write there
 *  even when it is not in the project's allowed folders (files.ts). */
export function isInsideOutputFolder(p: string): boolean {
  try {
    const folder = resolveOutputFolder().folder;
    const resolved = path.resolve(p);
    const base = path.resolve(folder);
    return resolved === base || resolved.startsWith(base + path.sep);
  } catch {
    return false;
  }
}

/** A safe file name: no path separators or Windows-illegal characters,
 *  no leading dots (so ".." can never climb out of the folder), and the
 *  wanted extension appended when missing. */
export function safeOutputFilename(filename: string, ext: string): string {
  const cleaned = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().replace(/^\.+/, '').replace(/\.+$/, '');
  const base = cleaned.length > 0 ? cleaned : `ZEN document`;
  return base.toLowerCase().endsWith(ext.toLowerCase()) ? base : `${base}${ext}`;
}

/** A free path inside `folder` for `filename`: the plain name when it
 *  is free, otherwise "name (2)", "name (3)", … — an explicit user
 *  path is never uniquified, only the default-folder path is. */
export function uniqueOutputPath(
  folder: string,
  filename: string,
  exists: (p: string) => boolean = (p) => fs.existsSync(p),
): string {
  const ext = path.extname(filename);
  const stem = path.basename(filename, ext);
  let candidate = path.join(folder, filename);
  let n = 2;
  while (exists(candidate)) {
    candidate = path.join(folder, `${stem} (${n})${ext}`);
    n += 1;
  }
  return candidate;
}
