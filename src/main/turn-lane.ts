import pLimit from 'p-limit';

// Only turns using the process-wide execution callbacks enter this lane.
// Cancelling a running job must not free its slot until cleanup settles.
export class TurnLane {
  private readonly run=pLimit(1);
  private readonly waiting=new Map<string,AbortController>();
  get depth(){return this.run.activeCount+this.run.pendingCount;}
  cancel(chat:string){this.waiting.get(chat)?.abort();}
  stop(){for(const controller of this.waiting.values())controller.abort();}
  canSubmit(chat:string){return !this.waiting.has(chat)&&this.depth<20;}
  async submit(chat:string,execute:()=>Promise<void>,onWaiting:()=>void){
    if(!this.canSubmit(chat))return 'full';
    const controller=new AbortController();
    this.waiting.set(chat,controller);
    const timer=setTimeout(()=>controller.abort(),120_000);
    let work:(()=>Promise<void>)|undefined=execute;
    try {
      if(this.depth)onWaiting();
      const cancelled=new Promise<'cancelled'>(resolve=>{
        controller.signal.addEventListener('abort',()=>{work=undefined;resolve('cancelled');},{once:true});
      });
      const pending=this.run(async()=>{
        if(!work||controller.signal.aborted)return 'cancelled' as const;
        clearTimeout(timer);
        this.waiting.delete(chat);
        await work();
        return 'finished' as const;
      });
      return await Promise.race([pending,cancelled]);
    } finally {
      clearTimeout(timer);
      if(this.waiting.get(chat)===controller)this.waiting.delete(chat);
    }
  }
}
