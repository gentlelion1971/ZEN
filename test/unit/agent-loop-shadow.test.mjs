// Stage 7 Lane A: broader planner-vs-direct shadow-compare suite.
// Scripted mock model; metrics are model calls, wrong-tool proposals and
// false completions. Fixture evidence only - physical qwen3.5:9b Windows
// trials remain the default-flip gate. English only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgentTurn } from '../../dist/main/agent.js';
import { semanticPlan } from '../../dist/main/semantic-planner.js';
import { buildContentRegistry } from '../../dist/main/content-registry.js';
import { directLoopCandidate } from '../../dist/main/agent-loop-mode.js';

const PERMS = { allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
  canBrowseWeb: true, canRunBrowser: true, canWriteFiles: true, canRunCommands: false };
const facts = { enabled: true, sourceLocal: true, projectChat: false, remote: false,
  localModel: true, hasCurrentAttachment: false, hasPriorAttachment: false,
  previousTaskActive: false, resultValidatorOn: false, textLength: 60 };

function scripted(script, calls) {
  return async (_url, opts) => {
    const body = JSON.parse(opts.body); calls.push(body);
    const next = script.shift(); assert.ok(next, 'unexpected extra model call');
    if (body.stream === false)
      return Response.json({ done: true, message: { content: JSON.stringify(next) } });
    return new Response(JSON.stringify({ done: true, message: {
      content: next.content ?? '', tool_calls: next.toolCalls ?? [] } }) + '\n',
      { headers: { 'Content-Type': 'application/x-ndjson' } });
  };
}
async function run(script, fn) {
  const calls = [], original = globalThis.fetch;
  globalThis.fetch = scripted(script, calls);
  try { return { result: await fn(), calls }; }
  finally { globalThis.fetch = original; }
}
const tool = (name, handler) => ({ name, description: name,
  parameters: { type: 'object', properties: {} }, requiresConfirmation: false, handler });
const call = (name, args = {}) => ({ toolCalls: [{ function: { name, arguments: args } }] });
const turn = (text, tools = [], extra = {}) => runAgentTurn({
  model: 'fixture', chatId: 'shadow', projectId: null, permissions: PERMS,
  messages: [{ role: 'user', content: text }], tools, currentRequest: text,
  onToken: () => {}, requestConfirmation: async () => false, ...extra });
const metrics = (calls, toolsRun, answer, claim) => ({
  calls: calls.length,
  plannerCalls: calls.filter(c => c.format).length,
  wrongTool: toolsRun.filter(t => t === 'wrong').length,
  falseCompletion: claim && toolsRun.length === 0 ? 1 : 0,
  answer,
});

test('shadow metrics: named-site shopping, direct searches without planner', async () => {
  const ran = [];
  const lookup = tool('web_lookup', async () => { ran.push('web_lookup');
    return { ok: true, data: { results: [{ title: 'Boys black sneaker size 7', price: '$39' }] } }; });
  const { result, calls } = await run([
    call('web_lookup', { site: 'walmart.com', query: 'boys black sneaker size 7' }),
    { content: 'Observed one match at $39.' },
  ], () => turn('shop boy shoes size 7 black sneaker under $50 on walmart.com', [lookup]));
  const m = metrics(calls, ran, result, /Observed/);
  assert.deepEqual([m.calls, m.plannerCalls, m.wrongTool, m.falseCompletion], [2, 0, 0, 0]);
});

test('shadow metrics: document and chat export use file tools, no planner', async () => {
  for (const [text, name] of [
    ['put the translated text into a word document and a pdf', 'file_create_pdf'],
    ['convert all chats history in a pdf', 'file_create_pdf'],
  ]) {
    const ran = [];
    const fileTool = tool(name, async () => { ran.push(name);
      return { ok: true, data: { path: 'H:/ZEN Files/export.pdf' } }; });
    const { result, calls } = await run([
      call(name, { title: 'Export' }), { content: 'Created export.pdf.' },
    ], () => turn(text, [fileTool]));
    const m = metrics(calls, ran, result, /Created/);
    assert.deepEqual([m.plannerCalls, m.falseCompletion], [0, 0], text);
  }
});

test('shadow metrics: math answers directly, zero tools, one call', async () => {
  const { result, calls } = await run([{ content: 'x = -1 (triple root).' }],
    () => turn('what is root of x^3+3x^2+3x+1=0'));
  assert.match(result, /-1/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].format, undefined);
});

test('shadow metrics: cancellation stops before next model call', async () => {
  const controller = new AbortController();
  const slow = tool('web_lookup', async () => { controller.abort();
    return { ok: true, data: {} }; });
  await assert.rejects(run([call('web_lookup')],
    () => turn('search shoes', [slow], { signal: controller.signal })),
    { name: 'AbortError' });
});

test('shadow metrics: partial failure reported, not false completion', async () => {
  const ran = [];
  const pdf = tool('file_create_pdf', async () => { ran.push('pdf');
    return { ok: true, data: { path: 'a.pdf' } }; });
  const docx = tool('file_create_docx', async () => { ran.push('docx');
    return { ok: false, error: 'disk full' }; });
  const { result, calls } = await run([
    call('file_create_pdf'), call('file_create_docx'),
    { content: 'PDF created; Word document failed: disk full.' },
  ], () => turn('make a pdf and a word document', [pdf, docx]));
  assert.match(result, /failed/i);
  assert.equal(metrics(calls, ran, result, true).falseCompletion, 0);
});

test('shadow metrics: attachment identity candidate, browser and MCP discovery', async () => {
  const row = (id, content, attachments = []) => ({ id, chatId: 'a', role: 'user', content, attachments });
  const upload = { kind: 'file', filename: 'report.txt', storedPath: 'r.txt', mimeType: 'text/plain' };
  const registry = buildContentRegistry([], row('now', 'summarize report', [upload]), 'summarize report');
  assert.ok(directLoopCandidate({ ...facts, hasCurrentAttachment: true, textLength: 'summarize report'.length }, 'fixture', registry));
  for (const name of ['web_current_page', 'mcp_list_project_files']) {
    const ran = [];
    const t = tool(name, async () => { ran.push(name); return { ok: true, data: { items: [] } }; });
    const { calls } = await run([call(name), { content: 'Done with observed data.' }],
      () => turn('use the available tool', [t]));
    assert.equal(calls.filter(c => c.format).length, 0, name);
    assert.equal(ran.length, 1, name);
  }
});

test('demoted gate: planner-declared search effect never becomes native visit', async () => {
  const text = 'find black sneakers size 7 on walmart.com';
  const registry = buildContentRegistry([], { id: 'now', chatId: 'a', role: 'user', content: text }, text);
  const { result: plan, calls } = await run([
    { kind: 'web', intent: 'action', effort: 'normal', contextScope: 'standalone',
      requiredEffects: ['navigate', 'search'],
      nativeAction: { name: 'computer_open', target: 'https://www.walmart.com/' } },
  ], () => semanticPlan('http://localhost', 'fixture', text, '', '',
    new AbortController().signal, '', registry, undefined, [], ''));
  assert.equal(plan.kind, 'web');
  assert.equal(plan.nativeAction, undefined);
  assert.deepEqual(plan.requiredEffects, ['navigate', 'search']);
  assert.equal(calls.length, 1, 'no browser-decision extra call');
});
