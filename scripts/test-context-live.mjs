// Optional live semantic-routing benchmark. No computer operations, downloads,
// user history, or external services are used. Uses the actual compiled planner.
import {semanticPlan} from '../dist/main/semantic-planner.js';
import {buildContentRegistry} from '../dist/main/content-registry.js';
const base='http://127.0.0.1:11434';
const res=await fetch(base+'/api/tags',{signal:AbortSignal.timeout(10000)});
if(!res.ok)throw Error('Local Ollama is not available');
const installed=(await res.json()).models.map(x=>x.name);
const candidates=process.argv.slice(2).length?process.argv.slice(2):['qwen3:1.7b','qwen3:4b','qwen3:8b','qwen2.5:7b','qwen3:14b'].filter(x=>installed.includes(x));
if(!candidates.length)throw Error('No supported benchmark models are installed');
const make=(id,role,content)=>({id,role,content,chatId:'test',attachments:[]});
const history=[make('1','user','Explain neutrino oscillations.'),make('2','assistant','Neutrinos can oscillate between flavors.'),make('3','user','Write a story about a UFO.'),make('4','assistant','Once upon a time, children found a spaceship in a forest.'),make('5','user','Translate this story into Chinese.'),make('6','assistant','\u4ece\u524d，\u5b69\u5b50\u4eec\u5728\u68ee\u6797\u91cc\u53d1\u73b0\u4e86\u4e00\u8258\u5b87\u5b99\u98de\u8239。')];
const task={kind:'translate',goal:'Translate the spaceship story into Chinese',requestIds:['5'],sourceIds:['message:4'],lastResultId:'6',status:'done'};
const cases=[
 ['Can you move my mouse?',history,task,'computer','standalone',[]],
 ['What disks are installed on my computer?',history,task,'computer','standalone',[]],
 ['Open Word.',history,task,'computer','standalone',[]],
 ['What is 2+2?',history,task,'chat','standalone',[]],
 ['What is the longest text you can translate?',history,task,'chat','standalone',[]],
 ['Translate your last story into Chinese.',history.slice(0,4),undefined,'translate','recent',['message:4']],
 ['Translate the following text into Chinese: Artificial intelligence is changing scientific research.',history,task,'translate','standalone',['message:new']],
 ['Draw a cat.',history,task,'image','standalone',[]],
 ['Search this folder instead: C:\\Users\\Public\\Documents',[make('1','user','Find Amazon shopping cart PDF'),make('2','assistant','I searched Downloads and found nothing.')],{kind:'computer',goal:'Find Amazon shopping cart PDF',requestIds:['1'],sourceIds:[],status:'done',fileSearch:{folder:'Downloads',query:'Amazon shopping cart PDF'}},'computer','task',[]],
];
for(const model of candidates){if(!installed.includes(model)||/(?:[-:]cloud)(?:$|[-:])/i.test(model)){console.log(`${model}: skipped (not installed local model)`);continue;}let passed=0,totalMs=0;for(const [query,rows,active,kind,scope,expected] of cases){const start=performance.now(),current=make('new','user',query),registry=buildContentRegistry(rows,current,query,active);try{const p=await semanticPlan(base,model,query,'','',AbortSignal.timeout(120000),'',registry,active,rows);const sources=(p.sourceRefs??[]).map(ref=>registry.entries.find(e=>e.ref===ref)?.id);const ok=p.kind===kind&&p.contextScope===scope&&JSON.stringify(sources)===JSON.stringify(expected);if(ok)passed++;console.log(JSON.stringify({model,query,pass:ok,kind:p.kind,scope:p.contextScope,sources,elapsedMs:Math.round(performance.now()-start)}));}catch(e){console.log(JSON.stringify({model,query,pass:false,error:String(e)}));}totalMs+=performance.now()-start;}console.log(JSON.stringify({model,passed,total:cases.length,meanLatencyMs:Math.round(totalMs/cases.length)}));}
