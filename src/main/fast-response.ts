// ZEN: a bounded semantic front desk. It has no tools and cannot execute actions.
export type FastResponse = {answer:string; model:string; elapsedMs:number};
const format = {type:'object',required:['mode'],properties:{mode:{enum:['respond','delegate']},answer:{type:'string'}},additionalProperties:false};
export async function fastResponse(base:string, model:string, request:string, language:string, signal:AbortSignal, fetcher:typeof fetch=fetch):Promise<FastResponse|null> {
  // Bounds are admission controls, not keyword-based intent routing.
  if (!request.trim() || request.length>1200 || !model || language.length>80 || signal.aborted) return null;
  let url:URL;
  try {url=new URL(base);} catch {return null;}
  if (!['http:','https:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash) return null;
  const started=performance.now();
  try {
    const response=await fetcher(base.replace(/\/$/,'')+'/api/chat',{
      method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(6000)]),
      body:JSON.stringify({model,stream:false,think:false,keep_alive:-1,format,messages:[
        {role:'system',content:'You are a read-only conversational front desk. Return respond and a short answer ONLY for an unmistakably self-contained social exchange or simple stable factual question that needs no tools, prior conversation, personal data, external information, or action. Delegate every request to do something, every capability question, ambiguous reference, preference change, complex or high-stakes question, and any uncertainty. Never claim to have performed an action. Follow the requested reply language only when responding. If unsure, delegate.'},
        {role:'user',content:JSON.stringify({request,replyLanguage:language||'match user'})}],options:{num_ctx:2048,num_predict:192,temperature:0}}),
    });
    if(!response.ok||signal.aborted)return null;
    const result=await response.json() as {message?:{content?:string};done?:boolean;done_reason?:string;error?:string};
    if(result.error||result.done!==true||result.done_reason==='length')return null;
    const decision=JSON.parse(result.message?.content??'') as {mode?:string;answer?:unknown};
    if(decision?.mode!=='respond'||typeof decision.answer!=='string')return null;
    const answer=decision.answer.trim();
    if(!answer||answer.length>700||/<\/?think>/i.test(answer)||signal.aborted)return null;
    return {answer,model,elapsedMs:Math.round(performance.now()-started)};
  } catch {return null;}
}
