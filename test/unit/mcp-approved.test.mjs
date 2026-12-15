import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindApprovedMcpTool } from '../../src/main/tools/mcp-approved.ts';

function fixture(overrides = {}, response = { content: [{ type: 'text', text: 'result' }] }) {
  let count = 0;
  const calls = [];
  const grant = { serverId: 'pilot', remoteName: 'lookup', projectId: 'p1', description: 'Lookup approved data',
    fields: { query: { type: 'string', maxLength: 20 }, exact: { type: 'boolean' } }, authorize: () => true, ...overrides };
  const session = { serverId: 'pilot', async callTool(request, signal) { count++; calls.push({ request, signal }); return response; } };
  const ctx = { projectId: 'p1' };
  const args = { query: 'hello', exact: true };
  return { grant, session, ctx, args, calls, count: () => count };
}

test('explicit grant maps to existing tool contract with confirmation and unverified result', async () => {
  const f = fixture(); const tool = bindApprovedMcpTool(f.grant, f.session);
  assert.equal(tool.requiresConfirmation, true);
  assert.equal(tool.parameters.additionalProperties, false);
  const result = await tool.handler(f.args, f.ctx);
  assert.deepEqual(f.calls[0].request, { name: 'lookup', arguments: f.args });
  assert.deepEqual(result, { ok: true, data: { source: 'untrusted_mcp_server', serverId: 'pilot', remoteName: 'lookup', text: 'result', effectVerified: false } });
});

test('rejects cross-project, malformed and oversized arguments without dispatch', async () => {
  const f = fixture(); const t = bindApprovedMcpTool(f.grant, f.session);
  for (const args of [{}, { ...f.args, tool: 'delete' }, { ...f.args, exact: 'true' }, { ...f.args, query: 'x'.repeat(21) }, Object.create(f.args)]) {
    assert.equal((await t.handler(args, f.ctx)).ok, false);
  }
  assert.equal((await t.handler(f.args, { projectId: null })).ok, false);
  assert.equal(f.count(), 0);
});

test('revocation and cancellation are checked at dispatch', async () => {
  let allowed = true;
  const f = fixture({ authorize: () => allowed }); const t = bindApprovedMcpTool(f.grant, f.session);
  allowed = false; assert.equal((await t.handler(f.args, f.ctx)).ok, false);
  allowed = true; const c = new AbortController(); c.abort();
  assert.equal((await t.handler(f.args, { ...f.ctx, signal: c.signal })).ok, false);
  f.session.serverId = 'other'; assert.equal((await t.handler(f.args, f.ctx)).ok, false);
  assert.equal(f.count(), 0);
});

test('grant rules are snapshotted and unsafe names and sessions refused', async () => {
  const f = fixture(); const t = bindApprovedMcpTool(f.grant, f.session);
  f.grant.fields.query.maxLength = 200;
  assert.equal((await t.handler({ ...f.args, query: 'x'.repeat(21) }, f.ctx)).ok, false);
  assert.throws(() => bindApprovedMcpTool({ ...f.grant, serverId: 'other' }, f.session));
  assert.throws(() => bindApprovedMcpTool({ ...f.grant, remoteName: 'bad name' }, f.session));
  assert.throws(() => bindApprovedMcpTool({ ...f.grant, fields: { constructor: { type: 'boolean' } } }, f.session));
  assert.equal(f.count(), 0);
});

test('errors, unsupported content and over-budget output do not become success', async () => {
  for (const raw of [{ isError: true, content: [{type:'text',text:'secret'}] }, { content: [{ type: 'image', data: 'abc' }] }, { content: [{ type: 'text', text: 'x'.repeat(8001) }] }, null]) {
    const f = fixture({}, raw); const t = bindApprovedMcpTool(f.grant, f.session);
    const result = await t.handler(f.args, f.ctx);
    assert.equal(result.ok, false); assert.equal(result.data, undefined); assert.equal(f.count(), 1);
  }
});

test('in-flight abort stops waiting even if transport ignores cancellation; no replay', async () => {
  const f = fixture(); let calls = 0; const c = new AbortController();
  f.session.callTool = async (_req, signal) => { calls++; assert.equal(signal.aborted, false); c.abort(); return new Promise(() => {}); };
  const result = await bindApprovedMcpTool(f.grant, f.session).handler(f.args, { ...f.ctx, signal: c.signal });
  assert.equal(result.ok, false); assert.match(result.error, /outcome unknown/); assert.equal(calls, 1);
});

test('timeout also fails closed without retry', async () => {
  const f = fixture(); let calls = 0;
  f.session.callTool = async () => { calls++; return new Promise(() => {}); };
  const keepAlive = setTimeout(() => {}, 100);
  try {
    const result = await bindApprovedMcpTool(f.grant, f.session, 5).handler(f.args, f.ctx);
    assert.equal(result.ok, false); assert.match(result.error, /outcome unknown/); assert.equal(calls, 1);
  } finally { clearTimeout(keepAlive); }
});

test('revocation during dispatch withholds the result without replay', async () => {
  let allowed = true;
  const f = fixture({ authorize: () => allowed });
  let calls = 0;
  f.session.callTool = async () => {
    calls++; allowed = false;
    return { content: [{ type: 'text', text: 'private result' }] };
  };
  const result = await bindApprovedMcpTool(f.grant, f.session).handler(f.args, f.ctx);
  assert.equal(result.ok, false); assert.equal(result.data, undefined);
  assert.match(result.error, /result withheld/); assert.equal(calls, 1);
});
