// Regression tests for the 2026-12-16 owner Windows report:
// "can you convert all chats history in a pdf?" entered document
// execution, processed each message as a document unit, and answered
// that it had no access to chat history and could not create a PDF.
// Chat-history export is deterministic local file work: verbatim text
// from the store, no document pipeline, no model rewriting.
// All code, comments and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseChatExportRequest, buildChatExportParagraphs, chunkVerbatim } from '../../dist/main/chat-export.js';
import { filesTools, extractPdfText, extractDocxText } from '../../dist/main/tools/files.js';
import { MAIN_CHAT_PERMISSIONS } from '../../dist/main/tools/types.js';
import { resolveOutputFolder } from '../../dist/main/output-folder.js';

const MAIN_CTX = () => ({ projectId: null, permissions: MAIN_CHAT_PERMISSIONS, createdFiles: [] });
const pdfTool = filesTools.find((t) => t.name === 'file_create_pdf');
const docxTool = filesTools.find((t) => t.name === 'file_create_docx');

fs.statfsSync = () => ({ bavail: 100, bsize: 1024 * 1024 * 1024 });

function cleanupOutputFolder() {
  try { fs.rmSync(resolveOutputFolder().folder, { recursive: true, force: true }); } catch { /* gone */ }
  try { fs.rmSync(path.join(`/tmp/zen-test-user-data-${process.pid}`, 'output-folder.json'), { force: true }); } catch { /* gone */ }
}

const CHATS = [
  {
    title: 'Walmart shoes',
    createdAt: '2026-12-16T17:40:00.000Z',
    updatedAt: '2026-12-16T17:43:00.000Z',
    messages: [
      { role: 'user', content: 'can you open the www.walmart.com so I can shop online?', createdAt: '2026-12-16T17:40:00.000Z' },
      { role: 'assistant', content: 'I verified that the website loaded in a separate browser window.', createdAt: '2026-12-16T17:41:00.000Z' },
      { role: 'system', content: 'internal system row must not export', createdAt: '2026-12-16T17:41:30.000Z' },
    ],
  },
  {
    title: '\u7ffb\u8bd1\u957f\u6587',
    createdAt: '2026-12-16T16:30:00.000Z',
    updatedAt: '2026-12-16T16:34:00.000Z',
    messages: [
      { role: 'user', content: 'Translate the above text to Chinese', createdAt: '2026-12-16T16:30:00.000Z' },
      { role: 'assistant', content: '\u7136\u800c，\u6545\u4e8b\u4e2d\u6700\u4e3a\u5f15\u4eba\u6ce8\u76ee\u7684\u65b9\u9762\u662f\u4e24\u540d\u5b9e\u4f53\u7684\u63d0\u8bae。\u8d44\u6599\u6765\u6e90：1990 \u5e74 8 \u6708。', createdAt: '2026-12-16T16:34:00.000Z' },
    ],
  },
];

test('parse: all chats history to pdf is an all-scope pdf export', () => {
  assert.deepEqual(parseChatExportRequest('can you convert all chats history in a pdf?'),
    { scope: 'all', formats: ['pdf'] });
  assert.deepEqual(parseChatExportRequest('export this chat to a word document and pdf'),
    { scope: 'current', formats: ['pdf', 'docx'] });
  assert.deepEqual(parseChatExportRequest('\u628a\u5168\u90e8\u804a\u5929\u8bb0\u5f55\u5bfc\u51fa\u6210 PDF'),
    { scope: 'all', formats: ['pdf'] });
  assert.deepEqual(parseChatExportRequest('export every conversation to pdf'),
    { scope: 'all', formats: ['pdf'] });
});

test('parse: ambiguous history phrasing defaults to current chat only', () => {
  for (const text of [
    'export my chat history',
    'save all chat in the channel to a pdf file',
    'create a pdf file for the chat history we have so far',
    'export the chat history to pdf',
    '\u628a\u804a\u5929\u8bb0\u5f55\u5bfc\u51fa\u6210 PDF',
  ]) {
    assert.deepEqual(parseChatExportRequest(text), { scope: 'current', formats: ['pdf'] }, text);
  }
});

test('parse: summaries and unrelated requests are not exports', () => {
  assert.equal(parseChatExportRequest('summarize my chat history'), null);
  assert.equal(parseChatExportRequest('what did we talk about in this chat?'), null);
  assert.equal(parseChatExportRequest('convert this text to a pdf'), null);
  assert.equal(parseChatExportRequest('x'.repeat(400) + ' export all chats history to pdf'), null);
});

test('all-chats export paragraphs carry every title and message verbatim', () => {
  const { paragraphs, messageCount } = buildChatExportParagraphs(CHATS, 'all', '2026-12-16T17:49:00.000Z');
  assert.equal(messageCount, 4);
  const joined = paragraphs.join('\n');
  assert.match(joined, /all conversations/);
  assert.match(joined, /2 conversation\(s\), 4 message\(s\)/);
  for (const chat of CHATS) {
    assert.ok(joined.includes(chat.title), chat.title);
    for (const m of chat.messages.filter((x) => x.role !== 'system')) {
      assert.ok(joined.includes(m.content), m.content);
      assert.ok(joined.includes(m.createdAt), m.createdAt);
    }
  }
  assert.ok(!joined.includes('internal system row must not export'));
});

test('current-chat export contains only that conversation; empty chat is explicit', () => {
  const { paragraphs, messageCount } = buildChatExportParagraphs(
    [{ title: 'Empty', createdAt: '2026-12-16T00:00:00.000Z', updatedAt: '2026-12-16T00:00:00.000Z', messages: [] }],
    'current', '2026-12-16T17:49:00.000Z');
  assert.equal(messageCount, 0);
  assert.match(paragraphs.join('\n'), /current conversation/);
  assert.match(paragraphs.join('\n'), /No messages in this conversation/);
});

test('long messages chunk without losing text', () => {
  const long = Array.from({ length: 200 }, (_, i) => `Line ${i}: ${'\u4e2d\u6587\u5185\u5bb9'.repeat(10)}`).join('\n');
  const chunks = chunkVerbatim(long);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join('\n'), long);
  assert.ok(chunks.every((c) => c.length <= 3500));
});

test('exported pdf and docx contain all chats verbatim including CJK', async (t) => {
  t.after(cleanupOutputFolder);
  const { paragraphs } = buildChatExportParagraphs(CHATS, 'all', '2026-12-16T17:49:00.000Z');
  const ctx = MAIN_CTX();
  const pdf = await pdfTool.handler({ filename: 'ZEN chat history test.pdf', paragraphs }, ctx);
  const docx = await docxTool.handler({ filename: 'ZEN chat history test.docx', paragraphs }, ctx);
  assert.equal(pdf.ok, true, JSON.stringify(pdf));
  assert.equal(docx.ok, true, JSON.stringify(docx));
  assert.equal(ctx.createdFiles.length, 2);
  const pdfBytes = fs.readFileSync(pdf.data.path);
  assert.equal(pdfBytes.subarray(0, 5).toString('latin1'), '%PDF-');
  const pdfText = (await extractPdfText(pdfBytes)).replace(/\u0000/g, '').replace(/\s+/g, ' ');
  assert.match(pdfText, /Walmart shoes/);
  assert.match(pdfText, /can you open the www\.walmart\.com/);
  // Fallback-font CJK is present as UTF-16BE codes in the file.
  assert.ok(pdfBytes.toString('latin1').includes('7ffb8bd1'), 'CJK title codes present');
  const docxText = await extractDocxText(fs.readFileSync(docx.data.path));
  assert.ok(docxText.includes('\u7ffb\u8bd1\u957f\u6587'));
  assert.ok(docxText.includes('\u7136\u800c，\u6545\u4e8b\u4e2d\u6700\u4e3a\u5f15\u4eba\u6ce8\u76ee\u7684\u65b9\u9762\u662f\u4e24\u540d\u5b9e\u4f53\u7684\u63d0\u8bae。'));
});
