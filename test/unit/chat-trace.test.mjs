// Unit tests for the v0.2.24 Q&A outline + activity trace panel
// (src/main/chat-trace.ts, src/main/trace-store.ts): the outline is
// built from a chat's stored messages, one item per user turn; the
// trace records a turn's plan, thinking, tools, downloads and files
// and survives a restart through turn-traces.jsonl.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildOutline,
  downloadsInWindow,
  formatDurationMs,
  newTurnTrace,
  noToolReason,
  questionSnippet,
  traceAddFile,
  traceAddModel,
  traceAddThinking,
  traceAddTool,
  traceFinish,
  traceSetAnswerSource,
  traceSetProgress,
} from '../../dist/main/chat-trace.js';
import { TraceStore } from '../../dist/main/trace-store.js';

function msg(id, chatId, role, content) {
  return { id, chatId, role, content, createdAt: '2026-11-29T10:00:00.000Z' };
}

test('chat-trace: questionSnippet strips the attachment context blocks', () => {
  assert.equal(questionSnippet('Show me a bar chart of sales'), 'Show me a bar chart of sales');
  assert.equal(
    questionSnippet('<photo:camera-20261129-100000.jpg>\nDescribe what you see'),
    'Describe what you see',
  );
  assert.equal(
    questionSnippet('[Uploaded document "report.pdf":\ntext here\n]\nSummarize this'),
    'Summarize this',
  );
  assert.equal(questionSnippet('   '), '(empty question)');
});

test('chat-trace: questionSnippet truncates long questions with an ellipsis', () => {
  const long = 'x'.repeat(100);
  const snippet = questionSnippet(long);
  assert.equal(snippet.length, 64);
  assert.ok(snippet.endsWith('…'));
});

test('chat-trace: the trace keeps the photo context marker even though the bubble hides it (v0.2.41)', () => {
  // The user bubble hides the camera-photo context block, but the
  // stored message — and the trace built from it — still carry it, so
  // the trace panel can show the photo turn was a vision turn.
  const snippet = questionSnippet(
    'What do you see in this photo?\n\n[Photo taken with the camera. Vision model (qwen2.5vl:3b) saw:\nFind the remainder when x^81 is divided by x^3 \u2212 x.\n]',
  );
  assert.ok(snippet.startsWith('What do you see in this photo?'), snippet);
  assert.ok(snippet.includes('Photo taken'), snippet);
});

test('chat-trace: buildOutline pairs each user turn with its answer', () => {
  const messages = [
    msg('u1', 'c1', 'user', 'What is 2 + 2?'),
    msg('a1', 'c1', 'assistant', '4'),
    msg('u2', 'c1', 'user', 'Show me a bar chart'),
    msg('a2', 'c1', 'assistant', 'Here is the chart'),
    msg('u3', 'c1', 'user', 'And a pie chart?'),
  ];
  const outline = buildOutline(messages);
  assert.equal(outline.length, 3);
  assert.deepEqual(outline[0], { userMessageId: 'u1', answerMessageId: 'a1', question: 'What is 2 + 2?', index: 0 });
  assert.deepEqual(outline[1], { userMessageId: 'u2', answerMessageId: 'a2', question: 'Show me a bar chart', index: 1 });
  assert.deepEqual(outline[2], { userMessageId: 'u3', answerMessageId: null, question: 'And a pie chart?', index: 2 });
});

test('chat-trace: buildOutline skips error bubbles and non-chat roles', () => {
  const messages = [
    msg('u1', 'c1', 'user', 'Hello'),
    msg('err-123', 'c1', 'assistant', 'Error: something broke'),
    msg('a1', 'c1', 'assistant', 'Hello back'),
    msg('s1', 'c1', 'system', 'You are ZEN'),
  ];
  const outline = buildOutline(messages);
  assert.equal(outline.length, 1);
  assert.equal(outline[0].answerMessageId, 'a1');
});

test('chat-trace: a trace accumulates tools, thinking and files, then finishes', () => {
  const plan = { kind: 'chart', thinking: true, model: 'qwen3:14b (local Ollama model)', reason: 'chart request' };
  let trace = newTurnTrace('u1', 'c1', 'Show me the nvidia stock price in a graph', plan, 1000);
  assert.equal(trace.outcome, 'running');
  assert.equal(trace.question, 'Show me the nvidia stock price in a graph');
  trace = traceAddTool(trace, { name: 'web_search', ok: true, durationMs: 1200, ts: 1500 });
  trace = traceAddTool(trace, { name: 'web_lookup', ok: false, error: 'timeout', durationMs: 5000, ts: 2000 });
  trace = traceAddThinking(trace, 'Need a series of dated points, not one price. ');
  trace = traceAddFile(trace, { name: 'report.docx', path: 'D:\\ZEN Files\\report.docx', ts: 2500 });
  trace = traceFinish(trace, 'done', undefined, 6000);
  assert.equal(trace.tools.length, 2);
  assert.equal(trace.tools[1].ok, false);
  assert.equal(trace.tools[1].error, 'timeout');
  assert.ok(trace.thinking.includes('dated points'));
  assert.equal(trace.files.length, 1);
  assert.equal(trace.outcome, 'done');
  assert.equal(trace.endedAt, 6000);
});

test('chat-trace: thinking is capped so a long stream cannot grow the trace forever', () => {
  const plan = { kind: 'chat', thinking: true, model: 'm', reason: 'r' };
  let trace = newTurnTrace('u1', 'c1', 'hi', plan, 0);
  trace = traceAddThinking(trace, 'x'.repeat(5000));
  assert.ok(trace.thinking.length <= 4000);
});

test('chat-trace: downloadsInWindow keeps only downloads from the turn', () => {
  const downloads = [
    { kind: 'vision', label: 'qwen2.5vl:3b', state: 'ready', ts: 500 },
    { kind: 'browser', label: 'Playwright Chromium', state: 'downloading', ts: 1500 },
    { kind: 'voice', label: 'Voice files', state: 'ready', ts: 9000 },
  ];
  const inWindow = downloadsInWindow(downloads, 1000, 3000);
  assert.equal(inWindow.length, 1);
  assert.equal(inWindow[0].kind, 'browser');
  // A running turn (no end yet) matches downloads up to now.
  assert.equal(downloadsInWindow(downloads, 1000, null).length, 2);
});

test('chat-trace: formatDurationMs stays readable', () => {
  assert.equal(formatDurationMs(250), '250 ms');
  assert.equal(formatDurationMs(2500), '2.5 s');
  assert.equal(formatDurationMs(125000), '2 min 5 s');
});

test('trace-store: turns and downloads round-trip through the file and reload', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-test-'));
  try {
    const store = new TraceStore(dir);
    store.load();
    assert.deepEqual(store.tracesForChat('c1'), []);
    const plan = { kind: 'web', thinking: false, model: 'm', reason: 'r' };
    const trace = traceFinish(newTurnTrace('u1', 'c1', 'What is the weather?', plan, 1000), 'done', undefined, 2000);
    store.recordTurn(trace);
    store.recordDownload({ kind: 'browser', label: 'Playwright Chromium', state: 'ready', message: 'Browser is ready', ts: 1500 });
    // Same turn recorded again (e.g. a late finish) replaces, not duplicates.
    store.recordTurn({ ...trace, outcome: 'done' });
    const reloaded = new TraceStore(dir);
    reloaded.load();
    const traces = reloaded.tracesForChat('c1');
    assert.equal(traces.length, 1);
    assert.equal(traces[0].turnId, 'u1');
    assert.equal(traces[0].question, 'What is the weather?');
    assert.equal(traces[0].downloads.length, 1);
    assert.equal(traces[0].downloads[0].kind, 'browser');
    assert.equal(traces[0].downloads[0].state, 'ready');
    assert.deepEqual(reloaded.tracesForChat('other-chat'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('trace-store: corrupt lines are skipped, never fatal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'turn-traces.jsonl'), 'not json\n{"type":"turn","trace":null}\n{"type":"download","download":{"kind":"vision","label":"qwen2.5vl:3b","state":"ready","ts":1}}\n', 'utf-8');
    const store = new TraceStore(dir);
    store.load();
    assert.equal(store.allDownloads().length, 1);
    assert.equal(store.tracesForChat('c1').length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat-trace: model lifecycle events accumulate in order (v0.2.35)', () => {
  const plan = { kind: 'image', thinking: false, model: 'qwen3:14b (local Ollama model)', reason: 'picture request' };
  let trace = newTurnTrace('u1', 'c1', "draw a beautify office lady's front face", plan, 1000);
  assert.deepEqual(trace.models, []);
  trace = traceAddModel(trace, { kind: 'offloaded', name: 'qwen3:14b', detail: 'offloaded — freed VRAM for the picture model', ts: 1100 });
  trace = traceAddModel(trace, { kind: 'loaded', name: 'Stable Diffusion 1.5', detail: 'loaded — drawing the picture', ts: 1200 });
  trace = traceAddModel(trace, { kind: 'reloaded', name: 'qwen3:14b', detail: 'reloaded after the picture', ts: 5000 });
  trace = traceAddModel(trace, { kind: 'loaded', name: 'qwen3:14b', detail: 'answered this turn', ts: 5100 });
  assert.equal(trace.models.length, 4);
  assert.deepEqual(
    trace.models.map((m) => m.kind),
    ['offloaded', 'loaded', 'reloaded', 'loaded'],
  );
  assert.equal(trace.models[0].name, 'qwen3:14b');
  assert.equal(trace.models[1].name, 'Stable Diffusion 1.5');
});

test('chat-trace: traceAddModel tolerates a trace persisted before v0.2.35 (no models array)', () => {
  const plan = { kind: 'chat', thinking: false, model: 'm', reason: 'r' };
  const old = newTurnTrace('u1', 'c1', 'Hello', plan, 1000);
  delete old.models;
  const updated = traceAddModel(old, { kind: 'loaded', name: 'qwen3:14b', detail: 'answered this turn', ts: 1100 });
  assert.equal(updated.models.length, 1);
  assert.equal(updated.models[0].kind, 'loaded');
});

test('chat-trace: answer source records which code path answered (v0.2.35)', () => {
  const plan = { kind: 'image', thinking: false, model: 'm', reason: 'r' };
  let trace = newTurnTrace('u1', 'c1', 'draw a cat', plan, 1000);
  assert.equal(trace.answerSource, undefined);
  trace = traceSetAnswerSource(trace, 'deterministic');
  assert.equal(trace.answerSource, 'deterministic');
  const done = traceFinish(trace, 'done', undefined, 2000);
  assert.equal(done.answerSource, 'deterministic');
});

test('chat-trace: noToolReason never leaves a bare (0) (v0.2.35)', () => {
  const plan = { kind: 'chat', thinking: false, model: 'm', reason: 'r' };
  // A tool ran — no reason needed.
  let trace = traceAddTool(newTurnTrace('u1', 'c1', 'hi', plan, 1000), { name: 'web_search', ok: true, ts: 1100 });
  assert.equal(noToolReason(trace), null);
  // No tool, picture model waiting — name the missing model.
  trace = traceAddModel(newTurnTrace('u2', 'c1', 'draw a dog', { ...plan, kind: 'image' }, 1000), {
    kind: 'waiting',
    name: 'Stable Diffusion 1.5',
    detail: 'not ready yet — still downloading in the background; ask me to draw the picture again when it is ready',
    ts: 1100,
  });
  assert.equal(noToolReason(trace), 'No tool ran — Stable Diffusion 1.5 is not ready yet.');
  // No tool, picture turn, no waiting event — the picture could not be drawn yet.
  trace = newTurnTrace('u3', 'c1', 'draw a dog', { ...plan, kind: 'image' }, 1000);
  assert.equal(noToolReason(trace), 'No tool ran — the picture could not be drawn yet.');
  // No tool, ordinary chat turn — the existing wording is kept.
  trace = newTurnTrace('u4', 'c1', 'hello', plan, 1000);
  assert.equal(noToolReason(trace), 'No tools used — answered from the chat model alone.');
});

test('chat-trace: progress is one coalesced right-panel line, never appended spam', () => {
  let trace = newTurnTrace('t1', 'c1', 'open the files', { kind: 'computer', thinking: false, model: 'm', reason: 'r' });
  for (const n of [367000, 368000, 390000]) trace = traceSetProgress(trace, `File search: ${n} files scanned`);
  assert.equal(trace.progress, 'File search: 390000 files scanned');
  assert.equal(trace.thinking, '');
  // Same message is a no-op (throttle-friendly identity).
  assert.equal(traceSetProgress(trace, trace.progress), trace);
});

test('chat-trace: repeated progress-style thinking lines replace, not append', () => {
  let trace = newTurnTrace('t1', 'c1', 'open the files', { kind: 'computer', thinking: false, model: 'm', reason: 'r' });
  trace = traceAddThinking(trace, 'Planning.\n');
  for (const n of [367000, 368000, 390000]) trace = traceAddThinking(trace, `File search: ${n} files scanned\n`);
  assert.equal(trace.thinking, 'Planning.\nFile search: 390000 files scanned\n');
});
