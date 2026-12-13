// Unit tests for sidebar chat search (v0.2.35, src/main/store.ts):
// the search matches chat TITLES and MESSAGE CONTENT. The bug was
// that the sidebar only checked titles, so "lady" in "draw a beautify
// office lady's front face…" (chat titled "can you draw a cat") could
// never match and the sidebar said "No chats match."
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addMessage, archiveChat, createChat, initDb, listChats, messageSearchSnippet, searchChats } from '../../dist/main/store.js';

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-search-test-'));
  initDb(dir);
  return dir;
}

test('chat-search: a word only in a message finds the chat, with a snippet', () => {
  const dir = tempDb();
  try {
    const cat = createChat('can you draw a cat', null);
    addMessage(cat.id, 'user', "draw a beautify office lady's front face, I want to use it as avatar for openbuddy");
    addMessage(cat.id, 'assistant', 'Here is the picture you asked for.');
    const other = createChat('what is 1 + 1', null);
    addMessage(other.id, 'user', 'what is 1 + 1');
    const results = searchChats('lady');
    assert.equal(results.length, 1);
    assert.equal(results[0].id, cat.id);
    assert.equal(results[0].title, 'can you draw a cat');
    assert.ok(results[0].snippet !== null);
    assert.match(results[0].snippet, /lady/);
    assert.match(results[0].snippet, /office lady/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat-search: a title match finds the chat with no snippet', () => {
  const dir = tempDb();
  try {
    const cat = createChat('can you draw a cat', null);
    addMessage(cat.id, 'user', 'draw a cat');
    const results = searchChats('cat');
    assert.equal(results.length, 1);
    assert.equal(results[0].id, cat.id);
    assert.equal(results[0].snippet, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat-search: a word in no title and no message matches nothing', () => {
  const dir = tempDb();
  try {
    const cat = createChat('can you draw a cat', null);
    addMessage(cat.id, 'user', "draw a beautify office lady's front face");
    assert.deepEqual(searchChats('zzznope'), []);
    assert.deepEqual(searchChats('giraffe'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat-search: archived chats never match, and the match is case-insensitive', () => {
  const dir = tempDb();
  try {
    const cat = createChat('can you draw a cat', null);
    addMessage(cat.id, 'user', "draw a beautify office lady's front face");
    // Case-insensitive: "LADY" finds the same chat.
    assert.equal(searchChats('LADY').length, 1);
    assert.equal(searchChats('Lady').length, 1);
    // Archiving removes it from results entirely.
    archiveChat(cat.id, true);
    assert.deepEqual(searchChats('lady'), []);
    assert.deepEqual(searchChats('cat'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat-search: an empty query lists every unarchived chat, no snippets', () => {
  const dir = tempDb();
  try {
    createChat('can you draw a cat', null);
    createChat('what is 1 + 1', null);
    const results = searchChats('   ');
    assert.equal(results.length, 2);
    assert.ok(results.every((r) => r.snippet === null));
    assert.equal(listChats(undefined).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat-search: LIKE wildcards in the query match themselves, not everything', () => {
  const dir = tempDb();
  try {
    const cat = createChat('can you draw a cat', null);
    addMessage(cat.id, 'user', 'draw a cat');
    // "%" alone must not match every chat.
    assert.deepEqual(searchChats('%'), []);
    assert.deepEqual(searchChats('_'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat-search: messageSearchSnippet centers on the match and strips context blocks', () => {
  assert.equal(messageSearchSnippet('', 'lady'), null);
  assert.equal(messageSearchSnippet('hello world', 'lady'), null);
  assert.equal(messageSearchSnippet('hello world', '  '), null);
  const exact = messageSearchSnippet("draw a beautify office lady's front face", 'lady');
  assert.ok(exact !== null && exact.includes('lady'));
  // A long message is windowed around the match, with ellipses.
  const long = `${'filler '.repeat(20)}office lady${' filler'.repeat(20)}`;
  const snipped = messageSearchSnippet(long, 'lady');
  assert.ok(snipped !== null);
  assert.ok(snipped.startsWith('…'));
  assert.ok(snipped.endsWith('…'));
  assert.ok(snipped.length < long.length);
  // The <photo:...> context block is stripped before matching.
  const withPhoto = '<photo:camera-20261129-100000.jpg>\nDescribe what you see';
  assert.equal(messageSearchSnippet(withPhoto, 'photo'), null);
  assert.ok((messageSearchSnippet(withPhoto, 'describe') ?? '').includes('Describe'));
});
