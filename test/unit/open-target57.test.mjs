import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyOpenTarget,applicationLabel,dispatchOpenTarget} from '../../dist/main/open-target.js';
import {parseNativeAction} from '../../dist/main/native-action.js';
import {semanticPlan,planWithRecovery} from '../../dist/main/semantic-planner.js';
import {selectApplication} from '../../dist/main/application-registry.js';
test('application labels never become relative filesystem paths',()=>{
 for(const name of ['web-browser','Microsoft Word','Word','IntelliJ IDEA','Paint.NET','Software']){
  assert.deepEqual(classifyOpenTarget(name),{kind:'application',value:name});
  assert.deepEqual(parseNativeAction({name:'computer_open',target:name}),{name:'computer_launch_app',application:name});
 }
});
test('explicit file paths and web addresses remain on their proper routes on all platforms',()=>{
 for(const p of ['D:\\Documents\\notes.docx','/home/me/notes','/Applications/Foo.app','./notes.txt','notes.pdf','\\\\server\\share\\doc.pdf']){
  assert.deepEqual(classifyOpenTarget(p),{kind:'document',value:p});
  assert.deepEqual(parseNativeAction({name:'computer_open',target:p}),{name:'computer_open',target:p});
 }
 assert.deepEqual(classifyOpenTarget('https://www.example.com/'),{kind:'website',value:'https://www.example.com/'});
});
test('placeholder application target fails before any execution',()=>{
 for(const field of [{name:'computer_open',target:'application'},{name:'computer_launch_app',application:'application'}])assert.throws(()=>parseNativeAction(field),/Missing specific application name/);
});
test('invalid application path, arbitrary scheme, credentials and control characters are not launch labels',()=>{
 for(const label of ['D:\\bad.exe','/tmp/run','some:thing','app\nnext'])assert.throws(()=>applicationLabel(label));
 assert.throws(()=>classifyOpenTarget('https://user:pass@example.com'),/Credentials/);
 assert.throws(()=>classifyOpenTarget('mailto:abc@example.com'));
});
test('recovery gives the same planner the missing name error and current request',async()=>{
 const old=globalThis.fetch;let calls=0;const reports=[];
 try{globalThis.fetch=async(_url,opts)=>{const req=JSON.parse(opts.body);const input=JSON.parse(req.messages[1].content);calls++;assert.match(input.latestRequest,/Word application/);assert.equal(req.think,false);if(calls===2)assert.match(input.feedback,/Missing specific application name/);return new Response(JSON.stringify({done:true,message:{content:JSON.stringify({intent:'action',kind:'computer',effort:'small',contextScope:'standalone',nativeAction:calls===1?{name:'computer_open',target:'application'}:{name:'computer_launch_app',application:'Microsoft Word'}})}}));};
 const signal=new AbortController().signal;
 const result=await planWithRecovery(['mock'],(model,feedback)=>semanticPlan('http://localhost',model,'can open the Word application','','',signal,feedback),signal,msg=>reports.push(msg));
 assert.equal(calls,2);assert.deepEqual(result.nativeAction,{name:'computer_launch_app',application:'Microsoft Word'});assert.match(reports.join('\n'),/Missing specific application name/);
 }finally{globalThis.fetch=old;}
});
test('browser wrong-tool response is normalized in one planner call without a URL',async()=>{
 const old=globalThis.fetch;let calls=0;try{globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify({done:true,message:{content:JSON.stringify({intent:'action',kind:'computer',effort:'small',contextScope:'standalone',nativeAction:{name:'computer_open',target:'web-browser'}})}}));};const result=await semanticPlan('http://localhost','mock','can open a web browser','','',new AbortController().signal);assert.equal(calls,1);assert.deepEqual(result.nativeAction,{name:'computer_launch_app',application:'web-browser'});}finally{globalThis.fetch=old;}
});
test('application discovery continues to reject unknown and ambiguous installed names',()=>{const apps=[{name:'Microsoft Word',target:'word',kind:'appId'},{name:'Microsoft Excel',target:'excel',kind:'appId'}];assert.equal(selectApplication('Word',apps)?.target,'word');assert.equal(selectApplication('Microsoft',apps),undefined);assert.equal(selectApplication('uninstalled application',apps),undefined);});

test('shared open dispatcher only calls the appropriate OS adapter',async()=>{
 const calls=[];
 const adapters=Object.fromEntries(['application','document','website'].map(kind=>[kind,async value=>{calls.push([kind,value]);return {ok:true};}]));
 for(const [target,kind] of [['web-browser','application'],['Word','application'],['C:\\Users\\me\\notes.docx','document'],['https://example.org/','website']]){
  assert.deepEqual(await dispatchOpenTarget(target,adapters),{ok:true});assert.deepEqual(calls.pop(),[kind,target]);
 }
 await assert.rejects(dispatchOpenTarget('application',adapters),/Missing specific/);
 await assert.rejects(dispatchOpenTarget('file:///tmp/app',adapters),/Unsupported/);
 assert.equal(calls.length,0);
});
