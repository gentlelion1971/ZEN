// Unit tests for the Ollama client (src/main/ollama.ts): base-URL normalization.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mapOllamaChatError, normalizeOllamaBaseUrl, parseOllamaChatEvent } from '../../dist/main/ollama.js';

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
