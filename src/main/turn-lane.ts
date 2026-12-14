import pLimit from 'p-limit';

// Only turns using the process-wide execution callbacks enter this lane.
// Cancelling a running job must not free its slot until cleanup settles.
export class TurnLane {
  private readonly run=pLimit(1);
  private readonly waiting=new Map<string,AbortController>();
  private active?:string;
  constructor(private readonly publish:(chat:string,position:number|null)=>void=()=>{}){}
  position(chat:string){
    if(this.active===chat)return 0;
    const index=[...this.waiting.keys()].indexOf(chat);
    return index<0?null:index+1;
  }
  private changed(chat:string){
    try{
      this.publish(chat,this.position(chat));
      for(const id of this.waiting.keys())if(id!==chat)this.publish(id,this.position(id));
    }catch{/* Renderer shutdown cannot affect execution ownership. */}
  }
  get depth(){return this.run.activeCount+this.run.pendingCount;}
  cancel(chat:string){this.waiting.get(chat)?.abort();}
  stop(){for(const controller of this.waiting.values())controller.abort();}
  canSubmit(chat:string){return this.active!==chat&&!this.waiting.has(chat)&&this.depth<20;}
  async submit(chat:string,execute:()=>Promise<void>,onWaiting:()=>void){
    if(!this.canSubmit(chat))return 'full';
    const controller=new AbortController();
    this.waiting.set(chat,controller);
    const timer=setTimeout(()=>controller.abort(),120_000);
    let work:(()=>Promise<void>)|undefined=execute;
    try {
      if(this.depth){this.changed(chat);onWaiting();}
      const cancelled=new Promise<'cancelled'>(resolve=>{
        controller.signal.addEventListener('abort',()=>{work=undefined;resolve('cancelled');},{once:true});
      });
      const pending=this.run(async()=>{
        if(!work||controller.signal.aborted)return 'cancelled' as const;
        clearTimeout(timer);
        this.waiting.delete(chat);
        this.active=chat;
        this.changed(chat);
        try{await work();}
        finally{this.active=undefined;this.changed(chat);}
        return 'finished' as const;
      });
      return await Promise.race([pending,cancelled]);
    } finally {
      clearTimeout(timer);
      if(this.waiting.get(chat)===controller){this.waiting.delete(chat);this.changed(chat);}
    }
  }
}
