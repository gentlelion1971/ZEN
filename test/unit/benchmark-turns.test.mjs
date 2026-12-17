import test from 'node:test';
import assert from 'node:assert/strict';
import {benchmarkTurns, mockProvider, ollamaProvider, renderMarkdown} from '../../scripts/benchmark-turns.mjs';

test('turn benchmark: mock provider separates cold/warm, counts calls, samples RAM/VRAM', async () => {
  const report = await benchmarkTurns({provider: mockProvider(), rounds: 3});
  assert.equal(report.failures, 0);
  assert.equal(report.samples.length, 9);
  assert.equal(report.samples.filter(s => s.cold).length, 1);
  assert.ok(report.samples.every(s => s.modelCalls === 1 && s.ok));
  assert.ok(report.samples.every(s => Number.isFinite(s.firstTokenMs) && Number.isFinite(s.totalMs)));
  assert.ok(report.samples.every(s => s.ramBefore.hostUsedBytes > 0 && s.vramBytes > 0));
  const warm = report.summary.find(r => r.group === 'direct-chat:warm');
  assert.equal(warm.attempts, 2);
  assert.equal(warm.modelCalls, 2);
  assert.ok(warm.totalP50Ms !== null && warm.peakVramBytes > 0);
  assert.match(renderMarkdown(report), /direct-chat:warm/);
  assert.match(renderMarkdown(report), /Mock-provider numbers validate the harness only/);
});

test('turn benchmark: failures are counted, not hidden', async () => {
  const broken = {name: 'broken', calls: 0,
    async chat() { this.calls++; throw Error('down'); }, async vramBytes() { return null; }};
  const report = await benchmarkTurns({provider: broken, rounds: 1});
  assert.equal(report.failures, 3);
  assert.ok(report.samples.every(s => !s.ok && s.error === 'Error'));
});

test('turn benchmark: ollama provider streams, detects cold, never unloads', async () => {
  const bodies = [];
  let resident = false;
  const request = async (url, opts) => {
    if (url.endsWith('/api/ps')) {
      return Response.json({models: resident
        ? [{name: 'qwen3.5:9b', size_vram: 6_600_000_000}] : []});
    }
    bodies.push(JSON.parse(opts.body));
    resident = true;
    return new Response('{"message":{"content":"42"}}\n{"done":true,"load_duration":500000000}');
  };
  const provider = ollamaProvider('qwen3.5:9b', request);
  const report = await benchmarkTurns({provider, model: 'qwen3.5:9b', rounds: 1,
    turnTypes: [{kind: 'direct-chat', prompt: 'What is 6 times 7?', expect: '42'}]});
  assert.equal(report.failures, 0);
  assert.equal(report.samples[0].cold, true);
  assert.equal(report.samples[0].loadMs, 500);
  assert.equal(bodies[0].keep_alive, '5m');
  assert.ok(bodies.every(b => b.keep_alive !== 0));
});

test('benchmark traverses the production chat stream with pinned desk and expiring specialist', async t => {
  const {ollamaChatStream} = await import('../../dist/main/ollama.js');
  const {ollamaResidency} = await import('../../dist/main/model-residency.js');
  const baseUrl = 'http://127.0.0.1:19322';
  ollamaResidency.selectFrontDesk(baseUrl,'desk');
  const requests=[];
  t.mock.method(globalThis,'fetch',async (_,init)=>{
    requests.push(JSON.parse(init.body));
    return new Response('{"message":{"content":"42"},"done":true}\n');
  });
  const provider = {
    name:'fixture', get calls(){return requests.length;},
    async chat({prompt}) {
      const model = prompt.includes('Translate') ? 'specialist' : 'desk';
      const start = performance.now();
      let firstTokenMs;
      const result = await ollamaChatStream({baseUrl,model,messages:[{role:'user',content:prompt}],
        onToken:()=>{firstTokenMs ??= performance.now()-start;}});
      return {answer:result.content,cold:requests.filter(r=>r.model===model).length===1,
        firstTokenMs,totalMs:performance.now()-start,vramBytes:null};
    },
  };
  const report=await benchmarkTurns({provider,rounds:3});
  assert.equal(report.failures,0);
  assert.equal(report.samples.length,9);
  assert.ok(report.samples.every(s=>s.modelCalls===1 && s.totalMs>=s.firstTokenMs));
  assert.deepEqual(requests.map(r=>r.keep_alive),[-1,-1,'5m',-1,-1,'5m',-1,-1,'5m']);
});

test('turn benchmark: concurrency peaks and cancellation settles with recovery', async () => {
  const report = await benchmarkTurns({provider: mockProvider({coldMs: 20, totalMs: 20}),
    rounds: 2, concurrency: 3, cancelProbe: true});
  assert.equal(report.failures, 0);
  assert.equal(report.peakConcurrency, 3);
  assert.ok(report.wallMs > 0);
  assert.equal(report.cancellation.outcome, 'AbortError');
  assert.equal(report.cancellation.recovered, true);
  assert.ok(report.cancellation.settleMs < 1000);
  assert.match(renderMarkdown(report), /Cancellation probe/);
  await assert.rejects(benchmarkTurns({provider: mockProvider(), concurrency: 99}));
});
