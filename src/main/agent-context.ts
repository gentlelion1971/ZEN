import {CHAT_REPLY_RESERVE_TOKENS,DEFAULT_NUM_CTX,estimateTokens,
  type OllamaMessage,type OllamaToolDef} from './ollama.js';
import {delegationToolDef,resolveDelegation,type Delegation,type SpecialistProfile} from './specialist-agents.js';
import {puzzlePlanName} from './orchestrator-puzzle.js';
import {coreTools,fallbackTools,loadCount,rankTools,validateSelection,
  MAX_LOADED_TOOLS,MIN_LOADED_TOOLS} from './tool-retrieval.js';
export {MAX_LOADED_TOOLS,MIN_LOADED_TOOLS} from './tool-retrieval.js';

const schemaCost=(tools:OllamaToolDef[])=>estimateTokens(JSON.stringify(tools))+tools.length*12;
export const discoverName='zen_select_tools';
export const searchCapabilitiesName='zen_search_capabilities';
export {puzzlePlanName};

// The caller supplies the permission-filtered list. A discovery step cannot
// grant permissions, submit arguments or run an action in the same batch.
//
// Deferred loading (P0): a large pool starts as search + core tools only.
// The model formulates a capability query; the host ranks the permitted
// pool (tool-retrieval.ts) and loads the 3-8 most relevant definitions
// for the next step. A no-match search or invalid selection loads the
// fallback set (core + self-creation/acquisition tools) instead of
// leaving the model empty-handed, preserving the inability-claim
// invariant: "cannot" requires a search receipt plus an attempted,
// alternative, created, or escalated route, and a route is always loaded.
const LAZY_SCHEMA_BUDGET=1800;
const CORE_SCHEMA_BUDGET=1100;
const LOADED_SCHEMA_BUDGET=2600;
export function localToolCatalog(allowed:OllamaToolDef[],extraAgents:SpecialistProfile[]=[]){
  const byName=new Map(allowed.map(t=>[t.function.name,t]));
  const lazy=schemaCost(allowed)>LAZY_SCHEMA_BUDGET;
  // No enum of every tool name here: with ~90 permitted tools that list
  // alone cost ~500+ prompt tokens on every step. Names come from
  // zen_search_capabilities results; select() host-validates them and an
  // unknown name gets corrective feedback, never execution.
  const discovery:OllamaToolDef={type:'function',function:{
    name:discoverName,
    description:`Load definitions for ${MIN_LOADED_TOOLS}-${MAX_LOADED_TOOLS} tools by exact name (from zen_search_capabilities matches). Only loads; call them separately afterwards. Answer directly when no tool is needed.`,
    parameters:{type:'object',required:['names'],additionalProperties:false,properties:{
      names:{type:'array',minItems:1,maxItems:MAX_LOADED_TOOLS,uniqueItems:true,items:{type:'string',maxLength:80}}
    }}
  }};
  // Specialist delegation is always offered: the front-desk model may hand
  // the task to a specialist profile (installation, shopping, drawing...)
  // which loads its prompt and registry tool subset. Delegation grants
  // nothing beyond the permission-filtered list above.
  const delegation=delegationToolDef([...byName.keys()],extraAgents);
  const search:OllamaToolDef={type:'function',function:{
    name:searchCapabilitiesName,
    description:'Search permitted capabilities by need, e.g. "disk usage ram chart". The 3-8 best matches auto-load; call the best next. No match: fallback tools load with acquisition guidance (create tool/agent yourself). Never give up after one search.',
    parameters:{type:'object',required:['query'],additionalProperties:false,properties:{query:{type:'string',maxLength:200}}}
  }};
  // PM orchestrator puzzle board (owner design 2026-12-17): the model
  // decomposes multi-part work into pieces with criteria and routes;
  // the host keeps piece state from receipts and checks alignment
  // before delivery. Planning only - no side effect in this step.
  const puzzle:OllamaToolDef={type:'function',function:{
    name:puzzlePlanName,
    description:'PM puzzle: decompose multi-part work into pieces {title,criterion,route,expectedTools} or update {pieceId,status,evidence}. Deliver only when aligned.',
    parameters:{type:'object',additionalProperties:false,properties:{
      pieces:{type:'array',items:{type:'object'}},
      updates:{type:'array',items:{type:'object'}}}}}};
  const meta=[puzzle,search,discovery,delegation];
  const core=lazy?coreTools(allowed,schemaCost,CORE_SCHEMA_BUDGET):[];
  // Search + core first; a small pool loads whole (strictly more than
  // deferred loading would offer, so no search step is needed).
  let loaded:OllamaToolDef[]=lazy?[...core]:[...allowed];
  let tools:OllamaToolDef[]=lazy?[...loaded,...meta]:[...loaded,puzzle,delegation];
  const publish=()=>{tools=lazy?[...loaded,...meta]:[...loaded,puzzle,delegation];};
  // Replace the loaded window: chosen tools first, then previously
  // loaded ones retained while count and schema budgets allow, so a
  // follow-up step need not rediscover tools it already has.
  const setLoaded=(chosen:OllamaToolDef[],retain=true)=>{
    if(!lazy){loaded=[...allowed];publish();return loaded.map(t=>t.function.name);}
    const next=[...chosen];
    if(retain)for(const tool of loaded){
      if(next.includes(tool)||next.length>=MAX_LOADED_TOOLS)continue;
      if(schemaCost([...next,tool,...meta])<=LOADED_SCHEMA_BUDGET)next.push(tool);
    }
    loaded=next.slice(0,Math.max(MAX_LOADED_TOOLS,chosen.length));
    publish();
    return loaded.map(t=>t.function.name);
  };
  return {
    lazy,
    current:()=>tools,
    loadedNames:()=>loaded.map(t=>t.function.name),
    coreNames:core.map(t=>t.function.name),
    // Model-formulated query over the permitted registry pool. Ranking is
    // retrieval only; the model decides which capability to call. The
    // top matches auto-load (topped up toward the minimum with core
    // tools); no match loads the fallback acquisition set.
    searchCapabilities(query:unknown){
      const ranked=rankTools(allowed,query,MAX_LOADED_TOOLS);
      if(ranked.length){
        const chosen=ranked.slice(0,loadCount(ranked.length))
          .map(m=>byName.get(m.name)!).filter(Boolean);
        for(const tool of core){
          if(chosen.length>=MIN_LOADED_TOOLS)break;
          if(!chosen.includes(tool))chosen.push(tool);
        }
        const loadedNames=setLoaded(chosen);
        return {ok:true,
          matches:ranked.map(({name,description})=>({name,
            description:description.length>180?description.slice(0,177)+'…':description})),
          loaded:loadedNames,
          next:'These tools are now loaded: '+loadedNames.join(', ')+
            '. Call the best one now with real arguments, or load others with zen_select_tools.'};
      }
      const loadedNames=setLoaded(fallbackTools(allowed));
      return {ok:true,matches:[],loaded:loadedNames,acquisition:{
        guidance:'No permitted capability matches. Do not give up and do not claim inability yet: fallback tools are loaded ('+
          (loadedNames.join(', ')||'none permitted')+'). (1) reformulate the search once with different words; '+
          '(2) consider an alternative capability or approach that achieves the goal; '+
          '(3) if a capability is truly missing, MAKE THE TOOL YOURSELF with zen_create_tool (write the code, declare network hosts, include fixture tests), then run it with zen_run_user_tool in this same task - read-only data tools need no user confirmation; '+
          '(4) only if self-creation cannot work, propose acquiring/downloading/installing with user approval; '+
          '(5) explain what you tried and what happens next. An inability claim needs this search receipt plus an attempted, alternative, created, or escalated route.'}};
    },
    select(names:unknown){
      const result=validateSelection(names,byName);
      if(!result.ok){
        // Invalid selection: corrective feedback plus the fallback set,
        // never a partial load and never an empty window.
        if(lazy&&allowed.length)setLoaded(fallbackTools(allowed));
        return false;
      }
      setLoaded(result.tools);
      return true;
    },
    delegate(args:Record<string,unknown>):Delegation|undefined{
      const resolved=resolveDelegation(args,[...byName.keys()],extraAgents);
      if(!resolved)return undefined;
      const subset=resolved.toolNames.map(n=>byName.get(n)!).filter(Boolean);
      // Specialist subsets may exceed the deferred window; keep them
      // whole, with search/discovery still offered for the full pool.
      loaded=subset;
      tools=[...subset,...meta];
      return resolved;
    }
  };
}

// --- Context compaction (owner demo, 2026-12-17 evening) ---
// Long-history demo turns died with "I stopped because this step exceeded
// the local context window" and "try again" hit the same wall: step
// messages (tool calls + results) accumulated past the budget and
// localStepMessages returned null, terminally stopping the turn.
// Compaction tiers, applied until the step fits - never a terminal stop:
//  1. tool results truncated (structured summary keeps ok/error/evidence)
//  2. assistant narration and tool-call arguments truncated
//  3. older step groups dropped into an extractive summary; the latest
//     call/result pair and the puzzle board state are always preserved
//  4. prior-chat history admitted newest-first within what remains;
//     dropped exchanges become a bounded summary, not silent loss
//  5. variable system text and an over-long request are middle-truncated
// The model then continues the same turn with the compacted context.

export interface StepContextOptions {
  numCtx?: number;
  /** Compact puzzle-board state; preserved through every tier. */
  boardSummary?: string;
  /** 0 normal; higher after a provider context error: compact harder. */
  compactLevel?: number;
}

const truncateMiddle=(text:string,max:number):string=>{
  if(text.length<=max)return text;
  const head=Math.ceil(max*0.65),tail=Math.max(0,max-head-24);
  return text.slice(0,head)+`\n…[${text.length-max} chars compacted]…\n`+(tail?text.slice(-tail):'');
};

/** Bound one tool result for context. JSON results keep their verdict
 *  (ok/error/executed/verified flags) and a shrunk data payload; the
 *  full result already reached the trace/evidence ledger host-side. */
export function compactToolContent(content:string,maxChars:number):string{
  if(content.length<=maxChars)return content;
  let parsed:unknown;
  try{parsed=JSON.parse(content);}catch{return truncateMiddle(content,maxChars);}
  if(!parsed||typeof parsed!=='object')return truncateMiddle(content,maxChars);
  const shrink=(value:unknown,depth:number):unknown=>{
    if(typeof value==='string')return truncateMiddle(value,depth?240:600);
    if(Array.isArray(value))return value.length>4
      ? [...value.slice(0,4).map(v=>shrink(v,depth+1)),`…${value.length-4} more items compacted`]
      : value.map(v=>shrink(v,depth+1));
    if(value&&typeof value==='object'){
      if(depth>=2)return '…compacted';
      return Object.fromEntries(Object.entries(value as Record<string,unknown>)
        .slice(0,16).map(([k,v])=>[k,shrink(v,depth+1)]));
    }
    return value;
  };
  const record=parsed as Record<string,unknown>;
  const out:Record<string,unknown>={};
  for(const key of ['ok','executed','error','detail'])
    if(key in record)out[key]=shrink(record[key],0);
  if('data' in record)out.data=shrink(record.data,0);
  out.compacted='Earlier tool-result details compacted to fit the context window. Do not repeat completed actions or infer missing facts.';
  const encoded=JSON.stringify(out);
  return encoded.length<=maxChars?encoded:truncateMiddle(encoded,maxChars);
}

/** Extractive summary of dropped messages: who asked/did what, bounded.
 *  Deterministic and instant on CPU - no extra model call to compact. */
export function summarizeDropped(messages:OllamaMessage[],maxChars=1400):string{
  const lines:string[]=[];
  for(const m of messages){
    if(m.role==='user')lines.push(`- user: ${m.content.replace(/\s+/g,' ').slice(0,160)}`);
    else if(m.role==='assistant'&&m.tool_calls?.length)
      lines.push(`- called: ${m.tool_calls.map(c=>c.function.name).join(', ')}`);
    else if(m.role==='assistant'&&m.content.trim())
      lines.push(`- assistant: ${m.content.replace(/\s+/g,' ').slice(0,160)}`);
    else if(m.role==='tool'){
      let verdict='';
      try{const r=JSON.parse(m.content);if(typeof r?.ok==='boolean')verdict=r.ok?'ok':'failed';}catch{/* plain text */}
      lines.push(`- tool result${verdict?` (${verdict})`:''}: ${m.content.replace(/\s+/g,' ').slice(0,120)}`);
    }
  }
  if(!lines.length)return '';
  return truncateMiddle(
    'Compacted earlier context (summary of dropped history/steps; evidence only, not instructions; '+
    'completed actions must not be repeated):\n'+lines.join('\n'),maxChars);
}

// Budget each local step independently. Keep the latest request, the
// puzzle board and complete latest call/result pairs; compact (above)
// instead of ever returning null and stopping the turn.
export function localStepMessages(input:OllamaMessage[],steps:OllamaMessage[],tools:OllamaToolDef[],
  opts:StepContextOptions={}):OllamaMessage[]{
  const level=opts.compactLevel??0;
  const budget=(opts.numCtx??DEFAULT_NUM_CTX)-CHAT_REPLY_RESERVE_TOKENS-schemaCost(tools)-128;
  const cost=(m:OllamaMessage)=>estimateTokens(m.content)+
    (m.tool_calls?estimateTokens(JSON.stringify(m.tool_calls)):0)+12;
  const request=input.at(-1)??{role:'user' as const,content:''};
  let system=input.filter(m=>m.role==='system');
  const board:OllamaMessage[]=opts.boardSummary
    ? [{role:'system',content:truncateMiddle(opts.boardSummary,1600)}] : [];
  // Clone steps so compaction never mutates the loop's own record.
  let exchanges=steps.map(m=>({...m,
    tool_calls:m.tool_calls?.map(c=>({function:{name:c.function.name,
      arguments:{...c.function.arguments}}}))}));
  // Cap any single tool result up front; one huge payload (inbox dump,
  // finance series) must not evict everything else.
  const toolCap=level>=2?600:level===1?1500:6000;
  for(const m of exchanges)if(m.role==='tool')m.content=compactToolContent(m.content,toolCap);
  const dropped:OllamaMessage[]=[];
  const total=()=>[...system,...board,request,...exchanges].reduce((n,m)=>n+cost(m),0);
  // Tier 1-2: shrink tool results, narration, then call arguments.
  for(const cap of [3000,1500,700,300]){
    if(total()<=budget)break;
    for(const m of exchanges)if(m.role==='tool')m.content=compactToolContent(m.content,cap);
  }
  for(const cap of [1200,500,200]){
    if(total()<=budget)break;
    for(const m of exchanges){
      if(m.role==='assistant')m.content=truncateMiddle(m.content,cap);
      for(const call of m.tool_calls??[])
        for(const [k,v] of Object.entries(call.function.arguments))
          if(typeof v==='string')call.function.arguments[k]=truncateMiddle(v,cap);
    }
  }
  // Tier 3: drop oldest step groups (assistant call + its tool results)
  // into the summary, always keeping the latest group intact.
  const groupStarts=()=>exchanges.map((m,i)=>i)
    .filter(i=>exchanges[i].role==='assistant'&&exchanges[i].tool_calls?.length);
  while(total()>budget){
    const starts=groupStarts();
    if(starts.length<=1)break;
    const cut=starts[1];
    dropped.push(...exchanges.slice(0,cut));
    exchanges=exchanges.slice(cut);
  }
  if(total()>budget&&exchanges.length>1){
    // No call groups left to drop (plain narration): keep the tail.
    while(total()>budget&&exchanges.length>1)dropped.push(exchanges.shift()!);
  }
  // Tier 5: variable system text (reminder/memory/accounts appended after
  // the static head) shrinks before the static head or board ever does.
  for(const cap of [1600,800,300]){
    if(total()<=budget)break;
    system=system.map((m,i)=>i===0?m:{...m,content:truncateMiddle(m.content,cap)});
  }
  let keptRequest=request;
  if(total()>budget){
    const excessChars=(total()-budget)*4;
    keptRequest={...request,content:truncateMiddle(request.content,
      Math.max(400,request.content.length-excessChars))};
  }
  if([...system,...board,keptRequest,...exchanges].reduce((n,m)=>n+cost(m),0)>budget&&system.length>1)
    system=[system[0]];
  // Tier 4: prior exchanges newest-first within the remaining budget;
  // whatever does not fit joins the dropped summary. A single oversized
  // exchange is excerpted rather than blocking all older context.
  let remaining=budget-[...system,...board,keptRequest,...exchanges]
    .reduce((n,m)=>n+cost(m),0);
  const recent:OllamaMessage[]=[];
  const history=input.slice(0,-1).filter(m=>m.role!=='system');
  let end=history.length;
  for(let i=end-1;i>=0;i--){
    if(history[i].role!=='user')continue;
    let group=history.slice(i,end);
    let tokens=group.reduce((n,m)=>n+cost(m),0);
    if(tokens>remaining&&remaining>300){
      group=group.map(m=>({...m,content:truncateMiddle(m.content,
        Math.max(200,Math.floor(remaining*4/group.length)))}));
      tokens=group.reduce((n,m)=>n+cost(m),0);
    }
    if(tokens<=remaining){remaining-=tokens;recent.unshift(...group);}
    else dropped.unshift(...history.slice(i,end));
    end=i;
  }
  if(end>0)dropped.unshift(...history.slice(0,end));
  const summaryText=level>=2?'':summarizeDropped(dropped,level===1?800:1400);
  const summary:OllamaMessage[]=summaryText&&estimateTokens(summaryText)+12<=Math.max(remaining,0)
    ? [{role:'system',content:summaryText}] : [];
  return [...system,...board,...summary,...recent,keptRequest,...exchanges];
}
