import {productObservations} from './product-observations.js';
import {detectAccessChallenge,accessChallengeMessage} from './browser-access.js';
// Microsoft Playwright's local MCP server ships in the pinned playwright-core.
// Keep the transport private. Only navigation is exposed here, never arbitrary
// MCP requests, script evaluation, file operations or a debugging port.
import {createRequire} from 'node:module';
import {appVersion} from './app-version.js';
import type {BrowserSession} from './browser-session.js';
import type {BrowserContext} from 'playwright';

type Packet={id?:number;result?:{isError?:boolean};error?:unknown};
interface Server{
  connect(transport:object):Promise<void>;
  close():Promise<void>;
}

export async function navigateVisible(context:BrowserContext,url:string,signal?:AbortSignal,session?:BrowserSession,expectedRevision?:number,expectedFrom?:string){
  const {tools}=createRequire(import.meta.url)('playwright-core/lib/coreBundle');
  const server:Server=await tools.createConnection({
    ignoreRoots:true,saveSession:false,snapshot:{mode:'none'},webMcp:false,
    timeouts:{navigation:20000,action:5000},
  },async()=>context);
  let loaded='';
  const record=(response:import('playwright').Response)=>{
    const request=response.request();
    if(request.isNavigationRequest()&&!request.frame().parentFrame()){
      loaded=response.ok()?response.url():'';
    }
  };
  context.on('response',record);
  let next=0;
  const pending=new Map<number,(packet:Packet)=>void>();
  const transport={
    onmessage:undefined as undefined|((packet:object)=>void),
    async start(){},
    async send(packet:Packet){if(packet.id)pending.get(packet.id)?.(packet);},
    async close(){for(const finish of pending.values())finish({error:true});pending.clear();}
  };

  const stop=()=>{void context.close().catch(()=>{});void transport.close();};
  async function request(method:string,params:object){
    const deadline=AbortSignal.any([AbortSignal.timeout(25000),...(signal?[signal]:[])]);
    deadline.throwIfAborted();
    const id=++next;
    deadline.addEventListener('abort',stop,{once:true});
    try{
      const packet=await new Promise<Packet>(resolve=>{
        pending.set(id,resolve);
        transport.onmessage!({jsonrpc:'2.0',method,params,id});
      });
      deadline.throwIfAborted();
      if(packet.error||!packet.result||packet.result.isError)throw Error('The browser could not verify navigation.');
    }finally{
      pending.delete(id);
      deadline.removeEventListener('abort',stop);
    }
  }
  try{
    await server.connect(transport);
    await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'ZEN',version:appVersion()}});
    transport.onmessage!({jsonrpc:'2.0',method:'notifications/initialized'});
    const revision=await session?.checkpoint();
    if(expectedRevision!==undefined&&revision!==expectedRevision)throw Error('Browser control changed before navigation.');
    if(expectedFrom!==undefined&&(context.pages().length!==1||context.pages()[0]?.url()!==expectedFrom))
      throw Error('The active page changed before navigation.');
    const navigate=()=>request('tools/call',{name:'browser_navigate',arguments:{url}});
    if(session)await session.perform(revision!,navigate);else await navigate();
    const initial=context.pages()[0];
    let loadedWithFragment='';
    const read=async()=>{
      if(context.pages()[0]!==initial||(session&&await session.checkpoint()!==revision))throw Error('The active page changed during takeover.');
      const pages=context.pages();
      if(pages.length!==1)throw Error('The browser did not reach a single page.');
      const page=pages[0];
      const observed=page.url();
      // Real sites redirect (homepages, locale and sign-in hops). A final
      // address on the same authorized origin is a successful navigation;
      // a different origin never is, and the route guard already aborts
      // off-origin top-level hops.
      if(new URL(observed).origin!==new URL(url).origin)
        throw Error('Navigation left the authorized site.');
      if(!loaded||observed.split('#')[0]!==loaded.split('#')[0])
        throw Error('The requested page did not return a successful response.');
      const title=await page.title();
      const text=await page.locator('body').innerText({timeout:4000});
      // Never report a blank page as verified. A bot wall or sign-in page
      // has text and is surfaced by access-challenge detection below; a
      // truly empty render is an honest failure, not a success.
      if(!text.trim()&&!title.trim()){
        const rendered=await page.evaluate(()=>!!document.querySelector('img,canvas,video,svg,input,button,a'));
        if(!rendered)throw Error('The page loaded blank; nothing rendered. The site may be blocking this browser session.');
      }
      const listedOffers=await productObservations(page);
      signal?.throwIfAborted();
      if(page.url()!==observed)throw Error('The page changed while it was being read.');
      loadedWithFragment=observed;
      const reported=new URL(observed);
      reported.search='';reported.hash='';
      const accessChallenge=detectAccessChallenge(title,text);
      if(accessChallenge)
        return {navigationVerified:true,url:reported.href,title:title.slice(0,200),
          text:accessChallengeMessage(accessChallenge),listedOffers:[],accessChallenge};
      return {navigationVerified:true,url:reported.href,title:title.slice(0,200),text:text.slice(0,listedOffers.length?1800:4000),listedOffers};
    };
    // Real storefronts keep mutating after load (redirects, locale and
    // personalization hops). A page that changes while being read is
    // retried after it settles, bounded, instead of failing the turn and
    // closing the browser the user is looking at.
    let observation;
    for(let attempt=0;;attempt++){
      try{observation=await (session?session.observe(read):read());break;}
      catch(error){
        const changed=error instanceof Error&&/changed while it was being read|did not return a successful response|Execution context was destroyed|Target page, context or browser has been closed.*navigation/i.test(error.message);
        const page=context.pages()[0];
        if(!changed||attempt>=2||!page||new URL(page.url()).origin!==new URL(url).origin)throw error;
        await page.waitForLoadState('domcontentloaded',{timeout:5000}).catch(()=>{});
        await page.waitForTimeout(400);
        // Only a successful main-frame response can establish loaded.
        // A settled error document has a URL too.
        signal?.throwIfAborted();
      }
    }
    if(session){
      if(await session.checkpoint()!==revision||context.pages()[0]!==initial)
        throw Error('The active page changed during takeover.');
      session.remember(loadedWithFragment);
    }
    return {...observation,coverage:session?.coverage()};
  }finally{
    context.off('response',record);
    await server.close().catch(()=>{});
  }
}
