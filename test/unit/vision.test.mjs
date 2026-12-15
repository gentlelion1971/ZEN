// Unit tests for the v0.2.16 vision-model resolution and registry
// fallback (src/main/vision-models.ts and src/main/ollama-registry.ts):
// pick the best ALREADY-INSTALLED vision model by its exact installed
// tag, and retry a failed pull against registry.ollama.com when the
// default registry is unreachable.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVisionTag, pickVisionModel, resolveVisionModel } from '../../dist/main/vision-models.js';
import {
  ALTERNATE_OLLAMA_REGISTRY,
  alternateRegistryTag,
  findInstalledTagName,
  isInstalledModelTag,
  shouldTryAlternateRegistry,
} from '../../dist/main/ollama-registry.js';

// The user's real situation on 2026-11-29: the manual pull of
// registry.ollama.com/library/qwen2.5vl:3b finished (3.2 GB), so the model
// is installed under that FULL name — not as the short qwen2.5vl:3b.
const USER_TAGS = ['qwen3:14b', 'registry.ollama.com/library/qwen2.5vl:3b', 'gemma4:e4b', 'qwen3:8b-q8_0'];

test('vision-models: parseVisionTag strips any registry host / namespace', () => {
  assert.deepEqual(parseVisionTag('registry.ollama.com/library/qwen2.5vl:3b'), { name: 'qwen2.5vl', tag: '3b' });
  assert.deepEqual(parseVisionTag('qwen2.5vl:3b'), { name: 'qwen2.5vl', tag: '3b' });
  assert.deepEqual(parseVisionTag('registry.ollama.ai/library/qwen2.5vl:3b'), { name: 'qwen2.5vl', tag: '3b' });
  assert.deepEqual(parseVisionTag('moondream'), { name: 'moondream', tag: 'latest' });
  assert.equal(parseVisionTag(''), null);
  assert.equal(parseVisionTag('   '), null);
});

test('vision-models: the user case — a .com-installed qwen2.5vl:3b is found by its exact tag', () => {
  assert.equal(resolveVisionModel(USER_TAGS), 'registry.ollama.com/library/qwen2.5vl:3b');
});

test('vision-models: the short name wins when both spellings are installed', () => {
  assert.equal(
    resolveVisionModel(['registry.ollama.com/library/qwen2.5vl:3b', 'qwen2.5vl:3b']),
    'qwen2.5vl:3b',
  );
  assert.equal(
    resolveVisionModel(['qwen2.5vl:3b', 'registry.ollama.com/library/qwen2.5vl:3b']),
    'qwen2.5vl:3b',
  );
});

test('vision-models: preference order across families', () => {
  // qwen3-vl:4b beats gemma4:e4b; gemma4:e4b beats gemma3:4b.
  assert.equal(resolveVisionModel(['gemma4:e4b', 'qwen3-vl:4b']), 'qwen3-vl:4b');
  assert.equal(resolveVisionModel(['gemma3:4b', 'gemma4:e4b']), 'gemma4:e4b');
  assert.equal(resolveVisionModel(['qwen3-vl:8b', 'qwen3-vl:2b']), 'qwen3-vl:2b');
  assert.equal(resolveVisionModel(['qwen3-vl:8b']), 'qwen3-vl:8b');
  // Small/older families only when nothing better is installed.
  assert.equal(resolveVisionModel(['moondream:latest']), 'moondream:latest');
  assert.equal(resolveVisionModel(['llava:7b']), 'llava:7b');
  assert.equal(resolveVisionModel(['llama3.2-vision:11b']), 'llama3.2-vision:11b');
  assert.equal(resolveVisionModel(['minicpm-v:8b']), 'minicpm-v:8b');
  assert.equal(resolveVisionModel(['moondream:latest', 'llava:7b']), 'moondream:latest');
  assert.equal(resolveVisionModel(['llava:7b', 'llama3.2-vision:11b']), 'llava:7b');
  // A registry-qualified gemma4:e4b is found too.
  assert.equal(resolveVisionModel(['registry.ollama.com/library/gemma4:e4b']), 'registry.ollama.com/library/gemma4:e4b');
});

test('vision-models: no vision model installed, or the wrong size, resolves to null', () => {
  assert.equal(resolveVisionModel([]), null);
  assert.equal(resolveVisionModel(['qwen3:8b-q8_0', 'qwen3:14b']), null);
  // qwen2.5vl:7b is deliberately NOT a fallback: ~5 GB does not fit next
  // to the chat model on a 12 GB card.
  assert.equal(resolveVisionModel(['qwen2.5vl:7b']), null);
  assert.equal(resolveVisionModel(['qwen2.5vl:32b']), null);
});

test('ollama-registry: alternateRegistryTag builds the .com name, never rewrites a full name', () => {
  assert.equal(ALTERNATE_OLLAMA_REGISTRY, 'registry.ollama.com');
  assert.equal(alternateRegistryTag('qwen2.5vl:3b'), 'registry.ollama.com/library/qwen2.5vl:3b');
  assert.equal(alternateRegistryTag('qwen3:8b-q8_0'), 'registry.ollama.com/library/qwen3:8b-q8_0');
  assert.equal(alternateRegistryTag('registry.ollama.com/library/qwen2.5vl:3b'), null);
  assert.equal(alternateRegistryTag('registry.ollama.ai/library/qwen2.5vl:3b'), null);
  assert.equal(alternateRegistryTag('user/custom-model:1b'), null);
  assert.equal(alternateRegistryTag(''), null);
  assert.equal(alternateRegistryTag('   '), null);
});

test('ollama-registry: the .ai dial timeout is a fallback case; 404, full disk and Ollama-down are not', () => {
  const timeout = new Error(
    'pull model manifest: Get "https://registry.ollama.ai/v2/library/qwen2.5vl/manifests/3b": dial tcp 104.18.17.170:443: i/o timeout',
  );
  assert.equal(shouldTryAlternateRegistry(timeout), true);
  assert.equal(shouldTryAlternateRegistry(new Error('read: connection reset by peer')), true);
  assert.equal(shouldTryAlternateRegistry(new Error('pull model manifest: not found (404)')), false);
  assert.equal(shouldTryAlternateRegistry(new Error('write /tmp/model: no space left on device (ENOSPC)')), false);
  assert.equal(shouldTryAlternateRegistry(new Error('fetch failed: connect ECONNREFUSED 127.0.0.1:11434')), false);
});

test('ollama-registry: isInstalledModelTag / findInstalledTagName see the .com-installed model', () => {
  assert.equal(isInstalledModelTag(USER_TAGS, 'qwen2.5vl:3b'), true);
  assert.equal(findInstalledTagName(USER_TAGS, 'qwen2.5vl:3b'), 'registry.ollama.com/library/qwen2.5vl:3b');
  assert.equal(findInstalledTagName(['qwen2.5vl:3b'], 'qwen2.5vl:3b'), 'qwen2.5vl:3b');
  assert.equal(findInstalledTagName(['qwen2.5vl:3b'], 'registry.ollama.com/library/qwen2.5vl:3b'), 'qwen2.5vl:3b');
  assert.equal(isInstalledModelTag(['qwen3:8b-q8_0'], 'qwen2.5vl:3b'), false);
  assert.equal(findInstalledTagName([], 'qwen2.5vl:3b'), null);
  // A bare name matches any tag of the family; a different tag does not.
  assert.equal(isInstalledModelTag(['qwen2.5vl:3b'], 'qwen2.5vl'), true);
  assert.equal(isInstalledModelTag(['qwen2.5vl:latest'], 'qwen2.5vl:3b'), false);
  assert.equal(isInstalledModelTag(['qwen2.5vl:30b'], 'qwen2.5vl:3b'), false);
});

// ---------------------------------------------------------------------------
// v0.2.16 hang hardening: the vision call must be bounded and every
// failure must surface as a plain-language error, never a silent hang.
// describePhoto is tested with a stubbed global fetch (node --test runs
// each file in its own process, so the stub cannot leak into other files).
// ---------------------------------------------------------------------------

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  describePhoto,
  describeVisionError,
  getInstalledVisionModel,
  isVisionRefusal,
  VISION_CHAT_TIMEOUT_MS,
  VISION_OCR_TIMEOUT_MS,
} from '../../dist/main/vision.js';

const COM_TAGS = ['registry.ollama.com/library/qwen2.5vl:3b', 'qwen3:14b'];

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function tagsResponse(names) {
  return jsonResponse(200, { models: names.map((name) => ({ name })) });
}

/** Run fn with global fetch replaced by handler, then restore it. */
async function withFetch(handler, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = prev;
  }
}

function writeTempPhoto() {
  const file = path.join(os.tmpdir(), `zen-vision-test-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
  fs.writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]));
  return file;
}

test('vision: the chat and OCR timeouts are bounded', () => {
  assert.equal(VISION_CHAT_TIMEOUT_MS, 300_000);
  assert.equal(VISION_OCR_TIMEOUT_MS, 150_000);
});

test('vision: describeVisionError turns a timeout into plain language', () => {
  const msg = describeVisionError(new DOMException('The operation timed out.', 'TimeoutError'));
  assert.match(msg, /took too long/);
  assert.match(msg, /Try taking the photo again/);
  assert.doesNotMatch(msg, /TimeoutError|timed out/);
  const aborted = describeVisionError(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
  assert.match(aborted, /took too long/);
});

test('vision: describeVisionError turns a missing model into plain language', () => {
  const msg = describeVisionError(new Error("model 'qwen2.5vl:3b' not found"), 404);
  assert.match(msg, /couldn't be loaded right now/);
  assert.doesNotMatch(msg, /404|qwen2\.5vl/);
  assert.match(describeVisionError(new Error("model 'x' not found")), /couldn't be loaded right now/);
});

test('vision: describeVisionError handles Ollama-down and generic failures', () => {
  assert.match(describeVisionError(new Error('fetch failed: connect ECONNREFUSED 127.0.0.1:11434')), /Ollama isn't running/);
  assert.match(describeVisionError(new Error('boom')), /couldn't look at the photo/);
  assert.doesNotMatch(describeVisionError(new Error('boom')), /boom/);
});

test('vision: describePhoto with a missing model fails promptly with plain language', async () => {
  const photo = writeTempPhoto();
  const started = Date.now();
  try {
    await withFetch(async (url) => {
      if (String(url).endsWith('/api/tags')) return tagsResponse(COM_TAGS);
      return jsonResponse(404, { error: "model 'registry.ollama.com/library/qwen2.5vl:3b' not found, try pulling it first" });
    }, async () => {
      await assert.rejects(
        () => describePhoto(photo, 'Describe this photo.'),
        (err) => {
          assert.match(err.message, /couldn't be loaded right now/);
          assert.doesNotMatch(err.message, /404|try pulling|registry\.ollama\.com/);
          return true;
        },
      );
    });
  } finally {
    fs.unlinkSync(photo);
  }
  assert.ok(Date.now() - started < 10_000, 'the missing-model path must settle promptly, not hang');
});

test('vision: describePhoto fetch timeout becomes a plain-language retry message', async () => {
  const photo = writeTempPhoto();
  try {
    await withFetch(async (url) => {
      if (String(url).endsWith('/api/tags')) return tagsResponse(COM_TAGS);
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }, async () => {
      await assert.rejects(
        () => describePhoto(photo, 'Describe this photo.'),
        (err) => {
          assert.match(err.message, /took too long/);
          assert.doesNotMatch(err.message, /TimeoutError|timed out/);
          return true;
        },
      );
    });
  } finally {
    fs.unlinkSync(photo);
  }
});

test('vision: describePhoto uses the resolved .com tag and OCR failure stays non-fatal', async () => {
  const photo = writeTempPhoto();
  try {
    const result = await withFetch(async (url) => {
      if (String(url).endsWith('/api/tags')) return tagsResponse(COM_TAGS);
      return jsonResponse(200, { message: { content: 'A red bicycle.' } });
    }, () => describePhoto(photo, 'Describe this photo.'));
    assert.equal(result.model, 'registry.ollama.com/library/qwen2.5vl:3b');
    assert.equal(result.description, 'A red bicycle.');
    // No OCR language data in the unit-test data dir, so OCR fails and
    // the description must still return with empty OCR text.
    assert.equal(result.ocrText, '');
  } finally {
    fs.unlinkSync(photo);
  }
});

// v0.2.24 — capability-aware vision pick + refusal detection.
// ---------------------------------------------------------------------------

test('vision: pickVisionModel skips a tag whose capabilities lack vision', () => {
  const caps = new Map([
    ['gemma4:e4b', ['completion']],
    ['qwen2.5vl:3b', ['completion', 'vision']],
  ]);
  assert.equal(pickVisionModel(['gemma4:e4b', 'qwen2.5vl:3b'], caps), 'qwen2.5vl:3b');
  // A vision-dead model alone means no usable vision model at all.
  assert.equal(pickVisionModel(['gemma4:e4b'], new Map([['gemma4:e4b', ['completion']]])), null);
  // Unknown capabilities (probe failed) are still trusted.
  assert.equal(pickVisionModel(['gemma4:e4b'], new Map()), 'gemma4:e4b');
  assert.equal(pickVisionModel(['gemma4:e4b'], new Map([['gemma4:e4b', null]])), 'gemma4:e4b');
  // A vision-capable gemma4 is still picked.
  assert.equal(
    pickVisionModel(['gemma4:e4b'], new Map([['gemma4:e4b', ['completion', 'vision']]])),
    'gemma4:e4b',
  );
});

test('vision: isVisionRefusal spots the "no photo" refusal, not a real description', () => {
  assert.equal(isVisionRefusal("I'm sorry, but you have not provided a photo."), true);
  assert.equal(isVisionRefusal('I cannot see the image.'), true);
  assert.equal(isVisionRefusal('No image was provided.'), true);
  assert.equal(isVisionRefusal(''), true);
  assert.equal(isVisionRefusal('   '), true);
  assert.equal(isVisionRefusal('A red bicycle.'), false);
  assert.equal(isVisionRefusal('The photo shows a handwritten note in Chinese: practice at 6pm.'), false);
});

/** Fetch stub that answers /api/tags, /api/show and /api/chat separately. */
function visionFetch({ tags, show, chat }) {
  let chatCalls = 0;
  const handler = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/api/tags')) return tagsResponse(tags);
    if (u.endsWith('/api/show')) {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const caps = show(body.model);
      if (caps === null) return jsonResponse(404, { error: 'model not found' });
      return jsonResponse(200, { capabilities: caps });
    }
    if (u.endsWith('/api/chat')) {
      chatCalls += 1;
      return jsonResponse(200, { message: { content: chat(chatCalls) } });
    }
    throw new Error(`unexpected fetch: ${u}`);
  };
  handler.chatCalls = () => chatCalls;
  return handler;
}

test('vision: a vision-dead gemma4 is skipped for a vision-capable qwen2.5vl', async () => {
  const handler = visionFetch({
    tags: ['gemma4:e4b', 'qwen2.5vl:3b'],
    show: (model) => (model === 'gemma4:e4b' ? ['completion'] : ['completion', 'vision']),
    chat: () => 'A red bicycle.',
  });
  const model = await withFetch(handler, () => getInstalledVisionModel());
  assert.equal(model, 'qwen2.5vl:3b');
});

test('vision: describePhoto retries once on a refusal, then falls back to OCR text only', async () => {
  const photo = writeTempPhoto();
  const handler = visionFetch({
    tags: ['gemma4:e4b'],
    // The capability probe fails here, so the model is trusted — and
    // then it refuses the photo on both attempts.
    show: () => null,
    chat: () => "I'm sorry, but you have not provided a photo.",
  });
  try {
    const result = await withFetch(handler, () => describePhoto(photo, 'Describe this photo.'));
    assert.equal(handler.chatCalls(), 2, 'the photo must be sent twice (first attempt + one retry)');
    assert.equal(result.visionRefused, true);
    assert.equal(result.description, '');
    assert.doesNotMatch(result.description, /not provided a photo/);
    assert.equal(result.ocrText, '');
  } finally {
    fs.unlinkSync(photo);
  }
});

test('vision: a refusal followed by a real description returns the description', async () => {
  const photo = writeTempPhoto();
  const handler = visionFetch({
    tags: ['gemma4:e4b'],
    show: () => null,
    chat: (n) => (n === 1 ? "I'm sorry, but you have not provided a photo." : 'A red bicycle.'),
  });
  try {
    const result = await withFetch(handler, () => describePhoto(photo, 'Describe this photo.'));
    assert.equal(handler.chatCalls(), 2);
    assert.equal(result.visionRefused, false);
    assert.equal(result.description, 'A red bicycle.');
  } finally {
    fs.unlinkSync(photo);
  }
});

test('vision: a vision-dead-only install reports the camera model as not ready', async () => {
  const photo = writeTempPhoto();
  const handler = visionFetch({
    tags: ['gemma4:e4b'],
    show: () => ['completion'],
    chat: () => 'A red bicycle.',
  });
  try {
    const model = await withFetch(handler, () => getInstalledVisionModel());
    assert.equal(model, null);
    await assert.rejects(
      () => withFetch(handler, () => describePhoto(photo, 'Describe this photo.')),
      (err) => {
        assert.match(err.message, /not installed yet/);
        return true;
      },
    );
  } finally {
    fs.unlinkSync(photo);
  }
});

test('vision: structured transcription preserves short printed text and rejects incomplete JSON',async()=>{
  const bytes=Buffer.from('fixture photo');
  for(const [body,expected] of [
    [{done:true,message:{content:JSON.stringify({lines:['42']})}},'42'],
    [{done:true,message:{content:JSON.stringify({lines:['No image available']})}},'No image available'],
    [{done:true,message:{content:'{"lines":['}},''],
    [{done:false,message:{content:JSON.stringify({lines:['partial']})}},''],
    [{done:true,done_reason:'length',message:{content:JSON.stringify({lines:['partial']})}},''],
  ]){
    let calls=0;
    const result=await withFetch(async(_url,init)=>{
      calls++;
      const request=JSON.parse(init.body);
      assert.equal(request.messages[0].images[0],bytes.toString('base64'));
      return jsonResponse(200,body);
    },()=>describePhoto('fixture.jpg','Transcribe this photo.',{bytes,transcription:true,verifiedModel:'fixture-vision'}));
    assert.equal(result.description,expected);
    assert.equal(result.visionRefused,!expected);
    assert.equal(calls,1);
  }
});
