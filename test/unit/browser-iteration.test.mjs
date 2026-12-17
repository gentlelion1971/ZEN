// Stage 5 Lane C phase 3: LLM-driven iterative browsing. The scripted mock
// model decides each next step from structured page feedback; the host
// validates loop/step/evidence at the tool boundary. Fixture evidence only,
// not physical Windows or real-model evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runAgentTurn} from '../../dist/main/agent.js';
import {MAIN_CHAT_PERMISSIONS} from '../../dist/main/tools/types.js';
import {BrowserTaskState,browserTask,clearBrowserTask} from '../../dist/main/browser-iteration.js';

// Fake current-page tool with the same contract as the real handler:
// validateNext -> page action -> observe/record feedback envelope.
function fakePageTool(chat,goal,pages,actions){
  return {name:'web_current_page',description:'Iterate',parameters:{type:'object',properties:{action:{type:'string'}}},
    requiresConfirmation:false,
    handler:async(args)=>{
      const task=browserTask(chat,goal);
      const invalid=task.validateNext(args.action,args);
      if(invalid)return {ok:false,error:invalid};
      actions.push(args.action+(args.ref?':'+args.ref:''));
      if(args.action==='record'){
        const recorded=task.record(args);
        return recorded.error?{ok:false,error:recorded.error}:{ok:true,data:{browserTask:recorded.snapshot}};
      }
      const key=args.action+(args.ref?':'+args.ref:'');
      const page=pages[key]??pages[args.action];
      if(!page)return {ok:false,error:'Browser iteration: that reference is stale or unknown. Read the current page for fresh refs, then choose again.'};
      return {ok:true,data:task.observe(args.action,args,page)};
    }};
}

async function scriptedTurn(chat,request,tool,script){
  const originalFetch=globalThis.fetch;
  let calls=0;const seen=[];
  try{
    globalThis.fetch=async(_url,opts)=>{
      const input=JSON.parse(opts.body);calls++;seen.push(input);
      const step=script[calls-1];
      assert.ok(step,'unexpected extra model call '+calls);
      const message=typeof step==='string'
        ?{role:'assistant',content:step}
        :{role:'assistant',content:'',tool_calls:[{function:{name:'web_current_page',arguments:step}}]};
      return new Response(JSON.stringify({message,done:true})+'\n',{status:200});
    };
    const answer=await runAgentTurn({model:'fixture',chatId:chat,projectId:null,
      permissions:MAIN_CHAT_PERMISSIONS,messages:[{role:'user',content:request}],
      currentRequest:request,browserRequest:request,tools:[tool],
      onToken:()=>{},requestConfirmation:async()=>false});
    return {answer,calls,seen};
  }finally{globalThis.fetch=originalFetch;clearBrowserTask(chat);}
}

test('shopping: model rejects wrong size after detail, goes back, verifies next candidate',async()=>{
  const chat='iteration-shopping';const actions=[];
  const request='find boy sneakers size 7 under $50';
  const tool=fakePageTool(chat,request,{
    search:{url:'https://shop.example/search',title:'Results',text:'Shoe A $39 Shoe B $42',
      links:[{ref:'r1',label:'Shoe A',listing:true},{ref:'r2',label:'Shoe B',listing:true}]},
    'open:r1':{url:'https://shop.example/a',title:'Shoe A',text:'Shoe A $39 sizes 5 6 only'},
    back:{url:'https://shop.example/search',title:'Results',text:'Shoe A $39 Shoe B $42',
      links:[{ref:'r3',label:'Shoe B',listing:true}]},
    'open:r3':{url:'https://shop.example/b',title:'Shoe B',text:'Shoe B $42 size 7 in stock'},
  },actions);
  const {answer,seen}=await scriptedTurn(chat,request,tool,[
    {action:'search',query:'boy sneakers size 7'},
    {action:'record',checklist:[{item:'size 7',status:'pending'},{item:'under $50',status:'pending'}]},
    {action:'open',ref:'r1'},
    {action:'record',claim:'Shoe A rejected: no size 7',evidence:'sizes 5 6 only',
      checklist:[{item:'size 7',status:'unmet',evidence:'sizes 5 6 only'}]},
    {action:'back'},
    {action:'open',ref:'r3'},
    {action:'record',claim:'Shoe B verified size 7 at $42',evidence:'Shoe B $42 size 7 in stock',
      checklist:[{item:'size 7',status:'met',evidence:'size 7 in stock'},{item:'under $50',status:'met',evidence:'$42'}]},
    'Shoe B is verified: size 7, $42. Shoe A was rejected (no size 7).',
  ]);
  assert.deepEqual(actions,['search','record','open:r1','record','back','open:r3','record']);
  // The model saw structured task feedback, not just raw page text.
  assert.ok(seen.some(input=>input.messages.some(m=>m.role==='tool'&&m.content.includes('"browserTask"')&&m.content.includes('"checklist"'))));
  assert.match(answer,/Coverage: 3 page\(s\) observed/);
  assert.match(answer,/2 finding\(s\) recorded/);
});

test('research: same loop opens two sources, compares, finishes with evidence',async()=>{
  const chat='iteration-research';const actions=[];
  const request='which library supports offline mode?';
  const tool=fakePageTool(chat,request,{
    read:{url:'https://docs.example/',title:'Docs',text:'Library X Library Y',
      links:[{ref:'x',label:'Library X'},{ref:'y',label:'Library Y'}]},
    'open:x':{url:'https://docs.example/x',title:'X',text:'Library X works fully offline'},
    back:{url:'https://docs.example/',title:'Docs',text:'Library X Library Y',
      links:[{ref:'y2',label:'Library Y'}]},
    'open:y2':{url:'https://docs.example/y',title:'Y',text:'Library Y requires a network connection'},
  },actions);
  const {answer}=await scriptedTurn(chat,request,tool,[
    {action:'read'},{action:'open',ref:'x'},
    {action:'record',claim:'X supports offline',evidence:'Library X works fully offline'},
    {action:'back'},{action:'open',ref:'y2'},
    {action:'record',claim:'Y does not support offline',evidence:'Library Y requires a network connection'},
    'Library X supports offline mode; Library Y requires a network connection.',
  ]);
  assert.deepEqual(actions,['read','open:x','record','back','open:y2','record']);
  assert.match(answer,/Coverage:/);
});

test('loop detection and invalid ref return correctable feedback, not turn death',async()=>{
  const chat='iteration-loop';const actions=[];
  const request='check the page';
  const tool=fakePageTool(chat,request,{
    read:{url:'https://docs.example/',title:'Docs',text:'Alpha beta gamma'},
  },actions);
  const {answer,calls}=await scriptedTurn(chat,request,tool,[
    {action:'read'},
    {action:'read'},               // identical action on same page: loop
    {action:'open',ref:'nope'},    // invalid ref
    {action:'record',claim:'Page mentions alpha',evidence:'Alpha beta gamma'},
    'The page mentions alpha.',
  ]);
  assert.equal(calls,5);
  assert.match(answer,/Coverage:/);
});

test('finish without recorded evidence is sent back once, then coverage is appended',async()=>{
  const chat='iteration-finish';const actions=[];
  const request='find a match';
  const tool=fakePageTool(chat,request,{
    search:{url:'https://shop.example/search',title:'Results',text:'Only candidate $99'},
  },actions);
  const {answer,calls}=await scriptedTurn(chat,request,tool,[
    {action:'search',query:'match'},
    'Found one for $99, it meets everything.',  // false completion attempt
    {action:'record',claim:'Only candidate is $99, over budget',evidence:'Only candidate $99'},
    'No verified match: the only candidate observed is $99.',
  ]);
  assert.equal(calls,4);
  assert.match(answer,/No verified match/);
  assert.match(answer,/Coverage: 1 page\(s\)/);
});

test('host validation: step bound, evidence must be observed, checklist is free-form',()=>{
  const state=new BrowserTaskState('any goal at all',2);
  assert.equal(state.validateNext('read',{}),null);
  state.observe('read',{},{url:'https://a.example/',text:'hello world'});
  assert.match(state.record({claim:'invented',evidence:'not on page'}).error,/not found verbatim/);
  assert.equal(state.record({claim:'greeting',evidence:'hello world',
    checklist:[{item:'whatever the user asked',status:'met',evidence:'hello'}]}).error,undefined);
  assert.equal(state.validateNext('open',{ref:'r1'}),null);
  state.observe('open',{ref:'r1'},{url:'https://a.example/2',text:'second'});
  assert.match(state.validateNext('open',{ref:'r2'}),/step budget exhausted/);
  assert.equal(state.needsEvidenceToFinish(),false);
  assert.match(state.coverageNote(),/2 page\(s\) observed in 2 browser step\(s\)/);
});

test('corrections keep the original source and rejected records are atomic',()=>{
  const task=new BrowserTaskState('compare corrected sizes');
  task.observe('search',{query:'blue shoes size 8'},{url:'https://shop.example/a',text:'Blue size 8 in stock'});
  task.observe('back',{},{url:'https://shop.example/list',text:'All shoes'});
  assert.ok(task.record({checklist:[{item:'size 8',status:'met'}]}).error);
  const checklist=[{item:'size 8',status:'met',evidence:'Blue size 8'}];
  assert.ok(task.record({checklist,claim:'available',evidence:'made up'}).error);
  assert.deepEqual(task.checklist,[]);
  assert.ok(task.record({checklist,claim:'available',evidence:'Blue size 8 in stock'}).snapshot);
  assert.equal(task.findings[0].url,'https://shop.example/a');
});

test('blocked research cannot be cited as a verified result',()=>{
  const task=new BrowserTaskState('find an article');
  const result=task.observe('search',{}, {url:'https://journal.example/',accessChallenge:'login',text:'Login required'});
  assert.equal(result.browserTask.blocked,true);
  assert.equal(result.browserTask.coverage.pagesObserved,0);
  assert.match(result.nextStep,/Stop/);
  assert.ok(task.record({claim:'article found',evidence:'Login required'}).error);
  assert.equal(task.needsEvidenceToFinish(),true);
});

test('real session: open a general observed link, then go back', {timeout:90000}, async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {randomUUID}=await import('node:crypto');
  const playwright=(await import('playwright')).default;
  const {createScopedBrowserSession,browserState}=await import('../../dist/main/browser-session.js');
  const {navigateVisible}=await import('../../dist/main/browser-mcp.js');
  const {currentPageTool}=await import('../../dist/main/tools/browser.js');
  const site=createServer((req,res)=>{
    res.setHeader('content-type','text/html; charset=utf-8');
    if(req.url.startsWith('/article')){res.end('<title>Article</title><p>Detail page body text</p>');return;}
    const q=new URL(req.url,'http://fixture').searchParams.get('q');
    if(q==='restricted archive'){res.end('<title>Login required</title><p>Sign in to continue</p>');return;}
    res.end('<title>Index</title><a href="/article?ref=index">Read the article</a>'+
      '<form role="search" method="get" action="/search"><input type="search" name="q"></form>');
  });
  site.listen(0,'127.0.0.1');await once(site,'listening');
  t.after(()=>{site.closeAllConnections();site.close();});
  const origin='http://127.0.0.1:'+site.address().port;
  const channel=process.platform==='win32'?'msedge':'chrome';
  const browser=await playwright.chromium.launch(process.env.ZEN_TEST_CHROMIUM
    ?{headless:true,timeout:15000,executablePath:process.env.ZEN_TEST_CHROMIUM}
    :{headless:true,timeout:15000,channel});
  t.after(async()=>browser.close().catch(()=>{}));
  const chat=randomUUID();
  const session=await createScopedBrowserSession(chat,origin,channel,browser);
  t.after(()=>{session.close();clearBrowserTask(chat);});
  await navigateVisible(session.context,origin+'/index',session.signal,session);
  session.finish();
  const tool=currentPageTool(chat,session.id,'');
  const ctx={browserRequest:'read the article',browserChat:chat,projectId:null,
    permissions:{canBrowseWeb:true,canRunBrowser:true},createdFiles:[]};
  const read=await tool.handler({action:'read'},ctx);
  assert.equal(read.ok,true,JSON.stringify(read));
  assert.ok(read.data.browserTask,'feedback envelope carries task state');
  const ref=read.data.links.find(l=>l.label.includes('article'))?.ref;
  assert.ok(ref,'observed link ref present');
  const opened=await tool.handler({action:'open',ref},ctx);
  assert.equal(opened.ok,true,JSON.stringify(opened));
  assert.match(opened.data.text,/Detail page body/);
  assert.equal(opened.data.canGoBack,true);
  const recorded=await tool.handler({action:'record',claim:'Article body observed',evidence:'Detail page body text'},ctx);
  assert.equal(recorded.ok,true,JSON.stringify(recorded));
  const back=await tool.handler({action:'back'},ctx);
  assert.equal(back.ok,true,JSON.stringify(back));
  assert.equal(browserState(chat).mode,'idle');
  const actions=tool.parameters.properties.action.enum;
  for(const legacy of ['verify','compare_first','refine'])assert.ok(!actions.includes(legacy));
  const page=session.context.pages()[0];
  const search=async (request,query)=>tool.handler({action:'search',query},{...ctx,browserRequest:request});
  const first=await search('blue shoes size 7 under $50','blue shoes size 7');
  assert.equal(first.data?.searchVerified,true,JSON.stringify(first));
  const correction=await search('actually size 8','blue shoes size 8');
  assert.equal(correction.data?.searchVerified,true,JSON.stringify(correction));
  assert.equal(new URL(page.url()).searchParams.get('q'),'blue shoes size 8');
  const blocked=await search('find the restricted archive','restricted archive');
  assert.equal(blocked.data?.searchVerified,false,JSON.stringify(blocked));
  assert.equal(blocked.data.browserTask.blocked,true);
  assert.equal(session.searchPhrase(),'blue shoes size 8');
  assert.equal(session.context.pages()[0],page);
  assert.equal(browserState(chat).mode,'idle');
  session.close();
});

test('listing-only verified claim is sent back for detail iteration',async()=>{
  const chat='iteration-listing-only';const actions=[];
  const request='shop boy shoes size 7 black sneaker less than $50 on walmart.com';
  const tool=fakePageTool(chat,request,{
    search:{url:'https://shop.example/search',title:'Results',
      text:'Shoe A $13.99 size 7 Shoe B $18.99 size 7',
      listedOffers:[{title:'Shoe A',price:13.99,url:'https://shop.example/a'},
        {title:'Shoe B',price:18.99,url:'https://shop.example/b'}],
      links:[{ref:'r1',label:'Shoe A',listing:true},{ref:'r2',label:'Shoe B',listing:true}]},
    'open:r1':{url:'https://shop.example/a',title:'Shoe A',text:'Shoe A black $13.99 size 7 in stock'},
    back:{url:'https://shop.example/search',title:'Results',text:'Shoe A $13.99 Shoe B $18.99',
      links:[{ref:'r3',label:'Shoe B',listing:true}]},
    'open:r3':{url:'https://shop.example/b',title:'Shoe B',text:'Shoe B black $18.99 sizes 5 6 only'},
  },actions);
  const {answer,seen}=await scriptedTurn(chat,request,tool,[
    {action:'search',query:'boy shoes size 7 black sneaker'},
    // Model tries to finish from the listing alone, claiming verification.
    'Verified Matches: Shoe A $13.99 size 7, Shoe B $18.99 size 7.',
    {action:'open',ref:'r1'},
    {action:'record',claim:'Shoe A detail-verified black size 7 $13.99 in stock',
      evidence:'Shoe A black $13.99 size 7 in stock'},
    {action:'back'},
    {action:'open',ref:'r3'},
    {action:'record',claim:'Shoe B rejected: no size 7 on detail page',evidence:'sizes 5 6 only'},
    'Detail-verified: Shoe A black size 7 $13.99 in stock. Shoe B rejected (no size 7).',
  ]);
  assert.deepEqual(actions,['search','open:r1','record','back','open:r3','record']);
  assert.ok(seen.some(input=>input.messages.some(m=>String(m.content).includes('listing/search results alone do not verify'))));
  assert.match(answer,/2 candidate detail page\(s\) opened of 2 listing candidate\(s\)/);
});

test('evidence grading labels listing-only candidates unverified',()=>{
  const state=new BrowserTaskState('shop size 7 under $50');
  const feedback=state.observe('search',{query:'shoes'},{
    url:'https://shop.example/search',text:'Shoe A $13.99',
    listedOffers:[{title:'Shoe A',price:13.99,url:'https://shop.example/a'}],
    links:[{ref:'r1',label:'Shoe A',listing:true}]});
  assert.match(feedback.nextStep,/listing evidence only/);
  assert.match(feedback.nextStep,/top 5-8/);
  assert.equal(feedback.browserTask.coverage.detailPagesOpened,0);
  assert.equal(state.needsDetailVerification('Verified Matches: Shoe A'),true);
  assert.equal(state.needsDetailVerification('Listing-only / unverified: Shoe A (detail page not opened)'),false);
  state.observe('open',{ref:'r1'},{url:'https://shop.example/a',text:'Shoe A $13.99 size 7 in stock'});
  assert.ok(state.record({claim:'Shoe A detail-verified',evidence:'size 7 in stock'}).snapshot);
  assert.equal(state.needsDetailVerification('Verified Matches: Shoe A'),false);
  assert.match(state.coverageNote(),/1 candidate detail page\(s\) opened of 1 listing candidate\(s\)/);
});
