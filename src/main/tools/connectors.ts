// Connectors: user-connected accounts as puzzle tools (owner
// 2026-12-18). Like other agentic platforms, ZEN offers a catalog
// (email, GitHub, finances, calendar, drive, social, health,
// business...) and the user connects each account once. Credentials
// stay local (OS-encrypted secret store, never in prompts), the
// model runs locally, and the user sets a standing permission mode
// per connector: ask every time, allow low-risk (read-only) tools,
// or allow all tools without approval. The host enforces the mode,
// records receipts, and the user can disconnect anytime.
//
// Transport is generic: any connector with a remote MCP endpoint
// (official servers such as GitHub's) or a user-supplied MCP URL
// works through the same client, so new services need a catalog
// entry, not new plumbing. Built-in connectors (email, calendar)
// reuse existing local tools.
import {getSetting,setSetting} from '../store.js';
import {getSecret,setSecret,deleteSecret} from '../credentials.js';
import type {ToolDefinition} from './types.js';

export type PermissionMode='ask'|'low-risk'|'allow-all';
export interface ConnectorDef{
  id:string;name:string;category:string;description:string;
  auth:'builtin'|'token'|'mcp-url';
  mcpUrl?:string; // official remote MCP endpoint when known
  tokenHint?:string;
}
export const CONNECTOR_CATALOG:ConnectorDef[]=[
  {id:'gmail',name:'Gmail',category:'Productivity',description:'Read and manage Gmail',auth:'builtin'},
  {id:'outlook-email',name:'Outlook Email',category:'Productivity',description:'Triage Outlook inboxes',auth:'builtin'},
  {id:'google-calendar',name:'Google Calendar',category:'Productivity',description:'Manage Google Calendar events',auth:'builtin'},
  {id:'outlook-calendar',name:'Outlook Calendar',category:'Productivity',description:'Manage Outlook schedules',auth:'mcp-url'},
  {id:'google-contacts',name:'Google Contacts',category:'Productivity',description:'Reference saved contact details',auth:'mcp-url'},
  {id:'google-drive',name:'Google Drive',category:'Productivity',description:'Drive, Docs, Sheets or Slides',auth:'mcp-url'},
  {id:'google-docs',name:'Google Docs',category:'Productivity',description:'Read and edit documents',auth:'mcp-url'},
  {id:'google-sheets',name:'Google Sheets',category:'Productivity',description:'Read and edit spreadsheets',auth:'mcp-url'},
  {id:'finances',name:'Finances (Plaid)',category:'Finance',description:'Bank and card balances, transactions, bills',auth:'mcp-url',tokenHint:'Plaid access token or MCP endpoint from your Plaid dashboard'},
  {id:'github',name:'GitHub',category:'Business',description:'Triage PRs, issues, CI, and publish flows',auth:'token',mcpUrl:'https://api.githubcopilot.com/mcp/',tokenHint:'GitHub personal access token (fine-grained, only the repos and permissions you choose)'},
  {id:'meta-business',name:'Meta Business Manager',category:'Business',description:'Pages, ads and business assets',auth:'mcp-url'},
  {id:'canva',name:'Canva',category:'Business',description:'Designs and brand assets',auth:'mcp-url'},
  {id:'dropbox',name:'Dropbox',category:'Business',description:'Files and folders',auth:'mcp-url'},
  {id:'zoom',name:'Zoom',category:'Business',description:'Meetings and recordings',auth:'mcp-url'},
  {id:'facebook',name:'Facebook',category:'Social & Entertainment',description:'Posts, groups and Marketplace',auth:'mcp-url'},
  {id:'messenger',name:'Messenger',category:'Social & Entertainment',description:'Messages and threads',auth:'mcp-url'},
  {id:'instagram',name:'Instagram',category:'Social & Entertainment',description:'Posts, reels and messages',auth:'mcp-url'},
  {id:'threads',name:'Threads',category:'Social & Entertainment',description:'Posts and replies',auth:'mcp-url'},
  {id:'spotify',name:'Spotify',category:'Social & Entertainment',description:'Music, playlists and playback',auth:'mcp-url'},
  {id:'health',name:'Health',category:'Health & Fitness',description:'Explore your health data',auth:'mcp-url'},
  {id:'withings',name:'Withings',category:'Health & Fitness',description:'Weight, blood pressure, sleep, fitness',auth:'mcp-url'},
  {id:'peloton',name:'Peloton',category:'Health & Fitness',description:'Workouts and classes',auth:'mcp-url'},
  {id:'eight-sleep',name:'Eight Sleep',category:'Health & Fitness',description:'Sleep data and settings',auth:'mcp-url'},
  {id:'custom-mcp',name:'Custom MCP server',category:'Custom',description:'Any MCP endpoint you run or subscribe to',auth:'mcp-url'},
];

const MODES:PermissionMode[]=['ask','low-risk','allow-all'];
function readJson<T>(key:string,fallback:T):T{
  try{return JSON.parse(getSetting(key,'')) as T;}catch{return fallback;}
}
export function defaultPermissionMode():PermissionMode{
  const mode=getSetting('connectors:default-mode','low-risk') as PermissionMode;
  return MODES.includes(mode)?mode:'low-risk';
}
export function setDefaultPermissionMode(mode:PermissionMode){
  if(MODES.includes(mode))setSetting('connectors:default-mode',mode);
}
export function connectorMode(id:string):PermissionMode{
  const modes=readJson<Record<string,PermissionMode>>('connectors:modes',{});
  return MODES.includes(modes[id])?modes[id]:defaultPermissionMode();
}
export function setConnectorMode(id:string,mode:PermissionMode){
  if(!MODES.includes(mode))return;
  const modes=readJson<Record<string,PermissionMode>>('connectors:modes',{});
  modes[id]=mode;setSetting('connectors:modes',JSON.stringify(modes));
}
function customUrl(id:string):string{
  return readJson<Record<string,string>>('connectors:urls',{})[id]??'';
}
export function connectorEndpoint(def:ConnectorDef):string{
  return customUrl(def.id)||def.mcpUrl||'';
}
export function isConnected(def:ConnectorDef):boolean{
  if(def.auth==='builtin')return true;
  return !!connectorEndpoint(def)&&!!getSecret(`connector:${def.id}:token`);
}
export interface ConnectorStatus extends ConnectorDef{
  connected:boolean;mode:PermissionMode;endpoint:string;toolCount:number;
}
export function connectorStatuses():ConnectorStatus[]{
  return CONNECTOR_CATALOG.map(def=>({...def,connected:isConnected(def),
    mode:connectorMode(def.id),endpoint:connectorEndpoint(def),
    toolCount:toolCache.get(def.id)?.length??0}));
}
export function connectConnector(id:string,token:string,url?:string){
  const def=CONNECTOR_CATALOG.find(c=>c.id===id);
  if(!def||def.auth==='builtin')throw Error('Unknown connector.');
  if(url){
    const parsed=new URL(url);
    if(parsed.protocol!=='https:')throw Error('Connector endpoint must be HTTPS.');
    const urls=readJson<Record<string,string>>('connectors:urls',{});
    urls[id]=url;setSetting('connectors:urls',JSON.stringify(urls));
  }
  if(!connectorEndpoint(def))throw Error('This connector needs its MCP endpoint URL.');
  if(!token.trim())throw Error('A token is required to connect.');
  setSecret(`connector:${id}:token`,token.trim());
  toolCache.delete(id);
}
export function disconnectConnector(id:string){
  deleteSecret(`connector:${id}:token`);
  toolCache.delete(id);
}

// ---- Remote MCP client (streamable HTTP, JSON or SSE replies) ----
interface McpTool{name:string;description?:string;inputSchema?:Record<string,unknown>;
  annotations?:{readOnlyHint?:boolean;destructiveHint?:boolean};}
async function mcpCall(def:ConnectorDef,method:string,params:Record<string,unknown>):Promise<unknown>{
  const token=getSecret(`connector:${def.id}:token`);
  const response=await fetch(connectorEndpoint(def),{
    method:'POST',
    headers:{'content-type':'application/json',accept:'application/json, text/event-stream',
      ...(token?{authorization:`Bearer ${token}`}:{})},
    body:JSON.stringify({jsonrpc:'2.0',id:Date.now(),method,params}),
    signal:AbortSignal.timeout(60000),
  });
  if(!response.ok)throw Error(`${def.name} connector HTTP ${response.status}.`);
  const text=await response.text();
  const payload=text.startsWith('event:')||text.includes('\ndata:')
    ? text.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).filter(Boolean).pop()??'{}'
    : text;
  const parsed=JSON.parse(payload) as {result?:unknown;error?:{message?:string}};
  if(parsed.error)throw Error(`${def.name} connector: ${parsed.error.message??'error'}`);
  return parsed.result;
}
const toolCache=new Map<string,McpTool[]>();
export async function refreshConnectorTools():Promise<void>{
  await Promise.all(CONNECTOR_CATALOG.filter(d=>d.auth!=='builtin'&&isConnected(d)).map(async def=>{
    try{
      await mcpCall(def,'initialize',{protocolVersion:'2025-03-26',capabilities:{},
        clientInfo:{name:'ZEN',version:'0.3.0'}}).catch(()=>undefined);
      const result=await mcpCall(def,'tools/list',{}) as {tools?:McpTool[]};
      toolCache.set(def.id,result.tools??[]);
    }catch{toolCache.set(def.id,[]);}
  }));
}
/** Connected connector tools as agent tools. Permission mode decides
 *  confirmation: allow-all never asks (the user's standing grant),
 *  low-risk asks only for non-read-only tools, ask always asks. */
export function connectorTools():ToolDefinition[]{
  const tools:ToolDefinition[]=[];
  for(const def of CONNECTOR_CATALOG){
    if(def.auth==='builtin'||!isConnected(def))continue;
    const mode=connectorMode(def.id);
    for(const tool of toolCache.get(def.id)??[]){
      const readOnly=tool.annotations?.readOnlyHint===true;
      tools.push({
        name:`${def.id.replace(/-/g,'_')}_${tool.name}`,
        description:`[${def.name}] ${tool.description??tool.name}`,
        parameters:tool.inputSchema??{type:'object',properties:{}},
        requiresConfirmation:mode==='ask'||(mode==='low-risk'&&!readOnly),
        handler:async args=>{
          try{
            const result=await mcpCall(def,'tools/call',{name:tool.name,arguments:args}) as
              {content?:{type:string;text?:string}[];isError?:boolean};
            const text=(result.content??[]).map(c=>c.text??'').filter(Boolean).join('\n');
            if(result.isError)return {ok:false,error:text||`${def.name} tool failed.`};
            return {ok:true,data:text||JSON.stringify(result).slice(0,8000)};
          }catch(error){return {ok:false,error:error instanceof Error?error.message:String(error)};}
        },
      });
    }
  }
  return tools;
}
