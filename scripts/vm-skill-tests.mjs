// VM skill-by-skill acceptance harness (owner request 2026-12-17).
// Exercises each skill area on this machine: real local modules where
// possible, honest unavailable results where hardware/credentials are
// absent, fixtures only at external boundaries (browser page, model).
// Run after `npm run build`:
//   node --experimental-strip-types --import=./test/unit/register.mjs scripts/vm-skill-tests.mjs
// All code, comments, log messages and docs in this project are English only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const results = [];
async function skill(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', detail: String(detail ?? ''), ms: Date.now() - started });
  } catch (error) {
    results.push({ name, status: 'FAIL', detail: error?.message ?? String(error), ms: Date.now() - started });
  }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zen-vm-skill-'));

const { computerTools } = await import('../dist/main/tools/computer.js');
const inventory = computerTools.find((t) => t.name === 'computer_inventory');
const ctx = { projectId: null, permissions: {}, createdFiles: [] };

await skill('system inventory (hardware)', async () => {
  const r = await inventory.handler({ category: 'hardware' }, ctx);
  assert.equal(r.ok, true);
  assert.ok(r.data.totalRAM > 0 && r.data.logicalCpus > 0);
  return `${r.data.platform} ${r.data.arch}, ${r.data.logicalCpus} CPUs, ${(r.data.totalRAM / 2 ** 30).toFixed(1)} GiB RAM`;
});
await skill('system inventory (disks)', async () => {
  const r = await inventory.handler({ category: 'disks' }, ctx);
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  return 'disk listing returned';
});
await skill('system inventory (processes)', async () => {
  const r = await inventory.handler({ category: 'processes' }, ctx);
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  return 'process listing returned';
});
await skill('capability registry search', async () => {
  const { localToolCatalog } = await import('../dist/main/agent-context.js');
  const { filesTools } = await import('../dist/main/tools/files.js');
  const { emailTools } = await import('../dist/main/tools/email.js');
  const pool = [...computerTools, ...filesTools, ...emailTools].map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description ?? t.name, parameters: { type: 'object', properties: {} } },
  }));
  const catalog = localToolCatalog(pool);
  const found = catalog.searchCapabilities('disk usage ram status chart');
  assert.ok(found.matches.length > 0, 'no matches for disk/RAM');
  const missing = catalog.searchCapabilities('quantum teleportation');
  assert.match(missing.acquisition.guidance, /Do not give up/);
  return `pool=${pool.length} tools, top match=${found.matches[0].name}`;
});
await skill('chart spec parse + config', async () => {
  const { parseChartSpec } = await import('../src/renderer/src/components/chart-spec.ts');
  const { buildChartConfig } = await import('../src/renderer/src/components/chart-config.ts');
  const parsed = parseChartSpec('{"type":"bar","labels":["Used","Free"],"datasets":[{"label":"RAM GiB","data":[9,7]}]}');
  assert.equal(parsed.ok, true);
  const config = buildChartConfig(parsed.spec, { text: '#fff', muted: '#aaa', grid: '#333', surface: '#111' });
  assert.ok(config.options?.scales?.x && config.options?.scales?.y);
  assert.equal(parseChartSpec('not json').ok, false);
  return 'bar chart config built, invalid spec rejected';
});
await skill('mermaid repair (no error bomb)', async () => {
  const { repairMermaidSource, isMermaidErrorSvg } = await import('../src/renderer/src/components/mermaid-source.ts');
  assert.equal(repairMermaidSource('flowchart TD\n  A[Start] -->'), 'flowchart TD\n  A[Start]');
  assert.equal(isMermaidErrorSvg('<svg><text>Syntax error in text</text></svg>'), true);
  return 'partial source repaired, bomb detected';
});
await skill('document creation (pdf + docx)', async () => {
  const { filesTools, extractPdfText } = await import('../dist/main/tools/files.js');
  const { MAIN_CHAT_PERMISSIONS } = await import('../dist/main/tools/types.js');
  const docCtx = { projectId: null, permissions: MAIN_CHAT_PERMISSIONS, createdFiles: [] };
  // VM root volume may be nearly full; the free-space guard is covered by
  // doc-export tests. Report plenty free so creation itself is exercised.
  const realStatfs = fs.statfsSync;
  fs.statfsSync = () => ({ bavail: 100, bsize: 1024 * 1024 * 1024 });
  const paragraphs = ['VM skill test document.', 'Second paragraph with numbers 12345.'];
  for (const name of ['file_create_pdf', 'file_create_docx']) {
    const tool = filesTools.find((t) => t.name === name);
    assert.ok(tool, `${name} missing`);
    const r = await tool.handler({ filename: `vm-skill-test.${name.endsWith('pdf') ? 'pdf' : 'docx'}`, paragraphs }, docCtx);
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r).slice(0, 200)}`);
  }
  assert.equal(docCtx.createdFiles.length, 2);
  const pdf = docCtx.createdFiles.find((f) => String(f.path ?? f).endsWith('.pdf'))?.path;
  const text = await extractPdfText(fs.readFileSync(pdf));
  assert.match(text, /VM skill test/);
  fs.statfsSync = realStatfs;
  return `created ${docCtx.createdFiles.map((f) => path.basename(String(f.path ?? f))).join(', ')}`;
});
await skill('personal memory (SOUL/MEMORY/USER + proposals)', async () => {
  const m = await import('../dist/main/personal-memory.js');
  const dir = tmp();
  const files = m.readSoulMemory(dir);
  assert.ok(files.soul && files.memory);
  const queued = m.queueProposals(dir, [{ text: 'Prefers morning meetings.', kind: 'preference' }], 'global', null, null);
  assert.equal(queued.length, 1);
  m.approveProposal(dir, queued[0].id);
  const context = m.buildPersonalContext('morning meetings', m.readSoulMemory(dir), []);
  assert.match(JSON.stringify(context), /morning meetings/);
  return 'proposal approved and retrieved with citation context';
});
await skill('goals tracking lifecycle', async () => {
  const g = await import('../dist/main/goals-tracking.js');
  const item = { id: 'x', kind: 'delivery', title: 'Package', detail: '', status: 'open', dueAt: null, projectId: null, activity: [], closeEvidence: null, createdAt: '', updatedAt: '', closedAt: null };
  assert.throws(() => g.transition(item, 'completed', ''), /close evidence/);
  assert.equal(g.transition(item, 'completed', 'Delivered and signed.').status, 'completed');
  return 'close requires evidence';
});
await skill('proactive patrol + briefing', async () => {
  const p = await import('../dist/main/proactive.js');
  const config = p.parseProactiveConfig(null);
  assert.equal(config.enabled, false);
  const briefing = p.buildBriefing({ tracked: [], tasks: [], reminders: [], events: [] }, new Date(2026, 11, 17, 7, 30));
  assert.ok(briefing.length > 0);
  return 'default off, empty briefing is honest';
});
await skill('people/group profiles', async () => {
  const p = await import('../dist/main/people-profiles.js');
  const dir = tmp();
  p.writeProfile(dir, 'people', 'Ada Lovelace', '# Ada Lovelace\n- Mathematician, prefers tea.');
  const context = p.buildPeopleContext(dir, 'Ada tea');
  assert.match(JSON.stringify(context), /Ada/);
  return 'profile written and retrieved';
});
await skill('specialist delegation', async () => {
  const s = await import('../dist/main/specialist-agents.js');
  assert.ok(s.SPECIALISTS.length >= 7);
  const drawing = s.specialistById('drawing');
  assert.ok(drawing);
  const tools = s.specialistTools(drawing, ['computer_inventory', 'email_send']);
  assert.ok(tools.includes('computer_inventory') && !tools.includes('email_send'));
  return `${s.SPECIALISTS.length} specialists, delegation cannot widen permissions`;
});
await skill('hierarchical agents end-to-end', async () => {
  const h = await import('../dist/main/hierarchical-agents.js');
  const profile = (id, role, capabilities, toolPool = []) => ({ id, title: id, role, capabilities, toolPool, resourceClass: 'model' });
  const runtime = new h.HierarchyRuntime();
  const outcome = await runtime.runProject('draw disk chart', profile('frontdesk', 'frontdesk', ['intake']),
    profile('pm', 'project-manager', ['plan', 'assemble']),
    [profile('drawing', 'sub-agent', ['drawing'], ['computer_inventory'])], {
      planProject: async () => [{ id: 't1', title: 'chart', capability: 'drawing', priority: 'normal', dependsOn: [], stakes: 'routine' }],
      runSubAgent: async () => ({ text: 'chart done', receipts: [{ tool: 'computer_inventory', ok: true }], claimedEffects: ['computer_inventory'], confidence: 0.95 }),
      assemble: async (req, rs) => `assembled: ${rs.map((r) => r.text).join(', ')}`,
      sampleRoll: () => 0.99,
    });
  assert.equal(outcome.state, 'done');
  return outcome.text;
});
await skill('phone remote API surface', async () => {
  const p = await import('../dist/main/phone-remote.js');
  const registry = new p.ApprovalRegistry();
  let seen = null;
  registry.add('a1', 'email_send', 'Send email', (approved) => { seen = approved; });
  assert.equal(registry.resolve('a1', true), true);
  assert.equal(registry.resolve('a1', false), false);
  assert.equal(seen, true);
  assert.match(p.MOBILE_REMOTE_HTML, /pair/i);
  assert.ok(!/https?:\/\//.test(p.MOBILE_REMOTE_HTML.replace(/https?:\/\/www\.w3\.org[^"']*/g, '')), 'mobile page must not load external resources');
  return 'approval exactly once, self-contained mobile page';
});
await skill('email accounts (no credentials = honest empty)', async () => {
  const { emailTools } = await import('../dist/main/tools/email.js');
  const tool = emailTools.find((t) => t.name === 'email_list_accounts');
  assert.ok(tool, 'email_list_accounts missing');
  const r = await tool.handler({}, ctx);
  assert.ok(r && typeof r === 'object');
  return `result ok=${r.ok}`;
});
await skill('browser fixture page read', async () => {
  const { chromium } = await import('playwright');
  let exe = process.env.ZEN_TEST_CHROMIUM;
  if (!exe) { // Playwright headless-shell may be absent while full Chromium is cached.
    const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
    for (const entry of fs.existsSync(cache) ? fs.readdirSync(cache) : []) {
      const candidate = path.join(cache, entry, 'chrome-linux64', 'chrome');
      if (fs.existsSync(candidate)) { exe = candidate; break; }
    }
  }
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  try {
    const page = await browser.newPage();
    await page.setContent('<h1>Widget</h1><p>Size 7 black sneaker $29.99 in stock</p>');
    const text = await page.evaluate(() => document.body.innerText);
    assert.match(text, /Size 7 black sneaker/);
    return 'headless Chromium read fixture page';
  } finally { await browser.close(); }
});
await skill('voice/camera unavailable is honest', async () => {
  const s = await import('../dist/main/self-check.js');
  const camera = s.probeCameraBinding();
  return `camera binding present=${camera} (VM has no camera; absence must not crash)`;
});
await skill('installation self-check', async () => {
  const s = await import('../dist/main/self-check.js');
  const dir = tmp();
  const report = await s.runSelfCheck({
    ollama: async () => ({ available: false, models: [] }),
    acceptableModels: ['qwen3.5:9b'],
    voice: async () => ({ ready: false, detail: 'Voice engine is not installed.' }),
    browser: async () => true,
    dataDir: dir,
    credentials: () => true,
    now: () => new Date(),
  });
  assert.ok(Array.isArray(report.items) && report.items.length > 0);
  const writable = s.probeDirWritable(dir);
  assert.equal(writable.ok, true);
  return report.items.map((i) => `${i.id}:${i.ok ? 'ok' : 'needs-attention'}`).join(' ');
});

const width = Math.max(...results.map((r) => r.name.length));
console.log('\nZEN VM skill-by-skill results');
for (const r of results) console.log(`${r.status.padEnd(4)} ${r.name.padEnd(width)} ${String(r.ms).padStart(6)}ms  ${r.detail}`);
const failed = results.filter((r) => r.status === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
