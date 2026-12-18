// Shopping give-up guard (owner Windows 2026-12-17: boy shoes size 7,
// DuckDuckGo blocked repeatedly, model apologized, listed retailers for
// the user to visit, state Done). The LLM orchestrator owns the task;
// the host only checks receipts: if every web tool failed and the draft
// gives up while untried routes exist (other search providers, direct
// retailer browsing), send it back to ping-pong an alternative piece.
export interface Receipt{name:string;ok:boolean;summary:string}
const WEB_TOOLS=new Set(['web_search','web_lookup','web_current_page','web_compare_prices']);
const GIVE_UP=/\b(i apologize|i'?m unable|i cannot|i can'?t|unable to access|try again later|visit these|check these stores|recommend checking|would you like me to help with anything else)\b/i;
export function shoppingGiveUpProblem(content:string,receipts:Receipt[]):string|null{
  const web=receipts.filter(r=>WEB_TOOLS.has(r.name));
  if(!web.length||web.some(r=>r.ok))return null;
  if(!GIVE_UP.test(content))return null;
  return 'every web tool failed ('+web.map(r=>r.name).join(', ')+
    ') and the draft gives up, but untried routes remain';
}
export const SHOPPING_PERSISTENCE_GUIDANCE=
  'A blocked search provider is one incorrect puzzle piece, never the end: '+
  'rotate to the next provider (Google, Bing, DuckDuckGo, Brave), then open '+
  'retailer sites directly in the visible browser (for example Walmart or '+
  'Target) with web_lookup, search there with web_current_page, open '+
  'candidates one by one and verify size/variant, price and availability '+
  'on detail pages. Never finish with an apology and a list of stores for '+
  'the user to visit while an untried route exists; only report blocked '+
  'after providers and direct retailers were actually tried, naming each.';
