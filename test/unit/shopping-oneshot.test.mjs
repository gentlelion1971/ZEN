import test from 'node:test';
import assert from 'node:assert/strict';
import {siteSearchRequest,parseShoppingConstraints,shoppingQuery} from '../../dist/main/shopping-constraints.js';
import {boundSearch} from '../../dist/main/browser-search.js';
import {ActionEvidence} from '../../dist/main/action-evidence.js';
import {semanticPlan} from '../../dist/main/semantic-planner.js';
import {runAgentTurn} from '../../dist/main/agent.js';
import {MAIN_CHAT_PERMISSIONS} from '../../dist/main/tools/types.js';
const signal=new AbortController().signal;
const reply=value=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(value)}}));

// Owner Windows 2026-12-16 18:26, new chat: both turns only opened the
// Walmart homepage ("I verified that the website loaded"), no search ran.
const FIRST='can you shop a pair of boy shoes of size 7, black sneeker, less than $50 on walmart.com';
const SECOND='can you shop a pair of boy shoes of size 7, black sneeker, less than $50 on walmart.com, please search the product for me';

test('one-shot shopping request binds constraints incl. misspelling; budget is a cap',()=>{
  const found=siteSearchRequest(FIRST);
  assert.ok(found);
  assert.equal(found.constraints.gender,'boy');
  assert.equal(found.constraints.size,'7');
  assert.equal(found.constraints.color,'black');
  assert.equal(found.constraints.maxBudget,50);
  assert.equal(found.constraints.item,'sneaker');
  assert.match(found.query,/boys/);
  assert.match(found.query,/black sneaker/);
  assert.match(found.query,/size 7/);
  assert.doesNotMatch(found.query,/50/);
  // Model may normalize the typo in the search phrase binding.
  assert.equal(boundSearch('boys black sneaker size 7',FIRST,''),'boys black sneaker size 7');
  // LLM-driven: invented-brand concern is model guidance + evidence, not token rules.
  assert.equal(boundSearch('boys black sneakers size 7',FIRST,''),'boys black sneakers size 7');
  assert.throws(()=>boundSearch('shoes person@example.com',FIRST,''),/not bound/);
});

test('search follow-up reuses prior-turn constraints',()=>{
  const found=siteSearchRequest('please search the product for me',[FIRST]);
  assert.ok(found);
  assert.equal(found.constraints.size,'7');
  assert.match(found.query,/sneaker/);
  assert.ok(siteSearchRequest(SECOND));
});

test('pure opening stays a visit, not a site search',()=>{
  assert.equal(siteSearchRequest('open walmart'),undefined);
  assert.equal(siteSearchRequest('can you shop on walmart'),undefined);
  assert.equal(siteSearchRequest('can you go to wenxuecity web site?'),undefined);
  assert.equal(siteSearchRequest('do not search for shoes'),undefined);
  assert.equal(siteSearchRequest('search my files for the report'),undefined);
});

test('planner never returns open-only native visit for shopping request',async()=>{
  const old=globalThis.fetch;
  try{
    let calls=0;
    globalThis.fetch=async()=>reply(++calls===1
      ? {intent:'action',kind:'computer',effort:'small',contextScope:'standalone',requiredEffects:['navigate']}
      : {operation:'visit',site:'walmart.com',application:''});
    const p=await semanticPlan('http://localhost','mock',FIRST,'','',signal);
    assert.equal(p.kind,'web');
    assert.equal(p.intent,'action');
    assert.equal(p.nativeAction,undefined);
    assert.deepEqual(p.requiredEffects,['navigate','search']);
  }finally{globalThis.fetch=old;}
});

test('planner search follow-up with history becomes web search action',async()=>{
  const old=globalThis.fetch;
  try{
    globalThis.fetch=async()=>reply(
      {intent:'action',kind:'computer',effort:'small',contextScope:'recent',requiredEffects:['navigate']});
    const history=[{id:'1',role:'user',content:FIRST,attachments:[]},
      {id:'2',role:'assistant',content:'I verified that the website loaded in a separate browser window.',attachments:[]}];
    const p=await semanticPlan('http://localhost','mock','please search the product for me','','',signal,'',undefined,undefined,history);
    assert.equal(p.kind,'web');
    assert.equal(p.intent,'action');
    assert.equal(p.nativeAction,undefined);
    assert.deepEqual(p.requiredEffects,['search']);
  }finally{globalThis.fetch=old;}
});

test('gate: homepage open alone cannot pass a shopping turn',()=>{
  const evidence=new ActionEvidence(['navigate','search']);
  evidence.record('computer_open',{ok:true,data:{navigationVerified:true}});
  assert.deepEqual(evidence.snapshot().pending,['search']);
  assert.match(evidence.issue(false),/site search/);
  evidence.record('web_current_page',{ok:true,data:{searchVerified:true}});
  assert.deepEqual(evidence.snapshot().pending,[]);
  assert.equal(evidence.issue(false),undefined);
});

test('agent loop continues from homepage open to search in same turn',async()=>{
  const old=globalThis.fetch;
  const evidence=new ActionEvidence(['navigate','search']);
  const calls=[];
  let step=0;
  const tool=(name,handler)=>({name,description:name,parameters:{type:'object',properties:{}},
    requiresConfirmation:false,handler});
  const open=tool('computer_open',async()=>{calls.push('open');
    return {ok:true,data:{navigationVerified:true}};});
  const page=tool('web_current_page',async(args)=>{calls.push('search:'+args.action);
    return {ok:true,data:{searchVerified:true,listedOffers:[{title:'Boys Black Sneaker',price:21}]}};});
  try{
    globalThis.fetch=async()=>{
      step++;
      const message=step===1
        ? {role:'assistant',content:'',tool_calls:[{function:{name:'computer_open',arguments:{target:'https://www.walmart.com/'}}}]}
        : step===2
        ? {role:'assistant',content:'I verified that the website loaded in a separate browser window.'}
        : step===3
        ? {role:'assistant',content:'',tool_calls:[{function:{name:'web_current_page',arguments:{action:'search',query:'boys black sneaker size 7'}}}]}
        : {role:'assistant',content:'Found boys black sneakers size 7 under $50: $21.'};
      return new Response(JSON.stringify({message,done:true})+'\n',{status:200});
    };
    const answer=await runAgentTurn({model:'fixture',chatId:'oneshot-fixture',projectId:null,
      permissions:MAIN_CHAT_PERMISSIONS,messages:[{role:'user',content:FIRST}],
      currentRequest:FIRST,browserRequest:FIRST,tools:[open,page],
      progress:()=>evidence.snapshot(),
      pageReader:()=>page,
      onToolResult:(name,args,result)=>evidence.record(name,result),
      onToken:()=>{},requestConfirmation:async()=>false});
    assert.deepEqual(calls,['open','search:search']);
    assert.match(answer,/Found boys black sneakers/);
    assert.equal(evidence.issue(false),undefined);
  }finally{globalThis.fetch=old;}
});

test('constraints parser keeps earlier fields across turns',()=>{
  const c=parseShoppingConstraints([FIRST,'please search the product for me']);
  assert.equal(c.size,'7');
  assert.match(shoppingQuery(c),/size 7/);
});
