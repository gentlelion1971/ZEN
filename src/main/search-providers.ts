// Multi-provider web search (owner 2026-12-17: "why DuckDuckGo not
// google.com?"). No single provider is a dead end: on block/empty the
// next provider runs, then direct retailer browsing. Respect provider
// terms: plain public GET search pages only, no CAPTCHA/access-control
// bypass - a blocked provider is skipped, never evaded.
export type SearchProvider='google'|'bing'|'duckduckgo'|'brave'|'mojeek';
export interface ProviderResult{url:string;title:string;snippet?:string}
export const SEARCH_PROVIDERS:SearchProvider[]=['google','bing','duckduckgo','brave','mojeek'];
export function parseSearchProvider(value:unknown):SearchProvider|'auto'{
  return typeof value==='string'&&(SEARCH_PROVIDERS as string[]).includes(value)
    ?value as SearchProvider:'auto';
}
/** Rotation order: preferred first, then the rest. Background fetch
 *  cannot use Google (it blocks automated fetches / requires JS), so
 *  background rotation excludes it; visible-browser rotation includes
 *  google.com first. */
export function providerOrder(preferred:SearchProvider|'auto',visible:boolean):SearchProvider[]{
  const base:SearchProvider[]=visible
    ?['google','bing','duckduckgo','brave']
    :['bing','brave','duckduckgo','mojeek'];
  if(preferred==='auto'||!base.includes(preferred))return base;
  return [preferred,...base.filter(p=>p!==preferred)];
}
export function providerTarget(provider:SearchProvider,phrase:string):string{
  const q=encodeURIComponent(phrase);
  switch(provider){
    case 'google':return `https://www.google.com/search?q=${q}`;
    case 'bing':return `https://www.bing.com/search?q=${q}`;
    case 'brave':return `https://search.brave.com/search?q=${q}`;
    case 'mojeek':return `https://www.mojeek.com/search?q=${q}`;
    default:return `https://lite.duckduckgo.com/lite/?q=${q}`;
  }
}
const strip=(html:string)=>html.replace(/<[^>]+>/g,' ')
  .replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'")
  .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/\s+/g,' ').trim();
function collect(html:string,pattern:RegExp,unwrap:(href:string)=>string):ProviderResult[]{
  const out:ProviderResult[]=[];const seen=new Set<string>();
  for(const match of html.matchAll(pattern)){
    const url=unwrap(match[1]);const title=strip(match[2]??'');
    if(!title||seen.has(url))continue;
    try{const u=new URL(url);if(!/^https?:$/.test(u.protocol))continue;}catch{continue;}
    seen.add(url);out.push({url,title});
    if(out.length>=8)break;
  }
  return out;
}
export function parseProviderResults(provider:SearchProvider,html:string):ProviderResult[]{
  if(provider==='bing')
    return collect(html,/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,h=>h);
  if(provider==='brave')
    return collect(html,/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*class="[^"]*(?:result-header|h-link)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi,h=>h);
  if(provider==='mojeek')
    return collect(html,/<a[^>]+class="title"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,h=>h);
  if(provider==='google')
    return collect(html,/<a[^>]+href="\/url\?q=([^"&]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi,
      h=>{try{return decodeURIComponent(h);}catch{return h;}});
  return collect(html,/<a[^>]+href="([^"]+)"[^>]*class='result-link'[^>]*>([\s\S]*?)<\/a>/gi,h=>{
    try{const u=new URL(h,'https://lite.duckduckgo.com');
      return u.searchParams.get('uddg')??h;}catch{return h;}
  });
}
/** A page that is a bot challenge / consent wall yields no results and
 *  the provider is skipped - never bypassed. */
export function looksBlocked(html:string):boolean{
  return /captcha|unusual traffic|are you a robot|verify you are human|consent\.google|before you continue/i.test(html);
}
