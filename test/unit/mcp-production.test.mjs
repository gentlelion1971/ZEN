// Real production MCP server + unchanged confirmation-aware runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpRuntime, localMcpToolName } from '../../dist/main/tools/mcp-runtime.js';
import { createMcpSettingsHandlers } from '../../dist/main/tools/mcp-settings.js';
import { runAgentTurn } from '../../dist/main/agent.js';
import { MAIN_CHAT_PERMISSIONS } from '../../dist/main/tools/types.js';

test('production SDK stdio read through actual Agent Runner; denial, approval and revoke', {timeout:30000}, async()=>{
  const runtime=new McpRuntime();
  const originalFetch=globalThis.fetch;
  let requests=0, confirmed=0, results=[], allow=false, setupApproved=false;
  const settings=createMcpSettingsHandlers({projectExists:()=>false,confirmEnable:async()=>setupApproved},
    {status:async()=>runtime.status(),enable:id=>runtime.enable(id),revoke:()=>runtime.revoke()});
  const trace=[];
  try {
    assert.equal(runtime.status().state,'off');
    assert.equal((await settings.enable(null)).state,'off');
    setupApproved=true;
    assert.equal((await settings.enable(null)).state,'ready');
    // Fixture model only. The server transport and Agent Runner are real.
    globalThis.fetch=async(url,options)=>{
      assert.match(String(url),/\/api\/chat$/);
      requests++;
      const input=JSON.parse(options.body);
      assert.ok(input.tools?.some(t=>t.function.name===localMcpToolName));
      const hasResult=input.messages.some(m=>m.role==='tool');
      const message=hasResult?{role:'assistant',content:'Local runtime observed.'}:
        {role:'assistant',content:'',tool_calls:[{function:{name:localMcpToolName,arguments:{}}}]};
      return new Response(JSON.stringify({message,done:true})+'\n',{status:200});
    };
    const turn=()=>runAgentTurn({
      model:'fixture', projectId:null, permissions:MAIN_CHAT_PERMISSIONS,
      messages:[{role:'user',content:'Read the local MCP runtime information.'}],
      currentRequest:'Read the local MCP runtime information.',
      tools:runtime.toolsForProject(null),
      onToken:()=>{}, onTraceEvent:e=>trace.push(e),
      requestConfirmation:async request=>{confirmed++;assert.equal(request.toolName,localMcpToolName);return allow},
      onToolResult:(name,args,result)=>results.push({name,args,result}),
    });
    const denied=await turn();assert.match(denied,/Approval was not granted/);
    assert.equal(confirmed,1);assert.equal(results.length,0);assert.equal(requests,1);
    allow=true;const reply=await turn();assert.match(reply,/Local runtime observed/);
    assert.equal(confirmed,2);assert.equal(results.length,1);
    const result=results[0].result;assert.equal(result.ok,true);
    assert.equal(result.data.source,'untrusted_mcp_server');assert.equal(result.data.effectVerified,false);
    const observation=JSON.parse(result.data.text);
    assert.equal(observation.server,'zen-local-info');assert.equal(observation.transport,'stdio');
    assert.equal(observation.platform,process.platform);assert.equal(observation.nodeVersion,process.versions.node);
    assert.equal(trace.filter(e=>e.name===localMcpToolName&&e.ok).length,1);
    const [stale]=runtime.toolsForProject(null);await settings.revoke();
    assert.deepEqual(runtime.toolsForProject(null),[]);
    assert.equal((await stale.handler({}, {projectId:null})).ok,false);
  } finally {globalThis.fetch=originalFetch;await runtime.shutdown()}
});
