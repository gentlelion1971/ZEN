import {excerpt,conversationText,type ContentEntry,type ContentRegistry,type ContentMessage,type ActiveTask} from './content-registry.js';
export type ContextScope = 'standalone'|'recent'|'task'|'search'|'all';
export type SourceMode = 'none'|'single'|'multiple'|'all';
export const contextScopes: ContextScope[] = ['standalone','recent','task','search','all'];
const terms=(s:string)=>new Set((s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]).filter(w=>w.length>2));
/** Recency and lexical relevance rank candidates, never classify an intent. */
export function rankHistory(entries:ContentEntry[],query:string):ContentEntry[]{
 const q=terms(query);const n=entries.length;
 return entries.map((entry,i)=>{const w=terms(entry.attachment?.filename??entry.text??'');let match=0;for(const t of q)if(w.has(t))match++;const relevance=q.size?match/q.size:0;return {entry,match,score:0.65*relevance+0.35*Math.exp(-(n-1-i)/8),i};}).filter(x=>x.match>0).sort((a,b)=>b.score-a.score||b.i-a.i).map(x=>x.entry);
}
/** The first intent request sees ONLY current-message entries. Historical bytes
 * remain in the archive, but are not offered without a semantic retrieval decision. */
export function scopedRegistry(registry:ContentRegistry,scope:ContextScope,query='',task?:ActiveTask):ContentRegistry {
 const current=registry.entries.filter(e=>e.current);const old=registry.entries.filter(e=>!e.current);
 const recentIds=[...new Set(old.map(e=>e.messageId))].slice(-4).reverse();
 const recent=recentIds.flatMap(id=>old.filter(e=>e.messageId===id));
 const linked=task?old.filter(e=>task.sourceIds.includes(e.id)||task.requestIds.includes(e.messageId)||e.messageId===task.lastResultId).reverse():[];
 const offered=scope==='standalone'?current:scope==='recent'?[...current,...recent]:scope==='task'?[...current,...recent,...linked.slice(0,8)]:[...current,...recent,...rankHistory(old,query).slice(0,8)];
 const unique=[...new Map(offered.map(e=>[e.ref,e])).values()];return {...registry,offered:unique,omitted:registry.entries.length-unique.length};
}
/** Limit working context, not archival data. Most recent messages win; selected
 * source documents are read in full by their dedicated executor, not this window. */
export function workingHistory<T extends ContentMessage>(history:T[],scope:ContextScope,task?:ActiveTask):T[]{
 if(scope==='standalone')return [];
 const ids=new Set(task&&scope==='task'?[...task.requestIds,task.lastResultId]:[]);
 const recent=history.filter(m=>m.role==='user'||m.role==='assistant').slice(-4);
 const older=history.filter(m=>ids.has(m.id)&&!recent.some(r=>r.id===m.id)).slice(-2);
 let remaining=4200;const out:T[]=[];
 for(const m of [...older,...recent].reverse()){if(remaining<200)break;const content=excerpt(conversationText(m),Math.min(1000,remaining));remaining-=content.length;out.push({...m,content,attachments:[]} as T);}
 return out.reverse();
}
export function plannerCandidates(installed:string[],preferred:string,selected:string):string[]{
 // The resident front desk remains lightweight. For semantic planning prioritize
 // a more capable installed model; do not download or select cloud models here.
 const known=['qwen3:8b','qwen3:4b','qwen2.5:7b','qwen3:14b','qwen3:1.7b'];
 return [...new Set([preferred,...known.slice(0,3),selected,...known.slice(3)])].filter(t=>t&&installed.includes(t)&&!/(?:[-:]cloud)(?:$|[-:])/i.test(t));
}
