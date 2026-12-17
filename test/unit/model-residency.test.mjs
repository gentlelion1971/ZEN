import test from 'node:test';
import assert from 'node:assert/strict';
import {planResidency, keepAliveFor} from '../../dist/main/model-residency.js';

const frontdesk = {model: 'qwen3.5:9b', role: 'frontdesk', vramMiB: 6600, lastUsedAt: 100};
const vision = {model: 'vision:7b', role: 'specialist', vramMiB: 3000, lastUsedAt: 10};
const image = {model: 'image:sd', role: 'specialist', vramMiB: 2500, lastUsedAt: 50};

test('residency: fits alongside residents without eviction', () => {
  const plan = planResidency(9216, [frontdesk], {model: 'vision:7b', role: 'specialist', estimatedVramMiB: 2000});
  assert.equal(plan.admit, true);
  assert.deepEqual(plan.evict, []);
  assert.equal(plan.projectedVramMiB, 8600);
});

test('residency: under pressure expires idle specialists LRU-first, front desk stays warm', () => {
  const plan = planResidency(9216, [frontdesk, vision, image],
    {model: 'coder:14b', role: 'specialist', estimatedVramMiB: 2000});
  assert.equal(plan.admit, true);
  assert.deepEqual(plan.evict, ['vision:7b', 'image:sd']);
  assert.ok(plan.keepWarm.includes('qwen3.5:9b'));
  assert.ok(!plan.evict.includes('qwen3.5:9b'));
});

test('residency: busy specialist is never evicted; request queues instead', () => {
  const plan = planResidency(9216, [frontdesk, {...vision, busy: true}],
    {model: 'coder:14b', role: 'specialist', estimatedVramMiB: 2000});
  assert.equal(plan.admit, false);
  assert.deepEqual(plan.evict, []);
});

test('residency: front-desk load evicts specialists, never the reverse', () => {
  const plan = planResidency(9216, [vision, image],
    {model: 'qwen3.5:9b', role: 'frontdesk', estimatedVramMiB: 6600});
  assert.equal(plan.admit, true);
  assert.deepEqual(plan.evict, ['vision:7b']);
});

test('residency: already resident, unknown budget, and oversized model', () => {
  assert.equal(planResidency(9216, [frontdesk],
    {model: 'qwen3.5:9b', role: 'frontdesk', estimatedVramMiB: 6600}).admit, true);
  const cpu = planResidency(0, [], {model: 'qwen3:8b', role: 'specialist', estimatedVramMiB: 6000});
  assert.equal(cpu.admit, true);
  assert.deepEqual(cpu.evict, []);
  assert.equal(planResidency(9216, [],
    {model: 'huge:70b', role: 'specialist', estimatedVramMiB: 40000}).admit, false);
  assert.throws(() => planResidency(-1, [], {model: 'x', role: 'specialist', estimatedVramMiB: 1}), RangeError);
});

test('residency: keep-alive pins front desk, expires specialists', () => {
  assert.equal(keepAliveFor('frontdesk'), -1);
  assert.equal(keepAliveFor('specialist'), '5m');
});

import { OllamaResidency } from '../../dist/main/model-residency.js';
import { ollamaChatStream } from '../../dist/main/ollama.js';
import { prepareResident } from '../../dist/main/resident-orchestrator.js';

const base = 'http://127.0.0.1:19321';
const resident = (name, mib, busy = false) => ({name, size_vram:mib * 1048576, busy});

test('startup pin survives streaming; cancelled waiters never replay before reader settlement', async t => {
  const calls = [];
  const close = Promise.withResolvers(), started = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/ps')) return Response.json({models:[resident('desk:latest', 512)]});
    const body = JSON.parse(init.body);
    calls.push([body.model,body.keep_alive]);
    return new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('{"done":true}\n')); },
      cancel() { started.resolve(); return close.promise; },
    }));
  });
  await prepareResident(base,0,new AbortController().signal,fetch,true,'desk:latest');
  const stream = (model,signal) => ollamaChatStream({model,baseUrl:base,signal,messages:[]});
  const active = new AbortController(), waiter = new AbortController();
  const first = assert.rejects(stream('desk',active.signal),{name:'AbortError'});
  await started.promise;
  const cancelled = assert.rejects(stream('cancelled',waiter.signal),{name:'AbortError'});
  const next = stream('specialist');
  waiter.abort(); active.abort();
  await cancelled;
  assert.deepEqual(calls,[['desk',-1]]);
  close.resolve();
  await Promise.all([first,next]);
  assert.deepEqual(calls,[['desk',-1],['specialist','5m']]);
});

test('unknown VRAM delegates allocation without probes or forced expiry',async()=>{
  const policy = new OllamaResidency(()=>0);
  const result = await policy.use({base,model:'cpu',estimatedVramMiB:99999,
    fetcher:async()=>assert.fail('unexpected probe')},async ttl=>ttl);
  assert.equal(result,'5m');
});

test('shared, untracked and busy models cannot be unloaded under pressure',async()=>{
  for (const mode of ['shared','untracked','busy','desk']) {
    const policy = new OllamaResidency(()=>1024,()=>mode!=='shared');
    const fetcher = async url=>{
      assert.ok(url.endsWith('/api/ps'));
      return Response.json({models:[resident('old:1',800,mode==='busy')]});
    };
    if(mode!=='untracked') await policy.use({base,model:'old:1',frontDesk:mode==='desk',fetcher},async()=>{});
    await assert.rejects(policy.use({base,model:'new:1',estimatedVramMiB:700,fetcher},
      async()=>assert.fail('overcommit')),/Does not fit/);
  }
});

test('exclusive provider must confirm idle expiry before loading; cancellation drains dispatched expiry',async()=>{
  for(const mode of ['success','stale','abort']) {
    const policy = new OllamaResidency(()=>1024,()=>true);
    const controller = new AbortController();
    const events = [];
    let models = [resident('old:1',800)];
    const fetcher = async (url,init)=>{
      if(url.endsWith('/ps')) return Response.json({models});
      assert.equal(url,base+'/api/generate');
      assert.deepEqual(JSON.parse(init.body),{model:'old:1',stream:false,keep_alive:0});
      events.push('expire');
      if(mode==='abort') controller.abort();
      await new Promise(resolve=>setImmediate(resolve));
      if(mode!=='stale') models=[];
      events.push('ack');
      return Response.json({done:true});
    };
    await policy.use({base,model:'old:1',fetcher},async()=>{});
    const load=policy.use({base,model:'new:1',estimatedVramMiB:700,fetcher,signal:controller.signal},
      async()=>events.push('load'));
    if(mode==='success') await load;
    else await assert.rejects(load,mode==='abort'?{name:'AbortError'}:/not confirmed/);
    assert.deepEqual(events,mode==='success'?['expire','ack','load']:['expire','ack']);
  }
});

test('loopback provider learns a footprint and confirms expiry before the next load',async t=>{
  const {createServer}=await import('node:http');
  const events=[];
  let models=[resident('new:1',700)];
  const server=createServer(async(req,res)=>{
    if(req.url==='/api/ps') return res.end(JSON.stringify({models}));
    let body='';
    for await(const chunk of req) body+=chunk;
    const {model,keep_alive}=JSON.parse(body);
    events.push([req.url,model,keep_alive]);
    models=keep_alive===0?[]:[resident(model,700)];
    res.end('{"done":true}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const endpoint='http://127.0.0.1:'+server.address().port;
  const policy=new OllamaResidency(()=>1024);
  policy.setExclusiveProviderCheck(url=>url===endpoint);
  const use=model=>policy.use({base:endpoint,model},async keep_alive=>{
    const response=await fetch(endpoint+'/api/chat',{method:'POST',body:JSON.stringify({model,keep_alive})});
    return response.json();
  });
  await use('new:1');
  models=[];
  await use('old:1');
  await use('new:1');
  assert.deepEqual(events,[['/api/chat','new:1','5m'],['/api/chat','old:1','5m'],
    ['/api/generate','old:1',0],['/api/chat','new:1','5m']]);
});
