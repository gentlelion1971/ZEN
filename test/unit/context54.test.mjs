import test from 'node:test';
import assert from 'node:assert/strict';
import {buildContentRegistry,resolveExecutionSources,selectedText,taskForPlan} from '../../dist/main/content-registry.js';
import {scopedRegistry,rankHistory,workingHistory,plannerCandidates} from '../../dist/main/context-manager.js';
import {semanticPlan,planWithRecovery} from '../../dist/main/semantic-planner.js';
import {checkTranslationOutput,translateTextChunked} from '../../dist/main/translation.js';
const make=(id,role,content)=>({id,role,content,attachments:[]});
const story='A spaceship story.\n\n'+('The teenagers explored the alien ship.\n'.repeat(5000));
const history=[make('old','assistant','Neutrino oscillations.'),make('older','user','Find Amazon shopping cart PDF'),make('pdf','assistant','Amazon shopping cart PDF was found'),make('oldimg','assistant','OCR private old image'),make('q','user','Tell me a story'),make('story','assistant',story),make('last','user','translate the story into Chinese'),make('answer','assistant','\u4ee5\u524d\u7684\u7ffb\u8bd1')];
history[3].attachments=[{filename:'old.png',storedPath:'chat-attachments/x/old.png',mimeType:'image/png'}];
const prior={kind:'translate',goal:'Translate historical story into Chinese',requestIds:['last'],sourceIds:['message:story'],lastResultId:'answer',status:'done'};
const response=obj=>new Response(JSON.stringify({done:true,done_reason:'stop',message:{content:JSON.stringify(obj)}}));
const signal=new AbortController().signal;
async function mockPlan(query,responses,inspect,task=prior,rows=history){const current=make('now','user',query),r=buildContentRegistry(rows,current,query,task);let n=0;const old=fetch;try{globalThis.fetch=async(_url,opts)=>{const req=JSON.parse(opts.body);inspect?.(req,n,r);assert.ok(n<responses.length,'Unexpected additional model call');const obj=typeof responses[n]==='function'?responses[n](r):responses[n];n++;return response(obj);};const p=await semanticPlan('http://localhost','mock',query,'','Chinese',signal,'',r,task,rows);return {p,r,n};}finally{globalThis.fetch=old;}}
const intent=(kind,contextScope,intent='action')=>({intent,kind,effort:'normal',contextScope});
const alias=(r,id)=>r.entries.find(e=>e.messageId===id&&e.type==='text').ref;
test('new mouse question never receives old translation, language preference, or attachments',async()=>{const {p,n}=await mockPlan('Can you move my mouse?',[intent('computer','standalone','question')],req=>{const input=JSON.parse(req.messages[1].content);assert.equal(input.latestRequest,'Can you move my mouse?');assert.doesNotMatch(req.messages[1].content,/Chinese|Neutrino|old.png|spaceship|activeTask|availableContent/);});assert.equal(p.kind,'computer');assert.equal(p.continuation,false);assert.equal(n,1);});
test('standalone executor context is empty, archived messages remain unchanged',()=>{assert.deepEqual(workingHistory(history,'standalone',prior),[]);assert.equal(history[5].content,story);});
test('recent retrieval is nearest-first, excludes stale attachment, keeps full source',async()=>{const {p,r}=await mockPlan('Translate your last story',[intent('translate','recent'),r=>({kind:'translate',effort:'normal',sourceMode:'single',sourceRefs:[alias(r,'story')],continuation:false,language:'Chinese'})],(req,n)=>{const input=JSON.parse(req.messages[1].content);if(n===0)assert.equal(input.availableContent,undefined);else{assert.equal(input.availableContent[1].preview,'\u4ee5\u524d\u7684\u7ffb\u8bd1');assert.doesNotMatch(req.messages[1].content,/old.png|Neutrino/);assert.equal(input.activeTask,undefined);}});assert.equal(selectedText(resolveExecutionSources(p,{...r,offered:r.entries})),story);});
test('context-dependent request can correct provisional operation without verifier',async()=>{const {p}=await mockPlan('Use fuzzy matching instead',[intent('chat','task','correction'),{kind:'computer',effort:'normal',sourceMode:'none',continuation:true,goal:'Search with fuzzy matching'}],(req,n)=>{if(n===1)assert.match(req.messages[1].content,/activeTask/);});assert.equal(p.kind,'computer');assert.equal(p.continuation,true);});
test('a new operation never inherits previous task source IDs even with mistaken continuation',()=>{const t=taskForPlan(prior,{kind:'computer',continuation:true},make('now','user','move mouse'),[]);assert.deepEqual(t.sourceIds,[]);assert.deepEqual(t.requestIds,['now']);});
test('standalone translation cannot reference archived source even if model tries it',async()=>{await assert.rejects(mockPlan('Translate Hello into Chinese',[intent('translate','standalone'),r=>({kind:'translate',effort:'normal',sourceMode:'single',sourceRefs:[alias(r,'story')],continuation:false,language:'Chinese'})]),/Unknown content reference/);});
test('multiple historical selections need explicit current-request scope evidence',async()=>{await assert.rejects(mockPlan('Translate that',[intent('translate','recent'),r=>({kind:'translate',effort:'normal',sourceMode:'multiple',sourceRefs:[alias(r,'story'),alias(r,'answer')],continuation:false,language:'Chinese'})]),/scope quote/);});
test('explicit entire-conversation request can read archive in chronological order',async()=>{const {p,r}=await mockPlan('Translate the entire conversation into Chinese',[intent('translate','all'),{kind:'translate',effort:'normal',sourceMode:'all',scopeEvidence:'entire conversation',continuation:false,language:'Chinese'}]);assert.equal(p.sourceRefs.length,history.length);assert.equal(selectedText(resolveExecutionSources(p,{...r,offered:r.entries})),history.map(m=>m.content).join('\n\n'));});
test('search ranks relevant records with recency tie breaker, no unrelated zero matches',()=>{const r=buildContentRegistry(history,make('now','user','Amazon shopping cart PDF'),'Amazon shopping cart PDF');const older=r.entries.filter(e=>!e.current);const ranked=rankHistory(older,'Amazon shopping cart PDF');assert.equal(ranked[0].messageId,'pdf');assert.equal(ranked[1].messageId,'older');assert.equal(ranked.length,2);});
test('two chat registries do not share historical references',()=>{const a=buildContentRegistry(history,make('a','user','translate story'),'story');const b=buildContentRegistry([make('b-old','assistant','Mouse ready')],make('b','user','move mouse'),'move mouse');assert.equal(scopedRegistry(b,'recent').offered.some(e=>e.text===story),false);assert.equal(scopedRegistry(a,'standalone').offered.length,1);});
test('working window bounded without modifying original',()=>{const h=workingHistory(history,'recent');assert.ok(h.length<=4);assert.equal(h.at(-1).id,'answer');assert.ok(h.reduce((n,m)=>n+m.content.length,0)<4500);assert.equal(history[5].content,story);});
test('prefer selected installed model; explicit local choice wins; cloud rejected',()=>{assert.deepEqual(plannerCandidates(['qwen3:1.7b','qwen3:8b'],'automatic','qwen3:1.7b'),['qwen3:1.7b','qwen3:8b']);assert.equal(plannerCandidates(['qwen3:1.7b','qwen3:8b'],'qwen3:1.7b','qwen3:8b')[0],'qwen3:1.7b');assert.deepEqual(plannerCandidates(['x:cloud'],'x:cloud','x:cloud'),[]);});
test('malformed generated loop or hidden think tags rejected, not silently displayed',()=>{assert.throws(()=>checkTranslationOutput('This is a repeated phrase. '.repeat(10),'source'),/Repeated/);assert.throws(()=>checkTranslationOutput('<think>secret</think> hello','source'),/reasoning/);assert.equal(checkTranslationOutput('\u4e2d\u6587 /no_think','source'),'\u4e2d\u6587');});
test('translation recovers structurally corrupt block before streaming',async()=>{let calls=0;const chunks=[];const r=await translateTextChunked({model:'mock',text:'hello',targetLanguage:'Chinese',chat:async()=>++calls===1?'<think>bad</think>':'\u4f60\u597d',onChunk:a=>chunks.push(a)});assert.equal(r.translation,'\u4f60\u597d');assert.deepEqual(chunks,['\u4f60\u597d']);assert.equal(calls,2);});
test('registry rejects records from a different chat even when supplied accidentally',()=>{const a={...make('old-a','assistant','Private A'),chatId:'A'};const b={...make('old-b','assistant','Private B'),chatId:'B'};const now={...make('new-b','user','Continue'),chatId:'B'};const r=buildContentRegistry([a,b],now,'Continue');assert.equal(r.entries.some(e=>e.text==='Private A'),false);assert.equal(r.entries.some(e=>e.text==='Private B'),true);});

test('a single constrained reference list drives mode and preserves first-stage intent', async () => {
  const {p,n} = await mockPlan('Translate the story', [
    intent('translate','recent'),
    r => ({kind:'translate', effort:'normal', intent:'question', continuation:false,
      language:'Chinese', sourceRefs:[alias(r,'story'),alias(r,'story')]}),
  ], (req, index) => {
    if (index !== 1) return;
    assert.equal(req.format.properties.sourceMode, undefined);
    assert.ok(req.format.required.includes('sourceRefs'));
    assert.ok(!req.format.properties.sourceRefs.items.enum.includes('entire-conversation'));
  });
  assert.equal(n, 2);
  assert.equal(p.intent, 'action');
  assert.equal(p.sourceMode, 'single');
  assert.equal(p.sourceRefs.length, 1);
});

test('missing references repair only the selection step with the same scoped candidates', async () => {
  const details = {kind:'translate',effort:'normal',language:'Chinese',continuation:false};
  let catalog;
  const {p,n} = await mockPlan('Translate the story', [
    intent('translate','recent'), {...details,sourceMode:'single'},
    r => ({...details,sourceRefs:[alias(r,'story')]}),
  ], (req,index) => {
    const input = JSON.parse(req.messages[1].content);
    if (index === 1) catalog = input.availableContent;
    if (index === 2) {
      assert.deepEqual(input.availableContent, catalog);
      assert.match(input.feedback,/sourceRefs/);
    }
  });
  assert.equal(n, 3);
  assert.equal(p.sourceMode, 'single');
});

test('unresolved references stop after one repair without switching models or redoing intent', async () => {
  const tags = [];
  const empty = {kind:'translate',effort:'normal',continuation:false,sourceRefs:[],language:'Chinese'};
  await assert.rejects(planWithRecovery(['local','larger'], async tag => {
    tags.push(tag);
    return (await mockPlan('Translate this',[intent('translate','recent'),empty,empty])).p;
  }, signal, () => {}), /specify the content/);
  assert.deepEqual(tags, ['local']);
});

test('deriving multiple mode still requires a current-request scope quote', async () => {
  await assert.rejects(mockPlan('Translate that', [intent('translate','recent'),
    r => ({kind:'translate',effort:'normal',sourceRefs:[alias(r,'answer'),alias(r,'story')],
      language:'Chinese',continuation:false})]), /scope quote/);
});

test('entire archive alias requires both prior authorization and evidence', async () => {
  const details = {kind:'translate',effort:'normal',language:'Chinese',continuation:false,
    sourceRefs:['entire-conversation'],scopeEvidence:'entire conversation'};
  const request = 'Translate the entire conversation';
  await assert.rejects(mockPlan(request,[intent('translate','recent'),details]),/not requested/);
  await assert.rejects(mockPlan(request,[intent('translate','all'),{...details,scopeEvidence:'other'}]),/scope quote/);
  const {p,r} = await mockPlan(request,[intent('translate','all'),details]);
  assert.equal(p.sourceMode,'all');
  assert.deepEqual(p.sourceRefs,history.map(row=>alias(r,row.id)));
});

test('parameter generation cannot add an unauthorized native action', async () => {
  await assert.rejects(mockPlan('What was that?', [intent('chat','recent','question'),
    {kind:'chat',effort:'normal',continuation:false,sourceRefs:[],nativeAction:{name:'computer_open',target:'https://example.org'}}]),
    /Unexpected native action/);
});

test('inline Portuguese article preserves all text and target without a parameter retry',async()=>{
 const article='📍 🇺🇸 Local: Estrada em uma região rural da Pensilvânia, Estados Unidos\n'+
   'Em 1979, um menino de apenas 9 anos teria vivido uma experiência extraordinária.\n'.repeat(40)+
   'O relato termina em 1979.';
 const query='translate the following to chinese: '+article;
 const {p,r,n}=await mockPlan(query,[intent('translate','standalone')]);
 assert.equal(n,1);
 assert.equal(p.language,'Chinese');
 assert.deepEqual(p.sourceRefs,['current-message']);
 assert.equal(selectedText(resolveExecutionSources(p,r),p.instruction),article);
});

test('spoken Traditional Chinese target survives an omitted language without escalation',async()=>{
 const query='\u90a3\u4e0d\u80fd\u628a\u6211\u8aaa\u7684\u9019\u53e5\u8a71 \u6b61\u8fce\u6210\u82f1\u6587';
 const {p,n}=await mockPlan(query,[intent('translate','recent'),r=>({
  kind:'translate',effort:'normal',sourceRefs:[alias(r,'last')],continuation:false,
 })],(req,index)=>{if(index===1)assert.ok(req.format.required.includes('language'));});
 assert.equal(n,2);
 assert.equal(p.language,'English');
});

test('missing destination asks for clarification without starting another model',async()=>{
 const attempts=[];
 await assert.rejects(planWithRecovery(['qwen3:8b','qwen3:14b'],async tag=>{
  attempts.push(tag);
  return (await mockPlan('Translate this passage',[intent('translate','recent'),{
   kind:'translate',effort:'normal',sourceRefs:[],language:'',continuation:false,
  }])).p;
 },signal,()=>{}),/Which language/);
 assert.deepEqual(attempts,['qwen3:8b']);
});

test('single explicitly targeted recent translation binds full original with one planner proposal',async()=>{
  const rows=[make('u','user','Tell me a story'),make('story','assistant',story)];
  const {p,r,n}=await mockPlan('Translate your last answer into Chinese',[r=>({...intent('translate','recent'),recentTextRef:alias(r,'story')})],req=>{
    const input=JSON.parse(req.messages[1].content);
    assert.equal(input.recentText.length,2);
    assert.ok(input.recentText.every(e=>e.type==='text'&&!e.current));
    assert.ok(req.messages[1].content.length<5000);
  },undefined,rows);
  assert.equal(n,1);assert.equal(p.language,'Chinese');
  assert.equal(selectedText(resolveExecutionSources(p,r)),story);
});
test('unoffered recent translation reference cannot bind archived content',async()=>{
  const rows=[make('old','assistant','secret old text'),make('a','user','a'),make('b','assistant','b'),make('c','user','c'),make('d','assistant','d')];
  const {p,r,n}=await mockPlan('Translate your last answer into Chinese',[
    r=>({...intent('translate','recent'),recentTextRef:alias(r,'old')}),
    r=>({kind:'translate',effort:'normal',sourceRefs:[alias(r,'d')],continuation:false,language:'Chinese'})],undefined,undefined,rows);
  assert.equal(n,2);assert.equal(selectedText(resolveExecutionSources(p,r)),'d');
});
