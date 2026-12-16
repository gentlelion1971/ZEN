import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import playwright from 'playwright';
import {BrowserSession,browserControl,browserState,createScopedBrowserSession} from '../../dist/main/browser-session.js';
import {navigateVisible} from '../../dist/main/browser-mcp.js';
import {searchSite} from '../../dist/main/browser-search.js';
const {chromium}=playwright;

// Stage 5 Lane C handover scenario on fixture stores:
// search black boys shoes size 7 -> "cheaper ones" (refine keeps
// constraints, applies declared price sort) -> "compare the first three"
// (host opens detail pages) -> same item on a second site (shopping
// context carries, cross-site compare includes both sites' offers).
function store(name,items){
  return createServer((req,res)=>{
    const url=new URL(req.url,'http://x');
    res.setHeader('content-type','text/html; charset=utf-8');
    const offer=(item)=>JSON.stringify({'@context':'https://schema.org','@type':'Product',name:item.name,
      color:'black',size:'7',url:'/item/'+item.id,
      offers:{'@type':'Offer',price:item.price,priceCurrency:'USD',availability:'https://schema.org/InStock',url:'/item/'+item.id}});
    if(url.pathname==='/search'){
      const sorted=url.searchParams.get('sort')==='price_asc';
      const shown=sorted?[...items].sort((a,b)=>a.price-b.price):items;
      res.end('<title>'+name+' results</title><h1>Results for '+url.searchParams.get('q')+'</h1>'+
        '<form role="search" method="get" action="/search"><input type="search" name="q"></form>'+
        '<a href="/search?q='+encodeURIComponent(url.searchParams.get('q')??'')+'&sort=price_asc">Sort by price: low to high</a>'+
        shown.map(item=>'<article><a href="/item/'+item.id+'">'+item.name+'</a><p>$'+item.price+'</p></article>').join('')+
        '<script type="application/ld+json">'+JSON.stringify(shown.map(item=>JSON.parse(offer(item))))+'</script>');
      return;
    }
    const detail=items.find(item=>url.pathname==='/item/'+item.id);
    if(detail){
      res.end('<title>'+detail.name+'</title><h1>'+detail.name+'</h1><p>Black boys shoes size 7, $'+detail.price+'</p>'+
        '<script type="application/ld+json">'+offer(detail)+'</script>');
      return;
    }
    res.end('<title>'+name+'</title><h1>'+name+'</h1>'+
      '<form role="search" method="get" action="/search"><input type="search" name="q"></form>');
  });
}

test('refine cheaper, compare first three, cross-site carry-over',{timeout:120000},async t=>{
  const storeA=store('FixtureMart',[
    {id:'a1',name:'Alpha Runner',price:45},{id:'a2',name:'Beta Runner',price:30},{id:'a3',name:'Gamma Runner',price:38}]);
  const storeB=store('FixtureZon',[
    {id:'b1',name:'Delta Runner',price:25},{id:'b2',name:'Epsilon Runner',price:52}]);
  storeA.listen(0,'127.0.0.1');storeB.listen(0,'127.0.0.1');
  await Promise.all([once(storeA,'listening'),once(storeB,'listening')]);
  t.after(()=>{storeA.closeAllConnections();storeA.close();storeB.closeAllConnections();storeB.close();});
  const originA='http://127.0.0.1:'+storeA.address().port;
  const originB='http://127.0.0.1:'+storeB.address().port;
  const channel=process.platform==='win32'?'msedge':'chrome';
  const browser=await chromium.launch(process.env.ZEN_TEST_CHROMIUM
    ?{headless:true,timeout:15000,executablePath:process.env.ZEN_TEST_CHROMIUM}
    :{headless:true,timeout:15000,channel});
  t.after(async()=>browser.close().catch(()=>{}));
  const chat=randomUUID();
  let session=await createScopedBrowserSession(chat,originA,channel,browser);
  t.after(()=>session.close());
  const page=()=>session.context.pages()[0];
  const follow=(action,ref,phrase,options)=>BrowserSession.currentPage(chat,session.id,undefined,action,ref,phrase,options);

  await navigateVisible(session.context,originA+'/',session.signal,session);
  session.finish();

  // Refine before any search is an honest error, not a guess.
  await assert.rejects(follow('refine'),/No earlier search/);

  const found=await follow('search',undefined,'black boys shoes size 7');
  assert.equal(found.searchVerified,true);
  assert.equal(found.listedOffers.length,3);
  assert.equal(browserState(chat).mode,'idle');

  // "Show me cheaper ones": constraints preserved, declared sort applied.
  const cheaper=await follow('refine');
  assert.equal(cheaper.sortApplied,true);
  assert.match(new URL(page().url()).searchParams.get('q'),/black boys shoes size 7/);
  assert.equal(new URL(page().url()).searchParams.get('sort'),'price_asc');
  assert.deepEqual(cheaper.listedOffers.map(o=>o.price),[30,38,45]);
  assert.equal(cheaper.shoppingContext.searchPhrase,'black boys shoes size 7');
  assert.equal(browserState(chat).mode,'idle');

  // "Compare the first three": host visits detail pages, returns, compares.
  const compared=await follow('compare_first',undefined,undefined,{count:3});
  assert.equal(compared.comparedListings,3);
  assert.equal(compared.groups.length,1);
  assert.equal(compared.groups[0].lowestListedPrice,30);
  assert.equal(compared.groups[0].offers.length,3);
  assert.match(page().url(),/\/search\?/,'back on results');
  assert.equal(browserState(chat).mode,'idle');

  // Same item on another site: reuse() closes A (new origin/authority),
  // shopping context carries into the new session.
  assert.equal(BrowserSession.reuse(chat,originB,channel),undefined);
  const browserB=await chromium.launch(process.env.ZEN_TEST_CHROMIUM
    ?{headless:true,timeout:15000,executablePath:process.env.ZEN_TEST_CHROMIUM}
    :{headless:true,timeout:15000,channel});
  t.after(async()=>browserB.close().catch(()=>{}));
  session=await createScopedBrowserSession(chat,originB,channel,browserB);
  assert.equal(session.searchPhrase(),'black boys shoes size 7','constraints carried cross-site');
  await navigateVisible(session.context,originB+'/',session.signal,session);
  const foundB=await searchSite(session,session.searchPhrase());
  assert.equal(foundB.searchVerified,true);
  session.finish();

  const comparedB=await follow('compare_first',undefined,undefined,{count:2});
  const urls=comparedB.groups[0].offers.map(o=>o.url);
  assert.ok(urls.some(u=>u.startsWith(originA)),'site A offers still compared');
  assert.ok(urls.some(u=>u.startsWith(originB)),'site B offers compared');
  assert.equal(comparedB.groups[0].lowestListedPrice,25,'best value across both sites');
  // Explicit stop clears both the cross-site carry and the saved reopen
  // context (a plain close would preserve the page for one-click reopen).
  browserControl(chat,session.id,'stop');
  assert.equal(browserState(chat),null);
});
