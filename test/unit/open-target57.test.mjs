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

import { browserCommand, launchBrowser } from '../../dist/main/browser-launch.js';
const edge = { name: 'msedge', kind: 'exe', target: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' };
const chrome = { name: 'Google Chrome', kind: 'exe', target: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' };
const url = 'http://www.wenxuecity.com';
const request = 'Navigate to ' + url + ' in Edge';

test('planner preserves both the named browser and exact navigation target', async () => {
  const old = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({done:true, message:{content:JSON.stringify({
      intent:'action',kind:'web',effort:'small',contextScope:'standalone',
      nativeAction:{name:'computer_launch_app',application:'Microsoft Edge',target:url},
    })}});
    const result = await semanticPlan('http://localhost','mock',request,'','',new AbortController().signal);
    assert.deepEqual(result.nativeAction, {name:'computer_open', application:'Microsoft Edge', target:url});
    assert.deepEqual(browserCommand(result.nativeAction.application, [chrome, edge], result.nativeAction.target),
      {application:'Microsoft Edge',file:edge.target,args:[url],direct:true});
  } finally { globalThis.fetch = old; }
});

test('native action rejects dropped destination, changed URL, and browser substitution', () => {
  for (const a of [
    {name:'computer_open',target:url},
    {name:'computer_open',target:url,application:'Chrome'},
    {name:'computer_open',target:url,application:'default-browser'},
    {name:'computer_launch_app',application:'Edge'},
    {name:'computer_open',target:'https://example.com',application:'Edge'},
  ]) assert.throws(() => parseNativeAction(a, request));
  assert.throws(() => parseNativeAction({name:'computer_launch_app',application:'Chrome'}, 'Open Edge'));
  assert.throws(() => parseNativeAction({name:'computer_open',target:'file:///tmp/sample',application:'Edge'}));
});

test('a missing or ambiguous browser never falls back to another app', () => {
  assert.throws(() => browserCommand('Edge', [chrome], url), /unavailable/);
  assert.throws(() => browserCommand('Edge', [edge, {...edge,target:'D:\\Apps\\msedge.exe'}], url), /ambiguous/);
  assert.throws(() => browserCommand('Word', [edge], url), /Unsupported/);
  assert.throws(() => browserCommand('Edge', [edge], 'https://me:pw@example.com'), /Credentials/);
  assert.throws(() => browserCommand('Edge', [edge], '--profile-directory=another'));
});

test('native launchers preserve query and fragment as a single argument', () => {
  const target = 'https://example.org/page?name=A%20B&lang=en#details';
  const mac = {name:'Microsoft Edge',kind:'macApp',target:'/Applications/Microsoft Edge.app'};
  const linux = {name:'Microsoft Edge',kind:'desktop',target:'/usr/share/applications/microsoft-edge.desktop',acceptsUrls:true};
  assert.deepEqual(browserCommand('Edge', [mac], target).args, ['-a',mac.target,target]);
  assert.deepEqual(browserCommand('Edge', [linux], target).args, ['launch',linux.target,target]);
  assert.deepEqual(browserCommand('Edge', [edge], target).args, [target]);
  assert.throws(() => browserCommand('Edge', [{...linux,acceptsUrls:false}], target));
  assert.deepEqual(browserCommand('Edge', [edge]).args, []);
  assert.deepEqual(browserCommand('Edge', [edge, {...edge, name:'Microsoft Edge'}], target).args, [target]);
});

test('cancelled navigation does not start a browser', async () => {
  await assert.rejects(launchBrowser('Edge', [edge], url, AbortSignal.abort()), {name:'AbortError'});
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
test('Linux GIO delivers one exact URL to the selected desktop entry', {
  skip: process.platform !== 'linux' || !fs.existsSync('/usr/bin/gio'),
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-browser-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const entry = path.join(dir, 'probe.desktop');
  const probe = path.join(dir, 'probe.cjs');
  const output = path.join(dir, 'received.json');
  fs.writeFileSync(probe, `require('node:fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)))`);
  fs.writeFileSync(entry, [
    '[Desktop Entry]', 'Type=Application', 'Name=Microsoft Edge',
    `Exec="${process.execPath}" "${probe}" %U`, 'MimeType=x-scheme-handler/https;', '',
  ].join('\n'));
  const target = 'https://example.org/page?name=A%20B&lang=en#details';
  const result = await launchBrowser('Edge', [{kind:'desktop',target:entry,name:'Microsoft Edge',acceptsUrls:true}], target);
  assert.equal(result.data.navigationVerified, false);
  for (let i = 0; i < 100 && !fs.existsSync(output); i++) await delay(50);
  assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), [target]);
});
