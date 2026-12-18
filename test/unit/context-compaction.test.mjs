// Context compaction (owner long-history demo + math/graph, 2026-12-17):
// step context must compact and retry, never terminal-stop; streamed
// work and charts survive an error with status appended below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { localStepMessages, compactToolContent, summarizeDropped } from '../../dist/main/agent-context.js';
import { numCtxForModel, estimateTokens, CHAT_REPLY_RESERVE_TOKENS } from '../../dist/main/ollama.js';
import { PuzzleBoard } from '../../dist/main/orchestrator-puzzle.js';
import { runAgentTurn } from '../../dist/main/agent.js';

const tools = [{ type: 'function', function: { name: 'math_solve', description: 'solve',
  parameters: { type: 'object', properties: {} } } }];

test('numCtxForModel: qwen3.5:9b gets 16384, 14b and unknown stay 8192', () => {
  assert.equal(numCtxForModel('qwen3.5:9b'), 16384);
  assert.equal(numCtxForModel('qwen3:8b'), 16384);
  assert.equal(numCtxForModel('qwen3:14b'), 8192);
  assert.equal(numCtxForModel('fixture'), 8192);
});

test('compactToolContent keeps verdict, shrinks payload', () => {
  const big = JSON.stringify({ ok: true, data: { items: Array.from({length: 200}, (_, i) => ({ i, text: 'x'.repeat(200) })) } });
  const out = compactToolContent(big, 800);
  assert.ok(out.length <= 800);
  assert.match(out, /"ok":true/);
  assert.match(out, /compacted/);
});

test('localStepMessages: huge history + steps compact, board and latest pair preserved, never null', () => {
  const input = [{ role: 'system', content: 'You are ZEN. '.repeat(100) }];
  for (let i = 0; i < 40; i++) {
    input.push({ role: 'user', content: `old request ${i} ` + 'detail '.repeat(300) });
    input.push({ role: 'assistant', content: `old answer ${i} ` + 'result '.repeat(300) });
  }
  input.push({ role: 'user', content: 'demo the skill you have one by one' });
  const steps = [];
  for (let i = 0; i < 12; i++) {
    steps.push({ role: 'assistant', content: `step ${i}`, tool_calls: [{ function: { name: 'math_solve', arguments: { equation: 'x'.repeat(500) } } }] });
    steps.push({ role: 'tool', content: JSON.stringify({ ok: i % 3 !== 0, data: { blob: 'y'.repeat(6000) } }) });
  }
  const board = new PuzzleBoard('demo');
  board.decompose([{ title: 'Email demo', criterion: 'accounts', expectedTools: ['email_list_accounts'] },
    { title: 'Math demo', criterion: 'roots', expectedTools: ['math_solve'] }]);
  board.recordReceipt('math_solve', true, 'roots -1, 1');
  const out = localStepMessages(input, steps, tools,
    { numCtx: 8192, boardSummary: board.compactSummary() });
  assert.ok(Array.isArray(out) && out.length > 2);
  const text = JSON.stringify(out);
  assert.match(text, /Puzzle board/);
  assert.match(text, /Math demo/);
  assert.match(text, /demo the skill you have one by one/);
  const tokens = out.reduce((n, m) => n + estimateTokens(m.content) +
    (m.tool_calls ? estimateTokens(JSON.stringify(m.tool_calls)) : 0) + 12, 0);
  assert.ok(tokens <= 8192 - CHAT_REPLY_RESERVE_TOKENS, `tokens ${tokens} over budget`);
  // Latest call/result pair intact and paired.
  const lastAssistant = [...out].reverse().find(m => m.tool_calls?.length);
  assert.ok(lastAssistant);
  assert.equal(out.at(-1).role, 'tool');
});

test('summarizeDropped is bounded and names completed calls', () => {
  const summary = summarizeDropped([
    { role: 'user', content: 'buy shoes size 7' },
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'web_search', arguments: {} } }] },
    { role: 'tool', content: JSON.stringify({ ok: true, data: {} }) },
  ]);
  assert.match(summary, /buy shoes size 7/);
  assert.match(summary, /called: web_search/);
  assert.match(summary, /must not be repeated/);
});

const PERMS = { allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
  canBrowseWeb: true, canRunBrowser: true, canWriteFiles: false, canRunCommands: false };
const streamResponse = (events) => ({ ok: true, body: { getReader: () => {
  let sent = false;
  return { read: async () => sent ? { done: true } :
    (sent = true, { done: false, value: new TextEncoder().encode(
      events.map(e => JSON.stringify(e)).join('\n') + '\n') }) };
} } });

test('agent: context error retries compacted; streamed math+chart preserved, status below', async (t) => {
  const bodies = [];
  const chart = '```chart\n{"type":"line","title":"y=x^2","labels":["-1","0","1"],"datasets":[{"label":"y","data":[1,0,1]}]}\n```';
  const script = [
    [{ done: true, message: { content: `Derivation: roots are -1 and 1.\n\n${chart}`,
      tool_calls: [{ function: { name: 'math_solve', arguments: {} } }] } }],
    [{ error: 'request exceeds the model context length' }],
    [{ error: 'request exceeds the model context length' }],
    [{ error: 'request exceeds the model context length' }],
  ];
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    bodies.push(JSON.parse(opts.body));
    return streamResponse(script.shift());
  });
  const answer = await runAgentTurn({
    model: 'qwen3.5:9b', chatId: 'ctx-fixture', projectId: null, permissions: PERMS,
    messages: [{ role: 'user', content: 'solve and graph x^2-1=0' }],
    tools: [{ name: 'math_solve', description: 'solve', parameters: { type: 'object', properties: {} },
      requiresConfirmation: false, handler: async () => ({ ok: true, data: { roots: [-1, 1] } }) }],
    currentRequest: 'solve and graph x^2-1=0',
    onToken: () => {}, requestConfirmation: async () => false,
  });
  assert.equal(bodies.length, 4, 'initial step plus two compacted retries');
  assert.equal(bodies[0].options.num_ctx, 16384);
  assert.match(JSON.stringify(bodies[2].messages), /compacted/);
  assert.match(answer, /Derivation: roots are -1 and 1/);
  assert.ok(answer.includes(chart), 'chart preserved');
  assert.ok(answer.indexOf('Status:') > answer.indexOf(chart), 'status appended below completed work');
  assert.doesNotMatch(answer, /^I stopped because this step exceeded/);
});
