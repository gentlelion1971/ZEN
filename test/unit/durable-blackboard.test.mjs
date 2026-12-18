// Durable blackboard (P0 #3+#4+#5): checkpoint/snapshot/interrupt-resume,
// typed contract budget + permission propagation, progress ledger stall
// detection. Run: npm run build:main && node --test test/unit/durable-blackboard.test.mjs
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BudgetAccount, CheckpointStore, DurableBlackboard, ProgressLedger,
  contractPermissionsFrom, deriveChildContract, intersectFolders,
  permissionsWithin, projectPermissionsFrom, rootContract,
} from '../../dist/main/durable-blackboard.js';
import { MAIN_CHAT_PERMISSIONS, DEFAULT_PROJECT_PERMISSIONS } from '../../dist/main/tools/types.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zen-blackboard-'));
const mainPerms = () => contractPermissionsFrom(MAIN_CHAT_PERMISSIONS, true);
const projectPerms = () => contractPermissionsFrom(
  {...DEFAULT_PROJECT_PERMISSIONS, allowedFolders: ['/work/project'], canWriteFiles: true}, false);

const makeBoard = (store, now) => {
  const contract = rootContract({
    requestId: 'req-1', goal: 'demo three skills', permissions: mainPerms(), now: now(),
  });
  const board = DurableBlackboard.create({
    requestText: 'demo the skills one by one', contract, boardId: 'board-1', store, now,
  });
  board.setPieces([
    {id: 'weather', title: 'Weather', criterion: 'current weather reported', status: 'missing', route: 'tool', evidence: [], attempts: 0},
    {id: 'chart', title: 'Chart', criterion: 'chart rendered', status: 'missing', route: 'delegate', evidence: [], attempts: 0},
    {id: 'summary', title: 'Summary', criterion: 'plain summary', status: 'missing', route: 'answer', evidence: [], attempts: 0},
  ]);
  return board;
};

// ------------------------------------------------------------- #4 contract

test('contract permissions resolve the empty-folder ambiguity once', () => {
  assert.equal(mainPerms().folders, 'unrestricted');
  assert.deepEqual(projectPerms().folders, ['/work/project']);
  assert.deepEqual(contractPermissionsFrom(DEFAULT_PROJECT_PERMISSIONS, false).folders, []);
  // Round trip back to the tool-runner shape.
  assert.deepEqual(projectPermissionsFrom(mainPerms()).allowedFolders, []);
  assert.equal(projectPermissionsFrom(projectPerms()).canSendEmail, false);
});

test('folder intersection keeps only the narrower grant', () => {
  assert.deepEqual(intersectFolders('unrestricted', ['/a']), ['/a']);
  assert.deepEqual(intersectFolders(['/a'], 'unrestricted'), ['/a']);
  // Requested subfolder of an allowed root survives; sibling is dropped.
  assert.deepEqual(intersectFolders(['/work'], ['/work/sub', '/etc']), ['/work/sub']);
  // Allowed root inside a wider request survives instead of the request.
  assert.deepEqual(intersectFolders(['/work/sub'], ['/work']), ['/work/sub']);
  assert.deepEqual(intersectFolders(['/work'], []), []);
});

test('child contract clamps budget, intersects permissions, never widens', () => {
  let now = 1_000_000;
  const parent = rootContract({
    requestId: 'req-1', goal: 'parent', permissions: projectPerms(),
    budget: {maxSteps: 20, maxToolCalls: 10, maxDelegations: 2, maxWallMs: 60_000}, now,
  });
  const greedy = {
    ...mainPerms(), folders: ['/work/project/sub', '/'], canRunCommands: true,
    toolPool: ['web_search', 'shell_run'],
  };
  const {contract: child, adjustments} = deriveChildContract(parent, {
    goal: 'child', budget: {maxSteps: 999, maxToolCalls: 999, maxDelegations: 99, maxWallMs: 999_999},
    permissions: greedy, now: now + 1000,
  });
  assert.equal(child.requestId, 'req-1');
  assert.equal(child.parentContractId, parent.contractId);
  assert.equal(child.depth, 1);
  assert.equal(child.budget.maxSteps, 20);
  assert.equal(child.budget.maxToolCalls, 10);
  assert.equal(child.budget.maxDelegations, 1); // one delegation spent on the child itself
  assert.ok(child.deadlineAt <= parent.deadlineAt);
  // The child asked for '/' as well, so the intersection is the parent's
  // full grant (never wider than the parent, listed once).
  assert.deepEqual(child.permissions.folders, ['/work/project']);
  // A narrow request stays narrow.
  const {contract: narrow} = deriveChildContract(parent, {
    goal: 'narrow', permissions: {...projectPerms(), folders: ['/work/project/sub']}, now,
  });
  assert.deepEqual(narrow.permissions.folders, ['/work/project/sub']);
  assert.equal(child.permissions.canSendEmail, false);
  assert.equal(child.permissions.canRunCommands, false);
  assert.ok(permissionsWithin(parent.permissions, child.permissions));
  assert.ok(adjustments.length >= 2);
  now += 1;
});

test('child derivation respects parent remaining and the depth cap', () => {
  const parent = rootContract({
    requestId: 'req-1', goal: 'parent', permissions: mainPerms(),
    budget: {maxSteps: 50, maxDelegations: 3}, now: 0,
  });
  const remaining = {maxSteps: 5, maxToolCalls: 5, maxDelegations: 1, maxWallMs: 1000};
  const {contract: child} = deriveChildContract(parent, {goal: 'c', parentRemaining: remaining, now: 0});
  assert.equal(child.budget.maxSteps, 5);
  assert.equal(child.budget.maxDelegations, 0);
  assert.throws(
    () => deriveChildContract(parent, {goal: 'c', parentRemaining: {...remaining, maxDelegations: 0}, now: 0}),
    /No delegation budget/);
  let deep = parent;
  for (let i = 0; i < 3; i++) deep = deriveChildContract(deep, {goal: `d${i}`, now: 0}).contract;
  assert.equal(deep.depth, 3);
  assert.throws(() => deriveChildContract(deep, {goal: 'too deep', now: 0}), /depth cap/);
});

test('budget account consumes, refuses past the cap, and releases unused', () => {
  let now = 0;
  const contract = rootContract({
    requestId: 'req-1', goal: 'g', permissions: mainPerms(),
    budget: {maxSteps: 2, maxToolCalls: 1, maxDelegations: 1, maxWallMs: 10_000}, now,
  });
  const account = new BudgetAccount(contract, undefined, () => now);
  assert.equal(account.consume('step'), true);
  assert.equal(account.consume('step'), true);
  assert.equal(account.consume('step'), false);
  assert.equal(account.remaining().maxSteps, 0);
  account.release({steps: 1});
  assert.equal(account.consume('step'), true);
  now = 20_000; // past the deadline: nothing more is granted
  assert.equal(account.consume('toolCall'), false);
  assert.equal(account.exhausted(), true);
});

// --------------------------------------------------------------- #5 ledger

test('stall detection: repeated identical failure suggests an alternative', () => {
  let now = 0;
  const ledger = new ProgressLedger([], 0, () => now);
  ledger.append('tool-ok', 'weather reported', {tool: 'weather_current'});
  for (let i = 0; i < 3; i++) { now += 1000; ledger.append('tool-fail', 'No place found', {tool: 'weather_current'}); }
  const report = ledger.detectStall(undefined, {now});
  assert.equal(report.stalled, true);
  assert.equal(report.suggestion, 'try-alternative');
  assert.match(report.reasons.join(' '), /same failure repeated 3 times/);
  // Real progress clears the stall.
  now += 1000;
  ledger.append('tool-ok', 'found it', {tool: 'weather_current'});
  assert.equal(ledger.detectStall(undefined, {now}).stalled, false);
});

test('stall detection: time and step thresholds, fresh board is not stalled', () => {
  let now = 0;
  const ledger = new ProgressLedger([], 0, () => now);
  assert.equal(ledger.detectStall(undefined, {now, startedAt: 0}).stalled, false);
  ledger.append('step', 'thinking');
  now = 6 * 60_000;
  const timed = ledger.detectStall(undefined, {now, startedAt: 0});
  assert.equal(timed.stalled, true);
  assert.match(timed.reasons.join(' '), /no recorded progress/);

  const busy = new ProgressLedger([], 0, () => 0);
  for (let i = 0; i < 12; i++) busy.append('step', `step ${i}`);
  const stepped = busy.detectStall(undefined, {now: 0, startedAt: 0});
  assert.equal(stepped.stalled, true);
  assert.equal(stepped.stepsSinceProgress, 12);
  // Budget exhaustion turns a stall into an honest blocked report.
  assert.equal(busy.detectStall(undefined, {now: 0, startedAt: 0, budgetExhausted: true}).suggestion,
    'blocked-report');
});

test('ledger is bounded and sequence numbers survive compaction', () => {
  const ledger = new ProgressLedger([], 0, () => 0);
  for (let i = 0; i < 520; i++) ledger.append('note', `n${i}`);
  assert.equal(ledger.entries.length, 500);
  assert.equal(ledger.compactedCount, 20);
  assert.equal(ledger.entries.at(-1).seq, 520);
  const restored = new ProgressLedger(ledger.entries, ledger.compactedCount, () => 0);
  assert.equal(restored.append('note', 'after restore').seq, 521);
});

// ----------------------------------------------------------- #3 checkpoint

test('checkpoint round-trips through disk; interrupt then resume keeps open pieces only', () => {
  const dir = tmpDir();
  let now = 1_000_000;
  const store = new CheckpointStore(dir);
  const board = makeBoard(store, () => now);
  board.recordReceipt('weather', 'weather_current', true, 'Merion Station 39F');
  board.recordReceipt('chart', 'finance_history', false, 'provider timeout');
  board.checkpoint();
  board.interrupt('user pressed Stop');
  assert.equal(board.state.status, 'interrupted');

  // Simulate a restart: a brand-new store + facade over the same data dir.
  const restored = DurableBlackboard.restore(new CheckpointStore(dir), 'board-1', {now: () => now});
  assert.ok(restored);
  assert.equal(restored.state.requestText, 'demo the skills one by one');
  assert.equal(restored.state.pieces.find((p) => p.id === 'weather').status, 'done');
  assert.equal(restored.state.pieces.find((p) => p.id === 'chart').status, 'incorrect');
  assert.equal(restored.budget.usage.toolCalls, 2);
  const plan = restored.resumePlan();
  assert.ok(plan);
  assert.deepEqual(plan.openPieces.map((p) => p.id), ['chart', 'summary']);
  assert.deepEqual(plan.donePieces.map((p) => p.id), ['weather']);
  assert.match(plan.context, /OPEN \[incorrect\] Chart/);
  assert.match(plan.context, /do not redo them/);
  restored.markResumed();
  assert.equal(restored.state.status, 'running');
  assert.equal(restored.state.interrupt, undefined);
  now += 1;
});

test('corrupt main checkpoint falls back to backup; tampered payload is rejected', () => {
  const dir = tmpDir();
  const store = new CheckpointStore(dir);
  const board = makeBoard(store, () => 1_000_000);
  board.checkpoint(); // seq 1 -> main
  board.recordReceipt('weather', 'weather_current', true, '39F');
  board.checkpoint(); // seq 2 -> main, seq 1 -> .bak
  const file = path.join(dir, 'blackboards', 'board-1.json');
  fs.writeFileSync(file, '{"version":1,"checksum":"deadbeef","payload":{}}');
  const fallback = store.load('board-1');
  assert.ok(fallback);
  assert.equal(fallback.seq, 1); // backup, not the tampered file
  fs.writeFileSync(`${file}.bak`, 'not json at all');
  assert.equal(store.load('board-1'), null);
});

test('stale writer cannot rewind a newer checkpoint', () => {
  const dir = tmpDir();
  const store = new CheckpointStore(dir);
  const board = makeBoard(store, () => 1_000_000);
  board.checkpoint();
  board.checkpoint();
  const stale = structuredClone(board.state);
  stale.seq = 1;
  assert.throws(() => store.save(stale), /Stale checkpoint/);
});

test('board ids cannot escape the blackboards directory', () => {
  const store = new CheckpointStore(tmpDir());
  assert.throws(() => store.load('../outside'), /Invalid board id/);
  assert.throws(() => store.load('a/b'), /Invalid board id/);
});

test('listResumable and prune keep live boards, drop terminal and old ones', () => {
  const dir = tmpDir();
  const store = new CheckpointStore(dir);
  let now = 1_000_000;
  const live = makeBoard(store, () => now);
  live.checkpoint();
  const done = DurableBlackboard.create({
    requestText: 'finished', boardId: 'board-2', store, now: () => now,
    contract: rootContract({requestId: 'req-2', goal: 'g', permissions: mainPerms(), now}),
  });
  done.setPieces([{id: 'only', title: 'Only', criterion: 'c', status: 'done', route: 'answer', evidence: ['e'], attempts: 1}]);
  done.checkpoint();
  assert.equal(done.state.status, 'done');
  assert.deepEqual(store.listResumable().map((b) => b.boardId), ['board-1']);
  now += 8 * 24 * 60 * 60_000; // past the default retention age
  assert.equal(store.prune({now}), 2);
  assert.deepEqual(store.listResumable(), []);
});

test('resume is refused for terminal, non-resumable, and deadline-passed boards', () => {
  let now = 1_000_000;
  const board = makeBoard(undefined, () => now);
  board.interrupt('user cancelled permanently', {resumable: false});
  assert.equal(board.resumePlan(), null);

  const expiring = DurableBlackboard.create({
    requestText: 'short', boardId: 'board-9', now: () => now,
    contract: rootContract({
      requestId: 'req-9', goal: 'g', permissions: mainPerms(),
      budget: {maxWallMs: 1000}, now,
    }),
  });
  expiring.setPieces([{id: 'p', title: 'P', criterion: 'c', status: 'missing', route: 'tool', evidence: [], attempts: 0}]);
  now += 2000;
  assert.equal(expiring.resumePlan(), null);
});

test('puzzle-shaped snapshots adapt without importing the puzzle module', () => {
  const board = makeBoard(undefined, () => 1_000_000);
  board.setPieces([
    {id: 'a', title: 'A', status: 'done', route: 'tool', evidence: ['web_search: ok']},
    {id: 'b', title: 'B', status: 'bogus', route: 'answer', evidence: []},
    {title: 'no id, dropped'},
  ]);
  assert.equal(board.state.pieces.length, 2);
  assert.equal(board.state.pieces[1].status, 'missing');
  assert.equal(board.aligned(), false);
});
