import {CHAT_REPLY_RESERVE_TOKENS,DEFAULT_NUM_CTX,estimateTokens,
  type OllamaMessage,type OllamaToolDef} from './ollama.js';
import {delegationToolDef,resolveDelegation,type Delegation} from './specialist-agents.js';

const schemaCost=(tools:OllamaToolDef[])=>estimateTokens(JSON.stringify(tools))+tools.length*12;
export const discoverName='zen_select_tools';

// The caller supplies the permission-filtered list. A discovery step cannot
// grant permissions, submit arguments or run an action in the same batch.
export function localToolCatalog(allowed:OllamaToolDef[]){
  const byName=new Map(allowed.map(t=>[t.function.name,t]));
  const lazy=schemaCost(allowed)>1800;
  const discovery:OllamaToolDef={type:'function',function:{
    name:discoverName,
    description:'Select up to three tools needed for the current request. This only loads their definitions. Call them separately afterwards. Answer directly when no tool is needed.',
    parameters:{type:'object',required:['names'],additionalProperties:false,properties:{
      names:{type:'array',minItems:1,maxItems:3,uniqueItems:true,items:{type:'string',enum:[...byName.keys()]}}
    }}
  }};
  // Specialist delegation is always offered: the front-desk model may hand
  // the task to a specialist profile (installation, shopping, drawing...)
  // which loads its prompt and registry tool subset. Delegation grants
  // nothing beyond the permission-filtered list above.
  const delegation=delegationToolDef([...byName.keys()]);
  let tools=lazy?[discovery,delegation]:[...allowed,delegation];
  return {
    lazy,
    current:()=>tools,
    select(names:unknown){
      if(!Array.isArray(names)||!names.length||names.length>3||
         new Set(names).size!==names.length||!names.every(n=>typeof n==='string'&&byName.has(n)))return false;
      const selected=names.map(n=>byName.get(n)!);
      // Keep prior definitions when the bounded window has room. Present
      // actions first so the next inference need not rediscover the same tool.
      for(const tool of tools){
        if(tool===discovery||tool===delegation||selected.includes(tool)||selected.length>=3)continue;
        if(schemaCost([...selected,tool,discovery,delegation])<=1800)selected.push(tool);
      }
      tools=[...selected,discovery,delegation];
      return true;
    },
    delegate(args:Record<string,unknown>):Delegation|undefined{
      const resolved=resolveDelegation(args,[...byName.keys()]);
      if(!resolved)return undefined;
      const subset=resolved.toolNames.map(n=>byName.get(n)!).filter(Boolean);
      tools=[...subset,discovery,delegation];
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
