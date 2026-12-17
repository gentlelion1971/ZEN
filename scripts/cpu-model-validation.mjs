// CPU small-model validation: packaged Linux app under Xvfb driven via CDP,
// backed by a REAL Ollama server running a small CPU model (no mock).
// This catches real-model behavior mock tests cannot: planner JSON quality,
// tool-call formatting, capability search follow-through, canned failures.
//
// Prereqs: Ollama serving on $OLLAMA_HOST (default 127.0.0.1:11435) with
// $ZEN_CPU_MODEL pulled (default qwen3:0.6b); app built+packaged
// (`npm run build && npm run dist:linux`).
// Run: node scripts/cpu-model-validation.mjs
// Report JSON: $ZEN_CPU_REPORT or /tmp/zen-cpu-model-report.json
// Screenshots: $ZEN_CPU_SHOTS or /tmp/zen-cpu-shots
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appPath = path.join(root, 'dist-packaged', 'linux-unpacked', 'zen-desktop');
const ollamaHost = process.env.OLLAMA_HOST || '127.0.0.1:11435';
const model = process.env.ZEN_CPU_MODEL || 'qwen3:0.6b';
const shots = process.env.ZEN_CPU_SHOTS || '/tmp/zen-cpu-shots';
const reportPath = process.env.ZEN_CPU_REPORT || '/tmp/zen-cpu-model-report.json';
fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.cpu-tmp-'));
const profile = path.join(tmp, 'profile');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const record = (name, ok, detail = '', ms = 0) => {
  results.push({ name, ok, detail: String(detail).slice(0, 500), ms });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ms ? ` (${Math.round(ms / 1000)}s)` : ''}${detail ? ` — ${String(detail).slice(0, 200)}` : ''}`);
};

// ---- Preflight: real Ollama + model ----
let tags;
try {
  tags = await (await fetch(`http://${ollamaHost}/api/tags`)).json();
} catch (e) {
  console.error(`FAIL Ollama not reachable at ${ollamaHost}: ${e.message}. Start it and pull ${model} first.`);
  process.exit(2);
}
const installed = (tags.models || []).map((m) => m.name);
if (!installed.some((m) => m === model || m.startsWith(model + ':'))) {
  console.error(`FAIL model ${model} not installed (have: ${installed.join(', ') || 'none'}). Run: ollama pull ${model}`);
  process.exit(2);
}
console.log(`Real Ollama at ${ollamaHost}, model ${model}, installed: ${installed.join(', ')}`);

// ---- Launch packaged app ----
const logFd = fs.openSync(path.join(tmp, 'app.log'), 'w');
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', appPath, '--no-sandbox',
  '--remote-debugging-port=19373', `--user-data-dir=${profile}`],
  { detached: true, stdio: ['ignore', logFd, logFd],
    env: { ...process.env, HOME: tmp, OLLAMA_HOST: ollamaHost } });
let page = null;
for (let i = 0; i < 40 && !page; i++) {
  try { const t = await (await fetch('http://127.0.0.1:19373/json')).json(); page = t.find((x) => x.type === 'page'); } catch {}
  if (!page) await sleep(1000);
}
if (!page) { console.error('FAIL app did not open a page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map(); const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(JSON.stringify(m.params.args?.map(a => a.value || a.description)).slice(0, 200));
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails?.text || '').slice(0, 200));
};
const cdp = (method, params = {}) => new Promise((resolve) => { const mid = ++id; pending.set(mid, resolve); ws.send(JSON.stringify({ id: mid, method, params })); });
await cdp('Runtime.enable'); await cdp('Page.enable');
const ev = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const bodyText = () => ev('document.body.innerText');
async function waitFor(label, fn, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(1000); }
  console.log(`  (timeout waiting: ${label})`); return false;
}
async function shot(name) {
  const r = await cdp('Page.captureScreenshot', { format: 'png' });
  if (r.result?.data) fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(r.result.data, 'base64'));
}
async function clickText(text, exact = false) {
  return ev(`(() => { const els=[...document.querySelectorAll('button,a,[role=button]')].filter(e=>e.offsetParent!==null);
    const el=els.find(e=>${exact ? `e.innerText.trim()===${JSON.stringify(text)}` : `e.innerText.includes(${JSON.stringify(text)})`});
    if(!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
}
async function send(text) {
  await ev(`(() => { const t=document.querySelector('textarea'); if(!t) return false;
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,${JSON.stringify(text)}); t.dispatchEvent(new Event('input',{bubbles:true})); t.focus(); return true; })()`);
  await sleep(300);
  await clickText('Send', true);
}
// Wait until the turn settles: task-state bar shows a terminal/waiting state
// and body text stops changing.
async function waitIdle(timeout = 300000) {
  const t0 = Date.now(); let last = ''; let stable = 0;
  while (Date.now() - t0 < timeout) {
    const text = await bodyText();
    const settled = /Done —|Failed|Waiting for your|Blocked|Cancelled/.test(text);
    if (settled && text === last) { if (++stable >= 3) return { text, ms: Date.now() - t0 }; }
    else stable = 0;
    last = text; await sleep(2000);
  }
  return { text: last, ms: Date.now() - t0, timeout: true };
}
const canned = (t) => /No tool succeeded|I could not verify the whole task|deterministic gate/i.test(t);

try {
  record('launch: wizard or main UI visible', await waitFor('ui', async () => (await bodyText())?.length > 50));
  await shot('01-launch');
  let text = await bodyText();
  if (/First-run setup|Welcome to ZEN/i.test(text)) {
    record('wizard: real Ollama detected', await waitFor('continue', async () => /Continue/.test(await bodyText())));
    await clickText('Continue', true); await sleep(1000); await shot('02-wizard');
    for (let i = 0; i < 5; i++) {
      text = await bodyText();
      if (/Start using ZEN/.test(text)) break;
      if (!(await clickText('Skip for now', true))) await clickText('Continue', true);
      await sleep(1000);
    }
    record('wizard: reached Done with installed small model (no forced download)',
      /Start using ZEN/.test(await bodyText()), (await bodyText()).slice(0, 200));
    await clickText('Start using ZEN', true);
  }
  record('main UI: composer visible', await waitFor('composer', async () => ev(`Boolean(document.querySelector('textarea'))`)));
  await clickText('New chat'); await sleep(800);

  const only = process.env.ZEN_CPU_ONLY || '';
  const scenario = async (name, prompt, judge, timeout = 600000) => {
    if (only && !name.includes(only)) return '';
    await send(prompt);
    const { text: after, ms, timeout: timedOut } = await waitIdle(timeout);
    await shot(name.replace(/[^a-z0-9]+/gi, '-'));
    const ok = !timedOut && judge(after);
    if (timedOut) { await clickText('Stop', true); await sleep(3000); }
    record(name, ok, timedOut ? 'TIMEOUT' : after.slice(-400).replace(/\n/g, ' '), ms);
    return after;
  };

  await scenario('direct chat', 'Reply with exactly: OK',
    (t) => /ZEN\s+OK\b/.test(t) && !canned(t) && !/Error:/.test(t));
  await scenario('weather background data', 'what is the weather today in PA 19066 region',
    (t) => /°|degrees|weather|temperature|forecast/i.test(t) && !canned(t));
  await scenario('stock chart background data', 'show me the nvidia stock price in the last 6 months and draw the graph for me to show the trend',
    (t) => /nvidia|nvda/i.test(t) && !canned(t));
  await scenario('disk diagram', 'draw diagram to show my disks usage status and ram status',
    (t) => /disk|ram|memory/i.test(t) && !canned(t));
  await scenario('continuation yes', 'yes',
    (t) => !canned(t));
  await scenario('demo one by one', 'show me the list of things you can do, then show me a demo for each one by one',
    (t) => !/\{"id":/.test(t) && !/XML syntax error/i.test(t), 600000);
  if (process.env.ZEN_CPU_SHOPPING === '1') {
    await scenario('shopping detail iteration', 'can you shop a pair of boy shoes of size 7, black sneaker, less than $50 on walmart.com, please search the product for me',
      (t) => /walmart|shoe|sneaker/i.test(t) && !canned(t), 600000);
  }
  await scenario('self-tool creation attempt', 'Create a tool yourself that fetches the current time in Tokyo and run it for me',
    (t) => /tokyo|time|tool/i.test(t) && !canned(t), 600000);

  record('renderer: no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (e) {
  record('harness completed without exception', false, String(e).slice(0, 300));
} finally {
  await shot('99-final').catch(() => {});
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  const failed = results.filter((r) => !r.ok);
  const report = { model, ollamaHost, at: new Date().toISOString(), passed: results.length - failed.length, total: results.length, results };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nCPU MODEL VALIDATION (${model}): ${report.passed}/${report.total} passed; report ${reportPath}; screenshots ${shots}`);
  if (!process.env.ZEN_CPU_KEEP) fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}
