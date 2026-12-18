// Request-override regression (owner Windows screenshot 2026-12-18):
// asked "demo the skill you have one by one", then a user bubble showed
// assistant specialist narration ("Perfect! Now I'm in drawing
// specialist mode...") as if it were the request. Internal specialist /
// reminder prompts are system context only, assistant narration is
// assistant output only, and the stored user request is immutable.
// All code, comments, log messages and docs in this project are English only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAgentTurn } from '../../dist/main/agent.js';
import { addMessage, createChat, getDb, initDb, listMessages } from '../../dist/main/store.js';

const PERMS = { allowedEmailAccounts: [], allowedFolders: [], allowWeb: true, allowComputer: true };
const REQUEST = 'demo the skill you have one by one';
const NARRATION = 'Perfect! Now I am in drawing specialist mode. Let me create a bar chart showing monthly sales data: January $500, February $600, March $750, April $650, May $800.';

function stream(lines) {
  return new Response(lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
    { headers: { 'Content-Type': 'application/x-ndjson' } });
}

test('delegation + correction: original request stays the only user message', async (t) => {
  const payloads = [];
  const tools = [
    { name: 'web_search', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: false, error: 'No search results were verified.' }) },
    { name: 'weather_current', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: true, data: { summary: '39.3F' } }) },
    { name: 'info_current_time', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: true, data: { summary: 'now' } }) },
    { name: 'math_evaluate', description: '', parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
      handler: async () => ({ ok: true, data: { summary: '2+3=5' } }) },
  ];
  const call = (name, args = {}, content = '') => ({ done: true, message: { content, tool_calls: [{ function: { name, arguments: args } }] } });
  const script = [
    call('zen_delegate_specialist', { specialist: 'drawing', goal: 'demo skills one by one' }),
    call('web_search', { query: 'monthly sales' }, 'Demo 1: drawing.'),
    { done: true, message: { content: NARRATION } },
    call('weather_current', { place: '19066' }, 'Next demo item: weather.'),
    call('info_current_time', {}, 'Next demo item: time.'),
    call('math_evaluate', { expression: '2+3' }, 'Next demo item: math.'),
    { done: true, message: { content: 'Demo complete: weather, time and math checked; web search skipped.\n\n```chart\n{"type":"bar","labels":["Jan"],"datasets":[{"data":[500]}]}\n```' } },
  ];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    payloads.push(JSON.parse(init.body));
    return stream([script.shift()]);
  });
  const answer = await runAgentTurn({
    model: 'fixture', chatId: 'override', projectId: null, permissions: PERMS,
    messages: [
      { role: 'system', content: 'You are ZEN.' },
      { role: 'user', content: REQUEST },
    ],
    tools, currentRequest: REQUEST,
    onToken: () => {}, requestConfirmation: async () => false,
  });
  assert.equal(script.length, 0);
  assert.match(answer, /Demo complete/);
  assert.ok(payloads.length >= 5, `model steps ${payloads.length}`);
  for (const payload of payloads) {
    const users = payload.messages.filter((m) => m.role === 'user');
    assert.deepEqual(users.map((m) => m.content), [REQUEST],
      'the immutable original request is the only user-role message in every step');
    for (const m of payload.messages) {
      if (m.content?.includes('drawing specialist') || m.content?.includes('Original user request')) {
        assert.notEqual(m.role, 'user', 'internal prompt / narration never takes the user role');
      }
    }
    assert.ok(payload.messages.some((m) => m.role === 'system' &&
      m.content.includes('Original user request (immutable, verbatim, id ') &&
      m.content.includes(JSON.stringify(REQUEST))), 'anchor present as system context');
  }
});

test('stored messages are immutable: content and role cannot be overwritten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'request-override-test-'));
  try {
    initDb(dir);
    const chat = createChat('demo', null);
    const user = addMessage(chat.id, 'user', REQUEST);
    addMessage(chat.id, 'assistant', NARRATION);
    const db = getDb();
    assert.throws(() => db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(NARRATION, user.id),
      /immutable/);
    assert.throws(() => db.prepare("UPDATE messages SET role = 'user' WHERE role = 'assistant'").run(),
      /immutable/);
    const rows = listMessages(chat.id, 10);
    assert.deepEqual(rows.map((r) => [r.role, r.content]),
      [['user', REQUEST], ['assistant', NARRATION]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
