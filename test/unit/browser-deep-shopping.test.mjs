import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import playwright from 'playwright';
import {BrowserSession,browserState,browserControl,createScopedBrowserSession,setBrowserIdleCloseMsForTest,touchBrowser} from '../../dist/main/browser-session.js';
import {navigateVisible} from '../../dist/main/browser-mcp.js';
import {parseShoppingConstraints,shoppingQuery,verifyOffer,isBrowserContinuationWithAttachment} from '../../dist/main/shopping-constraints.js';
const {chromium}=playwright;

// Owner Windows 2026-12-16: search dropped size 7, treated max $50 as a
// keyword, stopped at the results list, and a screenshot correction was
// routed to document OCR instead of continuing the browser task.
test('constraints bind across turns; budget is a cap, not a keyword',()=>{
  const c=parseShoppingConstraints(['can you find a pair of shoes for size 7?','boy sneaker, less than $50, no brand required']);
  assert.equal(c.size,'7');assert.equal(c.maxBudget,50);assert.equal(c.gender,'boy');
  assert.equal(c.brandRequired,false);
  const q=shoppingQuery(c,'boy sneaker under $50');
  assert.match(q,/boys/);assert.match(q,/size 7/);assert.doesNotMatch(q,/50/);
  assert.equal(verifyOffer(c,{title:'Boys sneaker',price:21,sizesAvailable:['6','7','8']}).status,'verified');
  assert.equal(verifyOffer(c,{title:'Boys sneaker',price:21,sizesAvailable:['6','8']}).status,'rejected');
  assert.equal(verifyOffer(c,{title:'Boys sneaker',price:60,sizesAvailable:['7']}).status,'rejected');
  assert.equal(verifyOffer(c,{title:'Girls sneaker',price:21,sizesAvailable:['7']}).status,'rejected');
  assert.equal(verifyOffer(c,{title:'Sneaker',price:21}).status,'unverified');
});

test('screenshot correction continues browser task, explicit OCR does not',()=>{
  const base={hasBrowserSession:true,previousKind:'web',hasAttachment:true};
  assert.equal(isBrowserContinuationWithAttachment({...base,
    text:'you only search sneaker under $50, but you cannot search in this way, you have open each one and select size, gender budget and so on'}),true);
  assert.equal(isBrowserContinuationWithAttachment({...base,text:'read the text in this image'}),false);
  assert.equal(isBrowserContinuationWithAttachment({...base,hasBrowserSession:false,text:'open each one'}),false);
  assert.equal(isBrowserContinuationWithAttachment({...base,previousKind:'file',text:'open each one'}),false);
});

test('verification loop opens details, records only verified matches',{timeout:90000},async t=>{
  const products={
    '/p/good':{title:'Boys Court Sneaker',price:21,sizes:['6','7','8']},
    '/p/nosize':{title:'Boys Runner Sneaker',price:25,sizes:['6','8','9']},
    '/p/pricey':{title:'Boys Pro Sneaker',price:64,sizes:['7']},
    '/p/girls':{title:'Girls Sparkle Sneaker',price:19,sizes:['7']},
    '/p/ad':{title:'Boys Ad Sneaker',price:30,sizes:['7'],sponsored:true},
  };
  const requests=[];
  const site=createServer((req,res)=>{
    requests.push(req.url);
    const url=new URL(req.url,'http://x');
    res.setHeader('content-type','text/html; charset=utf-8');
    if(url.pathname==='/search'){
      const cards=Object.entries(products).map(([href,p])=>
        `<article><a href="${href}">${p.title}</a><p>${p.sponsored?'Sponsored ':''}$${p.price}.00</p></article>`).join('');
      res.end('<title>Results</title><h1>Results</h1><form role="search" method="get" action="/search"><input type="search" name="q"></form>'+cards);
      return;
    }
    const p=products[url.pathname];
    if(p){
      res.end(`<title>${p.title}</title><h1>${p.title}</h1><p>$${p.price}.00</p><p>In stock</p>`+
        '<p>Size</p>'+p.sizes.map(s=>`<button>${s}</button>`).join('')+
        '<form role="search" method="get" action="/search"><input type="search" name="q"></form>');
      return;
    }
    res.end('<title>Fixture store</title><h1>Fixture store</h1><form role="search" method="get" action="/search"><input type="search" name="q"></form>');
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
  await navigateVisible(session.context,origin+'/home',session.signal,session);
  session.finish();

  const constraints=parseShoppingConstraints(['shoes for size 7','boy sneaker, less than $50, no brand required']);
  BrowserSession.bindShopping(chat,session.id,constraints);
  const searched=await BrowserSession.currentPage(chat,session.id,undefined,'search',undefined,shoppingQuery(constraints));
  assert.equal(searched.searchVerified,true);
  assert.match(new URL(session.context.pages()[0].url()).searchParams.get('q'),/size 7/);

  const progress=[];
  const result=await BrowserSession.currentPage(chat,session.id,undefined,'verify',undefined,undefined,s=>progress.push(s));
  assert.equal(result.returnedToResults,true);
  assert.equal(browserState(chat).mode,'idle');
  const verifiedTitles=result.verifiedMatches.map(m=>m.title);
  assert.ok(verifiedTitles.includes('Boys Court Sneaker'),JSON.stringify(result));
  assert.ok(!verifiedTitles.includes('Boys Runner Sneaker'));
  assert.ok(!verifiedTitles.includes('Boys Pro Sneaker'));
  assert.ok(!verifiedTitles.includes('Girls Sparkle Sneaker'));
  const reasons=result.rejected.flatMap(r=>r.reasons).join(' ');
  assert.match(reasons,/size 7 not in observed sizes/);
  assert.match(reasons,/exceeds max budget 50/);
  assert.match(reasons,/gender/);
  // Sponsored checked after organic and labeled if recorded.
  for(const m of [...result.verifiedMatches,...result.rejected,...result.unverified])
    if(m.title==='Boys Ad Sneaker')assert.equal(m.sponsored,true);
  assert.ok(result.coverage.candidatesChecked<=8);
  assert.ok(progress.length>=result.coverage.candidatesChecked);
  // Detail pages were actually opened, then returned to results each time.
  for(const href of ['/p/good','/p/nosize','/p/pricey','/p/girls'])
    assert.ok(requests.includes(href),href+' opened');
  assert.match(session.context.pages()[0].url(),/\/search\?/);
});

// Owner 2026-12-16: "the browser disappears on its own" while manual/paused
// awaiting Resume. Auto-close must never fire under user control or with
// an active shopping context; agent-idle warns before closing and any
// chat message resets the timer; closed state offers reopen.
test('auto-close: manual/paused and shopping context never close; idle warns',{timeout:90000},async t=>{
  const site=createServer((req,res)=>{res.setHeader('content-type','text/html');
    res.end('<title>Store</title><h1>Store</h1><form role="search" method="get" action="/search"><input type="search" name="q"></form>');});
  site.listen(0,'127.0.0.1');await once(site,'listening');
  t.after(()=>{site.closeAllConnections();site.close();});
  const origin='http://127.0.0.1:'+site.address().port;
  const channel=process.platform==='win32'?'msedge':'chrome';
  const launch=()=>chromium.launch(process.env.ZEN_TEST_CHROMIUM
    ?{headless:true,timeout:15000,executablePath:process.env.ZEN_TEST_CHROMIUM}
    :{headless:true,timeout:15000,channel});
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  setBrowserIdleCloseMsForTest(400);
  t.after(()=>setBrowserIdleCloseMsForTest(5*60_000));

  // Manual/paused: no auto-close.
  {
    const browser=await launch();t.after(async()=>browser.close().catch(()=>{}));
    const chat=randomUUID();
    const session=await createScopedBrowserSession(chat,origin,channel,browser);
    await navigateVisible(session.context,origin+'/home',session.signal,session);
    session.finish();
    browserControl(chat,session.id,'manual');
    assert.equal(browserState(chat).mode,'manual');
    assert.equal(browserState(chat).closesAt,undefined);
    await sleep(700);
    assert.equal(browserState(chat)?.mode,'manual','manual session must not auto-close');
    // Shopping context: even idle stays open.
    browserControl(chat,session.id,'resume');
    BrowserSession.bindShopping(chat,session.id,parseShoppingConstraints(['boy sneaker size 7 under $50']));
    session.finish();
    await sleep(700);
    assert.equal(browserState(chat)?.mode,'idle','shopping context must not auto-close');
    assert.equal(browserState(chat).hasTaskContext,true);
    session.close();
  }
  // Agent-idle, no task: warning, touch resets, then closes with reopen.
  {
    const browser=await launch();t.after(async()=>browser.close().catch(()=>{}));
    const chat=randomUUID();
    const session=await createScopedBrowserSession(chat,origin,channel,browser);
    await navigateVisible(session.context,origin+'/home',session.signal,session);
    session.finish();
    assert.ok(browserState(chat).closesAt>Date.now());
    await sleep(250);
    assert.equal(browserState(chat).closingSoon,true,'warning before close');
    touchBrowser(chat); // chat message resets
    assert.equal(browserState(chat).closingSoon,false);
    await sleep(250);
    assert.equal(browserState(chat)?.mode,'idle','touch reset the timer');
    await sleep(500);
    const closed=browserState(chat);
    assert.equal(closed.mode,'closed');
    assert.match(closed.reopenUrl,/\/home$/);
  }
});
