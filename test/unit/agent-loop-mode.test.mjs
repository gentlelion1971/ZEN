// Stage 5 Lane A step 1: flag-first direct Agent Loop entry.
// Shadow-compare fixtures: planner path vs direct path on representative
// turns, counting model calls and checking wrong-tool / false-completion
// behavior. Fixture evidence only - routing quality with a real local
// model on physical Windows remains a separate gate.
// Run: npm run build && node --experimental-strip-types --test --import=./test/unit/register.mjs test/unit/agent-loop-mode.test.mjs
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agentLoopDirectEnabled, directLoopEligible, directLoopPlan, DIRECT_LOOP_MAX_TEXT,
} from '../../dist/main/agent-loop-mode.js';
import { runAgentTurn } from '../../dist/main/agent.js';
import { semanticPlan } from '../../dist/main/semantic-planner.js';
import { buildContentRegistry } from '../../dist/main/content-registry.js';

const PERMS = {
  allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
  canBrowseWeb: true, canRunBrowser: true, canWriteFiles: false, canRunCommands: false,
};
const baseFacts = {
  enabled: true, sourceLocal: true, projectChat: false, remote: false,
  localModel: true, hasCurrentAttachment: false, hasPriorAttachment: false,
  previousTaskActive: false, resultValidatorOn: false, textLength: 40,
};

test('flag: default off, env wins, planner value is rollback', () => {
  assert.equal(agentLoopDirectEnabled({}, undefined), false);
  assert.equal(agentLoopDirectEnabled({}, ''), false);
  assert.equal(agentLoopDirectEnabled({ ZEN_AGENT_LOOP: 'direct' }, undefined), true);
  assert.equal(agentLoopDirectEnabled({}, 'direct'), true);
  assert.equal(agentLoopDirectEnabled({ ZEN_AGENT_LOOP: 'planner' }, 'direct'), false);
  assert.equal(agentLoopDirectEnabled({ ZEN_AGENT_LOOP: 'off' }, 'direct'), false);
});

test('eligibility is structural: planner-retained classes stay planner', () => {
  assert.equal(directLoopEligible(baseFacts), true);
  for (const patch of [
    { enabled: false }, { sourceLocal: false }, { projectChat: true },
    { remote: true }, { localModel: false }, { hasCurrentAttachment: true },
    { hasPriorAttachment: true }, { previousTaskActive: true },
    { resultValidatorOn: true }, { textLength: 0 },
    { textLength: DIRECT_LOOP_MAX_TEXT + 1 },
  ]) assert.equal(directLoopEligible({ ...baseFacts, ...patch }), false, JSON.stringify(patch));
});

test('direct plan keeps tools available and bounded recent context', () => {
  const plan = directLoopPlan('qwen3.5:9b');
  assert.equal(plan.kind, 'chat'); // desktop/image tools stay planner-gated
  assert.equal(plan.intent, 'uncertain'); // not question: tools are not stripped
  assert.equal(plan.contextScope, 'recent');
  assert.equal(plan.plannerModel, 'qwen3.5:9b');
});

// Scripted Ollama: each entry is one /api/chat response. stream:false is
// the planner call; stream:true NDJSON is an agent-loop inference.
function scriptedFetch(script, calls) {
  return async (_url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    const next = script.shift();
    assert.ok(next, 'unexpected extra model call');
    if (body.stream === false) {
      return Response.json({ done: true, message: { content: JSON.stringify(next) } });
    }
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

const turn = (text, tools = [], extra = {}) => runAgentTurn({
  model: 'fixture', chatId: 'fixture', projectId: null, permissions: PERMS,
  messages: [{ role: 'user', content: text }], tools,
  currentRequest: text, onToken: () => {},
  requestConfirmation: async () => false, ...extra,
});

test('shadow compare: ordinary question, planner 2 calls vs direct 1 call, no tools', async () => {
  const text = 'Why is the sky blue?';
  const plannerCalls = [];
  await withFetch([
    { kind: 'chat', intent: 'question', effort: 'small', contextScope: 'standalone' },
    { content: 'Rayleigh scattering.' },
  ], plannerCalls, async () => {
    const registry = buildContentRegistry([], { id: 'now', chatId: 'a', role: 'user', content: text }, text);
    const plan = await semanticPlan('http://localhost', 'fixture', text, '', '',
      new AbortController().signal, '', registry, undefined, [], '');
    assert.equal(plan.kind, 'chat');
    assert.equal(await turn(text), 'Rayleigh scattering.');
  });
  assert.equal(plannerCalls.length, 2);
  assert.ok(plannerCalls[0].format, 'first call is the planner classification');

  const directCalls = [];
  const answer = await withFetch([{ content: 'Rayleigh scattering.' }], directCalls,
    () => turn(text));
  assert.equal(answer, 'Rayleigh scattering.');
  assert.equal(directCalls.length, 1, 'direct ordinary chat is one inference');
  assert.equal(directCalls[0].format, undefined, 'no planner classification call');
});

test('shadow compare: shopping follow-up searches via current page, no planner call', async () => {
  let searched = 0;
  const pageTool = {
    name: 'web_current_page', description: 'search current page',
    parameters: { type: 'object', properties: { action: { type: 'string' }, query: { type: 'string' } } },
    requiresConfirmation: false,
    handler: async (args) => {
      searched++;
      assert.equal(args.action, 'search');
      assert.match(args.query, /sneaker/);
      return { ok: true, data: { results: [{ title: 'Boys sneaker size 7', price: '$39.98' }] } };
    },
  };
  const calls = [];
  const answer = await withFetch([
    { toolCalls: [{ function: { name: 'web_current_page', arguments: { action: 'search', query: 'sneaker size 7' } } }] },
    { content: 'Found one observed match at $39.98.' },
  ], calls, () => turn('sneaker, less than $50, no brand required', [pageTool],
    { browserRequest: 'sneaker, less than $50, no brand required' }));
  assert.equal(searched, 1);
  assert.match(answer, /\$39\.98/);
  assert.equal(calls.length, 2, 'tool step plus answer, zero planner calls');
  assert.ok(calls.every(c => c.format === undefined));
});

test('translation instruction at end: long source stays planner, short goes direct', async () => {
  const article = 'word '.repeat(1200) + '\nPlease translate this into Chinese.';
  assert.equal(directLoopEligible({ ...baseFacts, textLength: article.length }), false,
    'long source material keeps specialist/planner binding');
  const short = 'The meeting moved to Friday.\nPlease translate this into Chinese.';
  assert.equal(directLoopEligible({ ...baseFacts, textLength: short.length }), true);
  const calls = [];
  const answer = await withFetch([{ content: '会议改到星期五。' }], calls, () => turn(short));
  assert.equal(answer, '会议改到星期五。');
  assert.equal(calls.length, 1);
});

test('wrong tool name is an honest failure, never false completion', async () => {
  const calls = [];
  const answer = await withFetch([
    { toolCalls: [{ function: { name: 'image_generate', arguments: { prompt: 'shoes' } } }] },
    { content: 'I could not run that tool, so nothing was generated.' },
  ], calls, () => turn('find shoes size 7'));
  assert.match(answer, /could not|nothing/i);
  assert.equal(calls.length, 2);
  const toolReply = calls[1].messages.find(m => m.role === 'tool');
  assert.match(toolReply.content, /Unknown tool/);
});
