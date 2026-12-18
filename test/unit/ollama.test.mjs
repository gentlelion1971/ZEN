// Unit tests for the Ollama client (src/main/ollama.ts): base-URL normalization.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ollamaChatStream, mapOllamaChatError, normalizeOllamaBaseUrl, parseOllamaChatEvent } from '../../dist/main/ollama.js';

test('parseOllamaChatEvent: thinking text is captured, not discarded', () => {
  const evt = parseOllamaChatEvent({ message: { thinking: 'First, check the inbox. ', content: 'Hello' } });
  assert.equal(evt.thinking, 'First, check the inbox. ');
  assert.equal(evt.content, 'Hello');
  assert.deepEqual(evt.toolCalls, []);
});

test('parseOllamaChatEvent: events without thinking yield empty thinking', () => {
  const evt = parseOllamaChatEvent({ message: { content: 'Hi' } });
  assert.equal(evt.thinking, '');
  assert.equal(evt.content, 'Hi');
});

test('parseOllamaChatEvent: tool calls pass through', () => {
  const calls = [{ function: { name: 'email_list_inbox', arguments: { accountId: 'a1' } } }];
  const evt = parseOllamaChatEvent({ message: { tool_calls: calls } });
  assert.deepEqual(evt.toolCalls, calls);
});

test('normalizeOllamaBaseUrl: 0.0.0.0 becomes 127.0.0.1 with scheme and port', () => {
  assert.equal(normalizeOllamaBaseUrl('0.0.0.0'), 'http://127.0.0.1:11434');
});

test('normalizeOllamaBaseUrl: bare host gets scheme and default port', () => {
  assert.equal(normalizeOllamaBaseUrl('127.0.0.1'), 'http://127.0.0.1:11434');
  assert.equal(normalizeOllamaBaseUrl('192.168.1.5:11434'), 'http://192.168.1.5:11434');
});

test('normalizeOllamaBaseUrl: full URLs pass through, empty falls back to localhost', () => {
  assert.equal(normalizeOllamaBaseUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
  assert.equal(normalizeOllamaBaseUrl('https://ollama.example.com:11434'), 'https://ollama.example.com:11434');
  assert.equal(normalizeOllamaBaseUrl(''), 'http://127.0.0.1:11434');
  assert.equal(normalizeOllamaBaseUrl(undefined), 'http://127.0.0.1:11434');
});

test('mapOllamaChatError: a 404 is "not loaded — reloading", never "may have been removed" (v0.2.35)', () => {
  const mapped = mapOllamaChatError('Ollama chat failed (404). Is Ollama running with model qwen3:14b?');
  assert.equal(mapped?.code, 404);
  assert.match(mapped?.userMessage ?? '', /was not loaded/);
  assert.match(mapped?.userMessage ?? '', /reloading it now/);
  assert.doesNotMatch(mapped?.userMessage ?? '', /may have been removed/);
  assert.doesNotMatch(mapped?.userMessage ?? '', /Ollama chat failed/);
});

test('mapOllamaChatError: a 500 is the graphics driver, and says to restart the PC (v0.2.35)', () => {
  const mapped = mapOllamaChatError('Ollama chat failed (500). Is Ollama running with model qwen3:14b?');
  assert.equal(mapped?.code, 500);
  assert.match(mapped?.userMessage ?? '', /graphics driver failed to start the chat model/);
  assert.match(mapped?.userMessage ?? '', /restarting the PC/);
  assert.doesNotMatch(mapped?.userMessage ?? '', /may have been removed/);
});

test("mapOllamaChatError: any other status keeps the old could-not-be-reached line (v0.2.35)", () => {
  const mapped = mapOllamaChatError('Ollama chat failed (503). Is Ollama running with model qwen3:14b?');
  assert.equal(mapped?.code, 503);
  assert.match(mapped?.userMessage ?? '', /couldn't be reached/);
  assert.doesNotMatch(mapped?.userMessage ?? '', /Ollama chat failed/);
});

test('mapOllamaChatError: a non-Ollama error passes through as null (v0.2.35)', () => {
  assert.equal(mapOllamaChatError('connection refused'), null);
  assert.equal(mapOllamaChatError('The chat model was not loaded — I am reloading it now.'), null);
});

function streamChat(t, chunks, options = {}, cancel) {
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Buffer.from(chunk));
      if (!cancel) controller.close();
    },
    cancel,
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(body));
  return ollamaChatStream({ model: 'mock', messages: [], ...options });
}

test('Ollama preserves split UTF-8, CRLF and a terminal event without LF', async t => {
  const data = Buffer.from('{"message":{"content":"\u4f60\u597d"}}\r\n\n{"message":{"thinking":"😀"},"done":true}');
  const chunks = Array.from(data, byte => [byte]);
  const tokens = [];
  const result = await streamChat(t, chunks, { requireDone: true, onToken: token => tokens.push(token) });
  assert.deepEqual(result, { content: '\u4f60\u597d', thinking: '😀', toolCalls: [] });
  assert.deepEqual(tokens, ['\u4f60\u597d']);
});

test('Ollama retires at done and cancels a still-open response', async t => {
  let cancelled = false;
  const result = await streamChat(t, ['{"done":true}\ninvalid\n'], {}, () => { cancelled = true; });
  assert.equal(cancelled, true);
  assert.equal(result.content, '');
});

test('Ollama rejects a malformed record without exposing its content', async t => {
  await assert.rejects(streamChat(t, ['{"message":{"content":"private"\n{"done":true}\n']),
    { message: 'Ollama: malformed stream record' });
});

test('Ollama rejects oversized records across chunks and releases the stream', async t => {
  let cancelled = false;
  await assert.rejects(streamChat(t, [Buffer.alloc(4 * 1024 * 1024), 'x'], {}, () => { cancelled = true; }),
    /record exceeds/);
  assert.equal(cancelled, true);
});

test('Ollama refuses a tool call from a stream that ends before done', async t => {
  const call = { function: { name: 'example', arguments: {} } };
  await assert.rejects(streamChat(t, [JSON.stringify({ message: { tool_calls: [call] } })]), /incomplete stream/);
});

test('Ollama refuses a length-truncated response on a tool-enabled turn', async t => {
  await assert.rejects(streamChat(t, ['{"done":true,"done_reason":"length"}\n'], {
    tools: [{ type: 'function', function: { name: 'example', description: '', parameters: {} } }],
  }), /output truncated/);
});
