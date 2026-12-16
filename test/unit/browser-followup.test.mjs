import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import playwright from 'playwright';
import {BrowserSession,browserControl,browserState,createScopedBrowserSession} from '../../dist/main/browser-session.js';
import {navigateVisible} from '../../dist/main/browser-mcp.js';
const {chromium}=playwright;

// Owner-reported 2026-12-16: Walmart opened and rendered, then a follow-up
// search closed the browser, reopened it, closed it again and failed with
// "The page changed while it was being read." The user could also click the
// page freely while the UI implied a Take over lock.
test('follow-up search reuses session, mutating page retries, click takes over',{timeout:90000},async t=>{
  const requests=[];
  const site=createServer((req,res)=>{
    requests.push(req.url);
    const url=new URL(req.url,'http://x');
    res.setHeader('content-type','text/html; charset=utf-8');
    if(url.pathname==='/unavailable'){
      res.writeHead(503);res.end('<title>Unavailable</title><p>Try later</p>');return;
    }
    if(url.pathname==='/mutate'){
      res.end('<title>Mutating</title><p>Redirecting</p><script>setTimeout(()=>location.href="/home",150)</script>');return;
    }
    if(url.pathname==='/search'){
      res.end('<title>Results</title><h1>Results for '+url.searchParams.get('q')+'</h1><p>Black boys shoes size 7</p>'+
        '<form role="search" action="/search"><input type="search" name="q"></form>'+
        '<a href="/shoes">Shoes</a>');return;
    }
    res.end('<title>Fixture store</title><h1>Fixture store</h1>'+
      '<form role="search" method="get" action="/search"><input type="search" name="q"></form>'+
      '<button id="b">Click me</button>');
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

  await navigateVisible(session.context,origin+'/home',session.signal,session);
  session.finish();
  const firstPage=page();
  assert.equal(browserState(chat).mode,'idle');
  assert.equal(browserState(chat).origin,origin);

  // Follow-up search on the current site reuses the same window/session.
  const result=await BrowserSession.currentPage(chat,session.id,undefined,'search',undefined,"boy's shoes size 7 black");
  assert.equal(result.searchVerified,true);
  assert.match(result.text,/Black boys shoes size 7/);
  assert.equal(page(),firstPage,'same page, no close/reopen');
  assert.equal(browserState(chat).mode,'idle');
  assert.ok(requests.some(u=>u.startsWith('/search?q=')));

  const follow=(action,ref,phrase,signal)=>BrowserSession.currentPage(chat,session.id,signal,action,ref,phrase);
  for(const phrase of ['boys shoes size 8','boys shoes size 8 blue']){
    const stale=(await follow('read')).links[0].ref;
    const refined=await follow('search',undefined,phrase);
    assert.equal(refined.searchVerified,true);
    assert.equal(new URL(page().url()).searchParams.get('q'),phrase);
    assert.equal(page(),firstPage);
    await assert.rejects(follow('inspect',stale),/Stale page reference/);
  }
  const before=page().url();
  for(const request of ['open https://example.org/shoes','search Amazon for shoes'])
    assert.throws(()=>BrowserSession.validateContinuation(chat,session.id,request),/explicit lookup/);
  await assert.rejects(follow('search',undefined,'cancelled',AbortSignal.abort()),{name:'AbortError'});
  assert.equal(page().url(),before);
  assert.ok(!requests.some(u=>u.includes('cancelled')));
  const ref=(await follow('read')).links[0].ref;
  browserControl(chat,session.id,'manual');
  await assert.rejects(follow('read'),/no longer available/);
  browserControl(chat,session.id,'resume');
  await assert.rejects(follow('inspect',ref),/Stale page reference/);
  assert.equal(page(),firstPage);

  // A page that changes while being read is retried after settling.
  BrowserSession.reuse(chat,origin,channel);
  const landed=await navigateVisible(session.context,origin+'/mutate',session.signal,session);
  assert.equal(landed.navigationVerified,true);
  await page().waitForURL(origin+'/home',{timeout:5000});
  session.finish();
  assert.equal(browserState(chat).mode,'idle');

  // User clicking the page is a takeover: manual until Resume.
  await page().click('#b');
  await page().waitForFunction(()=>true);
  for(let i=0;i<50&&browserState(chat).mode!=='manual';i++)
    await new Promise(r=>setTimeout(r,100));
  assert.equal(browserState(chat).mode,'manual');
  browserControl(chat,session.id,'resume');
  assert.equal(browserState(chat).mode,'idle');
  BrowserSession.reuse(chat,origin,channel);
  await assert.rejects(navigateVisible(session.context,origin+'/unavailable',session.signal,session),
    /successful response|could not verify navigation/);
  session.close();
  // Closed sessions preserve place/context and offer one-click reopen.
  assert.equal(browserState(chat).mode,'closed');
  assert.ok(browserState(chat).reopenUrl);
});
