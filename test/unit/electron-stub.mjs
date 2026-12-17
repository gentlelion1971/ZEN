// Minimal fake of the Electron main-process API surface the app uses in
// plain-node unit tests. safeStorage "encryption" is a reversible marker
// encoding — good enough to test the store/retrieve round-trip, never used
// for real secrets.
// All code, comments, log messages and docs in this project are English only.

const PREFIX = 'stub-enc-v1:';

export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(PREFIX + plain, 'utf8'),
  decryptString: (buf) => {
    const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
    if (!text.startsWith(PREFIX)) throw new Error('decrypt failed');
    return text.slice(PREFIX.length);
  },
};

// Per-process directories: node --test runs test files in parallel
// processes, and a shared output folder let one file's cleanup delete
// another file's in-flight artifacts (CI race, 2026-12-16).
export const app = {
  getPath: (name) => (name === 'userData'
    ? `/tmp/zen-test-user-data-${process.pid}`
    : `/tmp/zen-test-${process.pid}`),
  getAppPath: () => '/tmp/zen-test-app',
  getVersion: () => '0.2.0',
};

// shell is imported by computer/file tools; in plain-node VM tests there
// is no desktop to open things on, so record-and-succeed honestly.
export const shellCalls = [];
export const shell = {
  openExternal: async (url) => { shellCalls.push(['openExternal', url]); },
  openPath: async (target) => { shellCalls.push(['openPath', target]); return ''; },
  showItemInFolder: (target) => { shellCalls.push(['showItemInFolder', target]); },
};
