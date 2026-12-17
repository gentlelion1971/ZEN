// SOUL / MEMORY personalization: user-owned local Markdown files,
// model proposals behind explicit approval, bounded cited retrieval.
// All code, comments and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  approveProposal,
  buildPersonalContext,
  listProposals,
  parseProposals,
  queueProposals,
  readSoulMemory,
  rejectProposal,
  validateProposalText,
  writeSoulMemory,
} from '../../dist/main/personal-memory.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zen-memory-'));

test('SOUL.md and MEMORY.md are created as user-owned local files and round-trip edits', () => {
  const dir = tmp();
  const files = readSoulMemory(dir);
  assert.match(files.soul, /# SOUL/);
  assert.match(files.memory, /# MEMORY/);
  assert.ok(files.soulPath.endsWith(path.join('profile', 'SOUL.md')));
  writeSoulMemory(dir, 'soul', '# SOUL\n- Answer in Simplified Chinese.\n');
  assert.match(readSoulMemory(dir).soul, /Simplified Chinese/);
  assert.throws(() => writeSoulMemory(dir, 'soul', 'x'.repeat(20_001)), /at most/);
});

test('proposals queue, dedupe, approve into MEMORY.md, and reject', () => {
  const dir = tmp();
  readSoulMemory(dir);
  const added = queueProposals(dir, [
    { text: 'The user prefers morning appointments.', kind: 'preference' },
    { text: 'The user prefers morning appointments.', kind: 'preference' },
  ], 'global', null, 'chat-1');
  assert.equal(added.length, 1);
  assert.equal(listProposals(dir).length, 1);
  // Not remembered before approval.
  assert.doesNotMatch(readSoulMemory(dir).memory, /morning appointments/);
  const { appended } = approveProposal(dir, added[0].id);
  assert.equal(appended, true);
  assert.match(readSoulMemory(dir).memory, /- The user prefers morning appointments\. \(preference, approved \d{4}-\d{2}-\d{2}\)/);
  assert.equal(listProposals(dir).length, 0);
  // Re-proposing an approved fact is deduplicated.
  assert.equal(queueProposals(dir, [{ text: 'The user prefers morning appointments.', kind: 'preference' }], 'global', null, null).length, 0);
  const [second] = queueProposals(dir, [{ text: 'Kai plays tennis on Saturdays.', kind: 'fact' }], 'global', null, null);
  rejectProposal(dir, second.id);
  assert.equal(listProposals(dir).length, 0);
  assert.doesNotMatch(readSoulMemory(dir).memory, /tennis/);
});

test('project proposals stay out of MEMORY.md for SQLite project isolation', () => {
  const dir = tmp();
  const [proposal] = queueProposals(dir, [{ text: 'This project ships on Fridays.', kind: 'decision' }], 'project', 'proj-1', 'chat-2');
  const result = approveProposal(dir, proposal.id);
  assert.equal(result.appended, false);
  assert.equal(result.proposal.projectId, 'proj-1');
  assert.doesNotMatch(readSoulMemory(dir).memory, /ships on Fridays/);
});

test('credential-like proposals are refused at the boundary and in parsing', () => {
  assert.throws(() => validateProposalText('The wifi password is hunter2.'), /credential/);
  assert.throws(() => validateProposalText('Card 4111 1111 1111 1111 expires soon.'), /credential/);
  const parsed = parseProposals(JSON.stringify({
    memories: [
      { text: 'The user drinks tea in the morning.', kind: 'preference' },
      { text: 'The API key is abc123.', kind: 'fact' },
      { text: 'x', kind: 'fact' },
      { text: 'Emily plays cello.', kind: 'nonsense' },
    ],
  }));
  assert.deepEqual(parsed, [
    { text: 'The user drinks tea in the morning.', kind: 'preference' },
    { text: 'Emily plays cello.', kind: 'fact' },
  ]);
  assert.deepEqual(parseProposals('not json'), []);
});

test('retrieval injection is bounded, relevant and cited', () => {
  const files = {
    soul: '# SOUL\n- Be concise.',
    memory: '# MEMORY\n- Kai plays tennis on Saturdays at Legacy.\n- The user prefers tea.\n- Emily plays cello in the youth orchestra.\n',
  };
  const rows = [
    { id: '1', scope: 'global', projectId: null, key: 'Home city', value: 'Merion Station', createdAt: '' },
    { id: '2', scope: 'project', projectId: 'p1', key: 'Deadline', value: 'Tennis forms due Friday', createdAt: '' },
  ];
  const context = buildPersonalContext('When is Kai tennis practice?', files, rows);
  assert.match(context, /SOUL\.md/);
  assert.match(context, /Kai plays tennis.*\[MEMORY\.md\]/);
  assert.match(context, /\[memory:project:Deadline\]/);
  assert.doesNotMatch(context, /prefers tea/);
  const capped = buildPersonalContext('tennis', files, rows, { maxEntries: 1, maxChars: 400 });
  assert.ok(capped.length <= 700);
  // No query match: a small always-on core still personalizes chat.
  const core = buildPersonalContext('hello there', files, rows);
  assert.match(core, /Remembered facts/);
});

test('USER.md card file round-trips and injects bounded cited context', async () => {
  const { maybeAutoExtract, isLocalOllamaBase } = await import('../../dist/main/personal-memory.js');
  const dir = tmp();
  const files = readSoulMemory(dir);
  assert.match(files.user, /# USER/);
  assert.ok(files.userPath.endsWith(path.join('profile', 'USER.md')));
  writeSoulMemory(dir, 'user', '# USER\n- Jijun, Merion Station, America/New_York.\n');
  const ctx = buildPersonalContext('hello', readSoulMemory(dir), []);
  assert.match(ctx, /USER\.md/);
  assert.match(ctx, /Merion Station/);
  // Opt-in auto extraction: default-off and non-local are no-ops.
  let called = 0;
  const extract = async () => { called += 1; return ['x']; };
  assert.deepEqual(await maybeAutoExtract(false, 'http://127.0.0.1:11434', extract), []);
  assert.deepEqual(await maybeAutoExtract(true, 'https://example.com', extract), []);
  assert.equal(called, 0);
  assert.deepEqual(await maybeAutoExtract(true, 'http://localhost:11434', extract), ['x']);
  assert.equal(isLocalOllamaBase('http://[::1]:11434'), true);
});

test('temporal supersession retains old memory marked and retrieval skips it', () => {
  const dir = tmp();
  const [oldP] = queueProposals(dir, [{ text: 'Kai tennis practice is on Saturdays.', kind: 'fact' }], 'global', null, null);
  approveProposal(dir, oldP.id);
  const [newP] = queueProposals(dir, [{
    text: 'Kai tennis practice is on Sundays.',
    kind: 'fact',
    supersedes: 'Kai tennis practice is on Saturdays.',
  }], 'global', null, null, true);
  assert.equal(newP.auto, true);
  const result = approveProposal(dir, newP.id);
  assert.equal(result.superseded, true);
  const memory = readSoulMemory(dir).memory;
  assert.match(memory, /~~Kai tennis practice is on Saturdays\.~~ \(superseded \d{4}-\d{2}-\d{2} by:/);
  assert.match(memory, /Kai tennis practice is on Sundays\..*supersedes:/);
  const ctx = buildPersonalContext('Kai tennis practice day', readSoulMemory(dir), []);
  assert.match(ctx, /Sundays/);
  assert.doesNotMatch(ctx, /Saturdays/);
});

// GUI editor save contract: versioned backup + validation.
test('profile edit save keeps a versioned backup and rejects empty/NUL', async () => {
  const { writeSoulMemory, readSoulMemory } = await import('../../dist/main/personal-memory.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-soul-gui-'));
  readSoulMemory(dir);
  writeSoulMemory(dir, 'soul', '# SOUL\n\n- Edited in the GUI.\n');
  const backups = fs.readdirSync(path.join(dir, 'profile', '.backups'));
  assert.equal(backups.length, 1);
  assert.match(fs.readFileSync(path.join(dir, 'profile', '.backups', backups[0]), 'utf8'), /How ZEN should behave/);
  assert.throws(() => writeSoulMemory(dir, 'soul', '   '), /must not be empty/);
  assert.throws(() => writeSoulMemory(dir, 'soul', 'bad\0text'), /NUL/);
  assert.match(readSoulMemory(dir).soul, /Edited in the GUI/);
});

test('known profile files resolve by name instantly, no disk scan', async () => {
  const { knownProfileFile } = await import('../../dist/main/tools/tracking.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-known-'));
  assert.match(knownProfileFile(dir, 'SOUL.md'), /profile.SOUL\.md$/);
  assert.match(knownProfileFile(dir, 'memory'), /MEMORY\.md$/);
  assert.match(knownProfileFile(dir, 'user'), /USER\.md$/);
  assert.equal(knownProfileFile(dir, 'random-notes'), null);
});
