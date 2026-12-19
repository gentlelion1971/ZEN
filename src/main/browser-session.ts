import {navigateVisible} from './browser-mcp.js';
import {nextResults,searchSite,sortResultsByPrice} from './browser-search.js';
import {productObservations,compareObservedOffers} from './product-observations.js';
import {boundHomepage,validateBrowserChoice} from './browser-launch.js';
import {detectAccessChallenge,accessChallengeMessage} from './browser-access.js';
import {verifyOffer,type ShoppingConstraints,type ObservedOfferEvidence} from './shopping-constraints.js';
import type {Browser, BrowserContext} from 'playwright';
import {randomUUID} from 'node:crypto';

type Mode='running'|'paused'|'manual'|'idle';
// Root cause of "the browser disappears on its own" (owner 2026-12-16):
// the idle timer armed in every non-running mode, including manual/paused
// while the user controlled the window awaiting Resume. Auto-close now
// applies only to agent-idle sessions with no active task/shopping
// context, warns first, and any interaction or chat message resets it.
let idleCloseMs=5*60_000;
export function setBrowserIdleCloseMsForTest(ms:number){idleCloseMs=ms;}
export interface SavedBrowserContext{origin:string;url:string;channel:string;constraints?:ShoppingConstraints;savedAt?:number}
const savedContexts=new Map<string,SavedBrowserContext>();
// The reopen offer is a courtesy, not a permanent banner (owner
// 2026-12-18: "Browser closed after inactivity..." stayed forever,
// with no dismiss). Saved context expires; after that the chat has
// no browser state at all and no stale context can influence routing.
export const SAVED_BROWSER_TTL_MS=10*60_000;
let savedBrowserTtlMs=SAVED_BROWSER_TTL_MS;
export function setSavedBrowserTtlMsForTest(ms:number){savedBrowserTtlMs=ms;}
export function rememberSavedBrowserContext(chat:string,saved:SavedBrowserContext){
  const entry={...saved,savedAt:saved.savedAt??Date.now()};
  savedContexts.set(chat,entry);
  // Expire actively so the reopen banner leaves on its own, even if
  // nobody interacts with the chat again.
  const timer=setTimeout(()=>{
    if(savedContexts.get(chat)===entry){
      savedContexts.delete(chat);shoppingCarry.delete(chat);
      publish(chat,browserState(chat));
    }
  },savedBrowserTtlMs);
  timer.unref?.();
}
/** True only when a browser window is actually open for this chat.
 *  A saved reopen context is NOT an open browser and must never
 *  satisfy "browser already open" routing guards. */
export function browserSessionOpen(chat:string){return sessions.has(chat);}
export function takeSavedBrowserContext(chat:string){
  const saved=savedContexts.get(chat);savedContexts.delete(chat);return saved;
}
export function touchBrowser(chat:string){sessions.get(chat)?.touch();}
/** A new user message supersedes an idle manual pause: the user is
 *  instructing ZEN again, so the session returns to idle and the
 *  next browser tool may reuse it. A busy (mid-task) pause is left
 *  alone - that pause guards an in-flight action. Returns true when
 *  a session was resumed. */
export function resumeBrowserForNewTurn(chat:string):boolean{
  const session=sessions.get(chat);
  if(!session||session.isBusy)return false;
  if(session.mode!=='manual'&&session.mode!=='paused')return false;
  session.control('resume');
  return true;
}
const sessions=new Map<string,BrowserSession>();
// When the user moves the same shopping task to another named site, the
// old session closes (new origin, new authority) but the shopping context
// - search phrase and observed detail offers - carries to the new session
// so constraints and cross-site comparison survive. Explicit stop clears it.
const shoppingCarry=new Map<string,{phrase:string;detailOffers:Map<string,{offers:Record<string,unknown>[];phrase:string}>;resultsOffers:Record<string,unknown>[];constraints?:ShoppingConstraints}>();
let publish:(chat:string,state:ReturnType<typeof browserState>)=>void=()=>{};
export function onBrowserState(callback:typeof publish){publish=callback;}
export function browserState(chat:string,now=Date.now()){
  const session=sessions.get(chat);
  if(session)return {id:session.id,mode:session.mode as string,origin:session.origin,
    closesAt:session.closesAt,closingSoon:session.closingSoon,
    hasTaskContext:!!session.shoppingConstraints,reopenUrl:undefined as string|undefined};
  const saved=savedContexts.get(chat);
  if(saved&&(saved.savedAt===undefined||now-saved.savedAt>savedBrowserTtlMs)){
    savedContexts.delete(chat);shoppingCarry.delete(chat);return null;
  }
  return saved?{id:'reopen',mode:'closed',origin:saved.origin,closesAt:undefined as number|undefined,
    closingSoon:false,hasTaskContext:!!saved.constraints,reopenUrl:saved.url}:null;
}
export function browserControl(chat:string,id:string,command:string){
  const session=sessions.get(chat);
  if(!session||session.id!==id){
    // Explicit stop after the window already closed clears the saved
    // reopen context too; the reopen card's id is 'reopen'.
    if(command==='stop'&&id==='reopen'){shoppingCarry.delete(chat);savedContexts.delete(chat);publish(chat,browserState(chat));}
    return;
  }
  if(command==='stop'){const active=session.isBusy;shoppingCarry.delete(chat);session.close();
    // Explicit stop also clears the saved reopen context close() just wrote.
    savedContexts.delete(chat);publish(chat,browserState(chat));return active;}
  else if(command==='pause'||command==='manual'||command==='resume')session.control(command);
}
export async function closeBrowsers(chat?:string):Promise<void>{
  // Await the real browser-process close: fire-and-forget left Chromium
  // helpers alive past app quit (and past installer shutdown checks).
  await Promise.all([...sessions.values()]
    .filter(session=>chat===undefined||session.chat===chat)
    .map(session=>session.close()));
}

// Shared by production and disposable fixtures.
//
// Rendering a real website is not the same as authorizing agent actions on
// every origin it loads from. Modern sites serve scripts, styles, fonts,
// images and data from CDN origins and redirect assets between them;
// aborting those requests (the previous behavior) left pages such as
// amazon.com blank. So passive read-only subresource loads may cross
// origins, while the agent's authority stays scoped:
//   - top-level navigation by the agent stays on the session origin;
//   - non-read methods stay blocked, so page scripts cannot submit, post
//     or purchase through the agent session;
//   - downloads, service workers and sockets stay blocked;
//   - agent tools keep verifying the session origin before acting.
// When the user explicitly takes over (manual mode), the human is in
// control: navigation and form posts (sign-in, MFA, payment) are theirs
// to make, and Resume hands the verified page back to the agent.
export async function createScopedBrowserSession(chat:string,origin:string,channel:string,browser:Browser){
  const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block'});
  try{
    await context.route('**/*',async route=>{
      const request=route.request();
      let url:URL;
      try{url=new URL(request.url());}catch{return route.abort();}
      if(url.protocol==='data:'||url.protocol==='blob:'||url.protocol==='about:')
        return route.continue();
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password)
        return route.abort();
      const manual=sessions.get(chat)?.mode==='manual';
      if(manual)return route.continue();
      if(!['GET','HEAD'].includes(request.method()))return route.abort();
      // Agent-driven top-level navigation (including each redirect hop the
      // browser requests) must stay on the authorized origin. Subframe
      // embeds and passive subresources may load cross-origin so the page
      // can render; they grant the agent no authority there.
      if(request.isNavigationRequest()&&!request.frame().parentFrame()&&url.origin!==(sessions.get(chat)?.origin??origin))
        return route.abort();
      return route.continue();
    });
    await context.routeWebSocket('**/*',socket=>socket.close());
    // The visible window is not locked: the user can click and type in it
    // at any time. That interaction is a takeover whether or not they
    // pressed the Take over button first, so it switches the session to
    // manual/paused and ZEN waits for Resume. Page scripts calling this
    // binding can only pause the agent, never gain authority.
    await context.exposeBinding('__zenUserInteraction',()=>{sessions.get(chat)?.userInteraction();});
    await context.addInitScript(()=>{
      const notify=()=>{(window as unknown as {__zenUserInteraction?:()=>void}).__zenUserInteraction?.();};
      addEventListener('pointerdown',notify,true);
      addEventListener('keydown',notify,true);
    });
    // Popups opened by page scripts are closed in agent mode; a human in
    // manual mode may need one (for example an OAuth window).
    let firstPage=true;
    context.on('page',page=>{
      if(firstPage){firstPage=false;return;}
      if(sessions.get(chat)?.mode!=='manual')void page.close().catch(()=>{});
    });
    return new BrowserSession(chat,origin,channel,browser,context);
  }catch(error){await context.close().catch(()=>{});throw error;}
}

export class BrowserSession {
  readonly id=randomUUID();
  mode:Mode='running';
  private controller=new AbortController();
  private readonly waiters=new Set<()=>void>();
  private wake(){
    for(const resolve of this.waiters)resolve();
    this.waiters.clear();
  }
  private verifiedPage?:import('playwright').Page;
  private timer?:NodeJS.Timeout;
  private warningTimer?:NodeJS.Timeout;
  closesAt?:number;
  closingSoon=false;
  touch(){if(this.mode==='idle')this.changed();}
  private busy=true;
  private inFlight=false;
  private manualPending=false;
  private verifiedUrl?:string;
  private results=new Set<string>();
  coverage(){
    return {distinctPages:this.results.size,scope:'Observed pages only. Up to five structured offers per page. No guarantee of complete coverage.'};
  }
  // Shopping constraints bound from user text, carried across turns in this
  // session so refinements and corrections never drop size/budget/gender.
  shoppingConstraints?:ShoppingConstraints;
  private previousResults:string[]=[];
  private listingReturn?:string;
  // Shopping context survives refinement and cross-site continuation so
  // "cheaper ones", "compare the first three" and "same thing on Amazon"
  // keep the user's constraints and already-observed detail offers.
  // Detail offers are tagged with the search phrase that produced them;
  // comparison only mixes offers from the current phrase.
  private detailOffers=new Map<string,{offers:Record<string,unknown>[];phrase:string}>();
  private lastSearchPhrase='';
  private lastResultsOffers:Record<string,unknown>[]=[];
  private lastResultsUrl='';
  searchPhrase(){return this.lastSearchPhrase||undefined;}
  recordSearch(phrase:string,offers:Record<string,unknown>[],url:string){
    if(phrase)this.lastSearchPhrase=phrase;
    this.lastResultsOffers=offers.slice(0,10);
    this.lastResultsUrl=url;
  }
  shoppingContext(){
    return {searchPhrase:this.lastSearchPhrase||undefined,origin:this.origin,
      constraints:this.shoppingConstraints,
      observedListings:this.lastResultsOffers.length,
      observedDetailPages:this.detailOffers.size};
  }
  private comparableOffers(){
    const rows=new Map<string,Record<string,unknown>[]>();
    for(const [url,entry] of this.detailOffers)
      if(!this.lastSearchPhrase||entry.phrase===this.lastSearchPhrase)rows.set(url,entry.offers);
    return rows;
  }
  beginResults(){this.results.clear();this.previousResults=[];this.listingReturn=undefined;this.history=[];}
  // Model-driven iteration history: pages the agent opened from, so the
  // model can go back and try the next candidate. Host-owned; page
  // scripts and browser history are never consulted. Cleared on a fresh
  // search/reuse; detail offers above deliberately survive refinement
  // and cross-site continuation (tagged by search phrase).
  private history:string[]=[];
  private async paginate(expected:string,back:boolean){
    if(!back){
      const result=await nextResults(this,expected);
      this.previousResults.push(expected);
      if(this.previousResults.length>10)this.previousResults.shift();
      return {...result,canReturn:true};
    }
    // Never consult DOM back links or browser history modified by page scripts.
    const target=this.previousResults.at(-1);
    const revision=await this.checkpoint();
    const [page]=this.context.pages();
    if(!target||!this.results.has(target)||new URL(target).origin!==this.origin||
       this.context.pages().length!==1||page?.url()!==expected||revision!==this.revision)
      throw Error('No verified previous results page.');
    const result=await navigateVisible(this.context,target,this.signal,this,revision,expected);
    if(page.url()!==target||this.context.pages().length!==1)throw Error('Results changed.');
    this.previousResults.pop();
    return {...result,canReturn:this.previousResults.length>0};
  }
  // Deep interactive shopping verification: like a human, open each
  // candidate product, read its detail page, check size/gender/price/
  // availability against the bound constraints, record verified matches,
  // reject with reasons, return to results and move to the next candidate.
  // Bounded (8 candidates or 3 verified matches). Read-only navigation
  // only: no purchase, no add-to-cart, no form submission. Size is read
  // from observed options/content, never guessed or selected via POST.
  private async verifyShopping(expected:string,constraints:ShoppingConstraints,progress?:(s:string)=>void){
    const page=this.context.pages()[0];
    if(!page||this.context.pages().length!==1||page.url()!==expected)throw Error('The active browser page changed.');
    const revision=await this.checkpoint();
    const candidates=await page.evaluate(()=>{
      const seen=new Set<string>();const out:{href:string;label:string;card:string;sponsored:boolean}[]=[];
      for(const link of document.links){
        if(out.length>=24)break;
        if(!(link instanceof HTMLAnchorElement)||link.origin!==location.origin||link.hasAttribute('download'))continue;
        const href=link.href;if(seen.has(href)||href===location.href)continue;
        const card=link.closest<HTMLElement>('article,li,tr,[role="listitem"],[data-testid*="item"],[class*="product"]')??link.parentElement;
        const text=(card?.innerText??link.innerText).trim().replace(/\s+/g,' ');
        if(!/\$\s?\d/.test(text)||text.length<8)continue;
        seen.add(href);
        out.push({href,label:link.innerText.trim().replace(/\s+/g,' ').slice(0,120),
          card:text.slice(0,600),sponsored:/\bsponsored\b/i.test(text)});
      }
      return out;
    });
    // Organic results first; sponsored listings are checked only after and
    // always labeled, never treated as organic rank.
    const ordered=[...candidates.filter(c=>!c.sponsored),...candidates.filter(c=>c.sponsored)];
    const verified:Record<string,unknown>[]=[];const rejected:Record<string,unknown>[]=[];
    const unverified:Record<string,unknown>[]=[];
    let checked=0;let stopped='';
    for(const candidate of ordered){
      if(checked>=8||verified.length>=3)break;
      this.signal.throwIfAborted();
      if(await this.checkpoint()!==revision){stopped='Browser control changed during verification.';break;}
      checked++;
      progress?.(`Checking candidate ${checked} of up to 8: ${candidate.label||candidate.href}`);
      let detail:ObservedOfferEvidence;
      try{
        const target=new URL(candidate.href);
        if(target.origin!==this.origin||target.username||target.password)throw Error('off-origin');
        await navigateVisible(this.context,candidate.href,this.signal,this,revision,expected);
        const offers=await productObservations(page);
        const dom=await page.evaluate(()=>{
          const text=(document.body?.innerText??'').replace(/\s+/g,' ');
          const title=(document.querySelector('h1')?.textContent??document.title).trim().replace(/\s+/g,' ').slice(0,200);
          const priceMatch=text.match(/\$\s?(\d{1,6}(?:\.\d{2})?)/);
          const sizes=new Set<string>();
          for(const el of document.querySelectorAll('button,a,label,option,[role="option"],[role="radio"]')){
            const label=(el.textContent??'').trim();
            const m=label.match(/^(?:size\s*)?(\d+(?:\.\d+)?[a-z]?)$/i);
            if(m&&!(el as HTMLButtonElement).disabled&&el.getAttribute('aria-disabled')!=='true')sizes.add(m[1]);
          }
          const sizeText=text.match(/\bsizes?\s*[:\-]?\s*([\d.,\s\/-]{2,80})/i);
          if(sizeText)for(const s of sizeText[1].match(/\d+(?:\.\d+)?/g)??[])sizes.add(s);
          return {title,text:text.slice(0,6000),price:priceMatch?Number(priceMatch[1]):undefined,
            sizesAvailable:[...sizes].slice(0,40)};
        });
        const challenge=detectAccessChallenge(dom.title,dom.text);
        if(challenge){stopped=accessChallengeMessage(challenge);break;}
        const structured=offers.find(o=>typeof o.price==='number');
        detail={title:dom.title,url:candidate.href,sponsored:candidate.sponsored,
          price:(structured?.price as number|undefined)??dom.price,
          currency:(structured?.currency as string|undefined)??(dom.price!==undefined?'USD':undefined),
          sizesAvailable:dom.sizesAvailable.length?dom.sizesAvailable
            :(typeof structured?.size==='string'?[structured.size]:[]),
          genderText:dom.text.slice(0,2000),colorText:dom.text.slice(0,2000),
          brandText:typeof structured?.brand==='string'?structured.brand:undefined,
          availability:typeof structured?.availability==='string'?structured.availability
            :(/out of stock|sold out/i.test(dom.text)?'OutOfStock':/in stock|add to cart/i.test(dom.text)?'InStock':undefined)};
        if(this.detailOffers.size<20||this.detailOffers.has(candidate.href))
          this.detailOffers.set(candidate.href,{offers,phrase:this.lastSearchPhrase});
      }catch(error){
        if(this.signal.aborted)throw error;
        rejected.push({url:candidate.href,label:candidate.label,sponsored:candidate.sponsored,
          reasons:['detail page could not be verified: '+(error instanceof Error?error.message:String(error))]});
        // Page may have moved; return to results before the next candidate.
        if(page.url()!==expected){
          try{await navigateVisible(this.context,expected,this.signal,this,revision);}catch{stopped='Could not return to the results page.';break;}
        }
        continue;
      }
      const verdict=verifyOffer(constraints,detail);
      const record={...detail,status:verdict.status,reasons:verdict.reasons,missing:verdict.missing};
      if(verdict.status==='verified')verified.push(record);
      else if(verdict.status==='rejected')rejected.push(record);
      else unverified.push(record);
      progress?.(`Candidate ${checked}: ${verdict.status}${verdict.reasons.length?' ('+verdict.reasons.join('; ')+')':''}`);
      if(page.url()!==expected){
        await navigateVisible(this.context,expected,this.signal,this,revision);
        if(page.url()!==expected){stopped='Could not return to the results page.';break;}
      }
    }
    this.references.clear();
    return {constraints,verifiedMatches:verified,rejected,unverified,
      coverage:{candidatesObserved:candidates.length,candidatesChecked:checked,
        bound:'Up to 8 candidates or 3 verified matches, whichever comes first.',
        note:'Verified means every stated constraint was evidenced on the detail page. Sponsored listings are labeled and checked after organic results. Prices/availability are as observed; taxes and shipping not included.'},
      ...(stopped?{stopped}:{}),returnedToResults:page.url()===expected};
  }
  private references=new Map<string,{index:number;label:string;href:string}>();
  static bindShopping(chat:string,id:string,constraints:ShoppingConstraints){
    const session=sessions.get(chat);
    if(!session||session.id!==id)throw Error('The browser session changed.');
    session.shoppingConstraints={...session.shoppingConstraints,...constraints,
      brandRequired:constraints.brandRequired||session.shoppingConstraints?.brandRequired||false};
    return session.shoppingConstraints;
  }
  static validateContinuation(chat:string,id:string,request:string){
    const session=sessions.get(chat);
    if(!session||session.id!==id)throw Error('The browser session changed.');
    // An explicit different destination needs a separately authorized lookup.
    const homepage=boundHomepage(request);
    if(/https?:\/\//i.test(request)||(homepage&&new URL(homepage).origin!==session.origin))
      throw Error('Use an explicit lookup for a new destination.');
    try{validateBrowserChoice(request);}
    catch{
      const label=session.channel==='msedge'?'Microsoft Edge':session.channel==='chrome'?'Google Chrome':'';
      if(!label)throw Error('The requested browser cannot be verified.');
      validateBrowserChoice(request,label);
    }
  }
  // options carries compare_first count and/or the verify progress
  // callback; a bare progress function is also accepted.
  static async currentPage(chat:string,id:string,signal?:AbortSignal,action='read',reference?:string,phrase?:string,
    options?:{count?:number;progress?:(s:string)=>void}|((s:string)=>void)){
    const progress=typeof options==='function'?options:options?.progress;
    const count=typeof options==='object'?options.count:undefined;
    const session=sessions.get(chat);
    if(!session||session.id!==id||session.busy||session.mode!=='idle'||!session.verifiedUrl)
      throw Error('The browser is no longer available for this request.');
    const expected=session.verifiedUrl;
    signal?.throwIfAborted();
    session.busy=true;
    session.mode='running';
    const stop=()=>session.close();
    signal?.addEventListener('abort',stop,{once:true});
    try{
      session.changed();
      session.signal.throwIfAborted();
      const pagesAtStart=session.context.pages();
      if(pagesAtStart.length!==1||pagesAtStart[0]!==session.verifiedPage||pagesAtStart[0].url()!==expected){
        session.close();
        throw Error('The verified browser tab changed.');
      }
      if(!['read','up','down','inspect','next','previous','search','refine','compare_first','open','open_listing','back','return_listing','compare','verify'].includes(action))
        throw Error('Unsupported page action.');
      if(action==='verify'){
        if(!session.shoppingConstraints)throw Error('No bound shopping constraints for this session.');
        return await session.verifyShopping(expected,session.shoppingConstraints,progress);
      }
      if(action==='compare'){
        return await session.observe(async()=>{
          const pages=session.context.pages();
          if(pages.length!==1||pages[0].url()!==expected)throw Error('The active browser page changed.');
          const comparison=compareObservedOffers(session.comparableOffers());
          if(!comparison.groups.length)throw Error('At least two comparable observed detail pages are required.');
          return {...comparison,shoppingContext:session.shoppingContext(),coverage:session.coverage()};
        });
      }
      if(action==='refine'){
        // "Show me cheaper ones": keep every constraint already searched,
        // append only newly bound constraint words, re-search in this
        // window, then apply the site's verified price-ascending sort if
        // it declares one; otherwise sort the observed offers honestly.
        if(!session.lastSearchPhrase)throw Error('No earlier search in this browser to refine. Search first.');
        const extra=(phrase??'').trim();
        const combined=extra&&!session.lastSearchPhrase.toLowerCase().includes(extra.toLowerCase())
          ?session.lastSearchPhrase+' '+extra:session.lastSearchPhrase;
        session.references.clear();
        const data=await searchSite(session,combined);
        if(data.accessChallenge)return data;
        const sorted=await sortResultsByPrice(session,session.context.pages()[0].url()).catch(()=>null);
        if(sorted)return {...sorted,refinedFrom:session.lastSearchPhrase,shoppingContext:session.shoppingContext()};
        const offers=[...data.listedOffers].sort((a,b)=>{
          const pa=typeof a.price==='number'?a.price:Number.POSITIVE_INFINITY;
          const pb=typeof b.price==='number'?b.price:Number.POSITIVE_INFINITY;
          return String(a.currency??'').localeCompare(String(b.currency??''))||pa-pb;
        });
        return {...data,listedOffers:offers,sortApplied:false,sortedObservedOffers:true,
          refinementNote:'The site did not declare a verifiable price sort; observed offers are shown cheapest first. Coverage is the observed page only.',
          shoppingContext:session.shoppingContext()};
      }
      if(action==='compare_first'){
        // "Compare the first three": host opens the first N observed
        // listing detail pages itself (verified same-origin, no query),
        // records their structured offers, returns to results, compares.
        const compareCount=Math.min(5,Math.max(2,count??3));
        const targets:string[]=[];
        for(const offer of session.lastResultsOffers){
          const url=typeof offer.url==='string'?offer.url:undefined;
          if(!url||targets.includes(url))continue;
          const parsed=new URL(url);
          if(parsed.origin!==session.origin||parsed.username||parsed.password||parsed.search||parsed.hash)continue;
          targets.push(url);
          if(targets.length>=compareCount)break;
        }
        if(targets.length<2)throw Error('Fewer than two observed listings with detail pages to compare. Search first.');
        const resultsUrl=session.lastResultsUrl||expected;
        let from=expected;
        for(const target of targets){
          if(session.detailOffers.get(target)?.phrase===session.lastSearchPhrase)continue;
          const revision=await session.checkpoint();
          const result=await navigateVisible(session.context,target,session.signal,session,revision,from);
          if(session.detailOffers.size<20||session.detailOffers.has(target))
            session.detailOffers.set(target,{offers:result.listedOffers,phrase:session.lastSearchPhrase});
          from=target;
        }
        if(session.context.pages()[0]?.url()!==resultsUrl){
          const revision=await session.checkpoint();
          await navigateVisible(session.context,resultsUrl,session.signal,session,revision,from);
        }
        session.references.clear();
        const comparison=compareObservedOffers(session.comparableOffers());
        if(!comparison.groups.length)throw Error('The observed listings do not share a comparable currency and size group.');
        return {...comparison,comparedListings:targets.length,shoppingContext:session.shoppingContext(),coverage:session.coverage()};
      }
      if(action==='search'||action==='open'||action==='open_listing'||action==='back'||action==='return_listing'){
        const revision=await session.checkpoint();
        const pages=session.context.pages();
        const page=pages[0];
        if(pages.length!==1||!page||page.url()!==expected)throw Error('The active browser page changed.');
        if(action==='search'){
          if(!phrase)throw Error('A bound current-request search phrase is required.');
          session.references.clear();
          return await searchSite(session,phrase);
        }
        if(action==='back'||action==='return_listing'){
          const target=action==='back'?session.history.at(-1):session.listingReturn;
          if(!target||new URL(target).origin!==session.origin)throw Error('No verified page to go back to.');
          session.references.clear();
          const result=await navigateVisible(session.context,target,session.signal,session,revision,expected);
          if(action==='back')session.history.pop();
          if(session.listingReturn===target)session.listingReturn=undefined;
          return {...result,returnedToResults:true,canGoBack:session.history.length>0};
        }
        // Only follow an observed product link that still matches the live
        // anchor and structured offer. Do not execute page event handlers,
        // click arbitrary buttons, submit forms or carry URL parameters.
        if(action==='open_listing'&&session.listingReturn)throw Error('Return to results before opening another listing.');
        const selected=reference?session.references.get(reference):undefined;
        session.references.clear();
        if(!selected)throw Error('Stale page reference.');
        const target=new URL(selected.href);
        // Read-only same-origin GET navigation to a link the host observed
        // on the verified page. Listings keep the stricter no-query rule;
        // general research links may carry their declared query.
        if(target.origin!==session.origin||target.username||target.password||target.href===expected||
           (action==='open_listing'&&(target.search||target.hash)))
          throw Error('Not a supported read-only link address.');
        const matched=await page.evaluate(({address,selected})=>{
          if(location.href!==address)return false;
          const link=document.links[selected.index];
          if(!(link instanceof HTMLAnchorElement)||link.href!==selected.href||link.hasAttribute('download')||
             link.innerText.trim().replace(/\s+/g,' ').slice(0,120)!==selected.label)return false;
          const rect=link.getBoundingClientRect();
          return rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight&&rect.right>0&&rect.left<innerWidth&&
            getComputedStyle(link).visibility==='visible';
        },{address:expected,selected});
        const offers=await productObservations(page);
        if(!matched||(action==='open_listing'&&!offers.some(offer=>offer.url===target.href))||revision!==await session.checkpoint()||
           page.url()!==expected||session.context.pages().length!==1)
          throw Error('The selected link could not be verified.');
        const result=await navigateVisible(session.context,target.href,session.signal,session,revision,expected);
        session.history.push(expected);
        if(session.history.length>12)session.history.shift();
        if(action==='open_listing'||offers.some(offer=>offer.url===target.href))session.listingReturn=expected;
        if(session.detailOffers.size<20||session.detailOffers.has(target.href))
          session.detailOffers.set(target.href,{offers:result.listedOffers,phrase:session.lastSearchPhrase});
        return {...result,openedListing:true,canReturnToResults:true,canGoBack:true};
      }
      if(action==='next'||action==='previous'){
        session.references.clear();
        try{return await session.paginate(expected,action==='previous');}
        catch(error){
          if(session.context.pages()[0]?.url()!==expected)session.close();
          throw error;
        }
      }
      const activePage=()=>{
        const pages=session.context.pages();
        if(pages.length!==1||pages[0].url()!==expected)throw Error('The active browser page changed.');
        return pages[0];
      };
      const revision=await session.checkpoint();
      const page=activePage();
      let moved=false;
      if(action==='down'||action==='up'){
        moved=await session.perform(revision,()=>page.evaluate(({address,direction})=>{
          if(location.href!==address)throw Error('Page changed.');
          const before=scrollY;
          window.scrollBy({top:direction*Math.floor(innerHeight*.8),behavior:'instant'});
          return before!==scrollY;
        },{address:expected,direction:action==='down'?1:-1}));
      }
      return await session.observe(async()=>{
        if(page!==activePage())throw Error('The active page changed.');
        const selected=reference?session.references.get(reference):undefined;
        if(action==='inspect'&&(!selected||revision!==session.revision))throw Error('Stale page reference.');
        const view=await page.evaluate(({address,selected})=>{
          if(location.href!==address)throw Error('Page changed.');
          const links=document.links;
          const inView=(node:Element)=>{
            const rect=node.getBoundingClientRect();
            return rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight&&
              rect.right>0&&rect.left<innerWidth&&getComputedStyle(node).visibility==='visible';
          };
          const label=(a:HTMLAnchorElement)=>a.innerText.trim().replace(/\s+/g,' ').slice(0,120);
          const anchors=[];
          for(let index=0;index<Math.min(links.length,500)&&anchors.length<12;index++){
            const link=links[index];
            if(!(link instanceof HTMLAnchorElement)||link.origin!==location.origin||link.hasAttribute('download')||!inView(link)||!label(link))continue;
            anchors.push({index,label:label(link),href:link.href});
          }
          let text='';
          if(selected){
            const match=anchors.find(a=>a.index===selected.index&&a.href===selected.href&&a.label===selected.label);
            if(!match)throw Error('Stale page reference.');
            const link=links[match.index] as HTMLAnchorElement;
            const card=link.closest<HTMLElement>('article,li,tr,[role="listitem"]')??link.parentElement??link;
            text=card.innerText.slice(0,1800);
          }else{
            const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
            for(let i=0;i<4000&&text.length<2000;i++){
              const node=walker.nextNode();
              if(!node)break;
              const el=node.parentElement;
              if(!el||!node.textContent?.trim()||el.closest('script,style,textarea,select,[contenteditable]')||!inView(el))continue;
              text+=node.textContent.trim().slice(0,500)+' ';
            }
          }
          return {title:document.title.slice(0,160),text:text.slice(0,2000),anchors,
            atTop:scrollY<=0,atBottom:scrollY+innerHeight>=document.documentElement.scrollHeight-1};
        },{address:expected,selected});
        const listedOffers=await productObservations(page);
        if(page!==activePage())throw Error('The page changed during inspection.');
        const accessChallenge=detectAccessChallenge(view.title,view.text);
        if(accessChallenge){
          session.references.clear();
          return {title:view.title,text:accessChallengeMessage(accessChallenge),links:[],
            moved:false,listedOffers:[],accessChallenge,
            canReturnToResults:!!session.listingReturn,coverage:session.coverage()};
        }
        const {anchors,...result}=view;
        session.references.clear();
        const prefix=randomUUID().slice(0,8);
        const links=anchors.map((anchor,index)=>{
          const ref=prefix+'-'+index;
          session.references.set(ref,anchor);
          return {ref,label:anchor.label,listing:listedOffers.some(offer=>offer.url===anchor.href)};
        });
        return {...result,links,moved,listedOffers,canReturnToResults:!!session.listingReturn,coverage:session.coverage()};
      });
    }catch(error){
      // A failed mutation may have navigated away. Do not retain a session
      // whose verified page no longer describes the actual active page.
      if(!session.signal.aborted&&(session.context.pages().length!==1||session.context.pages()[0]?.url()!==session.verifiedUrl))session.close();
      throw error;
    }finally{
      signal?.removeEventListener('abort',stop);
      if(!session.signal.aborted)session.finish();
    }
  }
  private revision=0;
  constructor(readonly chat:string,public origin:string,readonly channel:string,
    private browser:Browser,readonly context:BrowserContext){
    if(sessions.has(chat))throw Error('A browser session already exists.');
    sessions.set(chat,this);
    browser.once('disconnected',()=>this.close());
    context.once('close',()=>this.close());
    context.on('page',page=>{
      page.once('close',()=>{
        if(!context.pages().some(p=>!p.isClosed()))this.close();
      });
      page.on('framenavigated',frame=>{
        if(!frame.parentFrame()&&!this.inFlight&&this.mode==='idle'&&frame.url()!==this.verifiedUrl)
          this.userInteraction();
      });
    });
    const carry=shoppingCarry.get(chat);
    if(carry){shoppingCarry.delete(chat);this.lastSearchPhrase=carry.phrase;this.detailOffers=carry.detailOffers;this.lastResultsOffers=carry.resultsOffers;this.shoppingConstraints=carry.constraints;}
    this.changed();
  }
  get isBusy(){return this.busy;}
  userInteraction(){
    if(this.signal.aborted||this.inFlight||this.mode!=='idle')return;
    this.references.clear();
    this.revision++;
    // Only idle interaction is unambiguously the user: while ZEN is
    // running, synthetic input events from its own actions look the same.
    // A user navigation after ZEN finishes still lands here via idle.
    if(this.mode!=='idle')return;
    this.mode='manual';
    this.changed();
  }
  get signal(){return this.controller.signal;}
  private changed(){
    clearTimeout(this.timer);clearTimeout(this.warningTimer);
    this.closesAt=undefined;this.closingSoon=false;
    // Never auto-close while the user controls the window (manual/paused),
    // while ZEN is running, or while a shopping/task context is active.
    if(this.mode==='idle'&&!this.shoppingConstraints){
      this.closesAt=Date.now()+idleCloseMs;
      const warnIn=Math.max(0,idleCloseMs-Math.min(60_000,idleCloseMs/2));
      this.warningTimer=setTimeout(()=>{
        if(this.mode==='idle'&&!this.shoppingConstraints&&!this.signal.aborted){
          this.closingSoon=true;publish(this.chat,browserState(this.chat));
        }
      },warnIn);
      this.timer=setTimeout(()=>{
        if(this.mode==='idle'&&!this.shoppingConstraints)this.close();
      },idleCloseMs);
    }
    publish(this.chat,browserState(this.chat));
  }
  private closing?:Promise<void>;
  close():Promise<void>{
    if(this.closing)return this.closing;
    if(this.signal.aborted)return Promise.resolve();
    sessions.delete(this.chat);
    if(this.verifiedUrl)rememberSavedBrowserContext(this.chat,{origin:this.origin,url:this.verifiedUrl,
      channel:this.channel,constraints:this.shoppingConstraints});
    this.controller.abort();
    clearTimeout(this.timer);clearTimeout(this.warningTimer);
    this.wake();
    publish(this.chat,browserState(this.chat));
    this.closing=this.browser.close().catch(()=>{});
    return this.closing;
  }
  control(command:'pause'|'manual'|'resume'){
    if(this.signal.aborted)return;
    if(command==='manual'){
      // Do not hand the window to the user while a previously dispatched
      // browser mutation is still settling. No further mutations may start.
      this.manualPending=this.inFlight;
      this.mode=this.inFlight?'paused':'manual';
      if(!this.inFlight)void this.context.pages()[0]?.bringToFront().catch(()=>{});
    }else if(command==='pause'&&this.mode==='running')this.mode='paused';
    else if(command==='resume'&&(this.mode==='manual'||this.mode==='paused')){
      this.manualPending=false;
      this.mode=this.busy?'running':'idle';
      this.wake();
    }else return;
    this.references.clear();
    this.revision++;
    this.changed();
  }
  async checkpoint(){
    while(this.mode==='manual'||this.mode==='paused'){
      this.signal.throwIfAborted();
      await new Promise<void>(resolve=>this.waiters.add(resolve));
    }
    this.signal.throwIfAborted();
    return this.revision;
  }
  async perform<T>(revision:number,action:()=>Promise<T>):Promise<T>{
    this.signal.throwIfAborted();
    if(this.inFlight||this.mode!=='running'||revision!==this.revision)
      throw Error('Browser control changed before execution.');
    this.inFlight=true;
    try{
      const result=await action();
      this.signal.throwIfAborted();
      return result;
    }finally{
      this.inFlight=false;
      if(this.manualPending&&!this.signal.aborted){
        this.manualPending=false;
        this.mode='manual';
        void this.context.pages()[0]?.bringToFront().catch(()=>{});
        this.changed();
      }
    }
  }
  async observe<T>(read:()=>Promise<T>){
    for(;;){
      const version=await this.checkpoint();
      if(version!==this.revision)continue;
      this.signal.throwIfAborted();
      const observation=await read();
      await this.checkpoint();
      this.signal.throwIfAborted();
      if(version===this.revision)return observation;
    }
  }
  remember(verifiedUrl:string){
    this.signal.throwIfAborted();
    const pages=this.context.pages();
    if(pages.length!==1||pages[0].url()!==verifiedUrl||new URL(verifiedUrl).origin!==this.origin)
      throw Error('The verified browser page changed.');
    this.verifiedPage=pages[0];
    this.verifiedUrl=verifiedUrl;
    this.results.add(verifiedUrl);
  }
  finish(){
    this.signal.throwIfAborted();
    this.busy=false;
    if(this.mode==='running')this.mode='idle';
    this.changed();
  }
  static reuse(chat:string,origin:string,channel:string){
    const session=sessions.get(chat);
    if(!session)return;
    if(session.busy||session.mode!=='idle')throw Error('Resume or stop the current browser session first.');
    if(session.channel!==channel){session.close();return;}
    if(session.origin!==origin){
      // Same window, new authorized origin (owner 2026-12-18: browser
      // flashed open/closed every ~2s as search providers rotated).
      // Retarget in place instead of close+relaunch; authority moves
      // only to the host-bound origin the caller just validated, and
      // stale refs/results from the old origin are dropped.
      session.origin=origin;session.verifiedUrl=undefined;session.verifiedPage=undefined;
      session.results.clear();session.history.length=0;session.listingReturn=undefined;
    }
    session.references.clear();
    session.beginResults();
    session.busy=true;session.mode='running';session.changed();
    return session;
  }
}
