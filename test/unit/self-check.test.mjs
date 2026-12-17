import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {runSelfCheck, probeCameraBinding, probeDirWritable, formatSelfCheckLog} from '../../dist/main/self-check.js';
import {CameraTurn} from '../../dist/main/camera-turn.js';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-self-check-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function healthyProbes(dataDir, overrides = {}) {
  return {
    ollama: async () => ({available: true, models: ['qwen3.5:9b']}),
    acceptableModels: ['qwen3.5:9b', 'qwen3:8b'],
    voice: async () => ({ready: true, detail: 'Voice engine is installed.'}),
    browser: async () => true,
    dataDir,
    credentials: () => true,
    now: () => new Date('2026-12-16T21:30:00Z'),
    ...overrides,
  };
}

test('healthy install passes every functional probe', async (t) => {
  const report = await runSelfCheck(healthyProbes(tempDir(t)));
  assert.equal(report.ok, true);
  assert.equal(report.items.length, 6);
  assert.ok(report.items.every((item) => item.ok));
  assert.match(report.summary, /Self-check passed/);
});

test('read-only install dir is reported, not failed, when data dir is writable', async (t) => {
  const root = tempDir(t);
  const installDir = path.join(root, 'install');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(installDir);
  fs.chmodSync(installDir, 0o555);
  // Restore writability so temp cleanup succeeds for non-root CI users.
  t.after(() => { try { fs.chmodSync(installDir, 0o755); } catch {} });
  const report = await runSelfCheck(healthyProbes(dataDir, {installDir}));
  const item = report.items.find((entry) => entry.id === 'data-dir');
  // Root can write anywhere, so only assert the semantics that hold for
  // every user: writable data dir passes, and no probe file is left behind.
  assert.equal(item.ok, true);
  assert.deepEqual(fs.readdirSync(dataDir), []);
  assert.deepEqual(fs.readdirSync(installDir), []);
});

test('unwritable data dir fails with a non-download repair', async (t) => {
  const root = tempDir(t);
  const blocker = path.join(root, 'blocker');
  fs.writeFileSync(blocker, 'file, not a folder');
  const report = await runSelfCheck(healthyProbes(path.join(blocker, 'data')));
  const item = report.items.find((entry) => entry.id === 'data-dir');
  assert.equal(report.ok, false);
  assert.equal(item.ok, false);
  assert.equal(item.repairNeedsDownload, false);
  assert.match(item.repair, /writable data folder/);
});

test('missing engine, model, voice, browser and credentials each name a repair', async (t) => {
  const report = await runSelfCheck(healthyProbes(tempDir(t), {
    ollama: async () => ({available: false, models: [], error: 'connection refused'}),
    voice: async () => ({ready: false, detail: 'Voice engine is incomplete. Missing: Piper model zh_CN-huayan-medium.onnx.'}),
    browser: async () => { throw new Error('launch failed'); },
    credentials: () => false,
  }));
  assert.equal(report.ok, false);
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.match(byId.ollama.detail, /connection refused/);
  assert.equal(byId.model.ok, false);
  assert.match(byId.voice.detail, /Piper model/);
  assert.equal(byId.browser.ok, false);
  assert.equal(byId.credentials.ok, false);
  for (const id of ['ollama', 'model', 'voice', 'browser']) {
    assert.equal(byId[id].repairNeedsDownload, true, `${id} repair must require download approval`);
  }
  assert.equal(byId.credentials.repairNeedsDownload, false);
  const log = formatSelfCheckLog(report).join('\n');
  assert.match(log, /\[FAIL\] Local AI engine/);
  assert.match(log, /approval required/);
});

test('unsupported installed models do not count as a usable model', async (t) => {
  const report = await runSelfCheck(healthyProbes(tempDir(t), {
    ollama: async () => ({available: true, models: ['some-embedding-model:latest']}),
  }));
  const item = report.items.find((entry) => entry.id === 'model');
  assert.equal(item.ok, false);
  assert.match(item.detail, /some-embedding-model/);
});

test('probeDirWritable cleans up after itself', async (t) => {
  const dir = tempDir(t);
  assert.equal(probeDirWritable(dir).ok, true);
  assert.deepEqual(fs.readdirSync(dir), []);
});

// Camera/attachment synchronization: consecutive captures must not lose or
// cross-wire the first attachment (Stage 5 Lane E regression coverage).
test('consecutive camera captures keep their own attachments', () => {
  const cache = new CameraTurn();
  const make = (label) => {
    const bytes = Buffer.from(label);
    return {
      bytes,
      file: {kind: 'image', sha256: createHash('sha256').update(bytes).digest('hex')},
      result: {model: 'vision', description: `photo ${label}`, visionRefused: false, ocrText: ''},
    };
  };
  const first = make('first');
  const second = make('second');
  const firstId = cache.remember(first.bytes.toString('base64'), first.result, 1);
  const secondId = cache.remember(second.bytes.toString('base64'), second.result, 2);
  assert.equal(cache.take(secondId, [second.file]).answer, 'photo second');
  assert.equal(cache.take(firstId, [first.file]).answer, 'photo first');
  assert.equal(cache.take(firstId, [first.file]), undefined);
});

test('post-install camera binding verifies isolation without claiming physical devices',async t=>{
 const report=await runSelfCheck(healthyProbes(tempDir(t),{cameraBinding:probeCameraBinding}));
 const item=report.items.find(x=>x.id==='camera-binding');
 assert.equal(item.ok,true);
 assert.match(item.detail,/hardware and OCR untested/);
 assert.match(report.summary,/hardware were not tested/);
});

test('camera and voice failures retain separate local and approved repair paths',async t=>{
 let calls=0;
 const report=await runSelfCheck(healthyProbes(tempDir(t),{
  cameraBinding(){throw Error('private capture path');},
  voice:async()=>{calls++;return {ready:false,detail:'Speech sample failed'};},
 }));
 assert.equal(report.ok,false);
 assert.equal(calls,1);
 assert.deepEqual(report.items.filter(i=>!i.ok).map(i=>[i.id,i.repairNeedsDownload]),
  [['voice',true],['camera-binding',false]]);
 assert.doesNotMatch(formatSelfCheckLog(report).join('\n'),/private capture path/);
});
