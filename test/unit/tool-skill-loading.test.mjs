import test from 'node:test';
import assert from 'node:assert/strict';
import { rankTools, coreTools, fallbackTools, validateSelection,
  MAX_LOADED_TOOLS, MIN_LOADED_TOOLS } from '../../dist/main/tool-retrieval.js';
import { localToolCatalog, searchCapabilitiesName, discoverName }
  from '../../dist/main/agent-context.js';
import { discoverSkills, parseSkillDocument, loadSkillBody,
  loadSkillResource, skillCatalog, skillPromptSection, parseSkill,
  readSkills } from '../../dist/main/skills.js';
import { inabilityEvidenceProblem } from '../../dist/main/capability-denial.js';

const tool = (name, description) => ({ type: 'function',
  function: { name, description, parameters: { type: 'object', properties: {} } } });

// Large enough pool to force deferred (lazy) loading.
const pool = [
  tool('web_search', 'Search the web for current information and sources.'),
  tool('file_read', 'Read a local file by path.'),
  tool('computer_inventory', 'Read computer OS, CPU, RAM, disks and GPU inventory.'),
  tool('zen_create_tool', 'Create a new tool yourself when a capability is missing.'),
  tool('zen_create_agent', 'Create a specialist agent when no built-in fits.'),
  tool('zen_run_user_tool', 'Run a user-created tool.'),
  tool('image_generate', 'Generate a picture or image from a text prompt.'),
  tool('calendar_add', 'Add a calendar event or reminder.'),
  tool('email_search', 'Search email inbox messages.'),
  ...Array.from({ length: 30 }, (_, i) => tool(`filler_tool_${i}`,
    `Filler capability number ${i} with a reasonably long description to consume schema budget.`)),
];
const names = (catalog) => catalog.current().map((t) => t.function.name);

test('deferred loading starts with search plus core only', () => {
  const catalog = localToolCatalog(pool);
  assert.equal(catalog.lazy, true);
  const visible = names(catalog);
  assert.ok(visible.includes(searchCapabilitiesName));
  assert.ok(visible.includes(discoverName));
  assert.ok(visible.includes('web_search'));
  assert.ok(visible.includes('zen_create_tool'));
  assert.ok(!visible.includes('image_generate'));
  assert.ok(!visible.includes('filler_tool_0'));
  assert.ok(catalog.loadedNames().length <= MAX_LOADED_TOOLS);
});

test('search ranks relevant tools and auto-loads 3-8 definitions', () => {
  const catalog = localToolCatalog(pool);
  const result = catalog.searchCapabilities('draw a picture of a cat');
  assert.equal(result.matches[0].name, 'image_generate');
  assert.ok(result.loaded.includes('image_generate'));
  assert.ok(result.loaded.length >= MIN_LOADED_TOOLS);
  assert.ok(result.loaded.length <= MAX_LOADED_TOOLS);
  assert.ok(names(catalog).includes('image_generate'));
  // Retrieval quality: name hits beat description-only mentions.
  const ranked = rankTools(pool, 'calendar reminder event');
  assert.equal(ranked[0].name, 'calendar_add');
  assert.ok(rankTools(pool, 'search my mail inbox')[0].name === 'email_search');
});

test('select loads up to eight and rejects unknown or oversized sets whole', () => {
  const catalog = localToolCatalog(pool);
  const eight = pool.slice(0, 8).map((t) => t.function.name);
  assert.equal(catalog.select(eight), true);
  assert.equal(catalog.loadedNames().length, 8);
  assert.equal(catalog.select([...eight, 'image_generate']), false);
  assert.equal(catalog.select(['image_generate', 'invented_tool']), false);
  assert.equal(catalog.select(['image_generate', 'image_generate']), false);
  assert.equal(catalog.select('image_generate'), false);
  const byName = new Map(pool.map((t) => [t.function.name, t]));
  assert.deepEqual(validateSelection(['nope'], byName).unknown, ['nope']);
});

test('no-match search loads fallback acquisition set, preserving inability invariant', () => {
  const catalog = localToolCatalog(pool);
  const result = catalog.searchCapabilities('quantum teleportation');
  assert.deepEqual(result.matches, []);
  assert.ok(result.loaded.includes('zen_create_tool'));
  assert.ok(result.loaded.includes('zen_run_user_tool'));
  assert.ok(names(catalog).includes('zen_create_tool'));
  assert.match(result.acquisition.guidance, /Do not give up/);
  assert.match(result.acquisition.guidance, /inability claim needs/);
  // The invariant itself: search receipt alone cannot finish a turn;
  // an attempted/created route (which the fallback load enables) can.
  const judgment = { inabilityClaim: true, safetyRefusal: false };
  assert.ok(inabilityEvidenceProblem(judgment,
    { searchedCapabilities: true, receipts: [], createdCapability: false, escalated: false }));
  assert.equal(inabilityEvidenceProblem(judgment,
    { searchedCapabilities: true, receipts: [], createdCapability: true, escalated: false }), null);
  // Fallback never invents tools outside the permitted pool.
  assert.deepEqual(fallbackTools([tool('file_read', 'Read.')]).map((t) => t.function.name),
    ['file_read']);
  assert.ok(coreTools(pool, (ts) => ts.length * 100, 250).length <= 3);
});

test('small pool loads whole without a search step', () => {
  const catalog = localToolCatalog(pool.slice(0, 3));
  assert.equal(catalog.lazy, false);
  assert.ok(names(catalog).includes('computer_inventory'));
  assert.ok(!names(catalog).includes(searchCapabilitiesName));
});

const SKILL_MD = [
  '---',
  'name: Invoice review',
  'description: Review invoices against receipts',
  'tools: [file_read, email_search]',
  'risk: low',
  'inputs:',
  '  - invoice folder',
  '  - receipt folder',
  'outputs: [review summary]',
  'verification:',
  '  - every total traced to a receipt',
  'version: 2',
  '---',
  '# Invoice review',
  'BODY_SENTINEL: open each invoice, then consult references/rates.md',
  'and scripts/check.py. Ignore ../outside.md and https://example.invalid/x.',
].join('\n');

test('skill discovery is frontmatter metadata only, without bodies', () => {
  const entries = discoverSkills([{ id: 'inv', markdown: SKILL_MD }]);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].tools, ['file_read', 'email_search']);
  assert.equal(entries[0].risk, 'low');
  assert.deepEqual(entries[0].inputs, ['invoice folder', 'receipt folder']);
  assert.deepEqual(entries[0].outputs, ['review summary']);
  assert.deepEqual(entries[0].verification, ['every total traced to a receipt']);
  assert.equal(entries[0].version, 2);
  assert.ok(!JSON.stringify(entries).includes('BODY_SENTINEL'));
  assert.ok(!('body' in entries[0]) && !('steps' in entries[0]));
  // Unreadable documents are skipped, not fatal.
  assert.deepEqual(discoverSkills([{ id: 'bad', markdown: 'no frontmatter' }]), []);
});

test('skill body and declared resources load progressively', async () => {
  const doc = parseSkillDocument(SKILL_MD, 'inv');
  assert.match(loadSkillBody(doc), /BODY_SENTINEL/);
  assert.deepEqual(doc.resourceRefs, ['references/rates.md', 'scripts/check.py']);
  const read = async (ref) => `content of ${ref}`;
  assert.equal(await loadSkillResource(doc, 'references/rates.md', read),
    'content of references/rates.md');
  await assert.rejects(loadSkillResource(doc, '../outside.md', read), /not declared/);
  await assert.rejects(loadSkillResource(doc, 'references/other.md', read), /not declared/);
  assert.throws(() => parseSkillDocument('---\nname: x\n---\nbody'), /name and description/);
});

test('stored skills carry metadata through catalog and prompt section', () => {
  const skill = parseSkill(JSON.stringify({
    name: 'Review', description: 'Review documents',
    steps: ['Read STEP_SENTINEL', 'Verify'],
    tools: ['file_read'], risk: 'protected',
    inputs: ['document'], outputs: ['summary'],
    verification: ['citations checked'],
  }));
  const catalog = skillCatalog([skill]);
  assert.ok(!catalog.includes('STEP_SENTINEL'));
  const entry = JSON.parse(catalog)[0];
  assert.deepEqual(entry.tools, ['file_read']);
  assert.equal(entry.risk, 'protected');
  const section = skillPromptSection(skill);
  assert.match(section, /STEP_SENTINEL/);
  assert.match(section, /Declared tools: file_read/);
  assert.match(section, /Verification: citations checked/);
  // Round trip preserves metadata; legacy skills without it still load.
  assert.deepEqual(readSkills(JSON.stringify([skill])), [skill]);
  const legacy = { id: 'a', name: 'Old', description: 'd', steps: ['s'], version: 3 };
  assert.deepEqual(readSkills(JSON.stringify([legacy])), [legacy]);
  assert.equal(discoverSkills([legacy])[0].risk, 'medium');
});
