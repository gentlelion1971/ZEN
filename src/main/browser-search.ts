import type {BrowserSession} from './browser-session.js';
import {navigateVisible} from './browser-mcp.js';
import {editDistance} from './shopping-constraints.js';

// The model must bind the public search phrase before seeing any page data.
// Never copy the full request, a URL, or a string taken from page content.
// Binding is token-level against text the user actually typed: the current
// request plus, for current-page follow-ups, the recent same-chat user
// messages. That lets the model assemble multi-turn constraints ("shoes
// size 7" then "sneaker, less than $50") into one query, while words that
// only appear in assistant, tool or page content - or nowhere - are
// rejected, as are emails, long digit strings and other secret-shaped text.
export const SEARCH_BINDING_ERROR='Search query not bound';
const FILLER=new Set(['a','an','the','for','with','and','or','of','in','on','under','below','over','above','less','than','more','up','to','max','min','per','each','near','around','about','size']);
function searchTokens(text:string){
  return (text.toLowerCase().match(/[\p{L}\p{M}\p{N}$%]+(?:[-'\u2019.,][\p{L}\p{M}\p{N}$%]+)*/gu)??[])
    .map(token=>token.replace(/^\$+/,'').replace(/%+$/,''));
}
function variants(token:string){
  const forms=new Set([token]);
  if(token.length>3&&token.endsWith('s')&&!token.endsWith('ss'))forms.add(token.slice(0,-1));
  if(token.length>2&&/[\p{L}]$/u.test(token))forms.add(token+'s');
  return forms;
}
export function boundSearch(value:unknown,request:string,url:string,recentUserText=''){
  const fail=()=>{throw Error(SEARCH_BINDING_ERROR+': the phrase could not be bound to words the user typed. Retry once with a shorter query using only words and numbers from the user\'s own recent messages (for example the item, size and budget); do not add brands, colors or other details the user did not provide.');};
  if(typeof value!=='string'||!value.trim()||value!==value.trim()||value.length>120||
     !/[\p{L}]/u.test(value)||
     !/^[\p{L}\p{M}\p{N} .,'\u2019&()+\-/$%]+$/u.test(value)||
     /\d{7}|[a-z0-9]{28}/i.test(value)||(value.match(/\d/g)?.length??0)>12)fail();
  const available=new Map<string,number>();
  for(const token of searchTokens((url?request.replace(url,' '):request)+' '+recentUserText.slice(-4000)))
    available.set(token,(available.get(token)??0)+1);
  for(const token of searchTokens(value as string)){
    if(token.length>32)fail();
    if(FILLER.has(token))continue;
    // One-edit misspelling tolerance ("sneeker" typed, "sneaker" queried):
    // the model may normalize an obvious typo in a search phrase. This
    // only widens the phrase binding, never the destination binding.
    const form=[...variants(token)].find(candidate=>(available.get(candidate)??0)>0)
      ?? (token.length>=5 ? [...available.keys()].find(candidate=>
          candidate.length>=5 && (available.get(candidate)??0)>0 && editDistance(token,candidate)<=1)
        : undefined);
    if(!form)fail();
    available.set(form!,available.get(form!)!-1);
  }
  return value as string;
}

// Reuse the same current-request data boundary for search-engine queries.
// The host, not the model, constructs the search provider URL.
export function publicSearchTarget(value:unknown,request:string){
  const phrase=boundSearch(value,request,'');
  const target=new URL('https://lite.duckduckgo.com/lite/');
  target.searchParams.set('q',phrase);
  return target.href;
}

// A narrow adapter for visible public GET searches. Do not click buttons,
// submit the original form or forward hidden inputs and page-supplied state.
export async function searchSite(session:BrowserSession,phrase:string,progress?:(s:string)=>void){
  const page=session.context.pages()[0];
  if(!page||session.context.pages().length!==1)throw Error('A single browser page is required.');
  const address=page.url();
  const version=await session.checkpoint();
  const input=page.locator('input[type=search]:visible, form[role=search] input[type=text]:visible, form[role=search] input:not([type]):visible, input[role=searchbox]:visible');
  if(await input.count()!==1)throw Error('No unique public search box was available.');
  const inspect=()=>input.evaluate((element,expected)=>{
    if(location.href!==expected||!(element instanceof HTMLInputElement)||!element.form)return null;
    const form=element.form;
    if(form.method!=='get'||element.disabled||element.readOnly||!element.name||
       form.querySelector('input[type=password],input[type=file]'))return null;
    const action=new URL(form.action);
    if(action.origin!==location.origin||action.username||action.password||action.hash||action.search)return null;
    return {action:action.href,name:element.name};
  },address,{timeout:3000});
  const form=await inspect();
  if(!form||new URL(form.action).origin!==session.origin||!/^[-a-zA-Z0-9_]{1,64}$/.test(form.name))
    throw Error('The page did not provide a compatible same-site search form.');
  if(version!==await session.checkpoint())throw Error('The browser changed before search.');
  progress?.('Filling the visible search box.');
  await session.perform(version,()=>input.fill(phrase,{timeout:4000}));
  if(version!==await session.checkpoint()||JSON.stringify(await inspect())!==JSON.stringify(form)||
     await input.inputValue({timeout:3000})!==phrase)throw Error('The search form changed.');
  const target=new URL(form.action);
  target.searchParams.set(form.name,phrase);
  if(version!==await session.checkpoint()||page.url()!==address)throw Error('The browser changed before search.');
  progress?.('Checking results on the requested site.');
  session.beginResults();
  const data=await navigateVisible(session.context,target.href,session.signal,session,version,address);
  session.recordSearch(phrase,data.listedOffers,page.url());
  const loaded=new URL(page.url());
  if(loaded.href!==target.href||loaded.searchParams.get(form.name)!==phrase)
    throw Error('The search destination could not be verified.');
  return {...data,searchVerified:true};
}

// Only follow a declared pagination link. Keep the route and every other
// query parameter unchanged, including the original search and filters.
export async function nextResults(session:BrowserSession,expected:string){
  const version=await session.checkpoint();
  const page=session.context.pages()[0];
  if(!page||session.context.pages().length!==1||page.url()!==expected)throw Error('Results changed.');
  const next=page.locator('a[rel~=next]:visible');
  if(await next.count()!==1)throw Error('No unique next page was found.');
  const href=await next.evaluate(element=>(element as HTMLAnchorElement).href,undefined,{timeout:3000});
  const before=new URL(expected),after=new URL(href);
  if(before.origin!==session.origin||after.origin!==before.origin||before.pathname!==after.pathname||
     after.username||after.password||after.hash||after.href.length>2048)throw Error('The next page changed the destination.');
  const stable=new URL(after);
  const keys=['page','p','pageNumber'].filter(key=>after.searchParams.get(key)!==before.searchParams.get(key));
  if(keys.length!==1)throw Error('The next page is ambiguous.');
  const key=keys[0];
  const previous=before.searchParams.get(key)??'1';
  if(!/^\d{1,5}$/.test(previous)||after.searchParams.get(key)!==String(Number(previous)+1)||
    before.searchParams.getAll(key).length>1||after.searchParams.getAll(key).length!==1)
    throw Error('Unexpected page number.');
  before.searchParams.delete(key);
  stable.searchParams.delete(key);
  if(before.searchParams.toString()!==stable.searchParams.toString())throw Error('Search terms or filters changed.');
  if(version!==await session.checkpoint()||page.url()!==expected)throw Error('The active page changed.');
  const observation=await navigateVisible(session.context,after.href,session.signal,session,version,expected);
  if(page.url()!==after.href)throw Error('The requested page did not load.');
  return {...observation,pageNumber:Number(previous)+1};
}

// Apply a site's own declared price-ascending sort when it can be verified:
// a visible same-origin link (or GET-form select option) whose label says
// price low-to-high and whose destination keeps the current route and every
// existing query parameter, changing only sort-like parameters. Anything
// else is refused; the caller then falls back to sorting observed offers.
export async function sortResultsByPrice(session:BrowserSession,expected:string){
  const version=await session.checkpoint();
  const page=session.context.pages()[0];
  if(!page||session.context.pages().length!==1||page.url()!==expected)return null;
  const candidates=await page.evaluate(()=>{
    const label=(el:Element)=>((el.getAttribute('aria-label')??'')+' '+(el as HTMLElement).innerText).trim().replace(/\s+/g,' ').slice(0,120);
    const priceAsc=/price[^a-z]{0,12}(low|lowest|ascending|asc)\b|(low|lowest)[^a-z]{0,12}(to|first|price)|sort[^a-z]{0,12}price/i;
    const found:{href:string;label:string}[]=[];
    for(const link of document.links){
      if(!(link instanceof HTMLAnchorElement)||link.origin!==location.origin)continue;
      const text=label(link);
      if(priceAsc.test(text)&&/low|asc/i.test(text))found.push({href:link.href,label:text});
    }
    for(const select of document.querySelectorAll('select')){
      const form=select.form;
      if(!form||form.method!=='get'||!select.name)continue;
      for(const option of select.options){
        const text=(option.label||option.textContent||'').trim();
        if(!priceAsc.test(text)||!/low|asc/i.test(text))continue;
        const action=new URL(form.action);
        if(action.origin!==location.origin)continue;
        for(const field of form.querySelectorAll('input[name]')){
          const input=field as HTMLInputElement;
          if(input.type==='password'||input.type==='file')continue;
          if(input.name&&input.value)action.searchParams.set(input.name,input.value);
        }
        action.searchParams.set(select.name,option.value);
        found.push({href:action.href,label:text});
      }
    }
    return found.slice(0,8);
  });
  const before=new URL(expected);
  for(const candidate of candidates){
    const after=new URL(candidate.href);
    if(after.origin!==session.origin||after.pathname!==before.pathname||after.username||after.password||after.hash||after.href.length>2048)continue;
    // Every existing parameter (search phrase, filters) must survive;
    // only sort-like parameters may be added or changed.
    let preserved=true;
    for(const [key,value] of before.searchParams){
      if(/sort|order/i.test(key))continue;
      if(!after.searchParams.getAll(key).includes(value)){preserved=false;break;}
    }
    if(!preserved)continue;
    const changed=[...after.searchParams.keys()].filter(key=>before.searchParams.get(key)!==after.searchParams.get(key));
    if(!changed.length||changed.some(key=>!/sort|order/i.test(key)))continue;
    if(version!==await session.checkpoint()||page.url()!==expected)return null;
    const data=await navigateVisible(session.context,after.href,session.signal,session,version,expected);
    if(page.url()!==after.href)throw Error('The sorted results page did not load.');
    session.recordSearch(session.searchPhrase()??'',data.listedOffers,page.url());
    return {...data,sortApplied:true,sortLabel:candidate.label};
  }
  return null;
}
