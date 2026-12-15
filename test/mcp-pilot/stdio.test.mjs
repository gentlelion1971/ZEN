import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openApprovedMcpConnection, sdkStdioEndpoint } from '../../dist/main/tools/mcp-session.js';
test('official SDK initializes, discovers and invokes a real local stdio server', { timeout: 30000 }, async () => {
  const server = { serverId: 'fixture', projectId: 'p1', command: process.execPath,
    args: [fileURLToPath(new URL('./server.mjs', import.meta.url))],
    cwd: fileURLToPath(new URL('.', import.meta.url)), isAuthorized: () => true };
  let allowed = true;
  const grant = { serverId: 'fixture', remoteName: 'lookup', projectId: 'p1', description: 'Host lookup',
    fields: { query: { type: 'string', maxLength: 20 } }, authorize: () => allowed };
  // Resolve the pinned SDK from the isolated fixture directory, not ZEN's root manifest.
  const c = await openApprovedMcpConnection(server, [grant], undefined, config => sdkStdioEndpoint(config, id => import(id)));
  try {
    assert.equal(c.tools.length, 1);
    const t = c.tools[0]; assert.equal(t.description, 'Host lookup'); assert.equal(t.requiresConfirmation, true);
    const result = await t.handler({ query: 'hello' }, { projectId: 'p1' });
    assert.equal(result.ok, true); assert.equal(result.data.text, 'fixture:hello'); assert.equal(result.data.effectVerified, false);
    allowed = false;
    assert.equal((await t.handler({ query: 'hello' }, { projectId: 'p1' })).ok, false);
  } finally { await c.close(); }
  assert.equal(c.closed, true);
});
