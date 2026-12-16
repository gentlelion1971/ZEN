import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import playwright from 'playwright';
import {boundSearch} from '../../dist/main/browser-search.js';
import {currentPageTool} from '../../dist/main/tools/browser.js';
import {browserState,createScopedBrowserSession} from '../../dist/main/browser-session.js';
import {navigateVisible} from '../../dist/main/browser-mcp.js';
const {chromium}=playwright;

// Owner-reported 2026-12-16: Walmart open in the visible browser. Turn 1
// "can you find a pair of shoes for size 7?" drew clarifying questions;
// turn 2 "sneaker, less than $50, no brand required, no other requirement"
// failed web_current_page in 1ms with the generic unverified error because
// the assembled query was not an exact substring of the current request
// (size 7 came from the previous message, $ was outside the charset).
const firstTurn='can you find a pair of shoes for size 7?';
const secondTurn='sneaker, less than $50, no brand required, no other requirement';

test('search binding accepts constraints assembled across user turns',()=>{
  for(const query of [
    'sneaker size 7 less than $50',
    'shoes size 7 under $50',
    'sneakers 7 $50',
    "pair of shoes size 7",
  ])assert.equal(boundSearch(query,secondTurn,'',firstTurn),query);
  // Without the earlier user message the same assembled query must fail:
  // size 7 was never provided in the current request alone.
  assert.throws(()=>boundSearch('sneaker size 7 less than $50',secondTurn,''),
    /Search query not bound/);
});

test('search binding rejects invented, assistant-only and secret-shaped text',()=>{
  // "boots" and "heels" appeared only in the assistant's clarifying
  // question, never in a user message, so they are not in the corpus.
  for(const query of [
    'boots size 7',
    'heels under $50',
    'nike sneaker size 7',
    'sneaker black size 7',
    'sneaker size 8',
    'sneaker size 7 $500',
    'contact me at person@example.com about shoes',
    'shoes account 123456789',
    'shoes 123 4567',
    'https://example.org shoes',
  ])assert.throws(()=>boundSearch(query,secondTurn,'',firstTurn),
    /Search query not bound/,query);
});

test('two-turn shoe search executes in the same visible session',{timeout:90000},async t=>{
  const requests=[];
  const site=createServer((req,res)=>{
    requests.push(req.url);
    const url=new URL(req.url,'http://x');
    res.setHeader('content-type','text/html; charset=utf-8');
    if(url.pathname==='/search'){
      res.end('<title>Results</title><h1>Results for '+url.searchParams.get('q')+'</h1>'+
        '<p>Sneaker size 7, $39.98</p>'+
        '<form role="search" action="/search"><input type="search" name="q"></form>');
      return;
    }
    res.end('<title>Fixture store</title><h1>Fixture store</h1>'+
      '<form role="search" method="get" action="/search"><input type="search" name="q"></form>');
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
  const firstPage=session.context.pages()[0];
  assert.equal(browserState(chat).mode,'idle');

  const tool=currentPageTool(chat,session.id,firstTurn);
  const ctx={browserRequest:secondTurn,browserChat:chat,projectId:null,
    permissions:{canBrowseWeb:true,canRunBrowser:true},createdFiles:[]};

  // A query with a detail the user never gave returns the specific,
  // actionable binding error and does not navigate.
  const rejected=await tool.handler({action:'search',query:'nike sneaker size 7'},ctx);
  assert.equal(rejected.ok,false);
  assert.match(rejected.error,/^Search query not bound/);
  assert.match(rejected.error,/Retry once/);
  assert.ok(!requests.some(u=>u.startsWith('/search')));

  // The corrected query assembled from both user turns searches the
  // already-open window.
  const result=await tool.handler(
    {action:'search',query:'sneaker size 7 less than $50'},ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.data.searchVerified,true);
  assert.match(result.data.text,/Sneaker size 7/);
  assert.equal(session.context.pages()[0],firstPage,'same page, no close/reopen');
  assert.equal(browserState(chat).mode,'idle');
  session.close();
});
