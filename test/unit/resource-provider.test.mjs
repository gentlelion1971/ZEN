import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { terminateOwnedChild, withProviderCancellation } from '../../dist/main/resource-provider.js';
import { ResourceRuntime } from '../../dist/main/resource-runtime.js';

const budget={cpuSlots:2,ramMiB:4096,gpuSlots:1,vramMiB:8192,modelSlots:1};
test('real owned child cancellation retains lease until close', {timeout:15000}, async t=>{
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
  const closed=once(child,'close');
  t.after(async()=>{child.kill('SIGKILL');await closed;});
  await once(child,'spawn');
  const runtime=new ResourceRuntime(budget),controller=new AbortController();
  let entered,observedClose=false;
  const ready=new Promise(r=>{entered=r;});
  child.once('close',()=>{observedClose=true;});
  const work=runtime.run({owner:'child',kind:'model',signal:controller.signal},signal=>
    withProviderCancellation(signal,()=>terminateOwnedChild(child),async()=>{entered();await closed;return 1;}));
  const rejected=assert.rejects(work,{name:'AbortError'});
  await ready;
  controller.abort();
  assert.equal(runtime.snapshot().used.modelSlots,1);
  const io=await runtime.run({owner:'io',kind:'io'},()=>42);
  assert.equal(io,42);
  const next=runtime.run({owner:'next',kind:'model'},()=>{assert.ok(observedClose);return 2;});
  await rejected;
  assert.equal(await next,2);
  await runtime.shutdown();
  assert.equal(runtime.snapshot().active,0);
});
test('pre-aborted provider never starts',async()=>{
  const controller=new AbortController();controller.abort();
  await assert.rejects(withProviderCancellation(controller.signal,async()=>assert.fail('stop'),async()=>assert.fail('run')),{name:'AbortError'});
});
test('provider result cannot outrun cancellation cleanup',async()=>{
  const controller=new AbortController();
  let release;
  const cleanup=new Promise(r=>{release=r;});
  let settled=false;
  const work=withProviderCancellation(controller.signal,()=>cleanup,async()=>{controller.abort();return 42;});
  const rejected=assert.rejects(work,{name:'AbortError'}).then(()=>{settled=true;});
  await new Promise(r=>setImmediate(r));
  assert.equal(settled,false);
  release();await rejected;
});

test('shutdown reaches an implicit provider and waits for cleanup', {timeout:5000}, async()=>{
  const runtime=new ResourceRuntime(budget);
  const ready=Promise.withResolvers(), cleanup=Promise.withResolvers(), result=Promise.withResolvers();
  const work=runtime.run({owner:'voice',kind:'cpu-media'},()=>
    withProviderCancellation(undefined,()=>{result.resolve();return cleanup.promise;},()=>{ready.resolve();return result.promise;}));
  const rejected=assert.rejects(work,{name:'AbortError'});
  await ready.promise;
  const closing=runtime.shutdown();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(runtime.snapshot().active,1);
  cleanup.resolve();
  await Promise.all([closing,rejected]);
  assert.equal(runtime.snapshot().active,0);
});
test('terminateOwnedChild resolves for an already-closed child', {timeout:5000}, async()=>{
  const child=spawn(process.execPath,['-e',''],{stdio:'ignore',windowsHide:true});
  await once(child,'close');
  await terminateOwnedChild(child);
});
test('synchronous stop failure does not release before cleanup settles or mask abort', {timeout:5000}, async()=>{
  const controller=new AbortController();
  const work=withProviderCancellation(controller.signal,()=>{throw Error('stop failed');},async()=>{
    controller.abort();
    await new Promise(r=>setImmediate(r));
    return 42;
  });
  await assert.rejects(work,{name:'AbortError'});
});
