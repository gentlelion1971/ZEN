// Unit test for fresh-machine self-healing (src/main/ollama-heal.ts).
// Drives ensureChatModelReady with fake dependencies — no Ollama needed.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ensureChatModelReady,
  findOllamaBinary,
  pickFallbackModel,
} from '../../dist/main/ollama-heal.js';

function fakeDeps(overrides = {}) {
  return {
    checkOllama: async () => ({ available: true, models: ['qwen3:14b'] }),
    waitForOllama: async () => true,
    pullModel: async () => {},
    findInstalledTag: async () => null,
    startServer: () => true,
    // v0.2.35: the loaded check — the default fake has the model
    // already loaded, so the load path is only exercised by tests
    // that override listLoaded.
    listLoaded: async () => ['qwen3:14b'],
    loadModel: async () => {},
    ...overrides,
  };
}

test('heal: pickFallbackModel prefers the default, then any qwen3, then the first installed model', () => {
  assert.equal(pickFallbackModel(['qwen3:14b', 'qwen3:8b-q8_0']), 'qwen3:14b');
  assert.equal(pickFallbackModel(['qwen3:8b', 'llama3.1:8b']), 'qwen3:8b');
  assert.equal(pickFallbackModel(['llama3.1:8b', 'gemma3:4b']), 'llama3.1:8b');
  assert.equal(pickFallbackModel([]), null);
  // A registry-qualified install counts as the default model.
  assert.equal(
    pickFallbackModel(['registry.ollama.com/library/qwen3:14b']),
    'registry.ollama.com/library/qwen3:14b',
  );
});

test('heal: an installed model needs no work — no pull, no start', async () => {
  const calls = [];
  const result = await ensureChatModelReady(
    'qwen3:14b',
    () => calls.push('progress'),
    fakeDeps({
      pullModel: async () => calls.push('pull'),
      startServer: () => {
        calls.push('start');
        return true;
      },
    }),
  );
  assert.deepEqual(result, { model: 'qwen3:14b', downloaded: false, fallbackFrom: null, loaded: false });
  assert.deepEqual(calls, []);
});

test('heal: Ollama down -> start it, wait, then use the model', async () => {
  const calls = [];
  let up = false;
  const result = await ensureChatModelReady(
    'qwen3:14b',
    (detail) => calls.push(detail),
    fakeDeps({
      checkOllama: async () => ({ available: up, models: up ? ['qwen3:14b'] : [] }),
      startServer: () => {
        calls.push('start');
        up = true;
        return true;
      },
      waitForOllama: async () => {
        calls.push('wait');
        return true;
      },
    }),
  );
  assert.equal(result.model, 'qwen3:14b');
  assert.equal(result.downloaded, false);
  assert.ok(calls.includes('start'));
  assert.ok(calls.includes('wait'));
});

test('heal: Ollama down and cannot be started -> plain language, never a 404', async () => {
  await assert.rejects(
    () =>
      ensureChatModelReady(
        'qwen3:14b',
        () => {},
        fakeDeps({ checkOllama: async () => ({ available: false, models: [] }), startServer: () => false }),
      ),
    (err) => {
      assert.match(err.message, /isn't running/);
      assert.doesNotMatch(err.message, /404/);
      return true;
    },
  );
});

test('heal: missing model is pulled automatically, with progress, and the turn uses it', async () => {
  const details = [];
  const result = await ensureChatModelReady(
    'qwen3:14b',
    (detail) => details.push(detail),
    fakeDeps({
      checkOllama: async () => ({ available: true, models: ['qwen3:8b-q8_0'] }),
      pullModel: async (model, onProgress) => {
        assert.equal(model, 'qwen3:14b');
        onProgress({ stage: 'model', detail: 'pulling manifest', progress: null });
        onProgress({ stage: 'model', detail: 'pulling 1234', progress: 0.5 });
        onProgress({ stage: 'model', detail: 'verifying sha256 digest', progress: 1 });
      },
      findInstalledTag: async () => 'qwen3:14b',
    }),
  );
  assert.deepEqual(result, { model: 'qwen3:14b', downloaded: true, fallbackFrom: null, loaded: false });
  assert.ok(details.some((d) => d.includes('Downloading the chat model qwen3:14b')));
  assert.ok(details.some((d) => d.includes('50%')));
});

test('heal: a failed pull falls back to an installed model and says which one answered', async () => {
  const result = await ensureChatModelReady(
    'qwen3:14b',
    () => {},
    fakeDeps({
      checkOllama: async () => ({ available: true, models: ['qwen3:8b-q8_0'] }),
      pullModel: async () => {
        throw new Error('network unreachable');
      },
    }),
  );
  // The fallback model was not loaded (the fake /api/ps lists only
  // qwen3:14b), so the heal loads it: loaded is true.
  assert.deepEqual(result, { model: 'qwen3:8b-q8_0', downloaded: false, fallbackFrom: 'qwen3:14b', loaded: true });
});

test('heal: a failed pull with nothing installed fails plainly and names Settings', async () => {
  await assert.rejects(
    () =>
      ensureChatModelReady(
        'qwen3:14b',
        () => {},
        fakeDeps({
          checkOllama: async () => ({ available: true, models: [] }),
          pullModel: async () => {
            throw new Error('network unreachable');
          },
        }),
      ),
    (err) => {
      assert.match(err.message, /qwen3:14b is not installed/);
      assert.match(err.message, /Settings → Models/);
      assert.doesNotMatch(err.message, /404/);
      return true;
    },
  );
});

test('heal: an aborted heal (Stop pressed) throws the stop signal, not an error', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      ensureChatModelReady(
        'qwen3:14b',
        () => {},
        fakeDeps({
          checkOllama: async () => ({ available: true, models: [] }),
          pullModel: async () => {},
        }),
        controller.signal,
      ),
    (err) => {
      assert.match(err.message, /was stopped/);
      return true;
    },
  );
});

test('heal: findOllamaBinary finds nothing on a PATH without ollama', () => {
  const prevPath = process.env.PATH;
  const prevLocal = process.env.LOCALAPPDATA;
  const prevProg = process.env.PROGRAMFILES;
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-no-ollama-'));
  try {
    process.env.PATH = emptyDir;
    delete process.env.LOCALAPPDATA;
    delete process.env.PROGRAMFILES;
    assert.equal(findOllamaBinary(), null);
  } finally {
    process.env.PATH = prevPath;
    if (prevLocal !== undefined) process.env.LOCALAPPDATA = prevLocal;
    if (prevProg !== undefined) process.env.PROGRAMFILES = prevProg;
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('heal: findOllamaBinary finds a fake ollama on PATH', () => {
  const prevPath = process.env.PATH;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-fake-ollama-'));
  const exe = process.platform === 'win32' ? 'ollama.exe' : 'ollama';
  const candidate = path.join(dir, exe);
  fs.writeFileSync(candidate, '#!/bin/sh\nexit 0\n');
  try {
    process.env.PATH = `${dir}${path.delimiter}${prevPath}`;
    assert.equal(findOllamaBinary(), candidate);
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('heal: installed but not loaded -> load it now, with progress, before the turn runs (v0.2.35)', async () => {
  const details = [];
  let loads = 0;
  const result = await ensureChatModelReady(
    'qwen3:14b',
    (detail) => details.push(detail),
    fakeDeps({
      listLoaded: async () => [],
      loadModel: async (model) => {
        assert.equal(model, 'qwen3:14b');
        loads++;
      },
    }),
  );
  assert.equal(result.model, 'qwen3:14b');
  assert.equal(result.loaded, true);
  assert.equal(loads, 1);
  assert.ok(details.some((d) => d.includes('Loading the chat model qwen3:14b')));
});

test('heal: already loaded -> no load call, loaded is false (v0.2.35)', async () => {
  let loads = 0;
  const result = await ensureChatModelReady(
    'qwen3:14b',
    () => {},
    fakeDeps({
      listLoaded: async () => ['qwen3:14b'],
      loadModel: async () => {
        loads++;
      },
    }),
  );
  assert.equal(result.loaded, false);
  assert.equal(loads, 0);
});

test('heal: a failed load frees the picture pipeline video memory and retries once (v0.2.35)', async () => {
  let loads = 0;
  let releases = 0;
  const result = await ensureChatModelReady(
    'qwen3:14b',
    () => {},
    fakeDeps({
      listLoaded: async () => [],
      loadModel: async () => {
        loads++;
        if (loads === 1) throw new Error('Ollama chat failed (500). Is Ollama running with model qwen3:14b?');
      },
      releaseImagePipeline: async () => {
        releases++;
      },
    }),
  );
  assert.equal(result.loaded, true);
  assert.equal(loads, 2);
  assert.equal(releases, 1);
});

test('heal: a load that fails twice throws the plain 500 message, never the raw dump (v0.2.35)', async () => {
  await assert.rejects(
    () =>
      ensureChatModelReady(
        'qwen3:14b',
        () => {},
        fakeDeps({
          listLoaded: async () => [],
          loadModel: async () => {
            throw new Error('Ollama chat failed (500). Is Ollama running with model qwen3:14b?');
          },
          releaseImagePipeline: async () => {},
        }),
      ),
    (err) => {
      assert.match(err.message, /graphics driver failed to start the chat model/);
      assert.match(err.message, /restarting the PC/);
      assert.doesNotMatch(err.message, /Ollama chat failed \(500\)/);
      return true;
    },
  );
});

test('heal: a load that fails twice with a 404 throws the plain not-loaded message (v0.2.35)', async () => {
  await assert.rejects(
    () =>
      ensureChatModelReady(
        'qwen3:14b',
        () => {},
        fakeDeps({
          listLoaded: async () => [],
          loadModel: async () => {
            throw new Error('Ollama chat failed (404). Is Ollama running with model qwen3:14b?');
          },
          releaseImagePipeline: async () => {},
        }),
      ),
    (err) => {
      assert.match(err.message, /was not loaded/);
      assert.match(err.message, /reloading it now/);
      assert.doesNotMatch(err.message, /Ollama chat failed \(404\)/);
      return true;
    },
  );
});

test('residency and empty load use the same configured server as chat', async () => {
  const {realHealDeps} = await import('../../dist/main/ollama-heal.js');
  const original = globalThis.fetch;
  const host = process.env.OLLAMA_HOST;
  const calls = [];
  try {
    process.env.OLLAMA_HOST='127.0.0.1:12092';
    globalThis.fetch=async(url,opts)=>{
      calls.push(url);
      assert.equal(opts.redirect,'error');
      if (url.endsWith('/ps')) return Response.json({models:[{name:'fixture'}]});
      const body=JSON.parse(opts.body);
      assert.equal(body.model,'fixture');
      assert.deepEqual(body.messages,[]);
      assert.equal(body.stream,false);
      return Response.json({done:true});
    };
    assert.deepEqual(await realHealDeps.listLoaded(),['fixture']);
    await realHealDeps.loadModel('fixture');
    assert.deepEqual(calls,['http://127.0.0.1:12092/api/ps','http://127.0.0.1:12092/api/chat']);
  } finally {
    globalThis.fetch=original;
    if(host === undefined) delete process.env.OLLAMA_HOST;
    else process.env.OLLAMA_HOST=host;
  }
});
