// Regression tests for the 2026-12-17 owner demo crash: "show me the
// demo of these skill one by one" ran email_list_accounts and
// computer_inventory, then the model emitted a malformed XML tool call,
// Ollama rejected it with a raw "XML syntax error ... element <function>
// closed by </parameter>", and the completed demo results disappeared.
// Fix: tolerant XML tool-call extraction, bounded correction retry, and
// partial-progress preservation. Fixture evidence only.
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isOllamaXmlToolCallError, ollamaChatStream, parseXmlToolCalls,
} from '../../dist/main/ollama.js';
import { runAgentTurn } from '../../dist/main/agent.js';

test('parseXmlToolCalls: Qwen function/parameter form', () => {
  const { toolCalls, content } = parseXmlToolCalls(
    'Checking now.\n<function=email_list_inbox><parameter=accountId>a1</parameter>' +
    '<parameter=limit>5</parameter></function>');
  assert.deepEqual(toolCalls, [{
    function: { name: 'email_list_inbox', arguments: { accountId: 'a1', limit: 5 } },
  }]);
  assert.equal(content, 'Checking now.');
});

test('parseXmlToolCalls: mismatched </parameter> closing the function', () => {
  // The exact owner failure shape: element <function> closed by </parameter>.
  const { toolCalls, content } = parseXmlToolCalls(
    '<function=file_create_docx><parameter=title>Demo</parameter></parameter>');
  assert.deepEqual(toolCalls, [{
    function: { name: 'file_create_docx', arguments: { title: 'Demo' } },
  }]);
  assert.equal(content, '');
});

test('parseXmlToolCalls: name attributes, JSON arguments, missing closes', () => {
  assert.deepEqual(
    parseXmlToolCalls('<function name="computer_inventory"><parameter name="detail">full</parameter></function>').toolCalls,
    [{ function: { name: 'computer_inventory', arguments: { detail: 'full' } } }]);
  assert.deepEqual(
    parseXmlToolCalls('<function=web_search><arguments>{"query":"zen","count":3}</arguments></function>').toolCalls,
    [{ function: { name: 'web_search', arguments: { query: 'zen', count: 3 } } }]);
  assert.deepEqual(
    parseXmlToolCalls('<tool_call><function=reminder_create><parameter=text>Call Sam').toolCalls,
    [{ function: { name: 'reminder_create', arguments: { text: 'Call Sam' } } }]);
  assert.deepEqual(
    parseXmlToolCalls('<function><name>calendar_list</name><parameter=days>7</function>').toolCalls,
    [{ function: { name: 'calendar_list', arguments: { days: 7 } } }]);
});

test('parseXmlToolCalls: multiple calls keep surrounding text, plain text untouched', () => {
  const { toolCalls, content } = parseXmlToolCalls(
    'First <function=a_tool></function> then <function=b_tool><parameter=x>true</parameter></function> done.');
  assert.deepEqual(toolCalls.map((c) => c.function.name), ['a_tool', 'b_tool']);
  assert.equal(toolCalls[1].function.arguments.x, true);
  assert.match(content, /First/);
  assert.match(content, /done\./);
  assert.doesNotMatch(content, /<function/);
  assert.deepEqual(parseXmlToolCalls('No calls here.'), { toolCalls: [], content: 'No calls here.' });
});

function streamResponse(lines) {
  return new Response(lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
    { headers: { 'Content-Type': 'application/x-ndjson' } });
}

test('ollamaChatStream: XML tool call in content is extracted, markup never streams', async (t) => {
  const tokens = [];
  t.mock.method(globalThis, 'fetch', async () => streamResponse([
    { message: { content: 'Demo 3: documents. <func' } },
    { message: { content: 'tion=file_create_docx><parameter=title>Demo</parameter></parameter>' }, done: true },
  ]));
  const result = await ollamaChatStream({
    model: 'mock', messages: [],
    tools: [{ type: 'function', function: { name: 'file_create_docx', description: '', parameters: {} } }],
    onToken: (token) => tokens.push(token),
  });
  assert.deepEqual(result.toolCalls, [{
    function: { name: 'file_create_docx', arguments: { title: 'Demo' } },
  }]);
  assert.equal(result.content, 'Demo 3: documents.');
  assert.doesNotMatch(tokens.join(''), /<function|<parameter/);
});

test('ollamaChatStream: server XML error becomes a typed error without raw parser text', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => streamResponse([
    { message: { content: 'Demo 1 and 2 finished. ' } },
    { error: 'XML syntax error on line 8: element <function> closed by </parameter>' },
  ]));
  await assert.rejects(
    ollamaChatStream({ model: 'mock', messages: [], tools: [{ type: 'function', function: { name: 'x', description: '', parameters: {} } }] }),
    (error) => {
      assert.equal(isOllamaXmlToolCallError(error), true);
      assert.doesNotMatch(error.message, /XML syntax error on line/);
      assert.equal(error.partialContent, 'Demo 1 and 2 finished. ');
      return true;
    });
});

const PERMS = {
  allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
  canBrowseWeb: true, canRunBrowser: true, canWriteFiles: false, canRunCommands: false,
};
const demoTools = [
  {
    name: 'email_list_accounts', description: 'List email accounts',
    parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
    handler: async () => ({ ok: true, data: { summary: '1 account connected' } }),
  },
  {
    name: 'computer_inventory', description: 'Computer inventory',
    parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
    handler: async () => ({ ok: true, data: { summary: 'RTX 3060, 32 GB RAM' } }),
  },
];
const xmlError = { error: 'XML syntax error on line 8: element <function> closed by </parameter>' };
const callLine = (name, content = '') => ({
  done: true, message: { content, tool_calls: [{ function: { name, arguments: {} } }] },
});

function scriptedAgentFetch(t, script, bodies) {
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    bodies.push(JSON.parse(opts.body));
    const next = script.shift();
    assert.ok(next, 'unexpected extra model call');
    return streamResponse(Array.isArray(next) ? next : [next]);
  });
}
const demoTurn = () => runAgentTurn({
  model: 'fixture', chatId: 'demo-fixture', projectId: null, permissions: PERMS,
  messages: [{ role: 'user', content: 'show me the demo of these skill one by one' }],
  tools: demoTools, currentRequest: 'show me the demo of these skill one by one',
  onToken: () => {}, requestConfirmation: async () => false,
});

test('agent: malformed XML tool call retries with correction and keeps completed demo steps', async (t) => {
  const bodies = [];
  scriptedAgentFetch(t, [
    callLine('email_list_accounts', 'Demo 1: email.'),
    callLine('computer_inventory', 'Demo 2: system.'),
    [xmlError],
    { done: true, message: { content: 'Demo 1 email: 1 account. Demo 2 system: RTX 3060. Demo 3 documents next.' } },
    // Seeded demo pieces: missing pieces ping-pong before delivery.
    { done: true, message: { content: 'Demo 1 email: 1 account. Demo 2 system: RTX 3060. Demo 3 documents next.' } },
    { done: true, message: { content: 'Demo 1 email: 1 account. Demo 2 system: RTX 3060. Demo 3 documents next.' } },
    { done: true, message: { content: 'Demo 1 email: 1 account. Demo 2 system: RTX 3060. Demo 3 documents next.' } },
  ], bodies);
  const answer = await demoTurn();
  assert.match(answer, /Demo 3 documents next/);
  assert.doesNotMatch(answer, /XML syntax error|<function>/);
  assert.equal(bodies.length, 7, 'two tool steps, one failure, one corrected retry, one puzzle alignment ping-pong');
  const retryText = JSON.stringify(bodies[3].messages);
  assert.match(retryText, /malformed XML/);
  assert.match(retryText, /email_list_accounts, computer_inventory/);
  assert.match(retryText, /must not be repeated/);
});

test('agent: repeated malformed XML preserves partial demo results, never raw error', async (t) => {
  const bodies = [];
  scriptedAgentFetch(t, [
    callLine('email_list_accounts', 'Demo 1: email.'),
    callLine('computer_inventory', 'Demo 2: system.'),
    [xmlError], [xmlError], [xmlError],
  ], bodies);
  const answer = await demoTurn();
  assert.match(answer, /Demo 1: email\./);
  assert.match(answer, /Demo 2: system\./);
  assert.match(answer, /email_list_accounts: succeeded — 1 account connected/);
  assert.match(answer, /computer_inventory: succeeded — RTX 3060, 32 GB RAM/);
  assert.match(answer, /malformed tool call/);
  assert.match(answer, /ask me to continue/);
  assert.doesNotMatch(answer, /XML syntax error|<function>|<\/parameter>/);
  assert.equal(bodies.length, 5, 'bounded: initial failure plus two correction retries');
});
