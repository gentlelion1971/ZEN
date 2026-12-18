// Unit tests for the read-aloud voice resolution and the voice-install
// diagnostics (src/main/setup.ts).
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_TTS_VOICE,
  PIPER_VOICES,
  VOICE_INSTALL_STEPS,
  VOICE_INSTALL_TOTAL_STEPS,
  VOICE_PIP_PACKAGES,
  findSidecarScript,
  formatMissingVoice,
  invalidPiperModelFiles,
  isCompatibleAvVersion,
  logSetup,
  missingPiperModelFiles,
  parseVoiceCheckOutput,
  piperModelFileNames,
  portablePythonMissingFiles,
  resolveTtsVoice,
  setupLogPath,
  sidecarScriptCandidates,
} from '../../dist/main/setup.js';
import { spawn } from 'node:child_process';
import { VoiceSidecar, describeTranscribeError } from '../../dist/main/voice.js';

test('resolveTtsVoice: explicit voice wins over the saved setting', () => {
  assert.equal(resolveTtsVoice('en_US-lessac-medium', 'zh_CN-huayan-medium'), 'en_US-lessac-medium');
});

test('resolveTtsVoice: saved setting is used when nothing is requested', () => {
  assert.equal(resolveTtsVoice(undefined, 'en_US-lessac-medium'), 'en_US-lessac-medium');
  assert.equal(resolveTtsVoice(null, 'zh_CN-huayan-medium'), 'zh_CN-huayan-medium');
});

test('resolveTtsVoice: unknown ids fall through to the default, never to the sidecar', () => {
  assert.equal(resolveTtsVoice('en_US-unknown-medium', 'en_US-lessac-medium'), 'en_US-lessac-medium');
  assert.equal(resolveTtsVoice('bogus', 'also-bogus'), DEFAULT_TTS_VOICE);
  assert.equal(resolveTtsVoice(undefined, undefined), DEFAULT_TTS_VOICE);
  assert.equal(resolveTtsVoice('', ''), DEFAULT_TTS_VOICE);
});

test('PIPER_VOICES: exactly the two voices the Settings picker offers', () => {
  assert.deepEqual(
    PIPER_VOICES.map((v) => v.id),
    ['zh_CN-huayan-medium', 'en_US-lessac-medium'],
  );
  assert.equal(DEFAULT_TTS_VOICE, 'zh_CN-huayan-medium');
});

test('VOICE_INSTALL_STEPS: four numbered steps, matching the UI step indicator', () => {
  assert.equal(VOICE_INSTALL_TOTAL_STEPS, 4);
  assert.deepEqual([...VOICE_INSTALL_STEPS], [
    'Portable Python',
    'pip',
    'Voice packages (faster-whisper, Piper)',
    'Piper voice models',
  ]);
});

test('piperModelFileNames: each voice needs its .onnx model and .onnx.json config', () => {
  assert.deepEqual(piperModelFileNames(), [
    'zh_CN-huayan-medium.onnx',
    'zh_CN-huayan-medium.onnx.json',
    'en_US-lessac-medium.onnx',
    'en_US-lessac-medium.onnx.json',
  ]);
});

test('missingPiperModelFiles: empty dir reports all four files; full dir reports none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-voice-test-'));
  try {
    assert.deepEqual(missingPiperModelFiles(dir), piperModelFileNames());
    for (const name of piperModelFileNames()) fs.writeFileSync(path.join(dir, name), 'x');
    assert.deepEqual(missingPiperModelFiles(dir), []);
    // One file removed is named exactly, so the user knows what to re-fetch.
    fs.rmSync(path.join(dir, 'zh_CN-huayan-medium.onnx'));
    assert.deepEqual(missingPiperModelFiles(dir), ['zh_CN-huayan-medium.onnx']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('invalidPiperModelFiles: corrupt or truncated models count as needing repair', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-voice-test-'));
  try {
    for (const name of piperModelFileNames()) {
      fs.writeFileSync(path.join(dir, name), name.endsWith('.json') ? '{}' : 'model-bytes');
    }
    assert.deepEqual(invalidPiperModelFiles(dir), []);
    // Truncated download: zero-size .onnx must not count as installed.
    fs.writeFileSync(path.join(dir, 'zh_CN-huayan-medium.onnx'), '');
    // Corrupt config: unparseable JSON must not count as installed.
    fs.writeFileSync(path.join(dir, 'en_US-lessac-medium.onnx.json'), '{broken');
    assert.deepEqual(invalidPiperModelFiles(dir), [
      'zh_CN-huayan-medium.onnx',
      'en_US-lessac-medium.onnx.json',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('portablePythonMissingFiles: interrupted extraction is detected', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-python-test-'));
  try {
    // Only python.exe survived an interrupted extraction.
    fs.writeFileSync(path.join(dir, 'python.exe'), 'exe');
    const missing = portablePythonMissingFiles(dir);
    assert.ok(!missing.includes('python.exe'));
    assert.ok(missing.includes('python312.dll'));
    assert.ok(missing.includes('python312.zip'));
    for (const name of missing) fs.writeFileSync(path.join(dir, name), 'x');
    assert.deepEqual(portablePythonMissingFiles(dir), []);
    // A zero-size core file is corrupt, not installed.
    fs.writeFileSync(path.join(dir, 'python312.dll'), '');
    assert.deepEqual(portablePythonMissingFiles(dir), ['python312.dll']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('formatMissingVoice: names every missing piece and tells the user to re-run Install', () => {
  const text = formatMissingVoice(['portable Python (python.exe)', 'Piper voice model file zh_CN-huayan-medium.onnx']);
  assert.match(text, /portable Python \(python\.exe\)/);
  assert.match(text, /zh_CN-huayan-medium\.onnx/);
  assert.match(text, /Run Install again/);
  assert.match(text, /already-downloaded parts are skipped/);
});

test('logSetup: appends a timestamped line to setup-log.txt in the app data dir', () => {
  const file = setupLogPath();
  assert.ok(file.endsWith('setup-log.txt'), file);
  const marker = `unit-test-marker-${Date.now()}`;
  logSetup(marker);
  const content = fs.readFileSync(file, 'utf8');
  assert.ok(content.includes(marker), 'log line was written');
  assert.match(content, /\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, 'log line carries an ISO timestamp');
});

// The sidecar path bug: the packaged app ships python/ as an extraResource
// (<resources>/python/sidecar/voice.py), while app.getAppPath() is
// <resources>/app.asar. Looking only inside app.asar made voice "not
// installed" in every packaged build even though the install had succeeded.
// These tests pin the resourcesPath-first order with fake layouts.
function makeSidecarLayout({ inResources, inAppPath }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-sidecar-test-'));
  const resourcesPath = path.join(dir, 'resources');
  const appPath = path.join(dir, 'app.asar');
  if (inResources) {
    fs.mkdirSync(path.join(resourcesPath, 'python', 'sidecar'), { recursive: true });
    fs.writeFileSync(path.join(resourcesPath, 'python', 'sidecar', 'voice.py'), '# sidecar');
  }
  if (inAppPath) {
    fs.mkdirSync(path.join(appPath, 'python', 'sidecar'), { recursive: true });
    fs.writeFileSync(path.join(appPath, 'python', 'sidecar', 'voice.py'), '# sidecar');
  }
  return { dir, resourcesPath, appPath };
}

test('sidecarScriptCandidates: resourcesPath (packaged) is checked before appPath (dev)', () => {
  const candidates = sidecarScriptCandidates('/res', '/app');
  assert.deepEqual(candidates, [
    path.join('/res', 'python', 'sidecar', 'voice.py'),
    path.join('/app', 'python', 'sidecar', 'voice.py'),
  ]);
});

test('findSidecarScript: packaged layout resolves to resourcesPath, never inside app.asar', () => {
  const { dir, resourcesPath, appPath } = makeSidecarLayout({ inResources: true, inAppPath: false });
  try {
    assert.equal(findSidecarScript(resourcesPath, appPath), path.join(resourcesPath, 'python', 'sidecar', 'voice.py'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findSidecarScript: resourcesPath wins when the script exists in both places', () => {
  const { dir, resourcesPath, appPath } = makeSidecarLayout({ inResources: true, inAppPath: true });
  try {
    assert.equal(findSidecarScript(resourcesPath, appPath), path.join(resourcesPath, 'python', 'sidecar', 'voice.py'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findSidecarScript: falls back to appPath (dev layout) when resourcesPath has no script', () => {
  const { dir, resourcesPath, appPath } = makeSidecarLayout({ inResources: false, inAppPath: true });
  try {
    assert.equal(findSidecarScript(resourcesPath, appPath), path.join(appPath, 'python', 'sidecar', 'voice.py'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findSidecarScript: returns null when the script is in neither place', () => {
  const { dir, resourcesPath, appPath } = makeSidecarLayout({ inResources: false, inAppPath: false });
  try {
    assert.equal(findSidecarScript(resourcesPath, appPath), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v0.2.16 PyAV pin: faster-whisper 1.2.1 calls av.open(...,
// metadata_errors="ignore") but PyAV 19 removed that keyword, so av 19
// breaks every transcription. The install must pin av<19 (and downgrade
// an already-installed av 19), and checkVoice must flag av 19 by name.
// ---------------------------------------------------------------------------

test('voice pip packages pin av below 19 (faster-whisper 1.2.1 breaks on PyAV 19)', () => {
  assert.ok(VOICE_PIP_PACKAGES.includes('faster-whisper'));
  assert.ok(VOICE_PIP_PACKAGES.includes('piper-tts'));
  assert.ok(VOICE_PIP_PACKAGES.includes('av<19'));
});

test('isCompatibleAvVersion: av 19+ is incompatible, 18.x is fine', () => {
  assert.equal(isCompatibleAvVersion('19.0.2'), false);
  assert.equal(isCompatibleAvVersion('19.0.0'), false);
  assert.equal(isCompatibleAvVersion('20.1.0'), false);
  assert.equal(isCompatibleAvVersion('18.1.0'), true);
  assert.equal(isCompatibleAvVersion('18.0.0'), true);
  assert.equal(isCompatibleAvVersion(undefined), true);
  assert.equal(isCompatibleAvVersion('unknown'), true);
});

test('parseVoiceCheckOutput: an av 19 install is flagged by name, not reported ready', () => {
  const bad = parseVoiceCheckOutput(JSON.stringify({ ok: true, av_version: '19.0.2' }), 0, '');
  assert.equal(bad.ok, false);
  assert.match(bad.missing[0], /PyAV 19\.0\.2 is too new/);
  assert.match(bad.missing[0], /below 19/);
  assert.equal(bad.avVersion, '19.0.2');
  const good = parseVoiceCheckOutput(JSON.stringify({ ok: true, av_version: '18.1.0' }), 0, '');
  assert.equal(good.ok, true);
  assert.equal(good.avVersion, '18.1.0');
});

test('parseVoiceCheckOutput: the sidecar error field is preserved (not dropped)', () => {
  const failed = parseVoiceCheckOutput(
    JSON.stringify({ ok: false, error: 'Missing or broken packages: faster-whisper (STT): No module named faster_whisper', av_version: '18.1.0' }),
    1,
    '',
  );
  assert.equal(failed.ok, false);
  assert.match(failed.detail, /No module named faster_whisper/);
  assert.equal(failed.avVersion, '18.1.0');
});

test('parseVoiceCheckOutput: unusable output stays a plain failure', () => {
  const broken = parseVoiceCheckOutput('not json', 1, 'traceback...');
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /no usable output/);
});

test('describeTranscribeError: the PyAV 19 metadata_errors TypeError becomes plain language', () => {
  const raw = new Error(
    "Could not transcribe C:\\Users\\example-user\\AppData\\Roaming\\zen-desktop\\voice\\rec-1.webm (is it a wav/webm/mp3 file?): open() got an unexpected keyword argument 'metadata_errors'",
  );
  const msg = describeTranscribeError(raw);
  assert.match(msg, /audio library \(PyAV 19\) is too new/);
  assert.match(msg, /Reinstall the voice engine/);
  assert.doesNotMatch(msg, /metadata_errors|TypeError|rec-1\.webm/);
  assert.equal(describeTranscribeError(new Error('Audio file not found: x.webm')), 'Audio file not found: x.webm');
});

// Exercise actual stdio, process exit and restart. No microphone or weights.
function voiceFixture(t, mode, deadlines = { startup: 5000, operation: 3000 }) {
  const children = [];
  const program = `
    const mode = process.argv[1];
    const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const req = JSON.parse(line);
      if (req.type === 'ping') {
        if (mode !== 'hang-start') send({type:'pong', ready:mode !== 'unready', stt:true});
      } else if (mode === 'hang') {
        process.stderr.write('received');
      } else if (mode === 'exit') {
        process.exit(1);
      } else if (mode === 'invalid') {
        process.stdout.write('not-json\\n');
      } else if (mode === 'wrong') {
        send({type:'spoken'});
      } else if (mode === 'empty') {
        send({type:'transcript', text:'   '});
      } else if (mode === 'large') {
        process.stdout.write('x'.repeat(1024*1024+1));
      } else {
        const bytes = Buffer.from(JSON.stringify({type:'transcript',text:'\u4e2d\u6587 ' + req.audioPath}) + '\\n');
        const cut = bytes.indexOf(Buffer.from('\u4e2d'))+1;
        process.stdout.write(bytes.subarray(0,cut));
        setImmediate(() => process.stdout.write(bytes.subarray(cut)));
      }
    });
  `;
  class Fixture extends VoiceSidecar {
    launch() {
      const child = spawn(process.execPath, ['-e', program, children.length ? 'healthy' : mode],
        { windowsHide: true, stdio: 'pipe' });
      children.push(child);
      return child;
    }
  }
  const engine = new Fixture(deadlines);
  t.after(() => engine.stop());
  return { engine, children };
}

for (const [mode, detail] of [
  ['hang-start', /startup timed out/], ['hang', /transcription timed out/],
  ['exit', /exited/], ['invalid', /Invalid voice/], ['wrong', /Invalid voice/],
  ['large', /Invalid voice/], ['unready', /Invalid voice/],
]) {
  test('voice retires ' + mode + ' before a fresh request', { timeout: 20000 }, async t => {
    const {engine, children} = voiceFixture(t, mode, {
      startup: mode === 'hang-start' ? 2000 : 5000, operation: mode === 'hang' ? 500 : 5000,
    });
    const results = await Promise.allSettled([engine.transcribe('one'), engine.transcribe('two')]);
    for (const result of results) {
      assert.equal(result.status, 'rejected');
      assert.match(result.reason.message, detail);
    }
    assert.equal(children.length, 1);
    assert.ok(children[0].exitCode !== null || children[0].signalCode !== null);
    assert.equal(await engine.transcribe('retry'), '\u4e2d\u6587 retry');
    assert.equal(children.length, 2);
    assert.equal(engine.isBusy(), false);
  });
}

test('voice rejects a blank transcript rather than returning an empty composer update', async t => {
  const {engine} = voiceFixture(t, 'empty');
  await assert.rejects(engine.transcribe('sample'), /microphone/);
});

test('voice keeps concurrent replies ordered across split UTF-8 frames', async t => {
  const {engine, children} = voiceFixture(t, 'healthy');
  assert.deepEqual(await Promise.all(['a','b','c'].map(name => engine.transcribe(name))),
    ['\u4e2d\u6587 a', '\u4e2d\u6587 b', '\u4e2d\u6587 c']);
  assert.equal(children.length, 1);
});

test('voice cancellation closes the old child before retry', { timeout: 15000 }, async t => {
  const {engine, children} = voiceFixture(t, 'hang');
  const controller = new AbortController();
  const pending = engine.transcribe('cancel', 'tiny', controller.signal);
  children[0].stderr.once('data', () => controller.abort());
  await assert.rejects(pending, /exited|abort/i);
  assert.ok(children[0].exitCode !== null || children[0].signalCode !== null);
  assert.equal(await engine.transcribe('new'), '\u4e2d\u6587 new');
});
