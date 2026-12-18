import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fastRoute,ruleAnswer,residentRequest} from '../../dist/main/resident-orchestrator.js';
test('greetings do not load any model',()=>{assert.equal(fastRoute('hello','chat',false,true),'rule');assert.match(ruleAnswer('\u8c22\u8c22'),/\u4e0d\u5ba2\u6c14/)});
test('simple definition uses resident; personal and specialist tasks delegate',()=>{assert.equal(fastRoute('What is a triangle?','chat',false,false),'small');for(const t of ['What is my account?','What is the latest price?','send an email','solve this equation'])assert.equal(fastRoute(t,'chat',false,false),'delegate');assert.equal(fastRoute('hello','image',false,false),'delegate');assert.equal(fastRoute('hello','chat',true,false),'delegate');assert.equal(fastRoute('What is a triangle?','chat',false,true),'small')});
test('resident API pins model, disables thinking, bounds context',async()=>{const original=globalThis.fetch;try{globalThis.fetch=async(url,opts)=>{const b=JSON.parse(opts.body);assert.equal(b.keep_alive,-1);assert.equal(b.think,false);assert.equal(b.options.num_ctx,2048);assert.equal(b.tools,undefined);return new Response(JSON.stringify({message:{content:' answer '}}))};assert.equal(await residentRequest('http://localhost','qwen3:1.7b',[]),'answer');globalThis.fetch=async()=>new Response('bad parameter',{status:400});await assert.rejects(residentRequest('http://localhost','qwen3:1.7b',[]),/bad parameter/)}finally{globalThis.fetch=original}});
test('basic arithmetic uses deterministic code',()=>{assert.equal(fastRoute('2+2','chat',false,true),'rule');assert.equal(ruleAnswer('2+2'),'4');assert.equal(fastRoute('2/0','chat',false,false),'delegate')});

import {prepareResident, RESIDENT_MODEL} from '../../dist/main/resident-orchestrator.js';
test('startup skips remote endpoints, other working sets, missing weights and low memory',async()=>{
  for (const [base, running, installed, free, expected] of [
    ['https://example.org', [], [], 8, 0],
    ['http://localhost', [{name:'other'}], [], 8, 1],
    ['http://localhost', [], [], 8, 2],
    ['http://localhost', [], [{name:RESIDENT_MODEL,size:1024**3}], 2, 2],
  ]) {
    const calls = [];
    const tag = await prepareResident(base, free * 1024**3, new AbortController().signal, async (url, opts) => {
      calls.push(url);
      assert.equal(opts.redirect, 'error');
      return Response.json({models: url.endsWith('/ps') ? running : installed});
    });
    assert.equal(tag, undefined);
    assert.equal(calls.length, expected);
    assert.ok(calls.every(url=>!url.endsWith('/chat')));
  }
});
test('startup confirms actual residency after an empty load request',async()=>{
  for (const active of [true,false]) {
    const calls = [];
    const model = {name:RESIDENT_MODEL,size:1024**3};
    const tag = await prepareResident('http://localhost', 8 * 1024**3, new AbortController().signal, async (url, opts)=>{
      calls.push(new URL(url).pathname);
      if (url.endsWith('/chat')) {
        assert.deepEqual(JSON.parse(opts.body).messages, []);
        return Response.json({done:true});
      }
      return Response.json({models: url.endsWith('/tags') || (calls.length === 4 && active) ? [model] : []});
    });
    assert.equal(tag, active ? RESIDENT_MODEL : undefined);
    assert.deepEqual(calls,['/api/ps','/api/tags','/api/chat','/api/ps']);
  }
});
test('passive Windows startup never loads a cold runner or requests inventory',async()=>{
  for(const models of [[],[{name:'other'}],[{name:RESIDENT_MODEL}]]){
    const calls=[];
    const tag=await prepareResident('http://localhost',32*1024**3,new AbortController().signal,async url=>{
      calls.push(url);
      return Response.json({models});
    },true);
    assert.deepEqual(calls,['http://localhost/api/ps']);
    assert.equal(tag,models[0]?.name===RESIDENT_MODEL?RESIDENT_MODEL:undefined);
  }
});
