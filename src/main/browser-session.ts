import type {Browser, BrowserContext} from 'playwright';
import {randomUUID} from 'node:crypto';

type Mode='running'|'paused'|'manual'|'idle';
const sessions=new Map<string,BrowserSession>();
let publish:(chat:string,state:ReturnType<typeof browserState>)=>void=()=>{};
export function onBrowserState(callback:typeof publish){publish=callback;}
export function browserState(chat:string){
  const session=sessions.get(chat);
  return session?{id:session.id,mode:session.mode}:null;
}
export function browserControl(chat:string,id:string,command:string){
  const session=sessions.get(chat);
  if(session?.id!==id)return;
  if(command==='stop')session.close();
  else if(command==='pause'||command==='manual'||command==='resume')session.control(command);
}
export function closeBrowsers(chat?:string){
  for(const session of sessions.values())if(chat===undefined||session.chat===chat)session.close();
}

export class BrowserSession {
  readonly id=randomUUID();
  mode:Mode='running';
  private controller=new AbortController();
  private wake?:()=>void;
  private timer?:NodeJS.Timeout;
  private busy=true;
  private revision=0;
  constructor(readonly chat:string,readonly origin:string,readonly channel:string,
    private browser:Browser,readonly context:BrowserContext){
    if(sessions.has(chat))throw Error('A browser session already exists.');
    sessions.set(chat,this);
    browser.once('disconnected',()=>this.close());
    context.once('close',()=>this.close());
    context.on('page',page=>page.once('close',()=>{
      if(!context.pages().some(p=>!p.isClosed()))this.close();
    }));
    this.changed();
  }
  get signal(){return this.controller.signal;}
  private changed(){
    clearTimeout(this.timer);
    if(this.mode!=='running')this.timer=setTimeout(()=>this.close(),5*60_000);
    publish(this.chat,browserState(this.chat));
  }
  close(){
    if(this.signal.aborted)return;
    sessions.delete(this.chat);
    this.controller.abort();
    clearTimeout(this.timer);
    this.wake?.();
    publish(this.chat,null);
    void this.browser.close().catch(()=>{});
  }
  control(command:'pause'|'manual'|'resume'){
    if(this.signal.aborted)return;
    if(command==='manual'){
      this.mode='manual';
      void this.context.pages()[0]?.bringToFront().catch(()=>{});
    }else if(command==='pause'&&this.mode==='running')this.mode='paused';
    else if(command==='resume'&&(this.mode==='manual'||this.mode==='paused')){
      this.mode=this.busy?'running':'idle';
      this.wake?.();
    }else return;
    this.revision++;
    this.changed();
  }
  async checkpoint(){
    while(this.mode==='manual'||this.mode==='paused'){
      this.signal.throwIfAborted();
      await new Promise<void>(resolve=>{this.wake=resolve;});
      this.wake=undefined;
    }
    this.signal.throwIfAborted();
    return this.revision;
  }
  async observe<T>(read:()=>Promise<T>){
    for(;;){
      const version=await this.checkpoint();
      const observation=await read();
      if(version===await this.checkpoint())return observation;
    }
  }
  finish(){
    this.signal.throwIfAborted();
    this.busy=false;
    if(this.mode==='running')this.mode='idle';
    this.changed();
  }
  static reuse(chat:string,origin:string,channel:string){
    const session=sessions.get(chat);
    if(!session)return;
    if(session.busy||session.mode!=='idle')throw Error('Resume or stop the current browser session first.');
    if(session.origin!==origin||session.channel!==channel){session.close();return;}
    session.busy=true;session.mode='running';session.changed();
    return session;
  }
}
