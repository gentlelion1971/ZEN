import test from 'node:test';
import assert from 'node:assert/strict';
import {TurnOwners,installScopedToolProvider,closeScopedToolProvider,scopedToolSnapshot} from '../../dist/main/agent-lifecycle.js';
const tool=(name,requiresConfirmation=false)=>({name,description:name,parameters:{type:'object'},requiresConfirmation,handler:async()=>({ok:true})});
test('cancel remains owned until settlement; stale owner cannot clear a new request',()=>{
  const owners=new TurnOwners(), first=owners.begin('chat');
  assert.throws(()=>owners.begin('chat'));first.abort();assert.equal(owners.get('chat'),first);
  assert.equal(owners.end('chat',first),true);const next=owners.begin('chat');
  assert.equal(owners.end('chat',first),false);assert.equal(owners.get('chat'),next);
  owners.cancelAll();assert.equal(next.signal.aborted,true);assert.equal(owners.has('chat'),true);
  assert.equal(owners.end('chat',next),true);
});
test('default off, scope isolation, duplicate and built-in collision, revocation and contract change',async()=>{
  assert.deepEqual(scopedToolSnapshot(null,true,[]).tools,[]);
  let grants=[tool('external'),tool('builtin'),tool('duplicate'),tool('duplicate')];
  let closed=0;installScopedToolProvider({toolsForProject:id=>id==='project'?grants:[],close:()=>{closed++;}});
  try {
    assert.deepEqual(scopedToolSnapshot('project',false,[]).tools,[]);
    assert.deepEqual(scopedToolSnapshot(null,true,[]).tools,[]);
    const snap=scopedToolSnapshot('project',true,['builtin']);
    assert.deepEqual(snap.tools.map(t=>t.name),['external']);
    assert.equal(snap.resolve('external'),grants[0]);assert.equal(snap.resolve('builtin'),undefined);
    grants=[tool('external',true)];assert.equal(snap.resolve('external'),undefined);
    grants=[tool('external')];assert.ok(snap.resolve('external'));
    grants=[];assert.equal(snap.resolve('external'),undefined);
    grants=[tool('external')];await closeScopedToolProvider();assert.equal(closed,1);assert.equal(snap.resolve('external'),undefined);
  }finally{await closeScopedToolProvider();}
});
test('shutdown removes visibility while close is pending',async()=>{
  let finish;installScopedToolProvider({toolsForProject:()=>[tool('external')],close:()=>new Promise(resolve=>{finish=resolve;})});
  const snap=scopedToolSnapshot(null,true,[]);const closing=closeScopedToolProvider();
  assert.equal(snap.resolve('external'),undefined);finish();await closing;
});

import * as db from '../../dist/main/store.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localTurn} from '../../dist/main/local-turn.js';
import {adjacentExchange,followUpPayload} from '../../dist/main/context-manager.js';
import {semanticPlan} from '../../dist/main/semantic-planner.js';
import {buildContentRegistry} from '../../dist/main/content-registry.js';

test('SQLite ownership, rollback, queued cancellation and restart cannot replay',()=>{
  const root=mkdtempSync(join(tmpdir(),'zen-turn-'));
  try{
    db.initDb(root);
    const chat=db.createChat('test',null).id;
    const submit=id=>db.commitSubmission(chat,'test',()=>[],id);
    submit('q');
    assert.equal(db.stopQueuedSubmission(chat,'q'),true);
    assert.equal(db.startSubmission(chat,'q'),false);
    submit('r');
    assert.equal(db.startSubmission('other','r'),false);
    assert.equal(db.startSubmission(chat,'r'),true);
    const task={kind:'computer',status:'running',requestIds:['r'],sourceIds:[],goal:'test',ledger:[{tool:'fixture',outcome:'reported'}]};
    db.updateRunningTask(chat,'r',task);
    assert.throws(()=>db.settleTurn(chat,'r',task,'done',undefined,'invalid',()=>{throw Error('disk');}),/disk/);
    assert.equal(db.listMessages(chat).at(-1).id,'r');
    db.closeDb();db.initDb(root,true);
    assert.equal(db.recoverInterruptedTurns(),1);
    assert.equal(db.recoverInterruptedTurns(),0);
    assert.equal(db.startSubmission(chat,'r'),false);
    assert.throws(()=>submit('r'));
    assert.throws(()=>db.completeDirectTurn(chat,'r','stale',task));
    assert.deepEqual(JSON.parse(db.getSetting('active-task:'+chat)).ledger,task.ledger);
    assert.equal(db.listMessages(chat).length,4);
  }finally{db.closeDb();rmSync(root,{recursive:true,force:true});}
});

test('capability-enabled warm identity and arithmetic use one inference each',async()=>{
  const calls=[],times=[];
  for(let i=0;i<20;i++){
    const start=performance.now();
    const result=await localTurn({text:i%2?'6 times 7?':'Version?',language:'',base:'http://localhost',signal:new AbortController().signal,
      identity:{appVersion:'preview',selectedModel:'resident',selectedDefaultModel:'default-tag'},
      fetcher:async(url,options)=>{
        if(url.endsWith('/ps'))return Response.json({models:[{name:'resident',context_length:2048}]});
        calls.push(JSON.parse(options.body));
        return Response.json({done:true,message:{content:JSON.stringify(i%2?{mode:'respond',answer:'42'}:{mode:'identity',answer:'invented'})}});
      }});
    times.push(performance.now()-start);
    assert.match(result.answer,i%2?/^42$/:/preview.*resident.*default-tag/);
    assert.equal(calls.length,i+1);
    assert.equal(calls[i].tools,undefined);
    assert.ok(calls[i].format.properties.mode.enum.includes('identity'));
  }
  times.sort((a,b)=>a-b);
  console.log('Synthetic warm localTurn ms', {calls:calls.length,median:(times[9]+times[10])/2,p95:times[18]});
});

test('recent equation survives context pressure and skips parameter inference',async()=>{
  const rows=['Explain','x'.repeat(700)+'$$E=mc^2$$'+'y'.repeat(700)].map((content,i)=>({content,chatId:'a',id:String(i),role:i?'assistant':'user'}));
  assert.equal(adjacentExchange([rows[0],{...rows[1],chatId:'b'}]),undefined);
  const pair=adjacentExchange(rows),request='Explain each symbol';
  const payload=followUpPayload([...rows,...rows],request,'',1700,pair);
  assert.equal(JSON.parse(payload).history.at(-1).content,rows[1].content);
  const registry=buildContentRegistry(rows,{id:'now',chatId:'a',role:'user',content:request},request);
  const original=globalThis.fetch;
  let calls=0;
  try{
    globalThis.fetch=async(_,opts)=>{
      calls++;
      assert.equal(JSON.parse(JSON.parse(opts.body).messages[1].content).adjacent[1].content,rows[1].content);
      return Response.json({done:true,message:{content:JSON.stringify({kind:'chat',intent:'question',effort:'normal',contextScope:'recent'})}});
    };
    const plan=await semanticPlan('http://localhost','fixture',request,'','',new AbortController().signal,'',registry,undefined,rows,'',pair);
    assert.equal(plan.sourceMode,'none');assert.equal(calls,1);
  }finally{globalThis.fetch=original;}
});
