// PM orchestrator puzzle loop (owner design 2026-12-17 evening):
// decompose into pieces, get each via tool/create-tool/create-agent/
// delegate, check missing/incorrect, ping-pong, deliver only aligned.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePuzzlePlan, parsePuzzleUpdates, PuzzleBoard, puzzleGuidance, puzzlePlanName,
} from '../../dist/main/orchestrator-puzzle.js';
import { localToolCatalog } from '../../dist/main/agent-context.js';

const demoPieces = () => parsePuzzlePlan({pieces: [
  {id: 'weather', title: 'Weather demo', criterion: 'current weather reported', route: 'tool', expectedTools: ['weather_current']},
  {id: 'chart', title: 'Chart demo', criterion: 'chart block rendered from data', route: 'delegate', expectedTools: ['finance_history']},
  {id: 'summary', title: 'Summary', criterion: 'plain-words summary, no raw JSON', route: 'answer'},
]});

test('plan parsing validates pieces, routes and caps', () => {
  assert.equal(demoPieces().length, 3);
  assert.equal(parsePuzzlePlan({pieces: []}), null);
  assert.equal(parsePuzzlePlan({pieces: [{title: 'x'}]}), null);
  assert.equal(parsePuzzlePlan({pieces: Array.from({length: 17}, (_, i) => ({title: `p${i}`, criterion: 'c'}))}), null);
  assert.equal(parsePuzzlePlan({pieces: [{title: 'x', criterion: 'c', route: 'bogus'}]})[0].route, 'tool');
});

test('receipts close pieces; failure is incorrect, never done; ping-pong fixes it', () => {
  const board = new PuzzleBoard('demo the skills one by one');
  board.decompose(demoPieces());
  assert.equal(board.aligned(), false);
  board.recordReceipt('weather_current', false, 'No place found');
  assert.equal(board.incorrect().length, 1);
  assert.match(board.alignmentFeedback(), /INCORRECT piece "Weather demo"/);
  assert.match(board.alignmentFeedback(), /MISSING piece "Chart demo"/);
  // Alternative retry succeeds: piece aligns, narration alone never did.
  board.recordReceipt('weather_current', true, 'Merion Station 39F');
  board.recordReceipt('finance_history', true, 'NVDA 6mo series');
  assert.equal(board.done().length, 2);
  assert.equal(board.aligned(), false); // summary piece still missing
  assert.equal(board.recordEvidence('summary', 'Demo summary in plain words.'), true);
  assert.equal(board.aligned(), true);
  assert.match(board.progressLine(), /Puzzle 3\/3 aligned/);
  assert.equal(board.blockedReport(), '');
});

test('action pieces cannot close on model claims; answer pieces need evidence', () => {
  const board = new PuzzleBoard('demo');
  board.decompose(demoPieces());
  assert.equal(board.recordEvidence('weather', 'trust me, it worked'), false);
  assert.equal(board.recordEvidence('summary', '  '), false);
  const updates = parsePuzzleUpdates({updates: [
    {pieceId: 'summary', status: 'done', evidence: 'summary written'},
    {pieceId: 'chart', status: 'blocked', evidence: 'finance API down'},
    {pieceId: 'x', status: 'done', evidence: ''},
  ]});
  assert.equal(updates.length, 2);
});

test('budget ends in honest blocked report naming open pieces', () => {
  const board = new PuzzleBoard('demo');
  board.decompose(demoPieces());
  board.recordReceipt('weather_current', true, 'ok');
  board.pingPongRounds = 3;
  assert.equal(board.canPingPong(), false);
  const report = board.blockedReport();
  assert.match(report, /1\/3 pieces aligned/);
  assert.match(report, /Chart demo \(missing\)/);
  assert.match(report, /pick up exactly those pieces/);
});

test('replan preserves receipts of unchanged pieces', () => {
  const board = new PuzzleBoard('demo');
  board.decompose(demoPieces());
  board.recordReceipt('weather_current', true, 'ok');
  board.decompose(demoPieces());
  assert.equal(board.done().length, 1);
  assert.equal(board.pieces[0].evidence.length, 1);
});

test('catalog offers the puzzle tool and guidance names every route', () => {
  const catalog = localToolCatalog([]);
  assert.ok(catalog.current().some((t) => t.function.name === puzzlePlanName));
  const guidance = puzzleGuidance(true);
  for (const route of ['create the tool yourself', 'create an agent', 'delegate', 'one puzzle piece'])
    assert.match(guidance, new RegExp(route));
});

test('board numbering, artifacts and delivery come from receipts not narration', async () => {
  const { DEMO_PIECES } = await import('../../dist/main/demo-mode.js');
  const board = new PuzzleBoard('demo the skills you have one by one to me');
  board.decompose(DEMO_PIECES);
  assert.match(board.progressBoard(), /1\. ○ pending Calendar/);
  board.recordReceipt('image_generate', false, 'model still downloading');
  assert.equal(board.pieces[4].status, 'incorrect');
  assert.match(board.alignmentFeedback(), /Image generation.*alternative/);
  board.recordReceipt('image_generate', true, 'image saved', 'file cat.png');
  board.recordReceipt('math_solve', true, 'roots -1, 1', '```chart\n{}\n```');
  const delivery = board.delivery();
  assert.match(delivery, /Puzzle results \(2\/8 aligned\)/);
  assert.match(delivery, /5\. ✓ Image generation/);
  assert.match(delivery, /Result: file cat\.png/);
  assert.match(delivery, /```chart/);
});
