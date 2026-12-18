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
  agentLoopDirectEnabled, chooseDirectLoopPlan, directLoopCandidate, directLoopEligible, directLoopPlan, DIRECT_LOOP_MAX_TEXT,
} from '../../dist/main/agent-loop-mode.js';
import { runAgentTurn } from '../../dist/main/agent.js';
import { semanticPlan } from '../../dist/main/semantic-planner.js';
import { buildContentRegistry, resolveExecutionSources, taskForPlan } from '../../dist/main/content-registry.js';

const PERMS = {
  allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
  canBrowseWeb: true, canRunBrowser: true, canWriteFiles: false, canRunCommands: false,
};
const baseFacts = {
  enabled: true, sourceLocal: true, projectChat: false, remote: false,
  localModel: true, hasCurrentAttachment: false, hasPriorAttachment: false,
  previousTaskActive: false, resultValidatorOn: false, textLength: 40,
};

test('flag: direct loop default on, env wins, planner value is rollback', () => {
  assert.equal(agentLoopDirectEnabled({}, undefined), true);
  assert.equal(agentLoopDirectEnabled({}, ''), true);
  assert.equal(agentLoopDirectEnabled({}, 'planner'), false);
  assert.equal(agentLoopDirectEnabled({ ZEN_AGENT_LOOP: 'direct' }, undefined), true);
  assert.equal(agentLoopDirectEnabled({}, 'direct'), true);
  assert.equal(agentLoopDirectEnabled({ ZEN_AGENT_LOOP: 'planner' }, 'direct'), false);
  assert.equal(agentLoopDirectEnabled({ ZEN_AGENT_LOOP: 'off' }, 'direct'), false);
});

test('eligibility is structural: planner-retained classes stay planner', () => {
  assert.equal(directLoopEligible(baseFacts), true);
  for (const patch of [
    { enabled: false }, { sourceLocal: false }, { projectChat: true },
    { remote: true }, { localModel: false },
    { resultValidatorOn: true }, { textLength: 0 },
    { textLength: DIRECT_LOOP_MAX_TEXT + 1 },
  ]) assert.equal(directLoopEligible({ ...baseFacts, ...patch }), false, JSON.stringify(patch));
});

test('direct plan keeps tools available and bounded recent context', () => {
  const plan = directLoopPlan('qwen3.5:9b');
  assert.equal(plan.kind, 'chat'); // container only; directLoop tool filters open the pool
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
  const answer = await withFetch([{ content: '\u4f1a\u8bae\u6539\u5230\u661f\u671f\u4e94。' }], calls, () => turn(short));
  assert.equal(answer, '\u4f1a\u8bae\u6539\u5230\u661f\u671f\u4e94。');
  assert.equal(calls.length, 1);
});

test('direct zero-tool false claim gets one bounded correction, then stands for the gate', async () => {
  const calls = [];
  const answer = await withFetch([
    { content: 'I typed the requested text successfully.' },
    { content: 'I typed the requested text successfully.' },
  ], calls, () => turn('Type the text sample into the test editor.'));
  assert.equal(calls.length, 2, 'claim plus one correction, no planner call');
  assert.ok(calls.every(c => c.format === undefined));
  assert.match(JSON.stringify(calls[1].messages), /No tool ran yet/);
  assert.equal(answer, 'I typed the requested text successfully.',
    'loop returns the repeated claim; main suppresses it with no tool receipt');
});

test('direct honest answer after correction is accepted without a tool', async () => {
  const calls = [];
  const answer = await withFetch([
    { content: 'I typed the requested text successfully.' },
    { content: 'I cannot type into that editor because no window is selected. Which editor should I use?' },
    // Inability-claim judge self-check: a clarifying question is not
    // a capability claim, so the honest answer stands.
    { content: '{"inabilityClaim":false,"safetyRefusal":false}' },
  ], calls, () => turn('Type the text sample into the test editor.'));
  assert.equal(calls.length, 3);
  assert.match(answer, /cannot type/);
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

const upload = storedPath => ({kind:'file', filename:'report.txt', storedPath, mimeType:'text/plain'});
const row = (id, content, attachments = []) => ({id, chatId:'a', role:'user', content, attachments});

test('shadow: extended text retains both edges and avoids one inference', async () => {
  const text = 'FIRST ' + 'word '.repeat(990) + 'LAST: summarize both ends';
  const registry = buildContentRegistry([], row('now',text), text);
  const facts = {...baseFacts, textLength:text.length};
  assert.ok(directLoopEligible(facts));
  assert.ok(directLoopCandidate(facts,'fixture',registry));
  for (const textLength of [NaN, Infinity, 1.5, -1, DIRECT_LOOP_MAX_TEXT+1])
    assert.equal(directLoopEligible({...facts,textLength}),false);
  const legacy = [], direct = [];
  await withFetch([{kind:'chat',intent:'question',effort:'small',contextScope:'standalone'},
    {content:'Both ends.'}],legacy,async()=>{
    await semanticPlan('http://localhost','fixture',text,'','',new AbortController().signal,'',registry);
    await turn(text);
  });
  await withFetch([{content:'Both ends.'}],direct,()=>turn(text));
  assert.equal(legacy.length,2);
  assert.equal(direct.length,1);
  assert.equal(direct[0].messages.at(-1).content,text);
});

test('shadow: current upload matches planner identity despite identical filenames', async () => {
  const text = 'Summarize the attached report';
  const history = [row('old','old',[upload('old.txt')])];
  const current = row('now',text,[upload('new.txt')]);
  const registry = buildContentRegistry(history,current,text);
  const facts = {...baseFacts, textLength:text.length, hasPriorAttachment:true, hasCurrentAttachment:true};
  const direct = directLoopCandidate(facts,'fixture',registry);
  const calls = [];
  const legacy = await withFetch([
    {kind:'chat',intent:'question',effort:'normal',contextScope:'standalone'},
    {kind:'chat',effort:'normal',sourceMode:'single',sourceRefs:['a2'],continuation:false},
  ],calls,()=>semanticPlan('http://localhost','fixture',text,'','',new AbortController().signal,'',registry,undefined,history));
  for (const plan of [legacy,direct])
    assert.deepEqual(resolveExecutionSources(plan,registry).map(e=>e.id),['attachment:now:new.txt']);
  assert.equal(calls.length,2);
  assert.equal(directLoopCandidate(facts,'fixture',
    buildContentRegistry(history,row('now',text,[{...upload('x'),kind:'image'}]),text)),undefined,
    'current image keeps vision/planner fallback');
  assert.ok(directLoopCandidate(facts,'fixture',
    buildContentRegistry(history,row('now',text,[upload('x'),upload('y')]),text)),
    'multiple documents are model-owned context, not a planner reason');
  assert.equal(directLoopCandidate({...facts,enabled:false},'fixture',registry),undefined);
});

test('shadow: continuation requires a bound request and offered source, preserves prior receipts', async () => {
  const text = 'Explain the second line';
  const current = row('now',text);
  const previous = {kind:'chat',status:'stopped',goal:'Read',requestIds:['old'],
    sourceIds:['attachment:old:old.txt'],ledger:[{tool:'read',outcome:'reported'}]};
  const history = [row('first','first',[upload('other.txt')]),row('old','read',[upload('old.txt')])];
  const registry = buildContentRegistry(history,current,text,previous);
  const facts = {...baseFacts,textLength:text.length,hasPriorAttachment:true,previousTaskActive:true};
  const candidate = (id,task=previous)=>directLoopCandidate(facts,'fixture',registry,task,id);
  const plan = candidate(undefined);
  assert.ok(plan, 'active previous task is offered as context; model decides continuation');
  assert.equal(plan.contextScope,'task');
  const calls = [];
  const legacy = await withFetch([
    {kind:'chat',intent:'question',contextScope:'task',effort:'normal',continuation:true},
    {kind:'chat',effort:'normal',sourceMode:'single',sourceRefs:['a2'],continuation:true},
  ],calls,()=>semanticPlan('http://localhost','fixture',text,'','',new AbortController().signal,'',registry,previous,history));
  assert.equal(calls.length,2);
  const next = taskForPlan(previous,plan,current,resolveExecutionSources(plan,registry));
  const baseline = taskForPlan(previous,legacy,current,resolveExecutionSources(legacy,registry));
  assert.deepEqual(next.sourceIds,baseline.sourceIds);
  assert.deepEqual(next.requestIds,baseline.requestIds);
  assert.deepEqual(next.ledger,baseline.ledger);
  assert.deepEqual(next.requestIds,['old','now']);
  assert.deepEqual(next.sourceIds,previous.sourceIds);
  assert.deepEqual(next.ledger,previous.ledger);
});

const proposal = {function:{name:'read_fixture',arguments:{}}};
const tool = {name:'read_fixture',description:'Read',parameters:{type:'object',properties:{}},requiresConfirmation:true};

test('revoked after approval: one failed trace and no handler', async()=>{
  const traces = [];
  let allowed = true, ran = 0;
  await withFetch([{toolCalls:[proposal]}],[],()=>turn('read',
    [{...tool,handler:async()=>{ran++;return {ok:true};}}],{
      requestConfirmation:async()=>{allowed=false;return true;},
      refreshTool:t=>allowed?t:undefined,
      onTraceEvent:(event,saved)=>traces.push([event.ok,saved]),
    }));
  assert.equal(ran,0);
  assert.deepEqual(traces,[[false,false]]);
});

test('Stop during approval prevents dispatch and is not a refusal', async()=>{
  const controller = new AbortController();
  let ran = 0;
  const traces = [];
  await assert.rejects(withFetch([{toolCalls:[proposal]}],[],()=>turn('read',
    [{...tool,handler:async()=>{ran++;return {ok:true};}}],{
      signal:controller.signal, requestConfirmation:async()=>{controller.abort();return false;},
      onTraceEvent:e=>traces.push(e),
    })),{name:'AbortError'});
  assert.equal(ran,0);
  assert.deepEqual(traces,[]);
});

test('Stop inside handler retains one real receipt and skips the next call', async()=>{
  const controller = new AbortController();
  const events = [], calls = [];
  await assert.rejects(withFetch([{toolCalls:[proposal,proposal]}],calls,()=>turn('read',
    [{...tool,requiresConfirmation:false,handler:async()=>{controller.abort();return {ok:true};}}],{
      signal:controller.signal,onToolResult:()=>events.push('saved'),
      onTraceEvent:(e,saved)=>events.push([e.ok,saved]),
    })),{name:'AbortError'});
  assert.deepEqual(events,['saved',[true,true]]);
  assert.equal(calls.length,1);
});

test('unsafe page batch reports both rejected proposals without handler evidence', async()=>{
  const traces = [];
  const page = {function:{name:'web_current_page',arguments:{action:'read'}}};
  const answer = await withFetch([{toolCalls:[page,proposal]}],[],()=>turn('inspect',[],{
    onTraceEvent:(e,saved)=>traces.push([e.name,e.ok,saved]),
  }));
  assert.match(answer,/No action ran/);
  assert.deepEqual(traces,[['web_current_page',false,false],['read_fixture',false,false]]);
});

test('production composition: directPlan precedence, candidate intact, planner fallback', () => {
  const text = 'Summarize the attached report';
  const current = row('now', text, [upload('new.txt')]);
  const registry = buildContentRegistry([], current, text);
  const facts = {...baseFacts, textLength:text.length, hasCurrentAttachment:true};
  const existing = {kind:'web', intent:'action', effort:'normal', contextScope:'task'};
  assert.equal(chooseDirectLoopPlan(existing, facts, 'fixture', registry), existing);
  const candidate = chooseDirectLoopPlan(undefined, facts, 'fixture', registry);
  assert.equal(candidate.sourceMode, 'single');
  assert.deepEqual(resolveExecutionSources(candidate, registry).map(e=>e.id),
    ['attachment:now:new.txt']);
  assert.equal(chooseDirectLoopPlan(undefined, {...facts, enabled:false},
    'fixture', registry), undefined, 'flag off falls back to planner');
  const previous = {kind:'chat', status:'stopped', goal:'old', requestIds:['old'], sourceIds:[]};
  const continued = chooseDirectLoopPlan(undefined,
    {...baseFacts, textLength:5, previousTaskActive:true}, 'fixture',
    buildContentRegistry([row('old','hello')], row('now','again'), 'again'),
    previous, undefined);
  assert.equal(continued.contextScope, 'task',
    'previous task offered as context; the model creates/decides the task');
});

test('owner screenshots: finance chart auto-appended, demo try-all recognized', async () => {
  const finance = {
    name: 'finance_price_history', description: 'stock history',
    parameters: { type: 'object', properties: { symbol: { type: 'string' } } },
    requiresConfirmation: false,
    handler: async () => ({ ok: true, data: { symbol: 'NVDA',
      chartMarkdown: '```chart\n{"type":"line","data":{"labels":["2026-06-01"],"datasets":[{"data":[100]}]}}\n```' } }),
  };
  const calls = [];
  const answer = await withFetch([
    { toolCalls: [{ function: { name: 'finance_price_history', arguments: { symbol: 'NVDA' } } }] },
    { content: 'NVDA trend summary from the fetched data.' },
  ], calls, () => turn('show me nvidia stock price last 6 months draw graph trend', [finance]));
  assert.match(answer, /```chart/, 'successful fetch always shows its graph');
  const { isDemoRequest } = await import('../../dist/main/demo-mode.js');
  assert.equal(isDemoRequest('try all of them one by one'), true);
  assert.equal(isDemoRequest('create a demo Calendar events and reminders'), true);
});
