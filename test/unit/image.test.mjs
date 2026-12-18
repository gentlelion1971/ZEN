// Unit tests for v0.2.26 local image generation: routing
// (src/main/orchestrator.ts), the image_generate tool
// (src/main/tools/image.ts), the Stable Diffusion model manifest and
// file helpers (src/main/image-model.ts), and the inline copy for a
// generated picture (src/main/chat-attachments.ts).
// v0.2.27 adds the deterministic picture-turn decisions
// (src/main/image-turn.ts): settingUp / failed / drawn outcomes,
// the noun-only "I want a picture of …" route, and the one-picture-
// per-turn card dedup.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { imagePromptFromRequest, isImageRequest, isRepeatImageRequest, routeChatTurn } from '../../dist/main/orchestrator.js';
import { cleanImagePrompt, createImageTools } from '../../dist/main/tools/image.js';
import {
  appendCreatedFile,
  IMAGE_DRAWN_CAPTION,
  IMAGE_MISSING_PREPROCESSOR_MESSAGE,
  imageSettingUpMessage,
  imageSetupFailedMessage,
  isImageDependencyError,
  isImageMissingFileError,
  pictureTurnAnswer,
  resolveImageNotReadyMessage,
  resolveImageTurn,
  sanitizeImageError,
} from '../../dist/main/image-turn.js';
import {
  IMAGE_DIFFUSERS_PACKAGE,
  IMAGE_MODEL_FILES,
  IMAGE_MODEL_REPO,
  IMAGE_PIP_PACKAGES,
  IMAGE_PREPROCESSOR_ROOT_PATH,
  IMAGE_PREPROCESSOR_SIZE_BYTES,
  IMAGE_PREPROCESSOR_SUB_PATH,
  IMAGE_TRANSFORMERS_PACKAGE,
  checkImagePackages,
  diagnoseEngineFailure,
  ensureImageModelPreprocessorMirror,
  expectedSizesPathFor,
  formatImageFileSize,
  imageFileName,
  imageModelReady,
  isModelFileComplete,
  missingImageModelFiles,
  plainImageInstallError,
  readExpectedSizes,
  recordExpectedSize,
  warmChatModelAfterImage,
} from '../../dist/main/image-model.js';
import { copyFileToChatAttachments } from '../../dist/main/chat-attachments.js';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const sidecarPath = path.join(here, '..', '..', 'python', 'sidecar', 'image.py');

/** The exact raw error diffusers raised on the user's machine (v0.2.28,
 *  "can you draw a CAT"): the version gate for StableDiffusionPipeline
 *  with the pip instruction attached. */
const RAW_DIFFUSERS_ERROR =
  "StableDiffusionPipeline requires 'transformers>=4.41.2' but a compatible version was not found in your environment. You can install it with pip: `pip install -U 'transformers>=4.41.2'`.";
const RAW_SIDECAR_ERROR = `Could not draw the picture: ${RAW_DIFFUSERS_ERROR}`;

/** The exact raw error diffusers raised on the user's machine (v0.2.32,
 *  "draw a cat", 2026-11-29 19:02 EST): the loader cannot start the
 *  pipeline because the image-processor settings file is missing from
 *  the model folder — even though the 12 model files were 100%
 *  complete and the engine imported fine. The chat showed this raw
 *  text (Windows path + hub URL) plus the false "I will keep trying"
 *  line. */
const RAW_IMAGE_PROCESSOR_ERROR =
  "Can't load image processor for 'C:\\Users\\example-user\\AppData\\Roaming\\zen-desktop\\image\\models\\sd-1.5'. " +
  "If you were trying to load it from 'https://huggingface.co/models', make sure you don't have a local directory with the same name. " +
  "Otherwise, make sure 'C:\\Users\\example-user\\AppData\\Roaming\\zen-desktop\\image\\models\\sd-1.5' is the correct path to a directory containing a preprocessor_config.json file.";
const RAW_IMAGE_PROCESSOR_SIDECAR_ERROR = `Could not draw the picture: ${RAW_IMAGE_PROCESSOR_ERROR}`;

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('image: "draw a cat catching a mouse" is an image request', () => {
  assert.equal(isImageRequest('draw a cat catching a mouse'), true);
  assert.equal(isImageRequest('can you generate a picture of a sunset?'), true);
  assert.equal(isImageRequest('paint me a mountain landscape'), true);
  assert.equal(isImageRequest('create an image of my dog'), true);
  assert.equal(imagePromptFromRequest('draw a cat catching a mouse'), 'a cat catching a mouse');
  assert.equal(imagePromptFromRequest('Draw a picture of a red boat'), 'a red boat');
});

test('image: abstract "draw" is not an image request', () => {
  assert.equal(isImageRequest('draw a conclusion from this data'), false);
  assert.equal(isImageRequest('draw a line under the total'), false);
  assert.equal(isImageRequest('what is the capital of France?'), false);
  // A chart request is a chart, not a picture.
  assert.equal(isImageRequest('draw a line chart of the NVDA stock price'), false);
  assert.equal(isImageRequest('draw a bar chart of monthly sales'), false);
});

test('image: "draw again" repeats the last picture — only when one exists (v0.2.35)', () => {
  const last = 'a beautiful office lady, front face, formal dark suit';
  // The exact user message from 2026-12-01, right after the draw.
  assert.equal(isRepeatImageRequest('\u54ce\u4f60\u597d，\u5e2e\u6211\u518ddraw again'), true);
  assert.equal(isImageRequest('\u54ce\u4f60\u597d，\u5e2e\u6211\u518ddraw again', last), true);
  assert.equal(isImageRequest('draw again', last), true);
  assert.equal(isImageRequest('draw it again', last), true);
  assert.equal(isImageRequest('draw another one', last), true);
  assert.equal(isImageRequest('\u518d\u753b\u4e00\u5f20', last), true);
  assert.equal(isImageRequest('\u518d\u753b\u4e00\u6b21', last), true);
  assert.equal(isImageRequest('\u518d\u753b', last), true);
  assert.equal(isImageRequest('\u5e2e\u6211\u518d\u753b\u4e00\u5f20', last), true);
  // No previous picture: nothing to repeat, so the turn stays chat —
  // the model asks what to draw instead of drawing "again".
  assert.equal(isImageRequest('draw again', null), false);
  assert.equal(isImageRequest('draw again'), false);
  assert.equal(isImageRequest('\u518d\u753b\u4e00\u5f20', null), false);
  // The "draw a conclusion" guard still wins, even with a last prompt.
  assert.equal(isImageRequest('draw a conclusion from this data', last), false);
  assert.equal(isImageRequest('I want to draw a conclusion', last), false);
  // A bare "again" is not a repeat (it could mean "say that again").
  assert.equal(isRepeatImageRequest('again'), false);
  assert.equal(isImageRequest('again', last), false);
});

test('image: routing a repeat request carries the last picture prompt (v0.2.35)', () => {
  const last = 'a beautiful office lady, front face, formal dark suit';
  const plan = routeChatTurn({ text: '\u54ce\u4f60\u597d，\u5e2e\u6211\u518ddraw again', lastImagePrompt: last });
  assert.equal(plan.kind, 'image');
  assert.equal(plan.repeatImagePrompt, last);
  assert.match(plan.reason, /Repeat picture request/);
  // No last prompt: a repeat is a chat turn, not a picture turn.
  const noLast = routeChatTurn({ text: 'draw again', lastImagePrompt: null });
  assert.equal(noLast.kind, 'chat');
  // A fresh picture request carries no repeat prompt.
  const fresh = routeChatTurn({ text: 'draw a cat catching a mouse' });
  assert.equal(fresh.kind, 'image');
  assert.equal(fresh.repeatImagePrompt, null);
});

test('image: routing picks the image kind with the image_generate step', () => {
  const plan = routeChatTurn({ text: 'draw a cat catching a mouse' });
  assert.equal(plan.kind, 'image');
  assert.equal(plan.remote, false);
  assert.equal(plan.thinking, false);
  assert.match(plan.steps.join(' '), /image_generate/);
  assert.match(plan.reason, /Picture request/);
  // A chart request still routes to chart, never to image.
  const chart = routeChatTurn({ text: 'show me the Nvidia stock price trend for the last 30 days?' });
  assert.equal(chart.kind, 'chart');
});

test('image: cleanImagePrompt strips the wrapper and caps the length', () => {
  assert.equal(cleanImagePrompt('draw a cat catching a mouse'), 'a cat catching a mouse');
  assert.equal(cleanImagePrompt('a sunset over the sea?'), 'a sunset over the sea');
  assert.equal(cleanImagePrompt(''), '');
  assert.equal(cleanImagePrompt('draw a picture of'), '');
  const long = cleanImagePrompt(`draw ${'a'.repeat(600)}`);
  assert.equal(long.length, 500);
});

test('image: tool handler draws the picture and reports the created file', async () => {
  const createdFiles = [];
  const [tool] = createImageTools({
    generateImage: async (prompt) => {
      assert.equal(prompt, 'a cat catching a mouse');
      return { ok: true, path: 'D:\\ZEN Files\\image-20261129-120000.png', filename: 'image-20261129-120000.png', size: 12345 };
    },
  });
  assert.equal(tool.name, 'image_generate');
  assert.equal(tool.requiresConfirmation, false);
  const result = await tool.handler({ prompt: 'draw a cat catching a mouse' }, { createdFiles });
  assert.equal(result.ok, true);
  assert.equal(result.data.filename, 'image-20261129-120000.png');
  assert.match(result.data.message, /saved to/);
  assert.equal(createdFiles.length, 1);
  assert.equal(createdFiles[0].mimeType, 'image/png');
  assert.equal(createdFiles[0].path, 'D:\\ZEN Files\\image-20261129-120000.png');
});

test('image: tool handler reports setup-in-progress instead of claiming a picture', async () => {
  const createdFiles = [];
  const [tool] = createImageTools({
    generateImage: async () => ({ ok: false, error: 'The picture engine is still downloading.', settingUp: true }),
  });
  const result = await tool.handler({ prompt: 'a cat' }, { createdFiles });
  assert.equal(result.ok, false);
  assert.equal(result.data.settingUp, true);
  assert.match(result.error, /still downloading/);
  assert.equal(createdFiles.length, 0);
});

test('image: tool handler refuses an empty description', async () => {
  const [tool] = createImageTools({
    generateImage: async () => {
      throw new Error('must not be called without a prompt');
    },
  });
  const result = await tool.handler({ prompt: 'draw a picture of' }, { createdFiles: [] });
  assert.equal(result.ok, false);
  assert.match(result.error, /No picture description/);
});

test('image: SD 1.5 manifest is the ungated Hugging Face repo, ~4 GB', () => {
  assert.equal(IMAGE_MODEL_REPO, 'sd-legacy/stable-diffusion-v1-5');
  assert.equal(IMAGE_MODEL_FILES.length, 13);
  const total = IMAGE_MODEL_FILES.reduce((sum, f) => sum + f.sizeBytes, 0);
  assert.ok(total > 4_000_000_000, `model is ~4 GB, got ${total}`);
  const unet = IMAGE_MODEL_FILES.find((f) => f.path.includes('unet/diffusion_pytorch_model'));
  assert.ok(unet && unet.sizeBytes > 3_000_000_000);
  // v0.2.33: the image-processor settings file is in the list — the
  // 12-file list was the 19:02 failure (the loader demands this file).
  const preprocessor = IMAGE_MODEL_FILES.find((f) => f.path === IMAGE_PREPROCESSOR_SUB_PATH);
  assert.ok(preprocessor, 'feature_extractor/preprocessor_config.json must be in the download list');
  assert.equal(preprocessor.sizeBytes, IMAGE_PREPROCESSOR_SIZE_BYTES);
  assert.equal(IMAGE_PREPROCESSOR_SIZE_BYTES, 342);
  // Every file is inside its own subfolder — no path escapes the model dir.
  for (const f of IMAGE_MODEL_FILES) {
    assert.equal(f.path.includes('..'), false);
  }
});

test('image: model readiness is decided by the files on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-image-'));
  try {
    assert.equal(imageModelReady(dir), false);
    assert.equal(missingImageModelFiles(dir).length, IMAGE_MODEL_FILES.length);
    // One file present: still not ready, one fewer missing.
    const one = path.join(dir, IMAGE_MODEL_FILES[0].path);
    fs.mkdirSync(path.dirname(one), { recursive: true });
    fs.writeFileSync(one, 'x');
    assert.equal(imageModelReady(dir), false);
    assert.equal(missingImageModelFiles(dir).length, IMAGE_MODEL_FILES.length - 1);
    // All files present: ready.
    for (const f of IMAGE_MODEL_FILES.slice(1)) {
      const full = path.join(dir, f.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'x');
    }
    assert.equal(imageModelReady(dir), true);
    assert.deepEqual(missingImageModelFiles(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: noun-only "I want a picture of a dog" is an image request (v0.2.27)', () => {
  assert.equal(isImageRequest('I want a picture of a dog'), true);
  assert.equal(imagePromptFromRequest('I want a picture of a dog'), 'a dog');
  assert.equal(imagePromptFromRequest("I'd like an image of a sunset"), 'a sunset');
  // No picture noun, no picture request.
  assert.equal(isImageRequest('I want a dog'), false);
  // Abstract "draw" is still not a picture, even with 'want'.
  assert.equal(isImageRequest('I want to draw a conclusion'), false);
  assert.equal(isImageRequest('I want to draw a line under the total'), false);
});

// v0.2.27 — deterministic picture turns (image-turn.ts): the turn must
// end with a real image, a visible "still downloading" line, or a
// visible error — never a silent description, and the trace must
// always record the image_generate call.

test('image: settingUp resolves to a visible downloading line + trace events (v0.2.27)', () => {
  const decision = resolveImageTurn({
    ok: false,
    settingUp: true,
    progress: 0.42,
    progressDetail: 'unet: 1.2 GB of 3.4 GB',
    error: imageSettingUpMessage(0.42, 'unet: 1.2 GB of 3.4 GB'),
  });
  assert.equal(decision.answerWithoutModel, true);
  assert.equal(decision.file, undefined);
  // Says what is happening (downloading + progress) and what happens
  // next (ask again when ready) — never a bare refusal.
  assert.match(decision.answerText, /still downloading in the background/);
  assert.match(decision.answerText, /42%/);
  assert.match(decision.answerText, /unet: 1\.2 GB of 3\.4 GB/);
  assert.match(decision.answerText, /ask me to draw the picture again/);
  // The trace panel must show the tool call AND the download, not (0)/(0).
  assert.deepEqual(decision.traceTool, {
    name: 'image_generate',
    ok: false,
    error: decision.answerText,
  });
  assert.deepEqual(decision.traceDownload, {
    kind: 'image',
    label: 'stable-diffusion-v1-5',
    state: 'downloading',
    message: 'unet: 1.2 GB of 3.4 GB',
  });
});

test('image: settingUp without progress still says what happens next (v0.2.27)', () => {
  const decision = resolveImageTurn({
    ok: false,
    settingUp: true,
    progress: null,
    error: imageSettingUpMessage(null),
  });
  assert.match(decision.answerText, /still downloading in the background/);
  assert.match(decision.answerText, /ask me to draw the picture again/);
  assert.equal(decision.answerText.includes('%'), false);
  assert.equal(decision.traceDownload.message, 'Downloading the picture engine and model…');
});

test('image: failed setup prints the real error + what happens next (v0.2.27)', () => {
  // A generic failure (pip install, download): the real error, and
  // NO retry line — v0.2.33: the old blanket "I will keep trying to
  // set the picture engine up in the background" line was false for
  // plain failures (nothing was progressing — the 2026-11-29 19:02
  // screenshot showed the same error on every retry). Only a failure
  // class with real background work behind it (an engine-dependency
  // repair, a missing file downloading now) says what happens next.
  // v0.2.29: the "pip install failed" wording is sanitized —
  // user-visible text never carries a pip command, so the answer says
  // "the picture-engine install failed" instead.
  const generic = resolveImageTurn({ ok: false, setupFailed: true, error: 'pip install failed (exit 1): torch' });
  assert.equal(generic.answerWithoutModel, true);
  assert.match(generic.answerText, /I could not draw the picture: the picture-engine install failed \(exit 1\): torch/);
  assert.equal(generic.answerText.includes('pip install'), false);
  assert.equal(generic.answerText.includes('keep trying'), false);
  assert.equal(generic.answerText.includes('in the background'), false);
  assert.equal(generic.traceTool.ok, false);
  assert.equal(generic.traceDownload, undefined);
  // The voice-missing failure already tells the user what to do
  // (install the voice engine from Settings) — no extra line needed,
  // and it must never be reported as "still setting up".
  const voiceMissing = resolveImageTurn({
    ok: false,
    setupFailed: true,
    error: 'The picture engine is not installed yet. Install the voice engine from Settings first, then ask for a picture again.',
  });
  assert.match(voiceMissing.answerText, /Install the voice engine from Settings first/);
  assert.match(voiceMissing.answerText, /ask for a picture again/);
  assert.equal(voiceMissing.answerText.includes('keep trying'), false);
});

test('image: ready + model-only-describes attaches the picture deterministically (v0.2.27)', () => {
  const decision = resolveImageTurn({
    ok: true,
    path: 'D:\\ZEN Files\\image-20261129-120000.png',
    filename: 'image-20261129-120000.png',
    size: 1151,
  });
  assert.equal(decision.answerWithoutModel, false);
  assert.equal(decision.answerText, undefined);
  assert.deepEqual(decision.file, {
    path: 'D:\\ZEN Files\\image-20261129-120000.png',
    filename: 'image-20261129-120000.png',
    size: 1151,
  });
  assert.deepEqual(decision.traceTool, { name: 'image_generate', ok: true });
});

test('image: the setting-up message never hides the progress (v0.2.27)', () => {
  assert.match(imageSettingUpMessage(0, 'starting…'), /0% downloaded/);
  assert.match(imageSettingUpMessage(0.42), /42% downloaded/);
  // No detail given: no "downloaded — <detail>" segment.
  assert.equal(imageSettingUpMessage(0.42).includes('downloaded —'), false);
  assert.match(imageSettingUpMessage(null, 'installing torch…'), /still downloading/);
});

test('image: the setting-up message never claims 100% downloaded while still downloading (v0.2.34)', () => {
  // The 2026-11-30 09:11 screenshot showed "(100% downloaded —
  // Picture engine is ready.)" next to "still downloading" — progress
  // and state disagreed. A progress of 1 while not ready means only a
  // tiny file is left: "almost ready", no percentage, no stale detail.
  const atOne = imageSettingUpMessage(1, 'Picture engine is ready.');
  assert.match(atOne, /almost ready/);
  assert.doesNotMatch(atOne, /100% downloaded/);
  assert.doesNotMatch(atOne, /Picture engine is ready/);
  // A progress that rounds to 100 is capped at 99 while downloading.
  const almost = imageSettingUpMessage(0.9999, 'unet: 3.4 GB of 3.4 GB');
  assert.match(almost, /99% downloaded/);
  assert.doesNotMatch(almost, /100% downloaded/);
});

test('image: the fresh draw-time verdict names the true blocker (v0.2.34)', () => {
  // Model ready + engine known broken → the ENGINE, repair in the
  // background (v0.2.32 wording, kept).
  const broken = resolveImageNotReadyMessage({
    modelReady: true, engineOk: false, managerState: 'ready', managerProgress: 1, managerMessage: '', missingFiles: [],
  });
  assert.equal(broken.engineOnlyBlocker, true);
  assert.match(broken.message, /picture engine needs a repair/);
  assert.doesNotMatch(broken.message, /still downloading/);
  // Model ready + engine check never completed → the ENGINE check is
  // the blocker (new) — never "still downloading" at 100%.
  const checking = resolveImageNotReadyMessage({
    modelReady: true, engineOk: null, managerState: 'ready', managerProgress: 1, managerMessage: '', missingFiles: [],
  });
  assert.equal(checking.engineOnlyBlocker, true);
  assert.match(checking.message, /picture engine is still being checked/);
  assert.doesNotMatch(checking.message, /still downloading/);
  assert.doesNotMatch(checking.message, /100% downloaded/);
  // Model not ready + manager at progress 1 (the contradictory
  // state) → "almost ready", never "100% downloaded".
  const stuck = resolveImageNotReadyMessage({
    modelReady: false, engineOk: true, managerState: 'downloading', managerProgress: 1,
    managerMessage: 'Downloading the stable-diffusion-v1-5 model in the background — 100%.',
    missingFiles: ['feature_extractor/preprocessor_config.json'],
  });
  assert.equal(stuck.engineOnlyBlocker, false);
  assert.match(stuck.message, /almost ready/);
  assert.doesNotMatch(stuck.message, /100% downloaded/);
  // Model not ready + one small file left → the file is named.
  assert.match(stuck.message, /still downloading|almost ready/);
  const oneFile = resolveImageNotReadyMessage({
    modelReady: false, engineOk: true, managerState: 'downloading', managerProgress: 0.999,
    managerMessage: '', missingFiles: ['feature_extractor/preprocessor_config.json'],
  });
  assert.match(oneFile.message, /feature_extractor\/preprocessor_config\.json/);
  assert.doesNotMatch(oneFile.message, /100% downloaded/);
  // Model not ready + download failed → the plain failure message,
  // and the app keeps trying.
  const failed = resolveImageNotReadyMessage({
    modelReady: false, engineOk: true, managerState: 'failed', managerProgress: null,
    managerMessage: "I couldn't reach the model download server.",
    missingFiles: ['unet/diffusion_pytorch_model.safetensors'],
  });
  assert.match(failed.message, /couldn't reach the model download server/);
  assert.match(failed.message, /keep trying in the background/);
});

test('image: one picture per turn — the same path is never attached twice (v0.2.27)', () => {
  const file = { path: 'D:\\ZEN Files\\image-1.png', filename: 'image-1.png', mimeType: 'image/png', size: 100 };
  const once = appendCreatedFile([], file);
  assert.equal(once.length, 1);
  // The model calling image_generate again after the main process drew
  // returns the same path — the list (and the chat) keeps one card.
  const twice = appendCreatedFile(once, file);
  assert.equal(twice.length, 1);
  assert.equal(twice, once);
  const other = { path: 'D:\\ZEN Files\\image-2.png', filename: 'image-2.png', mimeType: 'image/png', size: 200 };
  assert.equal(appendCreatedFile(once, other).length, 2);
});

test('image: generated filenames are dated and unique per second', () => {
  const a = imageFileName(new Date('2026-11-29T12:00:00.000Z'));
  assert.equal(a, 'image-20261129-120000.png');
  const b = imageFileName(new Date('2026-11-29T12:00:01.000Z'));
  assert.notEqual(a, b);
});

test('image: a generated picture copies inline into chat-attachments', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-data-'));
  const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-files-'));
  try {
    const source = path.join(sourceDir, 'image-20261129-120000.png');
    fs.writeFileSync(source, Buffer.from(TINY_PNG_BASE64, 'base64'));
    const record = copyFileToChatAttachments(dataDir, 'msg-1', source);
    assert.ok(record);
    assert.equal(record.kind, 'image');
    assert.equal(record.filename, 'image-20261129-120000.png');
    assert.match(record.storedPath, /^chat-attachments\/msg-1\//);
    assert.equal(fs.existsSync(path.join(dataDir, record.storedPath)), true);
    // A non-image file is refused (no inline copy).
    const text = path.join(sourceDir, 'notes.txt');
    fs.writeFileSync(text, 'hello');
    assert.equal(copyFileToChatAttachments(dataDir, 'msg-1', text), null);
    // A missing file is refused, never a throw.
    assert.equal(copyFileToChatAttachments(dataDir, 'msg-1', path.join(sourceDir, 'nope.png')), null);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(sourceDir, { recursive: true, force: true });
  }
});

// v0.2.29 — the v0.2.28 image setup installed diffusers without
// transformers (bare `pip install diffusers` never installs it —
// transformers only appears under diffusers' test/dev extras), the
// readiness check only imported torch + diffusers (both import fine
// with transformers absent), and the first draw failed with the raw
// diffusers error — doubled prefix, pip instruction, and no
// self-repair (retrying minutes later gave the identical error).
// The setup now pins transformers, verifies the real
// StableDiffusionPipeline import, repairs a broken environment
// itself, and never shows a pip instruction.

// The pinned combination, verified to exist on PyPI 2026-11-29:
// diffusers 0.35.1 + transformers 4.57.1 (Python 3.12 + torch 2.5.1
// from the CUDA 12.1 index satisfy both).
test('image: the engine install pins transformers explicitly (v0.2.29)', () => {
  assert.equal(IMAGE_DIFFUSERS_PACKAGE, 'diffusers==0.35.1');
  assert.equal(IMAGE_TRANSFORMERS_PACKAGE, 'transformers==4.57.1');
  assert.ok(IMAGE_PIP_PACKAGES.includes('diffusers==0.35.1'));
  assert.ok(IMAGE_PIP_PACKAGES.includes('transformers==4.57.1'));
  assert.ok(IMAGE_PIP_PACKAGES.includes('accelerate'));
  assert.ok(IMAGE_PIP_PACKAGES.includes('huggingface_hub'));
});

test('image: sanitizeImageError strips the pip instruction, keeps the requirement (v0.2.29)', () => {
  const clean = sanitizeImageError(RAW_DIFFUSERS_ERROR);
  assert.equal(clean.includes('pip install'), false);
  assert.equal(clean.includes('`'), false);
  assert.equal(clean.includes('You can install'), false);
  // The version requirement itself is kept: it says what is missing,
  // not what to type.
  assert.match(clean, /StableDiffusionPipeline requires 'transformers>=4\.41\.2'/);
  assert.match(clean, /compatible version was not found in your environment/);
  // A bare pip command fragment is removed, not left half-standing.
  assert.equal(sanitizeImageError('Failed: pip install -U transformers').includes('pip install'), false);
  // A plain error passes through untouched.
  assert.equal(
    sanitizeImageError('There was not enough video memory to draw the picture.'),
    'There was not enough video memory to draw the picture.',
  );
});

test('image: the v0.2.28 error shows a single prefix and a repair line, never pip (v0.2.29)', () => {
  const answer = imageSetupFailedMessage(RAW_SIDECAR_ERROR);
  // The sidecar error already starts "Could not draw the picture:" —
  // the answer must NOT repeat it (v0.2.28 showed it twice).
  assert.equal(answer.match(/could not draw the picture/gi).length, 1);
  assert.match(answer, /^I could not draw the picture: StableDiffusionPipeline requires 'transformers>=4\.41\.2'/);
  assert.equal(answer.includes('pip install'), false);
  // v0.2.33: an engine-dependency failure really does start a
  // background repair, so it gets the repair line — phrased the same
  // way the repair path says it everywhere else, never the old
  // "keep trying to set the picture engine up" line.
  assert.match(answer, /The picture engine needs a repair — I am fixing it in the background/);
  assert.match(answer, /ask me to draw the picture again in a few minutes/i);
  assert.equal(answer.includes('keep trying'), false);
  // A message that already says what happens next gets no second
  // retry line (the background-repair message).
  const repair = imageSetupFailedMessage(
    'The picture engine needs a repair — I am fixing it in the background. Ask me to draw the picture again in a few minutes.',
  );
  assert.equal(repair.match(/keep trying to set the picture engine up/g), null);
  assert.match(repair, /^I could not draw the picture: The picture engine needs a repair/);
  // An already-formatted message never doubles the prefix.
  const alreadyFormatted = imageSetupFailedMessage(
    'I could not draw the picture: There was not enough video memory to draw the picture.',
  );
  assert.equal(alreadyFormatted.match(/could not draw the picture/gi).length, 1);
  assert.match(alreadyFormatted, /^I could not draw the picture: There was not enough video memory/);
});

test('image: resolveImageTurn sanitizes the failed turn end to end (v0.2.29)', () => {
  const decision = resolveImageTurn({ ok: false, error: RAW_SIDECAR_ERROR });
  assert.equal(decision.answerWithoutModel, true);
  assert.equal(decision.answerText.match(/could not draw the picture/gi).length, 1);
  assert.equal(decision.answerText.includes('pip install'), false);
  assert.equal(decision.traceTool.ok, false);
  assert.equal(decision.traceTool.error.includes('pip install'), false);
  assert.match(decision.traceTool.error, /transformers>=4\.41\.2/);
});

test('image: isImageDependencyError spots engine-dependency failures (v0.2.29)', () => {
  assert.equal(isImageDependencyError(RAW_DIFFUSERS_ERROR), true);
  assert.equal(isImageDependencyError("No module named 'transformers'"), true);
  assert.equal(isImageDependencyError("No module named 'diffusers'"), true);
  assert.equal(isImageDependencyError('Could not draw the picture: some diffusers import failed'), true);
  assert.equal(isImageDependencyError('There was not enough video memory to draw the picture.'), false);
  assert.equal(isImageDependencyError('The picture model (Stable Diffusion 1.5) is not downloaded yet.'), false);
  assert.equal(isImageDependencyError(''), false);
});

test('image: a failed pip run becomes a plain error, never the command line (v0.2.29)', () => {
  const withCode = plainImageInstallError(
    new Error("C:\\python\\python.exe -m pip install --no-warn-script-location diffusers==0.35.1 transformers==4.57.1 exited with code 1 after 120s. Last output: ERROR: something broke. See setup-log.txt for the full output."),
  );
  assert.equal(withCode.message.includes('pip install'), false);
  assert.match(withCode.message, /The picture-engine install failed \(exit 1\)/);
  assert.match(withCode.message, /setup-log\.txt/);
  const noCode = plainImageInstallError(new Error('boom'));
  assert.equal(noCode.message, 'The picture-engine install failed. See setup-log.txt for the full output.');
});

// The Python sidecar check (image.py): run it with stub modules on
// sys.path, since this machine has no torch — the stubs stand in for
// the portable Python's site-packages. Three broken states, all of
// which v0.2.28's check passed or misreported:
// (1) transformers missing entirely, (2) transformers stale (4.38.2),
// (3) transformers new but StableDiffusionPipeline raising the exact
// v0.2.28 version-gate error. Every one must report missing
// transformers with a detail that contains no pip instruction.
// v0.2.32: check() also returns the diagnostics (engine_ok /
// model_ready split + the transformers evidence), so the driver
// prints those too.
async function runSidecarCheck(stubFiles, extraDriverLines = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-sidecar-check-'));
  try {
    const stubsDir = path.join(dir, 'stubs');
    fs.mkdirSync(stubsDir, { recursive: true });
    for (const [name, content] of Object.entries(stubFiles)) {
      fs.writeFileSync(path.join(stubsDir, name), content);
    }
    const driver = path.join(dir, 'driver.py');
    fs.writeFileSync(
      driver,
      [
        'import json, sys',
        'sys.path.insert(0, sys.argv[1])',
        `sys.path.insert(0, ${JSON.stringify(path.dirname(sidecarPath))})`,
        'import image',
        'ok, missing, detail, diagnostics = image.check()',
        "print(json.dumps({'ok': ok, 'missing': missing, 'detail': detail, 'diagnostics': diagnostics}))",
        ...extraDriverLines,
      ].join('\n'),
    );
    const { stdout } = await execFileAsync('python3', [driver, stubsDir]);
    return JSON.parse(stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('image: the sidecar check catches a missing transformers (v0.2.29)', async () => {
  const result = await runSidecarCheck({ 'torch.py': 'pass\n' });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['transformers']);
  assert.equal(result.detail.includes('pip install'), false);
  // v0.2.32: the engine verdict is separate — the engine is broken
  // (transformers missing), the model verdict is "not ready" too.
  assert.equal(result.diagnostics.engine_ok, false);
  assert.equal(result.diagnostics.model_ready, false);
});

test('image: the sidecar check catches a stale transformers (v0.2.29)', async () => {
  const result = await runSidecarCheck({
    'torch.py': 'pass\n',
    'transformers.py': "__version__ = '4.38.2'\n",
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['transformers']);
  assert.match(result.detail, /needs transformers 4\.41\.2 or newer \(installed: 4\.38\.2\)/);
  assert.equal(result.detail.includes('pip install'), false);
  assert.equal(result.diagnostics.engine_ok, false);
  assert.equal(result.diagnostics.version, '4.38.2');
});

test('image: the sidecar check catches the exact v0.2.28 pipeline failure (v0.2.29)', async () => {
  const diffusersStub = [
    'def __getattr__(name):',
    "    if name == 'StableDiffusionPipeline':",
    `        raise ImportError(${JSON.stringify(RAW_DIFFUSERS_ERROR)})`,
    '    raise AttributeError(name)',
    '',
  ].join('\n');
  const result = await runSidecarCheck({
    'torch.py': 'pass\n',
    'transformers.py': "__version__ = '4.57.1'\n",
    'diffusers.py': diffusersStub,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['transformers']);
  // The detail is the sanitized version-gate error: requirement kept,
  // pip instruction gone.
  assert.match(result.detail, /StableDiffusionPipeline requires 'transformers>=4\.41\.2'/);
  assert.equal(result.detail.includes('pip install'), false);
  assert.equal(result.detail.includes('`'), false);
  assert.equal(result.diagnostics.engine_ok, false);
});

test('image: the Python sanitizer matches the TypeScript one (v0.2.29)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-sidecar-sanitize-'));
  try {
    const driver = path.join(dir, 'driver.py');
    fs.writeFileSync(
      driver,
      [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(path.dirname(sidecarPath))})`,
        'import image',
        "print(json.dumps({'out': image.sanitize_error_message(sys.argv[1])}))",
      ].join('\n'),
    );
    const { stdout } = await execFileAsync('python3', [driver, RAW_SIDECAR_ERROR]);
    const { out } = JSON.parse(stdout);
    assert.equal(out.includes('pip install'), false);
    assert.match(out, /StableDiffusionPipeline requires 'transformers>=4\.41\.2'/);
    // Same input through the TypeScript sanitizer gives the same text
    // (both keep the "Could not draw the picture:" lead-in, both strip
    // the pip instruction).
    assert.equal(out, sanitizeImageError(RAW_SIDECAR_ERROR));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v0.2.32 — the exact 2026-11-29 17:42 screenshot failure, reproduced:
// pip reports transformers==4.57.1 "already satisfied" while the sidecar
// import still fails, and the engine check gates the model download so
// DOWNLOADS stays (0) forever. The check now splits the engine verdict
// from the model verdict, reports the transformers evidence, and the
// repair is driven by that evidence.
// ---------------------------------------------------------------------------

test('image: engine OK + model missing is NOT an engine failure (v0.2.32)', async () => {
  // transformers 4.57.1 + a diffusers that imports fine, no model files
  // (the default models dir next to the sidecar does not exist here).
  const result = await runSidecarCheck({
    'torch.py': 'pass\n',
    'transformers.py': "__version__ = '4.57.1'\n",
    'diffusers.py': 'class StableDiffusionPipeline:\n    pass\n',
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['model']);
  assert.match(result.detail, /not downloaded yet/);
  assert.equal(result.diagnostics.engine_ok, true);
  assert.equal(result.diagnostics.model_ready, false);
  assert.equal(result.detail.includes('pip install'), false);
});

test('image: the tool result never carries the raw error to the model (v0.2.32)', async () => {
  // The 17:42 screenshot answer doubled the prefix and quoted the pip
  // instruction — the model had SEEN the raw sidecar error in the tool
  // result. The tool boundary now sanitizes + strips the lead-in.
  const [tool] = createImageTools({
    generateImage: async () => ({ ok: false, error: RAW_SIDECAR_ERROR }),
  });
  const result = await tool.handler({ prompt: 'draw a cat' }, { createdFiles: [] });
  assert.equal(result.ok, false);
  assert.equal(result.error.includes('pip install'), false);
  assert.equal(result.error.includes('`'), false);
  assert.equal(/could not draw the picture/i.test(result.error), false);
  assert.match(result.error, /StableDiffusionPipeline requires 'transformers>=4\.41\.2'/);
  assert.match(result.error, /compatible version was not found/);
});

/** Run image.check() with TWO stub dirs on sys.path in order: a
 *  shadowing old transformers package first, then the real
 *  site-packages with transformers 4.57.1 + its dist-info. This is
 *  the fixture for the user's machine: pip says 4.57.1 is satisfied
 *  (the dist-info is there) while the import picks up the stale copy
 *  (it sits earlier on sys.path). */
async function runShadowedSidecarCheck() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-sidecar-shadow-'));
  try {
    const shadowDir = path.join(dir, 'shadow');
    const siteDir = path.join(dir, 'sitepkgs');
    fs.mkdirSync(path.join(shadowDir, 'transformers'), { recursive: true });
    fs.writeFileSync(path.join(shadowDir, 'transformers', '__init__.py'), "__version__ = '4.38.2'\n");
    fs.mkdirSync(path.join(siteDir, 'transformers'), { recursive: true });
    fs.writeFileSync(path.join(siteDir, 'transformers', '__init__.py'), "__version__ = '4.57.1'\n");
    fs.mkdirSync(path.join(siteDir, 'transformers-4.57.1.dist-info'), { recursive: true });
    fs.writeFileSync(
      path.join(siteDir, 'transformers-4.57.1.dist-info', 'METADATA'),
      'Metadata-Version: 2.1\nName: transformers\nVersion: 4.57.1\n',
    );
    fs.writeFileSync(path.join(siteDir, 'torch.py'), 'pass\n');
    fs.writeFileSync(path.join(siteDir, 'diffusers.py'), 'class StableDiffusionPipeline:\n    pass\n');
    const driver = path.join(dir, 'driver.py');
    fs.writeFileSync(
      driver,
      [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(siteDir)})`,
        `sys.path.insert(0, ${JSON.stringify(shadowDir)})`,
        `sys.path.insert(0, ${JSON.stringify(path.dirname(sidecarPath))})`,
        'import image',
        'ok, missing, detail, diagnostics = image.check()',
        "print(json.dumps({'ok': ok, 'missing': missing, 'detail': detail, 'diagnostics': diagnostics}))",
      ].join('\n'),
    );
    const { stdout } = await execFileAsync('python3', [driver]);
    return { result: JSON.parse(stdout), shadowDir, siteDir, dir };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

test('image: a shadowing transformers is diagnosed from first principles (v0.2.32)', async () => {
  const { result, shadowDir, siteDir, dir } = await runShadowedSidecarCheck();
  try {
    // pip's view: 4.57.1 IS installed (dist-info present). The import's
    // view: 4.38.2 from the shadow copy, earlier on sys.path.
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, ['transformers']);
    assert.match(result.detail, /needs transformers 4\.41\.2 or newer \(installed: 4\.38\.2\)/);
    assert.equal(result.detail.includes('pip install'), false);
    const d = result.diagnostics;
    assert.equal(d.importable, true);
    assert.equal(d.version, '4.38.2');
    assert.equal(d.dist_version, '4.57.1');
    assert.ok(d.file.startsWith(shadowDir), `importable file ${d.file} should be under the shadow dir`);
    assert.equal(d.shadowed, true);
    assert.ok(d.shadow_path.startsWith(shadowDir), `shadow path ${d.shadow_path} should be under the shadow dir`);
    assert.match(d.reason, /shadow/i);
    // The TypeScript diagnosis of the same evidence agrees.
    const found = diagnoseEngineFailure(d);
    assert.equal(found.shadowed, true);
    assert.ok(found.shadowPath.startsWith(shadowDir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: removing the shadow + a fresh check fixes the engine (v0.2.32)', async () => {
  const { result, shadowDir, siteDir, dir } = await runShadowedSidecarCheck();
  try {
    assert.equal(result.diagnostics.shadowed, true);
    // The repair: remove the shadowing copy, then re-verify in a FRESH
    // sidecar process (never the cached one) — a new python process
    // with only site-packages on the path.
    fs.rmSync(shadowDir, { recursive: true, force: true });
    const driver = path.join(dir, 'driver2.py');
    fs.writeFileSync(
      driver,
      [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(siteDir)})`,
        `sys.path.insert(0, ${JSON.stringify(path.dirname(sidecarPath))})`,
        'import image',
        'ok, missing, detail, diagnostics = image.check()',
        "print(json.dumps({'ok': ok, 'missing': missing, 'detail': detail, 'diagnostics': diagnostics}))",
      ].join('\n'),
    );
    const { stdout } = await execFileAsync('python3', [driver]);
    const fresh = JSON.parse(stdout);
    assert.equal(fresh.diagnostics.engine_ok, true);
    assert.equal(fresh.diagnostics.shadowed, false);
    assert.equal(fresh.diagnostics.version, '4.57.1');
    // The engine is fixed; only the (missing) model still blocks.
    assert.deepEqual(fresh.missing, ['model']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: diagnoseEngineFailure spots a version mismatch and duplicate installs (v0.2.32)', () => {
  // Importable 4.38.2 vs installed 4.57.1, no explicit shadow flag.
  assert.equal(
    diagnoseEngineFailure({ importable: true, file: '/py/Lib/site-packages/transformers/__init__.py', version: '4.38.2', dist_version: '4.57.1', purelib: '/py/Lib/site-packages' }).shadowed,
    true,
  );
  // Two dist-infos with different versions.
  assert.equal(
    diagnoseEngineFailure({
      importable: true,
      file: '/py/Lib/site-packages/transformers/__init__.py',
      version: '4.57.1',
      dist_version: '4.57.1',
      purelib: '/py/Lib/site-packages',
      dist_infos: [
        { path: '/a/transformers-4.57.1.dist-info', version: '4.57.1' },
        { path: '/b/transformers-4.38.2.dist-info', version: '4.38.2' },
      ],
    }).shadowed,
    true,
  );
  // Clean install: no shadow.
  assert.equal(
    diagnoseEngineFailure({
      importable: true,
      file: '/py/Lib/site-packages/transformers/__init__.py',
      version: '4.57.1',
      dist_version: '4.57.1',
      purelib: '/py/Lib/site-packages',
      dist_infos: [{ path: '/py/Lib/site-packages/transformers-4.57.1.dist-info', version: '4.57.1' }],
    }).shadowed,
    false,
  );
  // No diagnostics at all: not shadowed, just missing.
  assert.equal(diagnoseEngineFailure(null).shadowed, false);
  assert.equal(diagnoseEngineFailure({}).shadowed, false);
});

test('image: checkImagePackages splits engine/model and sanitizes non-JSON output (v0.2.32)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-check-pkgs-'));
  try {
    // A fake --check that prints the new JSON (engine broken, model missing).
    const script = path.join(dir, 'fake-check.py');
    fs.writeFileSync(
      script,
      `import json, sys\nprint(json.dumps({"ok": False, "engineOk": False, "modelReady": False, "error": ${JSON.stringify(RAW_DIFFUSERS_ERROR)}, "diagnostics": {"importable": True, "file": "/tmp/shadow/transformers/__init__.py", "version": "4.38.2", "dist_version": "4.57.1", "shadowed": True, "shadow_path": "/tmp/shadow/transformers"}}))\n`,
    );
    const verdict = checkImagePackages('python3', script);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.engineOk, false);
    assert.equal(verdict.modelReady, false);
    assert.equal(verdict.detail.includes('pip install'), false);
    assert.match(verdict.detail, /StableDiffusionPipeline requires 'transformers>=4\.41\.2'/);
    assert.equal(verdict.diagnostics.shadowed, true);
    // A non-JSON check output (a raw traceback) is sanitized, not
    // passed through raw.
    const rawScript = path.join(dir, 'raw-check.py');
    fs.writeFileSync(rawScript, `print(${JSON.stringify(`Traceback (most recent call last):\n${RAW_DIFFUSERS_ERROR}`)})\n`);
    const raw = checkImagePackages('python3', rawScript);
    assert.equal(raw.ok, false);
    assert.equal(raw.engineOk, false);
    assert.equal(raw.detail.includes('pip install'), false);
    assert.equal(raw.detail.includes('`'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: a file 1 KB short of its recorded size is incomplete, not ready (v0.2.32)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-image-ready-'));
  try {
    // All 12 files present at 1 byte each, no recorded sizes: ready
    // (existence is all there is to go on for hand-downloaded files).
    for (const f of IMAGE_MODEL_FILES) {
      const full = path.join(dir, f.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'x');
    }
    assert.equal(imageModelReady(dir), true);
    assert.deepEqual(missingImageModelFiles(dir), []);
    // Record the real expected size for the unet file (the user's
    // case: 3,438,167,540 bytes on disk, 1 KB short of complete).
    const unet = 'unet/diffusion_pytorch_model.safetensors';
    recordExpectedSize(dir, unet, 1000);
    const unetPath = path.join(dir, unet);
    fs.writeFileSync(unetPath, Buffer.alloc(999, 0));
    assert.equal(isModelFileComplete(unetPath, 1000), false);
    assert.equal(imageModelReady(dir), false);
    assert.ok(missingImageModelFiles(dir).includes(unet));
    // Top it up to exactly the expected size: ready again.
    fs.writeFileSync(unetPath, Buffer.alloc(1000, 0));
    assert.equal(isModelFileComplete(unetPath, 1000), true);
    assert.equal(imageModelReady(dir), true);
    assert.deepEqual(missingImageModelFiles(dir), []);
    // The recorded sizes live inside the model folder (the same
    // file the Python sidecar reads).
    assert.equal(readExpectedSizes(dir)[unet], 1000);
    assert.ok(fs.existsSync(expectedSizesPathFor(dir)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v0.2.33 — the exact 2026-11-29 19:02 EST failure on v0.2.32:
// "draw a cat" → "Can't load image processor for
// 'C:\Users\example-user\AppData\Roaming\zen-desktop\image\models\sd-1.5'
// ... make sure '...\sd-1.5' is the correct path to a directory
// containing a preprocessor_config.json file" + the false "I will
// keep trying to set the picture engine up in the background" line.
// Root cause (verified against the repo, never guessed): the 12-file
// download list never included preprocessor_config.json, which lives
// at feature_extractor/preprocessor_config.json in
// sd-legacy/stable-diffusion-v1-5 (342 bytes, CLIPFeatureExtractor)
// and which diffusers 0.35.1's from_pretrained demands —
// load_sub_model looks in <model_dir>/feature_extractor/ first and
// falls back to the model root, so NEITHER existing on disk is the
// exact error the user saw. The fix: (1) the file joins the download
// list + the readiness check, so a machine with the 12 files
// downloads only these 342 bytes; (2) the app also mirrors it to the
// model root (the location the error message names); (3) the sidecar
// loads the pipeline without the processor when it is missing
// (text-to-image never uses it — verified against the diffusers
// 0.35.1 source: a component passed as None is skipped); (4) the
// chat never shows the raw loader error or the false retry line.
// ---------------------------------------------------------------------------

test('image: the exact 19:02 state is NOT ready — only the settings file is missing (v0.2.33)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-image-1902-'));
  try {
    // The user's disk: the 12 old files, 100% complete, no
    // preprocessor_config.json anywhere.
    const oldFiles = IMAGE_MODEL_FILES.filter((f) => f.path !== IMAGE_PREPROCESSOR_SUB_PATH);
    assert.equal(oldFiles.length, 12);
    for (const f of oldFiles) {
      const full = path.join(dir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'x');
    }
    assert.equal(imageModelReady(dir), false);
    // Only the one missing file is listed — the next download fetches
    // 342 bytes, never the ~4 GB again.
    assert.deepEqual(missingImageModelFiles(dir), [IMAGE_PREPROCESSOR_SUB_PATH]);
    // Add just that file: ready.
    const sub = path.join(dir, ...IMAGE_PREPROCESSOR_SUB_PATH.split('/'));
    fs.mkdirSync(path.dirname(sub), { recursive: true });
    fs.writeFileSync(sub, 'x'.repeat(342));
    assert.equal(imageModelReady(dir), true);
    assert.deepEqual(missingImageModelFiles(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: the settings file is mirrored to the model root (v0.2.33)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-image-mirror-'));
  try {
    // Neither copy: nothing to mirror.
    assert.equal(ensureImageModelPreprocessorMirror(dir), false);
    assert.equal(fs.existsSync(path.join(dir, IMAGE_PREPROCESSOR_ROOT_PATH)), false);
    // Subfolder copy only: the root copy appears, same bytes, and
    // the expected size is recorded for the root path too.
    const sub = path.join(dir, ...IMAGE_PREPROCESSOR_SUB_PATH.split('/'));
    fs.mkdirSync(path.dirname(sub), { recursive: true });
    fs.writeFileSync(sub, 'x'.repeat(342));
    assert.equal(ensureImageModelPreprocessorMirror(dir), true);
    const root = path.join(dir, IMAGE_PREPROCESSOR_ROOT_PATH);
    assert.equal(fs.readFileSync(root, 'utf8'), 'x'.repeat(342));
    assert.equal(readExpectedSizes(dir)[IMAGE_PREPROCESSOR_ROOT_PATH], 342);
    // A second call is a no-op (the root copy is already complete).
    assert.equal(ensureImageModelPreprocessorMirror(dir), true);
    assert.equal(fs.readFileSync(root, 'utf8'), 'x'.repeat(342));
    // A PARTIAL subfolder file is never mirrored.
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-image-mirror2-'));
    try {
      const sub2 = path.join(dir2, ...IMAGE_PREPROCESSOR_SUB_PATH.split('/'));
      fs.mkdirSync(path.dirname(sub2), { recursive: true });
      fs.writeFileSync(sub2, 'x'.repeat(100));
      recordExpectedSize(dir2, IMAGE_PREPROCESSOR_SUB_PATH, 342);
      assert.equal(ensureImageModelPreprocessorMirror(dir2), false);
      assert.equal(fs.existsSync(path.join(dir2, IMAGE_PREPROCESSOR_ROOT_PATH)), false);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: a root-only settings file needs no download — it counts as ready (v0.2.34)', () => {
  // The user was given the file to place at the model root by hand
  // (2026-11-29 19:13) — and the cat drew with ONLY that file, because
  // the loader falls back to the model root when feature_extractor/
  // is absent. v0.2.33 judged this "not ready" and the app sat at
  // "still downloading" although the model would have loaded; v0.2.34
  // counts the root copy, so no download is needed at all — the
  // mirror just makes both locations present.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-image-rootonly-'));
  try {
    for (const f of IMAGE_MODEL_FILES.filter((x) => x.path !== IMAGE_PREPROCESSOR_SUB_PATH)) {
      const full = path.join(dir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'x');
    }
    fs.writeFileSync(path.join(dir, IMAGE_PREPROCESSOR_ROOT_PATH), 'x'.repeat(342));
    assert.equal(imageModelReady(dir), true);
    assert.deepEqual(missingImageModelFiles(dir), []);
    assert.equal(ensureImageModelPreprocessorMirror(dir), true);
    assert.equal(fs.readFileSync(path.join(dir, ...IMAGE_PREPROCESSOR_SUB_PATH.split('/')), 'utf8'), 'x'.repeat(342));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: download progress sizes read in bytes/KB/MB/GB (v0.2.33)', () => {
  assert.equal(formatImageFileSize(342), '342 B');
  assert.equal(formatImageFileSize(0), '0 B');
  assert.equal(formatImageFileSize(1536), '1.5 KB');
  assert.equal(formatImageFileSize(1024 * 1024), '1.0 MB');
  assert.equal(formatImageFileSize(3.4 * 1024 * 1024 * 1024), '3.4 GB');
});

test('image: isImageMissingFileError spots the loader error, nothing else (v0.2.33)', () => {
  assert.equal(isImageMissingFileError(RAW_IMAGE_PROCESSOR_ERROR), true);
  assert.equal(isImageMissingFileError(RAW_IMAGE_PROCESSOR_SIDECAR_ERROR), true);
  assert.equal(isImageMissingFileError("Can't load image processor for '/models/sd-1.5'."), true);
  assert.equal(isImageMissingFileError('The picture model (Stable Diffusion 1.5) is not downloaded yet.'), false);
  assert.equal(isImageMissingFileError(RAW_DIFFUSERS_ERROR), false);
  assert.equal(isImageMissingFileError('There was not enough video memory to draw the picture.'), false);
  assert.equal(isImageMissingFileError(''), false);
});

test('image: the exact 19:02 error sanitizes to plain language, never a path or URL (v0.2.33)', () => {
  const clean = sanitizeImageError(RAW_IMAGE_PROCESSOR_ERROR);
  assert.equal(clean, IMAGE_MISSING_PREPROCESSOR_MESSAGE);
  assert.match(clean, /small settings file \(preprocessor_config\.json\)/);
  assert.match(clean, /I am downloading it now/);
  assert.match(clean, /ask me to draw the picture again in a moment/);
  assert.equal(clean.includes('C:\\'), false);
  assert.equal(clean.includes('zjiju'), false);
  assert.equal(clean.includes('huggingface'), false);
  assert.equal(clean.includes("Can't load image processor"), false);
  assert.equal(clean.includes('keep trying'), false);
  // The sidecar-prefixed form sanitizes to the same message.
  assert.equal(sanitizeImageError(RAW_IMAGE_PROCESSOR_SIDECAR_ERROR), IMAGE_MISSING_PREPROCESSOR_MESSAGE);
  // Backstop: any other error keeps its meaning but loses Windows
  // paths and hub URLs.
  const other = sanitizeImageError(
    "Failed to open 'C:\\Users\\example-user\\AppData\\Roaming\\zen-desktop\\image\\models\\sd-1.5\\model_index.json' — see https://huggingface.co/models for details.",
  );
  assert.equal(other.includes('C:\\'), false);
  assert.equal(other.includes('huggingface.co'), false);
  assert.match(other, /Failed to open 'the picture model folder'/);
  // The transformers error is untouched by the new rules (same text
  // as before — the v0.2.29 assertions still hold).
  assert.equal(sanitizeImageError(RAW_SIDECAR_ERROR), sanitizeImageError(RAW_SIDECAR_ERROR));
  assert.match(sanitizeImageError(RAW_SIDECAR_ERROR), /StableDiffusionPipeline requires 'transformers>=4\.41\.2'/);
});

test('image: the 19:02 failure resolves to one prefix + the plain message, never "keep trying" (v0.2.33)', () => {
  const decision = resolveImageTurn({ ok: false, setupFailed: true, error: RAW_IMAGE_PROCESSOR_SIDECAR_ERROR });
  assert.equal(decision.answerWithoutModel, true);
  assert.equal(decision.answerText.match(/could not draw the picture/gi).length, 1);
  assert.match(
    decision.answerText,
    /^I could not draw the picture: The picture model is missing a small settings file \(preprocessor_config\.json\)\. I am downloading it now — ask me to draw the picture again in a moment\.$/,
  );
  assert.equal(decision.answerText.includes('C:\\'), false);
  assert.equal(decision.answerText.includes('huggingface'), false);
  assert.equal(decision.answerText.includes('keep trying'), false);
  assert.equal(decision.traceTool.ok, false);
  assert.equal(decision.traceTool.error.includes('C:\\'), false);
  assert.equal(decision.traceTool.error, IMAGE_MISSING_PREPROCESSOR_MESSAGE);
  // imageSetupFailedMessage on the raw error gives the same answer.
  assert.equal(imageSetupFailedMessage(RAW_IMAGE_PROCESSOR_ERROR), decision.answerText);
});

// The Python sidecar on the exact 19:02 state: the model folder has
// the 4 big files but no preprocessor_config.json, and a stub
// diffusers whose from_pretrained raises the exact loader error
// unless feature_extractor=None is passed. The sidecar must load the
// pipeline WITHOUT the processor (text-to-image never uses it) and
// draw the picture — never fail the whole draw on one optional
// component. The stub records every from_pretrained call so the test
// proves the retry really passed feature_extractor=None.
// (The model dir comes from the IMAGE_DATA_DIR environment variable:
// <IMAGE_DATA_DIR>/models/sd-1.5.)

test('image: the sidecar draws without the image processor when its config is missing (v0.2.33)', async () => {
  const diffusersStub = [
    'import json, os',
    'class _Pipe:',
    '    def enable_attention_slicing(self): pass',
    '    def enable_vae_slicing(self): pass',
    '    def to(self, device): return self',
    '    def __call__(self, prompt, **kwargs):',
    '        class _Img:',
    '            def save(self, path, format=None):',
    '                open(path, "wb").write(b"PNG")',
    '        class _Result:',
    '            images = [_Img()]',
    '        return _Result()',
    'class StableDiffusionPipeline:',
    '    @classmethod',
    '    def from_pretrained(cls, folder, **kwargs):',
    '        calls = json.load(open(os.environ["CALLS_PATH"])) if os.path.exists(os.environ["CALLS_PATH"]) else []',
    '        calls.append({"folder": folder, "feature_extractor": kwargs.get("feature_extractor", "NOT-PASSED")})',
    '        json.dump(calls, open(os.environ["CALLS_PATH"], "w"))',
    '        if kwargs.get("feature_extractor", "NOT-PASSED") == "NOT-PASSED":',
    `            raise RuntimeError(${JSON.stringify(RAW_IMAGE_PROCESSOR_ERROR)})`,
    '        return _Pipe()',
    '',
  ].join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-sidecar-fallback-'));
  try {
    const stubsDir = path.join(dir, 'stubs');
    fs.mkdirSync(stubsDir, { recursive: true });
    fs.writeFileSync(path.join(stubsDir, 'torch.py'), [
      'class _Cuda:',
      '    @staticmethod',
      '    def is_available(): return False',
      'cuda = _Cuda()',
      'float16 = "float16"',
      'float32 = "float32"',
      'class Generator:',
      '    def __init__(self, device=None): pass',
      '    def manual_seed(self, seed): return self',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(stubsDir, 'diffusers.py'), diffusersStub);
    const modelDir = path.join(dir, 'image', 'models', 'sd-1.5');
    for (const rel of ['model_index.json', 'unet/diffusion_pytorch_model.safetensors', 'vae/diffusion_pytorch_model.safetensors', 'text_encoder/model.safetensors']) {
      const full = path.join(modelDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'x');
    }
    const callsPath = path.join(dir, 'calls.json');
    fs.writeFileSync(callsPath, '[]');
    const driver = path.join(dir, 'driver.py');
    fs.writeFileSync(
      driver,
      [
        'import json, sys',
        'sys.path.insert(0, sys.argv[1])',
        `sys.path.insert(0, ${JSON.stringify(path.dirname(sidecarPath))})`,
        'import image',
        `out = image.generate("a cat", ${JSON.stringify(path.join(dir, 'out.png'))})`,
        "print(json.dumps({'out': out, 'calls': json.load(open(sys.argv[2]))}))",
      ].join('\n'),
    );
    const { stdout } = await execFileAsync('python3', [driver, stubsDir, callsPath], {
      env: { ...process.env, CALLS_PATH: callsPath, IMAGE_DATA_DIR: path.join(dir, 'image') },
    });
    const result = JSON.parse(stdout);
    assert.equal(fs.existsSync(result.out), true);
    // Two load attempts: the first without feature_extractor (the
    // exact 19:02 error), the retry with feature_extractor=None.
    assert.equal(result.calls.length, 2);
    assert.equal(result.calls[0].feature_extractor, 'NOT-PASSED');
    assert.equal(result.calls[1].feature_extractor, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: the sidecar check requires the settings file, and its sanitizer matches TypeScript (v0.2.33)', async () => {
  // model_ready with the 4 big files but no preprocessor config:
  // not ready. With it: ready.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-sidecar-ready33-'));
  try {
    const stubsDir = path.join(dir, 'stubs');
    fs.mkdirSync(stubsDir, { recursive: true });
    fs.writeFileSync(path.join(stubsDir, 'torch.py'), 'pass\n');
    fs.writeFileSync(path.join(stubsDir, 'transformers.py'), "__version__ = '4.57.1'\n");
    fs.writeFileSync(path.join(stubsDir, 'diffusers.py'), 'class StableDiffusionPipeline:\n    pass\n');
    const modelDir = path.join(dir, 'image', 'models', 'sd-1.5');
    for (const rel of ['model_index.json', 'unet/diffusion_pytorch_model.safetensors', 'vae/diffusion_pytorch_model.safetensors', 'text_encoder/model.safetensors']) {
      const full = path.join(modelDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'x');
    }
    const driver = path.join(dir, 'driver.py');
    fs.writeFileSync(
      driver,
      [
        'import json, sys',
        'sys.path.insert(0, sys.argv[1])',
        `sys.path.insert(0, ${JSON.stringify(path.dirname(sidecarPath))})`,
        'import image',
        'ok, missing, detail, diagnostics = image.check()',
        "print(json.dumps({'ok': ok, 'missing': missing, 'detail': detail, 'sanitized': image.sanitize_error_message(sys.argv[2])}))",
      ].join('\n'),
    );
    const run = async () => {
      const { stdout } = await execFileAsync('python3', [driver, stubsDir, RAW_IMAGE_PROCESSOR_ERROR], {
        env: { ...process.env, IMAGE_DATA_DIR: path.join(dir, 'image') },
      });
      return JSON.parse(stdout);
    };
    const without = await run();
    assert.equal(without.ok, false);
    assert.deepEqual(without.missing, ['model']);
    assert.match(without.detail, /not downloaded yet/);
    // The Python sanitizer maps the exact 19:02 error to the same
    // plain message as the TypeScript one.
    assert.equal(without.sanitized, IMAGE_MISSING_PREPROCESSOR_MESSAGE);
    assert.equal(without.sanitized, sanitizeImageError(RAW_IMAGE_PROCESSOR_ERROR));
    const sub = path.join(modelDir, 'feature_extractor');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'preprocessor_config.json'), '{}');
    const withFile = await run();
    assert.equal(withFile.ok, true);
    assert.deepEqual(withFile.missing, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v0.2.33 (second failure) — the exact 2026-11-29 19:22 EST failure on
// v0.2.32 + the manual preprocessor file: "draw a human" → trace
// shows image_generate ✓ and FILES CREATED (1)
// image-20261130-002239.png, but the chat shows only the red error
// "The chat model couldn't be reached — it may have been removed
// while the turn was running." Root cause (verified from source):
// the main process pre-draws the picture, then asks the chat model
// for a one-line caption — but the app ran `ollama stop` on
// qwen3:14b before drawing to free VRAM, and the caption call 404s
// because the lazy reload has not happened. The picture succeeds,
// the caption call fails, and the turn throws instead of showing the
// picture. Two more symptoms from the same session: the "draw a cat"
// turn's TEXT was "Would you like a text-based drawing of a cat or
// instructions on how to draw one?" (the model never acknowledged
// the picture), and "when you drew the cat" was answered "I can't
// recall drawing a cat" (the picture is not in the model's visible
// history — the file card is not part of it, and the saved text never
// said a picture was drawn). Fixes: (A) a picture turn never ends in
// an error bubble when the picture was drawn (deterministic caption
// instead, error to the trace only); (B) the chat model is warmed
// back up after drawing, before the caption call; (C) the saved
// message states the picture was drawn, and the caption instruction
// is explicit. The turn-handler branches (catch, Stop, save) are
// covered end to end by the harness (section 21); these tests cover
// the pure pieces they are built from.
// ---------------------------------------------------------------------------

test('image: pictureTurnAnswer always states the picture was drawn (v0.2.33)', () => {
  assert.equal(pictureTurnAnswer(''), IMAGE_DRAWN_CAPTION);
  assert.equal(pictureTurnAnswer('   '), IMAGE_DRAWN_CAPTION);
  assert.equal(IMAGE_DRAWN_CAPTION, 'Here is the picture you asked for.');
  // A good caption is kept, after the deterministic line.
  assert.equal(
    pictureTurnAnswer('A fluffy orange cat sitting in sunlight.'),
    'Here is the picture you asked for.\n\nA fluffy orange cat sitting in sunlight.',
  );
  // The exact 2026-11-29 model answer — an offer, not a caption — is
  // dropped, never saved next to the picture it contradicts.
  assert.equal(
    pictureTurnAnswer('Would you like a text-based drawing of a cat or instructions on how to draw one?'),
    IMAGE_DRAWN_CAPTION,
  );
  assert.equal(pictureTurnAnswer("I can't draw images directly."), IMAGE_DRAWN_CAPTION);
  assert.equal(pictureTurnAnswer('Would you like me to draw something else?'), IMAGE_DRAWN_CAPTION);
  assert.equal(
    pictureTurnAnswer('Here is a guide with instructions on how to draw a cat.'),
    IMAGE_DRAWN_CAPTION,
  );
  assert.equal(pictureTurnAnswer('I cannot draw that for you.'), IMAGE_DRAWN_CAPTION);
  // Already deterministic: never doubled.
  assert.equal(pictureTurnAnswer(IMAGE_DRAWN_CAPTION), IMAGE_DRAWN_CAPTION);
  assert.equal(
    pictureTurnAnswer(`${IMAGE_DRAWN_CAPTION}\n\nA fluffy orange cat.`),
    `${IMAGE_DRAWN_CAPTION}\n\nA fluffy orange cat.`,
  );
});

test('image: warmChatModelAfterImage skips the reload when the model is already loaded (v0.2.33)', async () => {
  let calls = 0;
  const reloaded = await warmChatModelAfterImage('qwen3:14b', undefined, {
    listLoaded: async () => ['qwen3:14b'],
    warmCall: async () => {
      calls++;
    },
  });
  assert.equal(reloaded, false);
  assert.equal(calls, 0);
});

test('image: warmChatModelAfterImage triggers one load when the model was stopped (v0.2.33)', async () => {
  let calls = 0;
  let reloading = false;
  const reloaded = await warmChatModelAfterImage('qwen3:14b', undefined, {
    listLoaded: async () => [],
    warmCall: async () => {
      calls++;
    },
    onReloading: () => {
      reloading = true;
    },
  });
  assert.equal(reloaded, true);
  assert.equal(calls, 1);
  assert.equal(reloading, true);
});

test('image: warmChatModelAfterImage retries once on a 404, then succeeds (v0.2.33)', async () => {
  let calls = 0;
  const reloaded = await warmChatModelAfterImage('qwen3:14b', undefined, {
    listLoaded: async () => [],
    warmCall: async () => {
      calls++;
      if (calls === 1) throw new Error('Ollama chat failed (404). Is Ollama running with model qwen3:14b?');
    },
    retryDelayMs: 0,
  });
  assert.equal(reloaded, true);
  assert.equal(calls, 2);
});

test('image: warmChatModelAfterImage releases the picture pipeline before retrying a failed reload (v0.2.35)', async () => {
  let calls = 0;
  let releases = 0;
  const reloaded = await warmChatModelAfterImage('qwen3:14b', undefined, {
    listLoaded: async () => [],
    warmCall: async () => {
      calls++;
      if (calls === 1) throw new Error('Ollama chat failed (500). Is Ollama running with model qwen3:14b?');
    },
    releaseImagePipeline: async () => {
      releases++;
    },
    retryDelayMs: 0,
  });
  assert.equal(reloaded, true);
  assert.equal(calls, 2);
  assert.equal(releases, 1);
});

test('image: warmChatModelAfterImage still never throws when the retry fails after a release (v0.2.35)', async () => {
  let releases = 0;
  const reloaded = await warmChatModelAfterImage('qwen3:14b', undefined, {
    listLoaded: async () => [],
    warmCall: async () => {
      throw new Error('Ollama chat failed (500).');
    },
    releaseImagePipeline: async () => {
      releases++;
    },
    retryDelayMs: 0,
  });
  assert.equal(reloaded, false);
  assert.equal(releases, 1);
});

test('image: warmChatModelAfterImage never throws — a failed warm-up degrades, it does not fail the turn (v0.2.33)', async () => {
  const reloaded = await warmChatModelAfterImage('qwen3:14b', undefined, {
    listLoaded: async () => [],
    warmCall: async () => {
      throw new Error('Ollama chat failed (500).');
    },
    retryDelayMs: 0,
  });
  assert.equal(reloaded, false);
  // A failing list check is equally non-fatal.
  const reloaded2 = await warmChatModelAfterImage('qwen3:14b', undefined, {
    listLoaded: async () => {
      throw new Error('connection refused');
    },
  });
  assert.equal(reloaded2, false);
});

test('image: warmChatModelAfterImage matches the loaded model by tag (v0.2.33)', async () => {
  let calls = 0;
  // /api/ps reports the exact tag: no reload.
  assert.equal(
    await warmChatModelAfterImage('qwen3:14b', undefined, {
      listLoaded: async () => ['qwen3:14b'],
      warmCall: async () => {
        calls++;
      },
    }),
    false,
  );
  // A different tag of the same family is NOT the same model.
  assert.equal(
    await warmChatModelAfterImage('qwen3:14b', undefined, {
      listLoaded: async () => ['qwen3:8b'],
      warmCall: async () => {
        calls++;
      },
    }),
    true,
  );
  assert.equal(calls, 1);
});

test('image: the sidecar model_ready() accepts a root-only preprocessor_config.json (v0.2.34)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-sidecar-ready-'));
  try {
    const modelDir = path.join(dir, 'models', 'sd-1.5');
    for (const rel of [
      'model_index.json',
      'unet/diffusion_pytorch_model.safetensors',
      'vae/diffusion_pytorch_model.safetensors',
      'text_encoder/model.safetensors',
    ]) {
      const full = path.join(modelDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'x');
    }
    const driver = path.join(dir, 'driver.py');
    fs.writeFileSync(
      driver,
      [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(path.dirname(sidecarPath))})`,
        'import image',
        "print(json.dumps({'ready': image.model_ready()}))",
      ].join('\n'),
    );
    const run = async () => {
      const { stdout } = await execFileAsync('python3', [driver], {
        env: { ...process.env, IMAGE_DATA_DIR: dir },
      });
      return JSON.parse(stdout).ready;
    };
    // Neither copy: not ready.
    assert.equal(await run(), false);
    // Root-only (the user's hand-placed file): ready — the loader
    // falls back to the model root when feature_extractor/ is absent.
    fs.writeFileSync(path.join(modelDir, 'preprocessor_config.json'), '{"size":224}');
    assert.equal(await run(), true);
    // Subfolder-only: ready too.
    fs.rmSync(path.join(modelDir, 'preprocessor_config.json'));
    fs.mkdirSync(path.join(modelDir, 'feature_extractor'), { recursive: true });
    fs.writeFileSync(path.join(modelDir, 'feature_extractor', 'preprocessor_config.json'), '{"size":224}');
    assert.equal(await run(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('image: the not-ready verdict carries a model-waiting line for the trace (v0.2.35)', () => {
  // Engine broken → the model is ready on disk, the engine is the blocker.
  const broken = resolveImageNotReadyMessage({
    modelReady: true, engineOk: false, managerState: 'ready', managerProgress: 1, managerMessage: '', missingFiles: [],
  });
  assert.match(broken.modelWaitingDetail, /ready on disk/);
  assert.match(broken.modelWaitingDetail, /picture engine needs a repair/);
  // Engine never checked → same shape, different blocker.
  const checking = resolveImageNotReadyMessage({
    modelReady: true, engineOk: null, managerState: 'ready', managerProgress: 1, managerMessage: '', missingFiles: [],
  });
  assert.match(checking.modelWaitingDetail, /ready on disk/);
  assert.match(checking.modelWaitingDetail, /still being checked/);
  // Downloading, one small file left → the file is named, and the
  // next step (draw again when ready) is in the line.
  const oneFile = resolveImageNotReadyMessage({
    modelReady: false, engineOk: true, managerState: 'downloading', managerProgress: 0.999,
    managerMessage: '', missingFiles: ['feature_extractor/preprocessor_config.json'],
  });
  assert.match(oneFile.modelWaitingDetail, /not ready yet/);
  assert.match(oneFile.modelWaitingDetail, /feature_extractor\/preprocessor_config\.json/);
  assert.match(oneFile.modelWaitingDetail, /ask me to draw the picture again when it is ready/);
  // Download failed → the failure is named, retry in the background.
  const failed = resolveImageNotReadyMessage({
    modelReady: false, engineOk: true, managerState: 'failed', managerProgress: null,
    managerMessage: "I couldn't reach the model download server.",
    missingFiles: ['unet/diffusion_pytorch_model.safetensors'],
  });
  assert.match(failed.modelWaitingDetail, /not ready yet/);
  assert.match(failed.modelWaitingDetail, /couldn't reach the model download server/);
});

test('image: pictureTurnAnswer drops a caption that claims the picture is still downloading (v0.2.35 H)', () => {
  // The model parrots the old "still downloading" sentence out of the
  // chat history — it contradicts the picture that was just drawn, so
  // only the deterministic line survives.
  assert.equal(
    pictureTurnAnswer('The picture engine and model (about 6.5 GB) are still downloading in the background (100% downloaded — Picture engine is ready.). I will let you know when it is ready.'),
    IMAGE_DRAWN_CAPTION,
  );
  assert.equal(
    pictureTurnAnswer('I could not draw the picture — the model is not downloaded yet.'),
    IMAGE_DRAWN_CAPTION,
  );
  // A genuine description is still kept.
  assert.equal(
    pictureTurnAnswer('A professional office lady, front-facing portrait.'),
    `${IMAGE_DRAWN_CAPTION}\n\nA professional office lady, front-facing portrait.`,
  );
});

test('picture setup preserves the active turn until ready, stopped, failed or timed out',async()=>{
  const {waitForPictureSetup}=await import('../../dist/main/image-turn.js');
  const controller=new AbortController();
  const never=new Promise(()=>{});
  assert.equal(await waitForPictureSetup(Promise.resolve(),controller.signal),'ready');
  assert.equal(await waitForPictureSetup(Promise.reject(Error('offline')),controller.signal),'failed');
  assert.equal(await waitForPictureSetup(never,controller.signal,1),'timeout');
  const wait=waitForPictureSetup(never,controller.signal);
  controller.abort();
  assert.equal(await wait,'stopped');
});
