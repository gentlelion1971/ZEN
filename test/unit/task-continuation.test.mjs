import test from 'node:test';
import assert from 'node:assert/strict';
import {semanticPlan,planWithRecovery} from '../../dist/main/semantic-planner.js';
import {UnrequestedBrowser} from '../../dist/main/browser-launch.js';
const signal=new AbortController().signal;
const reply=value=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(value)}}));

// Owner Windows 2026-12-17 exact sequence: disk/RAM diagram failed, model
// offered "1. Check your actual disk usage and memory (RAM) usage from your
// computer? 2. Draw a chart showing those metrics?", user answered yes with
// the offer restated, then "No tool succeeded"; repeating it got a canned
// deterministic "I didn't open anything... include its full URL" with the
// chat model never called and zero tools.
const history=[
  {id:'1',role:'user',content:'draw diagram to show my disks usage status and ram status',attachments:[]},
  {id:'2',role:'assistant',content:'Would you like me to: 1. Check your actual disk usage and memory (RAM) usage from your computer? 2. Draw a chart showing those metrics?',attachments:[]},
];
const adjacent=history.map(m=>({role:m.role,content:m.content}));

test('affirmative continuation inherits pending local task, never canned browser refusal',async()=>{
  const old=globalThis.fetch; const systems=[];
  try{
    let call=0;
    globalThis.fetch=async(_url,init)=>{
      systems.push(JSON.parse(init.body).messages[0].content);
      call++;
      // Planner misreads the continuation as a small browser launch...
      if(call===1)return reply({intent:'action',kind:'computer',effort:'small',contextScope:'standalone',requiredEffects:['launch']});
      // ...and the browser decision invents a visit the user never asked for.
      return reply({operation:'visit',site:'example.com',application:'Microsoft Edge'});
    };
    const p=await semanticPlan('http://localhost','mock',
      'yes. Check your actual disk usage and memory (RAM) usage from your computer? Draw a chart showing those metrics?',
      '','',signal,'',undefined,undefined,history,'',adjacent);
    // Degrades to a model-driven agent-loop computer action with task
    // context: the model then searches the capability registry and uses
    // computer_inventory + chart. No search effect, no native browser.
    assert.equal(p.kind,'computer');
    assert.equal(p.intent,'action');
    assert.equal(p.contextScope,'task');
    assert.equal(p.continuation,true);
    assert.deepEqual(p.requiredEffects,[]);
    assert.equal(p.nativeAction,undefined);
    assert.match(systems[0],/affirmative or continuation reply/i);
    assert.match(systems[0],/inherits that pending task/i);
  }finally{globalThis.fetch=old;}
});

test('repeated restated task also stays an actionable computer turn',async()=>{
  const old=globalThis.fetch;
  try{
    let call=0;
    globalThis.fetch=async()=>{
      call++;
      if(call===1)return reply({intent:'action',kind:'web',effort:'small',contextScope:'recent',requiredEffects:['navigate']});
      return reply({operation:'visit',site:'disk-usage.example',application:''});
    };
    const p=await semanticPlan('http://localhost','mock',
      'Check your actual disk usage and memory (RAM) usage and draw a chart showing that',
      '','',signal,'',undefined,undefined,history,'',adjacent);
    assert.equal(p.kind,'computer');
    assert.equal(p.continuation,true);
    assert.ok(!p.requiredEffects?.includes('search'));
    assert.ok(!p.requiredEffects?.includes('navigate'));
  }finally{globalThis.fetch=old;}
});

test('planWithRecovery retries unrequested-browser proposal with corrective feedback',async()=>{
  const feedbacks=[]; let n=0;
  const p=await planWithRecovery(['mock'],async(_tag,feedback)=>{
    feedbacks.push(feedback);
    if(++n===1)throw new UnrequestedBrowser();
    return {kind:'computer',intent:'action',effort:'normal',contextScope:'task',continuation:true,requiredEffects:[]};
  },signal,()=>{});
  assert.equal(p.kind,'computer');
  assert.equal(n,2);
  assert.match(feedbacks[1],/affirmative continuation inherits the pending offered task/);
  assert.match(feedbacks[1],/capability registry/);
  assert.doesNotMatch(feedbacks[1],/include its full URL/);
});
