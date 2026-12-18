import test from 'node:test';
import assert from 'node:assert/strict';
import {createDesktopAdapter,validateText} from '../../dist/main/desktop-adapter.js';
import {chooseGuiDevice,releaseApprovedOllama,uvAssetName} from '../../dist/main/gui-runtime.js';
import {executeVisualWorkflow,validateVisualTargets} from '../../dist/main/visual-workflow.js';
import {officeKind,validateOfficeEdit} from '../../dist/main/office-adapter.js';
import {groundGui} from '../../dist/main/gui-grounding.js';
import fs from 'node:fs';
const G=1024**3;
test('Linux native keyboard uses argv and real active window, never a shell',async()=>{const calls=[];const adapter=createDesktopAdapter('linux',async(p,a)=>{calls.push([p,a]);return a[0]==='getactivewindow'?'123':a[0]==='getwindowpid'?'999999':'';});await adapter.type('123','literal ; $(echo hello)');assert.deepEqual(calls,[['xdotool',['getactivewindow']],['xdotool',['getwindowpid','123']],['xdotool',['getactivewindow']],['xdotool',['type','--clearmodifiers','--','literal ; $(']],['xdotool',['getactivewindow']],['xdotool',['type','--clearmodifiers','--','echo hello)']],['xdotool',['getactivewindow']]]);});
test('Linux keyboard refuses a changed foreground window',async()=>{const adapter=createDesktopAdapter('linux',async()=> '999');await assert.rejects(adapter.key('123','Enter'),/foreground/);});
test('Windows Unicode keyboard sends data via native API, not SendKeys syntax',async()=>{let script;const a=createDesktopAdapter('win32',async(p,args)=>{assert.equal(p,'powershell.exe');script=Buffer.from(args.at(-1),'base64').toString('utf16le');return '';});await a.type('123','\u4e2d\u6587 + %');assert.match(script,/TypeUnicode/);assert.match(script,/SendInput/);assert.match(script,new RegExp(Buffer.from('\u4e2d\u6587 + %').toString('base64').replace(/[+]/g,'\\+')));assert.match(script,/Target is not foreground/);});
test('macOS keyboard uses AppleScript native accessibility with separate arguments',async()=>{let actual;const a=createDesktopAdapter('darwin',async(p,args)=>{actual=[p,args];return '';});await a.type('567','hello " world');assert.equal(actual[0],'osascript');assert.deepEqual(actual[1].slice(-2),['567','hello " world']);assert.match(actual[1][1],/frontmost/);});
test('desktop identifiers, text and keys reject injected expressions or control characters',async()=>{assert.throws(()=>validateText('x\nEnter'));assert.throws(()=>validateText(''));const a=createDesktopAdapter('linux',async()=>{throw Error('must not run')});await assert.rejects(a.focus('1; bad'),/Invalid window/);await assert.rejects(a.key('1','Ctrl+Alt+Delete'),/Unsupported key/);});
test('Linux native window list preserves actual window IDs',async()=>{const a=createDesktopAdapter('linux',async()=> '0x01200000  0  444 host Some window');assert.deepEqual(await a.windows(),[{id:String(0x01200000),pid:444,title:'Some window'}]);});
test('GUI resource selection respects free memory and optional quantization/MPS',()=>{assert.equal(chooseGuiDevice('showui',8*G,7*G),'cuda');assert.equal(chooseGuiDevice('showui',8*G,4*G,true),'cuda-4bit');assert.equal(chooseGuiDevice('gui-owl',8*G,4*G,true),'unavailable');assert.equal(chooseGuiDevice('showui',14*G,0),'cpu');assert.equal(chooseGuiDevice('showui',11*G,0,false,true),'mps');assert.equal(chooseGuiDevice('ui-tars',8*G,0),'unavailable');});
test('Ollama release touches only explicitly approved loaded tags',async()=>{const calls=[];const f=async(u,o)=>{calls.push([u,o]);return new Response(JSON.stringify(u.endsWith('/ps')?{models:[{name:'qwen3:8b'},{name:'other'}]}:{done:true}));};assert.deepEqual(await releaseApprovedOllama(['qwen3:8b'],'http://127.0.0.1:11434',undefined,f),['qwen3:8b']);assert.equal(calls.length,2);assert.deepEqual(JSON.parse(calls[1][1].body),{model:'qwen3:8b',keep_alive:0,stream:false});assert.deepEqual(await releaseApprovedOllama(['other'],'http://192.168.1.2:11434',undefined,async()=>{throw Error('must not call')}),[]);});
test('managed model loopback requests use auth token and reject redirects',async()=>{const old=fetch;try{globalThis.fetch=async(u,o)=>{assert.equal(u,'http://127.0.0.1:1234/v1/chat/completions');assert.equal(o.headers.Authorization,'Bearer local-token');assert.equal(o.redirect,'error');return new Response(JSON.stringify({choices:[{message:{content:'[0.5,0.5]'}}]}));};assert.deepEqual(await groundGui({provider:'showui',model:'showui',endpoint:'http://127.0.0.1:1234/v1',token:'local-token'},'png','Settings'),[.5,.5]);}finally{globalThis.fetch=old;}});
const shot=(png='A',handle='1')=>({handle,png,left:0,top:0,width:100,height:100});
test('bounded workflow obtains fresh observation and grounding for each action',async()=>{let state='A',clicks=0;const result=await executeVisualWorkflow(['Settings','Appearance'],{observe:async()=>shot(state),locate:async()=>({x:10,y:10}),click:async()=>{state=String(++clicks)},settle:async()=>{}});assert.equal(result.status,'actions-sent');assert.equal(clicks,2);assert.equal(result.outcomeVerified,false);});
test('visual workflow refuses stale observation before click',async()=>{let n=0;const r=await executeVisualWorkflow(['Settings'],{observe:async()=>shot(String(n++)),locate:async()=>({x:10,y:10}),click:async()=>{throw Error('must not click')},settle:async()=>{}});assert.equal(r.status,'partial');assert.equal(r.completed.length,0);assert.match(r.error,/changed/);});
test('visual workflow stops after unchanged UI and does not replay click',async()=>{let clicks=0;const r=await executeVisualWorkflow(['One','Two'],{observe:async()=>shot(),locate:async()=>({x:10,y:10}),click:async()=>{clicks++},settle:async()=>{}});assert.equal(r.status,'partial');assert.equal(clicks,1);assert.equal(r.completed[0].stateChanged,false);});
test('visual workflow checks cancellation and prevents out of bounds click',async()=>{assert.throws(()=>validateVisualTargets(Array(9).fill('target')));const r=await executeVisualWorkflow(['One'],{observe:async()=>shot(),locate:async()=>({x:-1,y:10}),click:async()=>{throw Error('must not click')},settle:async()=>{}});assert.equal(r.status,'partial');assert.match(r.error,/coordinates/);const c=new AbortController();c.abort();assert.equal((await executeVisualWorkflow(['One'],{},c.signal)).status,'cancelled');});
test('Office operations use typed formats and literal values, not arbitrary COM commands',()=>{assert.equal(officeKind('x.xlsx'),'excel');assert.equal(officeKind('y.docx'),'word');assert.throws(()=>officeKind('x.exe'));assert.throws(()=>validateOfficeEdit('word',{find:'^p',replace:'x'}));assert.throws(()=>validateOfficeEdit('excel',{sheet:'Sheet1',cell:'A1:B4',value:1}));assert.throws(()=>validateOfficeEdit('excel',{sheet:'Sheet1',cell:'A1',value:'=HYPERLINK("x")'}));assert.equal(validateOfficeEdit('excel',{sheet:'Sheet1',cell:'A1',value:123}).value,123);});
test('bundled benchmark fixtures have normalized labeled bounds and actual PNG',()=>{const cases=JSON.parse(fs.readFileSync('python/gui/benchmark/manifest.json','utf8'));assert.equal(cases.length,6);for(const c of cases){assert.equal(c.bounds.length,4);assert.ok(c.bounds.every(n=>n>=0&&n<=1));assert.equal(fs.readFileSync('python/gui/benchmark/'+c.png).subarray(1,4).toString(),'PNG');}});
test('cross-platform installer and build workflow are included',()=>{const p=JSON.parse(fs.readFileSync('package.json','utf8'));const lock=JSON.parse(fs.readFileSync('package-lock.json','utf8'));assert.equal(p.version,lock.packages[''].version);assert.ok(p.scripts['dist:mac']);assert.ok(fs.existsSync('INSTALL-MACOS.command'));if(fs.existsSync('.github/workflows/cross-platform.yml'))assert.match(fs.readFileSync('.github/workflows/cross-platform.yml','utf8'),/windows-latest, ubuntu-latest, macos-latest/);});

test('Python bootstrap chooses exact upstream archive per OS/CPU',()=>{assert.equal(uvAssetName('win32','x64'),'uv-x86_64-pc-windows-msvc.zip');assert.equal(uvAssetName('linux','arm64'),'uv-aarch64-unknown-linux-gnu.tar.gz');assert.equal(uvAssetName('darwin','arm64'),'uv-aarch64-apple-darwin.tar.gz');assert.throws(()=>uvAssetName('linux','ia32'));});
test('UI-TARS output adapter parses one declared click, not an action chain',async()=>{const {parseGuiPoint}=await import('../../dist/main/gui-grounding.js');assert.deepEqual(parseGuiPoint("Thought: locate button\nAction: click(start_box='(250,750)')",'ui-tars'),[.25,.75]);assert.throws(()=>parseGuiPoint("Action: click(start_box='(250,750)')\nAction: click(start_box='(1,1)')",'ui-tars'));});
test('automatic GUI preparation selects smallest baseline and refuses inadequate machine',async()=>{const {suggestGuiProvider}=await import('../../dist/main/gui-runtime.js');assert.equal(suggestGuiProvider(16*G,8*G),'showui');assert.throws(()=>suggestGuiProvider(4*G,0));});

import {desktopCursor} from '../../dist/main/cursor-adapter.js';

test('cursor requires exact observed coordinates even when native command exits successfully', async () => {
  const bounds = {left:-1920,top:0,right:1920,bottom:1080};
  const runner = async () => JSON.stringify({...bounds,x:-100,y:40});
  assert.equal((await desktopCursor({x:-100,y:40}, undefined, 'win32', runner)).outcomeVerified, true);
  await assert.rejects(desktopCursor({x:-99,y:40}, undefined, 'win32', runner), /verified/);
  await assert.rejects(desktopCursor({x:1,y:2}, undefined, 'win32', async () => '{}'), /coordinates/);
});

test('X11 movement validates bounds and reads back cursor position', async () => {
  const calls = [];
  const runner = async (_,args) => {
    calls.push(args);
    return args[0] === 'getdisplaygeometry' ? '800 600' : 'X=42\nY=24\nSCREEN=0';
  };
  await assert.rejects(desktopCursor({x:800,y:5}, undefined, 'linux', runner), /outside/);
  assert.equal(calls.length, 1);
  const result = await desktopCursor({x:42,y:24}, undefined, 'linux', runner);
  assert.equal(result.verified,true);
  assert.deepEqual(calls.slice(-2), [['mousemove','42','24'],['getmouselocation','--shell']]);
});

test('X11 input rejects ZEN itself or a foreground change during ownership verification', async () => {
  for (const owner of [String(process.pid), '999999']) {
    let checks = 0;
    const adapter = createDesktopAdapter('linux', async (_,args) => {
      if (args[0] === 'getactivewindow') return ++checks === 1 ? '123' : '456';
      if (args[0] === 'getwindowpid') return owner;
      assert.fail('unexpected input');
    });
    await assert.rejects(adapter.type('123','hello'), /Invalid input target|foreground/);
  }
});

test('visual workflow checks cancellation after the last observation and reports unsent steps', async () => {
  const controller = new AbortController();
  let observations = 0, clicks = 0;
  const result = await executeVisualWorkflow(['A','B'], {
    observe: async () => {
      if (++observations === 5) controller.abort();
      return shot(String(clicks));
    },
    locate: async () => ({x:4,y:5}), click: async () => { clicks++; }, settle: async () => {},
  }, controller.signal);
  assert.equal(clicks,1);
  assert.equal(result.status,'cancelled');
  assert.equal(result.outcomeVerified,false);
  assert.deepEqual(result.completed,[{target:'A',stateChanged:true}]);
  assert.deepEqual(result.remaining,['B']);
});
