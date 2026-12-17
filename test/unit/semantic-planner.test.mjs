import test from 'node:test';
import assert from 'node:assert/strict';
import {currentPhotoOperation,semanticPlan,resolveSource,sourceLines,parseSemanticPlan,planWithRecovery,TranslationClarification,requestPreview} from '../../dist/main/semantic-planner.js';
import {translationArguments} from '../../dist/main/translation.js';
import {specialistOffer} from '../../dist/main/specialist-proposal.js';
import {buildContentRegistry} from '../../dist/main/content-registry.js';
import {browserRequest} from '../../dist/main/native-action.js';
import {validateBrowserArguments} from '../../dist/main/browser-launch.js';
import {publicSearchTarget} from '../../dist/main/browser-search.js';
const signal=new AbortController().signal;
const plan={kind:'translate',effort:'normal',sourceRef:'current-message',language:'Chinese'};
test('whole document with exact edge instruction',()=>{assert.equal(resolveSource({...plan,instruction:'Translate this'},'First\nSecond\nTranslate this',''),'First\nSecond');assert.throws(()=>resolveSource({...plan,instruction:'invented'},'x',''));});
test('long document preserved without indices',()=>{const body='Paragraph.\n'.repeat(10000).trim();assert.equal(resolveSource({...plan,instruction:'Translate:'},'Translate: '+body,''),body);});
test('previous document is not altered by current instruction',()=>assert.equal(resolveSource({...plan,sourceRef:'previous-document',instruction:'Translate:'},'Translate:','Original document'),'Original document'));
test('long source preserved',()=>{const s='a'.repeat(3000);assert.equal(sourceLines(s).join(''),s);});
test('chat requires no translation parameters',()=>assert.deepEqual(parseSemanticPlan('{"kind":"chat","effort":"small"}'),{kind:'chat',effort:'small'}));
test('invalid plan rejected',()=>assert.throws(()=>parseSemanticPlan('{}')));
test('capability question uses intent stage only',async()=>{const old=fetch;let calls=0;try{globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify({message:{content:JSON.stringify({intent:'question',kind:'translate',effort:'small',contextScope:'standalone'})}}));};assert.equal((await semanticPlan('http://localhost','small','what is the longest text you can translate','','',signal)).kind,'chat');assert.equal(calls,1);}finally{globalThis.fetch=old;}});
test('recovery sends error back and escalates',async()=>{const calls=[];const p=await planWithRecovery(['small','large'],async(tag,feedback)=>{calls.push([tag,feedback]);if(tag==='small')throw Error('Invalid source range');return {kind:'chat',effort:'normal'};},signal,()=>{});assert.equal(p.kind,'chat');assert.equal(calls.length,3);assert.match(calls[2][1],/Invalid source range/);});
test('exhausted planning fails explicitly',async()=>assert.rejects(planWithRecovery(['small'],async()=>{throw Error('bad');},signal,()=>{}),/execution plan/));
test('valid plan is accepted without another semantic reviewer',async()=>{let calls=0;const p=await planWithRecovery(['small','large'],async()=>{calls++;return plan;},signal,()=>{});assert.equal(calls,1);assert.equal(p,plan);});

test('a failing local service does not trigger repeated calls or load larger models', async () => {
  const original = globalThis.fetch;
  try {
    for (const status of [429, 500, 503]) {
      const models = [];
      globalThis.fetch = async (_url, opts) => {
        models.push(JSON.parse(opts.body).model);
        return new Response('Service unavailable', { status });
      };
      await assert.rejects(planWithRecovery(['small','larger'],
        tag => semanticPlan('http://localhost', tag, 'Hello', '', '', signal),
        signal, () => {}), new RegExp('Planner HTTP ' + status));
      assert.deepEqual(models, ['small']);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('photo analysis retains the original source and does not ask for translation language',async()=>{
  const query='what do you see there and solve the math question';
  const current={id:'now',role:'user',content:query,attachments:[{filename:'page.jpg',storedPath:'chat-attachments/test/page.jpg',mimeType:'image/jpeg',kind:'image'}]};
  const registry=buildContentRegistry([],current,query);
  const image=registry.entries.find(e=>e.current&&e.type==='attachment');
  assert.ok(image);
  const old=globalThis.fetch;
  try{
    globalThis.fetch=async()=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify({operation:'analyze',language:''})}}));
    const p=await currentPhotoOperation('http://localhost','mock',query,registry,'',signal);
    assert.equal(p.kind,'vision');
    assert.deepEqual(p.sourceRefs,[image.ref]);
    assert.equal(p.translateText,false);
    assert.equal(p.extractText,false);
    globalThis.fetch=async()=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify({operation:'translate',language:''})}}));
    assert.equal(await currentPhotoOperation('http://localhost','mock',query,registry,'',signal),undefined);
    assert.equal(await currentPhotoOperation('http://localhost','mock',query,registry,'Chinese',signal),undefined);
    let calls=0;
    globalThis.fetch=async()=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(++calls===1?{kind:'translate',intent:'action',effort:'small',contextScope:'standalone'}:{kind:'vision',effort:'normal',sourceRefs:[image.ref],continuation:false,translateText:false,extractText:false,language:''})}}));
    const recovered=await semanticPlan('http://localhost','mock',query,'','',signal,'',registry);
    assert.equal(recovered.kind,'vision');
    assert.deepEqual(recovered.sourceRefs,[image.ref]);
    assert.equal(recovered.translateText,false);
    assert.equal(calls,2);
  }finally{globalThis.fetch=old;}
});
test('browser visit binds a known bare hostname and exact explicit URL',()=>{
  const visit=site=>({operation:'visit',site,application:''});
  assert.equal(browserRequest(visit('amazon.com'),'can you go to amazon.com').target,'https://www.amazon.com/');
  const url='http://www.amazon.com/';
  assert.equal(browserRequest(visit(url),'open a web browser and type in '+url).target,url);
  assert.equal(browserRequest(visit('https://www.amazon.com/'),'open '+url),undefined);
  assert.equal(browserRequest(visit('amazon.com'),'open amazon.com or google.com'),undefined);
  assert.equal(browserRequest(visit('amazon.com'),'open amazon.com.example.org'),undefined);
  assert.equal(browserRequest(visit('amazon.com'),'open amazon.com and https://example.org'),undefined);
  assert.equal(browserRequest({operation:'other',site:'amazon.com',application:''},'do not open amazon.com'),undefined);
});

test('online research needs no user-supplied URL and cannot dispatch a guessed native action',async()=>{
  const query='can you go online to check new deepseek models';
  const old=globalThis.fetch;
  const response=content=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(content)}}));
  try{
    let calls=0;
    globalThis.fetch=async()=>{calls++;return response({intent:'question',kind:'web',effort:'normal',contextScope:'standalone'});};
    const direct=await semanticPlan('http://localhost','mock',query,'','',signal);
    assert.equal(direct.kind,'web');
    assert.equal(direct.nativeAction,undefined);
    assert.equal(calls,1);
    calls=0;
    globalThis.fetch=async(_url,opts)=>{
      const req=JSON.parse(opts.body);
      if(++calls===1)return response({intent:'action',kind:'computer',effort:'small',contextScope:'standalone',requiredEffects:['navigate'],nativeAction:{name:'computer_open',application:'default-browser',target:'https://example.org/'}});
      assert.ok(req.format.properties.operation.enum.includes('research'));
      return response({operation:'research',site:'',application:''});
    };
    const repaired=await semanticPlan('http://localhost','mock',query,'','',signal);
    assert.equal(repaired.kind,'web');
    assert.equal(repaired.intent,'question');
    assert.deepEqual(repaired.requiredEffects,[]);
    assert.equal(repaired.nativeAction,undefined);
    assert.equal(calls,2);
  }finally{globalThis.fetch=old;}
});

test('visible public search uses a host-generated provider URL and model-formulated phrase',()=>{
  const request='can you go online to check new deepseek models';
  const target=new URL(publicSearchTarget('new deepseek models',request));
  assert.equal(target.origin,'https://lite.duckduckgo.com');
  assert.equal(target.pathname,'/lite/');
  assert.equal(target.searchParams.get('q'),'new deepseek models');
  // LLM-driven: the model may formulate/normalize its own phrase; host
  // token-binding to user wording is removed. Only the safety boundary
  // (private-data-shaped phrases) still blocks.
  assert.equal(new URL(publicSearchTarget('latest DeepSeek model releases',request)).searchParams.get('q'),'latest DeepSeek model releases');
  assert.throws(()=>publicSearchTarget('account 123456789','search account 123456789'),/safety boundary/);
  assert.throws(()=>publicSearchTarget('mail me at user@example.org',request),/safety boundary/);
});

test('named homepage binding survives the downstream browser dispatch guard',()=>{
  const request='Open Amazon.com in Microsoft Edge';
  const action=browserRequest({operation:'visit',site:'Amazon.com',application:'Microsoft Edge'},request);
  assert.equal(action.target,'https://www.amazon.com/');
  assert.doesNotThrow(()=>validateBrowserArguments(request,action.application,action.target));
  for(const wrong of ['https://www.google.com/','http://www.amazon.com/','https://www.amazon.com/private']){
    assert.throws(()=>validateBrowserArguments(request,action.application,wrong));
  }
  assert.throws(()=>validateBrowserArguments(request,'default-browser',action.target));
  assert.throws(()=>validateBrowserArguments('Open Amazon.com or google.com','default-browser',action.target));
  assert.throws(()=>validateBrowserArguments('Open amazon.com.example.org','default-browser',action.target));
  assert.throws(()=>validateBrowserArguments('Open amazon.com and https://example.org','default-browser',action.target));
  for(const fragment of ['amazon.com/path','amazon.com:8080','amazon.com?q=1','amazon.com#offers','ftp://amazon.com']){
    assert.equal(browserRequest({operation:'visit',site:'amazon.com',application:''},'Open '+fragment),undefined);
    assert.throws(()=>validateBrowserArguments('Open '+fragment,'default-browser',action.target));
  }
  const exact='https://example.org/Path?x=MixedCase#Part';
  assert.doesNotThrow(()=>validateBrowserArguments('Open '+exact,'default-browser',exact));
  assert.throws(()=>validateBrowserArguments('Open '+exact,'default-browser',exact.toLowerCase()));
});

test('photo shortcut delegates inconsistent extraction and translation choices',async()=>{
  const request='Extract this and translate into Chinese';
  const registry=buildContentRegistry([],{id:'now',role:'user',content:request,attachments:[{filename:'page.jpg',storedPath:'chat-attachments/test/page.jpg',mimeType:'image/jpeg',kind:'image'}]},request);
  const old=globalThis.fetch;
  const reply=value=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(value)}}));
  try{
    globalThis.fetch=async()=>reply({operation:'extract',language:''});
    assert.equal(await currentPhotoOperation('http://localhost','mock',request,registry,'',signal),undefined);
    globalThis.fetch=async()=>reply({operation:'extract_and_translate',language:'Chinese'});
    const plan=await currentPhotoOperation('http://localhost','mock',request,registry,'',signal);
    assert.equal(plan.kind,'translate');
    assert.equal(plan.language,'Chinese');
    assert.equal(plan.extractText,true);
    assert.equal(plan.translateText,true);
  }finally{globalThis.fetch=old;}
});

test('photo translation without a target does not inherit the preferred reply language',async()=>{
  const request='Please translate this photo';
  const registry=buildContentRegistry([],{id:'now',role:'user',content:request,attachments:[{filename:'page.jpg',storedPath:'chat-attachments/test/page.jpg',mimeType:'image/jpeg',kind:'image'}]},request);
  const image=registry.entries.find(e=>e.current&&e.type==='attachment');
  const old=globalThis.fetch;
  let calls=0;
  try{
    globalThis.fetch=async()=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(++calls===1
      ? {kind:'translate',intent:'action',effort:'small',contextScope:'standalone'}
      : {kind:'translate',effort:'normal',sourceRefs:[image.ref],continuation:false,translateText:true,extractText:false,language:''})}}));
    await assert.rejects(()=>semanticPlan('http://localhost','mock',request,'','Chinese',signal,'',registry),err=>{
      assert.ok(err instanceof TranslationClarification);
      assert.equal(err.pendingPhoto.id,image.id);
      return true;
    });
    assert.equal(calls,2);
  }finally{globalThis.fetch=old;}
});

// 2026-12-16 owner regression: a long article with the translation
// instruction AFTER it was routed to computer/small with zero tools and
// refused by the deterministic gate, while instruction-first worked.
const longArticle=('The browser window shows the computer settings page. '+
  'Click the button, open the download folder and run "setup.exe" to check the file. ').repeat(160);

test('translation target binds at either message edge',()=>{
  assert.deepEqual(translationArguments('Translate the following text into Chinese:\n'+longArticle),
    {language:'Chinese',instruction:'Translate the following text into Chinese:'});
  assert.deepEqual(translationArguments('Translate the following text into Chinese.\n'+longArticle),
    {language:'Chinese',instruction:'Translate the following text into Chinese.'});
  assert.deepEqual(translationArguments(longArticle+'\nTranslate the above text to Chinese.'),
    {language:'Chinese',instruction:'Translate the above text to Chinese.'});
  // A colon in the article's first line must not suppress the trailing instruction.
  assert.deepEqual(translationArguments('Note: this report covers browsers.\n'+longArticle+
    '\nTranslate the above text to Chinese.'),
    {language:'Chinese',instruction:'Translate the above text to Chinese.'});
  // Conflicting edge targets stay unbound for the model to resolve.
  assert.deepEqual(translationArguments('Translate into French:\n'+longArticle+
    '\nTranslate the above text to Chinese.'),{});
  assert.deepEqual(translationArguments('Translate hello into Chinese'),{language:'Chinese'});
});

test('long request preview is bounded and keeps both edges visible',()=>{
  const text=longArticle+'\nTranslate the above text to Chinese.';
  const preview=requestPreview(text);
  assert.equal(preview.totalChars,text.length);
  assert.ok(preview.tail.includes('Translate the above text to Chinese.'));
  assert.ok(JSON.stringify(preview).length<3000);
  assert.equal(requestPreview('short request'),'short request');
});

test('specialist offer accepts a trailing translation instruction',()=>{
  const text=longArticle+'\nTranslate the above text to Chinese.';
  const registry=buildContentRegistry([],{id:'now',role:'user',content:text},text);
  const offer=specialistOffer(text,registry,translationArguments(text));
  assert.equal(offer.request,'Translate the above text to Chinese.');
  assert.equal(offer.language,'Chinese');
  assert.deepEqual(offer.operations,['translate_current_text']);
});

test('instruction after a long article is not stranded on a tool-free computer route',async()=>{
  const old=globalThis.fetch;
  try{
    for(const text of [
      'Note: this report covers browsers.\n'+longArticle+'\nTranslate the above text to Chinese.',
      longArticle+'\nTranslate the above text into Chinese.\n'+longArticle,
    ]){
      const registry=buildContentRegistry([],{id:'now',role:'user',content:text},text);
      let calls=0;const payloads=[];
      globalThis.fetch=async(_url,opts)=>{
        calls++;payloads.push(JSON.parse(opts.body).messages[1].content);
        // First pass misreads the article topic as a computer operation
        // with no concrete action; the parameter pass must re-select.
        const body=calls===1
          ? {intent:'action',kind:'computer',effort:'small',contextScope:'standalone'}
          : {kind:'translate',effort:'normal',sourceRefs:['current-message'],continuation:false,language:'Chinese'};
        return new Response(JSON.stringify({done:true,message:{content:JSON.stringify(body)}}));
      };
      const p=await semanticPlan('http://localhost','mock',text,'','',signal,'',registry);
      assert.equal(p.kind,'translate');
      assert.equal(p.language,'Chinese');
      assert.deepEqual(p.sourceRefs,['current-message']);
      assert.equal(calls,2);
      for(const payload of payloads)assert.ok(payload.length<6000,'planner payload must stay bounded');
    }
  }finally{globalThis.fetch=old;}
});

test('instruction before a long article keeps the one-call inline path',async()=>{
  const old=globalThis.fetch;
  try{
    const text='Translate the following text into Chinese.\n'+longArticle;
    const registry=buildContentRegistry([],{id:'now',role:'user',content:text},text);
    let calls=0;
    globalThis.fetch=async()=>{calls++;
      return new Response(JSON.stringify({done:true,message:{content:JSON.stringify(
        {intent:'action',kind:'translate',effort:'normal',contextScope:'standalone'})}}));};
    const p=await semanticPlan('http://localhost','mock',text,'','',signal,'',registry);
    assert.equal(p.kind,'translate');
    assert.equal(p.language,'Chinese');
    assert.equal(p.instruction,'Translate the following text into Chinese.');
    assert.equal(calls,1);
  }finally{globalThis.fetch=old;}
});
