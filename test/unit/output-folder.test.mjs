// Unit tests for the v0.2.23 dedicated output folder
// (src/main/output-folder.ts): the folder goes on the disk with the most
// free space, low/critical disk-space thresholds, safe + unique file
// names, and the remembered-folder / fallback chain.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  DISK_REFUSE_BYTES,
  DISK_WARN_BYTES,
  diskSpaceLevel,
  formatFreeSpace,
  listDriveFreeSpace,
  pickBestDrive,
  resolveOutputFolder,
  safeOutputFilename,
  uniqueOutputPath,
} from '../../dist/main/output-folder.js';

const GB = 1024 * 1024 * 1024;

test('formatFreeSpace: GB / MB / KB', () => {
  assert.equal(formatFreeSpace(5 * GB), '5.0 GB');
  assert.equal(formatFreeSpace(512 * 1024 * 1024), '512 MB');
  assert.equal(formatFreeSpace(900 * 1024), '900 KB');
});

test('listDriveFreeSpace: only drives that answer, C: through Z:', () => {
  const statfs = (p) => {
    if (p === 'C:\\') return { bavail: 2, bsize: GB };
    if (p === 'D:\\') return { bavail: 100, bsize: GB };
    throw new Error('no such drive');
  };
  const drives = listDriveFreeSpace(statfs, 'win32');
  assert.deepEqual(drives, [
    { drive: 'C:', freeBytes: 2 * GB },
    { drive: 'D:', freeBytes: 100 * GB },
  ]);
});

test('listDriveFreeSpace: non-Windows has no drive letters', () => {
  assert.deepEqual(listDriveFreeSpace(() => ({ bavail: 1, bsize: 1 }), 'linux'), []);
});

test('pickBestDrive: most free space wins, empty is null', () => {
  assert.equal(pickBestDrive([]), null);
  assert.deepEqual(
    pickBestDrive([
      { drive: 'C:', freeBytes: 2 * GB },
      { drive: 'D:', freeBytes: 100 * GB },
      { drive: 'E:', freeBytes: 50 * GB },
    ]),
    { drive: 'D:', freeBytes: 100 * GB },
  );
});

test('diskSpaceLevel: unknown is ok, under 1 GB critical, under 5 GB low', () => {
  assert.equal(diskSpaceLevel(null), 'ok');
  assert.equal(diskSpaceLevel(500 * 1024 * 1024), 'critical');
  assert.equal(diskSpaceLevel(DISK_REFUSE_BYTES - 1), 'critical');
  assert.equal(diskSpaceLevel(DISK_REFUSE_BYTES), 'low');
  assert.equal(diskSpaceLevel(3 * GB), 'low');
  assert.equal(diskSpaceLevel(DISK_WARN_BYTES - 1), 'low');
  assert.equal(diskSpaceLevel(DISK_WARN_BYTES), 'ok');
  assert.equal(diskSpaceLevel(10 * GB), 'ok');
});

test('safeOutputFilename: strips separators and illegal characters, keeps the extension', () => {
  assert.equal(safeOutputFilename('USAMO solution.docx', '.docx'), 'USAMO solution.docx');
  assert.equal(safeOutputFilename('USAMO solution', '.docx'), 'USAMO solution.docx');
  assert.equal(safeOutputFilename('../evil\\path?.docx', '.docx'), 'evilpath.docx');
  assert.equal(safeOutputFilename('', '.docx'), 'ZEN document.docx');
  assert.equal(safeOutputFilename('Budget 2026.XLSX', '.xlsx'), 'Budget 2026.XLSX');
});

test('uniqueOutputPath: free name as-is, taken name gets (2), (3)', () => {
  const taken = new Set(['/out/report.docx', '/out/report (2).docx']);
  const exists = (p) => taken.has(p);
  assert.equal(uniqueOutputPath('/out', 'report.docx', exists), '/out/report (3).docx');
  assert.equal(uniqueOutputPath('/out', 'fresh.docx', exists), '/out/fresh.docx');
});

function fakeDeps(overrides = {}) {
  const created = [];
  const written = [];
  const deps = {
    platform: 'win32',
    userData: 'C:\\Users\\test\\AppData\\Roaming\\zen-desktop',
    documents: 'C:\\Users\\test\\Documents',
    statfs: (p) => {
      if (p === 'C:\\') return { bavail: 2, bsize: GB };
      if (p === 'D:\\') return { bavail: 100, bsize: GB };
      if (p.startsWith('D:\\ZEN Files')) return { bavail: 100, bsize: GB };
      if (p.startsWith('C:\\Users\\test\\Documents')) return { bavail: 2, bsize: GB };
      throw new Error(`no such drive: ${p}`);
    },
    mkdir: (p) => {
      created.push(p);
    },
    exists: () => false,
    isDirectory: (p) => created.includes(p),
    readState: () => null,
    writeState: (state) => {
      written.push(state);
    },
    ...overrides,
  };
  return { deps, created, written };
}

test('resolveOutputFolder: the disk with the most free space wins', () => {
  const { deps, created, written } = fakeDeps();
  const info = resolveOutputFolder(deps);
  assert.equal(info.folder, 'D:\\ZEN Files');
  assert.equal(info.drive, 'D:');
  assert.equal(info.freeBytes, 100 * GB);
  assert.ok(created.includes('D:\\ZEN Files'));
  assert.deepEqual(written, [{ folder: 'D:\\ZEN Files', drive: 'D:' }]);
});

test('resolveOutputFolder: a remembered folder that still exists is reused', () => {
  const { deps, created } = fakeDeps({
    readState: () => ({ folder: 'E:\\ZEN Files', drive: 'E:' }),
    isDirectory: (p) => p === 'E:\\ZEN Files',
    statfs: (p) => {
      if (p === 'E:\\ZEN Files') return { bavail: 7, bsize: GB };
      throw new Error('no such drive');
    },
  });
  const info = resolveOutputFolder(deps);
  assert.equal(info.folder, 'E:\\ZEN Files');
  assert.equal(info.drive, 'E:');
  assert.equal(info.freeBytes, 7 * GB);
  assert.deepEqual(created, []);
});

test('resolveOutputFolder: no Windows drive answers, Documents is the fallback', () => {
  const { deps } = fakeDeps({
    statfs: (p) => {
      if (p.startsWith('C:\\Users\\test\\Documents')) return { bavail: 2, bsize: GB };
      throw new Error('no such drive');
    },
  });
  const info = resolveOutputFolder(deps);
  // path.join on the Linux test machine puts a / after the Windows-style
  // Documents path; the production code only joins real platform paths
  // here, so compute the expectation the same way.
  assert.equal(info.folder, path.join('C:\\Users\\test\\Documents', 'ZEN Files'));
  assert.equal(info.drive, null);
});

test('resolveOutputFolder: mkdir failing on the best disk falls back to Documents', () => {
  const { deps } = fakeDeps({
    mkdir: (p) => {
      if (p === 'D:\\ZEN Files') throw new Error('access denied');
    },
    isDirectory: (p) => p !== 'D:\\ZEN Files',
  });
  const info = resolveOutputFolder(deps);
  assert.equal(info.folder, path.join('C:\\Users\\test\\Documents', 'ZEN Files'));
});

test('resolveOutputFolder: non-Windows goes straight to Documents', () => {
  const { deps } = fakeDeps({
    platform: 'linux',
    statfs: (p) => {
      if (p.startsWith('C:\\Users\\test\\Documents')) return { bavail: 2, bsize: GB };
      throw new Error('no such drive');
    },
  });
  const info = resolveOutputFolder(deps);
  assert.equal(info.folder, path.join('C:\\Users\\test\\Documents', 'ZEN Files'));
});

test('owner 2026-12-18: legacy output folder migrates to ZEN Files', () => {
  const legacy = 'Open' + 'Buddy Files';
  const dirs = new Set([`/data/${legacy}`]);
  let written = null; let renamed = null;
  const info = resolveOutputFolder({
    platform: 'linux', userData: '/data', documents: '/docs',
    statfs: () => ({ bavail: 100, bsize: 1024 }),
    exists: (p) => dirs.has(p),
    isDirectory: (p) => dirs.has(p),
    mkdir: (p) => dirs.add(p),
    rename: (a, b) => { renamed = [a, b]; dirs.delete(a); dirs.add(b); },
    readState: () => ({ folder: `/data/${legacy}`, drive: null }),
    writeState: (s) => { written = s; },
  });
  assert.equal(info.folder, '/data/ZEN Files');
  assert.deepEqual(renamed, [`/data/${legacy}`, '/data/ZEN Files']);
  assert.equal(written.folder, '/data/ZEN Files');
});
