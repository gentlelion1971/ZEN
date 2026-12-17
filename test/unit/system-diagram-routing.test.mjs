import test from 'node:test';
import assert from 'node:assert/strict';
import {semanticPlan} from '../../dist/main/semantic-planner.js';
import {ActionEvidence} from '../../dist/main/action-evidence.js';
const signal=new AbortController().signal;
const reply=value=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(value)}}));

// Owner Windows 2026-12-17: local disk/RAM diagram routed Web, gate failed
// "No successful call for: site search" despite computer_inventory success.
test('local system diagram never demands site search',async()=>{
  const old=globalThis.fetch;
  try{
    for(const text of [
      'draw diagram to show my disks usage status and ram status',
      'chart my disk usage and memory',
      'show a diagram of my CPU and RAM status',
    ]){
      // Even when the planner model wrongly declares web + search.
      globalThis.fetch=async()=>reply({intent:'action',kind:'web',effort:'normal',contextScope:'recent',requiredEffects:['navigate','search']});
      const p=await semanticPlan('http://localhost','mock',text,'','recent',signal);
      assert.equal(p.kind,'computer',text);
      assert.ok(!p.requiredEffects?.includes('search'),text);
      assert.ok(!p.requiredEffects?.includes('navigate'),text);
    }
  }finally{globalThis.fetch=old;}
});

test('named-site shopping still demands search',async()=>{
  const old=globalThis.fetch;
  try{
    globalThis.fetch=async()=>reply({intent:'action',kind:'web',effort:'normal',contextScope:'standalone',requiredEffects:['navigate','search']});
    const p=await semanticPlan('http://localhost','mock','shop boy shoes size 7 on walmart.com','','',signal);
    assert.equal(p.kind,'web');
    assert.deepEqual(p.requiredEffects,['navigate','search']);
  }finally{globalThis.fetch=old;}
});

test('gate passes local inventory success with no required effects',()=>{
  const evidence=new ActionEvidence([]);
  evidence.record('computer_inventory',{ok:true,data:{disks:[]}});
  evidence.record('computer_inventory',{ok:true,data:{totalRAM:1}});
  assert.equal(evidence.issue(false),undefined);
});
