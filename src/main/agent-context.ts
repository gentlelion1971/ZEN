import {CHAT_REPLY_RESERVE_TOKENS,DEFAULT_NUM_CTX,estimateTokens,
  type OllamaMessage,type OllamaToolDef} from './ollama.js';
import {delegationToolDef,resolveDelegation,type Delegation,type SpecialistProfile} from './specialist-agents.js';
import {puzzlePlanName} from './orchestrator-puzzle.js';

const schemaCost=(tools:OllamaToolDef[])=>estimateTokens(JSON.stringify(tools))+tools.length*12;
export const discoverName='zen_select_tools';
export const searchCapabilitiesName='zen_search_capabilities';
export {puzzlePlanName};

// The caller supplies the permission-filtered list. A discovery step cannot
// grant permissions, submit arguments or run an action in the same batch.
export function localToolCatalog(allowed:OllamaToolDef[],extraAgents:SpecialistProfile[]=[]){
  const byName=new Map(allowed.map(t=>[t.function.name,t]));
  const lazy=schemaCost(allowed)>1800;
  // No enum of every tool name here: with ~90 permitted tools that list
  // alone cost ~500+ prompt tokens on every step. Names come from
  // zen_search_capabilities results; select() host-validates them and an
  // unknown name gets corrective feedback, never execution.
  const discovery:OllamaToolDef={type:'function',function:{
    name:discoverName,
    description:'Load definitions for up to three tools by exact name (from zen_search_capabilities matches). Only loads; call them separately afterwards. Answer directly when no tool is needed.',
    parameters:{type:'object',required:['names'],additionalProperties:false,properties:{
      names:{type:'array',minItems:1,maxItems:3,uniqueItems:true,items:{type:'string',maxLength:80}}
    }}
  }};
  // Specialist delegation is always offered: the front-desk model may hand
  // the task to a specialist profile (installation, shopping, drawing...)
  // which loads its prompt and registry tool subset. Delegation grants
  // nothing beyond the permission-filtered list above.
  const delegation=delegationToolDef([...byName.keys()],extraAgents);
  const search:OllamaToolDef={type:'function',function:{
    name:searchCapabilitiesName,
    description:'Search permitted capabilities by need, e.g. "disk usage ram chart". Matches auto-load; call the best next. No match: acquisition guidance (create tool/agent yourself). Never give up after one search.',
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
  let tools=lazy?[puzzle,search,discovery,delegation]:[...allowed,puzzle,delegation];
  return {
    lazy,
    current:()=>tools,
    // Model-formulated query over the permitted registry pool. Ranking is
    // retrieval only; the model decides which capability to load and call.
    searchCapabilities(query:unknown){
      const terms=String(query??'').toLowerCase().match(/[a-z0-9]+/g)??[];
      const scored=allowed.map(t=>{
        const hay=`${t.function.name.replace(/_/g,' ')} ${t.function.description??''}`.toLowerCase();
        const score=terms.reduce((n,term)=>n+(hay.includes(term)?1:0),0);
        return {name:t.function.name,description:t.function.description??'',score};
      }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,8);
      if(scored.length)return {ok:true,matches:scored.map(({name,description})=>({name,description:description.length>180?description.slice(0,177)+'…':description})),
        next:'Load the needed capabilities with zen_select_tools, then call them with real arguments.'};
      return {ok:true,matches:[],acquisition:{
        guidance:'No permitted capability matches. Do not give up: (1) reformulate the search once with different words; (2) consider an alternative capability or approach that achieves the goal; (3) if a capability is truly missing, MAKE THE TOOL YOURSELF with zen_create_tool (write the code, declare network hosts, include fixture tests), then run it with zen_run_user_tool in this same task - read-only data tools need no user confirmation; (4) only if self-creation cannot work, propose acquiring/downloading/installing with user approval; (5) explain what you tried and what happens next. Never give up while self-creation is untried.'}};
    },
    select(names:unknown){
      if(!Array.isArray(names)||!names.length||names.length>3||
         new Set(names).size!==names.length||!names.every(n=>typeof n==='string'&&byName.has(n)))return false;
      const selected=names.map(n=>byName.get(n)!);
      // Keep prior definitions when the bounded window has room. Present
      // actions first so the next inference need not rediscover the same tool.
      for(const tool of tools){
        if(tool===discovery||tool===search||tool===delegation||tool===puzzle||selected.includes(tool)||selected.length>=3)continue;
        if(schemaCost([...selected,tool,puzzle,search,discovery,delegation])<=1800)selected.push(tool);
      }
      tools=[...selected,puzzle,search,discovery,delegation];
      return true;
    },
    delegate(args:Record<string,unknown>):Delegation|undefined{
      const resolved=resolveDelegation(args,[...byName.keys()],extraAgents);
      if(!resolved)return undefined;
      const subset=resolved.toolNames.map(n=>byName.get(n)!).filter(Boolean);
      tools=[...subset,puzzle,search,discovery,delegation];
      return resolved;
    }
  };
}

// Budget each local step independently. Keep the latest request and complete
// call/result pairs. Historical tool payloads may be replaced by status
// receipts, but never silently truncate a fresh result or replay a call.
export function localStepMessages(input:OllamaMessage[],steps:OllamaMessage[],tools:OllamaToolDef[]){
  const budget=DEFAULT_NUM_CTX-CHAT_REPLY_RESERVE_TOKENS-schemaCost(tools)-128;
  const cost=(m:OllamaMessage)=>estimateTokens(m.content)+
    (m.tool_calls?estimateTokens(JSON.stringify(m.tool_calls)):0)+12;
  const request=input.at(-1);
  if(!request)return null;
  const required=input.filter(m=>m.role==='system'||m===request);
  const exchanges=steps.slice();
  let remaining=budget-required.reduce((n,m)=>n+cost(m),0)-steps.reduce((n,m)=>n+cost(m),0);
  let latest=steps.length-1;
  while(latest>=0 && !steps[latest].tool_calls?.length)latest--;
  for(let i=0;remaining<0 && i<latest;i++){
    const m=exchanges[i];
    if(m.role!=='tool'||m.content.length<300)continue;
    let result;
    try{result=JSON.parse(m.content);}catch{continue;}
    if(!result||typeof result.ok!=='boolean')continue;
    // Preserve effect evidence through compaction. A successful definition
    // lookup or an unverified OS request is not a completed operation.
    const evidence:Record<string,boolean>={};
    for(const key of ['verified','navigationVerified','outcomeVerified']){
      if(typeof result.data?.[key]==='boolean')evidence[key]=result.data[key];
    }
    const receipt={...m,content:JSON.stringify({ok:result.ok,
      ...(result.executed===false?{executed:false}:{}),
      ...(Object.keys(evidence).length?{data:evidence}:{}),
      omitted:'Earlier details omitted. Do not repeat completed actions or infer missing facts.'})};
    remaining+=cost(m)-cost(receipt);
    exchanges[i]=receipt;
  }
  if(remaining<0)return null;
  // Admit prior exchanges atomically. A detached assistant response
  // must not become the only evidence for a user's constraints.
  const recent:OllamaMessage[]=[];
  let end=input.length-1;
  for(let i=end-1;i>=0;i--){
    if(input[i].role!=='user')continue;
    const group=input.slice(i,end).filter(m=>m.role!=='system');
    const tokens=group.reduce((total,m)=>total+cost(m),0);
    if(tokens>remaining)break;
    remaining-=tokens;
    recent.unshift(...group);
    end=i;
  }
  return [...input.filter(m=>m.role==='system'),...recent,request,...exchanges];
}
