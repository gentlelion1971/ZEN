// Run against the unpacked Windows executable after electron-builder.
// The existing production suite uses the actual runner and SDK child.
// Model, consent and project data are disposable fixtures. Runner and SDK come from app.asar.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';

const exe = resolve(process.argv[2] ?? 'dist-packaged/win-unpacked/ZEN.exe');
const asar = join(dirname(exe), 'resources', 'app.asar');
assert.ok(existsSync(exe), 'Packaged executable missing');
assert.ok(existsSync(asar), 'Packaged application archive missing');
import { readFileSync } from 'node:fs';
const pin = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url),'utf8')).dependencies['@modelcontextprotocol/sdk'];
const profile = mkdtempSync(join(tmpdir(), 'ZEN MCP '));
const child = spawn(exe, ['--input-type=module', '-e', `
import * as diagnostics from 'node:diagnostics_channel';
  import { pathToFileURL } from 'node:url';
  import { join } from 'node:path';
  import assert from 'node:assert/strict';
  import { registerHooks } from 'node:module';
  const root = process.argv[1];
  assert.ok(process.versions.electron);
  // Keep agent logging inside the disposable directory without loading the desktop store.
  registerHooks({ resolve(id, context, next) {
    if (id === './store.js' && context.parentURL?.endsWith('/dist/main/agent-log.js')) {
      return {shortCircuit:true, url:'data:text/javascript,export const getDataDir=()=>process.cwd()'};
    }
    return next(id, context);
  }});
  const sdk = JSON.parse((await import('node:fs')).readFileSync(join(root, 'node_modules/@modelcontextprotocol/sdk/package.json'), 'utf8'));
  assert.equal(sdk.version, process.argv[2]);
  const load = path => import(pathToFileURL(join(root, path)).href);
  const { McpRuntime, localMcpToolName } = await load('dist/main/tools/mcp-runtime.js');
  const { runAgentTurn } = await load('dist/main/agent.js');
  const { MAIN_CHAT_PERMISSIONS } = await load('dist/main/tools/types.js');
  const { createMcpSettingsHandlers } = await load('dist/main/tools/mcp-settings.js');
  const runtime = new McpRuntime();
  const projectId = 'disposable-mcp';
  let consent = false;
  const settings = createMcpSettingsHandlers({
    projectExists: id => id === projectId,
    confirmEnable: async id => { assert.equal(id, projectId); return consent; },
  }, {status:async()=>runtime.status(), enable:id=>runtime.enable(id), revoke:()=>runtime.revoke()});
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
    await assert.rejects(settings.enable('missing'));
    assert.equal((await settings.enable(projectId)).state, 'off');
    assert.equal(children.length, 0);
    consent = true;
    assert.equal((await settings.enable(projectId)).state, 'ready');
    checkLive(1);
    assert.equal(children[0].spawnargs[1], join(root, 'dist/main/tools/mcp-local-server.js'));
    assert.deepEqual(runtime.toolsForProject('other'), []);
    assert.deepEqual(runtime.toolsForProject(null), []);
    const [stale] = runtime.toolsForProject(projectId);
    assert.equal((await stale.handler({}, {projectId:'other'})).ok, false);
    let allow = false, requests = 0;
    globalThis.fetch = async (url, options) => {
      assert.match(String(url), /api\\/chat$/);
      requests++;
      const input = JSON.parse(options.body);
      const message = input.messages.some(m => m.role === 'tool')
        ? { role: 'assistant', content: 'Observed local runtime.' }
        : { role: 'assistant', content: '', tool_calls: [{ function: { name: localMcpToolName, arguments: {} } }] };
      return new Response(JSON.stringify({message, done:true}) + '\\n');
    };
    const turn = () => runAgentTurn({
      model:'fixture', projectId, permissions:MAIN_CHAT_PERMISSIONS,
      messages:[{role:'user',content:'Read local MCP runtime information.'}],
      currentRequest:'Read local MCP runtime information.',
      tools:runtime.toolsForProject(projectId), onToken:()=>{},
      requestConfirmation:async request=>{assert.equal(request.toolName,localMcpToolName);approved++;return allow},
      onToolResult:(_name,_args,result)=>{observed=result},
    });
    assert.match(await turn(), /Approval was not granted/);
    assert.equal(approved,1);
    assert.equal(requests,1);
    assert.equal(observed,undefined);
    allow = true;
    assert.match(await turn(), /Observed local runtime/);
    assert.equal(approved,2);
    assert.equal(observed?.ok,true);
    assert.equal(observed.data.source,'untrusted_mcp_server');
    assert.equal(observed.data.effectVerified,false);
    assert.equal(JSON.parse(observed.data.text).transport,'stdio');
    const info = JSON.parse(observed.data.text);
    assert.equal(info.server,'zen-local-info');
    assert.equal(info.nodeVersion,process.versions.node);
    assert.equal(info.platform,process.platform);
    assert.equal((await settings.revoke()).state,'off');
    assert.equal((await stale.handler({}, {projectId})).ok,false);
    assert.deepEqual(runtime.toolsForProject(projectId), []);
    await checkExited();
    assert.equal((await settings.enable(projectId)).state,'ready');
    checkLive(2);
    assert.notEqual(children[0],children[1]);
    assert.equal((await stale.handler({}, {projectId})).ok,false);
    assert.equal((await runtime.shutdown()).state,'off');
    await checkExited();
  } finally {
    channel.unsubscribe(watch);
    assert.equal((await runtime.shutdown()).state,'off');
  }
  console.log('PASS packaged MCP runner and revocation');
`, asar, pin], { cwd:profile, env: {SystemRoot:process.env.SystemRoot, TEMP:profile, TMP:profile, USERPROFILE:profile, HOME:profile, APPDATA:profile, LOCALAPPDATA:profile, ELECTRON_RUN_AS_NODE:'1'}, stdio:['ignore','pipe','inherit'], windowsHide:true });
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
} finally { clearTimeout(timer); rmSync(profile, {recursive:true,force:true,maxRetries:3}); }
