import type {BrowserSession} from './browser-session.js';
import {navigateVisible} from './browser-mcp.js';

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
    const form=[...variants(token)].find(candidate=>(available.get(candidate)??0)>0);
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
