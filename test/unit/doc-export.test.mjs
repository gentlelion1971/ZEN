// Regression tests for the 2026-12-16 owner Windows report: after a
// long translation, "can you put the translated text into a word
// document and a pdf?" created only the docx (after one empty-
// paragraphs failure), never attempted a PDF, and the deterministic
// gate rejected the whole task for missing app-launch/text-entry
// effects. Exporting existing conversation content into document
// formats is file-tool work, not desktop app launch + typing.
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { filesTools, extractPdfText } from '../../dist/main/tools/files.js';
import { MAIN_CHAT_PERMISSIONS } from '../../dist/main/tools/types.js';
import { resolveOutputFolder } from '../../dist/main/output-folder.js';
import { ActionEvidence } from '../../dist/main/action-evidence.js';

const MAIN_CTX = () => ({ projectId: null, permissions: MAIN_CHAT_PERMISSIONS, createdFiles: [] });
const docxTool = filesTools.find((t) => t.name === 'file_create_docx');
const pdfTool = filesTools.find((t) => t.name === 'file_create_pdf');

fs.statfsSync = () => ({ bavail: 100, bsize: 1024 * 1024 * 1024 });

function cleanupOutputFolder() {
  try { fs.rmSync(resolveOutputFolder().folder, { recursive: true, force: true }); } catch { /* gone */ }
  try { fs.rmSync(path.join(`/tmp/zen-test-user-data-${process.pid}`, 'output-folder.json'), { force: true }); } catch { /* gone */ }
}

// A long previous-assistant translation, including CJK text.
const TRANSLATION = [
  'The circular area found at the alleged landing site may have a natural cause.',
  '然而，故事中最为引人注目的方面或许是两名被指称的实体向瓦西里所提出的“提议”的性质。',
  'They did not threaten or intimidate him, but offered him a completely different way of life.',
  '资料来源：V. Stebelev 和 V. 爱扎克梅托夫，《飞碟中的飞行》，1990 年 8 月 1-3 日。',
];

test('export previous content to docx and pdf creates both artifacts', async (t) => {
  t.after(cleanupOutputFolder);
  assert.ok(pdfTool, 'file_create_pdf tool must exist');
  const ctx = MAIN_CTX();
  const docx = await docxTool.handler({ paragraphs: TRANSLATION }, ctx);
  const pdf = await pdfTool.handler({ paragraphs: TRANSLATION }, ctx);
  assert.equal(docx.ok, true, JSON.stringify(docx));
  assert.equal(pdf.ok, true, JSON.stringify(pdf));
  assert.match(pdf.data.path, /\.pdf$/);
  assert.ok(fs.existsSync(docx.data.path));
  assert.ok(fs.existsSync(pdf.data.path));
  assert.equal(ctx.createdFiles.length, 2);
  assert.deepEqual(ctx.createdFiles.map((f) => f.mimeType), [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/pdf',
  ]);
  const bytes = fs.readFileSync(pdf.data.path);
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  // pdf.js returns raw UTF-16BE for the non-embedded fallback font;
  // pdftotext reads the same file correctly, and the app path uses
  // Electron printToPDF. Normalize nulls and check the CJK codes.
  const text = (await extractPdfText(bytes)).replace(/\u0000/g, '').replace(/\s+/g, ' ');
  assert.match(text, /circular area/);
  assert.ok(bytes.toString('latin1').includes('74e6897f91cc'), 'CJK text codes present');
});

test('pdf only export creates a readable multi-page pdf for long content', async (t) => {
  t.after(cleanupOutputFolder);
  assert.ok(pdfTool, 'file_create_pdf tool must exist');
  const ctx = MAIN_CTX();
  const paragraphs = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}: ${TRANSLATION[i % TRANSLATION.length]}`);
  const pdf = await pdfTool.handler({ filename: 'translation.pdf', paragraphs }, ctx);
  assert.equal(pdf.ok, true, JSON.stringify(pdf));
  const text = (await extractPdfText(fs.readFileSync(pdf.data.path))).replace(/\u0000/g, '').replace(/\s+/g, ' ');
  assert.match(text, /Paragraph 1:/);
  assert.match(text, /Paragraph 80:/);
});

test('empty content is refused with retry guidance naming the conversation source', async () => {
  assert.ok(pdfTool, 'file_create_pdf tool must exist');
  for (const tool of [docxTool, pdfTool]) {
    const ctx = MAIN_CTX();
    const result = await tool.handler({ paragraphs: [] }, ctx);
    assert.equal(result.ok, false);
    assert.match(result.error, /paragraph/i);
    assert.match(result.error, /previous|conversation/i);
    assert.equal(ctx.createdFiles.length, 0);
    // The retry with real content then succeeds in the same turn.
    const retry = await tool.handler({ paragraphs: TRANSLATION }, ctx);
    assert.equal(retry.ok, true, JSON.stringify(retry));
    assert.equal(ctx.createdFiles.length, 1);
  }
  cleanupOutputFolder();
});

test('gate: created artifact plus incidental launch/type effects is partial success, not whole-task failure', () => {
  const evidence = new ActionEvidence(['launch', 'type']);
  evidence.fail(); // first empty-paragraphs attempt
  evidence.record('file_create_docx', { ok: true, data: { path: '/tmp/ZEN document.docx', created: true } });
  const issue = evidence.issue(false, ['ZEN document 2026-12-16.docx']);
  assert.ok(issue, 'missing pdf/effects must still be reported');
  assert.match(issue, /Created: ZEN document 2026-12-16\.docx/);
  assert.doesNotMatch(issue, /could not verify the whole task/i);
  assert.doesNotMatch(issue, /failed tool call/);
});

test('gate: no artifact and missing effects still fails plainly', () => {
  const evidence = new ActionEvidence(['launch', 'type']);
  evidence.record('file_create_docx', { ok: false, error: 'empty' });
  evidence.fail();
  const issue = evidence.issue(false, []);
  assert.match(issue, /No tool succeeded|could not verify/i);
});
