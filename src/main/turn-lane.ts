import pLimit from 'p-limit';

// Only turns using the process-wide execution callbacks enter this lane.
// Cancelling a running job must not free its slot until cleanup settles.
export class TurnLane {
  private readonly run=pLimit(1);
  private readonly waiting=new Map<string,AbortController>();
  private active?:string;
  private held=0;
  private controls=new Map<string,{id:string;paused:boolean;change:(paused:boolean)=>void}>();
  requestId(chat:string){return this.controls.get(chat)?.id;}
  setPaused(chat:string,id:string,paused:boolean){
    const control=this.controls.get(chat);
    if(!control||control.id!==id||!this.waiting.has(chat)||control.paused===paused)return false;
    control.change(paused);
    this.changed(chat);
    return true;
  }
  constructor(private readonly publish:(chat:string,position:number|null)=>void=()=>{}){}
  position(chat:string){
    if(this.active===chat)return 0;
    if(this.controls.get(chat)?.paused)return -1;
    const index=[...this.waiting.keys()].filter(id=>!this.controls.get(id)?.paused).indexOf(chat);
    return index<0?null:index+1;
  }
  private changed(chat:string){
    try{
      this.publish(chat,this.position(chat));
      for(const id of this.waiting.keys())if(id!==chat)this.publish(id,this.position(id));
    }catch{/* Renderer shutdown cannot affect execution ownership. */}
  }
  get depth(){return this.run.activeCount+this.run.pendingCount+this.held;}
  // Background workers share the same conservative model budget as chat.
  // Saturation returns control to the worker's non-model fallback.
  async withModel<T>(execute:()=>Promise<T>):Promise<T|null>{
    if(this.depth>=20)return null;
    return this.run(execute);
  }
  cancel(chat:string){this.waiting.get(chat)?.abort();}
  stop(){for(const controller of this.waiting.values())controller.abort();}
  canSubmit(chat:string){return this.active!==chat&&!this.waiting.has(chat)&&this.depth<20;}
  async submit(chat:string,execute:()=>Promise<void>,onWaiting:()=>void,id=chat){
    if(!this.canSubmit(chat))return 'full';
    const controller=new AbortController();
    this.waiting.set(chat,controller);
    let remaining=120_000,start=performance.now();
    let timer=setTimeout(()=>controller.abort(),remaining);
    let wake:(()=>void)|undefined;
    const control={id,paused:false,change:(paused:boolean)=>{
      control.paused=paused;
      if(paused){
        clearTimeout(timer);
        remaining=Math.max(0,remaining-(performance.now()-start));
      }else{
        start=performance.now();
        timer=setTimeout(()=>controller.abort(),remaining);
        wake?.();
      }
    }};
    this.controls.set(chat,control);
    let work:(()=>Promise<void>)|undefined=execute;
    try {
      if(this.depth){this.changed(chat);onWaiting();}
      const cancelled=new Promise<'cancelled'>(resolve=>{
        controller.signal.addEventListener('abort',()=>{work=undefined;resolve('cancelled');},{once:true});
      });
      // Wait outside p-limit so a paused request never owns the model.
      while(true){
        const pending=this.run(async()=>{
          if(!work||controller.signal.aborted)return 'cancelled' as const;
          if(control.paused)return 'held' as const;
          clearTimeout(timer);
          this.waiting.delete(chat);
          this.controls.delete(chat);
          this.active=chat;
          this.changed(chat);
          try{await work();}
          finally{this.active=undefined;this.changed(chat);}
          return 'finished' as const;
        });
        const result=await Promise.race([pending,cancelled]);
        if(result!=='held')return result;
        if(control.paused){
          this.held++;
          try{await Promise.race([new Promise<void>(resolve=>{wake=resolve;}),cancelled]);}
          finally{this.held--;wake=undefined;}
        }
        if(controller.signal.aborted)return 'cancelled';
        this.waiting.delete(chat);
        this.waiting.set(chat,controller);
        this.changed(chat);
      }
    } finally {
      clearTimeout(timer);
      if(this.waiting.get(chat)===controller){this.controls.delete(chat);this.waiting.delete(chat);this.changed(chat);}
    }
  }
}

// Bound independent I/O without holding an inference slot. Queue on the
// specific resource first so blocked siblings cannot occupy the whole pool.
export class ResourceLane {
  private readonly pool: ReturnType<typeof pLimit>;
  private readonly owners=new Set<string>();
  private readonly resources=new Map<string,ReturnType<typeof pLimit>>();
  constructor(concurrency:number,private readonly capacity=20){
    this.pool=pLimit(concurrency);
  }
  get depth(){return this.owners.size;}
  async submit(owner:string,execute:()=>Promise<void>){
    if(this.owners.has(owner))return 'duplicate';
    if(this.depth>=this.capacity)return 'full';
    this.owners.add(owner);
    try{
      await execute();
      return 'finished';
    }finally{
      this.owners.delete(owner);
    }
  }
  async read<T>(key:string,execute:()=>Promise<T>):Promise<T>{
    const lane=this.resources.get(key)??pLimit(1);
    this.resources.set(key,lane);
    try{
      return await lane(()=>this.pool(execute));
    }finally{
      if(!lane.activeCount&&!lane.pendingCount&&this.resources.get(key)===lane)this.resources.delete(key);
    }
  }
}
