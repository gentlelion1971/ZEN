// Exercise the real ZEN front desk and direct Ollama, without opening an app,
// executing tools, fetching models, using user history or unloading any model.
import { freemem, totalmem } from 'node:os';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { warmFastModel } from '../dist/main/fast-response.js';
import { localTurn } from '../dist/main/local-turn.js';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
const prompt = 'What is 6 times 7? Reply with only the number.';
const local = 'http://127.0.0.1:11434';
const ms = start => Math.round(performance.now() - start);

function metrics(frame) {
  return {
    promptTokens: frame.prompt_eval_count ?? null,
    generatedTokens: frame.eval_count ?? null,
    loadMs: Number.isFinite(frame.load_duration) ? frame.load_duration / 1e6 : null,
    serverMs: Number.isFinite(frame.total_duration) ? frame.total_duration / 1e6 : null,
  };
}

async function readStream(response, start, sample) {
  let pending = '', answer = '', complete = false;
  function accept(line) {
    if (!line.trim()) return;
    const frame = JSON.parse(line);
    if (frame.error || complete || frame.done_reason === 'length') throw Error('Invalid stream');
    if (frame.message?.content) {
      sample.firstTokenMs ??= ms(start);
      answer += frame.message.content;
    }
    if (frame.done === true) {
      complete = true;
      Object.assign(sample, metrics(frame));
    }
  }
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + part).split('\n');
    pending = lines.pop();
    for (const line of lines) accept(line);
  }
  accept(pending);
  if (!complete) throw Error('Missing completion');
  return answer;
}

export async function benchmark(model, rounds = 3, emit = console.log, request = fetch) {
  if (!model || !Number.isInteger(rounds) || rounds < 1 || rounds > 20) {
    throw Error('Supply an installed local model tag and 1–20 rounds.');
  }
  async function list(endpoint) {
    const result = await request(local + endpoint, {redirect: 'error', signal: AbortSignal.timeout(5000)});
    if (!result.ok) throw Error('Local Ollama unavailable');
    const {models} = await result.json();
    return models.find(m => (m.name ?? m.model) === model);
  }
  const entry = await list('/api/tags');
  if (!entry || /cloud/i.test(model) || entry.remote_host || entry.remote_model || !entry.size) {
    throw Error('Expected an installed local model.');
  }
  // A local alias can refer to a cloud model even if its name does not say so.
  const show = await request(local + '/api/show', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({model}),
  });
  if (!show.ok) throw Error('Model metadata unavailable');
  const details = await show.json();
  if (details.remote_host || details.remote_model) throw Error('Expected an installed local model.');
  async function snapshot() {
    const info = await list('/api/ps');
    return {
      resident: !!info, context: info?.context_length ?? null,
      modelBytes: info?.size ?? null, vramBytes: info?.size_vram ?? null,
      hostUsedBytes: totalmem() - freemem(),
    };
  }
  let failures = 0;
  async function run(kind, round) {
    const before = await snapshot();
    const sample = {
      kind, round, model, version, before, at: new Date().toISOString(),
      chatCalls: 0, probes: 0, firstTokenMs: null, ok: false,
    };
    const start = performance.now();
    try {
      let answer;
      if (kind === 'direct') {
        sample.chatCalls++;
        const result = await request(local + '/api/chat', {
          method: 'POST', signal: AbortSignal.timeout(120000), redirect: 'error',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            model, stream: true, think: false, keep_alive: '5m',
            messages: [{role: 'user', content: prompt}],
            options: {temperature: 0, num_predict: 192, num_ctx: before.context ?? 2048},
          }),
        });
        if (!result.ok) throw Error('Ollama error');
        answer = await readStream(result, start, sample);
      } else {
        const observe = async (url, options) => {
          const chat = url.endsWith('/api/chat');
          if (chat) sample.chatCalls++;
          else sample.probes++;
          try {
            const response = await request(url, options);
            if (!response.ok) sample.httpStatus = response.status;
            // Capture the parsed frame once, without cloning the response stream.
            return {ok: response.ok, json: async () => {
              try {
                const frame = await response.json();
                if (chat) Object.assign(sample, metrics(frame));
                return frame;
              } catch (error) {
                sample.transport = error.name;
                throw error;
              }
            }};
          } catch (error) {
            sample.transport = error.name;
            throw error;
          }
        };
        const signal=AbortSignal.timeout(10000);
        if(kind==='cold-probe'){
          sample.delegated=!(await warmFastModel(local,undefined,model,signal,observe));
        }else{
          const reply=await localTurn({base:local,identity:{appVersion:version,selectedModel:model},
            text:prompt,language:'English',signal,fetcher:observe});
          answer=reply?.answer;
          sample.delegated=!reply;
          sample.actualModel=reply?.model??null;
          sample.unrelatedProposal=!!(reply?.navigate||reply?.move||reply?.picture||reply?.diagnostics);
        }
      }
      sample.ok = kind === 'cold-probe'
        ? sample.delegated && sample.chatCalls === 0 && !sample.httpStatus && !sample.transport
        : answer?.trim() === '42' && (kind==='direct'||(sample.actualModel===model&&!sample.unrelatedProposal));
    } catch (error) {
      sample.error = error.name;
    }
    sample.elapsedMs = ms(start);
    sample.after = await snapshot().catch(() => null);
    if (!sample.after || !sample.ok) failures++;
    emit(sample);
  }
  if (!(await snapshot()).resident) await run('cold-probe', 0);
  // First direct call may load the model. Exclude it from paired warm rounds.
  await run('direct', 0);
  for (let n = 1; n <= rounds; n++) {
    for (const kind of n % 2 ? ['front-desk', 'direct'] : ['direct', 'front-desk']) await run(kind, n);
  }
  return failures;
}

// Summaries include only paired warm observations. Startup and failed
// inferences remain separate and cannot count as fast successful answers.
function summarize(rows,model,kind){
  const samples=rows.filter(r=>r.kind===kind&&r.round>0);
  const times=samples.filter(r=>r.ok&&r.before.resident&&r.after?.resident)
    .map(r=>r.elapsedMs).sort((a,b)=>a-b);
  const percentile=q=>times[Math.ceil(q*times.length)-1]??null;
  return {kind:'warm-summary',path:kind,model,attempts:samples.length,warmSuccesses:times.length,
    failures:samples.filter(r=>!r.ok).length,chatCalls:samples.reduce((n,r)=>n+r.chatCalls,0),
    unrelatedProposals:samples.filter(r=>r.unrelatedProposal).length,
    p50Ms:percentile(.5),p95Ms:percentile(.95)};
}

async function candidates(){
  const response=await fetch(local+'/api/tags',{redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw Error('Local Ollama unavailable');
  const {models}=await response.json();
  return ['qwen3.5:9b','qwen3:8b','qwen3:8b-q8_0','qwen3:14b'].filter(tag=>
    models.some(m=>(m.name??m.model)===tag&&!m.remote_host&&!m.remote_model&&m.size>0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const tags=process.argv[2]==='--installed'?await candidates():[process.argv[2]];
    if(!tags.length)throw Error('No installed candidates');
    for(const tag of tags){
      const rows=[];
      const failures=await benchmark(tag,Number(process.argv[3]??3),row=>{
        rows.push(row);
        console.log(JSON.stringify(row));
      });
      for(const path of ['direct','front-desk'])console.log(JSON.stringify(summarize(rows,tag,path)));
      if(failures)process.exitCode=1;
    }
  } catch {
    console.error('Check local Ollama and run node scripts/benchmark-local.mjs <installed-local-tag|--installed> [1–20 rounds].');
    process.exitCode = 2;
  }
}
