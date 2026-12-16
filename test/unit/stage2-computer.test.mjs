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
    if(url.pathname==='/results'&&url.searchParams.get('q')==='size 7 shoes'){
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
  const browser=await chromium.launch({channel,headless:true,timeout:15000});
  t.after(async()=>browser.close().catch(()=>{}));
  const chat=randomUUID();
  const session=await createScopedBrowserSession(chat,origin,channel,browser);
  t.after(()=>session.close());
  const start=await navigateVisible(session.context,origin+'/',session.signal,session);
  assert.equal(start.navigationVerified,true);
  assert.match(start.text,/Fixture shop/);
  assert.ok(requests.some(([,url])=>url==='/asset-redirect'));
  assert.ok(!requests.some(([,url])=>url==='/asset-target'));
  session.finish();
  const tool=currentPageTool(chat,session.id);
  const invoke=async(action,args={},request='Compare size 7 shoes')=>tool.handler({action,...args},ctx(chat,request));
  assert.equal((await invoke('search',{query:'invented query'})).ok,false);
  assert.equal((await tool.handler({action:'read'},ctx('other chat','read'))).ok,false);
  const searched=await invoke('search',{query:'size 7 shoes'});
  assert.equal(searched.ok,true,searched.error);
  assert.equal(searched.data.searchVerified,true);
  assert.equal(session.context.pages()[0].url(),origin+'/results?q=size+7+shoes');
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
    assert.equal(session.context.pages()[0].url(),origin+'/results?q=size+7+shoes');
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
  // A same-origin redirect cannot be reported as successful navigation.
  await assert.rejects(navigateVisible(session.context,origin+'/redirect',session.signal,session));
  assert.ok(!requests.some(([,url])=>url==='/other'));
  session.close();
  assert.equal(browserState(chat),null);
  assert.equal((await invoke('read')).ok,false);
  // Real in-flight cancellation against a loopback-only delayed document.
  const secondBrowser=await chromium.launch({channel,headless:true,timeout:15000});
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
