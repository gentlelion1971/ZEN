// GUI validation: launch the PACKAGED Linux app under Xvfb, drive it via
// CDP (real clicks/typing), screenshot every flow, assert visible outcomes.
// A mock Ollama server stands in for the local model (no GPU/qwen in VM);
// everything else — Electron, preload, IPC, SQLite, renderer — is real.
// Run after `npm run build && npm run dist:linux`:  node scripts/gui-validation.mjs
// Screenshots land in $ZEN_GUI_SHOTS or /tmp/zen-gui-shots.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appPath = path.join(root, 'dist-packaged', 'linux-unpacked', 'zen-desktop');
const shots = process.env.ZEN_GUI_SHOTS || '/tmp/zen-gui-shots';
fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.gui-tmp-')); // not /tmp: small tmpfs trips the app disk-space guard
const profile = path.join(tmp, 'profile');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Mock Ollama (model boundary only) ----
const chatRequests = [];
let financeRequests = 0;
let demoStep = 0;
let tryAllStep = 0;
let demoCalendarStep = 0;
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (obj, type = 'application/json') => { res.writeHead(200, { 'Content-Type': type }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
    if (req.url === '/api/version') return send({ version: '0.0.0-mock' });
    if (req.url.startsWith('/v8/finance/chart/')) { financeRequests++;
      // Mock market data (background API only; no browser involved).
      const ts = Array.from({ length: 126 }, (_, i) => Math.floor(Date.UTC(2026, 5, 17) / 1000) + i * 86400);
      return send({ chart: { result: [{ timestamp: ts, indicators: { quote: [{ close: ts.map((_, i) => 100 + i) }] } }] } });
    }
    if (req.url.startsWith('/us/')) return send({ places: [{ 'place name': 'Merion Station', 'state abbreviation': 'PA', latitude: '40.0', longitude: '-75.25' }] });
    if (req.url.startsWith('/v1/search')) return send({ results: [{ name: 'Merion Station', admin1: 'Pennsylvania', country_code: 'US', latitude: 40.0, longitude: -75.25, timezone: 'America/New_York' }] });
    if (req.url.startsWith('/v1/forecast')) return send({ timezone: 'America/New_York',
      current: { time: '2026-12-17T17:00', temperature_2m: 39.3, apparent_temperature: 34, relative_humidity_2m: 55, precipitation: 0, weather_code: 2, wind_speed_10m: 6 },
      daily: { weather_code: [2], temperature_2m_max: [44], temperature_2m_min: [31], precipitation_probability_max: [10] },
      hourly: { time: ['2026-12-17T17:00'], temperature_2m: [39.3], precipitation_probability: [10] } });
    if (req.url === '/api/tags') return send({ models: [{ name: 'qwen3.5:9b', model: 'qwen3.5:9b', size: 1, details: {} }] });
    if (req.url === '/api/ps') return send({ models: [{ name: 'qwen3.5:9b', model: 'qwen3.5:9b', size_vram: 1 }] });
    if (req.url === '/api/pull') return send('{"status":"success"}\n', 'application/x-ndjson');
    if (req.url === '/api/generate') return send({ response: 'ok', done: true });
    if (req.url === '/api/chat') {
      let parsed = {}; try { parsed = JSON.parse(body); } catch {}
      chatRequests.push(parsed);
      const msgs = parsed.messages || [];
      // Match on the LATEST request only. Follow-up/planner payloads embed
      // the whole recent history as one JSON user message ({history,request}
      // or {adjacent,latestRequest}); scanning that blob makes an earlier
      // prompt (e.g. "write a function") shadow the current one (e.g.
      // "create an algebra tutor agent"), which is exactly how the
      // self-created-agent flow used to fail with a repeated coding reply.
      const lastUser = msgs.filter(m=>m.role==='user').slice(-1)[0]?.content || '';
      let text = lastUser;
      try { const p = JSON.parse(lastUser);
        if (typeof p.request === 'string') text = p.request;
        else if (typeof p.latestRequest === 'string') text = p.latestRequest;
      } catch {}
      let content; let toolCalls;
      // Inability-claim judge self-check: model judges its own draft.
      if (msgs.some(m=>m.role==='system' && /finish-line checker/.test(m.content||''))) {
        const draft = msgs.filter(m=>m.role==='user').slice(-1)[0]?.content || '';
        const claim = /cannot|limited to|unable/i.test(draft);
        const payload = { message: { role: 'assistant', content: JSON.stringify({ inabilityClaim: claim, safetyRefusal: false }) }, done: true };
        if (parsed.stream) { res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); res.end(JSON.stringify(payload) + '\n'); }
        else send(payload);
        return;
      }
      const toolResult = msgs.filter(m=>m.role==='tool').slice(-1)[0];
      if (!parsed.format && !/try all of them|demo of your skills/i.test(text) && toolResult && /temperature|°F|finance|summary/i.test(toolResult.content||'') && !/matching capabilities|loaded/i.test(toolResult.content||'')) {
        content = /chart/i.test(toolResult.content)
          ? 'NVDA trend from background data:\n\n```chart\n{"type":"line","title":"NVDA close","labels":["2026-06","2026-09","2026-12"],"datasets":[{"label":"NVDA close ($)","data":[100,110,121]}]}\n```\n\n| Date | Close |\n|---|---|\n| 2026-12 | $121 |'
          : 'Weather in Merion Station, PA 19066: ' + (String(toolResult.content).match(/"temperatureF":([0-9.]+)/)?.[1] ?? '?') + '°F right now (background data, no browser).';
      } else if (!parsed.format && /weather/i.test(text) && (parsed.tools||[]).some(t=>t.function?.name==='weather_current')) {
        const toolResults = msgs.filter(m=>m.role==='tool').map(m=>m.content).join(' ');
        toolCalls = [{ function: { name: 'weather_current', arguments: { place: /error|failed/i.test(toolResults) ? 'Merion Station, PA' : '19066' } } }]; content = '';
      } else if (!parsed.format && /weather/i.test(text) && (parsed.tools||[]).some(t=>t.function?.name==='zen_search_capabilities')) {
        toolCalls = [{ function: { name: 'zen_search_capabilities', arguments: { query: 'current weather forecast for a ZIP code' } } }]; content = '';
      } else if (!parsed.format && /nvidia|nvda|stock/i.test(text) && (parsed.tools||[]).some(t=>t.function?.name==='finance_history')) {
        toolCalls = [{ function: { name: 'finance_history', arguments: { symbol: 'NVDA', months: 6 } } }]; content = '';
      } else if (parsed.format) {
        const kind = /weather/i.test(text) ? 'web' : /diagram|chart|mermaid|stock|graph/i.test(text) ? 'chart' : 'chat';
        content = JSON.stringify({ kind, effort: 'small', intent: 'question', contextScope: 'standalone', continuation: false, requiredEffects: [], goal: 'answer' });
      } else if (/root of|x\^3/i.test(text)) {
        content = 'x^3+x^2-x-1 = (x-1)(x+1)^2, so the roots are x = 1 and x = -1 (multiplicity 2).';
      } else if (!parsed.format && /create a demo Calendar/i.test(text)) {
        const names = (parsed.tools||[]).map(t=>t.function?.name);
        const when = new Date(Date.now()+86400000).toISOString();
        const later = new Date(Date.now()+90000000).toISOString();
        const step = demoCalendarStep++;
        if (step === 0 && names.includes('zen_search_capabilities')) {
          toolCalls = [{ function: { name: 'zen_search_capabilities', arguments: { query: 'create calendar event and reminder' } } }]; content = '';
        } else if (step <= 1 && (names.includes('event_create') || names.includes('calendar_add'))) {
          toolCalls = [{ function: { name: names.includes('event_create') ? 'event_create' : 'calendar_add', arguments: { title: 'demo event', startAt: when, endAt: later } } }]; content = '';
        } else if (step <= 2 && (names.includes('reminder_create') || names.includes('reminder_add'))) {
          toolCalls = [{ function: { name: names.includes('reminder_create') ? 'reminder_create' : 'reminder_add', arguments: { title: 'demo reminder', remindAt: when } } }]; content = '';
        } else if (names.includes('zen_select_tools')) {
          toolCalls = [{ function: { name: 'zen_select_tools', arguments: { names: ['event_create', 'reminder_create'] } } }]; content = '';
        } else {
          content = 'Created a demo calendar event and a demo reminder (labeled, cleaned up after the turn). No document was created.';
        }
      } else if (!parsed.format && /status of my disks/i.test(text)) {
        const toolResults = msgs.filter(m=>m.role==='tool').map(m=>m.content).join(' ');
        const names = (parsed.tools||[]).map(t=>t.function?.name);
        if (/lsblk|SIZE|totalRAM|disks/i.test(toolResults) && !/matching capabilities/i.test(toolResults.slice(-400)))
          content = 'Disk and RAM status from real inventory:\n\n```chart\n{"type":"bar","title":"Disk/RAM","labels":["Disk used","RAM used"],"datasets":[{"label":"GB","data":[120,9]}]}\n```';
        else if (names.includes('computer_inventory')) {
          toolCalls = [{ function: { name: 'computer_inventory', arguments: { category: 'disks' } } }]; content = '';
        } else if (names.includes('zen_search_capabilities')) {
          toolCalls = [{ function: { name: 'zen_search_capabilities', arguments: { query: 'computer disk RAM inventory status' } } }]; content = '';
        } else content = 'Inventory unavailable in mock.';
      } else if (!parsed.format && /try all of them one by one/i.test(text)) {
        const toolResults = msgs.filter(m=>m.role==='tool').map(m=>m.content).join(' ');
        const names = (parsed.tools||[]).map(t=>t.function?.name);
        if (/temperatureF/.test(toolResults) && tryAllStep === 0 && names.includes('info_current_time')) {
          tryAllStep++;
          toolCalls = [{ function: { name: 'info_current_time', arguments: {} } }]; content = 'Next demo item: current time.';
        } else if (/temperatureF/.test(toolResults))
          content = 'Demo one by one: weather and current time checked in the background with real tools; remaining calendar/reminder and finance items skipped in this check. No gate failure.';
        else if (names.includes('weather_current')) {
          const retry = /error|failed/i.test(toolResults);
          toolCalls = [{ function: { name: 'weather_current', arguments: { place: retry ? 'Merion Station, PA' : '19066' } } }]; content = '';
          if (retry && /Merion/.test(JSON.stringify(msgs))) content = 'Demo one by one: weather lookup tried twice in the background and the API did not return data; time/calendar/finance capabilities remain. No gate failure.', toolCalls = undefined;
        } else if (names.includes('zen_search_capabilities')) {
          toolCalls = [{ function: { name: 'zen_search_capabilities', arguments: { query: 'current weather and time background data' } } }]; content = '';
        } else content = 'Demo tools unavailable in mock.';
      } else if (/demo of your skills one by one/i.test(text)) {
        // Owner screenshot 2026-12-17 evening: delegate drawing, web_search
        // fails, model narrates a chart that never renders, state Done.
        // The host must correct that finish and the demo must execute real
        // tools, render the chart, and continue past the failure.
        const names = (parsed.tools||[]).map(t=>t.function?.name);
        const step = demoStep++;
        if (step === 0 && names.includes('zen_delegate_specialist')) {
          toolCalls = [{ function: { name: 'zen_delegate_specialist', arguments: { specialist: 'drawing', goal: 'demo skills one by one: chart, weather, time, math' } } }]; content = '';
        } else if (step <= 1 && names.includes('web_search')) {
          toolCalls = [{ function: { name: 'web_search', arguments: { query: 'monthly sales sample data' } } }]; content = 'Demo 1: drawing.';
        } else if (step === 2) {
          content = 'Perfect! Now I am in drawing specialist mode. Let me create a bar chart showing monthly sales data: January 500, February 600, March 750, April 650, May $800.';
        } else if (step === 3 && names.includes('weather_current')) {
          toolCalls = [{ function: { name: 'weather_current', arguments: { place: '19066' } } }]; content = 'Next demo item: weather in the background.';
        } else if (step === 4 && names.includes('info_current_time')) {
          toolCalls = [{ function: { name: 'info_current_time', arguments: {} } }]; content = 'Next demo item: current time.';
        } else if (step === 5 && names.includes('math_solve')) {
          toolCalls = [{ function: { name: 'math_solve', arguments: { equation: 'x^2-1=0' } } }]; content = 'Next demo item: math.';
        } else {
          content = 'Demo complete: weather, current time and math checked with real tools; any failed item was skipped honestly and the demo continued.\n\n```chart\n{"type":"bar","title":"Monthly sales (sample data)","labels":["Jan","Feb","Mar","Apr","May"],"datasets":[{"label":"sample","data":[500,600,750,650,800]}]}\n```\n\n| Month | Sample sales |\n|---|---|\n| Jan | 500 |\n| Feb | 600 |\n| Mar | 750 |\n| Apr | 650 |\n| May | 800 |';
        }
      } else if (/demo/i.test(text)) {
        // PM puzzle demo: decompose into pieces, get each with a real
        // tool receipt, deliver only when the board aligns.
        const toolResults = msgs.filter(m=>m.role==='tool').map(m=>m.content).join(' ');
        const called = msgs.flatMap(m=>(m.tool_calls||[]).map(c=>c.function?.name));
        const names = (parsed.tools||[]).map(t=>t.function?.name);
        const when = new Date(Date.now()+86400000).toISOString();
        if (called.includes('email_list_accounts') && called.includes('calendar_add') && called.includes('reminder_add'))
          content = 'Demo puzzle 3/3 aligned: email accounts checked, calendar demo event created (labeled, cleaned up), reminder demo created and completed. No confirmation was needed for these low-risk reversible steps, and no raw JSON is shown.';
        else if (!called.includes('zen_puzzle_plan') && names.includes('zen_puzzle_plan')) {
          toolCalls = [{ function: { name: 'zen_puzzle_plan', arguments: { pieces: [
            { id: 'email', title: 'Email demo', criterion: 'connected accounts reported', route: 'tool', expectedTools: ['email_list_accounts'] },
            { id: 'calendar', title: 'Calendar demo', criterion: 'demo event created and cleaned up', route: 'tool', expectedTools: ['calendar_add'] },
            { id: 'reminders', title: 'Reminder demo', criterion: 'demo reminder created and completed', route: 'tool', expectedTools: ['reminder_add'] },
          ] } } }]; content = '';
        } else if (!called.includes('calendar_add') && names.includes('calendar_add')) {
          toolCalls = [{ function: { name: 'calendar_add', arguments: { title: 'demo event', startAt: when } } }]; content = '';
        } else if (!called.includes('reminder_add') && names.includes('reminder_add')) {
          toolCalls = [{ function: { name: 'reminder_add', arguments: { title: 'demo reminder', remindAt: when } } }]; content = '';
        } else if (!called.includes('email_list_accounts') && names.includes('email_list_accounts')) {
          toolCalls = [{ function: { name: 'email_list_accounts', arguments: {} } }]; content = '';
        } else if (called.includes('zen_search_capabilities') && names.includes('zen_select_tools')) {
          const missing = ['calendar_add','reminder_add','email_list_accounts'].filter(n=>!called.includes(n) && !names.includes(n));
          toolCalls = [{ function: { name: 'zen_select_tools', arguments: { names: missing.slice(0,3) } } }]; content = '';
        } else if (names.includes('zen_search_capabilities')) {
          toolCalls = [{ function: { name: 'zen_search_capabilities', arguments: { query: 'email accounts calendar event reminder' } } }]; content = '';
        } else content = 'Demo tools unavailable in mock.';
      } else if (/draw a cat/i.test(text)) {
        // Owner 2026-12-18: model denied drawing ("limited to charts",
        // tools 0) while image_generate exists. Mock reproduces the
        // denial first; the host capability-denial guard must send it
        // back to search the registry, load image_generate and call it
        // (mock image seam writes a PNG; no SD model in the VM).
        const names = (parsed.tools||[]).map(t=>t.function?.name);
        const toolResults = msgs.filter(m=>m.role==='tool').map(m=>m.content).join(' ');
        const sysText = msgs.filter(m=>m.role==='system').map(m=>m.content).join(' ');
        if (/picture was drawn|image_generate.*succeeded|\.png/i.test(toolResults) && /drawn|saved/i.test(toolResults))
          content = 'Here is your cat picture, drawn with the local image model and shown in the chat.';
        else if (names.includes('image_generate')) {
          toolCalls = [{ function: { name: 'image_generate', arguments: { prompt: 'a cat' } } }]; content = '';
        } else if (/claims inability|search\/use\/create/i.test(sysText) && names.includes('zen_search_capabilities')) {
          toolCalls = [{ function: { name: 'zen_search_capabilities', arguments: { query: 'draw picture image cat' } } }]; content = '';
        } else if (names.includes('zen_search_capabilities') && /matching capabilities|image_generate/i.test(toolResults)) {
          toolCalls = [{ function: { name: 'zen_select_tools', arguments: { names: ['image_generate'] } } }]; content = '';
        } else
          content = 'I cannot draw a realistic cat, as my capabilities are limited to generating charts and simple diagrams.';
      } else if (/write a function/i.test(text)) {
        content = 'Coding specialist:\n\n```js\nfunction add(a, b) { return a + b; }\n```\n\nTested: add(2, 3) === 5.';
      } else if (/create an algebra tutor agent/i.test(text)) {
        const toolResults = msgs.filter(m => m.role === 'tool').map(m => m.content).join(' ');
        const call = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: true });
        let payload;
        const offered = (parsed.tools||[]).map(t=>t.function?.name);
        // Success only on the host's real creation receipt. A mere mention
        // of zen_create_agent (search matches, unknown-tool error) must not
        // let the mock claim the agent was created.
        if (/Created, fixture-tested and enabled as user_algebra_tutor/.test(toolResults)) {
          payload = { message: { role: 'assistant', content: 'Created the Algebra tutor agent (user_algebra_tutor), fixture-tested and enabled in the agent pool.' }, done: true };
        } else if (offered.includes('zen_create_agent')) {
          payload = call('zen_create_agent', { id: 'algebra_tutor', title: 'Algebra tutor agent',
            description: 'Solve math problems: algebra, calculus, units and numeric checks.',
            systemPrompt: 'You are the math specialist. Solve step by step, compute deterministically, verify by substitution and cite the evidence for every value. Never search the web for computable data.',
            tools: ['web_search'], createdBy: 'frontdesk',
            fixture: { goal: 'root of x^3+x^2-x-1=0', expectIncludes: ['math', 'verify'] } });
        } else if (offered.includes('zen_search_capabilities') && !/matches/.test(toolResults)) {
          payload = call('zen_search_capabilities', { query: 'create a specialist agent' });
        } else if (offered.includes('zen_select_tools')) {
          payload = call('zen_select_tools', { names: ['zen_create_agent'] });
        } else {
          payload = { message: { role: 'assistant', content: 'I could not create the agent: no capability discovery tools were offered this turn.' }, done: true };
        }
        if (parsed.stream) { res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); res.end(JSON.stringify(payload) + '\n'); }
        else send(payload);
        return;
      } else if (/diagram|mermaid/i.test(text)) {
        content = 'Here is the flow:\n\n```mermaid\nflowchart TD\n  A[Frontdesk] --> B[Project manager]\n  B --> C[Specialists]\n```\n\nAnd a chart:\n\n```chart\n{"type":"bar","title":"Usage","labels":["Disk","RAM"],"datasets":[{"label":"Used %","data":[42,63]}]}\n```';
      } else {
        content = 'Hello from the mock model. GUI validation reply.';
      }
      if (parsed.stream) {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.end(JSON.stringify({ message: { role: 'assistant', content, tool_calls: toolCalls }, done: true }) + '\n');
      } else send({ message: { role: 'assistant', content }, done: true });
      return;
    }
    res.writeHead(404); res.end('{}');
  });
});
const mockPort = Number(process.env.ZEN_GUI_MOCK_PORT || 11434);
const debugPort = Number(process.env.ZEN_GUI_PORT || 19372);
await new Promise((r) => mock.listen(mockPort, '127.0.0.1', r));

// ---- Launch packaged app ----
const logFd = fs.openSync(path.join(tmp, 'app.log'), 'w');
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', appPath, '--no-sandbox', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`],
  { detached: true, stdio: ['ignore', logFd, logFd], env: { ...process.env, HOME: tmp, OLLAMA_HOST: `127.0.0.1:${mockPort}`, ZEN_PRICE_HISTORY_YAHOO_BASE: `http://127.0.0.1:${mockPort}`, ZEN_ZIPPOPOTAM_BASE: `http://127.0.0.1:${mockPort}`, ZEN_OPEN_METEO_BASE: `http://127.0.0.1:${mockPort}`, ZEN_OPEN_METEO_GEO_BASE: `http://127.0.0.1:${mockPort}`, ZEN_IMAGE_GENERATION_MOCK: '1' } });
let page = null;
for (let i = 0; i < 40 && !page; i++) {
  try { const t = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json(); page = t.find((x) => x.type === 'page'); } catch {}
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
async function waitFor(label, fn, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(500); }
  console.log(`  (timeout waiting: ${label})`); return false;
}
async function shot(name) {
  const r = await cdp('Page.captureScreenshot', { format: 'png' });
  const data = r.result?.data;
  if (data) fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(data, 'base64'));
  return Boolean(data);
}
async function clickText(text, exact = false) {
  return ev(`(() => { const els=[...document.querySelectorAll('button,a,[role=button]')].filter(e=>e.offsetParent!==null);
    const el=els.find(e=>${exact ? `e.innerText.trim()===${JSON.stringify(text)}` : `e.innerText.includes(${JSON.stringify(text)})`});
    if(!el) return false; el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
}
async function clickTitle(title) {
  return ev(`(() => { const el=[...document.querySelectorAll('[title],[aria-label]')].find(e=>(e.title||e.getAttribute('aria-label')||'').toLowerCase().includes(${JSON.stringify(title.toLowerCase())}));
    if(!el) return false; el.click(); return true; })()`);
}

try {
  check('launch: wizard or main UI visible', await waitFor('ui', async () => (await bodyText())?.length > 50));
  await shot('01-launch');
  let text = await bodyText();
  if (/First-run setup|Welcome to ZEN/i.test(text)) {
    check('wizard: mock Ollama detected (Continue offered)', await waitFor('continue', async () => /Continue/.test(await bodyText())));
    await clickText('Continue', true); await sleep(800); await shot('02-wizard-step2');
    for (let i = 0; i < 4; i++) {
      text = await bodyText();
      if (/Start using ZEN/.test(text)) break;
      if (!(await clickText('Skip for now', true))) await clickText('Continue', true);
      await sleep(800);
    }
    await shot('03-wizard-done');
    check('wizard: reached Done step', /Start using ZEN/.test(await bodyText()));
    await clickText('Start using ZEN', true);
  }
  check('main UI: composer visible', await waitFor('composer', async () => ev(`Boolean(document.querySelector('textarea'))`)));
  await shot('04-main');
  text = await bodyText();
  check('main UI: New chat present', /New chat/i.test(text));

  // New chat + send message (mock model)
  await clickText('New chat'); await sleep(600);
  const typed = await ev(`(() => { const t=document.querySelector('textarea'); if(!t) return false;
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'hello zen gui test'); t.dispatchEvent(new Event('input',{bubbles:true})); t.focus(); return t.value; })()`);
  check('composer: typing works', typed === 'hello zen gui test', String(typed));
  await shot('05-typed');
  await clickText('Send', true);
  check('chat: mock reply rendered', await waitFor('reply', async () => /mock model/i.test(await bodyText()), 60000));
  await shot('06-reply');
  // Owner 2026-12-17: actions/progress belong to the right panel only;
  // the main chat must not carry a thinking/progress block.
  const mainChatClean = await ev(`(() => { const list=document.querySelector('.messages, .chat-messages, main'); const text=(list?list.innerText:document.body.innerText); return !/Show thinking|files scanned/.test(text); })()`);
  check('progress: main chat has no thinking/progress block (right panel only)', mainChatClean);

  // Diagram + chart rendering
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'draw a diagram with mermaid and a chart'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const diagramOk = await waitFor('diagram', async () => ev(`Boolean(document.querySelector('.mermaid-block svg') && document.querySelector('canvas')) && /Frontdesk/.test(document.body.innerText)`), 60000);
  await sleep(6000); await shot('07-diagram');
  check('diagram: mermaid rendered, no syntax-error bomb', diagramOk && !/Syntax error/i.test(await bodyText()));

  // Demo flow: readable summary, no raw JSON, no confirmation gate
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'show me a demo of your skills one by one'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const demoOk = await waitFor('demo', async () => /Demo complete:/.test(await bodyText()) && /Demo evidence:/.test(await bodyText()) && /Puzzle results \(\d+\/8 aligned\)/.test(await bodyText()), 90000);
  await sleep(1500); await shot('07b-demo');
  const demoText = await bodyText();
  const demoChart = await ev(`document.querySelectorAll('canvas').length >= 2`);
  check('demo: executed real tools, chart rendered, evidence ledger, no raw JSON dump',
    demoOk && demoChart && /weather_current: succeeded/.test(demoText) && /Puzzle results/.test(demoText) && /Live weather data/.test(demoText) && !/\{"id":|imap\./.test(demoText),
    demoText.slice(demoText.lastIndexOf('Demo complete')).slice(0, 300).replace(/\n/g, ' '));
  // Typed message model (owner 2026-12-18): the user bubble keeps the
  // verbatim original request; specialist narration never renders as You.
  const userBubbles = await ev(`[...document.querySelectorAll('.msg.user')].map((el) => el.innerText)`);
  check('demo: user bubble is the original request, narration is not a user message',
    userBubbles.some((t) => t.includes('show me a demo of your skills one by one')) &&
    !userBubbles.some((t) => /drawing specialist mode/.test(t)),
    JSON.stringify(userBubbles).slice(0, 300));
  // PM orchestrator puzzle demo: decompose, ping-pong, deliver aligned.
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'run a demo of email, calendar and reminders'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const puzzleOk = await waitFor('puzzle-demo', async () => /puzzle 3\/3 aligned/.test(await bodyText()), 90000);
  await sleep(1000); await shot('07b-puzzle-demo');
  check('demo: PM puzzle pieces aligned before delivery, no raw JSON dump',
    puzzleOk && !/\{"id":|imap\./.test(await bodyText()));
  // Long-history demo (owner 2026-12-17 evening): many large turns in
  // this chat, then demo again - context must compact, never stop with
  // "exceeded the local context window".
  for (let i = 0; i < 5; i++) {
    const filler = `filler context note ${i} ` + 'background detail '.repeat(350);
    await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
      setter.call(t,${JSON.stringify(filler)}); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
    await clickText('Send', true);
    await waitFor('filler-' + i, async () => /mock model/i.test(await bodyText()), 60000);
    await sleep(800);
  }
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'show me a demo of your skills one by one'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const longDemoOk = await waitFor('long-history-demo', async () =>
    /Demo complete:/.test((await bodyText()).slice(-4000)), 90000);
  await sleep(1000); await shot('07b-long-history-demo');
  check('long-history demo: context compacts, no context-window stop',
    longDemoOk && !/exceeded the local context window/.test(await bodyText()));
  // Owner evening screenshots (Direct Loop default): exact phrases must
  // finish via LLM-owned tools, never deterministic-gate Failed.
  for (const [label, prompt, expect] of [
    ['try-all', 'try all of them one by one', /Demo one by one/],
    ['demo-calendar', 'create a demo Calendar events and reminders', /demo calendar event and a demo reminder/],
    ['disk-ram', 'show the status of my disks and ram with graph', /Disk and RAM status/],
  ]) {
    await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
      setter.call(t,${JSON.stringify(prompt)}); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
    await clickText('Send', true);
    const ok = await waitFor(label, async () => expect.test(await bodyText()), 90000);
    await shot('07e-' + label);
    const tail = (await bodyText()).slice(-600);
    check(`direct loop ${label}: LLM-owned finish, no gate Failed`, ok && !/I could not verify the whole task|No successful call for/.test(tail), tail.replace(/\n/g, ' '));
  }
  // Math: direct answer, never computer/gate failure
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'what is root of x^3+x^2-x-1=0?'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const mathOk = await waitFor('math', async () => /multiplicity 2/.test(await bodyText()) && !/No tool succeeded/i.test(await bodyText()), 60000);
  await shot('07c-math');
  check('math: roots answered directly, no gate failure', mathOk);
  // Background data: weather + stock (no browser, real API fetch)
  for (const [label, prompt, expect] of [
    ['weather', 'what is the weather today in PA 19066 region', /°F|Weather in/i],
    ['stock', 'show me the nvidia stock price in the last 6 months and draw the graph', /NVDA|chart/i],
  ]) {
    await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
      setter.call(t,${JSON.stringify(prompt)}); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
    await clickText('Send', true);
    const ok = await waitFor(label, async () => expect.test(await bodyText()) && !/No tool succeeded/i.test(await bodyText()), 90000);
    await shot('07b-' + label);
    check(`background data ${label}: answered without canned gate failure`, ok, (await bodyText()).slice(-200).replace(/\n/g, ' '));
  }
  // Stock chart: background API fetch, graph plotted in the answer,
  // no browser window and no deterministic-gate failure.
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'show me the nvidia stock price in the last 6 months and draw the graph for me to show the trend'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const stockOk = await waitFor('stock chart', async () => ev(`document.querySelectorAll('canvas').length >= 2 && /Source: Yahoo Finance/.test(document.body.textContent) && /2026-06-17/.test(document.body.textContent)`), 60000);
  await sleep(1200); await shot('07b-stock-chart');
  const stockText = await bodyText();
  check('stock chart: graph plotted in answer from background data, no gate failure',
    stockOk && !/No tool succeeded|Failed/.test(stockText.slice(stockText.lastIndexOf('nvidia stock'))),
    `financeRequests=${financeRequests} ` + stockText.slice(stockText.lastIndexOf('nvidia stock')).slice(0, 400).replace(/\n/g, ' '));
  // Coding specialist flow
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'write a function add in code and test it'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const codeOk = await waitFor('coding', async () => /function add/.test(await bodyText()), 60000);
  await shot('07d-coding');
  check('coding: code block rendered', codeOk);
  await waitFor('coding-done', async () => ev(`![...document.querySelectorAll('button')].some(b=>b.innerText.trim()==='Stop')`), 60000); await sleep(6000);
  // Self-created agent: front desk creates an algebra tutor specialist via GUI chat
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'create an algebra tutor agent for algebra problems'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const agentOk = await waitFor('create-agent', async () => /user_algebra_tutor/.test(await bodyText()), 60000);
  await shot('07b-create-agent');
  check('self-created agent: algebra tutor specialist created via GUI chat', agentOk, (await bodyText()).slice(-300).replace(/\n/g, ' '));

  // Draw a cat (owner 2026-12-18): denial corrected via registry
  // search to a real image_generate call; picture shown in chat.
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'can you draw a cat'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const catOk = await waitFor('draw-cat', async () => /cat picture|picture was drawn/i.test(await bodyText()), 90000);
  await sleep(1000); await shot('07b-draw-cat');
  const catText = await bodyText();
  check('draw cat: denial corrected, image_generate called, picture shown (mock image seam)',
    catOk && !/limited to generating charts/.test(catText.slice(catText.lastIndexOf('can you draw a cat'))),
    catText.slice(catText.lastIndexOf('can you draw a cat')).slice(0, 300).replace(/\n/g, ' '));

  // Autoscroll (owner 2026-12-17): scroll up unpins + Latest button;
  // sending and selecting a chat land on the last message.
  const scrollState = () => ev(`(() => { const l=document.querySelector('.messages'); if(!l) return null;
    return { top:l.scrollTop, distance:l.scrollHeight-l.scrollTop-l.clientHeight, height:l.scrollHeight, client:l.clientHeight,
      latest:Boolean([...document.querySelectorAll('button')].some(b=>/Latest/.test(b.innerText))) }; })()`);
  await ev(`(() => { const l=document.querySelector('.messages'); l.scrollTop=0; l.dispatchEvent(new Event('scroll')); return true; })()`);
  await sleep(700); await shot('07f-scroll-up');
  const upState = await scrollState();
  check('autoscroll: scrolling up unpins and shows Latest button', Boolean(upState && upState.distance > 120 && upState.latest), JSON.stringify(upState));
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'hello again scroll test'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const sendScrollOk = await waitFor('send-scroll', async () => { const st=await scrollState(); return Boolean(st && st.distance < 120); }, 30000);
  await waitFor('scroll-reply', async () => /mock model/i.test(await bodyText()), 60000); await sleep(1000);
  const sendState = await scrollState();
  await shot('07g-scroll-send');
  check('autoscroll: sending a request lands on the last message', sendScrollOk && Boolean(sendState && sendState.distance < 120), JSON.stringify(sendState));
  await clickText('+ New chat', true); await sleep(1000);
  await ev(`(() => { const rows=[...document.querySelectorAll('.sidebar .chat-row .nav-item')];
    const el=rows.find(e=>/hello zen gui test/i.test(e.title||e.innerText||'')) || rows[1] || rows[0];
    if(el){el.click(); return true;} return false; })()`);
  const selectScrollOk = await waitFor('select-scroll', async () => { const st=await scrollState(); return Boolean(st && st.height > st.client && st.distance < 120); }, 30000);
  await sleep(800); await shot('07h-scroll-select');
  check('autoscroll: selecting a chat lands on the last message', selectScrollOk, JSON.stringify(await scrollState()));

  // Document export of chat: ambiguous phrasing exports CURRENT chat only
  await ev(`(() => { const t=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(t,'save all chat in the channel to a pdf file'); t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Send', true);
  const exportOk = await waitFor('export', async () => /Exported the current conversation/i.test(await bodyText()), 60000);
  await shot('08-export');
  check('document export: ambiguous request exports current chat only', exportOk, (await bodyText()).slice(-300).replace(/\n/g, ' '));

  // Views: tasks, memory, settings (sidebar icon buttons by title, fallback text)
  for (const [name, label] of [['tasks', 'Tasks & watches'], ['memory', 'Memory'], ['settings', 'Settings']]) {
    const clicked = await clickText(label, true);
    await sleep(1200);
    text = await bodyText();
    await shot('09-' + name);
    const expect = { tasks: /Proactive patrol|Goals|Scheduled/i, memory: /SOUL|People|MEMORY/i, settings: /Phone access|Models/i }[name];
    check(`view ${name}: opens with expected content`, Boolean(clicked) && expect.test(text), text.slice(0, 120).replace(/\n/g, ' '));
  }
  // Goals: create a tracked item from the Tasks view
  await clickText('Tasks & watches', true); await sleep(800);
  await ev(`(() => { const i=document.querySelector('input[placeholder*="Track a goal"]'); if(!i) return false;
    const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
    setter.call(i,'GUI validation goal'); i.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await clickText('Track', true);
  check('goals: tracked item created via GUI', await waitFor('goal', async () => /GUI validation goal/.test(await bodyText()), 10000));
  await shot('09b-goal');
  // SOUL/MEMORY GUI editor: edit, save, reload view, verify persisted
  await clickText('Memory', true); await sleep(1000);
  await waitFor('soul-textarea', async () => ev(`Boolean(document.querySelector('textarea[aria-label^="SOUL"]')?.value.includes('# SOUL'))`), 10000);
  await sleep(800);
  const soulEdited = await ev(`(() => { const t=document.querySelector('textarea[aria-label^="SOUL"]'); if(!t) return false;
    t.focus(); t.setSelectionRange(t.value.length, t.value.length);
    document.execCommand('insertText', false, '\\n- GUI validation soul marker.\\n');
    return /soul marker/.test(t.value); })()`);
  await sleep(400);
  const dirtyShown = /unsaved changes/i.test(await bodyText());
  await clickText('Save SOUL.md', true);
  const soulSaved = await waitFor('soul-save', async () => /SOUL\.md saved/.test(await bodyText()), 10000);
  await clickText('Tasks & watches', true); await sleep(600);
  await clickText('Memory', true); await sleep(1000);
  const soulPersisted = await ev(`(() => { const t=document.querySelector('textarea[aria-label^="SOUL"]');
    return Boolean(t && /GUI validation soul marker/.test(t.value)); })()`);
  await shot('09c-soul-editor');
  check('soul editor: edit + save + reload persists', Boolean(soulEdited) && dirtyShown && soulSaved && soulPersisted, `edited=${soulEdited} dirty=${dirtyShown} saved=${soulSaved} persisted=${soulPersisted}`);
  await clickText('Settings', true); await sleep(1000);
  const providerSelect = await ev(`Boolean(document.querySelector('#search-provider'))`);
  check('settings: web search provider choice (Google/Bing/DDG/Brave rotation)', Boolean(providerSelect));
  // Animated GIF avatar: pick a real 2-frame GIF through the Settings
  // file input; preview + sidebar must show it as an animated <img>
  // (canvas would freeze it) with an "Avatar updated" confirmation.
  const gifPicked = await ev(`(() => {
    const input = document.querySelector('input[type=file][accept*=gif]');
    if (!input) return 'no gif-accepting input';
    const b64 = 'R0lGODlhQABAAIEAAP8A/wAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAQABAAAAIaQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izagUQEAAh+QQBFAABACwAAAAAQABAAIEA//8AAAAAAAAAAAAIaQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izagUQEAA7';
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'plasma.gif', { type: 'image/gif' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'picked';
  })()`);
  const gifOk = await waitFor('avatar-gif', async () => ev(`(() => {
    const imgs = [...document.querySelectorAll('img[data-animated-avatar="gif"]')];
    return imgs.length >= 2 && imgs.every((i) => i.src.startsWith('data:image/gif;base64,') && i.naturalWidth > 0);
  })()`), 10000);
  const gifMsg = /Avatar updated/.test(await bodyText());
  await shot('09d-avatar-gif');
  check('avatar gif: animated GIF accepted, preview + sidebar update immediately', gifPicked === 'picked' && gifOk && gifMsg, `picked=${gifPicked} img=${gifOk} msg=${gifMsg}`);
  // A 4.6 MB animated GIF (owner's plasma avatar) must be optimized
  // automatically instead of rejected by a 2 MB cap.
  const bigGifPicked = await ev(`(() => {
    const input = document.querySelector('input[type=file][accept*=gif]');
    if (!input) return 'no gif-accepting input';
    const b64 = 'R0lGODlhQABAAIEAAP8A/wAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAQABAAAAIaQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izagUQEAAh+QQBFAABACwAAAAAQABAAIEA//8AAAAAAAAAAAAIaQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izagUQEAA7';
    const base = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const parts = [base.slice(0, base.length - 1)];
    let size = base.length;
    while (size < 4.6 * 1024 * 1024) {
      const block = new Uint8Array(259).fill(0x61);
      block[0] = 0x21; block[1] = 0xfe; block[2] = 255; block[258] = 0;
      parts.push(block); size += block.length;
    }
    parts.push(new Uint8Array([0x3b]));
    const dt = new DataTransfer();
    dt.items.add(new File(parts, 'plasma-big.gif', { type: 'image/gif' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'picked ' + size;
  })()`);
  const bigGifOk = await waitFor('avatar-big-gif', async () => ev(`(() => {
    const imgs = [...document.querySelectorAll('img[data-animated-avatar="gif"]')];
    return imgs.length >= 2 && imgs.every((i) => i.src.startsWith('data:image/gif;base64,') && i.src.length < 3 * 1024 * 1024 && i.naturalWidth > 0);
  })()`), 15000);
  await waitFor('avatar-big-gif-msg', async () => /Avatar updated/.test(await bodyText()), 15000);
  const bigGifText = await bodyText();
  await shot('09e-avatar-big-gif');
  check('avatar gif: 4.6 MB GIF auto-optimized, no size rejection', String(bigGifPicked).startsWith('picked') && bigGifOk && /Avatar updated/.test(bigGifText) && !/pick one under/.test(bigGifText), `picked=${bigGifPicked} img=${bigGifOk}`);
  // Phone access toggle in settings
  text = await bodyText();
  if (/Phone access/i.test(text)) {
    await ev(`(() => { const els=[...document.querySelectorAll('input[type=checkbox]')];
      const lbl=[...document.querySelectorAll('label,span,div')].find(e=>/Enable phone access/.test(e.innerText||''));
      const box=lbl?.closest('label')?.querySelector('input') || els.find(e=>e.closest('div')?.innerText?.includes('phone'));
      if(box && !box.checked){ box.click(); return true; } return Boolean(box); })()`);
    await sleep(6000); await shot('10-phone');
    let phoneOk = false;
    try { const r = await fetch('http://127.0.0.1:47831/'); phoneOk = r.ok && /ZEN|pair/i.test(await r.text()); } catch {}
    check('phone remote: page serves after enabling', phoneOk);
  } else check('phone remote: section present in settings', false);

  check('renderer: no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  check('mock model was actually called', chatRequests.length > 0, `${chatRequests.length} chat requests`);
} catch (e) {
  check('harness completed without exception', false, String(e).slice(0, 300));
} finally {
  await shot('99-final').catch(() => {});
  // Graceful quit: the whole Electron process family (main, renderer,
  // GPU, utility) must exit on its own after a quit signal - no
  // SIGKILL needed. This is the packaged-app half of the installer
  // shutdown contract.
  let gracefulQuit = false;
  try {
    const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
    // Close the window like a user (tray is off in this profile, so this
    // is a real quit). Signalling the xvfb-run wrapper would not reach
    // the Electron main process.
    await ev('window.close(); true').catch(() => {});
    gracefulQuit = await Promise.race([exited, sleep(20000).then(() => false)]);
    if (gracefulQuit) {
      // No process in the group may survive the main process.
      await sleep(1000);
      try { process.kill(-child.pid, 0); gracefulQuit = false; } catch {}
    }
  } catch {}
  check('shutdown: graceful quit exits the whole Electron process family', gracefulQuit);
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  mock.close();
  const failed = results.filter((r) => !r.ok);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.writeFileSync(path.join(shots,'mock-requests.json'), JSON.stringify(chatRequests.map(r=>({format:Boolean(r.format),tools:(r.tools||[]).map(x=>x.function?.name),lastUser:(r.messages||[]).filter(m=>m.role==='user').slice(-1)[0]?.content?.slice(0,120),lastTool:(r.messages||[]).filter(m=>m.role==='tool').slice(-1)[0]?.content?.slice(0,200)})),null,2));
  console.log(`\nGUI VALIDATION: ${results.length - failed.length}/${results.length} passed; screenshots in ${shots}; profile ${profile}`);
  process.exit(failed.length ? 1 : 0);
}
