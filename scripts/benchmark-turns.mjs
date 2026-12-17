// Turn-type performance benchmark (Stage 5, Lane D).
//
// Measures cold/warm first-token and total latency plus model call counts
// per turn type, with RAM sampling and VRAM sampling when the provider
// reports it. Default provider is a deterministic in-process mock, so the
// harness is CI-safe and never touches a real model. Pass --ollama <tag>
// to measure a real installed local model on the owner's machine; that
// path only reads /api/ps and posts chat requests with keep_alive, it
// never unloads models or kills the provider.
//
// Usage:
//   node scripts/benchmark-turns.mjs [--rounds 5] [--out report.json]
//   node scripts/benchmark-turns.mjs --ollama qwen3.5:9b --rounds 10 --out report.json
// Writes <out> (JSON) and a sibling .md summary. Exit 1 if any sample fails.
import { freemem, totalmem } from 'node:os';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TURN_TYPES = [
  {kind: 'direct-chat', prompt: 'What is 6 times 7? Reply with only the number.', expect: '42'},
  {kind: 'front-desk', prompt: 'Hello, how are you today?', expect: null},
  {kind: 'specialist', prompt: 'Translate "good morning" to Chinese. Reply with only the translation.', expect: null},
];

const ms = start => Math.round((performance.now() - start) * 10) / 10;
const ramSample = () => ({hostUsedBytes: totalmem() - freemem(), rssBytes: process.memoryUsage().rss});

/** Deterministic mock provider: first call is "cold" (load delay), then warm. */
export function mockProvider({coldMs = 30, firstTokenMs = 5, totalMs = 12} = {}) {
  const loaded = new Set();
  let calls = 0;
  return {
    name: 'mock',
    get calls() { return calls; },
    async chat({model, prompt, signal}) {
      calls++;
      const cold = !loaded.has(model);
      loaded.add(model);
      const start = performance.now();
      const wait = delay => new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delay);
        signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, {once: true});
      });
      await wait(cold ? coldMs : firstTokenMs);
      const first = ms(start);
      await wait(Math.max(0, totalMs - firstTokenMs));
      return {
        answer: prompt.includes('6 times 7') ? '42' : 'ok',
        cold, firstTokenMs: first, totalMs: ms(start),
        loadMs: cold ? coldMs : 0, vramBytes: 6_600_000_000,
      };
    },
    async vramBytes() { return loaded.size ? 6_600_000_000 : 0; },
  };
}

/** Real local Ollama provider. Read-only residency probe plus chat posts. */
export function ollamaProvider(model, request = fetch, base = 'http://127.0.0.1:11434') {
  let calls = 0;
  return {
    name: `ollama:${model}`,
    get calls() { return calls; },
    async vramBytes() {
      const res = await request(base + '/api/ps', {redirect: 'error', signal: AbortSignal.timeout(5000)});
      if (!res.ok) return null;
      const {models} = await res.json();
      const entry = (models ?? []).find(m => (m.name ?? m.model) === model);
      return entry?.size_vram ?? 0;
    },
    async chat({prompt, signal}) {
      calls++;
      const before = await this.vramBytes().catch(() => null);
      const start = performance.now();
      const res = await request(base + '/api/chat', {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000),
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({model, stream: true, think: false, keep_alive: '5m',
          messages: [{role: 'user', content: prompt}],
          options: {temperature: 0, num_predict: 192}}),
      });
      if (!res.ok) throw Error(`Ollama HTTP ${res.status}`);
      let pending = '', answer = '', firstTokenMs = null, loadMs = null, done = false;
      const accept = line => {
        if (!line.trim()) return;
        const frame = JSON.parse(line);
        if (frame.error) throw Error('Ollama stream error');
        if (frame.message?.content) { firstTokenMs ??= ms(start); answer += frame.message.content; }
        if (frame.done === true) {
          done = true;
          loadMs = Number.isFinite(frame.load_duration) ? frame.load_duration / 1e6 : null;
        }
      };
      for await (const part of res.body.pipeThrough(new TextDecoderStream())) {
        const lines = (pending + part).split('\n');
        pending = lines.pop();
        for (const line of lines) accept(line);
      }
      accept(pending);
      if (!done) throw Error('Missing completion frame');
      return {answer, cold: before === 0, firstTokenMs, totalMs: ms(start), loadMs,
        vramBytes: await this.vramBytes().catch(() => null)};
    },
  };
}

function summarize(samples) {
  const groups = new Map();
  for (const s of samples) {
    const key = `${s.kind}:${s.cold ? 'cold' : 'warm'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const pct = (values, q) => values.length
    ? values[Math.min(values.length - 1, Math.ceil(q * values.length) - 1)] : null;
  return [...groups.entries()].sort().map(([key, rows]) => {
    const ok = rows.filter(r => r.ok);
    const first = ok.map(r => r.firstTokenMs).filter(Number.isFinite).sort((a, b) => a - b);
    const total = ok.map(r => r.totalMs).filter(Number.isFinite).sort((a, b) => a - b);
    return {group: key, attempts: rows.length, successes: ok.length,
      failures: rows.length - ok.length,
      modelCalls: rows.reduce((n, r) => n + r.modelCalls, 0),
      firstTokenP50Ms: pct(first, .5), firstTokenP95Ms: pct(first, .95),
      totalP50Ms: pct(total, .5), totalP95Ms: pct(total, .95),
      peakVramBytes: Math.max(0, ...rows.map(r => r.vramBytes ?? 0)) || null};
  });
}

export async function benchmarkTurns({provider, model = 'mock', rounds = 5, turnTypes = TURN_TYPES,
  concurrency = 1, cancelProbe = false} = {}) {
  if (!provider || !Number.isInteger(rounds) || rounds < 1 || rounds > 50 ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw Error('Supply a provider, 1-50 rounds and concurrency 1-8.');
  }
  const jobs = [];
  for (let round = 0; round < rounds; round++)
    for (const turn of turnTypes) jobs.push({turn, round});
  const samples = new Array(jobs.length);
  let next = 0, active = 0, peakConcurrency = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      const {turn, round} = jobs[index];
      const sample = {kind: turn.kind, round, model, at: new Date().toISOString(),
        ramBefore: ramSample(), ok: false};
      active++; peakConcurrency = Math.max(peakConcurrency, active);
      try {
        const result = await provider.chat({model, prompt: turn.prompt});
        Object.assign(sample, {cold: result.cold, firstTokenMs: result.firstTokenMs,
          totalMs: result.totalMs, loadMs: result.loadMs, vramBytes: result.vramBytes});
        sample.ok = turn.expect === null || result.answer?.trim() === turn.expect;
      } catch (error) {
        sample.error = error.name;
      } finally { active--; }
      sample.modelCalls = 1; // one chat attempt per sample; parallel-safe attribution
      sample.ramAfter = ramSample();
      samples[index] = sample;
    }
  };
  const wallStart = performance.now();
  await Promise.all(Array.from({length: Math.min(concurrency, jobs.length)}, worker));
  const wallMs = ms(wallStart);
  let cancellation = null;
  if (cancelProbe) {
    // Abort an in-flight request, measure settlement, then prove the next
    // request still succeeds (no wedged lease/queue after cancellation).
    const controller = new AbortController();
    const start = performance.now();
    const pending = provider.chat({model, prompt: turnTypes[0].prompt, signal: controller.signal})
      .then(() => 'completed', error => error.name);
    setTimeout(() => controller.abort(), 2);
    const outcome = await pending;
    const settleMs = ms(start);
    let recovered = false;
    try { recovered = !!(await provider.chat({model, prompt: turnTypes[0].prompt})); } catch {}
    cancellation = {outcome, settleMs, recovered, ok: outcome === 'AbortError' && recovered};
  }
  return {provider: provider.name, model, rounds, concurrency, peakConcurrency, wallMs,
    cancellation, generatedAt: new Date().toISOString(),
    summary: summarize(samples), samples,
    failures: samples.filter(s => !s.ok).length + (cancellation && !cancellation.ok ? 1 : 0)};
}

export function renderMarkdown(report) {
  const lines = [`# ZEN turn benchmark — ${report.provider}`, '',
    `Generated ${report.generatedAt}; rounds ${report.rounds}; concurrency ${report.concurrency ?? 1} (peak ${report.peakConcurrency ?? 1}); wall ${report.wallMs ?? 'n/a'} ms; failures ${report.failures}.`, '',
    ...(report.cancellation ? [`Cancellation probe: outcome ${report.cancellation.outcome}, settled in ${report.cancellation.settleMs} ms, recovered ${report.cancellation.recovered}.`, ''] : []),
    '| Group | Attempts | OK | Model calls | First-token p50/p95 ms | Total p50/p95 ms | Peak VRAM MiB |',
    '|---|---:|---:|---:|---:|---:|---:|'];
  for (const row of report.summary) {
    lines.push(`| ${row.group} | ${row.attempts} | ${row.successes} | ${row.modelCalls} | ` +
      `${row.firstTokenP50Ms ?? 'n/a'}/${row.firstTokenP95Ms ?? 'n/a'} | ` +
      `${row.totalP50Ms ?? 'n/a'}/${row.totalP95Ms ?? 'n/a'} | ` +
      `${row.peakVramBytes ? Math.round(row.peakVramBytes / 1048576) : 'n/a'} |`);
  }
  lines.push('', 'Mock-provider numbers validate the harness only; ' +
    'physical RTX 3060 evidence requires --ollama on the owner machine.');
  return lines.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const value = flag => { const i = args.indexOf(flag); return i === -1 ? undefined : args[i + 1]; };
  try {
    const tag = value('--ollama');
    const provider = tag ? ollamaProvider(tag) : mockProvider();
    const report = await benchmarkTurns({provider, model: tag ?? 'mock',
      rounds: Number(value('--rounds') ?? 5), concurrency: Number(value('--concurrency') ?? 1),
      cancelProbe: args.includes('--cancel-probe')});
    const out = value('--out') ?? 'benchmark-turns-report.json';
    writeFileSync(out, JSON.stringify(report, null, 2));
    writeFileSync(out.replace(/\.json$/, '') + '.md', renderMarkdown(report));
    console.log(renderMarkdown(report));
    console.log(`Wrote ${out}`);
    if (report.failures) process.exitCode = 1;
  } catch (error) {
    console.error(`Benchmark failed: ${error.message}`);
    console.error('Usage: node scripts/benchmark-turns.mjs [--ollama <installed-local-tag>] [--rounds 1-50] [--concurrency 1-8] [--cancel-probe] [--out report.json]');
    process.exitCode = 2;
  }
}
