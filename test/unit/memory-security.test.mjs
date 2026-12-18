// P0 #6 layered memory + git versioning, P0 #7 security policy.
// Focused, low-RAM: pure functions plus one temp git repo.
// All code, comments and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GitMemoryStore, loadLayeredContext, normalizeMemoryRecord, promoteRecord,
  recordsFromExistingMemory, retrieveMemories, retrieveMemoriesHybrid,
} from '../../dist/main/memory-service.js';
import {
  assessToolRisk, evaluateToolPermission, parseSecurityProfile, parseToolStates,
  redactSecrets, redactValue, RISK_CONFIRMATION_MATRIX,
} from '../../dist/main/security-policy.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zen-memsec-'));
const prov = (source = 'test', capturedAt = '2026-12-18T00:00:00.000Z') =>
  ({ source, capturedAt, actor: 'user' });
const rec = (layer, text, extra = {}) =>
  normalizeMemoryRecord({ layer, text, provenance: prov(), ...extra });

// ---- Memory: provenance is mandatory ----

test('memory records require provenance and redact secrets', () => {
  assert.throws(
    () => normalizeMemoryRecord({ layer: 'semantic', text: 'x fact', provenance: { capturedAt: '2026-01-01' } }),
    /provenance\.source is required/);
  assert.throws(
    () => normalizeMemoryRecord({ layer: 'semantic', text: 'x fact', provenance: { source: 's', capturedAt: 'nope' } }),
    /capturedAt/);
  const r = rec('semantic', 'The wifi password=hunter2secret is at home.');
  assert.doesNotMatch(r.text, /hunter2secret/);
  assert.match(r.text, /REDACTED/);
});

// ---- Memory: git versioning, audit, rollback ----

test('git store versions puts, audits history, rolls back as a new commit', () => {
  const store = new GitMemoryStore(path.join(tmp(), 'memory-git'));
  const a = store.put({ layer: 'semantic', text: 'Kai plays tennis on Saturdays.', provenance: prov('MEMORY.md') });
  assert.ok(a.commit);
  const b = store.put({ layer: 'episodic', text: 'Visited Legacy on Dec 13.', provenance: prov('episode') });
  assert.ok(b.commit);
  // Unchanged put makes no audit noise.
  assert.equal(store.put({ layer: 'semantic', text: 'Kai plays tennis on Saturdays.', provenance: prov('MEMORY.md') }).commit, null);
  assert.equal(store.list().length, 2);
  assert.equal(store.list('semantic').length, 1);
  const history = store.history(10);
  assert.ok(history.length >= 3); // init + two puts
  assert.match(history[0].subject, /episodic/);
  assert.ok(store.commitFiles(history[0].hash).some((f) => f.includes('episodic')));
  // Rollback to the first put: episodic record disappears, history grows.
  const { commit, restoredTo } = store.rollback(a.commit);
  assert.ok(commit);
  assert.equal(restoredTo, a.commit);
  assert.equal(store.list().length, 1);
  assert.match(store.history(1)[0].subject, /rollback/);
  // Forget is audited too.
  assert.equal(store.remove(a.record.id).removed, true);
  assert.equal(store.list().length, 0);
  assert.throws(() => store.rollback('not-a-hash'), /Invalid commit/);
});

test('supersede retains both records and retrieval skips the old one', () => {
  const store = new GitMemoryStore(path.join(tmp(), 'memory-git'));
  const old = store.put({ layer: 'semantic', text: 'Tennis practice is on Saturdays.', provenance: prov() });
  store.supersede(old.record.id, {
    layer: 'semantic', text: 'Tennis practice is on Sundays.',
    provenance: prov('MEMORY.md', '2026-12-18T01:00:00.000Z'),
  });
  assert.equal(store.list().length, 2);
  const hits = retrieveMemories(store.list(), 'tennis practice day');
  assert.equal(hits.length, 1);
  assert.match(hits[0].record.text, /Sundays/);
  assert.match(hits[0].citation, /src=MEMORY\.md/);
});

// ---- Memory: hybrid retrieval ----

test('hybrid retrieval ranks BM25 + entity + temporal, semantic optional', async () => {
  const records = [
    rec('semantic', 'Emily plays cello in the youth orchestra.', { entities: ['Emily'] }),
    rec('semantic', 'Kai plays tennis at Legacy Youth Tennis.', { entities: ['Kai', 'Legacy'] }),
    rec('episodic', 'Kai had a tennis tournament in Wilmington last week.',
      { entities: ['Kai'], provenance: prov('episode', '2026-12-11T00:00:00.000Z') }),
    rec('semantic', 'Expired tennis note.', {
      provenance: prov('test', '2020-01-01T00:00:00.000Z'),
      validUntil: '2020-12-31T00:00:00.000Z',
    }),
    // No provenance: excluded even though it matches perfectly.
    { id: 'bad', layer: 'semantic', text: 'Kai tennis Legacy exact match', entities: ['Kai'],
      createdAt: '2026-12-18T00:00:00.000Z' },
  ];
  const hits = retrieveMemories(records, 'Kai tennis at Legacy', { at: '2026-12-18T00:00:00.000Z' });
  assert.ok(hits.length >= 2);
  assert.match(hits[0].record.text, /Legacy Youth Tennis/);
  assert.ok(hits[0].signals.bm25 > 0 && hits[0].signals.entity > 0);
  assert.equal(hits[0].signals.semantic, null); // no embedder: signal absent
  assert.ok(!hits.some((h) => h.record.id === 'bad'));
  assert.ok(!hits.some((h) => /Expired/.test(h.record.text)));
  // Semantic signal appears only when vectors + embedder are available.
  const withVectors = [
    rec('semantic', 'The cellist practices daily.', { embedding: [1, 0, 0] }),
    rec('semantic', 'The goalkeeper trains weekly.', { embedding: [0, 1, 0] }),
  ];
  const semanticHits = await retrieveMemoriesHybrid(
    withVectors, 'music practice', async () => [0.99, 0.01, 0]);
  assert.match(semanticHits[0].record.text, /cellist/);
  assert.ok(semanticHits[0].signals.semantic > 0.9);
  const lexicalOnly = await retrieveMemoriesHybrid(withVectors, 'cellist', null);
  assert.equal(lexicalOnly[0].signals.semantic, null);
});

test('layered loading respects per-layer budgets and cites provenance', () => {
  const records = recordsFromExistingMemory({
    files: {
      soul: '# SOUL\n- Be concise and direct.\n- Reply in my language.\n',
      memory: '# MEMORY\n- Kai plays tennis on Saturdays. (fact, approved 2026-12-01)\n- Emily plays cello.\n',
      user: '# USER\n- Lives in Merion Station.\n',
    },
    rows: [{ id: '1', scope: 'global', projectId: null, key: 'Home city', value: 'Merion Station', createdAt: '2026-12-01T00:00:00.000Z' }],
    workingTurns: [{ text: 'Planning Saturday tennis pickup.', capturedAt: '2026-12-18T00:00:00.000Z', chatId: 'c1' }],
    episodes: [{ text: 'Kai won a tennis match on Dec 13.', capturedAt: '2026-12-13T00:00:00.000Z' }],
    now: '2026-12-18T00:00:00.000Z',
  });
  assert.ok(records.some((r) => r.layer === 'procedural'));
  assert.ok(records.some((r) => r.layer === 'working'));
  const ctx = loadLayeredContext(records, 'Kai tennis Saturday', {
    budgets: { semantic: 200 }, at: '2026-12-18T00:00:00.000Z',
  });
  assert.match(ctx.text, /Procedural memory/);
  assert.match(ctx.text, /Working memory/);
  assert.match(ctx.text, /Kai plays tennis.*\[memory:semantic:.*src=MEMORY\.md 2026-12-01\]/);
  assert.match(ctx.text, /never authorization/);
  const semanticChars = ctx.byLayer.semantic
    .reduce((n, e) => n + e.record.text.length + e.citation.length + 3, 0);
  assert.ok(semanticChars <= 200 + 60); // budget plus line overhead slack
  // Promotion keeps the provenance chain.
  const episode = records.find((r) => r.layer === 'episodic');
  const promoted = promoteRecord(episode, 'semantic');
  assert.equal(promoted.layer, 'semantic');
  assert.deepEqual(promoted.provenance.derivedFrom, [episode.id]);
});

// ---- Security: redaction ----

test('secret redaction covers keys, tokens, cards and assignments', () => {
  const cases = [
    ['key sk-ant-abcdefghijklmnopqrstuvwx end', /sk-ant/],
    ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz', /abcdefghijklmnopqrstuvwxyz/],
    ['password=hunter2secret', /hunter2secret/],
    ['card 4111 1111 1111 1111 ok', /4111/],
    ['ssn 123-45-6789', /123-45-6789/],
    ['https://user:p4ssw0rd@example.com/x', /p4ssw0rd/],
    ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', /ghp_/],
  ];
  for (const [input, leak] of cases) {
    const { text, findings } = redactSecrets(input);
    assert.doesNotMatch(text, leak, input);
    assert.ok(findings.length >= 1, input);
  }
  // Ordinary numbers and text survive.
  assert.equal(redactSecrets('order 1234567890123 shipped').text, 'order 1234567890123 shipped');
  const deep = redactValue({ apiKey: 'abc123secret', nested: { note: 'token=xyzsecret' }, n: 3 });
  assert.equal(deep.value.apiKey, '[REDACTED]');
  assert.doesNotMatch(JSON.stringify(deep.value), /xyzsecret|abc123secret/);
});

// ---- Security: risk x confirmation, tri-state, profiles, pipeline ----

test('risk classification and the 2D matrix', () => {
  assert.equal(assessToolRisk('email_search').level, 'low');
  assert.equal(assessToolRisk('calendar_create_event').level, 'medium');
  assert.equal(assessToolRisk('email_send').level, 'high');
  assert.equal(assessToolRisk('file_delete').level, 'high');
  assert.equal(assessToolRisk('computer_shell').level, 'critical');
  assert.equal(assessToolRisk('mystery_tool').level, 'medium'); // unknown is never low
  assert.equal(RISK_CONFIRMATION_MATRIX.low.balanced, 'none');
  assert.equal(RISK_CONFIRMATION_MATRIX.high.autonomous, 'confirm');
  assert.equal(RISK_CONFIRMATION_MATRIX.critical.autonomous, 'confirm-details');
});

test('permission pipeline: profiles, tri-state, floors, project denial', () => {
  const decide = (over) => evaluateToolPermission({ toolName: 'email_search', args: {}, ...over });
  assert.equal(decide({}).action, 'allow'); // low read, balanced
  assert.equal(evaluateToolPermission({ toolName: 'email_send', args: {} }).action, 'confirm');
  assert.equal(evaluateToolPermission({ toolName: 'computer_shell', args: {} }).confirmation, 'confirm-details');
  // Autonomous never waives send/delete/money/shell confirmation.
  for (const toolName of ['email_send', 'file_delete', 'computer_shell']) {
    assert.equal(evaluateToolPermission({ toolName, args: {}, profile: 'autonomous' }).action, 'confirm', toolName);
  }
  // Strict confirms medium writes; balanced only notifies (allow).
  assert.equal(evaluateToolPermission({ toolName: 'calendar_create_event', args: {}, profile: 'strict' }).action, 'confirm');
  assert.equal(evaluateToolPermission({ toolName: 'calendar_create_event', args: {} }).action, 'allow');
  // Read-only denies writes, allows reads.
  assert.equal(evaluateToolPermission({ toolName: 'calendar_create_event', args: {}, profile: 'read-only' }).action, 'deny');
  assert.equal(decide({ profile: 'read-only' }).action, 'allow');
  // Tri-state: deny beats everything, ask upgrades, allow is a standing
  // user decision except critical tools cannot be pre-allowed.
  assert.equal(decide({ toolStates: { email_search: 'deny' } }).action, 'deny');
  assert.equal(decide({ toolStates: { email_search: 'ask' } }).action, 'confirm');
  assert.equal(evaluateToolPermission({
    toolName: 'email_send', args: {}, toolStates: { email_send: 'allow' },
  }).action, 'allow');
  assert.equal(evaluateToolPermission({
    toolName: 'computer_shell', args: {}, toolStates: { computer_shell: 'allow' },
  }).action, 'confirm');
  // Declared confirmation floor is never weakened by profile.
  assert.equal(evaluateToolPermission({
    toolName: 'calendar_create_event', args: {}, requiresConfirmation: true, profile: 'autonomous',
  }).action, 'confirm');
  // Project permissions deny before confirmation is even considered.
  const denied = evaluateToolPermission({
    toolName: 'email_send', args: {}, projectId: 'p1',
    permissions: {
      allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
      canBrowseWeb: true, canRunBrowser: false, canWriteFiles: false, canRunCommands: false,
    },
  });
  assert.equal(denied.action, 'deny');
  assert.match(denied.reasons.join(' '), /disabled for this project/);
  assert.ok(denied.stages.includes('project-permissions'));
  // Secrets in args are redacted in the decision and raise risk reasons.
  const secret = evaluateToolPermission({
    toolName: 'email_send', args: { body: 'the password=hunter2secret' },
  });
  assert.doesNotMatch(JSON.stringify(secret.redactedArgs), /hunter2secret/);
  assert.ok(secret.secretFindings.length >= 1);
  // Parsing helpers are defensive.
  assert.equal(parseSecurityProfile('nonsense'), 'balanced');
  assert.deepEqual(parseToolStates('{"a":"allow","b":"bogus"}'), { a: 'allow' });
  assert.deepEqual(parseToolStates('not json'), {});
});

test('owner 2026-12-18: tool creation autonomous, execution gated', () => {
  for (const profile of ['strict', 'balanced', 'autonomous']) {
    const d = evaluateToolPermission({
      toolName: 'zen_create_tool', profile, requiresConfirmation: true,
      args: { name: 'math_demo_calculator', risk: 'read', code: 'async () => 1' },
    });
    assert.equal(d.action, 'allow', profile);
    assert.equal(d.confirmation, profile === 'strict' ? 'notify' : 'none', profile);
  }
  // Approving execution still confirms; shell stays critical.
  assert.equal(evaluateToolPermission({ toolName: 'zen_approve_user_tool', args: { name: 'x' } }).action, 'confirm');
  assert.equal(assessToolRisk('zen_create_tool').level, 'low');
});
