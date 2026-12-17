import test from 'node:test';
import assert from 'node:assert/strict';
import {browserRequest} from '../../dist/main/native-action.js';
import {validateBrowserArguments} from '../../dist/main/browser-launch.js';
import {semanticPlan} from '../../dist/main/semantic-planner.js';
import {buildContentRegistry} from '../../dist/main/content-registry.js';
import {runAgentTurn} from '../../dist/main/agent.js';
import {MAIN_CHAT_PERMISSIONS} from '../../dist/main/tools/types.js';
import {BrowserSession,browserControl,browserState} from '../../dist/main/browser-session.js';
const signal=new AbortController().signal;
const reply=value=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(value)}}));

// 2026-12-16 owner regression: "can you go to wenxuecity web site?" and
// "can you shop on walmart" routed web/small, ran zero tools and ended in
// the deterministic gate refusal because only five homepages could bind.
test('named site brand binds to its homepage and survives dispatch validation',()=>{
  const visit=site=>({operation:'visit',site,application:''});
  assert.equal(browserRequest(visit('wenxuecity'),'can you go to wenxuecity web site?').target,
    'https://www.wenxuecity.com/');
  assert.equal(browserRequest(visit('walmart'),'can you shop on walmart').target,
    'https://www.walmart.com/');
  assert.equal(browserRequest(visit('wenxuecity.com'),'open wenxuecity.com').target,
    'https://www.wenxuecity.com/');
  assert.doesNotThrow(()=>validateBrowserArguments(
    'can you go to wenxuecity web site?','default-browser','https://www.wenxuecity.com/'));
  // A brand the user did not name, a generic word, or a substituted
  // destination never binds.
  assert.equal(browserRequest(visit('target'),'can you shop on walmart'),undefined);
  assert.equal(browserRequest(visit('shopping'),'can you open amazon shopping site?'),undefined);
  assert.throws(()=>validateBrowserArguments(
    'can you shop on walmart','default-browser','https://www.target.com/'));
  assert.throws(()=>validateBrowserArguments(
    'can you shop on walmart','default-browser','https://www.walmart.com/private'));
  assert.equal(browserRequest(visit('walmart'),'open walmart.com/deals'),undefined);
  assert.equal(browserRequest({operation:'other',site:'walmart',application:''},
    'do not open walmart'),undefined);
});

test('named-site navigation plan becomes a native browser visit',async()=>{
  const old=globalThis.fetch;
  try{
    for(const [request,site,target] of [
      ['can you go to wenxuecity web site?','wenxuecity','https://www.wenxuecity.com/'],
      ['can you shop on walmart','walmart','https://www.walmart.com/'],
      ['can you open amazon shopping site?','amazon','https://www.amazon.com/'],
      ['can you go to amazon.com do online shopping?','amazon.com','https://www.amazon.com/'],
    ]){
      let calls=0;
      globalThis.fetch=async()=>reply(++calls===1
        ? {intent:'action',kind:'web',effort:'small',contextScope:'standalone',requiredEffects:['navigate']}
        : {operation:'visit',site,application:''});
      const p=await semanticPlan('http://localhost','mock',request,'','',signal);
      assert.equal(p.kind,'computer',request);
      assert.equal(p.nativeAction.name,'computer_open',request);
      assert.equal(p.nativeAction.target,target,request);
      assert.deepEqual(p.requiredEffects,['navigate'],request);
      assert.equal(calls,2,request);
    }
  }finally{globalThis.fetch=old;}
});

test('unbindable browser request degrades to an agent-loop action, never a canned refusal',async()=>{
  const old=globalThis.fetch;
  try{
    let calls=0;
    globalThis.fetch=async()=>reply(++calls===1
      ? {intent:'action',kind:'web',effort:'small',contextScope:'standalone',requiredEffects:['navigate']}
      : {operation:'other',site:'',application:''});
    const p=await semanticPlan('http://localhost','mock','can you shop online for me?','','',signal);
    // Owner 2026-12-17: no destination bound means the model continues in
    // the agent loop with history and the capability registry (search
    // capabilities, act, or ask), not a stranded zero-tool web question.
    assert.equal(p.kind,'computer');
    assert.equal(p.intent,'action');
    assert.deepEqual(p.requiredEffects,[]);
    assert.equal(p.nativeAction,undefined);
  }finally{globalThis.fetch=old;}
});

test('shopping with an item stays a research question with search tools',async()=>{
  const old=globalThis.fetch;
  try{
    globalThis.fetch=async()=>reply({intent:'question',kind:'web',effort:'normal',contextScope:'standalone'});
    const p=await semanticPlan('http://localhost','mock',
      'can you shop on walmart for boy shoes size 7?','','',signal);
    assert.equal(p.kind,'web');
    assert.equal(p.intent,'question');
    assert.equal(p.nativeAction,undefined);
  }finally{globalThis.fetch=old;}
});

// 2026-12-16 owner regression: "can you open amazon shopping site?" was
// planned as chat/small with the request itself selected as a document,
// entered document execution and exposed an instruction-edge error.
test('short request selected as its own document never enters document execution',async()=>{
  const request='can you open amazon shopping site?';
  const registry=buildContentRegistry([],{id:'now',role:'user',content:request},request);
  const old=globalThis.fetch;
  try{
    let calls=0;
    globalThis.fetch=async()=>reply(++calls===1
      ? {intent:'action',kind:'file',effort:'small',contextScope:'recent'}
      : {kind:'chat',effort:'small',sourceRefs:['current-message'],continuation:false,
         instruction:'can you open amazon shopping site?'});
    const p=await semanticPlan('http://localhost','mock',request,'','',signal,'',registry);
    assert.equal(p.kind,'chat');
    assert.deepEqual(p.sourceRefs,[]);
    assert.equal(p.sourceMode,'none');
  }finally{globalThis.fetch=old;}
});

test('supplied short material keeps its document source',async()=>{
  const material='The quarterly report shows revenue grew twelve percent while costs fell. '.repeat(3).trim();
  const request='Summarize this:\n'+material;
  const registry=buildContentRegistry([],{id:'now',role:'user',content:request},request);
  const old=globalThis.fetch;
  try{
    let calls=0;
    globalThis.fetch=async()=>reply(++calls===1
      ? {intent:'action',kind:'file',effort:'small',contextScope:'recent'}
      : {kind:'file',effort:'small',sourceRefs:['current-message'],continuation:false,
         instruction:'Summarize this:'});
    const p=await semanticPlan('http://localhost','mock',request,'','',signal,'',registry);
    assert.equal(p.kind,'file');
    assert.deepEqual(p.sourceRefs,['current-message']);
  }finally{globalThis.fetch=old;}
});

const openTool=(handler)=>({name:'computer_open',description:'Open a website',
  parameters:{type:'object',properties:{target:{type:'string'},application:{type:'string'}},required:['target']},
  requiresConfirmation:false,handler});

test('zero-tool action answer triggers browser recovery without prior discovery',async()=>{
  const request='can you go to wenxuecity web site?';
  const old=globalThis.fetch;
  let opens=0;
  try{
    globalThis.fetch=async()=>new Response(JSON.stringify(
      {message:{role:'assistant',content:'Sure, I can open that for you.'},done:true})+'\n',{status:200});
    const answer=await runAgentTurn({model:'fixture',chatId:'web-nav-fixture',projectId:null,
      permissions:MAIN_CHAT_PERMISSIONS,messages:[{role:'user',content:request}],
      currentRequest:request,browserRequest:request,
      tools:[openTool(async(args)=>{opens++;assert.equal(args.target,'https://www.wenxuecity.com/');
        return {ok:true,data:{navigationVerified:true}};})],
      progress:()=>({verified:[],pending:['navigate'],unverified:[],failures:0}),
      recoverBrowser:async()=>({name:'computer_open',application:'default-browser',
        target:'https://www.wenxuecity.com/'}),
      onToken:()=>{},requestConfirmation:async()=>false});
    assert.equal(opens,1);
    assert.match(answer,/verified the requested page loaded/i);
  }finally{globalThis.fetch=old;}
});

test('zero-tool action plan gets one correction, then a helpful answer stands',async()=>{
  const request='can you shop on walmart';
  const old=globalThis.fetch;
  let calls=0;
  try{
    globalThis.fetch=async(_url,opts)=>{
      calls++;
      const input=JSON.parse(opts.body);
      if(calls===2)assert.ok(JSON.stringify(input.messages).includes('No tool ran yet'));
      return new Response(JSON.stringify({message:{role:'assistant',
        content:calls===1?'Sure!':'Yes, I can shop on Walmart. What would you like to buy?'},
        done:true})+'\n',{status:200});
    };
    const answer=await runAgentTurn({model:'fixture',chatId:'web-nav-fixture',projectId:null,
      permissions:MAIN_CHAT_PERMISSIONS,messages:[{role:'user',content:request}],
      currentRequest:request,browserRequest:request,
      tools:[openTool(async()=>({ok:true,data:{navigationVerified:true}}))],
      progress:()=>({verified:[],pending:['navigate'],unverified:[],failures:0}),
      recoverBrowser:async()=>undefined,
      onToken:()=>{},requestConfirmation:async()=>false});
    assert.equal(calls,2);
    assert.match(answer,/What would you like to buy/);
  }finally{globalThis.fetch=old;}
});

// After successful navigation with no access challenge the session is
// agent-controlled and ready (idle). Manual ("You control the browser")
// is entered only by the user's explicit Take over action.
test('finished navigation is idle, manual only on explicit takeover',()=>{
  const chat='web-nav-state-fixture';
  const emitter={once:()=>{},on:()=>{}};
  const session=new BrowserSession(chat,'https://www.amazon.com','msedge',
    {...emitter,close:async()=>{}},
    {...emitter,pages:()=>[{bringToFront:async()=>{}}]});
  try{
    assert.equal(session.mode,'running');
    session.finish();
    assert.equal(browserState(chat).mode,'idle');
    browserControl(chat,session.id,'manual');
    assert.equal(browserState(chat).mode,'manual');
    browserControl(chat,session.id,'resume');
    assert.equal(browserState(chat).mode,'idle');
  }finally{session.close();}
});

// 2026-12-16 owner regression: desktop capability questions routed
// computer/small, ran zero tools and ended in the gate refusal.
test('desktop capability questions answer conversationally, never as computer actions',async()=>{
  const old=globalThis.fetch;
  try{
    for(const request of ['can open any app on this desktop?',
      'this is a window desktop, what can you do with the desktop?']){
      let calls=0;
      globalThis.fetch=async()=>{calls++;return reply(
        {intent:'question',kind:'computer',effort:'small',contextScope:'standalone',requiredEffects:[]});};
      const p=await semanticPlan('http://localhost','mock',request,'','',signal);
      assert.equal(p.kind,'chat',request);
      assert.equal(p.intent,'question',request);
      assert.deepEqual(p.requiredEffects,[],request);
      assert.equal(p.nativeAction,undefined,request);
      assert.equal(calls,1,request);
    }
  }finally{globalThis.fetch=old;}
});

test('zero-tool computer plan gets one correction, then a capability answer stands',async()=>{
  const request='can open any app on this desktop?';
  const old=globalThis.fetch;
  let calls=0;
  try{
    globalThis.fetch=async(_url,opts)=>{
      calls++;
      if(calls===2)assert.ok(JSON.stringify(JSON.parse(opts.body).messages).includes('No tool ran yet'));
      return new Response(JSON.stringify({message:{role:'assistant',
        content:calls===1?'Yes!':'Yes. I can open installed apps and websites, and control the browser with your approval; you can take over at any time. Which app should I open?'},
        done:true})+'\n',{status:200});
    };
    const answer=await runAgentTurn({model:'fixture',chatId:'desktop-capability-fixture',projectId:null,
      permissions:MAIN_CHAT_PERMISSIONS,messages:[{role:'user',content:request}],
      currentRequest:request,
      tools:[{name:'computer_launch_app',description:'Launch an app',
        parameters:{type:'object',properties:{application:{type:'string'}},required:['application']},
        requiresConfirmation:true,handler:async()=>({ok:true,data:{}})}],
      progress:()=>({verified:[],pending:['launch'],unverified:[],failures:0}),
      recoverBrowser:async()=>undefined,
      onToken:()=>{},requestConfirmation:async()=>false});
    assert.equal(calls,2);
    assert.match(answer,/take over/);
    assert.match(answer,/Which app/);
  }finally{globalThis.fetch=old;}
});
