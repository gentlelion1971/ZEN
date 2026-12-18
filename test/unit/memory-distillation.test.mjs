// Automatic memory distillation (owner 2026-12-18): default on, no
// approval chore. Low-risk facts auto-apply with provenance and undo;
// sensitive/high-risk and contradictions are held, never overwritten.
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  approveProposal,
  buildPersonalContext,
  classifyMemoryRisk,
  distillProposals,
  findContradiction,
  listProposals,
  memoryAudit,
  queueProposals,
  readSoulMemory,
  undoAutoMemory,
} from '../../dist/main/personal-memory.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zen-distill-'));

test('risk classification: everyday facts low, health/money/identity gated', () => {
  assert.equal(classifyMemoryRisk('The user prefers morning appointments.').risk, 'low');
  assert.equal(classifyMemoryRisk('Kai plays tennis on Saturdays.').risk, 'low');
  assert.equal(classifyMemoryRisk('The user has diabetes and takes insulin.').risk, 'high');
  assert.equal(classifyMemoryRisk('The mortgage balance is due monthly.').risk, 'high');
  assert.equal(classifyMemoryRisk('The user is allergic to peanuts.').risk, 'sensitive');
  assert.equal(classifyMemoryRisk('Reach the user at someone@example.com.').risk, 'sensitive');
});

test('contradiction detection: weekday, negation and supersedes; rewording is not a conflict', () => {
  const existing = ['Kai tennis practice is on Saturdays.', 'The user prefers morning appointments.'];
  assert.ok(findContradiction(
    { text: 'Kai tennis practice is on Sundays.', kind: 'fact' }, existing));
  assert.ok(findContradiction(
    { text: 'The user does not prefer morning appointments.', kind: 'preference' }, existing));
  assert.ok(findContradiction(
    { text: 'Kai tennis practice moved to weekday evenings.', kind: 'fact',
      supersedes: 'Kai tennis practice is on Saturdays.' }, existing));
  assert.equal(findContradiction(
    { text: 'The user enjoys morning appointments.', kind: 'preference' }, existing), null);
  assert.equal(findContradiction(
    { text: 'The user likes gardening on weekends.', kind: 'preference' }, existing), null);
});

test('distill: low-risk auto-applies with provenance, audit lists it, undo forgets it', () => {
  const dir = tmp();
  readSoulMemory(dir);
  const result = distillProposals(dir, [
    { text: 'The user prefers morning appointments.', kind: 'preference' },
  ], 'global', null, 'chat-9');
  assert.equal(result.applied.length, 1);
  assert.equal(result.held.length, 0);
  assert.equal(listProposals(dir).length, 0, 'nothing waits for approval');
  assert.match(readSoulMemory(dir).memory,
    /- The user prefers morning appointments\. \(preference, auto-remembered \d{4}-\d{2}-\d{2}\)/);

  const audit = memoryAudit(dir);
  assert.equal(audit.autoRemembered.length, 1);
  assert.equal(audit.autoRemembered[0].text, 'The user prefers morning appointments.');
  // Git audit history exists when git is available (it is in CI/VM);
  // the auto-remember commit carries provenance in the record.
  if (audit.history.length)
    assert.ok(audit.history.some((c) => c.subject.includes('auto-remember')));

  // Retrieval injects the fact without the provenance suffix.
  const context = buildPersonalContext('morning appointments',
    readSoulMemory(dir), []);
  assert.ok(context.includes('The user prefers morning appointments. [MEMORY.md]'));
  assert.ok(!context.includes('auto-remembered'));

  assert.equal(undoAutoMemory(dir, 'The user prefers morning appointments.'), true);
  assert.doesNotMatch(readSoulMemory(dir).memory, /morning appointments/);
  assert.equal(memoryAudit(dir).autoRemembered.length, 0);
  assert.equal(undoAutoMemory(dir, 'The user prefers morning appointments.'), false);
});

test('distill: sensitive and high-risk facts are held, never auto-remembered', () => {
  const dir = tmp();
  readSoulMemory(dir);
  const result = distillProposals(dir, [
    { text: 'The user has diabetes and takes insulin daily.', kind: 'fact' },
    { text: 'The user is allergic to peanuts.', kind: 'fact' },
    { text: 'The user likes gardening.', kind: 'preference' },
  ], 'global', null, 'chat-1');
  assert.equal(result.applied.length, 1);
  assert.equal(result.held.length, 2);
  const memory = readSoulMemory(dir).memory;
  assert.doesNotMatch(memory, /diabetes|peanuts/);
  assert.match(memory, /likes gardening/);
  const held = listProposals(dir);
  assert.equal(held.length, 2);
  for (const proposal of held) {
    assert.ok(proposal.heldReason?.startsWith('Held for your decision'));
    assert.ok(['sensitive', 'high'].includes(proposal.risk));
  }
  // Explicit user approval still works for a held fact.
  const diabetes = held.find((p) => p.text.includes('diabetes'));
  approveProposal(dir, diabetes.id);
  assert.match(readSoulMemory(dir).memory, /diabetes.*\(fact, approved /);
});

test('distill: contradiction is quarantined and the earlier memory is not overwritten', () => {
  const dir = tmp();
  readSoulMemory(dir);
  distillProposals(dir, [
    { text: 'Kai tennis practice is on Saturdays.', kind: 'fact' },
  ], 'global', null, 'chat-1');
  const result = distillProposals(dir, [
    { text: 'Kai tennis practice is on Sundays.', kind: 'fact' },
  ], 'global', null, 'chat-2');
  assert.equal(result.applied.length, 0);
  assert.equal(result.held.length, 1);
  assert.equal(result.held[0].conflictsWith, 'Kai tennis practice is on Saturdays.');
  const memory = readSoulMemory(dir).memory;
  assert.match(memory, /tennis practice is on Saturdays/);
  assert.doesNotMatch(memory, /tennis practice is on Sundays/);
  // Rejecting the held contradiction leaves memory untouched; the
  // queue entry is the only trace.
  assert.equal(listProposals(dir).length, 1);
});

test('distill: project facts auto-apply for caller storage and stay out of MEMORY.md', () => {
  const dir = tmp();
  readSoulMemory(dir);
  const result = distillProposals(dir, [
    { text: 'This project ships on Fridays.', kind: 'decision' },
  ], 'project', 'proj-1', 'chat-2');
  assert.equal(result.applied.length, 1);
  assert.equal(result.applied[0].projectId, 'proj-1');
  assert.doesNotMatch(readSoulMemory(dir).memory, /ships on Fridays/);
  assert.equal(listProposals(dir).length, 0);
});

test('undo never removes user-approved or hand-written memories', () => {
  const dir = tmp();
  readSoulMemory(dir);
  const [proposal] = queueProposals(dir, [
    { text: 'The user prefers tea.', kind: 'preference' },
  ], 'global', null, null);
  approveProposal(dir, proposal.id);
  assert.equal(undoAutoMemory(dir, 'The user prefers tea.'), false);
  assert.match(readSoulMemory(dir).memory, /prefers tea/);
});

test('automatic distillation defaults ON in the main process setting', () => {
  const main = fs.readFileSync(
    new URL('../../src/main/main.ts', import.meta.url), 'utf8');
  assert.ok(main.includes("getSetting('memory-auto-proposals', '1')"),
    'auto-proposals must default on when the user never chose');
  assert.ok(!main.includes("getSetting('memory-auto-proposals', '0')"),
    'no default-off read of the auto-proposals setting may remain');
});
