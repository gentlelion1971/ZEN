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
