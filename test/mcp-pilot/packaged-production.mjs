// Run against the unpacked Windows executable after electron-builder.
// The existing production suite uses the actual runner and SDK child.
// Only the model response is a fixture. No owner data is accessed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';

const exe = resolve(process.argv[2] ?? 'dist-packaged/win-unpacked/ZEN.exe');
const asar = join(dirname(exe), 'resources', 'app.asar');
assert.ok(existsSync(exe), 'Packaged executable missing');
assert.ok(existsSync(asar), 'Packaged application archive missing');
const child = spawn(exe, ['--input-type=module', '-e', `
import * as diagnostics from 'node:diagnostics_channel';
  import { pathToFileURL } from 'node:url';
  import { join } from 'node:path';
  import assert from 'node:assert/strict';
  const root = process.argv[1];
  const load = path => import(pathToFileURL(join(root, path)).href);
  const { McpRuntime, localMcpToolName } = await load('dist/main/tools/mcp-runtime.js');
  const { runAgentTurn } = await load('dist/main/agent.js');
  const { MAIN_CHAT_PERMISSIONS } = await load('dist/main/tools/types.js');
  const runtime = new McpRuntime();
  const children = [];
  const channel = diagnostics.channel('child_process');
  const watch = ({process: child}) => child.once('spawn', () => {
    if (child.spawnargs.some(arg => arg.endsWith('mcp-local-server.js'))) children.push(child);
  });
  channel.subscribe(watch);
  const checkLive = count => {
    assert.equal(children.length, count);
    const child = children.at(-1);
    assert.equal(child.spawnfile, process.execPath);
    assert.ok(child.pid && child.exitCode === null && child.signalCode === null);
  };
  const checkExited = async () => {
    const child = children.at(-1);
    for (let i=0; i<100 && child.exitCode === null && child.signalCode === null; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(child.exitCode !== null || child.signalCode !== null, 'MCP child survived cleanup');
  };
  let observed, approved = 0;
  try {
    assert.equal(runtime.status().state, 'off');
    assert.deepEqual(runtime.toolsForProject(null), []);
    assert.equal(children.length, 0);
    assert.equal((await runtime.enable(null)).state, 'ready');
    checkLive(1);
    assert.equal(children[0].spawnargs[1], join(root, 'dist/main/tools/mcp-local-server.js'));
    assert.deepEqual(runtime.toolsForProject('other'), []);
    globalThis.fetch = async (url, options) => {
      assert.match(String(url), /api\\/chat$/);
      const input = JSON.parse(options.body);
      const message = input.messages.some(m => m.role === 'tool')
        ? { role: 'assistant', content: 'Observed local runtime.' }
        : { role: 'assistant', content: '', tool_calls: [{ function: { name: localMcpToolName, arguments: {} } }] };
      return new Response(JSON.stringify({message, done:true}) + '\\n');
    };
    await runAgentTurn({
      model:'fixture', projectId:null, permissions:MAIN_CHAT_PERMISSIONS,
      messages:[{role:'user',content:'Read local MCP runtime information.'}],
      currentRequest:'Read local MCP runtime information.',
      tools:runtime.toolsForProject(null), onToken:()=>{},
      requestConfirmation:async request=>{assert.equal(request.toolName,localMcpToolName);approved++;return true},
      onToolResult:(_name,_args,result)=>{observed=result},
    });
    assert.equal(approved,1);
    assert.equal(observed?.ok,true);
    assert.equal(observed.data.source,'untrusted_mcp_server');
    assert.equal(observed.data.effectVerified,false);
    assert.equal(JSON.parse(observed.data.text).transport,'stdio');
    const [stale] = runtime.toolsForProject(null);
    assert.equal((await runtime.revoke()).state,'off');
    assert.equal((await stale.handler({}, {projectId:null})).ok,false);
    await checkExited();
    assert.equal((await runtime.enable(null)).state,'ready');
    checkLive(2);
    assert.equal((await stale.handler({}, {projectId:null})).ok,false);
    assert.equal((await runtime.shutdown()).state,'off');
    await checkExited();
  } finally {
    channel.unsubscribe(watch);
    assert.equal((await runtime.shutdown()).state,'off');
  }
  console.log('PASS packaged MCP runner and revocation');
`, asar], { env: {...process.env, ELECTRON_RUN_AS_NODE:'1'}, stdio:['ignore','pipe','inherit'], windowsHide:true });
let output = '';
child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
const timer = setTimeout(() => child.kill(), 60000);
try {
  const code = await new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',resolve);
  });
  assert.equal(code,0,'Packaged MCP probe failed or timed out');
  assert.ok(output.split(/\r?\n/).includes('PASS packaged MCP runner and revocation'), 'Missing completion marker');
  console.log(output.trim());
} finally { clearTimeout(timer); }
