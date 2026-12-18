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
  '\u7136\u800c，\u6545\u4e8b\u4e2d\u6700\u4e3a\u5f15\u4eba\u6ce8\u76ee\u7684\u65b9\u9762\u6216\u8bb8\u662f\u4e24\u540d\u88ab\u6307\u79f0\u7684\u5b9e\u4f53\u5411\u74e6\u897f\u91cc\u6240\u63d0\u51fa\u7684“\u63d0\u8bae”\u7684\u6027\u8d28。',
  'They did not threaten or intimidate him, but offered him a completely different way of life.',
  '\u8d44\u6599\u6765\u6e90：V. Stebelev \u548c V. \u7231\u624e\u514b\u6885\u6258\u592b，《\u98de\u789f\u4e2d\u7684\u98de\u884c》，1990 \u5e74 8 \u6708 1-3 \u65e5。',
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
