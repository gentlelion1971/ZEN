import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ResourceRuntime, resourceBudget } from '../../dist/main/resource-runtime.js';
import { TurnLane, ResourceLane } from '../../dist/main/turn-lane.js';
import { withProviderCancellation } from '../../dist/main/resource-provider.js';

const budget={cpuSlots:2,ramMiB:4096,gpuSlots:1,vramMiB:8192,modelSlots:1};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve};};
const zero={cpuSlots:0,ramMiB:0,gpuSlots:0,vramMiB:0,modelSlots:0};

test('native capacity and cached survey: reject stale, unknown or ambiguous GPU',()=>{
  const now=Date.now(),host={parallelism:16,ramBytes:32*2**30,platform:'win32',now};
  const survey={os:{platform:'win32'},surveyedAt:new Date(now).toISOString(),gpus:[{vramBytes:12*2**30}]};
  assert.deepEqual(resourceBudget({...host,survey}),{cpuSlots:2,ramMiB:24576,gpuSlots:1,vramMiB:9216,modelSlots:1});
  for(const invalid of [undefined,{...survey,surveyedAt:'bad'},{...survey,os:{platform:'linux'}},{...survey,gpus:[{},{}]},{...survey,gpus:[{vramBytes:null}]}])assert.equal(resourceBudget({...host,survey:invalid}).gpuSlots,0);
  assert.equal(resourceBudget({...host,parallelism:1}).cpuSlots,1);
});

test('real loopback I/O progresses while turn holds compute; GPU competes',async t=>{
  const server=createServer((_req,res)=>res.end('mail'));await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const runtime=new ResourceRuntime(budget),turns=new TurnLane(()=>{},runtime),mail=new ResourceLane(2,20,runtime),hold=deferred(),started=deferred();
  const chat=turns.submit('chat',async()=>{started.resolve();await hold.promise;},()=>{});await started.promise;
  const media=runtime.run({owner:'vision',kind:'gpu'},()=> 'vision');
  const response=await mail.read('account',async signal=>(await fetch(`http://127.0.0.1:${server.address().port}`,{signal})).text());
  assert.equal(response,'mail');assert.equal(runtime.snapshot().queued,1);assert.equal(runtime.snapshot().used.modelSlots,1);
  hold.resolve();assert.equal(await chat,'finished');assert.equal(await media,'vision');assert.deepEqual(runtime.snapshot().used,zero);
});

test('turn pause, resume, cancellation and stale IDs preserve queue ownership',async()=>{
  const runtime=new ResourceRuntime(budget),lane=new TurnLane(()=>{},runtime),hold=deferred(),entered=deferred(),ran=[];
  const first=lane.submit('a',async()=>{entered.resolve();await hold.promise;},()=>{},'a1');await entered.promise;
  const second=lane.submit('b',async()=>{ran.push('b');},()=>{},'b1');
  assert.equal(lane.setPaused('b','stale',true),false);assert.equal(lane.setPaused('b','b1',true),true);
  const third=lane.submit('c',async()=>{ran.push('c');},()=>{});lane.cancel('c');assert.equal(await third,'cancelled');
  hold.resolve();await first;await tick();assert.equal(lane.position('b'),-1);assert.deepEqual(ran,[]);
  assert.equal(lane.setPaused('b','b1',false),true);assert.equal(await second,'finished');assert.deepEqual(ran,['b']);assert.equal(lane.depth,0);
});

test('active cancel and shutdown do not release until actual cleanup; reject nested leases',async()=>{
  const runtime=new ResourceRuntime(budget),lane=new TurnLane(()=>{},runtime),mail=new ResourceLane(2,20,runtime),hold=deferred(),started=deferred();
  const work=lane.submit('a',async signal=>{started.resolve(signal);await assert.rejects(runtime.run({owner:'nested',kind:'io'},()=>{}),/Nested/);await assert.rejects(mail.read('x',async()=>{}),/Nested/);await hold.promise;},()=>{});
  const signal=await started.promise;lane.cancel('a');assert.ok(signal.aborted);assert.equal(runtime.snapshot().used.modelSlots,1);
  const next=lane.submit('b',async()=>assert.fail('queued turn ran'),()=>{});lane.stop();const shutdown=runtime.shutdown();assert.equal(await next,'cancelled');
  assert.equal(runtime.snapshot().used.modelSlots,1);hold.resolve();assert.equal(await work,'finished');await shutdown;assert.deepEqual(runtime.snapshot().used,zero);
  assert.equal(await lane.submit('late',async()=>{},()=>{}),'full');await assert.rejects(runtime.run({owner:'late',kind:'io'},()=>{}),{name:'AbortError'});
});

test('same mailbox serialized, independent keys progress, queued cancel removed',async()=>{
  const runtime=new ResourceRuntime(budget),lane=new ResourceLane(2,20,runtime),hold=deferred(),started=deferred();
  const first=lane.read('a',async()=>{started.resolve();await hold.promise;});await started.promise;
  const abort=new AbortController();const second=lane.read('a',async()=>assert.fail('cancelled read ran'),abort.signal);
  assert.equal(await lane.read('b',async()=>42),42);abort.abort();await assert.rejects(second,{name:'AbortError'});
  hold.resolve();await first;assert.equal(lane.depth,0);await lane.shutdown();assert.deepEqual(runtime.snapshot().used,zero);
});

test('logical job duplicate guard, separate read and model phases, 20 turns, failure cleanup',async()=>{
  const runtime=new ResourceRuntime(budget),lane=new TurnLane(()=>{},runtime),mail=new ResourceLane(2,20,runtime),hold=deferred();
  const job=mail.submit('job',async()=>{await mail.read('a',async()=>1);await lane.withModel(async()=>{await hold.promise;return 1;});});
  assert.equal(await mail.submit('job',async()=>{}),'duplicate');await tick();hold.resolve();await job;
  let count=0;const turns=Array.from({length:20},(_,i)=>lane.submit('t'+i,async()=>{assert.equal(runtime.snapshot().used.modelSlots,1);await tick();count++;},()=>{}));
  assert.equal(await lane.submit('overflow',async()=>{},()=>{}),'full');assert.equal((await Promise.all(turns)).filter(x=>x==='finished').length,20);assert.equal(count,20);
  await assert.rejects(lane.withModel(async()=>{throw Error('failure');}),/failure/);assert.deepEqual(runtime.snapshot().used,zero);
});

test('unknown GPU blocks GPU-only work, CPU model remains serialized',async()=>{
  const runtime=new ResourceRuntime({...budget,gpuSlots:0,vramMiB:0});
  await assert.rejects(runtime.run({owner:'gpu',kind:'gpu'},()=>{}),/GPU capacity unavailable/);
  assert.equal(await runtime.run({owner:'cpu-model',kind:'model'},()=>42),42);assert.deepEqual(runtime.snapshot().used,zero);
});

// Use the actual Scheduler module with disposable dependency fixtures. Never
// open the app database, mail accounts, or external sites in this test.
test('scheduler web watch holds lease until close; stop suppresses late receipt and job dispatch',async()=>{
  const {registerHooks}=await import('node:module');
  const entered=deferred(),hold=deferred(),events=[];
  const fixture={watch:[{id:'w',name:'watch',active:true,kind:'web',config:{url:'http://127.0.0.1/',keyword:'match'}}],jobs:[{id:'j',name:'job',active:true,nextRunAt:'2000-01-01'}],
    browser:async()=>{entered.resolve();await hold.promise;return {text:'match'};}};
  const key='zen-stage2-scheduler-fixture';globalThis[key]=fixture;
  const modules={
    './store.js':`const f=globalThis['${key}'];export const listReminders=()=>[],listWatches=()=>f.watch,listScheduledJobs=()=>f.jobs,getSetting=()=>'',setSetting=()=>{},markWatchRun=(id)=>f.marked=id,completeReminder=()=>{},addNotification=()=>{};`,
    './tools/email.js':'export const emailService={listInbox:async()=>[]};',
    './tools/browser.js':`export const browserService={fetchPageText:globalThis['${key}'].browser};`,
    './tools/attachments.js':'export const cleanupAttachments=()=>({skipped:true,deleted:0,freedBytes:0});',
  };
  const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL?.includes('/dist/main/scheduler.js')&&Object.hasOwn(modules,specifier))return {url:'data:text/javascript,'+encodeURIComponent(modules[specifier]),shortCircuit:true};return next(specifier,context);}});
  try{
    const {Scheduler}=await import('../../dist/main/scheduler.js');
    const runtime=new ResourceRuntime(budget),scheduler=new Scheduler({resourceRuntime:runtime,notify:(...args)=>events.push(args),runScheduledJob:async()=>{events.push('job');}});
    scheduler.start();await entered.promise;assert.equal(runtime.snapshot().used.ramMiB,1024);
    const stopped=scheduler.shutdown();assert.equal(runtime.snapshot().used.ramMiB,1024);
    hold.resolve();await stopped;assert.deepEqual(events,[]);assert.equal(fixture.marked,undefined);assert.deepEqual(runtime.snapshot().used,zero);
    fixture.watch=[];const jobHold=deferred(),jobStarted=deferred();
    const next=new Scheduler({resourceRuntime:runtime,notify:()=>{},runScheduledJob:async(_job,signal)=>{jobStarted.resolve(signal);await jobHold.promise;}});
    next.start();const signal=await jobStarted.promise;await next.tick();assert.equal(next.isBusy(),true);
    const closing=next.shutdown();assert.ok(signal.aborted);jobHold.resolve();await closing;assert.equal(next.isBusy(),false);

    // Stop can be initiated by the runtime before the host drains the scheduler.
    const dispatched=deferred(),cleanup=deferred();
    let calls=0;
    const consumer=new Scheduler({resourceRuntime:runtime,notify:()=>{},runScheduledJob:async(_,s)=>{
      calls++;dispatched.resolve(s);await cleanup.promise;
    }});
    try {
      consumer.start();
      const active=await dispatched.promise;
      await runtime.shutdown();
      assert.equal(active.aborted,true);
      assert.equal(consumer.timer,null);
      consumer.start();await consumer.tick();
      assert.equal(calls,1);
      assert.equal(consumer.isBusy(),true);
    } finally {
      cleanup.resolve();await consumer.shutdown();
    }
    assert.equal(consumer.isBusy(),false);
  }finally{hook.deregister();delete globalThis[key];}
});

test('idle-only budget refresh never replaces an active allocator',async()=>{
  const runtime=new ResourceRuntime({...budget,gpuSlots:0,vramMiB:0}),hold=deferred(),entered=deferred();
  const work=runtime.run({owner:'active',kind:'model'},async()=>{entered.resolve();await hold.promise;});await entered.promise;
  assert.equal(runtime.refreshBudget(budget),false);assert.equal(runtime.snapshot().budget.gpuSlots,0);
  hold.resolve();await work;assert.equal(runtime.refreshBudget(budget),true);
  assert.equal(await runtime.run({owner:'gpu',kind:'gpu'},()=>42),42);
  await runtime.shutdown();assert.equal(runtime.refreshBudget(budget),false);
});

test('resumed turn returns to queue tail and low RAM refuses before execution',async()=>{
  const runtime=new ResourceRuntime(budget),lane=new TurnLane(()=>{},runtime),hold=deferred(),entered=deferred(),order=[];
  const first=lane.submit('first',async()=>{entered.resolve();await hold.promise;},()=>{});await entered.promise;
  const b=lane.submit('b',async()=>{order.push('b');},()=>{},'b1');
  const c=lane.submit('c',async()=>{order.push('c');},()=>{});
  assert.ok(lane.setPaused('b','b1',true));assert.ok(lane.setPaused('b','b1',false));
  assert.equal(lane.position('c'),1);assert.equal(lane.position('b'),2);
  await tick();hold.resolve();await Promise.all([first,b,c]);assert.deepEqual(order,['c','b']);
  const low=new TurnLane(()=>{},new ResourceRuntime({...budget,ramMiB:0}));
  assert.equal(await low.submit('x',async()=>assert.fail('impossible work ran'),()=>{}),'full');
  assert.equal(await low.withModel(async()=>assert.fail('impossible triage ran')),null);
  assert.equal(low.depth,0);
});

test('native available RAM caps the admission envelope',()=>{
  const host={parallelism:8,ramBytes:32*2**30,platform:'win32',now:Date.now()};
  assert.equal(resourceBudget({...host,freeRamBytes:3*2**30}).ramMiB,2048);
  assert.equal(resourceBudget({...host,freeRamBytes:512*2**20}).ramMiB,0);
  assert.equal(resourceBudget({...host,freeRamBytes:0}).ramMiB,0);
});

test('runtime shutdown wakes paused turns without a separate lane stop', {timeout:5000}, async()=>{
  const runtime=new ResourceRuntime(budget),lane=new TurnLane(()=>{},runtime),hold=deferred(),entered=deferred();
  const first=lane.submit('first',async()=>{entered.resolve();await hold.promise;},()=>{});await entered.promise;
  const second=lane.submit('paused',async()=>assert.fail('paused work ran'),()=>{});
  assert.ok(lane.setPaused('paused','paused',true));await tick();
  const closing=runtime.shutdown();assert.equal(await second,'cancelled');
  hold.resolve();await first;await closing;assert.equal(lane.depth,0);
  assert.equal(await lane.submit('late',async()=>{},()=>{}),'full');
});

test('runtime shutdown cancels queued mailbox reads and logical jobs', {timeout:5000}, async()=>{
  const runtime=new ResourceRuntime(budget), mail=new ResourceLane(1,20,runtime);
  const hold=deferred(), entered=deferred(), started=deferred();
  const job=mail.submit('job',async signal=>{started.resolve(signal);await hold.promise;});
  const first=mail.read('key',async()=>{entered.resolve();await hold.promise;});
  await entered.promise;
  const second=assert.rejects(mail.read('key',async()=>assert.fail()),{name:'AbortError'});
  const closing=runtime.shutdown();
  assert.ok((await started.promise).aborted);
  await second;
  assert.equal(await mail.submit('late',async()=>assert.fail()),'full');
  hold.resolve();
  await Promise.all([job,first,closing,mail.shutdown()]);
  assert.equal(mail.depth,0);
});
test('budget refresh requested while busy is applied when work drains',async()=>{
  const runtime=new ResourceRuntime({...budget,gpuSlots:0,vramMiB:0}),hold=deferred(),entered=deferred();
  const work=runtime.run({owner:'active',kind:'model'},async()=>{entered.resolve();await hold.promise;});await entered.promise;
  assert.equal(runtime.refreshBudget(budget),false);
  assert.equal(runtime.snapshot().budget.gpuSlots,0);
  hold.resolve();await work;
  assert.equal(runtime.snapshot().budget.gpuSlots,1);
  assert.equal(await runtime.run({owner:'gpu',kind:'gpu'},()=>42),42);
  await runtime.shutdown();
});


for (const shutdown of [false,true]) {
  test('delayed provider cleanup under contention during '+(shutdown?'shutdown':'cancel and recovery'),async()=>{
    const runtime=new ResourceRuntime(budget),cancel=new AbortController(),queued=new AbortController();
    const started=deferred(),stopping=deferred(),release=deferred(),result=deferred();
    const calls=[];
    const active=runtime.run({owner:'provider',kind:'gpu',signal:cancel.signal},()=>
      withProviderCancellation(undefined,async()=>{
        calls.push('stop');stopping.resolve();await release.promise;
      },async()=>{started.resolve();return result.promise;}));
    const cancelled=assert.rejects(active,{name:'AbortError'});
    await started.promise;
    const dropped=assert.rejects(runtime.run({owner:'drop',kind:'model',signal:queued.signal},
      ()=>calls.push('replayed')),{name:'AbortError'});
    const next=runtime.run({owner:'next',kind:'model'},()=>calls.push('next'));
    const done=shutdown?assert.rejects(next,{name:'AbortError'}):next;
    queued.abort();await dropped;
    let drained=false;
    const closing=shutdown?runtime.shutdown().then(()=>{drained=true;}):undefined;
    if(!shutdown)cancel.abort();
    await stopping.promise;result.resolve('late');await tick();
    try {
      assert.equal(drained,false);
      assert.equal(runtime.snapshot().used.modelSlots,1);
      assert.equal(runtime.snapshot().used.gpuSlots,1);
      assert.equal(runtime.snapshot().queued,shutdown?0:1);
      if(!shutdown)assert.equal(await runtime.run({owner:'mail',kind:'io'},()=>42),42);
      assert.deepEqual(calls,['stop']);
    } finally {
      release.resolve();await Promise.all([cancelled,done,closing]);
    }
    assert.deepEqual(calls,shutdown?['stop']:['stop','next']);
    assert.equal(drained,shutdown);
    assert.deepEqual(runtime.snapshot().used,zero);
    assert.equal(runtime.snapshot().queued,0);
    if(!shutdown)assert.equal(await runtime.run({owner:'provider',kind:'gpu'},()=>7),7);
  });
}
