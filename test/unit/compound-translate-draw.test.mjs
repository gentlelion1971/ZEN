// Generic orchestrator regression (owner 2026-12-18, no shortcuts):
// long supplied text binds as a source artifact whatever the task,
// and the LLM-declared puzzle board - not host code naming piece
// kinds - decides completion from receipts. A prompt-only ending
// leaves its piece missing and ping-pongs.
// All code, comments, log messages and docs in this project are
// English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { bindSourceArtifact, sourceStub } from '../../dist/main/source-artifact.js';
import { PuzzleBoard, parsePuzzlePlan } from '../../dist/main/orchestrator-puzzle.js';
import { translationEdges } from '../../dist/main/translation.js';

const ARTICLE = 'Jean Bertrand reported a spherical object over the road near Carcassonne. '.repeat(30);

test('source artifact: instruction at either edge binds, stub carries no full text', () => {
  for (const text of [
    ARTICLE + '\ntranslate the above text into chinese and draw pictures to describe the story',
    'translate the text into chinese and draw pictures to describe the story\n' + ARTICLE,
  ]) {
    const artifact = bindSourceArtifact('test-chat', text);
    assert.ok(artifact);
    assert.match(artifact.instruction, /translate/);
    assert.ok(sourceStub(artifact).length < 1400);
    assert.equal(translationEdges(text).language, 'Chinese');
  }
});

test('board: narration closes nothing; receipts align pieces generically', () => {
  const board = new PuzzleBoard('translate and draw');
  board.decompose(parsePuzzlePlan({ pieces: [
    { id: 'text', title: 'Full translation', criterion: 'every chunk translated', expectedTools: ['zen_translate_source'] },
    { id: 'pic', title: 'Story picture', criterion: 'image file created', expectedTools: ['image_generate'] },
  ] }));
  board.recordReceipt('zen_translate_source', true, '6/6 chunks');
  assert.equal(board.aligned(), false);
  assert.deepEqual(board.missing().map((p) => p.id), ['pic']);
  assert.match(board.alignmentFeedback(), /MISSING piece "Story picture"/);
  board.recordReceipt('image_generate', true, 'image-1.png');
  assert.equal(board.aligned(), true);
});

test('board: retroactive decomposition closes from earlier receipts only', () => {
  const board = new PuzzleBoard('any multi-part request');
  board.decompose(parsePuzzlePlan({ pieces: [
    { id: 'a', title: 'First deliverable', criterion: 'tool receipt', expectedTools: ['web_search'] },
    { id: 'b', title: 'Second deliverable', criterion: 'tool receipt', expectedTools: ['image_generate'] },
  ] }));
  for (const r of [{ name: 'web_search', ok: true, summary: 'found' }])
    board.recordReceipt(r.name, r.ok, r.summary);
  assert.deepEqual(board.missing().map((p) => p.id), ['b']);
});
