import {boundSearch,publicSearchTarget,searchSite,SEARCH_BINDING_ERROR} from '../browser-search.js';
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

async function fetchDuckDuckGoLite(query: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(
      `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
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
      throw new Error(`DuckDuckGo Lite returned HTTP ${response.status}`);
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

  /** Search the web via DuckDuckGo Lite (no API key). Returns up to 8 results. */
  async searchWeb(query: string): Promise<SearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) throw new Error('Search query must not be empty.');
    let html: string;
    try {
      html = await fetchDuckDuckGoLite(trimmed);
    } catch {
      // Plain fetch failed (blocked or network error); fall through with an
      // empty page so the Chromium fallback below is attempted.
      html = '';
    }
    let results = parseDuckDuckGoLite(html);
    if (results.length === 0) {
      // The plain fetch may have been blocked or returned a challenge page;
      // retry through Chromium and parse the rendered DOM instead.
      let browser: Browser | null = null;
      try {
        browser = await launchBrowser();
        const page = await browser.newPage();
        await page.goto(
          `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(trimmed)}`,
          { timeout: PAGE_TIMEOUT_MS, waitUntil: 'domcontentloaded' },
        );
        const renderedHtml = await page.content();
        results = parseDuckDuckGoLite(renderedHtml);
      } finally {
        await browser?.close().catch(() => undefined);
      }
    }
    if (results.length === 0) {
      // An empty result list used to come back as a success, and the
      // model then told the user it "couldn't find any information"
      // (v0.2.23: DuckDuckGo Lite serves its bot-challenge page to
      // automated fetches, so both attempts can return zero parseable
      // results). Fail loudly instead: the trace shows web_search
      // failed with the reason, and the reply carries the exact error.
      throw new Error(
        `Web search for "${trimmed}" returned no results. DuckDuckGo may be blocking automated searches right now — try a different query, or try again in a minute.`,
      );
    }
    return results;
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
async function visibleLookup(ctx:ToolContext,url:string,request:string,query?:string,publicSearch?:string){
  if(!ctx.permissions.canRunBrowser||!ctx.permissions.canBrowseWeb||ctx.projectId!==null)throw Error('Browser automation is disabled for this chat.');
  const target=new URL(url);
  if(target.username||target.password)throw Error('Credentials in URLs are not allowed.');
  if(publicSearch!==undefined && (query!==undefined || publicSearchTarget(publicSearch,request)!==url))
    throw Error('The public search destination could not be bound.');
  const specs=systemBrowserSpecs().filter(spec=>spec.channel);
  const eligible=(label?:string)=>{
    try{
      if(publicSearch!==undefined)validateBrowserChoice(request,label);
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
        return parseDuckDuckGoLite(html);
      });
      if(!results.length)throw Error('No search results were verified. The provider may be blocking automation.');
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
  const actions=['read','up','down','inspect','next','previous','search','refine','compare_first','open','open_listing','back','return_listing','compare','verify','record'];
  return {
    name:'web_current_page',
    description:'Model-driven browsing on the already-open visible site. Each call returns structured page feedback (observation plus browserTask goal/checklist/findings/coverage); decide the next step from it and keep iterating until the goal is met or candidates/steps are exhausted - do not stop at a search-results list when the task needs checking individual pages. Use for every follow-up on this site, including searching it for an item: action search with a query you formulate yourself from the user constraints across recent messages (normalize spelling/plurals freely; keep item, gender, size, color; budget is a maximum to verify against observed prices, not a keyword; do not invent brands or specifics the user did not give) reuses this window. If results are poor or empty, reformulate and search again yourself. Actions: search, open (any fresh visible ref), open_listing (ref marked listing), back, return_listing, next/previous pagination, read/up/down/inspect, compare observed detail metadata (including offers carried from another site in this shopping task), and record (update the free-form checklist and/or record a finding claim with a verbatim evidence quote from an observed page). Record findings as you verify them; finish only with recorded evidence or an honest exhausted-coverage statement. Deterministic shopping fallbacks: after a product search, action verify opens each candidate detail page, checks size/gender/price/availability against the bound constraints, records verified matches, rejects with reasons, and returns to results (bounded) - report verified matches separately from unverified near matches with the coverage note and never present search-result listings as verified. Use refine when the user asks for cheaper or otherwise refined results: it keeps every earlier constraint, optionally appends query words the user just typed, re-searches and applies the site price sort when verifiable. Use compare_first with count (2-5, default 3) when the user asks to compare the first N listings: the host opens those detail pages and compares observed offers. No arbitrary clicks, submissions, add-to-cart, purchases or login bypass. Use fresh refs after navigation or takeover.',
    parameters:{type:'object',properties:{action:{enum:actions},ref:{type:'string'},query:{type:'string',maxLength:120},count:{type:'integer',minimum:2,maximum:5},
      checklist:{type:'array',items:{type:'object',properties:{item:{type:'string'},status:{enum:['pending','met','unmet','unknown']},evidence:{type:'string'}},required:['item','status'],additionalProperties:false}},
      claim:{type:'string',maxLength:300},evidence:{type:'string',maxLength:300}},additionalProperties:false},
    requiresConfirmation:false,
    handler:async(args,ctx)=>{
      const action=args.action??'read';
      const keys=Object.keys(args);
      if(typeof action!=='string'||!actions.includes(action)||
         (['inspect','open','open_listing'].includes(action)?typeof args.ref!=='string'||!args.ref:args.ref!==undefined)||
         (action==='search'?typeof args.query!=='string'||!ctx.browserRequest:
          action==='refine'?(args.query!==undefined&&(typeof args.query!=='string'||!ctx.browserRequest)):args.query!==undefined)||
         (action==='compare_first'?(args.count!==undefined&&(!Number.isInteger(args.count)||(args.count as number)<2||(args.count as number)>5)):args.count!==undefined)||
         (action==='record'?(args.checklist===undefined&&args.claim===undefined):(args.checklist!==undefined||args.claim!==undefined||args.evidence!==undefined))||
         ctx.browserChat!==chat||ctx.projectId!==null||gateBrowse(ctx)||gateBrowser(ctx)||keys.some(k=>!['action','ref','query','count','checklist','claim','evidence'].includes(k)))
        return {ok:false,error:'This turn cannot access the requested browser action.'};
      try{
        if(ctx.browserRequest)BrowserSession.validateContinuation(chat,id,ctx.browserRequest);
        const task=browserTask(chat,ctx.browserRequest??'');
        const invalid=task.validateNext(action,args);
        if(invalid)return {ok:false,error:invalid};
        if(action==='record'){
          const recorded=task.record(args);
          if(recorded.error)return {ok:false,error:recorded.error};
          ctx.onProgress?.('Recorded a finding with page evidence.');
          return {ok:true,data:{browserTask:recorded.snapshot}};
        }
        // Host binds shopping constraints from user text across turns and
        // builds the search query from them (gender/size/color/item
        // included, budget kept as a numeric cap), so a model query can no
        // longer drop size 7 or turn max $50 into a keyword. Refine keeps
        // the earlier phrase and appends only newly bound words.
        const constraints=parseShoppingConstraints([recentUserText,ctx.browserRequest??'']);
        let phrase:string|undefined;
        if(action==='search'||(action==='refine'&&args.query!==undefined)){
          const bound=boundSearch(args.query,ctx.browserRequest!,'',recentUserText);
          phrase=bound; // model-formulated query executes as-is; constraints only feed verify fallback
          if(hasShoppingConstraints(constraints))BrowserSession.bindShopping(chat,id,constraints);
        }else if((action==='verify'||action==='refine')&&hasShoppingConstraints(constraints)){
          BrowserSession.bindShopping(chat,id,constraints);
        }
        ctx.onProgress?.(action==='verify'?'Browsing product pages to verify size, gender and price.':action==='compare'||action==='compare_first'?'Comparing the observed product metadata.':action==='refine'?'Refining the search, cheapest first.':action==='search'?'Searching the current site.':action==='open'||action==='open_listing'?'Opening the selected page to check it.':action==='back'||action==='return_listing'?'Going back to try the next candidate.':action==='previous'?'Returning to the previous results page.':action==='next'?'Checking the next page with the same search and filters.':action==='down'||action==='up'?'Scrolling '+action+' one screen.':action==='inspect'?'Inspecting a visible item.':'Reading the current browser page again.');
        const data=await BrowserSession.currentPage(chat,id,ctx.signal,action,args.ref as string|undefined,phrase,{count:args.count as number|undefined,progress:ctx.onProgress});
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
        // Host builds the phrase from bound constraints so size/gender are
        // never dropped and max budget never becomes a search keyword.
        const constraints=parseShoppingConstraints([ctx.browserRecentUserText??'',request??'']);
        const query=boundQuery; // model owns formulation/normalization
        const data=request && (literals?.length||homepage)
          ? await visibleLookup(ctx,url,request,query)
          : await browserService.fetchPageText(url);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'web_search',
    description: 'Search the web and return up to 8 results with title, URL and snippet. For a visible local search use a short public search phrase quoted exactly from the current user request; never include private data.',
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
        const data=visible
          ? await visibleLookup(ctx,publicSearchTarget(query,request),request,undefined,query)
          : await browserService.searchWeb(query);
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
