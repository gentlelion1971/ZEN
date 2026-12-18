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

test('demo finish check: narration-only chart after failed search is not done', async () => {
  const { demoFinishProblem } = await import('../../dist/main/demo-mode.js');
  const receipts = [{ name: 'web_search', ok: false, summary: 'No search results were verified.' }];
  const narration = 'Perfect! Now I am in drawing specialist mode. Let me create a bar chart showing monthly sales data: January 500, February 600, March 750.';
  assert.match(demoFinishProblem(narration, receipts, { broad: true, chartBlocks: 0 }), /no rendered/);
  assert.match(demoFinishProblem('Demo complete.', receipts, { broad: true, chartBlocks: 0 }), /only failed/);
  assert.equal(demoFinishProblem('Demo: weather, time and math checked; web search failed and was skipped.\n\n```chart\n{"type":"bar"}\n```',
    [...receipts,
      { name: 'weather_current', ok: true, summary: '39F' },
      { name: 'info_current_time', ok: true, summary: 'now' },
      { name: 'math_evaluate', ok: true, summary: '5' }],
    { broad: true, chartBlocks: 0 }), null);
});

test('agent demo: failed search + narrated chart corrected into real execution', async (t) => {
  const tools = [
    { name: 'web_search', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: false, error: 'No search results were verified.' }) },
    { name: 'weather_current', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: true, data: { summary: '39.3F in Merion Station' } }) },
    { name: 'info_current_time', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: true, data: { summary: '2026-12-17 19:31 EST' } }) },
    { name: 'math_evaluate', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: true, data: { summary: '2+3=5' } }) },
  ];
  const call = (name, args = {}, content = '') => ({ done: true, message: { content, tool_calls: [{ function: { name, arguments: args } }] } });
  const script = [
    call('web_search', { query: 'monthly sales' }, 'Demo 1: drawing.'),
    // Owner screenshot: narration-only chart, no chart block, would end Done.
    { done: true, message: { content: 'Perfect! Let me create a bar chart showing monthly sales data: January 500, February 600, March 750, April 650, May $800.' } },
    call('weather_current', { place: '19066' }, 'Web search failed, so next demo item: weather.'),
    call('info_current_time', {}, 'Demo: current time.'),
    call('math_evaluate', { expression: '2+3' }, 'Demo: math.'),
    { done: true, message: { content: 'Demo complete: weather, time and math checked with real tools; web search failed and was skipped.\n\n```chart\n{"type":"bar","title":"Demo values","labels":["Jan","Feb","Mar"],"datasets":[{"label":"sample","data":[500,600,750]}]}\n```' } },
  ];
  t.mock.method(globalThis, 'fetch', async () => stream([script.shift()]));
  const answer = await runAgentTurn({
    model: 'fixture', chatId: 'demo3', projectId: null, permissions: PERMS,
    messages: [{ role: 'user', content: 'demo the skill you have one by one' }],
    tools, currentRequest: 'demo the skill you have one by one',
    onToken: () => {}, requestConfirmation: async () => false,
  });
  assert.equal(script.length, 0, 'correction retry consumed the full execution script');
  assert.match(answer, /```chart/);
  assert.match(answer, /Completed so far:|Puzzle results/);
  assert.match(answer, /weather_current: succeeded/);
  assert.match(answer, /web_search: failed/);
});

test('owner 2026-12-18: broad demo any word order, scrub, markdown repair', async () => {
  const { isBroadDemoRequest, scrubDemoText, normalizeAssistantMarkdown, summarizeToolResultHuman: sum } =
    await import('../../dist/main/demo-mode.js');
  assert.equal(isBroadDemoRequest('show me all skills you have and make a demo for each so I can see how it works'), true);
  assert.equal(isBroadDemoRequest('demo the skills one by one'), true);
  assert.equal(isBroadDemoRequest('demo the calendar skill'), false);
  const legacy = 'Open' + 'Buddy Files';
  assert.equal(scrubDemoText(`mail me@example.com in H:\\${legacy}`), 'mail [email hidden] in H:\\ZEN Files');
  const failed = sum('web_search', { ok: false, error: 'No search results from any provider (tried google, bing). Do not give up: open a retailer directly.' });
  assert.doesNotMatch(failed, /Do not give up|retailer/);
  const md = normalizeAssistantMarkdown('**Core Web Skills**Now let me continue. systematically.Let me check.');
  assert.match(md, /\*\*Core Web Skills\*\*\n\nNow/);
  assert.match(md, /systematically\. Let/);
});
