// Unit tests for the v0.2.21 browser fix (src/main/browser-setup.ts):
// the launch fallback chain (managed -> system Edge -> system Chrome ->
// Brave -> Opera -> Firefox -> background install), the plain-language
// error mapping (a raw Playwright "Executable doesn't exist" must never
// reach the user), the Playwright CLI install runner, and the background
// install manager's retry and persistence behaviour. v0.2.23: the chain
// tries ALL installed browsers, and the not-ready error names them.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BrowserInstallManager,
  BrowserNotReadyError,
  browserNotReadyMessage,
  describeBrowserError,
  formatTriedList,
  isBrowserMissingError,
  resolveBrowser,
  resolvePlaywrightCliPath,
  runPlaywrightBrowserInstall,
  systemBrowserSpecs,
} from '../../dist/main/browser-setup.js';

// The exact error the user hit when asking for the USD->RMB rate.
const USER_ERROR =
  "browserType.launch: Executable doesn't exist at " +
  'C:\\Users\\example-user\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1255\\' +
  'chrome-headless-shell-win64\\chrome-headless-shell.exe';
const MSEDGE_NOT_FOUND =
  "browserType.launch: Chromium distribution 'msedge' is not found at /opt/microsoft/msedge/msedge";
const CHROME_NOT_FOUND =
  "browserType.launch: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome";

const fakeBrowser = () => ({ close: async () => undefined });

test('isBrowserMissingError: the exact user error is a missing browser', () => {
  assert.equal(isBrowserMissingError(new Error(USER_ERROR)), true);
  assert.equal(isBrowserMissingError(new Error(MSEDGE_NOT_FOUND)), true);
  assert.equal(isBrowserMissingError(new Error(CHROME_NOT_FOUND)), true);
  assert.equal(isBrowserMissingError(new Error('ENOENT: no such file or directory')), true);
});

test('isBrowserMissingError: a page timeout or launch crash is not a missing browser', () => {
  assert.equal(isBrowserMissingError(new Error('page.goto: Timeout 20000ms exceeded')), false);
  assert.equal(isBrowserMissingError(new Error('browserType.launch: Failed to launch the browser process!')), false);
  assert.equal(isBrowserMissingError(new Error('something else entirely')), false);
});

test('describeBrowserError: the raw Playwright error becomes plain language with no leak', () => {
  const { message } = describeBrowserError(new Error(USER_ERROR));
  assert.match(message, /downloading it in the background/i);
  assert.doesNotMatch(message, /ms-playwright|browserType|chromium_headless_shell|zjiju|Executable doesn't exist/);
});

test('describeBrowserError: a BrowserNotReadyError passes through unchanged', () => {
  const plain = 'The web browser is still downloading in the background. Try again in a minute.';
  assert.equal(describeBrowserError(new BrowserNotReadyError(plain)).message, plain);
});

test('describeBrowserError: a launch crash is plain, a page error passes through', () => {
  const crash = describeBrowserError(new Error('browserType.launch: Failed to launch the browser process!'));
  assert.match(crash.message, /couldn't be started/);
  assert.doesNotMatch(crash.message, /browserType\.launch/);
  const page = describeBrowserError(new Error('page.goto: Timeout 20000ms exceeded'));
  assert.equal(page.message, 'page.goto: Timeout 20000ms exceeded');
});

test('browserNotReadyMessage: per-state plain language, never a raw error', () => {
  const base = { state: 'downloading', progress: null, attempt: 1, nextRetryAt: null, source: null, message: '' };
  assert.match(browserNotReadyMessage({ ...base, progress: 0.42 }), /42%/);
  assert.match(browserNotReadyMessage(base), /still downloading in the background/);
  assert.match(browserNotReadyMessage({ ...base, state: 'waiting-retry' }), /still downloading/);
  assert.match(browserNotReadyMessage({ ...base, state: 'failed' }), /check your internet connection/);
  assert.match(browserNotReadyMessage(null), /downloading it in the background/);
});

test('resolvePlaywrightCliPath: bundled CLI under the app path', () => {
  // The electron stub maps getAppPath() to /tmp/openbuddy-test-app.
  assert.equal(
    resolvePlaywrightCliPath(),
    path.join('/tmp/openbuddy-test-app', 'node_modules', 'playwright', 'cli.js'),
  );
});

function launchDeps(overrides = {}) {
  const calls = [];
  let installNeeded = 0;
  const deps = {
    launchManaged: async () => {
      calls.push('managed');
      return fakeBrowser();
    },
    launchChannel: async (channel) => {
      calls.push(channel);
      return fakeBrowser();
    },
    launchExecutable: async (executablePath) => {
      calls.push(`exe:${executablePath}`);
      return fakeBrowser();
    },
    launchFirefox: async (executablePath) => {
      calls.push(`firefox:${executablePath}`);
      return fakeBrowser();
    },
    // No browser at the usual Windows locations by default; tests that
    // need one override `exists` for a single path.
    exists: () => false,
    env: {
      LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    },
    onInstallNeeded: () => {
      installNeeded += 1;
    },
    log: () => undefined,
    ...overrides,
  };
  return { deps, calls, installCount: () => installNeeded };
}

test('resolveBrowser: managed browser wins, no install', async () => {
  const { deps, calls, installCount } = launchDeps();
  const found = await resolveBrowser(deps);
  assert.equal(found.source, 'managed');
  assert.deepEqual(calls, ['managed']);
  assert.equal(installCount(), 0);
});

test('resolveBrowser: managed missing falls through to Edge, then Chrome', async () => {
  const { deps, calls, installCount } = launchDeps({
    launchManaged: async () => {
      calls.push('managed');
      throw new Error(USER_ERROR);
    },
    launchChannel: async (channel) => {
      calls.push(channel);
      if (channel === 'msedge') throw new Error(MSEDGE_NOT_FOUND);
      return fakeBrowser();
    },
  });
  const found = await resolveBrowser(deps);
  assert.equal(found.source, 'chrome');
  assert.deepEqual(calls, ['managed', 'msedge', 'chrome']);
  assert.equal(installCount(), 0);
});

test('resolveBrowser: Edge wins when managed is missing', async () => {
  const { deps, calls } = launchDeps({
    launchManaged: async () => {
      calls.push('managed');
      throw new Error(USER_ERROR);
    },
  });
  const found = await resolveBrowser(deps);
  assert.equal(found.source, 'msedge');
  assert.deepEqual(calls, ['managed', 'msedge']);
});

test('resolveBrowser: nothing found starts the install and throws plain language', async () => {
  const { deps, calls, installCount } = launchDeps({
    launchManaged: async () => {
      calls.push('managed');
      throw new Error(USER_ERROR);
    },
    launchChannel: async (channel) => {
      calls.push(channel);
      throw new Error(channel === 'msedge' ? MSEDGE_NOT_FOUND : CHROME_NOT_FOUND);
    },
  });
  await assert.rejects(
    resolveBrowser(deps),
    (e) => {
      assert.ok(e instanceof BrowserNotReadyError);
      assert.match(e.message, /downloading it in the background/);
      assert.doesNotMatch(e.message, /ms-playwright|browserType|Executable doesn't exist/);
      return true;
    },
  );
  assert.deepEqual(calls, ['managed', 'msedge', 'chrome']);
  assert.equal(installCount(), 1);
});

test('resolveBrowser: launch crashes do NOT start an install', async () => {
  const { deps, installCount } = launchDeps({
    launchManaged: async () => {
      throw new Error('browserType.launch: Failed to launch the browser process!');
    },
    launchChannel: async () => {
      throw new Error('browserType.launch: Failed to launch the browser process!');
    },
  });
  await assert.rejects(resolveBrowser(deps), /couldn't be started/);
  assert.equal(installCount(), 0);
});

test('resolveBrowser: an explicit executable path is tried first', async () => {
  const tried = [];
  const { deps } = launchDeps({
    executablePath: 'C:\\Tools\\chrome.exe',
    launchManaged: async () => {
      tried.push('explicit');
      return fakeBrowser();
    },
    log: (m) => tried.push(m),
  });
  const found = await resolveBrowser(deps);
  assert.equal(found.source, 'managed');
  assert.ok(tried.some((m) => m.includes('explicit path')));
});

// ---- v0.2.23: try ALL installed browsers, in order -----------------------

test('systemBrowserSpecs: launch order is Edge, Chrome, Brave, Opera, Firefox', () => {
  const specs = systemBrowserSpecs({ LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' });
  assert.deepEqual(specs.map((s) => s.source), ['msedge', 'chrome', 'brave', 'opera', 'firefox']);
  assert.deepEqual(specs.map((s) => s.channel), ['msedge', 'chrome', null, null, null]);
});

test('systemBrowserSpecs: %VAR% placeholders expand from the given env', () => {
  const specs = systemBrowserSpecs({ LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' });
  const brave = specs.find((s) => s.source === 'brave');
  assert.equal(brave.paths[0], 'C:\\Users\\t\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe');
  const firefox = specs.find((s) => s.source === 'firefox');
  assert.equal(firefox.paths[0], 'C:\\Program Files\\Mozilla Firefox\\firefox.exe');
  const opera = specs.find((s) => s.source === 'opera');
  assert.equal(opera.paths[0], 'C:\\Users\\t\\AppData\\Local\\Programs\\Opera\\opera.exe');
});

test('resolveBrowser: Brave wins when Edge and Chrome are missing', async () => {
  const bravePath = 'C:\\Users\\test\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
  const { deps, calls, installCount } = launchDeps({
    launchManaged: async () => {
      calls.push('managed');
      throw new Error(USER_ERROR);
    },
    launchChannel: async (channel) => {
      calls.push(channel);
      throw new Error(channel === 'msedge' ? MSEDGE_NOT_FOUND : CHROME_NOT_FOUND);
    },
    exists: (p) => p === bravePath,
  });
  const found = await resolveBrowser(deps);
  assert.equal(found.source, 'brave');
  assert.ok(calls.includes(`exe:${bravePath}`), calls.join(','));
  assert.equal(installCount(), 0);
});

test('resolveBrowser: Opera wins when Edge, Chrome and Brave are missing', async () => {
  const operaPath = 'C:\\Users\\test\\AppData\\Local\\Programs\\Opera\\opera.exe';
  const { deps } = launchDeps({
    launchManaged: async () => {
      throw new Error(USER_ERROR);
    },
    launchChannel: async () => {
      throw new Error(CHROME_NOT_FOUND);
    },
    exists: (p) => p === operaPath,
  });
  const found = await resolveBrowser(deps);
  assert.equal(found.source, 'opera');
});

test('resolveBrowser: Firefox wins via launchFirefox when no Chromium browser is present', async () => {
  const firefoxPath = 'C:\\Program Files\\Mozilla Firefox\\firefox.exe';
  const { deps, calls, installCount } = launchDeps({
    launchManaged: async () => {
      calls.push('managed');
      throw new Error(USER_ERROR);
    },
    launchChannel: async (channel) => {
      calls.push(channel);
      throw new Error(channel === 'msedge' ? MSEDGE_NOT_FOUND : CHROME_NOT_FOUND);
    },
    exists: (p) => p === firefoxPath,
  });
  const found = await resolveBrowser(deps);
  assert.equal(found.source, 'firefox');
  assert.ok(calls.includes(`firefox:${firefoxPath}`), calls.join(','));
  assert.equal(installCount(), 0);
});

test('resolveBrowser: a broken Edge does not stop Chrome from being tried', async () => {
  const { deps } = launchDeps({
    launchManaged: async () => {
      throw new Error(USER_ERROR);
    },
    launchChannel: async (channel) => {
      if (channel === 'msedge') throw new Error('browserType.launch: Failed to launch the browser process!');
      return fakeBrowser();
    },
  });
  const found = await resolveBrowser(deps);
  assert.equal(found.source, 'chrome');
});

test('resolveBrowser: the not-ready error names every browser that was tried', async () => {
  const { deps, installCount } = launchDeps({
    launchManaged: async () => {
      throw new Error(USER_ERROR);
    },
    launchChannel: async (channel) => {
      throw new Error(channel === 'msedge' ? MSEDGE_NOT_FOUND : CHROME_NOT_FOUND);
    },
  });
  await assert.rejects(
    resolveBrowser(deps),
    (e) => {
      assert.ok(e instanceof BrowserNotReadyError);
      assert.match(e.message, /Edge/);
      assert.match(e.message, /Chrome/);
      assert.match(e.message, /Brave/);
      assert.match(e.message, /Opera/);
      assert.match(e.message, /Firefox/);
      assert.doesNotMatch(e.message, /ms-playwright|browserType|Executable doesn't exist/);
      return true;
    },
  );
  assert.equal(installCount(), 1);
});

test('formatTriedList: one, two and five names', () => {
  assert.equal(formatTriedList([]), '');
  assert.equal(formatTriedList(['Edge']), 'Edge');
  assert.equal(formatTriedList(['Edge', 'Chrome']), 'Edge and Chrome');
  assert.equal(formatTriedList(['Edge', 'Chrome', 'Brave', 'Opera', 'Firefox']), 'Edge, Chrome, Brave, Opera and Firefox');
});

test('browserNotReadyMessage: names the tried browsers when given', () => {
  const message = browserNotReadyMessage(null, ['Edge', 'Chrome', 'Brave', 'Opera', 'Firefox']);
  assert.match(message, /I checked Edge, Chrome, Brave, Opera and Firefox/);
  assert.match(message, /downloading it in the background/);
});

// ---- Playwright CLI install runner ---------------------------------------

function fakeSpawn() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killCalls = [];
  child.kill = () => {
    child.killCalls.push('SIGKILL');
  };
  return child;
}

function existingCliPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbuddy-browser-test-'));
  const cli = path.join(dir, 'cli.js');
  fs.writeFileSync(cli, '// fake playwright cli\n');
  return cli;
}

test('runPlaywrightBrowserInstall: exit 0 resolves and reports progress', async () => {
  const child = fakeSpawn();
  const progress = [];
  const run = runPlaywrightBrowserInstall({
    cliPath: existingCliPath(),
    execPath: '/fake/electron',
    spawnFn: (command, args) => {
      assert.equal(command, '/fake/electron');
      assert.deepEqual(args.slice(1), ['install', 'chromium']);
      assert.match(args[0], /cli\.js$/);
      return child;
    },
    onProgress: (p) => progress.push(p.progress),
    log: () => undefined,
  });
  child.stdout.emit('data', Buffer.from('Downloading Chromium 141.0...\n'));
  child.stdout.emit('data', Buffer.from('  42% of 150 MB\n'));
  child.emit('close', 0);
  await run;
  assert.ok(progress.includes(0.42));
});

test('runPlaywrightBrowserInstall: non-zero exit throws with the exit code', async () => {
  const child = fakeSpawn();
  const run = runPlaywrightBrowserInstall({
    cliPath: existingCliPath(),
    execPath: '/fake/electron',
    spawnFn: () => child,
    log: () => undefined,
  });
  child.stderr.emit('data', Buffer.from('Failed to download Chrome Headless Shell\n'));
  child.emit('close', 1);
  await assert.rejects(run, /exit 1/);
});

test('runPlaywrightBrowserInstall: spawn error throws', async () => {
  const child = fakeSpawn();
  const run = runPlaywrightBrowserInstall({
    cliPath: existingCliPath(),
    execPath: '/fake/electron',
    spawnFn: () => child,
    log: () => undefined,
  });
  child.emit('error', new Error('spawn failed'));
  await assert.rejects(run, /exit -1/);
});

test('runPlaywrightBrowserInstall: missing CLI file throws before spawning', async () => {
  await assert.rejects(
    runPlaywrightBrowserInstall({
      cliPath: path.join(os.tmpdir(), 'openbuddy-no-such-cli.js'),
      log: () => undefined,
    }),
    /Playwright CLI not found/,
  );
});

// ---- Background install manager ------------------------------------------

function managerDeps(overrides = {}) {
  const saved = [];
  return {
    deps: {
      checkInstalled: async () => false,
      install: async () => undefined,
      emit: () => undefined,
      sleep: async () => undefined,
      now: () => 1_000_000,
      loadState: () => null,
      saveState: (s) => {
        saved.push({ ...s });
      },
      ...overrides,
    },
    saved,
  };
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for: ${label}`);
}

test('BrowserInstallManager: already installed means ready without installing', async () => {
  let installs = 0;
  const { deps } = managerDeps({
    checkInstalled: async () => true,
    install: async () => {
      installs += 1;
    },
  });
  const manager = new BrowserInstallManager(deps);
  manager.ensureStarted();
  await waitFor(() => manager.status.state === 'ready', 'ready');
  assert.equal(installs, 0);
  assert.equal(manager.status.progress, 1);
});

test('BrowserInstallManager: two transient failures then success, with retry state', async () => {
  let installed = false;
  let attempts = 0;
  const seen = [];
  const { deps } = managerDeps({
    checkInstalled: async () => installed,
    install: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error('Download failure, code=1');
      installed = true;
    },
    emit: (s) => seen.push(s.state),
  });
  const manager = new BrowserInstallManager(deps);
  manager.ensureStarted();
  await waitFor(() => manager.status.state === 'ready', 'ready after retries');
  assert.equal(manager.status.attempt, 3);
  assert.ok(seen.includes('waiting-retry'));
  assert.ok(seen.includes('downloading'));
});

test('BrowserInstallManager: maxAttempts reached means failed, not a hang', async () => {
  const { deps } = managerDeps({
    install: async () => {
      throw new Error('Download failure, code=1');
    },
    maxAttempts: 2,
  });
  const manager = new BrowserInstallManager(deps);
  manager.ensureStarted();
  await waitFor(() => manager.status.state === 'failed', 'failed');
  assert.equal(manager.status.attempt, 2);
  assert.match(manager.status.message, /check your internet connection/);
});

test('BrowserInstallManager: persisted attempt count resumes instead of restarting', async () => {
  const { deps } = managerDeps({
    checkInstalled: async () => true,
    loadState: () => ({
      state: 'failed',
      progress: null,
      attempt: 2,
      nextRetryAt: null,
      source: null,
      message: '',
    }),
  });
  const manager = new BrowserInstallManager(deps);
  assert.equal(manager.status.attempt, 2);
  manager.ensureStarted();
  await waitFor(() => manager.status.state === 'ready', 'ready');
});
