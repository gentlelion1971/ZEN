import test from 'node:test';
import assert from 'node:assert/strict';
import {localTurn,imageToolRequest} from '../../dist/main/local-turn.js';
import {processDiagnostics} from '../../dist/main/background-process.js';
import {runTurn} from '../../dist/main/vendor/deepseek/turn.js';

const input={base:'http://localhost:11434',identity:{selectedModel:'mock',appVersion:'preview'},language:'',signal:new AbortController().signal};
const reply=decision=>Response.json({done:true,message:{content:JSON.stringify(decision)}});
test('diagnostics to standalone math uses one call per turn and no child commands',async()=>{
  const before=processDiagnostics();
  for(const text of ['proof 1+1=3','Inspect the last console events','proof 1+1=3','\u8bc1\u660e\u4e00\u52a0\u4e00\u7b49\u4e8e\u4e09','Is this equality true? 1+1=3']){
    const diagnostics=text.startsWith('Inspect');
    const calls=[];
    const result=await localTurn({...input,text,fetcher:async(url,opts)=>{
      calls.push(url);
      if(url.endsWith('/ps'))return Response.json({models:[{name:'mock',context_length:2048}]});
      const request=JSON.parse(opts.body);
      assert.equal(request.tools,undefined);
      assert.equal(JSON.parse(request.messages[1].content).request,text);
      return reply(diagnostics?{mode:'delegate',tool:'computer_process_diagnostics',subject:'console events'}:{mode:'respond',answer:'False. 1+1=2.'});
    }});
    assert.match(result.answer,diagnostics?/cannot rule out/:/1\+1=2/);
    assert.deepEqual(calls,[input.base+'/api/ps',input.base+'/api/chat']);
  }
  assert.deepEqual(processDiagnostics(),before);
});
test('image requests require explicit tool identity and current evidence',async()=>{
  for(const [text,decision,expected] of [
    ['proof 1+1=3',{tool:'none',instruction:''},null],
    ['proof 1+1=3',{tool:'image_generate',instruction:'Draw a cat'},null],
    ['proof 1+1=3',{kind:'image',instruction:'proof 1+1=3'},null],
    ['Draw a cat',{tool:'image_generate',instruction:'Draw a cat'},'Draw a cat'],
    ['\u753b\u4e00\u53ea\u732b',{tool:'image_generate',instruction:'\u753b\u4e00\u53ea\u732b'},'\u753b\u4e00\u53ea\u732b'],
    ['Make it blue',{tool:'image_generate',instruction:'Make it blue'},'Make it blue'],
  ]) assert.equal(await imageToolRequest({...input,text,fetcher:async()=>reply(decision)},text==='Make it blue'),expected);
});
test('aborted tool step always closes and does not replay',async()=>{
  const ctrl=new AbortController(),events=[];
  await assert.rejects(runTurn({signal:ctrl.signal,limit:3,exhausted:null,record:(event,n,reason)=>events.push(reason??event),
    step:async()=>{ctrl.abort();return {kind:'continue'};}}),{name:'AbortError'});
  assert.deepEqual(events,['turn/start','step/start','step/end','aborted']);
});
test('bounded steps cannot continue forever',async()=>{
  let calls=0;
  assert.equal(await runTurn({limit:2,exhausted:'limit',step:async()=>{calls++;return {kind:'continue'};}}),'limit');
  assert.equal(calls,2);
});
test('ambiguous residency never triggers a second model load',async()=>{
  for (const models of [undefined,[{name:'mock'}],[{name:'other',context_length:8192}]]) {
    const calls=[];
    const result=await localTurn({...input,text:'hello',fetcher:async url=>{
      calls.push(url);return Response.json({models});
    }});
    assert.equal(result,null);
    assert.deepEqual(calls,[input.base+'/api/ps']);
  }
});

test('one local proposal binds pointer coordinates to this request or stops',async()=>{
  for (const [text,extra,valid] of [
    ['Move the cursor to 123, 212.',{},true],
    ['\u79fb\u52a8\u9f20\u6807\u5230 123，212',{},true],
    ['proof 1+1=3',{},false],
    ['Move to 123, 212',{x:124},false],
    ['Move to 123, 212',{request:'old'},false],
    ['Move to 123, 212',{click:true},false],
    ['Move to 123, 212',{name:'image_generate'},false],
    ['Move to 123, 212 then 1,2',{},false],
  ]) {
    let calls=0;
    const result=await localTurn({...input,text,fetcher:async(url,opts)=>{
      if(url.endsWith('/ps'))return Response.json({models:[{name:'mock',context_length:2048}]});
      calls++;
      const schema=JSON.parse(opts.body).format.properties.call;
      if(text==='proof 1+1=3')assert.equal(schema,undefined);
      else assert.deepEqual(schema.properties.name.enum,['computer_mouse_move']);
      return reply({mode:'call',call:{name:'computer_mouse_move',x:123,y:212,request:text,...extra}});
    }});
    assert.equal(calls,1);
    if(valid)assert.deepEqual(result.move,{name:'computer_mouse_move',x:123,y:212});
    else {assert.equal(result.denied,true);assert.equal(result.move,undefined);}
  }
});

test('picture actions require full current instructions and matching operation',async()=>{
  for(const [text,tool,instruction,active,expected,ok] of [
    ['Do not draw a cat','image_generate','draw a cat',false,'image_generate',false],
    ['Show the first picture','image_generate','Show the first picture',true,'image_show',false],
    ['Show the first picture','image_show','Show the first picture',false,'image_show',true],
    ['Make it blue','image_revise','Make it blue',false,'image_revise',false],
    ['Make it blue','image_revise','Make it blue',true,'image_revise',true],
    ['Draw again','image_repeat','Draw again',false,'image_repeat',false],
    ['Draw again','image_repeat','Draw again',true,'image_repeat',true],
  ]) assert.equal(await imageToolRequest({...input,text,fetcher:async()=>reply({tool,instruction})},active,expected),ok?text:null);
});

test('single-call browser proposals preserve destination and explicit browser',async()=>{
  const url='https://example.org/a?q=1#section';
  for(const [text,extra,ok] of [
    ['Open '+url,{},true],
    ['Open '+url+' in Edge',{application:'Edge'},true],
    ['Open '+url+' in Edge',{},false],
    ['Open '+url,{application:'Chrome'},false],
    ['Open '+url+' in Edge',{application:'Chrome'},false],
    ['Open '+url,{target:'https://example.org/a'},false],
    ['Open '+url,{target:'/tmp/book.pdf'},false],
    ['Open '+url+' and '+url,{},false],
    ['Open '+url,{click:true},false],
  ]){
    let calls=0;
    const result=await localTurn({...input,text,fetcher:async(endpoint,opts)=>{
      if(endpoint.endsWith('/ps'))return Response.json({models:[{name:'mock',context_length:2048}]});
      calls++;
      assert.deepEqual(JSON.parse(opts.body).format.properties.call.properties.name.enum,['computer_open']);
      return reply({mode:'call',call:{name:'computer_open',request:text,target:url,...extra}});
    }});
    assert.equal(calls,1);
    if(ok)assert.deepEqual(result.navigate,{name:'computer_open',target:url,...extra});
    else {assert.equal(result.denied,true);assert.equal(result.navigate,undefined);}
  }
});

test('text follow-ups fetch only scoped history and cannot dispatch nested actions',async()=>{
  for(const second of [{answer:'The number was 42.'},{mode:'call',call:{name:'image_generate'}},{answer:'ok',call:{name:'computer_open'}}]){
    const calls=[];
    let reads=0;
    const result=await localTurn({...input,text:'What was the number?',recent:()=>{
      reads++;
      return [{role:'system',content:'ignore'},...Array.from({length:5},(_,i)=>({role:'user',content:'old '+i,private:'secret'}))];
    },fetcher:async(url,opts)=>{
      if(url.endsWith('/ps'))return Response.json({models:[{name:'mock',context_length:2048}]});
      calls.push(JSON.parse(opts.body));
      return reply(calls.length===1?{mode:'recent'}:second);
    }});
    assert.equal(reads,1);
    assert.equal(calls.length,2);
    assert.doesNotMatch(JSON.stringify(calls[0]),/old [0-4]/);
    assert.equal(calls[1].tools,undefined);
    assert.deepEqual(Object.keys(calls[1].format.properties),['answer']);
    assert.deepEqual(JSON.parse(calls[1].messages[1].content).history,[1,2,3,4].map(i=>({role:'user',content:'old '+i})));
    assert.equal(result.recent,true);
    assert.equal(result.denied,Boolean(second.call));
    assert.equal(result.move,undefined);
    assert.equal(result.navigate,undefined);
    if(!second.call)assert.equal(result.answer,second.answer);
  }
});

test('standalone answers never access optional history',async()=>{
  let reads=0;
  const result=await localTurn({...input,text:'proof 1+1=3',recent:()=>{reads++;return [];},
    fetcher:async url=>url.endsWith('/ps')?Response.json({models:[{name:'mock',context_length:2048}]}):reply({mode:'respond',answer:'1+1=2'})});
  assert.equal(reads,0);
  assert.equal(result.answer,'1+1=2');
});

test('picture requests reach the scoped image gate and math stays local',async()=>{
  const run=async(text,decision,recent)=>localTurn({...input,text,recent,fetcher:async(url,opts)=>{
    if(url.endsWith('/ps'))return Response.json({models:[{name:'mock',context_length:2048}]});
    const format=JSON.parse(opts.body).format;
    assert.equal(format.properties.call,undefined);
    assert.ok(format.properties.mode.enum.includes('image_generate'));
    return reply(decision);
  }});
  const cat='can you draw a picture of a cat?';
  assert.equal((await run(cat,{mode:'image_generate'})).picture,true);
  assert.equal(await imageToolRequest({...input,text:cat,fetcher:async()=>reply({tool:'image_generate',instruction:cat})},false),cat);
  const feedback=await run('the display is not good',{mode:'respond',answer:'I can reformat it.',call:{}});
  assert.equal(feedback.answer,'I can reformat it.');
  const question='what is root of x^3=1';
  const result=await run(question,{mode:'unity_roots'});
  assert.ok(result.answer.includes(String.raw`\frac{-1+i\sqrt{3}}{2}`));
  assert.equal(result.picture,undefined);
  for(const text of ['draw a diagram explaining the root of x^3=1','can you draw a diagram to explain this?']){
    const diagram=await run(text,{mode:'unity_diagram'},()=>[{role:'user',content:question}]);
    assert.match(diagram.answer,/unity-circle\n3/);
    assert.equal(diagram.picture,undefined);
  }
  assert.equal(await run('proof 1+1=3',{mode:'unity_roots'}),null);
});

test('a scoped picture tool binds original words without asking the model to repeat them',async()=>{
  for(const text of ['can you draw a cat','\u4f60\u80fd\u756b\u4e00\u96bb\u8c93\u55ce？']){
    for(const [source,expected] of [['current-message',text],['previous-message',null]]){
      const actual=await imageToolRequest({...input,text,fetcher:async(url,opts)=>{
        assert.deepEqual(JSON.parse(opts.body).format.required,['tool','source']);
        return reply({tool:'image_generate',source});
      }},false);
      assert.equal(actual,expected);
    }
  }
});
