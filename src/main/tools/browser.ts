import {boundSearch,publicSearchTarget,searchSite,SEARCH_BINDING_ERROR} from '../browser-search.js';
import {looksBlocked,parseProviderResults,parseSearchProvider,providerOrder,providerTarget,type SearchProvider} from '../search-providers.js';
import {parseShoppingConstraints,hasShoppingConstraints} from '../shopping-constraints.js';
import {browserTask,BROWSER_ITERATION_ERROR} from '../browser-iteration.js';
// Browser tools: web lookup, web search, form filling/submission, price comparison.
// Uses Playwright Chromium for page loads and form automation, and the
// DuckDuckGo Lite page (no API key) for web search.
// All code, comments, log messages and docs in this project are English only.

import type { Browser, Locator, Page } from 'playwright';
import playwright from 'playwright';
import {BrowserSession,createScopedBrowserSession,takeSavedBrowserContext} from '../browser-session.js';
import {navigateVisible} from '../browser-mcp.js';
import {namedSiteHomepage,validateBrowserArguments,validateBrowserChoice} from '../browser-launch.js';
import {systemBrowserSpecs} from '../browser-setup.js';
import fs from 'node:fs';

// Playwright is a CommonJS module that re-exports through
// `module.exports = require('playwright-core')`, so Node's ESM loader
// cannot resolve named imports from it on some platforms (same startup
// crash as tesseract.js in ocr.ts). Use the default import instead.
const { chromium } = playwright;
import type { ToolContext, ToolDefinition, ToolResult } from './types.js';
import {
  describeBrowserError,
  realBrowserLaunchDeps,
  resolveBrowser,
} from '../browser-setup.js';

const PAGE_TIMEOUT_MS = 20_000;
const FETCH_TEXT_LIMIT = 8000;
const SEARCH_RESULT_LIMIT = 8;
const COMPARE_PAGE_LIMIT = 5;
const PRICE_CONTEXT_CHARS = 50;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface PageText {
  title: string;
  url: string;
  text: string;
}

export interface FillOutcome {
  filled: string[];
  missing: string[];
  url: string;
  summary: string;
}

export interface PriceHit {
  url: string;
  title: string;
  prices: string[];
}

interface FormField {
  label: string;
  value: string;
}

/** Launch a headless browser, in order: the Playwright managed
 *  browser, the system Edge install, the system Chrome install. When
 *  no browser is found at all the background install is kicked off and
 *  a plain-language error is thrown — never the raw Playwright error
 *  (v0.2.21: the managed browser was never downloaded, so the old
 *  single-attempt launch failed on every machine without it). Every
 *  tool below goes through this one launcher, so the fix covers all
 *  of them. */
async function launchBrowser(): Promise<Browser> {
  // resolveBrowser logs the winning source to setup-log.txt itself.
  const { browser } = await resolveBrowser(realBrowserLaunchDeps());
  return browser;
}

function truncate(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}

function cleanWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, code: string) =>
      String.fromCharCode(parseInt(code, 16)),
    );
}

function stripTags(html: string): string {
  return cleanWhitespace(decodeHtmlEntities(html.replace(/<[^>]*>/g, ' ')));
}

/** Unwrap a DuckDuckGo redirect link (/l/?uddg=<encoded url>) if present. */
function unwrapDuckDuckGoUrl(href: string): string {
  try {
    const absolute = href.startsWith('//') ? `https:${href}` : href;
    const parsed = new URL(absolute, 'https://duckduckgo.com');
    const target = parsed.searchParams.get('uddg');
    if (target) return decodeURIComponent(target);
    return absolute;
  } catch {
    return href;
  }
}

/** Parse DuckDuckGo Lite HTML into search results. */
function parseDuckDuckGoLite(html: string): SearchResult[] {
  const linkPattern =
    /<a[^>]*class="result-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetPattern =
    /<td[^>]*class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g;
  const links: Array<{ url: string; title: string }> = [];
  const snippets: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = linkPattern.exec(html)) !== null) {
    links.push({ url: unwrapDuckDuckGoUrl(match[1]), title: stripTags(match[2]) });
  }
  while ((match = snippetPattern.exec(html)) !== null) {
    snippets.push(stripTags(match[1]));
  }

  return links
    .filter((link) => link.url.startsWith('http') && link.title.length > 0)
    .slice(0, SEARCH_RESULT_LIMIT)
    .map((link, index) => ({
      title: link.title,
      url: link.url,
      snippet: snippets[index] ?? '',
    }));
}

async function fetchSearchPage(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(
      url,
      {
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
    );
    if (!response.ok) {
      throw new Error(`Search provider returned HTTP ${response.status}`);
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

/** Find an input/textarea/select by label text, placeholder, or input name. */
async function findField(page: Page, label: string): Promise<Locator | null> {
  const candidates: Locator[] = [
    page.getByLabel(label, { exact: false }),
    page.getByPlaceholder(label, { exact: false }),
    page.locator(
      `input[name="${label.replace(/"/g, '\\"')}"], ` +
        `textarea[name="${label.replace(/"/g, '\\"')}"], ` +
        `select[name="${label.replace(/"/g, '\\"')}"]`,
    ),
  ];
  for (const candidate of candidates) {
    try {
      const count = await candidate.count();
      if (count === 0) continue;
      const first = candidate.first();
      if (await first.isVisible()) return first;
    } catch {
      // Try the next matching strategy.
    }
  }
  return null;
}

async function fillOneField(locator: Locator, value: string): Promise<void> {
  const tag = (await locator.evaluate((el) => el.tagName.toLowerCase())) as string;
  const type = (await locator.getAttribute('type')) ?? '';
  if (tag === 'select') {
    try {
      await locator.selectOption({ label: value });
    } catch {
      await locator.selectOption(value);
    }
    return;
  }
  if (type === 'checkbox' || type === 'radio') {
    const wanted = ['true', 'yes', '1', 'checked', 'on'].includes(value.toLowerCase());
    if (wanted) await locator.check();
    else await locator.uncheck();
    return;
  }
  await locator.fill(value);
}

async function fillFieldsOnPage(
  page: Page,
  fields: FormField[],
): Promise<{ filled: string[]; missing: string[] }> {
  const filled: string[] = [];
  const missing: string[] = [];
  for (const field of fields) {
    try {
      const locator = await findField(page, field.label);
      if (!locator) {
        missing.push(field.label);
        continue;
      }
      await fillOneField(locator, field.value);
      filled.push(field.label);
    } catch {
      missing.push(field.label);
    }
  }
  return { filled, missing };
}

function toFormFields(raw: unknown): FormField[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        typeof item === 'object' && item !== null,
    )
    .map((item) => ({
      label: String(item.label ?? ''),
      value: String(item.value ?? ''),
    }))
    .filter((field) => field.label.length > 0);
}

function toStringArg(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function requireHttpUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Only http(s) URLs are supported.';
    }
    return null;
  } catch {
    return 'Invalid URL.';
  }
}

function gateBrowse(ctx: ToolContext): string | null {
  return ctx.permissions.canBrowseWeb ? null : 'Web browsing is not allowed for this project.';
}

function gateBrowser(ctx: ToolContext): string | null {
  return ctx.permissions.canRunBrowser
    ? null
    : 'Browser automation is not allowed for this project.';
}

function fail(error: unknown): ToolResult {
  // A raw Playwright launch error must never reach the user or the
  // model — describeBrowserError maps it to plain language, and passes
  // page errors (timeouts, bad URLs) through untouched.
  return { ok: false, error: describeBrowserError(error).message };
}

export const browserService = {
  /** Load a page in headless Chromium and return its title, URL and body text. */
  async fetchPageText(url: string): Promise<PageText> {
    const urlError = requireHttpUrl(url);
    if (urlError) throw new Error(urlError);
    let browser: Browser | null = null;
    try {
      browser = await launchBrowser();
      const page = await browser.newPage();
      await page.goto(url, { timeout: PAGE_TIMEOUT_MS, waitUntil: 'domcontentloaded' });
      const title = await page.title();
      const bodyText = await page.locator('body').innerText().catch(() => '');
      return { title, url: page.url(), text: truncate(cleanWhitespace(bodyText), FETCH_TEXT_LIMIT) };
    } finally {
      await browser?.close().catch(() => undefined);
    }
  },

  /** Multi-provider background search with rotation on block/empty.
   *  Google blocks automated fetches, so it runs in the visible
   *  browser path instead; background rotates Bing/Brave/DDG/Mojeek. */
  async searchWeb(query: string, preferred?: string): Promise<SearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) throw new Error('Search query must not be empty.');
    const tried: string[] = [];
    for (const provider of providerOrder(parseSearchProvider(preferred), false)) {
      tried.push(provider);
      try {
        const html = await fetchSearchPage(providerTarget(provider, trimmed));
        if (looksBlocked(html)) continue;
        const results = provider === 'duckduckgo'
          ? parseDuckDuckGoLite(html)
          : parseProviderResults(provider, html).map(r => ({ ...r, snippet: r.snippet ?? '' }));
        if (results.length) return results.slice(0, SEARCH_RESULT_LIMIT);
      } catch { /* blocked/failed provider: rotate, never bypass */ }
    }
    throw new Error(
      `Web search for "${trimmed}" returned no results from any provider (tried ${tried.join(', ')}). ` +
      'Do not give up: open a relevant site or retailer directly in the visible browser with web_lookup and search there.');
  },

  /** Open a page and fill the given fields. Does NOT submit the form. */
  async fillForm(url: string, fields: FormField[]): Promise<FillOutcome> {
    const urlError = requireHttpUrl(url);
    if (urlError) throw new Error(urlError);
    let browser: Browser | null = null;
    try {
      browser = await launchBrowser();
      const page = await browser.newPage();
      await page.goto(url, { timeout: PAGE_TIMEOUT_MS, waitUntil: 'domcontentloaded' });
      const { filled, missing } = await fillFieldsOnPage(page, fields);
      const summary =
        filled.length === 0
          ? 'No fields could be filled on this page.'
          : missing.length === 0
            ? `Filled ${filled.length} field(s): ${filled.join(', ')}. Form was NOT submitted.`
            : `Filled ${filled.length} field(s): ${filled.join(', ')}. ` +
              `Could not find: ${missing.join(', ')}. Form was NOT submitted.`;
      return { filled, missing, url: page.url(), summary };
    } finally {
      await browser?.close().catch(() => undefined);
    }
  },

  /** Fill the given fields and then click the submit button. */
  async submitForm(url: string, fields: FormField[]): Promise<FillOutcome> {
    const urlError = requireHttpUrl(url);
    if (urlError) throw new Error(urlError);
    let browser: Browser | null = null;
    try {
      browser = await launchBrowser();
      const page = await browser.newPage();
      await page.goto(url, { timeout: PAGE_TIMEOUT_MS, waitUntil: 'domcontentloaded' });
      const { filled, missing } = await fillFieldsOnPage(page, fields);

      let submitted = false;
      const submitButton = page.locator('button[type="submit"], input[type="submit"]').first();
      try {
        if ((await submitButton.count()) > 0 && (await submitButton.isVisible())) {
          await submitButton.click();
          submitted = true;
        }
      } catch {
        submitted = false;
      }
      if (!submitted) {
        try {
          const roleButton = page
            .getByRole('button', { name: /submit|send|search|continue|sign in|log in/i })
            .first();
          if ((await roleButton.count()) > 0) {
            await roleButton.click();
            submitted = true;
          }
        } catch {
          submitted = false;
        }
      }
      if (!submitted) {
        // Last resort: submit the first form on the page directly.
        await page
          .locator('form')
          .first()
          .evaluate((form) => {
            (form as HTMLFormElement).requestSubmit();
          })
          .catch(() => undefined);
        submitted = true;
      }
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);

      const summary =
        `Form submitted from ${page.url()}. ` +
        (missing.length > 0
          ? `Filled ${filled.length} field(s); could not find: ${missing.join(', ')}.`
          : `Filled ${filled.length} field(s).`);
      return { filled, missing, url: page.url(), summary };
    } finally {
      await browser?.close().catch(() => undefined);
    }
  },

  /** Search the web, fetch the top pages, and extract price-like values. */
  async comparePrices(query: string): Promise<PriceHit[]> {
    const results = await this.searchWeb(query);
    const hits: PriceHit[] = [];
    const pricePattern = /\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?/g;
    for (const result of results.slice(0, COMPARE_PAGE_LIMIT)) {
      try {
        const pageText = await this.fetchPageText(result.url);
        const seen = new Set<string>();
        const prices: string[] = [];
        for (const match of pageText.text.matchAll(pricePattern)) {
          const price = match[0].replace(/\s+/g, '');
          if (seen.has(price)) continue;
          seen.add(price);
          const start = Math.max(0, (match.index ?? 0) - PRICE_CONTEXT_CHARS);
          const end = Math.min(
            pageText.text.length,
            (match.index ?? 0) + match[0].length + PRICE_CONTEXT_CHARS,
          );
          prices.push(`${price} - ...${cleanWhitespace(pageText.text.slice(start, end))}...`);
        }
        hits.push({ url: result.url, title: result.title, prices });
      } catch {
        hits.push({ url: result.url, title: result.title, prices: [] });
      }
    }
    return hits;
  },
};

// Only a user-supplied target or a host-bound public search in local main chat may start a visible session.
// No personal profile, remote debugging port or model-supplied commands.
async function visibleLookup(ctx:ToolContext,url:string,request:string,query?:string,publicSearch?:string,provider:SearchProvider='duckduckgo',modelChosen=false){
  if(!ctx.permissions.canRunBrowser||!ctx.permissions.canBrowseWeb||ctx.projectId!==null)throw Error('Browser automation is disabled for this chat.');
  const target=new URL(url);
  if(target.username||target.password)throw Error('Credentials in URLs are not allowed.');
  if(publicSearch!==undefined && (query!==undefined || providerTarget(provider,boundSearch(publicSearch,request,''))!==url))
    throw Error('The public search destination could not be bound.');
  const specs=systemBrowserSpecs().filter(spec=>spec.channel);
  const eligible=(label?:string)=>{
    try{
      if(publicSearch!==undefined||modelChosen)validateBrowserChoice(request,label);
      else validateBrowserArguments(request,label,url);
      return true;
    }catch{return false;}
  };
  const automatic=eligible();
  const spec=specs.find(s=>(automatic||eligible(s.label))&&s.paths.some(file=>fs.existsSync(file)));
  if(!spec?.channel)throw Error('No matching installed Edge or Chrome browser was found.');
  ctx.signal?.throwIfAborted();
  ctx.onProgress?.('Opening '+spec.label+' in an isolated window to read the requested page.');
  if(!ctx.browserChat)throw Error('A local chat is required.');
  let session=BrowserSession.reuse(ctx.browserChat,target.origin,spec.channel);
  if(!session){
    const browser=await chromium.launch({channel:spec.channel,headless:false,chromiumSandbox:true,timeout:15000});
    try{
      ctx.signal?.throwIfAborted();
      session=await createScopedBrowserSession(ctx.browserChat,target.origin,spec.channel,browser);
    }catch(error){await browser.close().catch(()=>{});throw error;}
  }
  const close=()=>session.close();
  ctx.signal?.addEventListener('abort',close,{once:true});
  try{
    ctx.signal?.throwIfAborted();
    ctx.onProgress?.('Checking the page address, title and visible text.');
    await session.checkpoint();
    const landing=await navigateVisible(session.context,url,session.signal,session);
    if(publicSearch!==undefined){
      const active=session;
      const results=await active.observe(async()=>{
        const pages=active.context.pages();
        const page=pages[0];
        if(pages.length!==1||!page||page.url()!==url)throw Error('The search destination changed.');
        const html=await page.content();
        active.signal.throwIfAborted();
        if(page.url()!==url||active.context.pages().length!==1)throw Error('The search page changed.');
        if(looksBlocked(html))return [];
        return provider==='duckduckgo'?parseDuckDuckGoLite(html):parseProviderResults(provider,html).map(r=>({...r,snippet:r.snippet??''}));
      });
      if(!results.length)throw Error('No search results were verified from '+provider+'. The provider may be blocking automation; rotate to the next provider or open a retailer directly.');
      active.finish();
      return results;
    }
    const data=query?await searchSite(session,query,ctx.onProgress):landing;
    session.finish();
    return {...data,browser:spec.label};
  }catch(error){
    // A failed read/search must not close the window the user is looking
    // at. Keep the same session open on its current same-origin page so
    // the user can look, take over, or ask again; only an aborted or
    // off-origin session is closed.
    const page=session.context.pages()[0];
    if(!session.signal.aborted&&session.context.pages().length===1&&page&&new URL(page.url()).origin===target.origin){
      try{session.remember(page.url());}catch{}
      session.finish();
    }else session.close();
    throw error;
  }
  finally{ctx.signal?.removeEventListener('abort',close);}
}

// The native computer_open adapter uses the same verified browser path as
// research. The host must pass the original request, not a model-written URL.
export async function openVerifiedBrowserDestination(ctx:ToolContext,url:string,application:string):Promise<ToolResult>{
  const request=ctx.browserRequest;
  if(!request||!ctx.browserChat||ctx.projectId!==null||!ctx.permissions.canBrowseWeb||!ctx.permissions.canRunBrowser)
    return {ok:false,error:'A local, authorized browser request is required.'};
  try{
    validateBrowserArguments(request,application,url);
    const observed=await visibleLookup(ctx,url,request);
    if(Array.isArray(observed)||observed.navigationVerified!==true||!observed.browser)
      return {ok:false,error:'The exact requested page could not be verified.'};
    return {ok:true,data:{navigationVerified:true,application:observed.browser,origin:new URL(url).origin}};
  }catch(error){return fail(error);}
}

// One-click reopen after an idle auto-close: same page, shopping context
// restored. User click is the authorization; no model involvement.
export async function reopenSavedBrowser(chat:string){
  const saved=takeSavedBrowserContext(chat);
  if(!saved)return false;
  const browser=await chromium.launch({channel:saved.channel,headless:false,chromiumSandbox:true,timeout:15000});
  try{
    const session=await createScopedBrowserSession(chat,saved.origin,saved.channel,browser);
    if(saved.constraints)session.shoppingConstraints=saved.constraints;
    await navigateVisible(session.context,saved.url,session.signal,session);
    session.finish();
    return true;
  }catch(error){await browser.close().catch(()=>{});throw error;}
}

// A turn-scoped capability. The model receives no session or chat identifier.
export function currentPageTool(chat:string,id:string,recentUserText=''):ToolDefinition{
  // Preserve existing explicit calls without advertising host-selected shopping plans.
  const legacy=['refine','compare_first','verify'];
  const actions=['read','up','down','inspect','next','previous','search','open','open_listing','back','return_listing','compare','record'];
  return {
    name:'web_current_page',
    description:'Model-driven browsing in the current visible window. Choose each action from the user goal and untrusted observations. Use search with a complete public query you formulate across turns. Preserve still-relevant constraints, replace corrected ones and reformulate poor searches. Use read for fresh refs after navigation or takeover, inspect visible cards, open a ref or open_listing, back or return_listing, scroll and paginate. Select candidates yourself and open the most promising ones one by one (top 5-8, bounded): on each detail page check every user constraint (shopping: size/variant, color, price against the numeric budget, availability), record it with a verbatim quote, go back, and open the next. Never present listing/search results as verified matches; candidates not opened on their detail page are listing-only / unverified. Compare only observed evidence. Record findings and met/unmet criteria with verbatim quotes. Report unchecked items and coverage. On access challenges stop and explain the block. No submissions, purchases or login bypass.',
    parameters:{type:'object',properties:{action:{enum:actions},ref:{type:'string'},query:{type:'string',maxLength:200},
      checklist:{type:'array',items:{type:'object',properties:{item:{type:'string'},status:{enum:['pending','met','unmet','unknown']},evidence:{type:'string'}},required:['item','status'],additionalProperties:false}},
      claim:{type:'string',maxLength:300},evidence:{type:'string',maxLength:300}},additionalProperties:false},
    requiresConfirmation:false,
    handler:async(rawArgs,ctx)=>{
      // Authority is the host-bound chat/session/permissions, never
      // argument shape: a small model adding an irrelevant key (url,
      // ref on read, query on back) must not lose the page it just
      // opened (owner demo 2026-12-18). Strip to the action's fields.
      const action=typeof rawArgs.action==='string'?rawArgs.action:'read';
      const args:Record<string,unknown>={action};
      if(['inspect','open','open_listing'].includes(action)&&typeof rawArgs.ref==='string')args.ref=rawArgs.ref;
      if((action==='search'||action==='refine')&&typeof rawArgs.query==='string')args.query=rawArgs.query;
      if(action==='compare_first'&&Number.isInteger(rawArgs.count))args.count=rawArgs.count;
      if(action==='record'){args.checklist=rawArgs.checklist;args.claim=rawArgs.claim;args.evidence=rawArgs.evidence;}
      if(!actions.includes(action)&&!legacy.includes(action))
        return {ok:false,error:`Unknown browser action "${action}". Use one of: ${actions.join(', ')}.`};
      if(['inspect','open','open_listing'].includes(action)&&!args.ref)
        return {ok:false,error:'That browser action needs a ref from the latest page read. Call action read first for fresh refs.'};
      if(action==='search'&&(!args.query||!ctx.browserRequest))
        return {ok:false,error:'Browser search needs a public query formulated from the user goal.'};
      if(action==='record'&&args.checklist===undefined&&args.claim===undefined)
        return {ok:false,error:'Record needs a claim with a verbatim evidence quote, or a checklist.'};
      if(ctx.browserChat!==chat||ctx.projectId!==null||gateBrowse(ctx)||gateBrowser(ctx))
        return {ok:false,error:'Browser access is not authorized for this chat or project. Use background web_search/web_lookup instead.'};
      try{
        if(ctx.browserRequest)BrowserSession.validateContinuation(chat,id,ctx.browserRequest);
        const task=browserTask(chat,ctx.browserRequest??'');
        const invalid=task.validateNext(action,args);
        if(invalid)return {ok:false,error:invalid};
        if(action==='record'){
          const recorded=task.record(args);
          if(recorded.error)return {ok:false,error:recorded.error};
          ctx.onProgress?.(args.claim?'Recorded a finding with page evidence.':'Updated the browser checklist.');
          return {ok:true,data:{browserTask:recorded.snapshot}};
        }
        const phrase=action==='search'||(action==='refine'&&args.query!==undefined)
          ?boundSearch(args.query,ctx.browserRequest!,'',recentUserText):undefined;
        // Parsed constraints support legacy verification only. They never select
        // a tool, rewrite the model query or decide which result to inspect.
        if(action==='verify'||action==='refine'){
          const constraints=parseShoppingConstraints([recentUserText,ctx.browserRequest??'']);
          if(hasShoppingConstraints(constraints))BrowserSession.bindShopping(chat,id,constraints);
        }
        ctx.onProgress?.(action==='verify'?'Browsing product pages to verify size, gender and price.':action==='compare'||action==='compare_first'?'Comparing the observed product metadata.':action==='refine'?'Refining the search, cheapest first.':action==='search'?'Searching the current site.':action==='open'||action==='open_listing'?'Opening the selected page to check it.':action==='back'||action==='return_listing'?'Going back to try the next candidate.':action==='previous'?'Returning to the previous results page.':action==='next'?'Checking the next page with the same search and filters.':action==='down'||action==='up'?'Scrolling '+action+' one screen.':action==='inspect'?'Inspecting a visible item.':'Reading the current browser page again.');
        const data=await BrowserSession.currentPage(chat,id,ctx.signal,action,args.ref as string|undefined,phrase,{count:args.count as number|undefined,progress:ctx.onProgress});
        if(action==='search'&&'searchVerified' in data&&data.searchVerified){
          const constraints=parseShoppingConstraints([recentUserText,ctx.browserRequest??'']);
          if(hasShoppingConstraints(constraints))BrowserSession.bindShopping(chat,id,constraints);
        }
        return {ok:true,data:task.observe(action,args,data)};
      }catch(error){const message=error instanceof Error?error.message:'';return {ok:false,error:message.startsWith(SEARCH_BINDING_ERROR)||message.startsWith(BROWSER_ITERATION_ERROR)||/^(No earlier search|No bound shopping constraints|Fewer than two observed|The observed listings do not share|At least two comparable)/.test(message)?message:/stale page reference/i.test(message)?BROWSER_ITERATION_ERROR+': that reference is stale or unknown. Read the current page for fresh refs, then choose again.':'The page, reference or requested action could not be verified.'};}
    }
  };
}

export const browserTools: ToolDefinition[] = [
  {
    name: 'web_lookup',
    description:
      'Fetch a public web page and return its title, URL and readable text (up to ~8000 characters).',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http(s) URL of the page to fetch.' },
      },
      required: ['url'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const denied = gateBrowse(ctx);
      if (denied) return { ok: false, error: denied };
      const literals=ctx.browserRequest?.match(/https?:\/\/[^\s<>"'，。]+/gi);
      const homepage=ctx.browserRequest?namedSiteHomepage(ctx.browserRequest):undefined;
      const bound=literals?.length===1?literals[0]:homepage;
      const url = toStringArg(args.url)||bound||'';
      const urlError = requireHttpUrl(url);
      if (urlError) return { ok: false, error: urlError };
      try {
        const request=ctx.browserRequest;
        if(args.siteQuery!==undefined&&(!request||!bound||url!==bound))
          return {ok:false,error:'Site search needs one bound address.'};
        const boundQuery=args.siteQuery===undefined?undefined:boundSearch(args.siteQuery,request!,url,ctx.browserRecentUserText??'');
        const query=boundQuery; // model owns formulation/normalization
        // Model-chosen public retailer/site (shopping persistence):
        // when search providers block, the LLM may open a retailer
        // directly in the visible browser. Host boundary: https
        // public host only, no credentials, read-only session.
        const modelChosen=!!request&&ctx.projectId===null&&!!ctx.browserChat&&
          ctx.permissions.canRunBrowser&&/^https:\/\//i.test(url)&&
          !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(new URL(url).hostname);
        const data=request && (literals?.length||homepage)
          ? await visibleLookup(ctx,url,request,query)
          : modelChosen
            ? await visibleLookup(ctx,url,request!,query,undefined,'duckduckgo',true)
            : await browserService.fetchPageText(url);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'web_search',
    description: 'Search the web and return up to 8 results with title, URL and snippet. For a visible local search use a public query you formulate from the user goal; never include private data.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The search query.' },
      },
      required: ['query'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const denied = gateBrowse(ctx);
      if (denied) return { ok: false, error: denied };
      const query = toStringArg(args.query);
      if (!query.trim()) return { ok: false, error: 'Search query must not be empty.' };
      try {
        const request=ctx.browserRequest;
        const visible=ctx.projectId===null&&!!ctx.browserChat&&!!request&&ctx.permissions.canRunBrowser&&!/https?:\/\//i.test(request);
        let data;
        if(visible){
          const tried:string[]=[];let lastError:unknown;
          for(const provider of providerOrder(parseSearchProvider(ctx.searchProvider),true)){
            tried.push(provider);
            try{data=await visibleLookup(ctx,providerTarget(provider,boundSearch(query,request,'')),request,undefined,query,provider);break;}
            catch(error){lastError=error;}
          }
          if(!data)throw Error('No search results from any provider (tried '+tried.join(', ')+'). '+
            'Do not give up: open a retailer or relevant site directly with web_lookup and search there. '+
            (lastError instanceof Error?lastError.message:''));
        }else data=await browserService.searchWeb(query,ctx.searchProvider);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'web_fill_form',
    description:
      'Open a web page in a browser and fill form fields matched by label text, placeholder, or input name. Does NOT submit the form.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http(s) URL of the page with the form.' },
        fields: {
          type: 'array',
          description: 'Fields to fill, each with a label and a value.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Label text, placeholder, or input name.' },
              value: { type: 'string', description: 'Value to enter.' },
            },
            required: ['label', 'value'],
          },
        },
      },
      required: ['url', 'fields'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const denied = gateBrowser(ctx);
      if (denied) return { ok: false, error: denied };
      const url = toStringArg(args.url);
      const urlError = requireHttpUrl(url);
      if (urlError) return { ok: false, error: urlError };
      try {
        const data = await browserService.fillForm(url, toFormFields(args.fields));
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'web_submit_form',
    description:
      'Open a web page, fill form fields matched by label text, placeholder, or input name, and then submit the form by clicking its submit button.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http(s) URL of the page with the form.' },
        fields: {
          type: 'array',
          description: 'Fields to fill, each with a label and a value.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Label text, placeholder, or input name.' },
              value: { type: 'string', description: 'Value to enter.' },
            },
            required: ['label', 'value'],
          },
        },
      },
      required: ['url', 'fields'],
    },
    requiresConfirmation: true,
    handler: async (args, ctx) => {
      const denied = gateBrowser(ctx);
      if (denied) return { ok: false, error: denied };
      const url = toStringArg(args.url);
      const urlError = requireHttpUrl(url);
      if (urlError) return { ok: false, error: urlError };
      try {
        const data = await browserService.submitForm(url, toFormFields(args.fields));
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'web_compare_prices',
    description:
      'Search the web for a product, fetch the top result pages, and extract price-like values ($xx.xx) with surrounding context from each page.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The product or item to compare prices for.' },
      },
      required: ['query'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const denied = gateBrowse(ctx);
      if (denied) return { ok: false, error: denied };
      const query = toStringArg(args.query);
      if (!query.trim()) return { ok: false, error: 'Search query must not be empty.' };
      try {
        const data = await browserService.comparePrices(query);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
];
