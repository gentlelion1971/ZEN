// Prompt budget + stable-prefix regression (CPU validation 2026-12-17):
// each model call re-evaluated a ~3,600-token prompt with almost no
// prefix-cache reuse (~130 s/call on the shared VM CPU). These tests pin
// the slimmed sizes and the cache-friendly ordering: static prompt heads
// are byte-stable, variable data is appended after them, and the lazy
// tool catalog carries no per-tool-name enum.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemPrompt, FRONTDESK_STATIC_PROMPT } from '../../dist/main/agent.js';
import {
  PLANNER_INTENT_SYSTEM, PLANNER_PARAMS_SYSTEM, semanticPlan,
} from '../../dist/main/semantic-planner.js';
import { localToolCatalog } from '../../dist/main/agent-context.js';
import { estimateTokens } from '../../dist/main/ollama.js';

test('frontdesk static head stays within budget and keeps key rules', () => {
  // Before slimming: static head ~9,000 chars; total with model+folder
  // 9,468 chars / ~2,367 est. tokens.
  assert.ok(FRONTDESK_STATIC_PROMPT.length <= 6400,
    `static head ${FRONTDESK_STATIC_PROMPT.length} chars over budget`);
  for (const rule of [
    /front desk/, /zen_delegate_specialist/, /zen_create_agent/,
    /weather_current/, /finance_history/, /scheduled_job_create/,
    /avatar_set tool/, /image_generate tool/, /never say you cannot draw/,
    /A chart needs a SERIES/, /never echo raw tool output/,
    /Low-risk read-only/, /Never send email/,
  ]) assert.match(FRONTDESK_STATIC_PROMPT, rule);
});

test('frontdesk variable data appends after the static head (prefix-stable)', () => {
  const a = buildSystemPrompt([], null, [], undefined, 'qwen3.5:9b', 'D:\\ZEN Files');
  const b = buildSystemPrompt(
    [{ scope: 'global', key: 'city', value: 'Merion Station' }],
    null,
    [{ id: '1', label: 'Gmail', username: 'x@gmail.com' }],
    undefined, 'qwen3:8b', 'E:\\Other Files',
  );
  // Different model/folder/accounts/memory must not change the head bytes.
  assert.ok(a.startsWith(FRONTDESK_STATIC_PROMPT));
  assert.ok(b.startsWith(FRONTDESK_STATIC_PROMPT));
  assert.ok(estimateTokens(a) <= 1750, `frontdesk total ${estimateTokens(a)} tok`);
});

test('planner intent/params prompts stay within budget and keep routing rules', () => {
  // Before slimming: intent system 5,225 chars / ~1,307 est. tokens.
  assert.ok(PLANNER_INTENT_SYSTEM.length <= 3500,
    `planner intent ${PLANNER_INTENT_SYSTEM.length} chars over budget`);
  assert.ok(PLANNER_PARAMS_SYSTEM.length <= 1400,
    `planner params ${PLANNER_PARAMS_SYSTEM.length} chars over budget`);
  for (const rule of [
    /Math \(roots/, /never computer \(direct answer or math_solve/,
    /Weather\/forecast\/time/, /Stock price history/,
    /Local system status/, /Named site \+ item/,
    /requiredEffects navigate\+search/, /Affirmative or continuation reply/,
    /never invent a browser/, /source material/,
  ]) assert.match(PLANNER_INTENT_SYSTEM, rule);
  for (const rule of [/sourceRefs/, /scopeEvidence/, /language, never preference/]) {
    assert.match(PLANNER_PARAMS_SYSTEM, rule);
  }
});

test('planner call payload (system+user+format) stays slim for a short request', async () => {
  const old = globalThis.fetch;
  const bodies = [];
  try {
    globalThis.fetch = async (_url, opts) => {
      bodies.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({
        done: true,
        message: { content: JSON.stringify({ intent: 'question', kind: 'chat', effort: 'small', contextScope: 'standalone' }) },
      }));
    };
    const plan = await semanticPlan('http://localhost', 'mock',
      'Reply with exactly: OK', '', '', new AbortController().signal);
    assert.equal(plan.kind, 'chat');
    assert.equal(bodies.length, 1);
    const total = estimateTokens(
      bodies[0].messages[0].content + bodies[0].messages[1].content
      + JSON.stringify(bodies[0].format));
    // Before slimming: ~1,601 est. tokens for this exact call.
    assert.ok(total <= 1200, `planner payload ${total} tok over budget`);
    // System head is the exported static string, byte for byte.
    assert.equal(bodies[0].messages[0].content, PLANNER_INTENT_SYSTEM);
  } finally {
    globalThis.fetch = old;
  }
});

test('lazy catalog: no tool-name enum, bounded total, unknown names rejected', () => {
  const fake = Array.from({ length: 90 }, (_, i) => ({
    type: 'function',
    function: {
      name: `tool_number_${i}_with_long_name`,
      description: 'x'.repeat(200),
      parameters: { type: 'object', properties: {} },
    },
  }));
  const catalog = localToolCatalog(fake);
  assert.equal(catalog.lazy, true);
  const defs = catalog.current();
  const select = defs.find((t) => t.function.name === 'zen_select_tools');
  assert.ok(select);
  assert.equal(select.function.parameters.properties.names.items.enum, undefined,
    'select tool must not enumerate every tool name');
  const total = defs.reduce((n, t) => n + estimateTokens(JSON.stringify(t)), 0);
  // Before slimming the same 90-tool catalog cost ~1,770 est. tokens/step.
  assert.ok(total <= 800, `lazy catalog ${total} tok over budget`);
  // Host validation still gates loading: unknown names never load.
  assert.equal(catalog.select(['invented_tool']), false);
  assert.equal(catalog.select(['tool_number_3_with_long_name']), true);
});

test('capability search returns truncated descriptions', () => {
  const fake = Array.from({ length: 40 }, (_, i) => ({
    type: 'function',
    function: {
      name: `weather_tool_${i}`,
      description: `weather forecast ${'detail '.repeat(60)}`,
      parameters: { type: 'object', properties: {} },
    },
  }));
  const catalog = localToolCatalog(fake);
  const result = catalog.searchCapabilities('weather forecast');
  assert.ok(result.matches.length > 0);
  for (const match of result.matches) {
    assert.ok(match.description.length <= 180,
      `match description ${match.description.length} chars not truncated`);
  }
});
