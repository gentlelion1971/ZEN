import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join, parse, resolve } from 'node:path';

export type ProjectRoot = { path: string; device: string; inode: string };
function deny(): never { throw Error('Project file unavailable.'); }

// Compare only host-selected paths. Require an explicit folder permission,
// never an empty list, an ancestor inferred from text, or a filesystem root.
export function allowedRoot(root: string, folders: readonly string[]): boolean {
  return isAbsolute(root) && !/^[\\/]{2}|[\x00-\x1f]/.test(root) &&
    resolve(root) !== parse(resolve(root)).root && Array.isArray(folders) &&
    folders.some(f => typeof f === 'string' && isAbsolute(f) && resolve(f) === resolve(root));
}

export async function pinRoot(path: string): Promise<ProjectRoot> {
  if (!allowedRoot(path, [path])) deny();
  const absolute = resolve(path);
  const stat = await lstat(absolute, {bigint:true});
  if (!stat.isDirectory() || !stat.ino || await realpath(absolute) !== absolute) deny();
  return {path:absolute, device:String(stat.dev), inode:String(stat.ino)};
}

async function checkRoot(root: ProjectRoot) {
  const now = await pinRoot(root.path);
  if (now.device !== root.device || now.inode !== root.inode) deny();
}

export function safeRelative(path: unknown): path is string {
  if (typeof path !== 'string' || !path || path.length > 256 || /[\\:\x00-\x1f<>"|?*]/.test(path)) return false;
  const parts = path.split('/');
  return parts.length <= 12 && parts.every(p => p && !/^[. ]|[. ]$|\.asar$/i.test(p) &&
    !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(p));
}

async function target(root: ProjectRoot, path: string) {
  if (!safeRelative(path)) deny();
  await checkRoot(root);
  let full = root.path;
  for (const part of path.split('/')) {
    full = join(full, part);
    if ((await lstat(full)).isSymbolicLink()) deny();
  }
  if (await realpath(full) !== full) deny();
  return full;
}

export async function projectText(root: ProjectRoot, path: string) {
  const full = await target(root, path);
  const before = await lstat(full, {bigint:true});
  if (!before.isFile() || before.nlink !== 1n || before.size > 7000n) deny();
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const file = await open(full, flags);
  try {
    // Windows path-based lstat can report dev=0. Compare volume and file
    // identity between open handles, and path metadata between path lookups.
    const pinned = await file.stat({bigint:true});
    if (!pinned.isFile() || pinned.ino !== before.ino || pinned.nlink !== 1n ||
        pinned.size !== before.size || !pinned.ino) deny();
    const verify = async () => {
      const current = await lstat(await target(root, path), {bigint:true});
      if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino ||
          current.ctimeNs !== before.ctimeNs || current.nlink !== 1n) deny();
      const check = await open(full, flags);
      try {
        for (const stat of [await check.stat({bigint:true}), await file.stat({bigint:true})]) {
          if (!stat.isFile() || stat.dev !== pinned.dev || stat.ino !== pinned.ino ||
              stat.nlink !== 1n || stat.size !== pinned.size || stat.ctimeNs !== pinned.ctimeNs) deny();
        }
      } finally { await check.close(); }
    };
    await verify();
    const buf = Buffer.alloc(7001);
    const {bytesRead} = await file.read(buf, 0, buf.length, 0);
    await verify();
    if (BigInt(bytesRead) !== before.size || buf.subarray(0, bytesRead).includes(0)) deny();
    return new TextDecoder('utf-8', {fatal:true}).decode(buf.subarray(0, bytesRead));
  } finally { await file.close(); }
}

export async function projectEntries(root: ProjectRoot, path: string) {
  await checkRoot(root);
  const dir = path === '' ? root.path : await target(root, path);
  const before = await lstat(dir, {bigint:true});
  if (!before.isDirectory()) deny();
  const entries: string[] = [];
  let scanned = 0;
  let truncated = false;
  for await (const item of await opendir(dir)) {
    if (++scanned > 128 || entries.length >= 24) { truncated = true; break; }
    const relative = path ? path + '/' + item.name : item.name;
    if ((!item.isDirectory() && !item.isFile()) || !safeRelative(relative)) continue;
    entries.push(relative + (item.isDirectory() ? '/' : ''));
  }
  await checkRoot(root);
  const after = await lstat(path === '' ? root.path : await target(root, path), {bigint:true});
  if (after.ino !== before.ino || after.dev !== before.dev || after.ctimeNs !== before.ctimeNs) deny();
  return JSON.stringify({entries, truncated});
}
