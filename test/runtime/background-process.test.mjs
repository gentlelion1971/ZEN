import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { backgroundOptions, spawn, spawnSync, execFile, processDiagnostics, setProcessDiagnosticsSink } from '../../src/main/background-process.ts';
import { createBoundedLineFramer } from '../../src/main/vendor/openclaw/bounded-line-framer.ts';

test('silent by default without overriding explicitly visible processes',()=>{
  assert.deepEqual(backgroundOptions(),{windowsHide:true});
  assert.deepEqual(backgroundOptions({windowsHide:false,timeout:10}),{windowsHide:false,timeout:10});
});
test('spawn preserves actual stdout and records metadata only',async()=>{
  const c=spawn(process.execPath,['-e','console.log("private-argument")']);
  let out=''; c.stdout.on('data',x=>out+=x);
  assert.deepEqual(await once(c,'close'),[0,null]);
  assert.equal(out.trim(),'private-argument');
  assert.ok(processDiagnostics().some(e=>e.event==='exit'&&e.pid===c.pid&&e.code===0));
  assert.ok(!JSON.stringify(processDiagnostics()).includes('private-argument'));
});
test('spawnSync preserves encoding, exit status and timeout',()=>{
  const result=spawnSync(process.execPath,['-e','process.stdout.write("ok");process.exitCode=7'],{encoding:'utf8'});
  assert.equal(result.stdout,'ok');assert.equal(result.status,7);
  const timed=spawnSync(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:50});
  assert.equal(timed.error.code,'ETIMEDOUT');
});
test('execFile preserves callback and custom promisify result',async()=>{
  const out=await new Promise((resolve,reject)=>execFile(process.execPath,['-e','console.log("callback")'],(e,s)=>e?reject(e):resolve(s)));
  assert.equal(out.trim(),'callback');
  const p=promisify(execFile)(process.execPath,['-e','console.log("promise");console.error("stderr")']);
  assert.ok(p.child); const r=await p; assert.equal(r.stdout.trim(),'promise'); assert.equal(r.stderr.trim(),'stderr');
});
test('execFile preserves original errors and abort behavior',async()=>{
  await assert.rejects(promisify(execFile)('zen-test-program-not-installed-5821',[]),e=>e.code==='ENOENT');
  const ac=new AbortController(); const p=promisify(execFile)(process.execPath,['-e','setInterval(()=>{},1000)'],{signal:ac.signal});ac.abort();await assert.rejects(p,e=>e.name==='AbortError');
});
test('OpenClaw framer preserves split UTF-8 and rejects oversize lines',()=>{
  const f=createBoundedLineFramer(12,'too large');const b=Buffer.from('\u4f60\u597d\nnext\n');
  assert.equal([...f.push(b.subarray(0,2))].length,0);
  assert.deepEqual([...f.push(b.subarray(2))].map(x=>x.toString()),['\u4f60\u597d','next']);
  assert.throws(()=>[...f.push(Buffer.alloc(13,65))],/too large/);f.clear();assert.equal(f.pendingByteLength,0);
});

test('process diagnostic sink records actual timestamps and hidden launch policy',async()=>{
  const events=[];setProcessDiagnosticsSink(e=>events.push(e));
  try {
    const c=spawn(process.execPath,['-e','console.log("not recorded")']);c.stdout.resume();
    await once(c,'close');
    const started=events.find(e=>e.event==='start'&&e.pid===c.pid);
    assert.equal(started.windowsHide,true);assert.ok(started.at>0);
    assert.ok(!JSON.stringify(events).includes('not recorded'));
  }finally{setProcessDiagnosticsSink();}
});
