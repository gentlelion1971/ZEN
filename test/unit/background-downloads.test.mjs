// Unit tests for the v0.2.14 background downloads (src/main/download-errors.ts
// and src/main/background-downloads.ts): plain-language error mapping, retry
// delays, the camera "not ready yet" message, and the background download
// manager's retry/persistence behaviour. Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { describeDownloadError, isRetryableDownloadError } from '../../dist/main/download-errors.js';
import {
  BackgroundDownloadManager,
  retryDelayMs,
  visionNotReadyMessage,
} from '../../dist/main/background-downloads.js';

const USER_ERROR =
  'Model pull failed: pull model manifest: Get "https://registry.ollama.ai/v2/library/qwen2.5vl/manifests/3b": dial tcp 104.18.17.170:443: i/o timeout';

test('download-errors: the exact camera failure maps to a transient network error with plain language', () => {
  const plain = describeDownloadError(new Error(USER_ERROR));
  assert.equal(plain.kind, 'transient-network');
  assert.equal(plain.retryable, true);
  assert.match(plain.message, /keep trying in the background/);
  // The raw error must never leak into what the user sees.
  assert.doesNotMatch(plain.message, /dial tcp|104\.18|registry\.ollama\.ai|qwen2\.5vl|manifests/);
});

test('download-errors: connection refused means Ollama is not running yet', () => {
  const plain = describeDownloadError(new Error('fetch failed: connect ECONNREFUSED 127.0.0.1:11434'));
  assert.equal(plain.kind, 'ollama-not-running');
  assert.equal(plain.retryable, true);
  assert.match(plain.message, /Ollama isn't running yet/);
});

test('download-errors: a missing model and a full disk are not retryable', () => {
  const notFound = describeDownloadError(new Error('pull model manifest: not found (404)'));
  assert.equal(notFound.kind, 'not-found');
  assert.equal(notFound.retryable, false);
  const noSpace = describeDownloadError(new Error('write /tmp/model: no space left on device (ENOSPC)'));
  assert.equal(noSpace.kind, 'no-space');
  assert.equal(noSpace.retryable, false);
  assert.equal(isRetryableDownloadError(new Error(USER_ERROR)), true);
  assert.equal(isRetryableDownloadError(new Error('pull model manifest: not found (404)')), false);
});

test('download-errors: foreground wording asks the user to try again, background wording promises to keep trying', () => {
  const fg = describeDownloadError(new Error(USER_ERROR), 'foreground');
  assert.match(fg.message, /try downloading again/);
  assert.doesNotMatch(fg.message, /keep trying in the background/);
  const bg = describeDownloadError(new Error('boom'), 'background');
  assert.equal(bg.kind, 'unknown');
  assert.equal(bg.retryable, true);
  assert.doesNotMatch(bg.message, /boom/);
});

test('background-downloads: retry delays are 30s, 2 min, 5 min, then 15 min', () => {
  assert.equal(retryDelayMs(1), 30_000);
  assert.equal(retryDelayMs(2), 120_000);
  assert.equal(retryDelayMs(3), 300_000);
  assert.equal(retryDelayMs(4), 15 * 60_000);
  assert.equal(retryDelayMs(10), 15 * 60_000);
});

test('background-downloads: the camera not-ready message is friendly and shows the percent', () => {
  const downloading = visionNotReadyMessage({
    model: 'qwen2.5vl:3b', state: 'downloading', progress: 0.42, attempt: 1, nextRetryAt: null, message: '',
  });
  assert.match(downloading, /still downloading in the background \(42%\)/);
  assert.match(downloading, /take the photo again/);
  assert.doesNotMatch(downloading, /dial tcp|registry|manifest/);
  const failed = visionNotReadyMessage({
    model: 'qwen2.5vl:3b', state: 'failed', progress: null, attempt: 3, nextRetryAt: null, message: '',
  });
  assert.match(failed, /keep trying in the background/);
  assert.match(failed, /check your internet connection/);
  const unknown = visionNotReadyMessage(null);
  assert.match(unknown, /still downloading in the background/);
});

async function waitFor(fn, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return fn();
}

function memoryState() {
  let saved = null;
  return {
    loadState: () => saved,
    saveState: (s) => { saved = { ...s }; },
    get saved() { return saved; },
  };
}

test('background-downloads: manager retries transient failures and ends ready', async () => {
  const store = memoryState();
  let pulls = 0;
  let installed = false;
  const seen = [];
  const manager = new BackgroundDownloadManager('qwen2.5vl:3b', {
    checkInstalled: async () => installed,
    pull: async () => {
      pulls += 1;
      if (pulls < 3) throw new Error(USER_ERROR);
      installed = true;
    },
    sleep: async () => undefined,
    loadState: store.loadState,
    saveState: store.saveState,
    emit: (s) => seen.push(s.state),
  });
  manager.ensureStarted();
  assert.equal(await waitFor(() => manager.status.state === 'ready'), true);
  assert.equal(pulls, 3);
  assert.equal(manager.status.attempt, 3);
  assert.equal(manager.status.state, 'ready');
  assert.equal(manager.status.progress, 1);
  assert.ok(seen.includes('waiting-retry'));
  assert.ok(seen.includes('ready'));
  assert.equal(store.saved.state, 'ready');
  manager.stop();
});

test('background-downloads: a permanent failure stops after maxAttempts and reports failed', async () => {
  const store = memoryState();
  let pulls = 0;
  const manager = new BackgroundDownloadManager('qwen2.5vl:3b', {
    checkInstalled: async () => false,
    pull: async () => {
      pulls += 1;
      throw new Error('pull model manifest: not found (404)');
    },
    sleep: async () => undefined,
    loadState: store.loadState,
    saveState: store.saveState,
    maxAttempts: 1,
  });
  manager.ensureStarted();
  assert.equal(await waitFor(() => manager.status.state === 'failed'), true);
  assert.equal(pulls, 1);
  assert.equal(manager.status.attempt, 1);
  assert.match(manager.status.message, /isn't available to download/);
  manager.stop();
});

test('background-downloads: starting twice does not start two downloads', async () => {
  const store = memoryState();
  let pulls = 0;
  const manager = new BackgroundDownloadManager('qwen2.5vl:3b', {
    checkInstalled: async () => true,
    pull: async () => { pulls += 1; },
    sleep: async () => undefined,
    loadState: store.loadState,
    saveState: store.saveState,
  });
  manager.ensureStarted();
  manager.ensureStarted();
  assert.equal(await waitFor(() => manager.status.state === 'ready'), true);
  assert.equal(pulls, 0);
  manager.stop();
});

test('background-downloads: a saved failed state resumes and finishes', async () => {
  const store = memoryState();
  store.saveState({
    model: 'qwen2.5vl:3b', state: 'failed', progress: null, attempt: 2, nextRetryAt: null, message: 'old failure',
  });
  let pulls = 0;
  const manager = new BackgroundDownloadManager('qwen2.5vl:3b', {
    checkInstalled: async () => pulls > 0,
    pull: async () => { pulls += 1; },
    sleep: async () => undefined,
    loadState: store.loadState,
    saveState: store.saveState,
  });
  manager.ensureStarted();
  assert.equal(await waitFor(() => manager.status.state === 'ready'), true);
  assert.equal(pulls, 1);
  assert.equal(manager.status.attempt, 3);
  manager.stop();
});

test('background-downloads: recheck() corrects a stale "downloading" state when the files are really there (v0.2.34)', async () => {
  const store = memoryState();
  store.saveState({
    model: 'stable-diffusion-v1-5', state: 'downloading', progress: 0.99, attempt: 1, nextRetryAt: null,
    message: 'Downloading the stable-diffusion-v1-5 model in the background — 99%.',
  });
  const seen = [];
  const manager = new BackgroundDownloadManager('stable-diffusion-v1-5', {
    checkInstalled: async () => true,
    pull: async () => { throw new Error('must not pull — the files are already there'); },
    sleep: async () => undefined,
    loadState: store.loadState,
    saveState: store.saveState,
    emit: (s) => seen.push(s.state),
  });
  // The persisted state says 'downloading' (the constructor maps it
  // to 'idle'); the real files are ready, so recheck flips to ready
  // without pulling anything.
  assert.equal(await manager.recheck(), true);
  assert.equal(manager.status.state, 'ready');
  assert.equal(manager.status.progress, 1);
  assert.equal(store.saved.state, 'ready');
  assert.ok(seen.includes('ready'));
  manager.stop();
});

test('background-downloads: recheck() corrects a stale "ready" state when the files are gone (v0.2.34)', async () => {
  const store = memoryState();
  store.saveState({
    model: 'stable-diffusion-v1-5', state: 'ready', progress: 1, attempt: 1, nextRetryAt: null,
    message: 'The stable-diffusion-v1-5 model is ready.',
  });
  const manager = new BackgroundDownloadManager('stable-diffusion-v1-5', {
    checkInstalled: async () => false,
    pull: async () => undefined,
    sleep: async () => undefined,
    loadState: store.loadState,
    saveState: store.saveState,
  });
  assert.equal(manager.status.state, 'ready');
  assert.equal(await manager.recheck(), false);
  assert.equal(manager.status.state, 'idle');
  assert.equal(store.saved.state, 'idle');
  manager.stop();
});

test('background-downloads: recheck() leaves a genuinely downloading state alone (v0.2.34)', async () => {
  const store = memoryState();
  store.saveState({
    model: 'stable-diffusion-v1-5', state: 'downloading', progress: 0.42, attempt: 1, nextRetryAt: null,
    message: 'Downloading…',
  });
  const manager = new BackgroundDownloadManager('stable-diffusion-v1-5', {
    checkInstalled: async () => false,
    pull: async () => undefined,
    sleep: async () => undefined,
    loadState: store.loadState,
    saveState: store.saveState,
  });
  assert.equal(await manager.recheck(), false);
  // Nothing is ready, so the state is left exactly as it was — the
  // manager's own run() loop owns the download retries, not recheck().
  assert.equal(manager.status.state, 'downloading');
  manager.stop();
});

test('on-demand callers share one download, verify readiness and reuse it',async()=>{
  let installed=false,pulls=0;
  const manager=new BackgroundDownloadManager('fixture',{
    loadState:()=>null,saveState:()=>{},emit:()=>{},
    checkInstalled:async()=>installed,
    pull:async()=>{pulls++;installed=true;},
  });
  assert.equal(pulls,0);
  assert.deepEqual(await Promise.all([manager.readyOnDemand(2000),manager.readyOnDemand(2000)]),[true,true]);
  assert.equal(await manager.readyOnDemand(2000),true);
  assert.equal(pulls,1);
  installed=false;
  assert.equal(await manager.readyOnDemand(2000),true);
  assert.equal(pulls,2);
  manager.stop();
  assert.equal(await manager.readyOnDemand(2000),false);
});
