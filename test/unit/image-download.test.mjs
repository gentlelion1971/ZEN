// Unit tests for the v0.2.31 Part D picture-model download self-check
// (src/main/image-model.ts): Hugging Face reachability, Range resume,
// stall timeout, truncated-file detection, and resumed progress.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  IMAGE_MODEL_FILES,
  checkHuggingFaceReachable,
  downloadImageModelFile,
  downloadImageModelFiles,
  ensureImageModelPreprocessorMirror,
  imageModelReady,
  isPreprocessorFileComplete,
  missingImageModelFiles,
  recordExpectedSize,
} from '../../dist/main/image-model.js';

function makeTempDir(prefix = 'zen-image-dl-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(dir, rel, content) {
  const full = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

/** Minimal fake fetch Response: a web ReadableStream body, a
 *  content-length header, and (for the stall test) a body that errors
 *  when the passed AbortSignal aborts — the way a real fetch behaves. */
function fakeResponse({ status = 200, contentLength = 0, chunks = [], signal = null, onRequest = null, neverClose = false, contentEncoding = null }) {
  if (onRequest) onRequest();
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => name.toLowerCase() === 'content-length' ? String(contentLength) : name.toLowerCase() === 'content-encoding' ? contentEncoding : null },
    body: new ReadableStream({
      start(c) {
        if (signal) {
          signal.addEventListener('abort', () => {
            try {
              c.error(signal.reason ?? new Error('aborted'));
            } catch {
              // Stream already closed.
            }
          });
        }
        for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
        // A stalled stream (neverClose) stays open with no data until
        // the abort fires — closing it here would end the download.
        if (!neverClose) c.close();
      },
    }),
  };
}

test('checkHuggingFaceReachable: a 2xx answer means reachable; it probes Hugging Face, not Ollama', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push(String(url));
    return fakeResponse({ status: 206, contentLength: 1, chunks: ['{'] });
  };
  const check = await checkHuggingFaceReachable(fetchImpl);
  assert.equal(check.reachable, true);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /huggingface\.co/);
  assert.doesNotMatch(seen[0], /ollama/);
  assert.match(seen[0], /sd-legacy\/stable-diffusion-v1-5/);
});

test('checkHuggingFaceReachable: a network failure is unreachable, in plain language with no URL or IP', async () => {
  const fetchImpl = async () => {
    throw new Error('fetch failed (dial tcp 104.18.16.170:443: i/o timeout)');
  };
  const check = await checkHuggingFaceReachable(fetchImpl);
  assert.equal(check.reachable, false);
  assert.match(check.detail, /could not reach the picture download site/i);
  assert.doesNotMatch(check.detail, /huggingface|104\.18|dial tcp|fetch failed/i);
});

test('checkHuggingFaceReachable: 404 means the model files are not available; 500 is an error, not reachable', async () => {
  const notFound = await checkHuggingFaceReachable(async () => fakeResponse({ status: 404, contentLength: 0 }));
  assert.equal(notFound.reachable, false);
  assert.match(notFound.detail, /not available/i);
  const serverError = await checkHuggingFaceReachable(async () => fakeResponse({ status: 500, contentLength: 0 }));
  assert.equal(serverError.reachable, false);
  assert.match(serverError.detail, /HTTP 500/);
});

const SMALL_FILE = 'unet/diffusion_pytorch_model.safetensors';
const FULL_CONTENT = '0123456789ABCDEF';

test('downloadImageModelFile: resumes a partial .part with a Range request instead of restarting', async () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, `${SMALL_FILE}.part`, FULL_CONTENT.slice(0, 10));
    const seenHeaders = [];
    const fetchImpl = async (url, opts) => {
      seenHeaders.push(opts?.headers ?? {});
      return fakeResponse({ status: 206, contentLength: 6, chunks: [FULL_CONTENT.slice(10)] });
    };
    const progress = [];
    await downloadImageModelFile(SMALL_FILE, dir, (done, total) => progress.push([done, total]), fetchImpl);
    assert.equal(seenHeaders[0].Range, 'bytes=10-');
    assert.equal(fs.readFileSync(path.join(dir, ...SMALL_FILE.split('/')), 'utf8'), FULL_CONTENT);
    assert.equal(fs.existsSync(path.join(dir, `${SMALL_FILE}.part`)), false);
    // The resumed bytes are reported at once (10 of 16), then the rest.
    assert.deepEqual(progress[0], [10, 16]);
    assert.deepEqual(progress[progress.length - 1], [16, 16]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadImageModelFile: a server that ignores Range (200) restarts the file from zero', async () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, `${SMALL_FILE}.part`, 'STALE-PARTIAL');
    const fetchImpl = async () => fakeResponse({ status: 200, contentLength: 16, chunks: [FULL_CONTENT] });
    await downloadImageModelFile(SMALL_FILE, dir, () => {}, fetchImpl);
    assert.equal(fs.readFileSync(path.join(dir, ...SMALL_FILE.split('/')), 'utf8'), FULL_CONTENT);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadImageModelFile: a 416 Range rejection restarts the file from zero', async () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, `${SMALL_FILE}.part`, 'STALE-PARTIAL');
    let calls = 0;
    const fetchImpl = async (url, opts) => {
      calls += 1;
      if (calls === 1) {
        assert.equal(opts?.headers?.Range, 'bytes=13-');
        return fakeResponse({ status: 416, contentLength: 0 });
      }
      assert.equal(opts?.headers?.Range, undefined);
      return fakeResponse({ status: 200, contentLength: 16, chunks: [FULL_CONTENT] });
    };
    await downloadImageModelFile(SMALL_FILE, dir, () => {}, fetchImpl);
    assert.equal(calls, 2);
    assert.equal(fs.readFileSync(path.join(dir, ...SMALL_FILE.split('/')), 'utf8'), FULL_CONTENT);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadImageModelFile: a stalled connection fails fast instead of hanging forever', async () => {
  const dir = makeTempDir();
  try {
    const fetchImpl = async (url, opts) =>
      fakeResponse({ status: 200, contentLength: 16, chunks: [], signal: opts?.signal ?? null, neverClose: true });
    const started = Date.now();
    await assert.rejects(
      downloadImageModelFile(SMALL_FILE, dir, () => {}, fetchImpl, { stallTimeoutMs: 200 }),
      /timed out/i,
    );
    assert.ok(Date.now() - started < 5000, `stall took ${Date.now() - started}ms`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadImageModelFile: a truncated download is an error, never a file that looks complete', async () => {
  const dir = makeTempDir();
  try {
    const fetchImpl = async () => fakeResponse({ status: 200, contentLength: 16, chunks: ['0123456789'] });
    await assert.rejects(downloadImageModelFile(SMALL_FILE, dir, () => {}, fetchImpl), /incomplete/);
    assert.equal(fs.existsSync(path.join(dir, ...SMALL_FILE.split('/'))), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadImageModelFiles: a resumed file reports its real overall progress at once', async () => {
  const dir = makeTempDir();
  try {
    // Every file present except the unet weights — with a 1 MB .part.
    for (const f of IMAGE_MODEL_FILES) {
      if (f.path === SMALL_FILE) continue;
      writeFile(dir, f.path, 'x');
    }
    writeFile(dir, `${SMALL_FILE}.part`, Buffer.alloc(1024 * 1024));
    const unetSize = IMAGE_MODEL_FILES.find((f) => f.path === SMALL_FILE).sizeBytes;
    const fetchImpl = async (url, opts) => {
      assert.equal(opts?.headers?.Range, `bytes=${1024 * 1024}-`);
      // The body delivers almost nothing, so the size check fails —
      // the progress events before the failure are what this test reads.
      return fakeResponse({ status: 206, contentLength: unetSize - 1024 * 1024, chunks: ['x'] });
    };
    const progress = [];
    await assert.rejects(
      downloadImageModelFiles((p) => progress.push(p), fetchImpl, dir),
      /incomplete/,
    );
    const unetEvents = progress.filter((p) => p.detail.startsWith('unet/'));
    assert.ok(unetEvents.length > 0, 'no unet progress event');
    // The first unet event already counts the resumed 1 MB on top of
    // the files already present (~19% overall), never 0%.
    assert.ok(unetEvents[0].progress !== null && unetEvents[0].progress > 0.15, `first unet progress was ${unetEvents[0].progress}`);
    assert.match(unetEvents[0].detail, /unet\/diffusion_pytorch_model\.safetensors: 1\.0 MB of/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v0.2.32 — the user's 17:47 EST curl evidence: every one of the 12
// model files was already 99.9% on disk (the app's downloader had done
// the work and stalled on the final ~1 KB), yet the app kept saying
// "not downloaded yet". A destination file that is short of its
// recorded expected size must count as incomplete AND resume from
// where it stopped — not be reported ready, and not restart from zero.
// ---------------------------------------------------------------------------

test('downloadImageModelFile: a truncated DESTINATION file resumes via Range (v0.2.32)', async () => {
  const dir = makeTempDir();
  try {
    // The user's case in miniature: 10 of 16 bytes already in the
    // destination file, the server-reported total recorded at 16.
    writeFile(dir, SMALL_FILE, FULL_CONTENT.slice(0, 10));
    recordExpectedSize(dir, SMALL_FILE, FULL_CONTENT.length);
    const seenHeaders = [];
    const fetchImpl = async (url, opts) => {
      seenHeaders.push(opts?.headers ?? {});
      return fakeResponse({ status: 206, contentLength: 6, chunks: [FULL_CONTENT.slice(10)] });
    };
    const progress = [];
    await downloadImageModelFile(SMALL_FILE, dir, (done, total) => progress.push([done, total]), fetchImpl);
    assert.equal(seenHeaders[0].Range, 'bytes=10-');
    assert.equal(fs.readFileSync(path.join(dir, ...SMALL_FILE.split('/')), 'utf8'), FULL_CONTENT);
    assert.deepEqual(progress[0], [10, 16]);
    assert.deepEqual(progress[progress.length - 1], [16, 16]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('imageModelReady: a destination 1 KB short of its recorded size is incomplete until topped up (v0.2.32)', () => {
  const dir = makeTempDir();
  try {
    // All 12 files present at their full recorded size: ready. The
    // files are sparse (created by truncate, no bytes written) — the
    // check is about size, not content.
    for (const f of IMAGE_MODEL_FILES) {
      const full = path.join(dir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, '');
      fs.truncateSync(full, f.sizeBytes);
      recordExpectedSize(dir, f.path, f.sizeBytes);
    }
    assert.equal(imageModelReady(dir), true);
    assert.deepEqual(missingImageModelFiles(dir), []);
    // Shave 1 KB off the unet file — the user's exact stall — and it
    // counts as missing, not ready.
    const unet = 'unet/diffusion_pytorch_model.safetensors';
    const unetPath = path.join(dir, ...unet.split('/'));
    fs.truncateSync(unetPath, IMAGE_MODEL_FILES.find((f) => f.path === unet).sizeBytes - 1024);
    assert.equal(imageModelReady(dir), false);
    assert.ok(missingImageModelFiles(dir).includes(unet));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('imageModelReady: a root-only preprocessor_config.json counts as ready (v0.2.34)', () => {
  const dir = makeTempDir();
  try {
    // The user's exact post-move state: the 12 files complete, the
    // settings file ONLY at the model root (the 404-byte file he was
    // given to place by hand — the cat drew with it on 2026-11-29).
    // v0.2.33 judged this "not ready" (subfolder file only) and the
    // app sat at "still downloading" although the model would load.
    for (const f of IMAGE_MODEL_FILES) {
      if (f.path === 'feature_extractor/preprocessor_config.json') continue;
      const full = path.join(dir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, '');
      fs.truncateSync(full, f.sizeBytes);
      recordExpectedSize(dir, f.path, f.sizeBytes);
    }
    writeFile(dir, 'preprocessor_config.json', '{"image_mean":[0.48145466,0.4578275,0.40821073]}');
    assert.equal(isPreprocessorFileComplete(dir, {}), true);
    assert.equal(imageModelReady(dir), true);
    assert.deepEqual(missingImageModelFiles(dir), []);
    // And the mirror makes both locations present, so every later
    // check passes either way.
    assert.equal(ensureImageModelPreprocessorMirror(dir), true);
    assert.ok(fs.existsSync(path.join(dir, 'feature_extractor', 'preprocessor_config.json')));
    assert.equal(imageModelReady(dir), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('imageModelReady: with neither preprocessor copy the model is not ready (v0.2.34)', () => {
  const dir = makeTempDir();
  try {
    for (const f of IMAGE_MODEL_FILES) {
      if (f.path === 'feature_extractor/preprocessor_config.json') continue;
      const full = path.join(dir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, '');
      fs.truncateSync(full, f.sizeBytes);
      recordExpectedSize(dir, f.path, f.sizeBytes);
    }
    assert.equal(isPreprocessorFileComplete(dir, {}), false);
    assert.equal(imageModelReady(dir), false);
    assert.deepEqual(missingImageModelFiles(dir), ['feature_extractor/preprocessor_config.json']);
    assert.equal(ensureImageModelPreprocessorMirror(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureImageModelPreprocessorMirror: subfolder-only mirrors to the root (v0.2.33, kept)', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'feature_extractor/preprocessor_config.json', '{"size":224}');
    assert.equal(ensureImageModelPreprocessorMirror(dir), true);
    assert.equal(fs.readFileSync(path.join(dir, 'preprocessor_config.json'), 'utf8'), '{"size":224}');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('downloadImageModelFile: gzip content-length never rejects a complete small file', async () => {
  const dir = makeTempDir();
  const body = '{"a":1}'.repeat(100); // decompressed bytes fetch yields
  let calls = 0;
  const fetchImpl = async () => { calls++; return fakeResponse({ contentLength: 50, contentEncoding: 'gzip', chunks: [body] }); };
  await downloadImageModelFile('model_index.json', dir, () => {}, fetchImpl);
  assert.equal(fs.readFileSync(path.join(dir, 'model_index.json'), 'utf8'), body);
  // Second run: recorded actual size proves completeness, no re-download.
  await downloadImageModelFile('model_index.json', dir, () => {}, fetchImpl);
  assert.equal(calls, 1);
});
