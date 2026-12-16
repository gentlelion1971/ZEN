import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpRuntime, localMcpToolName, localMcpResourcesToolName, localMcpToolNames } from '../../dist/main/tools/mcp-runtime.js';
import { createMcpSettingsHandlers } from '../../dist/main/tools/mcp-settings.js';
import { openApprovedMcpConnection } from '../../dist/main/tools/mcp-session.js';

function fixture() {
  let connects=0, calls=0, closes=0;
  const endpoint={
    async connect(){connects++},
    async close(){closes++},
    onInvalidated(){},
    async listTools(){return {tools:['runtime_info','system_resources'].map(name=>({name,inputSchema:{type:'object',properties:{},required:[]}}))}},
    async callTool(){calls++;return {content:[{type:'text',text:'observed'}]}}
  };
  const runtime=new McpRuntime((config,grants,signal)=>openApprovedMcpConnection(config,grants,signal,async()=>endpoint));
  return {runtime,endpoint,counts:()=>({connects,calls,closes})};
}
test('default off, only the approved project can see or invoke the local tools',async()=>{
  const {runtime,counts}=fixture();
  assert.equal(runtime.status().state,'off');
  assert.deepEqual(runtime.toolsForProject(null),[]);
  assert.equal(counts().connects,0);
  const s=await runtime.enable('p1');
  assert.equal(s.state,'ready');assert.deepEqual(s.tools,[...localMcpToolNames]);
  assert.deepEqual(runtime.toolsForProject(null),[]);assert.deepEqual(runtime.toolsForProject('p2'),[]);
  const [tool,resources]=runtime.toolsForProject('p1');
  assert.equal(resources.name,localMcpResourcesToolName);
  assert.equal(resources.requiresConfirmation,true);
  assert.equal((await resources.handler({}, {projectId:'p2'})).ok,false);
  const observed=await resources.handler({}, {projectId:'p1'});
  assert.equal(observed.ok,true);
  assert.equal(observed.data.source,'untrusted_mcp_server');
  assert.equal(observed.data.effectVerified,false);
  assert.equal(tool.requiresConfirmation,true);
  assert.equal((await tool.handler({}, {projectId:'p2'})).ok,false);
  assert.equal((await tool.handler({path:'C:/private'}, {projectId:'p1'})).ok,false);
  assert.equal(counts().calls,1);
  assert.equal((await tool.handler({}, {projectId:'p1'})).ok,true);
  assert.equal((await runtime.revoke()).state,'off');
  assert.equal((await tool.handler({}, {projectId:'p1'})).ok,false);
  assert.deepEqual(counts(),{connects:1,calls:2,closes:1});
  await runtime.shutdown();
  await assert.rejects(runtime.enable(null));
});
test('revoking while connection is opening prevents a late ready connection',async()=>{
  const {runtime,endpoint,counts}=fixture();
  let finish, started;
  const wait=new Promise(r=>{started=r});
  endpoint.connect=async()=>{started();await new Promise(r=>{finish=r})};
  const opening=runtime.enable(null);await wait;
  const revoking=runtime.revoke();finish();
  await opening;assert.equal((await revoking).state,'off');
  assert.deepEqual(runtime.toolsForProject(null),[]);
  assert.equal(counts().closes,1);
});
test('native consent denied, invalid scope rejected and revocation supersedes pending consent',async()=>{
  const {runtime,counts}=fixture();
  const api={status:async()=>runtime.status(),enable:id=>runtime.enable(id),revoke:()=>runtime.revoke()};
  let confirmCount=0, decision=false;
  let resolveConsent, shown;
  const host={projectExists:id=>id==='p1',confirmEnable:async()=>{confirmCount++;return decision}};
  const handlers=createMcpSettingsHandlers(host,api);
  await assert.rejects(handlers.enable('missing'));
  assert.equal((await handlers.enable('p1')).state,'off');
  assert.equal(confirmCount,1);assert.equal(counts().connects,0);
  host.confirmEnable=()=>{shown();return new Promise(r=>{resolveConsent=r})};
  const prompted=new Promise(r=>{shown=r});
  const pending=handlers.enable('p1');await prompted;
  await handlers.revoke();resolveConsent(true);
  assert.equal((await pending).state,'off');assert.equal(counts().connects,0);
  host.confirmEnable=async()=>true;
  assert.equal((await handlers.enable('p1')).state,'ready');
  await handlers.revoke();
});
test('revocation while a tool is running withholds the result and closes once',async()=>{
  const {runtime,endpoint,counts}=fixture();await runtime.enable(null);
  let began, release;
  const started=new Promise(r=>{began=r});
  endpoint.callTool=async()=>{began();return new Promise(r=>{release=r})};
  const [tool]=runtime.toolsForProject(null);
  const pending=tool.handler({}, {projectId:null});await started;
  await runtime.revoke();release({content:[{type:'text',text:'late'}]});
  const result=await pending;assert.equal(result.ok,false);assert.equal(result.data,undefined);
  assert.equal(counts().closes,1);assert.deepEqual(runtime.toolsForProject(null),[]);
});

test('late open keeps a failed close retryable for concurrent revocations', async () => {
  let attempts = 0;
  const {promise, resolve} = Promise.withResolvers();
  const runtime = new McpRuntime(async () => {
    resolve();
    return { tools: localMcpToolNames.map(name=>({name})), closed:false,
      async close() { if (++attempts === 1) throw Error('busy'); } };
  });
  const opening = runtime.enable(null);
  await promise;
  const results = await Promise.all([runtime.revoke(), runtime.revoke()]);
  await opening;
  assert.deepEqual(results.map(x => x.state), ['failed','failed']);
  assert.deepEqual(runtime.toolsForProject(null), []);
  await assert.rejects(runtime.enable(null));
  assert.equal((await runtime.revoke()).state, 'off');
  assert.equal(attempts, 2);
});

test('failed cleanup after discovery failure retains the SDK endpoint for shutdown', async () => {
  const {runtime, endpoint} = fixture();
  let attempts = 0;
  endpoint.listTools = async () => ({tools:[]});
  endpoint.close = async () => { if (++attempts === 1) throw Error('busy'); };
  assert.equal((await runtime.enable(null)).state, 'failed');
  assert.deepEqual(runtime.toolsForProject(null), []);
  assert.equal((await runtime.shutdown()).state, 'off');
  assert.equal(attempts, 2);
});
