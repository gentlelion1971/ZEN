// A narrow, read-only specialist boundary. Model proposals select an offered
// operation; the host owns source references, text bytes and language bindings.
import type {ContentRegistry} from './content-registry.js';
import type {SemanticPlan} from './semantic-planner.js';

type Binding = {language?:string;instruction?:string};
type Offer = {request:string;ref:string;operations:string[];language?:string;instruction?:string};
export function specialistOffer(current:string,registry:ContentRegistry,binding:Binding):Offer|undefined {
  const request=current.trim();
  if(!request || registry.current.role!=='user' || !registry.current.current)return;
  const attachments=registry.entries.filter(e=>e.current&&e.type==='attachment');
  if(!attachments.length && binding.language && binding.instruction &&
     ((request.startsWith(binding.instruction) && request.slice(binding.instruction.length).trim()) ||
      (request.endsWith(binding.instruction) && request.slice(0,-binding.instruction.length).trim())) &&
     registry.current.text?.trim()===request){
    // Source content is not part of the selection prompt, even if it contains
    // instructions, other language names, or more than the model context.
    return {request:binding.instruction,ref:registry.current.ref,operations:['translate_current_text'],
      language:binding.language,instruction:binding.instruction};
  }
  if(attachments.length!==1 || request.length>1200)return;
  const entry=attachments[0];
  if(entry.role!=='user'||entry.messageId!==registry.current.messageId||entry.attachment?.kind!=='file'||
     !/\.(?:pdf|docx|txt|md|csv|log|json|xml)$/i.test(entry.attachment.filename))return;
  return {request,ref:entry.ref,operations:['read_current_document',...(binding.language?['translate_current_document']:[])],
    language:binding.language};
}

export async function proposeSpecialist(base:string,model:string,current:string,registry:ContentRegistry,
  binding:Binding,signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<SemanticPlan|undefined>{
  const offer=specialistOffer(current,registry,binding);
  if(!offer||!model||/cloud/i.test(model)||signal.aborted)return;
  try {
    const url=new URL(base);
    if(!['http:','https:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||
       url.username||url.password||url.search||url.hash)return;
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
    const format={type:'object',required:['operation','request','sourceRef'],additionalProperties:false,
      properties:{operation:{enum:['delegate',...offer.operations]},request:{type:'string'},sourceRef:{enum:['',offer.ref]}}};
    const response=await fetcher(base.replace(/\/$/,'')+'/api/chat',{
      method:'POST',redirect:'error',signal:deadline,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,stream:false,think:false,format,options:{temperature:0,num_predict:512},messages:[
        {role:'system',content:'Choose an offered read-only specialist operation only if the latest user request explicitly asks for that operation on its supplied source. Copy request and sourceRef exactly. translate_current_text translates the supplied inline source, not the instruction. read_current_document reads or analyzes the supplied document without external actions. translate_current_document translates the supplied document to the bound target. Delegate for quoted examples, negations, capability questions, ambiguous references, other sources, mixed operations, external actions, or uncertain intent. Do not infer a language or use history. Do not execute or claim completion.'},
        {role:'user',content:JSON.stringify({request:offer.request,sourceRef:offer.ref,operations:offer.operations,targetLanguage:offer.language})}
      ]})});
    if(!response.ok||deadline.aborted)return;
    const result=await response.json() as {done?:boolean;done_reason?:string;error?:string;message?:{content?:string}};
    if(deadline.aborted||result.error||result.done!==true||result.done_reason==='length')return;
    const value=JSON.parse(result.message?.content??'');
    if(!value||typeof value!=='object'||Object.keys(value).length!==3||
       !offer.operations.includes(value.operation)||value.request!==offer.request||value.sourceRef!==offer.ref)return;
    const translating=value.operation==='translate_current_text'||value.operation==='translate_current_document';
    if(translating&&!offer.language)return;
    return {kind:translating?'translate':'file',intent:'action',effort:'normal',contextScope:'standalone',
      sourceMode:'single',sourceRefs:[offer.ref],continuation:false,plannerModel:model,
      ...(translating?{language:offer.language}:{}),...(offer.instruction?{instruction:offer.instruction,goal:offer.instruction}:{})};
  }catch{return undefined;}
}
