import test from 'node:test';
import assert from 'node:assert/strict';
import {runAgentTurn} from '../../dist/main/agent.js';
import {MAIN_CHAT_PERMISSIONS} from '../../dist/main/tools/types.js';

test('verified native browser open offers the new page reader within the same turn', async()=>{
  const request='Open https://example.com/ in Microsoft Edge, then read the page.';
  const originalFetch=globalThis.fetch;
  let opens=0,reads=0,calls=0;
  const open={name:'computer_open',description:'Open a website',parameters:{type:'object',properties:{target:{type:'string'},application:{type:'string'}},required:['target']},requiresConfirmation:false,
    handler:async(args,ctx)=>{opens++;assert.equal(ctx.browserRequest,request);assert.equal(ctx.browserChat,'integration-fixture');assert.equal(args.target,'https://example.com/');return {ok:true,data:{navigationVerified:true,application:'Microsoft Edge'}};}};
  const reader={name:'web_current_page',description:'Read current verified page',parameters:{type:'object',properties:{action:{enum:['read']}}},requiresConfirmation:false,
    handler:async(args,ctx)=>{reads++;assert.equal(ctx.browserRequest,request);assert.equal(ctx.browserChat,'integration-fixture');assert.equal(args.action,'read');return {ok:true,data:{text:'Verified fixture page'}};}};
  try{
    globalThis.fetch=async(_url,opts)=>{
      const input=JSON.parse(opts.body);calls++;
      let message;
      if(calls===1){assert.ok(input.tools.some(t=>t.function.name===open.name));message={role:'assistant',content:'',tool_calls:[{function:{name:open.name,arguments:{target:'https://example.com/',application:'Microsoft Edge'}}}]};}
      else if(calls===2){assert.deepEqual(input.tools.map(t=>t.function.name),[reader.name]);message={role:'assistant',content:'',tool_calls:[{function:{name:reader.name,arguments:{action:'read'}}}]};}
      else {assert.equal(calls,3);assert.ok(input.messages.some(m=>m.role==='tool'&&m.content.includes('Verified fixture page')));message={role:'assistant',content:'Verified fixture page'};}
      return new Response(JSON.stringify({message,done:true})+'\n',{status:200});
    };
    const answer=await runAgentTurn({model:'fixture',chatId:'integration-fixture',projectId:null,permissions:MAIN_CHAT_PERMISSIONS,
      messages:[{role:'user',content:request}],currentRequest:request,browserRequest:request,tools:[open],
      pageReader:()=>opens===1?reader:undefined,onToken:()=>{},requestConfirmation:async()=>false});
    assert.equal(answer,'Verified fixture page');assert.equal(opens,1);assert.equal(reads,1);assert.equal(calls,3);
  }finally{globalThis.fetch=originalFetch;}
});
