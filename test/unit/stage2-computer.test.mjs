import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import playwright from 'playwright';
import {BrowserSession,browserControl,browserState,createScopedBrowserSession} from '../../dist/main/browser-session.js';
import {navigateVisible} from '../../dist/main/browser-mcp.js';
import {currentPageTool} from '../../dist/main/tools/browser.js';
import {createDesktopAdapter,focusObservedWindow} from '../../dist/main/desktop-adapter.js';
import {ActionEvidence} from '../../dist/main/action-evidence.js';

const {chromium}=playwright;
const launchBrowser=channel=>chromium.launch(process.env.ZEN_TEST_CHROMIUM
  ?{headless:true,timeout:15000,executablePath:process.env.ZEN_TEST_CHROMIUM}
  :{channel,headless:true,timeout:15000});
const ctx=(chat,request,signal)=>({browserChat:chat,browserRequest:request,projectId:null,
  permissions:{canBrowseWeb:true,canRunBrowser:true},createdFiles:[],signal});

test('real local browser: bound search, observed listing navigation, return, compare, takeover and cancellation',{timeout:90000},async t=>{
  const requests=[];
  const server=createServer((req,res)=>{
    requests.push([req.method,req.url]);
    const url=new URL(req.url,'http://127.0.0.1');
    if(req.method!=='GET'){res.writeHead(405).end();return;}
    if(url.pathname==='/asset-redirect'){res.writeHead(302,{location:'/asset-target'}).end();return;}
    if(url.pathname==='/redirect'){res.writeHead(302,{location:'/other'}).end();return;}
    if(url.pathname==='/slow'){
      const timer=setTimeout(()=>{if(!res.destroyed)res.end('<title>Late page</title>');},4000);
      res.once('close',()=>clearTimeout(timer));return;
    }
    res.setHeader('content-type','text/html; charset=utf-8');
    const form='<form role="search" method="get" action="/results"><input type="search" name="q"></form>';
    const product=(name,price,path)=>({ '@type':'Product',name,size:'7',numberOfItems:1,offers:{'@type':'Offer',price,priceCurrency:'USD',url:path}});
    const a=product('Alpha shoes',22,'/alpha'),b=product('Beta shoes',17,'/beta');
    const metadata=products=>'<script type="application/ld+json">'+JSON.stringify(products)+'</script>';
    if(url.pathname==='/results'&&url.searchParams.get('q')==='shoe size 7'){
      res.end('<title>Results</title>'+form+'<article><a href="/alpha">Alpha shoes</a> $22 size 7</article><article><a href="/beta">Beta shoes</a> $17 size 7</article><a href="/other">Unrelated</a>'+metadata([a,b]));
    }else if(url.pathname==='/alpha'||url.pathname==='/beta'){
      const item=url.pathname==='/alpha'?a:b;
      res.end('<title>'+item.name+'</title><h1>'+item.name+'</h1><p>Verified detail size 7 $'+item.offers.price+'</p>'+metadata([item]));
    }else if(url.pathname==='/')res.end('<title>Fixture shop</title>'+form+'<h1>Fixture shop</h1><img src="/asset-redirect">');
    else res.end('<title>Other</title><h1>Other</h1>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const channel=process.platform==='win32'?'msedge':'chrome';
  // Use an existing system browser; no installation/download or personal profile.
  const browser=await launchBrowser(channel);
  t.after(async()=>browser.close().catch(()=>{}));
  const chat=randomUUID();
  const session=await createScopedBrowserSession(chat,origin,channel,browser);
  t.after(()=>session.close());
  const start=await navigateVisible(session.context,origin+'/',session.signal,session);
  assert.equal(start.navigationVerified,true);
  assert.match(start.text,/Fixture shop/);
  await session.context.pages()[0].waitForLoadState('load');
  assert.ok(requests.some(([,url])=>url==='/asset-redirect'));
  assert.ok(requests.some(([,url])=>url==='/asset-target'),'asset redirects are followed so real pages render');
  session.finish();
  const tool=currentPageTool(chat,session.id);
  const invoke=async(action,args={},request='Compare size 7 shoes')=>tool.handler({action,...args},ctx(chat,request));
  // LLM-driven: model-formulated queries execute; only the host safety
  // boundary (PII/secret-shaped query) is rejected.
  assert.equal((await invoke('search',{query:'shoes person@example.com'})).ok,false);
  assert.equal((await tool.handler({action:'read'},ctx('other chat','read'))).ok,false);
  const searched=await invoke('search',{query:'shoe size 7'});
  assert.equal(searched.ok,true,searched.error);
  assert.equal(searched.data.searchVerified,true);
  assert.equal(session.context.pages()[0].url(),origin+'/results?q=shoe+size+7');
  let view=await invoke('read');
  assert.equal(view.ok,true,view.error);
  const first=view.data.links.find(x=>x.label==='Alpha shoes');
  const unrelated=view.data.links.find(x=>x.label==='Unrelated');
  assert.equal(first.listing,true);
  assert.equal(unrelated.listing,false);
  assert.equal((await invoke('open_listing',{ref:unrelated.ref})).ok,false);
  view=await invoke('read');
  const stale=view.data.links.find(x=>x.label==='Alpha shoes').ref;
  browserControl(chat,session.id,'manual');
  assert.equal(browserState(chat).mode,'manual');
  assert.equal((await invoke('read')).ok,false);
  browserControl(chat,session.id,'resume');
  assert.equal(browserState(chat).mode,'idle');
  assert.equal((await invoke('open_listing',{ref:stale})).ok,false);
  assert.equal((await invoke('read',{},'Open https://example.invalid/')).ok,false);
  const observed=[];
  for(const label of ['Alpha shoes','Beta shoes']){
    view=await invoke('read');
    const link=view.data.links.find(x=>x.label===label);
    const detail=await invoke('open_listing',{ref:link.ref});
    assert.equal(detail.ok,true,detail.error);
    assert.equal(detail.data.navigationVerified,true);
    assert.match(detail.data.text,/Verified detail size 7/);
    observed.push(detail.data.listedOffers[0]);
    const back=await invoke('return_listing');
    assert.equal(back.ok,true,back.error);
    assert.equal(session.context.pages()[0].url(),origin+'/results?q=shoe+size+7');
  }
  assert.deepEqual(observed.map(x=>[x.name,x.size,x.currency,x.price]),[['Alpha shoes','7','USD',22],['Beta shoes','7','USD',17]]);
  assert.ok(observed[1].price<observed[0].price);
  const compared=await invoke('compare');
  assert.equal(compared.ok,true,compared.error);
  assert.equal(compared.data.groups[0].lowestListedPrice,17);
  assert.equal(compared.data.groups[0].lowestUnitPrice,17);
  assert.equal(compared.data.groups[0].lowestListedOffers[0].name,'Beta shoes');
  assert.equal(compared.data.observedDetailPages,2);
  assert.ok(requests.some(([method,url])=>method==='GET'&&url==='/alpha'));
  assert.ok(requests.some(([method,url])=>method==='GET'&&url==='/beta'));
  assert.ok(requests.every(([method])=>method==='GET'));
  // In-flight manual control must not hand off before dispatch settles.
  const again=BrowserSession.reuse(chat,origin,channel);
  const version=await again.checkpoint();
  let release;
  const pending=again.perform(version,()=>new Promise(resolve=>{release=resolve;}));
  browserControl(chat,session.id,'manual');
  assert.equal(browserState(chat).mode,'paused');
  release('settled');
  assert.equal(await pending,'settled');
  assert.equal(browserState(chat).mode,'manual');
  browserControl(chat,session.id,'resume');
  await assert.rejects(again.perform(version,async()=>assert.fail('stale action ran')),/changed/);
  // A same-origin redirect is a successful navigation to its final page.
  const redirected=await navigateVisible(session.context,origin+'/redirect',session.signal,session);
  assert.equal(redirected.navigationVerified,true);
  assert.match(redirected.text,/Other/);
  assert.ok(requests.some(([,url])=>url==='/other'));
  session.close();
  assert.equal(browserState(chat).mode,'closed');
  browserControl(chat,'reopen','stop');
  assert.equal(browserState(chat),null);
  assert.equal((await invoke('read')).ok,false);
  // Real in-flight cancellation against a loopback-only delayed document.
  const secondBrowser=await launchBrowser(channel);
  t.after(async()=>secondBrowser.close().catch(()=>{}));
  const secondChat=randomUUID();
  const second=await createScopedBrowserSession(secondChat,origin,channel,secondBrowser);
  t.after(()=>second.close());
  const controller=new AbortController();
  const abort=()=>second.close();
  controller.signal.addEventListener('abort',abort,{once:true});
  const cancelled=navigateVisible(second.context,origin+'/slow',second.signal,second);
  const rejection=assert.rejects(cancelled);
  try{
    const deadline=Date.now()+10000;
    while(!requests.some(([,url])=>url==='/slow')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
    assert.ok(requests.some(([,url])=>url==='/slow'));
    controller.abort();
    await rejection;
    assert.equal(browserState(secondChat),null);
  }finally{controller.abort();controller.signal.removeEventListener('abort',abort);}
});

test('desktop focus verifies fresh native ID and owner; no activation on stale or cancelled input',async()=>{
  const calls=[];
  let active='123',owner='444';
  const adapter=createDesktopAdapter('linux',async(program,args)=>{
    calls.push([program,...args]);
    if(program==='wmctrl')return '0x0000007b 0 444 host Fixture';
    if(args[0]==='getwindowpid')return owner;
    if(args[0]==='getactivewindow')return active;
    if(args[0]==='windowactivate')return '';
    assert.fail('unexpected native call');
  });
  const receipt=await focusObservedWindow(adapter,'123',444);
  assert.equal(receipt.outcomeVerified,true);
  assert.deepEqual(calls.map(x=>x[1]),['-lp','getwindowpid','windowactivate','getactivewindow','getwindowpid']);
  calls.length=0;owner='555';
  await assert.rejects(focusObservedWindow(adapter,'123',444),/identity changed/);
  assert.ok(!calls.some(x=>x[1]==='windowactivate'));
  owner='444';active='999';
  await assert.rejects(focusObservedWindow(adapter,'123',444),/foreground/);
  const c=new AbortController();c.abort();
  calls.length=0;
  await assert.rejects(focusObservedWindow(adapter,'123',444,c.signal));
  assert.deepEqual(calls,[]);
});

test('Windows focus script checks HWND owner and foreground before a verified receipt',async()=>{
  const scripts=[];
  const adapter=createDesktopAdapter('win32',async(_,args)=>{
    const script=Buffer.from(args.at(-1),'base64').toString('utf16le');
    scripts.push(script);
    return scripts.length===1?JSON.stringify({id:'123',pid:444,title:'Fixture'}):'';
  });
  assert.equal((await focusObservedWindow(adapter,'123',444)).outcomeVerified,true);
  assert.ok(scripts[0].includes('[OBDesktop]::ListWindows()'));
  assert.ok(scripts[0].includes('EnumWindows'));
  const script=scripts[1],activation=script.indexOf('[void][OBDesktop]::SetForegroundWindow($h)');
  assert.ok(script.indexOf('$observedOwner -ne 444')<activation);
  assert.ok(script.lastIndexOf('$observedOwner -ne 444')>activation);
  assert.ok(script.includes('GetForegroundWindow() -ne $h'));
});

test('nonboolean receipt and read-only observation cannot satisfy a desktop effect',()=>{
  const evidence=new ActionEvidence(['focus','type']);
  evidence.record('computer_desktop_focus',{ok:true,data:{outcomeVerified:'true'}});
  evidence.record('web_current_page',{ok:true,data:{text:'observed'}});
  assert.match(evidence.issue(false),/unverified: window focus/);
  assert.match(evidence.issue(false),/No successful call for: text entry/);
});

test('paused readers resume together, stop cancels all, and same-address replacement tabs are rejected',{timeout:3000},async t=>{
  const chat=randomUUID(),origin='https://fixture.invalid';
  let page={url:()=>origin+'/'};
  const context={pages:()=>[page],once(){},on(){}};
  const session=new BrowserSession(chat,origin,'msedge',{once(){},async close(){}},context);
  t.after(()=>session.close());
  session.remember(page.url());
  session.control('pause');
  const waiting=[session.checkpoint(),session.checkpoint()];
  session.control('resume');
  assert.deepEqual(await Promise.all(waiting),[2,2]);
  session.finish();
  page={url:()=>origin+'/'};
  await assert.rejects(BrowserSession.currentPage(chat,session.id),/tab changed/);
  assert.equal(browserState(chat).mode,'closed');
  browserControl(chat,'reopen','stop');
  assert.equal(browserState(chat),null);
  const next=new BrowserSession(chat,origin,'msedge',{once(){},async close(){}},context);
  t.after(()=>next.close());
  next.control('pause');
  const stopped=[next.checkpoint(),next.checkpoint()];
  next.close();
  for(const result of await Promise.allSettled(stopped))assert.equal(result.status,'rejected');
});

test('owner changes block keys and terminate text before the second burst',async()=>{
  let owner='123456',bursts=0;
  const adapter=createDesktopAdapter('linux',async(_,args)=>{
    if(args[0]==='getactivewindow')return '123';
    if(args[0]==='getwindowpid')return owner;
    if(args[0]==='type'){bursts++;owner='654321';return '';}
    assert.fail('unexpected dispatch');
  });
  await assert.rejects(adapter.type('123','abcdefghijklmnop',undefined,123456),/identity changed/);
  assert.equal(bursts,1);
  await assert.rejects(adapter.key('123','Tab',undefined,123456),/Invalid input target/);
  await assert.rejects(adapter.control('123','restore',undefined,123456),/identity changed/);
});

test('Windows control validates owner before dispatch and during bounded state readback',async()=>{
  const pid=process.pid+1;
  const adapter=createDesktopAdapter('win32',async(_,args)=>{
    const script=Buffer.from(args.at(-1),'base64').toString('utf16le');
    const dispatch=script.indexOf('[OBDesktop]::ShowWindowAsync($h,');
    const guard='$observedOwner -ne '+pid;
    assert.ok(script.indexOf(guard)>=0 && script.indexOf(guard)<dispatch);
    assert.ok(script.lastIndexOf(guard)>dispatch);
    assert.match(script,/Window state not verified/);
    assert.ok(script.includes('AddSeconds(2)'));
    return '';
  });
  for(const op of ['minimize','maximize','restore'])await adapter.control('123',op,undefined,pid);
});

test('camera receipt binds one image and translation receives synthetic OCR content',async()=>{
  const {CameraTurn}=await import('../../dist/main/camera-turn.js');
  const {createHash}=await import('node:crypto');
  const {translateTextChunked}=await import('../../dist/main/translation.js');
  const camera=new CameraTurn(),bytes=Buffer.from('synthetic-camera-fixture');
  const image={kind:'image',sha256:createHash('sha256').update(bytes).digest('hex')};
  const ocrText='Summer savings 7.5%';
  const capture=()=>camera.remember(bytes.toString('base64'),{visionRefused:true,description:'',ocrText,model:'fixture'},12);
  const old=capture(),id=capture();
  // Consecutive captures coexist in the bounded pending map (Lane E):
  // the earlier attachment is not lost when a second photo is taken.
  assert.ok(camera.take(old,[image]));
  const receipt=camera.take(id,[image]);
  assert.equal(receipt.ocr,true);
  assert.ok(receipt.answer.endsWith(ocrText));
  assert.equal(camera.take(id,[image]),undefined);
  const result=await translateTextChunked({model:'fixture',targetLanguage:'Chinese',text:ocrText,
    chat:async messages=>{
      assert.ok(messages[1].content.includes(ocrText));
      assert.ok(!messages[1].content.includes('translate this photo'));
      return '\u590f\u5b63\u4f18\u60e0 7.5%';
    }});
  assert.equal(result.translation,'\u590f\u5b63\u4f18\u60e0 7.5%');
});

test('access challenges are detected deterministically without flagging normal pages',async()=>{
  const {detectAccessChallenge,accessChallengeMessage}=await import('../../dist/main/browser-access.js');
  assert.equal(detectAccessChallenge('Verify','Please verify you are human to continue.'),'captcha');
  assert.equal(detectAccessChallenge('Security','Our systems detected unusual traffic from your network.'),'captcha');
  assert.equal(detectAccessChallenge('Sign in','Enter the verification code from your authenticator app.'),'mfa');
  assert.equal(detectAccessChallenge('Welcome','Please sign in to continue to your account.'),'login');
  assert.equal(detectAccessChallenge('Fixture shop','Alpha shoes $22 size 7. Sign in for member prices.'),null);
  assert.match(accessChallengeMessage('captcha'),/Take over/);
});

test('captcha fixture page is reported honestly and session survives for takeover',{timeout:60000},async t=>{
  const server=createServer((req,res)=>{
    res.setHeader('content-type','text/html; charset=utf-8');
    res.end('<title>Security check</title><h1>Verify you are human</h1><p>Complete the CAPTCHA to continue.</p>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const channel=process.platform==='win32'?'msedge':'chrome';
  const browser=await launchBrowser(channel);
  t.after(async()=>browser.close().catch(()=>{}));
  const chat=randomUUID();
  const session=await createScopedBrowserSession(chat,origin,channel,browser);
  t.after(()=>session.close());
  const nav=await navigateVisible(session.context,origin+'/',undefined,session,0);
  assert.equal(nav.accessChallenge,'captcha');
  assert.match(nav.text,/Take over/);
  assert.deepEqual(nav.listedOffers,[]);
  session.finish();
  const read=await BrowserSession.currentPage(chat,session.id,undefined,'read');
  assert.equal(read.accessChallenge,'captcha');
  assert.deepEqual(read.links,[]);
  assert.ok(browserState(chat),'session must survive so the user can take over');
});
