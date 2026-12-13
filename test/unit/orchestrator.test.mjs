// Unit tests for the v0.2.12 orchestrator (src/main/orchestrator.ts):
// per-turn routing picks the right tool/model and never selects a remote
// model. v0.2.24: thinking is OFF by default and the user chooses in
// Settings — the orchestrator turns thinking on only when the user
// enabled it AND the turn warrants it (hard/math/proof/chart/email-
// retry). This supersedes v0.2.23's "orchestrator decides, no setting
// anywhere". Chart/graph requests still fetch the data first.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { VISION_MODEL, extractPhotoContext, findRecentPhotoTurn, isChartRequest, isHardQuestion, isPhotoReference, routeChatTurn } from '../../dist/main/orchestrator.js';

test('orchestrator: image turns go to the vision model + OCR, never remote', () => {
  const plan = routeChatTurn({ text: 'What do you see?', hasImage: true });
  assert.equal(plan.kind, 'vision');
  assert.equal(plan.visionModel, 'qwen2.5vl:3b');
  assert.equal(VISION_MODEL, 'qwen2.5vl:3b');
  assert.equal(plan.remote, false);
  assert.match(plan.steps.join(' '), /vision model/);
  assert.match(plan.steps.join(' '), /OCR/);
});

test('orchestrator: a hard image question thinks only when the user enabled thinking', () => {
  const enabled = routeChatTurn({ text: 'Solve this equation step by step: what is k?', hasImage: true, thinkingEnabled: true });
  assert.equal(enabled.kind, 'vision');
  assert.equal(enabled.thinking, true);
  // Same question, thinking not enabled: the turn still goes to vision,
  // but without a thinking pass.
  const disabled = routeChatTurn({ text: 'Solve this equation step by step: what is k?', hasImage: true });
  assert.equal(disabled.kind, 'vision');
  assert.equal(disabled.thinking, false);
});

test('orchestrator: uploaded file text goes through extraction first', () => {
  const plan = routeChatTurn({ text: 'Summarize this.', hasFileText: true });
  assert.equal(plan.kind, 'file');
  assert.equal(plan.visionModel, null);
  assert.equal(plan.remote, false);
  assert.match(plan.steps.join(' '), /extract text/);
});

test('orchestrator: hard questions think only when the user enabled thinking', () => {
  assert.equal(isHardQuestion('Why does the Gmail search return nothing for "legacy tennis"?'), true);
  assert.equal(isHardQuestion('How should I design the caching layer, and what are the trade-offs?'), true);
  // Thinking enabled: a hard question earns a thinking pass.
  const enabled = routeChatTurn({ text: 'Why does the Gmail search return nothing for "legacy tennis"?', thinkingEnabled: true });
  assert.equal(enabled.thinking, true);
  assert.equal(enabled.remote, false);
  // Default (not enabled): the same hard question answers directly.
  const disabled = routeChatTurn({ text: 'Why does the Gmail search return nothing for "legacy tennis"?' });
  assert.equal(disabled.thinking, false);
  assert.equal(disabled.kind, 'chat');
  assert.match(disabled.reason, /thinking is off in Settings/);
});

test('orchestrator: simple questions keep thinking off for speed', () => {
  assert.equal(isHardQuestion('hi'), false);
  assert.equal(isHardQuestion('What time is it?'), false);
  const plan = routeChatTurn({ text: 'What time is it?' });
  assert.equal(plan.kind, 'chat');
  assert.equal(plan.thinking, false);
  assert.equal(plan.remote, false);
});

test('orchestrator: thinking is off by default, even for hard questions (v0.2.24)', () => {
  // v0.2.24 supersedes v0.2.23: thinking is a user choice in Settings,
  // default off (too slow on the local GPU). A hard question, a chart
  // and an email search-and-retry task all stay thinking-off unless the
  // user enabled it — the routing itself does not change.
  const hard = routeChatTurn({ text: 'Why does the Gmail search return nothing for "legacy tennis"?' });
  assert.equal(hard.thinking, false);
  const chart = routeChatTurn({ text: 'show me the nvidia stock price in the last month in a graph' });
  assert.equal(chart.kind, 'chart');
  assert.equal(chart.thinking, false);
  assert.deepEqual(chart.priceHistory, { ticker: 'NVDA', company: 'NVIDIA', days: 30 });
  const email = routeChatTurn({ text: 'can you find any email from legacy tennis?' });
  assert.equal(email.kind, 'email');
  assert.equal(email.thinking, false);
  // A stray field named differently must not switch thinking on.
  const stray = routeChatTurn({ text: 'hi', thinkingSetting: true });
  assert.equal(stray.thinking, false);
  assert.equal(stray.kind, 'chat');
});

test('orchestrator: email search-and-retry tasks think only when thinking is enabled', () => {
  const enabled = routeChatTurn({ text: 'can you find any email from legacy tennis?', thinkingEnabled: true });
  assert.equal(enabled.kind, 'email');
  assert.equal(enabled.thinking, true);
  assert.equal(enabled.remote, false);
  assert.match(enabled.steps.join(' '), /retry/);
  const disabled = routeChatTurn({ text: 'can you find any email from legacy tennis?' });
  assert.equal(disabled.kind, 'email');
  assert.equal(disabled.thinking, false);
  assert.match(disabled.steps.join(' '), /retry/);
});

test('orchestrator: a plain greeting is not a search-and-retry task', () => {
  const plan = routeChatTurn({ text: 'hello' });
  assert.equal(plan.kind, 'chat');
  assert.equal(plan.thinking, false);
});

test('orchestrator: an NVDA price graph fetches the data first (v0.2.23, v0.2.24: main-process fetch, no web_search)', () => {
  const text = 'show me the nvidia stock price in the last month in a graph';
  assert.equal(isChartRequest(text), true);
  const plan = routeChatTurn({ text, thinkingEnabled: true });
  assert.equal(plan.kind, 'chart');
  assert.equal(plan.thinking, true);
  assert.equal(plan.remote, false);
  // v0.2.24: the main process fetches the series itself (Yahoo Finance),
  // so the plan no longer tells the model to web_search for prices.
  // v0.2.26: the chain is Yahoo first, Nasdaq on failure, and the APP
  // builds the chart + table itself — the model only writes commentary.
  assert.deepEqual(plan.priceHistory, { ticker: 'NVDA', company: 'NVIDIA', days: 30 });
  assert.match(plan.steps.join(' '), /fetch the NVDA price history \(30 days\) in the main process — Yahoo Finance first, Nasdaq if Yahoo fails/);
  assert.match(plan.steps.join(' '), /app builds the line chart \+ table from the fetched series itself/);
  assert.match(plan.steps.join(' '), /no web_search for prices/);
  assert.match(plan.steps.join(' '), /short commentary only/);
});

test('orchestrator: a flowchart request is a chart request', () => {
  assert.equal(isChartRequest('Draw a flowchart of the morning routine'), true);
  const plan = routeChatTurn({ text: 'Draw a flowchart of the morning routine' });
  assert.equal(plan.kind, 'chart');
  assert.match(plan.steps.join(' '), /web_search/);
});

test('orchestrator: a bar chart request is a chart request', () => {
  assert.equal(isChartRequest('Show me a bar chart of monthly sales'), true);
  assert.equal(routeChatTurn({ text: 'Show me a bar chart of monthly sales' }).kind, 'chart');
});

test('orchestrator: "the plot of the movie" is not a chart request', () => {
  assert.equal(isChartRequest('What is the plot of the movie?'), false);
  assert.equal(routeChatTurn({ text: 'What is the plot of the movie?' }).kind, 'chat');
});

test('orchestrator: "the graph of a function" in a math question is not a chart request', () => {
  assert.equal(isChartRequest('What is the graph of f(x) = x^2?'), false);
});

test('orchestrator: a math-function graph computes the points locally, never a stock fetch or a web search (v0.2.34)', () => {
  const plan = routeChatTurn({ text: 'I want you to draw the graph of y=x^x' });
  assert.equal(plan.kind, 'chart');
  assert.equal(plan.priceHistory, null);
  assert.ok(plan.mathFunction);
  assert.equal(plan.mathFunction.expression, 'x^x');
  assert.equal(plan.mathFunction.label, 'y = x^x');
  assert.equal(plan.mathFunction.parsed, true);
  assert.deepEqual(plan.mathFunction.domain, { min: 0, max: 5 });
  assert.match(plan.steps.join(' '), /compute the y = x\^x points in the main process/);
  assert.match(plan.steps.join(' '), /no web_search for a math graph/);
  assert.match(plan.reason, /compute the points locally/);
});

test('orchestrator: a stock chart still fetches the price history and never matches a math function (v0.2.34 regression)', () => {
  const plan = routeChatTurn({ text: 'show me the nvidia stock price in the last month in a graph' });
  assert.equal(plan.kind, 'chart');
  assert.deepEqual(plan.priceHistory, { ticker: 'NVDA', company: 'NVIDIA', days: 30 });
  assert.equal(plan.mathFunction, null);
});

// ---- v0.2.41: photo references resolve to the RECENT attachment (Scope C)
// The 2026-12-01 follow-up "solve the math question on the paper" called
// file_read_image with the hallucinated 'D:\OpenBuddy\path\to\the\math\
// question\image.png' instead of answering from the previous vision text.

const MATHCOUNTS_PHOTO_MESSAGE = {
  content:
    'What do you see in this photo?\n\n[Photo taken with the camera. Vision model (qwen2.5vl:3b) saw:\nFind the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 \u2212 x.\n]',
  attachments: [
    {
      kind: 'image',
      filename: 'photo.jpg',
      mimeType: 'image/jpeg',
      size: 1234,
      storedPath: 'chat-attachments/msg-1/photo.jpg',
    },
  ],
};

test('orchestrator isPhotoReference: "the paper / photo / image" references match', () => {
  assert.equal(isPhotoReference('solve the math question on the paper'), true);
  assert.equal(isPhotoReference('what is in the photo?'), true);
  assert.equal(isPhotoReference('read the problem in the picture'), true);
  assert.equal(isPhotoReference('the handwritten problem, what is the answer?'), true);
  assert.equal(isPhotoReference('look at the image again'), true);
});

test('orchestrator isPhotoReference: bare "solve it" and plain questions do not match', () => {
  assert.equal(isPhotoReference('solve it'), false);
  assert.equal(isPhotoReference('what is the capital of France?'), false);
  assert.equal(isPhotoReference('draw a picture of a cat'), false);
});

test('orchestrator routeChatTurn: the MATHCOUNTS follow-up routes as chat with photoReference set', () => {
  const plan = routeChatTurn({ text: 'solve the math question on the paper' });
  assert.equal(plan.kind, 'chat');
  assert.equal(plan.photoReference, true);
});

test('orchestrator routeChatTurn: a turn with its own image is not a photo reference', () => {
  const plan = routeChatTurn({ text: 'solve the math question on the paper', hasImage: true });
  assert.equal(plan.kind, 'vision');
  assert.ok(!plan.photoReference);
});

test('orchestrator extractPhotoContext: the current (vision-only) format parses', () => {
  const parsed = extractPhotoContext(MATHCOUNTS_PHOTO_MESSAGE.content);
  assert.ok(parsed);
  assert.equal(parsed.visionRefused, false);
  assert.ok(parsed.visionText.includes('x^81'), parsed.visionText);
  assert.equal(parsed.ocrText, '');
});

test('orchestrator extractPhotoContext: the pre-v0.2.41 format (vision + OCR dump) still parses', () => {
  const content =
    'What do you see in this photo?\n\n[Photo taken with the camera. Vision model (qwen2.5vl:3b) saw:\nThe equation is x^4 - 18x^3 + kx^2 + 200x - 1984 = 0.\nText visible in the photo (OCR):\nThe product of two of the four zeros is -32.\n]';
  const parsed = extractPhotoContext(content);
  assert.ok(parsed);
  assert.equal(parsed.visionRefused, false);
  assert.ok(parsed.visionText.includes('x^4'), parsed.visionText);
  assert.ok(parsed.ocrText.includes('-32'), parsed.ocrText);
});

test('orchestrator extractPhotoContext: a refused photo yields the OCR text as the fallback', () => {
  const content =
    'What do you see in this photo?\n\n[Photo taken with the camera. Vision model (gemma4:e4b) could not read this photo. Text visible in the photo (OCR):\n\u6e38\u6cf3\u8bad\u7ec3 \u661f\u671f\u4e00 6:00\n]';
  const parsed = extractPhotoContext(content);
  assert.ok(parsed);
  assert.equal(parsed.visionRefused, true);
  assert.equal(parsed.visionText, '');
  assert.ok(parsed.ocrText.includes('\u6e38\u6cf3\u8bad\u7ec3'), parsed.ocrText);
});

test('orchestrator extractPhotoContext: a message with no photo block returns null', () => {
  assert.equal(extractPhotoContext('What is the capital of France?'), null);
});

test('orchestrator findRecentPhotoTurn: resolves to the most recent photo turn + real path', () => {
  const messages = [
    { content: 'hello', attachments: [] },
    MATHCOUNTS_PHOTO_MESSAGE,
    { content: 'what is the capital of France?', attachments: [] },
  ];
  const found = findRecentPhotoTurn(messages);
  assert.ok(found);
  assert.ok(found.visionText.includes('x^81'), found.visionText);
  assert.equal(found.storedPath, 'chat-attachments/msg-1/photo.jpg');
});

test('orchestrator findRecentPhotoTurn: no earlier photo turn returns null', () => {
  assert.equal(findRecentPhotoTurn([{ content: 'hello', attachments: [] }]), null);
  assert.equal(findRecentPhotoTurn([]), null);
});
