import { applicationLabel, classifyOpenTarget } from './open-target.js';
import { validateBrowserChoice, validateBrowserArguments, browserIdentity, defaultBrowser } from './browser-launch.js';

// Check proposed literal arguments only after the model has selected an
// action. Never use a match to choose which action to perform.
function validateApplication(request:string,label:string){
  validateBrowserArguments(request,label);
  if(browserIdentity(label)||defaultBrowser(label))return;
  const normalized=request.normalize('NFKC').toLowerCase();
  const short=label.replace(/^Microsoft /i,'');
  const present=[label,short].some(name=>{
    const value=name.normalize('NFKC').toLowerCase();
    if(!value)return false;
    const index=normalized.indexOf(value);
    if(index<0)return false;
    if(!/^[a-z0-9]/.test(value))return true;
    return !/[a-z0-9]/.test(normalized[index-1]??'')&&!/[a-z0-9]/.test(normalized[index+value.length]??'');
  });
  if(!present)throw Error('The proposed application was not named in this request.');
}

// The semantic planner selects a typed action. Validate its arguments before dispatch.
export const nativeActions = ['computer_launch_app', 'computer_open', 'computer_mouse_move'] as const;
export interface NativeAction { name: typeof nativeActions[number]; application?: string; target?: string; x?: number; y?: number; }
export function parseNativeAction(value: unknown, request?: string): NativeAction | undefined {
  if (value === undefined || value === null) return;
  const a = value as NativeAction;
  if (!a || !nativeActions.includes(a.name)) throw Error('Invalid native action');
  if (a.name === 'computer_mouse_move') {
    if (!Number.isSafeInteger(a.x) || !Number.isSafeInteger(a.y)) throw Error('Invalid native action arguments');
    if(request!==undefined){
      const pairs=[...request.matchAll(/(?<![.\d+-])(?:x\s*[:=]\s*)?([+-]?\d+)(?:\s*[,，]\s*(?:y\s*[:=]\s*)?|\s+y\s*[:=]\s*)([+-]?\d+)(?!\d|\.\d)/giu)];
      if(pairs.length!==1||Number(pairs[0][1])!==a.x||Number(pairs[0][2])!==a.y)
        throw Error('The proposed pointer coordinates differ from the request.');
    }
    return { name: a.name, x: a.x, y: a.y };
  }
  const application = a.application === undefined ? undefined : applicationLabel(a.application);
  if (a.target !== undefined) {
    const target = classifyOpenTarget(a.target);
    if (target.kind === 'website') {
      if (request !== undefined) validateBrowserArguments(request, application, target.value);
      return { name: 'computer_open', target: target.value, ...(application && { application }) };
    }
    if (application || a.name === 'computer_launch_app') throw Error('A browser application requires a website target.');
    if (target.kind === 'document'){
      if(request!==undefined&&!request.split(/["'`“”‘’\r\n]/u).some(part=>{
        const start=part.indexOf(target.value);
        return start>=0 && (!start||/[\s(（]/u.test(part[start-1])) &&
          /^(?:$|[\s)），。！？]|[.,!?](?:\s|$))/u.test(part.slice(start+target.value.length));
      }))throw Error('The proposed document path was not supplied in this request.');
      return {name:a.name,target:target.value};
    }
    if (request !== undefined) validateApplication(request,target.value);
    return { name: 'computer_launch_app', application: target.value };
  }
  if (!application || a.name !== 'computer_launch_app') throw Error('Invalid native action arguments');
  if (request !== undefined) validateApplication(request,application);
  return { name: a.name, application };
}
export const nativeActionSchema = {
  type: 'object', additionalProperties: false, required: ['name'],
  properties: {
    name: { enum: nativeActions },
    application: { type: 'string', description: 'Installed application name. For computer_open include the named browser alongside the full URL.' },
    target: { type: 'string', description: 'Existing document path or exact HTTP(S) URL with query and fragment.' },
    x: { type: 'integer' }, y: { type: 'integer' },
  },
};


// First-party home pages only. The model must select navigation and quote
// a site from the current turn. Never accept a model-supplied domain here.
const homePages = new Map([
  ['amazon','https://www.amazon.com/'],
  ['google','https://www.google.com/'],
  ['youtube','https://www.youtube.com/'],
  ['wikipedia','https://www.wikipedia.org/'],
  ['github','https://github.com/'],
]);
export const browserRequestSchema = {
  type:'object',additionalProperties:false,required:['operation','site','application'],
  properties:{operation:{enum:['launch','visit','other']},site:{type:'string'},application:{type:'string'}},
};
export function browserRequest(value:unknown,request:string):NativeAction|undefined {
  const proposal=value as {operation?:string;site?:string;application?:string};
  if(!proposal||typeof proposal.site!=='string'||typeof proposal.application!=='string')return;
  const application=proposal.application.trim()||'default-browser';
  if(!defaultBrowser(application)&&!browserIdentity(application))return;
  const site=proposal.site.trim().toLowerCase();
  if(proposal.operation==='launch'&&!site)
    return parseNativeAction({name:'computer_launch_app',application},request);
  if(proposal.operation!=='visit')return;
  // The model chooses navigation; the host binds the supplied destination.
  // An explicit URL must be copied verbatim, including case, query and fragment.
  const literals=request.match(/https?:\/\/[^\s<>"'，。]+/gi)??[];
  if(literals.length){
    const literal=literals[0];
    if(literals.length!==1||proposal.site.trim()!==literal)return;
    return parseNativeAction({name:'computer_open',application,target:literal},request);
  }
  // Known homepages may also be supplied as a bare hostname. Do not infer
  // arbitrary domains or accept a brand mention beside another destination.
  const labels:string[]=request.toLowerCase().match(/[a-z0-9]+(?:[.-][a-z0-9]+)*/g)??[];
  const homes=new Map(homePages);
  for(const target of homePages.values()){
    const host=new URL(target).hostname;
    homes.set(host,target);
    if(host.startsWith('www.'))homes.set(host.slice(4),target);
  }
  const target=homes.get(site);
  if(!target||request.includes('@'))return;
  if(labels.filter(label=>homes.has(label)).length!==1||!labels.includes(site)||
     labels.some(label=>label.includes('.')&&label!==site))return;
  validateBrowserChoice(request,application);
  return {name:'computer_open',application,target};
}
