import { ResourceRuntime, sharedResourceRuntime } from './resource-runtime.js';

let laneSequence=0;
type Control = {id:string; paused:boolean; controller:AbortController; change:(paused:boolean)=>void};
// Legacy callbacks and commits still share one exclusive model/media slot.
export class TurnLane {
  private readonly waiting = new Map<string,Control>();
  private active?: {chat:string; controller:AbortController};
  private readonly background = new Set<AbortController>();
  private sequence = 0;
  private readonly laneId=++laneSequence;
  private closed = false;
  constructor(private readonly publish:(chat:string,position:number|null)=>void=()=>{}, private readonly runtime?:ResourceRuntime){}
  get resourceRuntime(){return this.runtime ?? sharedResourceRuntime();}
  requestId(chat:string){return this.waiting.get(chat)?.id;}
  setPaused(chat:string,id:string,paused:boolean){
    const control=this.waiting.get(chat);
    if(!control||control.id!==id||control.paused===paused||control.controller.signal.aborted)return false;
    control.change(paused);
    if(!paused){this.waiting.delete(chat);this.waiting.set(chat,control);}
    this.changed(chat); return true;
  }
  position(chat:string){
    if(this.active?.chat===chat)return 0;
    if(this.waiting.get(chat)?.paused)return -1;
    const index=[...this.waiting].filter(([,c])=>!c.paused).findIndex(([id])=>id===chat);
    return index<0?null:index+1;
  }
  private changed(chat:string){
    try{this.publish(chat,this.position(chat));for(const id of this.waiting.keys())if(id!==chat)this.publish(id,this.position(id));}
    catch{/* Renderer shutdown cannot affect ownership. */}
  }
  get depth(){return this.waiting.size+Number(!!this.active)+this.background.size;}
  async withModel<T>(execute:(signal:AbortSignal)=>Promise<T>,signal?:AbortSignal):Promise<T|null>{
    if(this.closed||this.resourceRuntime.closed||this.depth>=20||signal?.aborted)return null;
    const controller=new AbortController();this.background.add(controller);
    const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    let started=false;
    try{return await this.resourceRuntime.run({owner:'triage:'+this.laneId+':'+ ++this.sequence,kind:'model',priority:'background',signal:combined},s=>{started=true;return execute(s);});}
    catch(error){if(!started&&(combined.aborted||this.resourceRuntime.closed||error instanceof RangeError||(error instanceof Error&&error.message==='Resource queue full')))return null;throw error;}
    finally{this.background.delete(controller);}
  }
  cancel(chat:string){this.waiting.get(chat)?.controller.abort();if(this.active?.chat===chat)this.active.controller.abort();}
  stop(){this.closed=true;for(const c of this.waiting.values())c.controller.abort();this.active?.controller.abort();for(const c of this.background)c.abort();}
  canSubmit(chat:string){return !this.closed&&!this.resourceRuntime.closed&&this.active?.chat!==chat&&!this.waiting.has(chat)&&this.depth<20;}
  async submit(chat:string,execute:(signal:AbortSignal)=>Promise<void>,onWaiting:()=>void,id=chat){
    if(!this.canSubmit(chat))return 'full';
    const controller=new AbortController();
    let remaining=120_000,start=performance.now();
    let timer=setTimeout(()=>controller.abort(),remaining);
    let attempt:AbortController|undefined,wake:(()=>void)|undefined;
    const control:Control={id,controller,paused:false,change:paused=>{
      control.paused=paused;
      if(paused){clearTimeout(timer);remaining=Math.max(0,remaining-(performance.now()-start));attempt?.abort();}
      else{start=performance.now();timer=setTimeout(()=>controller.abort(),remaining);wake?.();}
    }};
    this.waiting.set(chat,control);
    const onAbort=()=>wake?.();controller.signal.addEventListener('abort',onAbort);
    const runtimeSignal=this.resourceRuntime.shutdownSignal;
    const onShutdown=()=>controller.abort(runtimeSignal.reason);
    runtimeSignal.addEventListener('abort',onShutdown,{once:true});
    if(runtimeSignal.aborted)onShutdown();
    try{
      this.changed(chat);
      if(this.depth>1||this.resourceRuntime.snapshot().active||this.resourceRuntime.snapshot().queued)onWaiting();
      while(!controller.signal.aborted){
        if(control.paused){await new Promise<void>(resolve=>{wake=resolve;});wake=undefined;continue;}
        attempt=new AbortController();
        const signal=AbortSignal.any([controller.signal,attempt.signal]);
        let started=false;
        try{
          await this.resourceRuntime.run({owner:'turn:'+chat,kind:'model',priority:'interactive',signal},async s=>{
            s.throwIfAborted();started=true;clearTimeout(timer);
            this.waiting.delete(chat);this.active={chat,controller};this.changed(chat);
            try{await execute(s);}finally{this.active=undefined;this.changed(chat);}
          });
          return 'finished';
        }catch(error){
          if(started)throw error;
          if(controller.signal.aborted||this.resourceRuntime.closed)return 'cancelled';
          if(attempt.signal.aborted)continue;
          if(error instanceof RangeError||error instanceof Error&&error.message==='Resource queue full')return 'full';
          throw error;
        }finally{attempt=undefined;}
      }
      return 'cancelled';
    }finally{
      clearTimeout(timer);controller.signal.removeEventListener('abort',onAbort);runtimeSignal.removeEventListener('abort',onShutdown);
      if(this.waiting.get(chat)===control){this.waiting.delete(chat);this.changed(chat);}
    }
  }
}

type ReadJob={key:string;signal:AbortSignal;start:()=>void;abort:()=>void};
// Logical mailbox jobs do not hold resources across read -> model phases.
// Read keys serialize access to a mailbox without occupying a global I/O slot
// while waiting for the same key. Only actual reads acquire an I/O lease.
export class ResourceLane {
  private readonly owners=new Set<string>();
  private readonly activeKeys=new Set<string>();
  private readonly queue:ReadJob[]=[];
  private readonly closing=new AbortController();
  private readonly jobs=new Set<Promise<unknown>>();
  private sequence=0;
  private readonly laneId=++laneSequence;
  constructor(private readonly concurrency:number,private readonly capacity=20,private readonly runtime?:ResourceRuntime){
    if(!Number.isSafeInteger(concurrency)||concurrency<1||!Number.isSafeInteger(capacity)||capacity<1)throw RangeError('Invalid I/O lane limits');
  }
  get resourceRuntime(){return this.runtime??sharedResourceRuntime();}
  get depth(){return this.owners.size+this.activeKeys.size+this.queue.length;}
  async submit(owner:string,execute:(signal:AbortSignal)=>Promise<void>){
    if(this.owners.has(owner))return 'duplicate';
    if(this.resourceRuntime.closed||this.closing.signal.aborted||this.owners.size>=this.capacity)return 'full';
    this.owners.add(owner);
    const signal=AbortSignal.any([this.closing.signal,this.resourceRuntime.shutdownSignal]);
    const job=Promise.resolve().then(()=>{signal.throwIfAborted();return execute(signal);});
    this.jobs.add(job);
    try{await job;return 'finished';}finally{this.owners.delete(owner);this.jobs.delete(job);}
  }
  async read<T>(key:string,execute:(signal:AbortSignal)=>Promise<T>,external?:AbortSignal):Promise<T>{
    this.resourceRuntime.assertUnleased();
    const signal=AbortSignal.any([this.closing.signal,this.resourceRuntime.shutdownSignal,...(external?[external]:[])]);
    signal.throwIfAborted();
    if(this.queue.length+this.activeKeys.size>=this.capacity)throw Error('I/O queue full');
    const job=new Promise<T>((resolve,reject)=>{
      const entry:ReadJob={key,signal,start:()=>{
        signal.removeEventListener('abort',entry.abort);this.activeKeys.add(key);
        void this.resourceRuntime.run({owner:'mail-read:'+this.laneId+':'+ ++this.sequence,kind:'io',priority:'background',signal},execute)
          .then(value=>{this.activeKeys.delete(key);this.drain();resolve(value);},error=>{this.activeKeys.delete(key);this.drain();reject(error);});
      },abort:()=>{
        const i=this.queue.indexOf(entry);if(i<0)return;
        this.queue.splice(i,1);signal.removeEventListener('abort',entry.abort);reject(signal.reason);this.drain();
      }};
      this.queue.push(entry);signal.addEventListener('abort',entry.abort,{once:true});this.drain();
    });
    this.jobs.add(job);
    try{return await job;}finally{this.jobs.delete(job);}
  }
  private drain(){
    while(!this.resourceRuntime.closed&&!this.closing.signal.aborted&&this.activeKeys.size<this.concurrency){
      const i=this.queue.findIndex(e=>!this.activeKeys.has(e.key));if(i<0)return;
      this.queue.splice(i,1)[0].start();
    }
  }
  stop(){this.closing.abort();}
  async shutdown(){this.stop();await Promise.allSettled([...this.jobs]);}
}
