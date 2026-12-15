// Smoke test for the packaged Linux build (run: npm run test:smoke).
// Launches the unpacked app under Xvfb with a throwaway user-data dir and
// checks three things:
//   1. The process stays alive.
//   2. Phone access is off until enabled.
//   3. The renderer actually mounts: via Chrome DevTools Protocol the page
//      body must contain visible text (a blank window means the preload or
//      the React app failed — this caught the ESM-preload bug on 2026-11-22).
// Needs xvfb-run and a display-less Linux environment. Exits non-zero on
// any failure. The app is killed at the end either way.
// All code, comments, log messages and docs in this project are English only.
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appPath = path.join(root, 'dist-packaged', 'linux-unpacked', 'zen-desktop');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'local-agent-smoke-'));
const profile = path.join(tmp, 'profile');
const logFile = path.join(tmp, 'app.log');
const logFd = fs.openSync(logFile, 'w');

let failures = [];
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
}

const child = spawn(
  'xvfb-run',
  ['-a', appPath, '--no-sandbox', '--remote-debugging-port=19371', `--user-data-dir=${profile}`],
  { detached: true, stdio: ['ignore', logFd, logFd] },
);
child.on('error', (e) => {
  console.error('Could not start the app:', e.message);
  process.exit(1);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getPageTarget() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch('http://127.0.0.1:19371/json');
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page');
      if (page) return page;
    } catch { /* not up yet */ }
    await sleep(1000);
  }
  return null;
}

async function pageText(page) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const res = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
  ws.close();
  return res.result?.result?.value ?? '';
}

try {
  for (const license of ['LICENSE', 'openclaw/LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    check('packaged ' + license, fs.existsSync(path.join(path.dirname(appPath), 'resources', 'licenses', license)));
  }
  // Packaging check: the voice sidecar must ship OUTSIDE app.asar, at
  // resources/python/sidecar/voice.py (electron-builder extraResources).
  // A previous release looked for it inside app.asar, so voice could never
  // work in a packaged build even though the install had succeeded — and
  // unit tests (which run against the dev layout) could not see it. If this
  // check fails, the build is broken no matter what the unit tests say.
  check(
    'voice sidecar ships at resources/python/sidecar/voice.py (outside app.asar)',
    fs.existsSync(path.join(root, 'dist-packaged', 'linux-unpacked', 'resources', 'python', 'sidecar', 'voice.py')),
  );

  // OCR worker packaging check: the tesseract.js worker script runs from
  // a real file path (worker_threads cannot load from inside app.asar),
  // so every package it can require must be unpacked too. v0.2.16: the
  // worker requires regenerator-runtime (and is-url) at load time, but
  // only tesseract.js + tesseract.js-core were unpacked — the photo flow
  // died with "Cannot find module 'regenerator-runtime/runtime'" and the
  // UI stuck on "Looking at the photo…" forever. Static check: every
  // package in the traced require graph exists unpacked. Dynamic check:
  // actually spawn the worker script as a worker thread from the
  // unpacked location and confirm it loads without a require error.
  // Traced from worker-script/node/index.js, 2026-11-29 (see
  // electron-builder.yml asarUnpack for the per-package trace).
  const unpackedNodeModules = path.join(root, 'dist-packaged', 'linux-unpacked', 'resources', 'app.asar.unpacked', 'node_modules');
  const OCR_WORKER_DEPS = [
    'tesseract.js', 'tesseract.js-core', 'regenerator-runtime', 'is-url',
    'wasm-feature-detect', 'node-fetch', 'whatwg-url', 'tr46',
    'webidl-conversions', 'bmp-js', 'idb-keyval', 'zlibjs',
  ];
  for (const dep of OCR_WORKER_DEPS) {
    check(
      `OCR worker dependency unpacked: ${dep}`,
      fs.existsSync(path.join(unpackedNodeModules, dep, 'package.json')),
    );
  }
  const ocrWorkerPath = path.join(unpackedNodeModules, 'tesseract.js', 'src', 'worker-script', 'node', 'index.js');
  const ocrWorkerResult = await new Promise((resolve) => {
    let settled = false;
    const finish = (ok, detail = '') => {
      if (settled) return;
      settled = true;
      resolve({ ok, detail });
    };
    let worker;
    try {
      worker = new Worker(ocrWorkerPath);
    } catch (e) {
      finish(false, e.message);
      return;
    }
    // A healthy worker just idles waiting for messages (its requires all
    // resolved); a missing module fails it immediately with an error
    // event. Terminate the idle worker after 3 s.
    const timer = setTimeout(() => {
      try { worker.terminate(); } catch { /* already gone */ }
      finish(true);
    }, 3000);
    worker.on('error', (e) => {
      clearTimeout(timer);
      try { worker.terminate(); } catch { /* already gone */ }
      finish(false, e.message);
    });
    worker.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) finish(false, `worker exited with code ${code} without ever loading`);
    });
  });
  check('OCR worker script loads from the unpacked location (no missing module)', ocrWorkerResult.ok, ocrWorkerResult.detail);

  await sleep(12000);
  check('app process still running', child.exitCode === null && child.signalCode === null);

  let statusOk = false;
  try {
    const res = await fetch('http://127.0.0.1:47831/api/status');
    const body = await res.json();
    statusOk = res.ok && body.ok === true;
  } catch { /* not up */ }
  check('phone access is off on a fresh profile', !statusOk);

  const page = await getPageTarget();
  check('renderer page target exists (window opened)', !!page);
  if (page) {
    const text = await pageText(page);
    // The ErrorBoundary fallback ("Something went wrong on this page") is
    // visible text too, so a bare non-empty check would PASS a crashed
    // renderer. v0.2.33: the smoke run twice showed the error panel right
    // after heavy disk activity (a transient first-mount race under load),
    // while the same build mounted the setup wizard fine in three other
    // runs — fail loudly instead of passing silently.
    const crashed = text.includes('Something went wrong on this page');
    check('renderer mounted with visible text', text.trim().length > 0 && !crashed, JSON.stringify(text.slice(0, 120)));
  }

  const dbExists = fs.existsSync(path.join(profile, 'local-agent.db'));
  check('SQLite database created in user-data folder', dbExists);
  // v0.2.19: message attachments live in the messages table (old rows
  // have no attachments and render as before). Read-only check via the
  // built-in Node SQLite reader, before cleanup.
  if (dbExists) {
    try {
      const db = new DatabaseSync(path.join(profile, 'local-agent.db'), {readOnly: true});
      const cols = db.prepare('PRAGMA table_info(messages)').all();
      db.close();
      check('messages table has an attachments column', cols.some(col => col.name === 'attachments'));
    } catch (e) {
      check('messages table has an attachments column', false, String(e));
    }
  }
} finally {
  // A signal exit leaves exitCode null. Descendants can still own the group.
  function stopGroup(signal) {
    if (!child.pid) return;
    try { process.kill(-child.pid, signal); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  stopGroup('SIGTERM');
  await sleep(2000);
  stopGroup('SIGKILL');
  fs.closeSync(logFd);
  const log = fs.readFileSync(logFile, 'utf8');
  if (/__dirname is not defined|Cannot use import statement outside a module|UnhandledPromiseRejection|unhandled rejection|ERR_DLOPEN_FAILED/.test(log)) {
    check('no fatal errors in app log', false, 'see ' + logFile);
  } else {
    check('no fatal errors in app log', true);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\nSMOKE TEST FAILED: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nSMOKE TEST PASSED');
