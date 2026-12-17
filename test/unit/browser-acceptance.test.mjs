// Stage 7 Lane C: general browser acceptance fixtures over loopback.
// Scripted actions stand in for model decisions; host boundary, evidence and
// coverage gates are the real production code. Fixture evidence only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';

async function fixture(t){
  const playwright=(await import('playwright')).default;
  const {createScopedBrowserSession,browserState}=await import('../../dist/main/browser-session.js');
  const {navigateVisible}=await import('../../dist/main/browser-mcp.js');
  const {currentPageTool}=await import('../../dist/main/tools/browser.js');
  const {clearBrowserTask}=await import('../../dist/main/browser-iteration.js');
  let downloads=0;
  const site=createServer((req,res)=>{
    const url=new URL(req.url,'http://fixture');
    if(url.pathname==='/file'){downloads++;res.setHeader('content-disposition','attachment; filename=x.txt');res.end('secret');return;}
    res.setHeader('content-type','text/html; charset=utf-8');
    if(url.pathname==='/item'){res.end('<title>Widget</title><p>Widget $30 size 7 in stock, ships tomorrow</p>');return;}
    if(url.pathname==='/page2'){res.end('<title>Page 2</title><p>Second page result: Gadget $25 available</p><a href="/item">Widget detail</a>');return;}
    if(url.pathname==='/wall'){res.end('<title>Security check</title><p>Verify you are human. CAPTCHA required.</p>');return;}
    if(url.pathname==='/form'){res.end('<title>Booking</title><form><label>Name <input name="name"></label><label>Date <input name="date" type="date"></label><p>Slots: 9am available, 10am full</p></form>');return;}
    if(url.pathname==='/search'){res.end('<title>Results</title><p>Widget $30</p><a href="/item">Widget detail</a> <a href="/page2">Next page</a> <a href="/file" download>Download spec</a> <a href="/item" target="_blank">Open in new tab</a> <a href="/wall">Protected</a> <a href="/form">Booking form</a><form role="search" method="get" action="/search"><input type="search" name="q"></form>');return;}
    res.end('<title>Home</title><a href="/search">Catalog</a>');
  });
  site.listen(0,'127.0.0.1');await once(site,'listening');
  t.after(()=>{site.closeAllConnections();site.close();});
  const origin='http://127.0.0.1:'+site.address().port;
  const channel=process.platform==='win32'?'msedge':'chrome';
  const browser=await playwright.chromium.launch(process.env.ZEN_TEST_CHROMIUM
    ?{headless:true,timeout:15000,executablePath:process.env.ZEN_TEST_CHROMIUM}
    :{headless:true,timeout:15000,channel});
  t.after(async()=>browser.close().catch(()=>{}));
  const chat=randomUUID();
  const session=await createScopedBrowserSession(chat,origin,channel,browser);
  t.after(()=>{session.close();clearBrowserTask(chat);});
  await navigateVisible(session.context,origin+'/search',session.signal,session);
  session.finish();
  const tool=currentPageTool(chat,session.id,'');
  const ctx={browserRequest:'acceptance task',browserChat:chat,projectId:null,
    permissions:{canBrowseWeb:true,canRunBrowser:true},createdFiles:[]};
  return {tool,ctx,session,browserState,chat,downloads:()=>downloads};
}
const refFor=(data,label)=>(data.links??[]).find(l=>l.label.toLowerCase().includes(label))?.ref;

test('acceptance: pagination, availability detail, evidence without deterministic verify',{timeout:90000},async t=>{
  const {tool,ctx}=await fixture(t);
  const read=await tool.handler({action:'read'},ctx);assert.equal(read.ok,true,JSON.stringify(read));
  assert.ok(!tool.parameters.properties.action.enum.includes('verify'));
  const next=refFor(read.data,'next page');assert.ok(next,'pagination ref');
  const page2=await tool.handler({action:'open',ref:next},ctx);
  assert.equal(page2.ok,true,JSON.stringify(page2));assert.match(page2.data.text,/Gadget \$25 available/);
  const page2read=await tool.handler({action:'read'},ctx);
  const detail=refFor(page2read.data,'widget detail');assert.ok(detail,JSON.stringify(page2read.data));
  const item=await tool.handler({action:'open',ref:detail},ctx);
  assert.match(item.data.text,/size 7 in stock/);
  const rec=await tool.handler({action:'record',claim:'Widget available size 7 $30',evidence:'Widget $30 size 7 in stock',
    checklist:[{item:'availability',status:'met',evidence:'in stock, ships tomorrow'}]},ctx);
  assert.equal(rec.ok,true,JSON.stringify(rec));
  assert.equal(rec.data.browserTask.findings.length,1);
  assert.ok(rec.data.browserTask.coverage.pagesObserved>=2);
});

test('acceptance: download and popup links are not agent actions; bot-wall is honest blocked',{timeout:90000},async t=>{
  const {tool,ctx,session,downloads}=await fixture(t);
  const read=await tool.handler({action:'read'},ctx);
  assert.equal(refFor(read.data,'download spec'),undefined,'download link must not be offered');
  const pagesBefore=session.context.pages().length;
  const tab=refFor(read.data,'new tab');
  assert.ok(tab,'popup (target=_blank) link must be offered as an explicit ref: '+JSON.stringify(read.data.links));
  const opened=await tool.handler({action:'open',ref:tab},ctx);
  assert.equal(opened.ok,true,JSON.stringify(opened));
  assert.match(opened.data.text,/Widget \$30 size 7 in stock/,'popup target opened in the agent tab');
  assert.equal(session.context.pages().length,pagesBefore,'popup must not spawn agent tab');
  assert.equal(downloads(),0,'no download fetched');
  const back=await tool.handler({action:'back'},ctx);assert.equal(back.ok,true,JSON.stringify(back));
  const fresh=await tool.handler({action:'read'},ctx);
  const wall=refFor(fresh.data,'protected');assert.ok(wall);
  const observedBefore=fresh.data.browserTask.coverage.pagesObserved;
  assert.ok(Number.isInteger(observedBefore)&&observedBefore>=1,'coverage counted before wall: '+observedBefore);
  const blocked=await tool.handler({action:'open',ref:wall},ctx);
  assert.equal(blocked.data.browserTask.blocked,true,JSON.stringify(blocked));
  assert.equal(blocked.data.browserTask.coverage.pagesObserved,observedBefore,
    'blocked bot-wall page must not count as an observed/verified page');
  const rec=await tool.handler({action:'record',claim:'protected content verified',evidence:'CAPTCHA required'},ctx);
  assert.equal(rec.ok,false,'blocked page cannot be cited as verified');
});

test('acceptance: form-read reports fields and slots without submitting',{timeout:90000},async t=>{
  const {tool,ctx}=await fixture(t);
  const read=await tool.handler({action:'read'},ctx);
  const form=refFor(read.data,'booking form');assert.ok(form);
  const page=await tool.handler({action:'open',ref:form},ctx);
  assert.equal(page.ok,true,JSON.stringify(page));
  assert.match(page.data.text,/9am available/);
  const rec=await tool.handler({action:'record',claim:'9am slot available',evidence:'Slots: 9am available, 10am full'},ctx);
  assert.equal(rec.ok,true,JSON.stringify(rec));
});
