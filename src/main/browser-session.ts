import {navigateVisible} from './browser-mcp.js';
import {nextResults} from './browser-search.js';
import {productObservations} from './product-observations.js';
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
  if(!session||session.id!==id)return;
  if(command==='stop'){const active=session.isBusy;session.close();return active;}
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
  private verifiedUrl?:string;
  private results=new Set<string>();
  coverage(){
    return {distinctPages:this.results.size,scope:'Observed pages only. Up to five structured offers per page. No guarantee of complete coverage.'};
  }
  private previousResults:string[]=[];
  beginResults(){this.results.clear();this.previousResults=[];}
  private async paginate(expected:string,back:boolean){
    if(!back){
      const result=await nextResults(this,expected);
      this.previousResults.push(expected);
      if(this.previousResults.length>10)this.previousResults.shift();
      return {...result,canReturn:true};
    }
    // Never consult DOM back links or browser history modified by page scripts.
    const target=this.previousResults.at(-1);
    const revision=await this.checkpoint();
    const [page]=this.context.pages();
    if(!target||!this.results.has(target)||new URL(target).origin!==this.origin||
       this.context.pages().length!==1||page?.url()!==expected||revision!==this.revision)
      throw Error('No verified previous results page.');
    const result=await navigateVisible(this.context,target,this.signal,this);
    if(page.url()!==target||this.context.pages().length!==1)throw Error('Results changed.');
    this.previousResults.pop();
    return {...result,canReturn:this.previousResults.length>0};
  }
  private references=new Map<string,{index:number;label:string;href:string}>();
  static async currentPage(chat:string,id:string,signal?:AbortSignal,action='read',reference?:string){
    const session=sessions.get(chat);
    if(!session||session.id!==id||session.busy||session.mode!=='idle'||!session.verifiedUrl)
      throw Error('The browser is no longer available for this request.');
    const expected=session.verifiedUrl;
    signal?.throwIfAborted();
    session.busy=true;
    session.mode='running';
    session.changed();
    const stop=()=>session.close();
    signal?.addEventListener('abort',stop,{once:true});
    try{
      if(action==='next'||action==='previous'){
        session.references.clear();
        try{return await session.paginate(expected,action==='previous');}
        catch(error){
          if(session.context.pages()[0]?.url()!==expected)session.close();
          throw error;
        }
      }
      const activePage=()=>{
        const pages=session.context.pages();
        if(pages.length!==1||pages[0].url()!==expected)throw Error('The active browser page changed.');
        return pages[0];
      };
      const revision=await session.checkpoint();
      const page=activePage();
      let moved=false;
      if(action==='down'||action==='up'){
        moved=await page.evaluate(({address,direction})=>{
          if(location.href!==address)throw Error('Page changed.');
          const before=scrollY;
          window.scrollBy({top:direction*Math.floor(innerHeight*.8),behavior:'instant'});
          return before!==scrollY;
        },{address:expected,direction:action==='down'?1:-1});
      }
      return await session.observe(async()=>{
        if(page!==activePage())throw Error('The active page changed.');
        const selected=reference?session.references.get(reference):undefined;
        if(action==='inspect'&&(!selected||revision!==session.revision))throw Error('Stale page reference.');
        const view=await page.evaluate(({address,selected})=>{
          if(location.href!==address)throw Error('Page changed.');
          const links=document.links;
          const inView=(node:Element)=>{
            const rect=node.getBoundingClientRect();
            return rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight&&
              rect.right>0&&rect.left<innerWidth&&getComputedStyle(node).visibility==='visible';
          };
          const label=(a:HTMLAnchorElement)=>a.innerText.trim().replace(/\s+/g,' ').slice(0,120);
          const anchors=[];
          for(let index=0;index<Math.min(links.length,500)&&anchors.length<12;index++){
            const link=links[index];
            if(!(link instanceof HTMLAnchorElement)||link.origin!==location.origin||!inView(link)||!label(link))continue;
            anchors.push({index,label:label(link),href:link.href});
          }
          let text='';
          if(selected){
            const match=anchors.find(a=>a.index===selected.index&&a.href===selected.href&&a.label===selected.label);
            if(!match)throw Error('Stale page reference.');
            const link=links[match.index] as HTMLAnchorElement;
            const card=link.closest<HTMLElement>('article,li,tr,[role="listitem"]')??link.parentElement??link;
            text=card.innerText.slice(0,1800);
          }else{
            const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
            for(let i=0;i<4000&&text.length<2000;i++){
              const node=walker.nextNode();
              if(!node)break;
              const el=node.parentElement;
              if(!el||!node.textContent?.trim()||el.closest('script,style,textarea,select,[contenteditable]')||!inView(el))continue;
              text+=node.textContent.trim().slice(0,500)+' ';
            }
          }
          return {title:document.title.slice(0,160),text:text.slice(0,2000),anchors,
            atTop:scrollY<=0,atBottom:scrollY+innerHeight>=document.documentElement.scrollHeight-1};
        },{address:expected,selected});
        const listedOffers=action==='read'?await productObservations(page):undefined;
        if(page!==activePage())throw Error('The page changed during inspection.');
        const {anchors,...result}=view;
        session.references.clear();
        const prefix=randomUUID().slice(0,8);
        const links=anchors.map((anchor,index)=>{
          const ref=prefix+'-'+index;
          session.references.set(ref,anchor);
          return {ref,label:anchor.label};
        });
        return {...result,links,moved,listedOffers,coverage:session.coverage()};
      });
    }finally{
      signal?.removeEventListener('abort',stop);
      if(!session.signal.aborted)session.finish();
    }
  }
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
  get isBusy(){return this.busy;}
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
    this.references.clear();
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
  remember(verifiedUrl:string){
    this.signal.throwIfAborted();
    this.verifiedUrl=verifiedUrl;
    this.results.add(verifiedUrl);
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
    session.references.clear();
    session.beginResults();
    session.busy=true;session.mode='running';session.changed();
    return session;
  }
}
