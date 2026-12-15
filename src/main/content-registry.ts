import {ActionEvidence,type ActionEffect} from './action-evidence.js';
export type ActionReceipt={tool:string;outcome:'failed'|'verified'|'reported';pages?:number};
import type { TaskKind } from './orchestrator.js';
import type { MessageAttachment } from './chat-attachments.js';
export interface ContentMessage {id:string;chatId?:string;role:string;content:string;attachments?:MessageAttachment[]}
export interface ContentEntry {id:string;ref:string;messageId:string;role:string;type:'text'|'attachment';current:boolean;text?:string;attachment?:MessageAttachment}
export interface ContentRegistry {entries:ContentEntry[];offered:ContentEntry[];current:ContentEntry;omitted:number}
export interface ActiveTask {
  recallIds?:string[];
  recallOffsets?:Record<string,number>;
  awaitingPhotoLanguage?:{extractText:boolean};
  attempts?:Array<{requestId:string;status:ActiveTask['status'];progress:ReturnType<ActionEvidence['snapshot']>}>;
  ledger?:ActionReceipt[];
  progress?:ReturnType<ActionEvidence['snapshot']>;
  kind:TaskKind;goal:string;requestIds:string[];sourceIds:string[];status:'running'|'done'|'stopped'|'error';lastResultId?:string;failure?:string;fileSearch?:{folder:string;query:string;scanned?:number;complete?:boolean;matches?:string[]};sourceInstruction?:string}
export function readActiveTask(raw:string):ActiveTask|undefined {try{const t=JSON.parse(raw);if(t&&typeof t.goal==='string'&&Array.isArray(t.requestIds)&&Array.isArray(t.sourceIds)&&typeof t.kind==='string'){if(!Array.isArray(t.recallIds)||!t.recallIds.every((id:unknown)=>typeof id==="string"))delete t.recallIds;if(!Array.isArray(t.attempts))delete t.attempts;if(!Array.isArray(t.ledger))delete t.ledger;return t;}}catch{}return undefined;}
// Old upload versions appended parser/OCR metadata to user messages. Preserve
// stored rows; expose only user-authored text as planner/chat context when an
// actual attachment exists. File content remains accessible via its own reference.
export function conversationText(row:ContentMessage):string {
 if(row.role!=='user'||!row.attachments?.length)return row.content;
 const indices=['\n\n[Photo taken with the camera.','\n\n[Uploaded file '].map(marker=>row.content.indexOf(marker)).filter(i=>i>=0);
 return indices.length?row.content.slice(0,Math.min(...indices)):row.content;
}
export function excerpt(s:string,max=350):string {return s.length<=max?s:s.slice(0,Math.floor(max*.65))+' … [preview only; full original retained] … '+s.slice(-Math.floor(max*.35));}
const words=(s:string)=>s.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu)??[];
/** References are stored as message IDs plus attachment storage paths; short aliases
 * are only a per-turn model interface. Full original content is never shortened. */
export function buildContentRegistry(history:ContentMessage[],current:ContentMessage,query:string,task?:ActiveTask):ContentRegistry {
 const entries:ContentEntry[]=[];let m=0,a=0;
 for(const row of [...history.filter(r=>!current.chatId||r.chatId===current.chatId),current]){
  if(row.role!=='user'&&row.role!=='assistant')continue;
  const now=row.id===current.id;
  entries.push({id:'message:'+row.id,ref:now?'current-message':`m${++m}`,messageId:row.id,role:row.role,type:'text',current:now,text:conversationText(row)});
  for(const item of row.attachments??[])entries.push({id:'attachment:'+row.id+':'+item.storedPath,ref:`a${++a}`,messageId:row.id,role:row.role,type:'attachment',current:now,attachment:item});
 }
 const currentEntry=entries.find(x=>x.current&&x.type==='text')!;
 const q=new Set(words(query).filter(x=>x.length>2));
 const relevant=(e:ContentEntry)=>[...new Set(words(e.attachment?.filename??e.text??''))].reduce((s,w)=>s+(q.has(w)?1:0),0);
 const recentText=entries.filter(x=>x.type==='text'&&!x.current).slice(-8).reverse();
 const historicalAttachments=entries.filter(x=>x.type==='attachment'&&!x.current);
 // Earlier attachments are metadata candidates, not input data. Rank by request
 // and recent activity; never inject old image bytes/OCR into unrelated turns.
 const historical=[...entries.filter(x=>!x.current&&!recentText.includes(x))].map((e,i)=>({e,score:relevant(e)+(task?.sourceIds.includes(e.id)?5:0),i})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.i-a.i).slice(0,8).map(x=>x.e);
 const offered=[...new Set([...entries.filter(x=>x.current),...recentText,...historical,...historicalAttachments.slice(-3)])];
 return {entries,offered,current:currentEntry,omitted:entries.length-offered.length};
}
export function catalogForPlanner(registry:ContentRegistry){return registry.offered.map(e=>({ref:e.ref,role:e.role,current:e.current,type:e.type,...(e.type==='text'?{preview:excerpt(e.text??'',e.current?700:360)}:{filename:e.attachment?.filename,mimeType:e.attachment?.mimeType})}));}
export function selectContent(registry:ContentRegistry,refs:string[]):ContentEntry[]{
 const selected=[...new Set(refs)].map(ref=>{const e=registry.offered.find(x=>x.ref===ref);if(!e)throw Error('Unknown content reference: '+ref);return e;});return selected;
}
export function taskForPlan(previous:ActiveTask|undefined,plan:{kind:TaskKind;requiredEffects?:ActionEffect[];goal?:string;continuation?:boolean;instruction?:string},user:ContentMessage,selected:ContentEntry[]):ActiveTask{
 const old=plan.continuation&&previous?.kind===plan.kind?previous:undefined;
 // Keep prior outcomes separate. A verified step from another turn must
 // never satisfy a newly requested effect, even on a retry.
 const requestId=old?.requestIds.at(-1);
 const attempts=old?.progress && requestId
   ? [...(old.attempts??[]),{requestId,status:old.status,progress:old.progress}].slice(-3)
   : old?.attempts;
 const progress=plan.kind==='computer'||plan.kind==='web'
   ? new ActionEvidence(plan.requiredEffects).snapshot() : undefined;
 return {attempts,progress,recallOffsets:old?.recallOffsets,recallIds:old?.recallIds?.slice(-4),ledger:old?.ledger?.slice(-12),kind:plan.kind,goal:plan.goal?.trim()||old?.goal||excerpt(user.content,1000),requestIds:[...new Set([...(old?.requestIds??[]),user.id])],sourceIds:selected.length?selected.map(x=>x.id):(old?.sourceIds??[]),status:'running',fileSearch:old?.fileSearch,sourceInstruction:plan.instruction||(old&&selected.some(e=>old.sourceIds.includes(e.id))?old.sourceInstruction:undefined)};
}
export function taskForPrompt(task:ActiveTask|undefined,history:ContentMessage[]){if(!task)return undefined;
 const original=task.requestIds.length>4?history.find(row=>row.role==='user'&&row.id===task.requestIds[0]):undefined;
 return {kind:task.kind,goal:excerpt(task.goal,700),status:task.status,
  originalRequest:original?excerpt(conversationText(original),500):undefined,
  priorAttempts:task.attempts?.slice(-3).map(({requestId,status,progress})=>{
    const message=history.find(row=>row.role==='user'&&row.id===requestId);
    return {request:message?excerpt(conversationText(message),240):undefined,status,progress};
  }),
  recentActions:task.ledger?.slice(-6),progress:task.progress,fileSearch:task.fileSearch,failure:task.failure?excerpt(task.failure,400):undefined,recentInstructions:task.requestIds.slice(-4).map(id=>{const m=history.find(x=>x.id===id);return m?excerpt(conversationText(m),500):undefined;}).filter(Boolean),previousResult:excerpt(history.find(x=>x.id===task.lastResultId)?.content??'',500)};}
/** Operational compatibility only: not a second semantic planner. */
export function resolveExecutionSources(plan:{kind:TaskKind;sourceRefs?:string[];sourceMode?:string},registry:ContentRegistry):ContentEntry[]{
 let refs=plan.sourceRefs??[];
 const currentFiles=registry.offered.filter(e=>e.current&&e.type==='attachment');
 if(!plan.sourceMode&&!refs.length&&currentFiles.length&&['file','vision','translate'].includes(plan.kind))refs=currentFiles.map(e=>e.ref);
 const selected=selectContent(registry,refs);
 if(plan.kind==='translate'&&!selected.length)throw Error('Choose the content to translate, including previous assistant answers when relevant.');
 if(plan.kind==='image'&&selected.some(e=>e.type==='attachment'))throw Error('Image generation cannot silently turn an attachment into a document task. If the request is to analyze or translate a source, select that operation instead.');
 if(selected.some(e=>e.type==='attachment')&&!['file','vision','translate','chat','computer'].includes(plan.kind))throw Error('Selected attachments are not supported by this execution capability.');
 return selected;
}
export function stripEdgeInstruction(source:string,instruction?:string):string {if(!instruction?.trim())return source;const quote=instruction.trim();const body=source.trim();if(body.startsWith(quote))return body.slice(quote.length).trim();if(body.endsWith(quote))return body.slice(0,-quote.length).trim();throw Error('Instruction must be an exact quote at a document edge');}
export function selectedText(entries:ContentEntry[],instruction?:string):string {return entries.filter(e=>e.type==='text').map(e=>e.current?stripEdgeInstruction(e.text??'',instruction):e.text??'').join('\n\n');}
export function noteFileSearch(task:ActiveTask,args:Record<string,unknown>,result:unknown):ActiveTask{const r=result as {data?:{scanned?:number;complete?:boolean;hits?:{path?:string}[]}};return {...task,fileSearch:{folder:String(args.folder??''),query:String(args.query??''),scanned:r.data?.scanned,complete:r.data?.complete,matches:r.data?.hits?.slice(0,5).flatMap(h=>typeof h.path==='string'?[h.path]:[])}};}

