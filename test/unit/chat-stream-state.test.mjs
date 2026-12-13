// Unit tests for the v0.2.17 per-chat stream state
// (src/main/chat-stream-state.ts): while chat A is still streaming an
// answer, opening a new chat B must show an empty, usable chat — never
// A's half-finished text, never disabled controls — and A's answer must
// still land in A when it finishes.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_CHAT_STREAM_ENTRY,
  appendChatThinking,
  appendChatToken,
  chatStreamEntry,
  emptyChatStreamState,
  finishChatTurn,
  isChatRunning,
  startChatTurn,
  stopChatTurn,
} from '../../dist/main/chat-stream-state.js';

// The user's exact scenario on 2026-11-29: chat A is streaming an
// answer and he clicks "+ New chat" mid-stream.
const A = 'chat-a';
const B = 'chat-b';

test('chat-stream-state: a fresh chat has no running turn and no partial text', () => {
  const state = emptyChatStreamState();
  assert.deepEqual(chatStreamEntry(state, A), EMPTY_CHAT_STREAM_ENTRY);
  assert.equal(isChatRunning(state, A), false);
  assert.deepEqual(chatStreamEntry(state, null), EMPTY_CHAT_STREAM_ENTRY);
});

test('chat-stream-state: startChatTurn marks only that chat running, buffers empty', () => {
  const state = startChatTurn(emptyChatStreamState(), A);
  assert.equal(isChatRunning(state, A), true);
  assert.equal(chatStreamEntry(state, A).streamed, '');
  assert.equal(chatStreamEntry(state, A).thinking, '');
  assert.equal(isChatRunning(state, B), false);
});

test('chat-stream-state: the user case — B is empty and usable while A streams', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'Hello, ');
  state = appendChatToken(state, A, 'world');
  state = appendChatThinking(state, A, 'reasoning…');
  // A shows its own live output…
  assert.equal(chatStreamEntry(state, A).streamed, 'Hello, world');
  assert.equal(chatStreamEntry(state, A).thinking, 'reasoning…');
  assert.equal(isChatRunning(state, A), true);
  // …and B, opened mid-stream, shows nothing of A's and is not busy.
  assert.deepEqual(chatStreamEntry(state, B), EMPTY_CHAT_STREAM_ENTRY);
  assert.equal(isChatRunning(state, B), false);
});

test('chat-stream-state: A finishing leaves B usable and does not touch B', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'half-finished');
  state = finishChatTurn(state, A);
  assert.deepEqual(chatStreamEntry(state, A), EMPTY_CHAT_STREAM_ENTRY);
  assert.deepEqual(chatStreamEntry(state, B), EMPTY_CHAT_STREAM_ENTRY);
  // B can start its own turn afterwards.
  state = startChatTurn(state, B);
  assert.equal(isChatRunning(state, B), true);
  assert.equal(isChatRunning(state, A), false);
});

test('chat-stream-state: two chats can stream at once, each keeping its own text', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = startChatTurn(state, B);
  state = appendChatToken(state, A, 'aaa');
  state = appendChatToken(state, B, 'bbb');
  assert.equal(chatStreamEntry(state, A).streamed, 'aaa');
  assert.equal(chatStreamEntry(state, B).streamed, 'bbb');
  state = finishChatTurn(state, A);
  assert.equal(chatStreamEntry(state, B).streamed, 'bbb');
  assert.equal(isChatRunning(state, B), true);
});

test('chat-stream-state: switching back to a still-streaming chat shows its live output again', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'still going');
  // View B (empty), then view A again: A's buffer is intact.
  assert.deepEqual(chatStreamEntry(state, B), EMPTY_CHAT_STREAM_ENTRY);
  assert.equal(chatStreamEntry(state, A).streamed, 'still going');
  assert.equal(isChatRunning(state, A), true);
});

test('chat-stream-state: finishing twice is a no-op — a late agent:done cannot re-lock', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'done soon');
  const finished = finishChatTurn(state, A);
  const finishedAgain = finishChatTurn(finished, A);
  assert.deepEqual(finishedAgain, finished);
  assert.deepEqual(chatStreamEntry(finishedAgain, A), EMPTY_CHAT_STREAM_ENTRY);
  // Finishing a chat that never ran is also a no-op.
  assert.deepEqual(finishChatTurn(emptyChatStreamState(), B), emptyChatStreamState());
});

test('chat-stream-state: stop unlocks immediately but keeps the partial text', () => {
  // v0.2.19 (user-reported): Stop means "halt and give control back",
  // not "discard what was already output". Stopping a streaming turn
  // unlocks the controls but keeps the streamed answer and thinking text
  // on screen; the following agent:done clears them once the message
  // list reloads with the partial the main process saved on abort.
  const stopped = stopChatTurn(emptyChatStreamState(), B);
  assert.deepEqual(chatStreamEntry(stopped, B), EMPTY_CHAT_STREAM_ENTRY);
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'partial answer');
  state = appendChatThinking(state, A, 'some thought');
  state = stopChatTurn(state, A);
  assert.equal(isChatRunning(state, A), false);
  assert.equal(chatStreamEntry(state, A).streamed, 'partial answer');
  assert.equal(chatStreamEntry(state, A).thinking, 'some thought');
});

test('chat-stream-state: stopping twice keeps the text and stays unlocked', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'partial');
  state = stopChatTurn(state, A);
  const stoppedAgain = stopChatTurn(state, A);
  assert.deepEqual(stoppedAgain, state);
  assert.equal(chatStreamEntry(stoppedAgain, A).streamed, 'partial');
  assert.equal(isChatRunning(stoppedAgain, A), false);
});

test('chat-stream-state: done after stop clears the kept text (shown exactly once)', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'partial answer');
  state = stopChatTurn(state, A);
  assert.equal(chatStreamEntry(state, A).streamed, 'partial answer');
  state = finishChatTurn(state, A);
  assert.deepEqual(chatStreamEntry(state, A), EMPTY_CHAT_STREAM_ENTRY);
});

test('chat-stream-state: a new turn after stop resets the kept buffers', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'old answer');
  state = appendChatThinking(state, A, 'old thought');
  state = stopChatTurn(state, A);
  state = startChatTurn(state, A);
  assert.equal(chatStreamEntry(state, A).streamed, '');
  assert.equal(chatStreamEntry(state, A).thinking, '');
  assert.equal(isChatRunning(state, A), true);
});

test('chat-stream-state: a token after finish re-marks the chat running (stop-then-send race)', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = stopChatTurn(state, A);
  // The user sends a new message before the old turn's agent:done
  // arrives; the late done clears the flag, but the new turn's first
  // token sets it again instead of leaving the UI idle mid-answer.
  state = startChatTurn(state, A);
  state = finishChatTurn(state, A);
  state = appendChatToken(state, A, 'new turn');
  assert.equal(isChatRunning(state, A), true);
  assert.equal(chatStreamEntry(state, A).streamed, 'new turn');
});

test('chat-stream-state: a new turn resets the previous turn buffers', () => {
  let state = startChatTurn(emptyChatStreamState(), A);
  state = appendChatToken(state, A, 'old answer');
  state = appendChatThinking(state, A, 'old thought');
  state = finishChatTurn(state, A);
  state = startChatTurn(state, A);
  assert.equal(chatStreamEntry(state, A).streamed, '');
  assert.equal(chatStreamEntry(state, A).thinking, '');
  assert.equal(isChatRunning(state, A), true);
});

test('chat-stream-state: empty tokens change nothing', () => {
  const state = startChatTurn(emptyChatStreamState(), A);
  assert.deepEqual(appendChatToken(state, A, ''), state);
  assert.deepEqual(appendChatThinking(state, A, ''), state);
});
