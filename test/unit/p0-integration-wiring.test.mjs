// P0 integration wiring: durable blackboard hooks in the agent loop,
// skill directory scan joining the selection pool, and the loaded-tool
// report matching the actual auto-loaded window. Fixture evidence only
// (scripted model, temp dirs); no Windows/live-model claim.
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAgentTurn } from '../../dist/main/agent.js';
import { scanSkillDirectory, skillCatalog } from '../../dist/main/skills.js';
import { CheckpointStore } from '../../dist/main/durable-blackboard.js';

const PERMS = {
  allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
  canBrowseWeb: true, canRunBrowser: true, canWriteFiles: false, canRunCommands: false,
};

function scriptedFetch(script, calls) {
  return async (_url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    const next = script.shift();
    assert.ok(next, 'unexpected extra model call');
    const line = JSON.stringify({
      done: true,
      message: { content: next.content ?? '', tool_calls: next.toolCalls ?? [] },
    }) + '\n';
    return new Response(line, { headers: { 'Content-Type': 'application/x-ndjson' } });
  };
}

async function withFetch(script, calls, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = scriptedFetch(script, calls);
  try { return await fn(); } finally { globalThis.fetch = original; }
}

const tool = (name, description, handler = async () => ({ ok: true, data: [] })) => ({
  name, description, parameters: { type: 'object', properties: {} },
  requiresConfirmation: false, handler,
});

const turn = (text, tools, extra = {}) => runAgentTurn({
  model: 'fixture', chatId: 'fixture', projectId: null, permissions: PERMS,
  messages: [{ role: 'user', content: text }], tools,
  currentRequest: text, onToken: () => {},
  requestConfirmation: async () => false, ...extra,
});

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zen-p0-wiring-'));

test('blackboard: tool receipt checkpoints, completed turn is done, plain chat leaves no file', async () => {
  const dir = tmpDir();
  const calls = [];
  const answer = await withFetch([
    { toolCalls: [{ function: { name: 'calendar_list', arguments: {} } }] },
    { content: 'Your calendar is empty.' },
  ], calls, () => turn('What is on my calendar?', [
    tool('calendar_list', 'List calendar events.'),
  ], { blackboardDir: dir, requestId: 'req-wiring-1' }));
  assert.equal(answer, 'Your calendar is empty.');

  const boards = new CheckpointStore(dir).listResumable();
  assert.equal(boards.length, 0, 'done boards are not resumable');
  const files = fs.readdirSync(path.join(dir, 'blackboards'))
    .filter((name) => name.endsWith('.json'));
  assert.equal(files.length, 1);
  const envelope = JSON.parse(fs.readFileSync(path.join(dir, 'blackboards', files[0]), 'utf8'));
  assert.equal(envelope.payload.status, 'done');
  assert.equal(envelope.payload.requestText, 'What is on my calendar?');
  assert.equal(envelope.payload.budgetUsage.toolCalls, 1);
  assert.ok(envelope.payload.ledger.some((entry) => entry.kind === 'tool-ok'
    && entry.tool === 'calendar_list'));
  assert.equal(envelope.payload.contract.permissions.canSendEmail, false);

  const chatDir = tmpDir();
  await withFetch([{ content: 'Blue.' }], [], () =>
    turn('Why is the sky blue?', [], { blackboardDir: chatDir }));
  assert.equal(fs.existsSync(path.join(chatDir, 'blackboards')), false,
    'a no-tool chat turn must not leave a checkpoint file');
});

test('loaded report: search result lists the actual auto-loaded window, not top 3', async () => {
  const pool = [
    ...Array.from({ length: 12 }, (_, i) => tool(`report_variant_${i}`,
      `Generate a report summary document variant ${i} with detailed formatting options and export settings for office use.`)),
    ...Array.from({ length: 30 }, (_, i) => tool(`filler_tool_${i}`,
      `Filler capability number ${i} with a reasonably long description to consume schema budget.`)),
  ];
  const calls = [];
  const answer = await withFetch([
    { toolCalls: [{ function: { name: 'zen_search_capabilities',
      arguments: { query: 'report summary document' } } }] },
    { content: 'Ready to generate the report.' },
    // The loop may send a searched-but-not-acted finish back once;
    // the same plain answer then completes the turn.
    { content: 'Ready to generate the report.' },
  ], calls, () => turn('Generate a report summary document', pool));
  assert.ok(answer.startsWith('Ready to generate the report.'));

  const toolMessages = calls[1].messages.filter((m) => m.role === 'tool');
  assert.equal(toolMessages.length, 1);
  const result = JSON.parse(toolMessages[0].content);
  assert.ok(result.matches.length >= 8, `matches: ${result.matches.length}`);
  assert.ok(result.loaded.length > 3,
    `loaded window must exceed the old top-3 report, got ${result.loaded.length}`);
  assert.ok(result.loaded.length <= 8);
  for (const name of result.loaded) assert.ok(result.next.includes(name),
    `next guidance must name loaded tool ${name}`);
});

test('skill directory scan: SKILL.md dirs and files join the pool, malformed and symlinks skipped', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'skills', 'alpha'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills', 'alpha', 'SKILL.md'), [
    '---',
    'name: Alpha workflow',
    'description: Do the alpha thing.',
    'tools: [calendar_list]',
    'risk: low',
    '---',
    'Step one: check the calendar. SECRET-BODY-MARKER',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'skills', 'beta.md'), [
    '---',
    'name: Beta workflow',
    'description: Do the beta thing.',
    '---',
    'Beta body.',
  ].join('\n'));
  fs.mkdirSync(path.join(dir, 'skills', 'bad'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills', 'bad', 'SKILL.md'), 'no frontmatter here');
  try {
    fs.symlinkSync(path.join(dir, 'skills', 'alpha'), path.join(dir, 'skills', 'linked'));
  } catch { /* symlink creation may be unavailable; scan must still work */ }

  const skills = scanSkillDirectory(dir);
  assert.deepEqual(skills.map((s) => s.id).sort(), ['dir:alpha', 'file:beta']);
  const alpha = skills.find((s) => s.id === 'dir:alpha');
  assert.equal(alpha.name, 'Alpha workflow');
  assert.deepEqual(alpha.tools, ['calendar_list']);
  assert.ok(alpha.steps[0].includes('SECRET-BODY-MARKER'));
  assert.ok(!skillCatalog(skills).includes('SECRET-BODY-MARKER'),
    'level-1 catalog must not contain skill bodies');

  assert.deepEqual(scanSkillDirectory(path.join(dir, 'missing')), []);
});
