// Specialist agents: registry, delegation resolution, capability
// acquisition, and mock-model end-to-end delegation inside the single
// Agent Loop. Fixture evidence only - physical Windows/qwen acceptance
// remains owner-side. English only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgentTurn } from '../../dist/main/agent.js';
import {
  SPECIALISTS, specialistById, specialistTools, resolveDelegation,
  capabilityAcquisitionPlan, delegateName,
} from '../../dist/main/specialist-agents.js';

const PERMS = { allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
  canBrowseWeb: true, canRunBrowser: true, canWriteFiles: true, canRunCommands: false };
const REGISTRY = ['web_search', 'web_lookup', 'web_current_page', 'email_send',
  'computer_inventory', 'computer_open', 'image_generate', 'file_create_pdf',
  'zen_prepare_model', 'zen_prepare_voice', 'zen_diagnostics', 'memory_set',
  'system_resources', 'runtime_info', 'math_solve', 'math_evaluate', 'math_plot_data',
  'file_read', 'file_write', 'file_list', 'computer_search_files', 'computer_shell',
  'zen_create_tool', 'weather_current', 'finance_history'];

test('registry has installation, shopping, drawing and more', () => {
  assert.deepEqual(SPECIALISTS.map((s) => s.id),
    ['installation', 'shopping', 'drawing', 'document', 'system', 'memory', 'voice_camera',
     'math', 'coding', 'research_data']);
  for (const s of SPECIALISTS) {
    assert.ok(s.systemPrompt.length > 100, s.id);
    assert.ok(s.description.length > 20, s.id);
  }
});

test('tool subsets come from the allowed registry only', () => {
  const shopping = specialistTools(specialistById('shopping'), REGISTRY);
  assert.ok(shopping.includes('web_lookup') && shopping.includes('web_current_page'));
  assert.ok(!shopping.includes('email_send'), 'shopping must not get email');
  const drawing = specialistTools(specialistById('drawing'), REGISTRY);
  assert.ok(drawing.includes('computer_inventory'), 'drawing disk/RAM uses local inventory');
  assert.ok(!drawing.includes('web_lookup'), 'drawing must not site-search local data');
  const install = specialistTools(specialistById('installation'), REGISTRY);
  assert.ok(install.includes('zen_prepare_model') && install.includes('zen_prepare_voice'));
  // A tool absent from the allowed registry is never granted.
  assert.deepEqual(specialistTools(specialistById('shopping'), ['email_send']), []);
  const math = specialistTools(specialistById('math'), REGISTRY);
  assert.deepEqual(math.sort(), ['math_evaluate', 'math_plot_data', 'math_solve']);
  const coding = specialistTools(specialistById('coding'), REGISTRY);
  assert.ok(coding.includes('file_write') && coding.includes('computer_shell')
    && coding.includes('zen_create_tool'), 'coding edits, tests, creates tools');
  assert.ok(!coding.includes('email_send'));
  const research = specialistTools(specialistById('research_data'), REGISTRY);
  assert.ok(research.includes('weather_current') && research.includes('finance_history')
    && research.includes('web_search') && research.includes('math_evaluate'));
});

test('invalid delegation is rejected, valid delegation carries prompt and task', () => {
  assert.equal(resolveDelegation({ specialist: 'nope', goal: 'x' }, REGISTRY), undefined);
  assert.equal(resolveDelegation({ specialist: 'shopping', goal: '  ' }, REGISTRY), undefined);
  const d = resolveDelegation(
    { specialist: 'shopping', goal: 'boy shoes size 7 black under $50',
      constraints: 'size 7, black, budget $50' }, REGISTRY);
  assert.equal(d.profile.id, 'shopping');
  assert.equal(d.task.state, 'running');
  assert.match(d.prompt, /shopping specialist/);
  assert.match(d.prompt, /budget \$50/);
  assert.ok(d.toolNames.includes('web_current_page'));
});

test('missing capability becomes an acquisition plan, not a refusal', () => {
  const plan = capabilityAcquisitionPlan('pdf-ocr-engine', REGISTRY);
  assert.equal(plan.needsUserApproval, true);
  assert.match(plan.steps.join(' '), /Search the tool registry/);
  assert.match(plan.steps.join(' '), /approve/);
  const d = resolveDelegation(
    { specialist: 'installation', goal: 'set up OCR', missingCapability: 'ocr language files' },
    REGISTRY);
  assert.ok(d.task.acquisition);
  assert.match(d.prompt, /Capability acquisition/);
});

function scripted(script, calls) {
  return async (_url, opts) => {
    const body = JSON.parse(opts.body); calls.push(body);
    const next = script.shift(); assert.ok(next, 'unexpected extra model call');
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
const tool = (name, handler) => ({ name, description: `${name} tool`,
  parameters: { type: 'object', properties: {} }, requiresConfirmation: false, handler });
const call = (name, args = {}) => ({ toolCalls: [{ function: { name, arguments: args } }] });
const turn = (text, tools) => runAgentTurn({
  model: 'fixture', chatId: 'specialist', projectId: null, permissions: PERMS,
  messages: [{ role: 'user', content: text }], tools, currentRequest: text,
  onToken: () => {}, requestConfirmation: async () => false });

test('mock delegation: front desk delegates shopping, specialist tools loaded', async () => {
  const ran = [];
  const tools = [
    tool('web_lookup', async () => { ran.push('web_lookup');
      return { ok: true, data: { results: [{ title: 'Boys black sneaker size 7', price: '$39' }] } }; }),
    tool('email_send', async () => { ran.push('email_send'); return { ok: true }; }),
  ];
  const { result, calls } = await run([
    call(delegateName, { specialist: 'shopping', goal: 'boy shoes size 7 black under $50 on walmart.com',
      constraints: 'size 7, black, budget $50' }),
    call('web_lookup', { site: 'walmart.com', query: 'boys black sneaker size 7' }),
    { content: 'Observed one match at $39.' },
  ], () => turn('shop boy shoes size 7 black sneaker under $50 on walmart.com', tools));
  assert.equal(result, 'Observed one match at $39.');
  assert.deepEqual(ran, ['web_lookup']);
  // First step offered delegation; second step is the specialist subset:
  // web_lookup present, email_send absent, specialist prompt injected.
  assert.ok(calls[0].tools.some((t) => t.function.name === delegateName));
  const secondTools = calls[1].tools.map((t) => t.function.name);
  assert.ok(secondTools.includes('web_lookup'));
  assert.ok(!secondTools.includes('email_send'));
  assert.match(JSON.stringify(calls[1].messages), /shopping specialist/);
});

test('mock delegation: drawing disk/RAM uses computer_inventory, no site search', async () => {
  const ran = [];
  const tools = [
    tool('computer_inventory', async () => { ran.push('computer_inventory');
      return { ok: true, data: { disks: [{ name: 'C:', usedGb: 300, totalGb: 512 }],
        ram: { usedGb: 18, totalGb: 32 } } }; }),
    tool('web_lookup', async () => { ran.push('web_lookup'); return { ok: true }; }),
  ];
  const { result, calls } = await run([
    call(delegateName, { specialist: 'drawing', goal: 'diagram of disk and RAM usage' }),
    call('computer_inventory'),
    { content: '```chart\n{"type":"bar","title":"Disk","labels":["C:"],"datasets":[{"label":"Used GB","data":[300]}]}\n```\nC: 300/512 GB, RAM 18/32 GB.' },
  ], () => turn('draw diagram to show my disks usage status and ram status', tools));
  assert.match(result, /300\/512/);
  assert.deepEqual(ran, ['computer_inventory']);
  const secondTools = calls[1].tools.map((t) => t.function.name);
  assert.ok(secondTools.includes('computer_inventory'));
  assert.ok(!secondTools.includes('web_lookup'));
});

test('mock delegation: installation specialist, invalid specialist corrected', async () => {
  const ran = [];
  const tools = [
    tool('zen_diagnostics', async () => { ran.push('zen_diagnostics');
      return { ok: true, data: { voice: 'missing' } }; }),
    tool('zen_prepare_voice', async () => { ran.push('zen_prepare_voice');
      return { ok: true, data: { installed: true } }; }),
  ];
  const { result } = await run([
    call(delegateName, { specialist: 'installer', goal: 'install voice' }),
    call(delegateName, { specialist: 'installation', goal: 'install voice',
      missingCapability: 'voice components' }),
    call('zen_diagnostics'),
    { content: 'Voice components are missing; installation needs your approval to download.' },
  ], () => turn('install voice for me', tools));
  assert.match(result, /approval/);
  assert.deepEqual(ran, ['zen_diagnostics']);
});

test('mock delegation: math specialist solves via math_solve, no browser', async () => {
  const ran = [];
  const tools = [
    tool('math_solve', async () => { ran.push('math_solve');
      return { ok: true, data: { roots: [{ value: '-1', multiplicity: 2 }, { value: '1', multiplicity: 1 }], verified: true } }; }),
    tool('web_lookup', async () => { ran.push('web_lookup'); return { ok: true }; }),
  ];
  const { result, calls } = await run([
    call(delegateName, { specialist: 'math', goal: 'roots of x^3+x^2-x-1=0' }),
    call('math_solve', { equation: 'x^3+x^2-x-1=0' }),
    { content: '(x-1)(x+1)^2=0, roots x=1 and x=-1 (double), verified by substitution.' },
  ], () => turn('what is root of x^3+x^2-x-1=0?', tools));
  assert.match(result, /x=-1/);
  assert.deepEqual(ran, ['math_solve']);
  const secondTools = calls[1].tools.map((t) => t.function.name);
  assert.ok(secondTools.includes('math_solve') && !secondTools.includes('web_lookup'));
  assert.match(JSON.stringify(calls[1].messages), /math specialist/);
});

test('mock delegation: coding specialist edits and tests, no email', async () => {
  const ran = [];
  const tools = [
    tool('file_read', async () => { ran.push('file_read'); return { ok: true, data: 'code' }; }),
    tool('file_write', async () => { ran.push('file_write'); return { ok: true }; }),
    tool('email_send', async () => { ran.push('email_send'); return { ok: true }; }),
  ];
  const { result, calls } = await run([
    call(delegateName, { specialist: 'coding', goal: 'fix the parser bug and run tests' }),
    call('file_read', { path: 'src/parser.ts' }),
    { content: 'Read the parser; next edit and test.' },
  ], () => turn('fix the parser bug in my project', tools));
  assert.match(result, /parser/);
  assert.deepEqual(ran, ['file_read']);
  const secondTools = calls[1].tools.map((t) => t.function.name);
  assert.ok(secondTools.includes('file_write') && !secondTools.includes('email_send'));
  assert.match(JSON.stringify(calls[1].messages), /coding specialist/);
});
