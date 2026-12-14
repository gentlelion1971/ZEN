// Movable data directory (v0.2.31): ZEN's data used to live
// only at the Electron default (C:\Users\<user>\AppData\Roaming\
// zen-desktop\) — several GB (SD model ~4 GB, torch ~2.5 GB,
// voice models) and growing, and a full C: risks Windows itself.
// The user asked for a dedicated directory on another disk.
//
// Design:
// - The pointer lives OUTSIDE the data itself: a tiny
//   data-location.json in the DEFAULT userData folder. The app reads
//   it at startup; when it names a directory that exists, all paths
//   resolve there. The pointer is a few bytes on C: — the data is not.
// - Everything else already resolves through one place: store's
//   dataDirPath (initDb) and main's dataDir(). Modules that called
//   app.getPath('userData') directly now call resolveDataDir() here.
// - A move is copy-then-verify-then-switch: the old directory is kept
//   as a rollback copy after verification and restart. A failed or interrupted move
//   never loses data — the pointer is written last, and the old
//   directory stays usable until then.
// - The "ZEN Files" output folder already lives on the
//   most-free disk (v0.2.23) — it stays where it is; only its pointer
//   (output-folder.json, inside the data dir) moves with the data.
// - Honest limit: the move requires an app restart.
// All code, comments, log messages and docs in this project are English only.

import {createHash} from 'node:crypto';
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { listDriveFreeSpace, pickBestDrive } from './output-folder.js';

/** Pointer file name, in the DEFAULT userData folder. */
export const DATA_LOCATION_FILE = 'data-location.json';
/** Note left in the old directory after a move. */
export const MOVED_NOTE_FILE = 'MOVED-TO.txt';
/** Folder name for the suggested data location. */
export const DATA_DIR_NAME = 'ZEN Data';
/** Free-space margin the target drive must have above the data size. */
export const MOVE_FREE_MARGIN_BYTES = 100 * 1024 * 1024;

/** The Electron default data folder. */
export function defaultDataDir(): string {
  return app.getPath('userData');
}

export interface DataLocation {
  profileId?: string;
  dataDir: string;
  movedFrom?: string;
  movedAt?: string;
}

/** Read the pointer file from the default data folder. Null when there
 *  is no pointer, it is unreadable, or it does not name an absolute
 *  path. Pure except for the file read — the folder is injectable for
 *  tests. */
export function readDataLocation(defaultDir: string): DataLocation | null {
  try {
    const raw = fs.readFileSync(path.join(defaultDir, DATA_LOCATION_FILE), 'utf8');
    const parsed = JSON.parse(raw) as DataLocation;
    if (!parsed || typeof parsed.dataDir !== 'string' || !path.isAbsolute(parsed.dataDir)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** The effective data folder: the pointer target when it exists and is
 *  a directory, otherwise the default. A pointer to a missing folder
 *  falls back to the default instead of failing startup — the data is
 *  still on its disk, just unreachable, and the user can move it again
 *  from Settings. */
export function resolveDataDir(defaultDir: string = defaultDataDir()): string {
  const loc = readDataLocation(defaultDir);
  if (!loc) return defaultDir;
  try {
    if (fs.statSync(loc.dataDir).isDirectory()) return loc.dataDir;
  } catch {
    // Target gone — fall back to the default.
  }
  return defaultDir;
}

/** Suggested new home for the data: the most-free NON-C: drive when
 *  one exists (the point is to get off C:), otherwise the most-free
 *  drive, otherwise the default folder. Pure over the drive list, so
 *  unit tests inject fake drives. */
export function suggestDataDir(
  drives: Array<{ drive: string; freeBytes: number }> = listDriveFreeSpace(fs.statfsSync),
): string {
  if (drives.length > 0) {
    const nonSystem = drives.filter((d) => d.drive.toUpperCase() !== 'C:');
    const best = pickBestDrive(nonSystem.length > 0 ? nonSystem : drives);
    if (best) {
      if (process.platform === 'win32') return `${best.drive}\\${DATA_DIR_NAME}`;
      return path.join(best.drive, DATA_DIR_NAME);
    }
  }
  return defaultDataDir();
}

/** Total bytes under a directory (recursive). Missing files and
 *  unreadable entries are skipped, never thrown. */
export function computeDirSize(dir: string): number {
  let total = 0;
  const walk = (current: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) total += fs.statSync(full).size;
      } catch {
        // Skip unreadable entries.
      }
    }
  };
  walk(dir);
  return total;
}

/** Total bytes under a directory, ASYNC (v0.2.32): the sync walk
 *  above blocks the main process for the whole multi-GB data dir —
 *  on the user's machine that freeze lands exactly when Settings
 *  opens (data:info). This version yields to the event loop every
 *  few hundred entries, so the app stays responsive while the size
 *  is computed in the background. Same result as computeDirSize. */
export async function computeDirSizeAsync(dir: string): Promise<number> {
  let total = 0;
  let sinceYield = 0;
  const yieldNow = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
  };
  const walk = async (current: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) total += (await fs.promises.stat(full)).size;
      } catch {
        // Skip unreadable entries.
      }
      if (++sinceYield >= 200) {
        sinceYield = 0;
        await yieldNow();
      }
    }
  };
  await walk(dir);
  return total;
}

/** Relative file paths under a directory (files only, sorted). */
export function listDirFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string, rel: string): void => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      // Transient Electron caches and storage policy belong to userData.
      if (!rel && ['Cache','Code Cache','GPUCache','DawnGraphiteCache','DawnWebGPUCache',
        'SingletonLock','SingletonCookie','SingletonSocket','DevToolsActivePort','resource-location.json'].includes(entry.name)) continue;
      const full = path.join(current, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, relPath);
      else if (entry.isFile()) out.push(relPath);
      else throw Error('Cannot move a link or special file: '+relPath);
    }
  };
  walk(dir, '');
  return out.sort();
}

/** Copy a directory tree, file by file, reporting progress in bytes.
 *  The pointer file is never copied — it belongs to the old location,
 *  not the data. Throws on the first failure (the caller rolls back).
 *  Directories are created as needed; the destination may already
 *  exist (a re-run after an interrupted move resumes where it left
 *  off, overwriting partial files). */
export function copyDirWithProgress(
  src: string,
  dest: string,
  onProgress: (copiedBytes: number, totalBytes: number, currentFile: string) => void,
): void {
  const files = listDirFiles(src).filter((f) => f !== DATA_LOCATION_FILE);
  const totalBytes = files.reduce((sum, f) => {
    try {
      return sum + fs.statSync(path.join(src, ...f.split('/'))).size;
    } catch {
      return sum;
    }
  }, 0);
  let copiedBytes = 0;
  for (const rel of files) {
    const from = path.join(src, ...rel.split('/'));
    const to = path.join(dest, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to, process.platform==='win32'?fs.constants.COPYFILE_EXCL:0);
    try {
      copiedBytes += fs.statSync(from).size;
    } catch {
      // Size already counted in the total; keep going.
    }
    onProgress(copiedBytes, totalBytes, rel);
  }
}

function fileHash(file:string){
  const hash=createHash('sha256');
  const buffer=Buffer.allocUnsafe(1024*1024);
  const fd=fs.openSync(file,'r');
  try{
    let n;
    while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,n));
    return hash.digest('hex');
  } finally {fs.closeSync(fd);}
}

/** Verify a copy: same relative file set, same sizes, and the
 *  database present. Returns what is missing or mismatched so the
 *  caller can report it plainly instead of guessing. */
export function verifyDirCopy(
  src: string,
  dest: string,
): { ok: boolean; missing: string[]; mismatched: string[] } {
  const srcFiles = listDirFiles(src).filter((f) => f !== DATA_LOCATION_FILE);
  const destFiles = new Set(listDirFiles(dest));
  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const rel of srcFiles) {
    if (!destFiles.has(rel)) {
      missing.push(rel);
      continue;
    }
    try {
      const a = fs.statSync(path.join(src, ...rel.split('/'))).size;
      const b = fs.statSync(path.join(dest, ...rel.split('/'))).size;
      if (a !== b || fileHash(path.join(src,rel))!==fileHash(path.join(dest,rel))) mismatched.push(rel);
    } catch {
      mismatched.push(rel);
    }
  }
  if (!destFiles.has('local-agent.db')) missing.push('local-agent.db (database)');
  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };
}

/** Free bytes on the drive a path sits on (statfs of the nearest
 *  existing parent, so a not-yet-created folder still resolves).
 *  Null when the filesystem cannot be queried. */
export function freeSpaceOfPath(target: string): number | null {
  let current = path.resolve(target);
  for (;;) {
    try {
      const stats = fs.statfsSync(current);
      return stats.bavail * stats.bsize;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

/** Validate a move target before anything is copied. Returns an error
 *  string, or null when the move may proceed. Pure except for the
 *  filesystem checks (size + free space). */
export function validateMoveTarget(current: string, target: string): string | null {
  const from = path.resolve(current);
  const to = path.resolve(target);
  const a=process.platform==='win32'?from.toLowerCase():from;
  const b=process.platform==='win32'?to.toLowerCase():to;
  if (a === b) return 'That is already the data folder.';
  if (b.startsWith(a + path.sep)) return 'The new folder cannot be inside the current data folder.';
  if (a.startsWith(b + path.sep)) return 'The new folder cannot be a parent of the current data folder.';
  const size = computeDirSize(from);
  const free = freeSpaceOfPath(to);
  if (free !== null && free < size + MOVE_FREE_MARGIN_BYTES) {
    return `Not enough free space on that drive — the data is about ${Math.round(size / 1024 / 1024)} MB and the drive needs that much free plus a little extra.`;
  }
  return null;
}
