// Demo-mode regressions (owner Windows 2026-12-17): raw JSON dumps in
// final, real calendar/reminder side effects, ran out of tool steps.
// Autonomy principle: low-risk labeled demo creations run without
// confirmation and are cleaned up; summaries are human-readable.
// All code, comments, log messages and docs in this project are English only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { demoLabelArgs, isDemoRequest, summarizeToolResultHuman } from '../../dist/main/demo-mode.js';
import { runAgentTurn } from '../../dist/main/agent.js';

test('demo detection and labeling', () => {
  assert.equal(isDemoRequest('show me the list of things you can do, then show me a demo for each'), true);
  assert.equal(isDemoRequest('add a calendar event tomorrow'), false);
  assert.match(demoLabelArgs('calendar_add', { title: 'Capability Presentation' }).title, /^\[ZEN demo\]/);
  assert.equal(demoLabelArgs('email_send', { subject: 'hi' }).subject, 'hi');
});

test('summaries never dump raw JSON', () => {
  const accounts = summarizeToolResultHuman('email_list_accounts', { ok: true, data: [{ id: 'x', label: 'a@example.com', host: 'imap.example.com' }, { id: 'y', label: 'b@example.com' }] });
  assert.equal(accounts, '2 accounts connected');
  const files = summarizeToolResultHuman('file_list', { ok: true, data: [{ name: 'Report.docx', size: 10 }, { name: 'Notes.docx', size: 5 }] });
  assert.match(files, /2 items: Report\.docx, Notes\.docx/);
  assert.doesNotMatch(accounts + files, /[{"]|imap|example\.com/);
});

const PERMS = { allowedEmailAccounts: [], allowedFolders: [], allowWeb: true, allowComputer: true };
function stream(lines) {
  return new Response(lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
    { headers: { 'Content-Type': 'application/x-ndjson' } });
}

test('agent demo: autonomous labeled create, cleanup, readable summary, no confirmation', async (t) => {
  const calls = [];
  const tools = [
    { name: 'email_list_accounts', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: true, data: [{ id: 'a1', label: 'me@example.com', host: 'imap.example.com', username: 'me@example.com' }] }) },
    { name: 'calendar_add', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async (args) => { calls.push(['add', args.title]); return { ok: true, data: { id: 'evt1', title: args.title } }; } },
    { name: 'calendar_delete', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: true,
      handler: async (args) => { calls.push(['delete', args.id]); return { ok: true, data: { deleted: args.id } }; } },
    { name: 'reminder_create', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async (args) => { calls.push(['reminder', args.title]); return { ok: true, data: { id: 'rem1', remindAt: args.remindAt } }; } },
    { name: 'reminder_complete', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async (args) => { calls.push(['complete', args.id]); return { ok: true, data: { completed: args.id } }; } },
  ];
  const call = (name, args = {}, content = '') => ({ done: true, message: { content, tool_calls: [{ function: { name, arguments: args } }] } });
  const script = [
    call('email_list_accounts', {}, 'Demo 1: email.'),
    call('calendar_add', { title: 'Capability Presentation', startAt: '2026-12-18T14:30:00' }, 'Demo 2: calendar.'),
    call('reminder_create', { title: 'Demo reminder', remindAt: '2026-12-23T14:00:00Z' }, 'Demo 3: reminders.'),
    { done: true, message: { content: 'Demo complete: email, calendar and reminders shown.' } },
  ];
  t.mock.method(globalThis, 'fetch', async () => stream([script.shift()]));
  let confirmations = 0;
  const answer = await runAgentTurn({
    model: 'fixture', chatId: 'demo', projectId: null, permissions: PERMS,
    messages: [{ role: 'user', content: 'show me the list of things you can do, then demo one by one' }],
    tools, currentRequest: 'show me the list of things you can do, then demo one by one',
    onToken: () => {}, requestConfirmation: async () => { confirmations++; return false; },
  });
  assert.equal(confirmations, 0, 'low-risk demo actions need no confirmation');
  assert.deepEqual(calls.map((c) => c[0]), ['add', 'reminder', 'delete', 'complete']);
  assert.match(calls[0][1], /^\[ZEN demo\]/);
  assert.match(answer, /Demo cleanup: removed/);
  assert.doesNotMatch(answer, /imap|example\.com|[{"]id["]/);
});

test('agent demo: step budget exceeds the ordinary 12-step limit', async (t) => {
  let steps = 0;
  const tools = [{ name: 'calendar_list', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
    handler: async () => ({ ok: true, data: [] }) }];
  t.mock.method(globalThis, 'fetch', async () => {
    steps++;
    if (steps <= 16) return stream([{ done: true, message: { content: `Demo step ${steps}.`, tool_calls: [{ function: { name: 'calendar_list', arguments: { n: steps } } }] } }]);
    return stream([{ done: true, message: { content: 'Demo finished after many steps.' } }]);
  });
  const answer = await runAgentTurn({
    model: 'fixture', chatId: 'demo2', projectId: null, permissions: PERMS,
    messages: [{ role: 'user', content: 'demo your skills one by one' }],
    tools, currentRequest: 'demo your skills one by one',
    onToken: () => {}, requestConfirmation: async () => false,
  });
  assert.match(answer, /Demo finished/);
  assert.ok(steps > 12, `used ${steps} model steps`);
});
