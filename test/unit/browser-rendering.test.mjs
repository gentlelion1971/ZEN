import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import playwright from 'playwright';
import {BrowserSession,browserControl,browserState,createScopedBrowserSession} from '../../dist/main/browser-session.js';
import {navigateVisible} from '../../dist/main/browser-mcp.js';

const {chromium}=playwright;

// Owner-reported 2026-12-16: ZEN opened amazon.com in the visible browser
// and the page was blank. The scoped session aborted every off-origin
// request and every redirect, so CDN scripts/styles/images never loaded.
// This fixture reproduces that shape with two local origins: the page is
// only readable if cross-origin subresources (including a redirected
// script) actually load, while agent authority stays scoped.
test('visible browser renders cross-origin subresources, agent stays scoped', {timeout:90000}, async t => {
  const cdnRequests=[];
  const cdn=createServer((req,res)=>{
    cdnRequests.push([req.method,req.url]);
    res.setHeader('access-control-allow-origin','*');
    if(req.url==='/app.js'){
      // Asset redirect chain, like real CDN hops.
      res.writeHead(302,{location:'/app-final.js'}).end();return;
    }
    if(req.url==='/app-final.js'){
      res.setHeader('content-type','text/javascript');
      res.end("document.getElementById('app').textContent='Rendered by cross-origin script';"+
        "fetch(window.__dataUrl).then(r=>r.text()).then(x=>{document.getElementById('data').textContent=x;});");
      return;
    }
    if(req.url==='/data.txt'){res.end('Cross-origin data loaded');return;}
    if(req.url==='/style.css'){
      res.setHeader('content-type','text/css');
      res.end('#app{color:rgb(1,2,3)}');return;
    }
    res.writeHead(404).end();
  });
  cdn.listen(0,'127.0.0.1');await once(cdn,'listening');
  t.after(()=>{cdn.closeAllConnections();cdn.close();});
  const cdnOrigin='http://127.0.0.1:'+cdn.address().port;

  const siteRequests=[];
  const site=createServer((req,res)=>{
    siteRequests.push([req.method,req.url]);
    if(req.method!=='GET'){res.writeHead(405).end();return;}
    if(req.url==='/start'){res.writeHead(302,{location:'/home'}).end();return;}
    if(req.url==='/blank'){res.setHeader('content-type','text/html');res.end('<html><body></body></html>');return;}
    res.setHeader('content-type','text/html; charset=utf-8');
    res.end('<title>Fixture store</title>'+
      '<link rel="stylesheet" href="'+cdnOrigin+'/style.css">'+
      '<h1>Fixture store</h1><p id="app">Loading</p><p id="data"></p>'+
      '<script>window.__dataUrl="'+cdnOrigin+'/data.txt";</script>'+
      '<script src="'+cdnOrigin+'/app.js"></script>');
  });
  site.listen(0,'127.0.0.1');await once(site,'listening');
  t.after(()=>{site.closeAllConnections();site.close();});
  const origin='http://127.0.0.1:'+site.address().port;

  const channel=process.platform==='win32'?'msedge':'chrome';
  const browser=await chromium.launch(process.env.ZEN_TEST_CHROMIUM
    ?{headless:true,timeout:15000,executablePath:process.env.ZEN_TEST_CHROMIUM}
    :{headless:true,timeout:15000,channel});
  t.after(async()=>browser.close().catch(()=>{}));
  const chat=randomUUID();
  const session=await createScopedBrowserSession(chat,origin,channel,browser);
  t.after(()=>session.close());
  const page=()=>session.context.pages()[0];

  // Homepage redirect chain lands on the final same-origin page, and the
  // cross-origin script/style/data render its content (not blank).
  const landed=await navigateVisible(session.context,origin+'/start',session.signal,session);
  assert.equal(landed.navigationVerified,true);
  assert.equal(page().url(),origin+'/home');
  await page().waitForFunction(()=>document.getElementById('data')?.textContent==='Cross-origin data loaded');
  const view=await page().evaluate(()=>({
    app:document.getElementById('app').textContent,
    color:getComputedStyle(document.getElementById('app')).color,
  }));
  assert.equal(view.app,'Rendered by cross-origin script');
  assert.equal(view.color,'rgb(1, 2, 3)');
  assert.ok(cdnRequests.some(([,url])=>url==='/app.js'));
  assert.ok(cdnRequests.some(([,url])=>url==='/app-final.js'),'asset redirect followed');
  session.finish();
  assert.equal(browserState(chat).mode,'idle');

  // Agent authority stays scoped: page scripts cannot POST through the
  // session, and top-level navigation off the authorized origin is refused.
  const post=await page().evaluate(async url=>{
    try{await fetch(url,{method:'POST',body:'x'});return 'sent';}
    catch{return 'blocked';}
  },origin+'/home');
  assert.equal(post,'blocked');
  assert.ok(!siteRequests.some(([method])=>method==='POST'));
  await assert.rejects(page().goto(cdnOrigin+'/data.txt',{timeout:5000}));
  assert.equal(page().url(),origin+'/home');

  // A truly blank render is reported honestly, never as verified success.
  BrowserSession.reuse(chat,origin,channel);
  await assert.rejects(
    navigateVisible(session.context,origin+'/blank',session.signal,session),
    /blank|could not verify navigation/);

  // Takeover/resume state is unchanged by the rendering policy.
  browserControl(chat,session.id,'manual');
  assert.equal(browserState(chat).mode,'manual');
  browserControl(chat,session.id,'resume');
  assert.ok(['idle','running'].includes(browserState(chat).mode));
  // Plain close preserves the page for one-click reopen; explicit stop clears it.
  session.close();
  assert.equal(browserState(chat).mode,'closed');
  assert.equal(browserState(chat).reopenUrl,origin+'/home');
  browserControl(chat,'reopen','stop');
  assert.equal(browserState(chat),null);
});
