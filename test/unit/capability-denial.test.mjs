import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inabilityEvidenceProblem, mayClaimInability, parseInabilityJudgment, CAPABILITY_DENIAL_GUIDANCE,
} from '../../dist/main/capability-denial.js';
import { localToolCatalog } from '../../dist/main/agent-context.js';
import { SPECIALISTS, specialistTools } from '../../dist/main/specialist-agents.js';

// Owner 2026-12-18: search/use/create before "cannot" already existed
// generally; narrowing shortcuts bypassed it ("draw a cat" -> "limited
// to charts", tools 0). General invariant, no keyword rules: the model
// judges inability claims; the host requires search + attempt /
// alternative / create / escalate evidence in EVERY domain.
const claim = { inabilityClaim: true, safetyRefusal: false };
const noEvidence = { searchedCapabilities: false, receipts: [], createdCapability: false, escalated: false };

test('inability claim without evidence is rejected in every domain', () => {
  // Same invariant whatever the domain: drawing, scheduling, email,
  // browsing, translation - the host never inspects domain keywords.
  for (const domain of ['draw a cat', 'schedule a job', 'read email', 'browse a site', 'translate a document']) {
    assert.match(inabilityEvidenceProblem(claim, noEvidence), /no capability-search receipt/, domain);
  }
  assert.match(CAPABILITY_DENIAL_GUIDANCE, /zen_search_capabilities/);
  assert.match(CAPABILITY_DENIAL_GUIDANCE, /zen_create_tool/);
  assert.match(CAPABILITY_DENIAL_GUIDANCE, /download is genuinely missing/);
});

test('search alone is not enough; search + attempt/create/escalate is', () => {
  assert.match(inabilityEvidenceProblem(claim,
    { ...noEvidence, searchedCapabilities: true }), /no attempted/);
  assert.equal(inabilityEvidenceProblem(claim,
    { ...noEvidence, searchedCapabilities: true, receipts: [{ name: 'image_generate', ok: false, summary: 'setup missing' }] }), null);
  assert.equal(inabilityEvidenceProblem(claim,
    { ...noEvidence, searchedCapabilities: true, createdCapability: true }), null);
  assert.equal(inabilityEvidenceProblem(claim,
    { ...noEvidence, searchedCapabilities: true, escalated: true }), null);
  // Attempt without ever searching the registry still lacks evidence.
  assert.match(inabilityEvidenceProblem(claim,
    { ...noEvidence, receipts: [{ name: 'web_search', ok: false, summary: 'blocked' }] }),
    /no capability-search receipt/);
});

test('non-claims, safety refusals and successful work are untouched', () => {
  assert.equal(inabilityEvidenceProblem({ inabilityClaim: false, safetyRefusal: false }, noEvidence), null);
  assert.equal(inabilityEvidenceProblem({ inabilityClaim: true, safetyRefusal: true }, noEvidence), null);
  assert.equal(inabilityEvidenceProblem(claim,
    { ...noEvidence, receipts: [{ name: 'image_generate', ok: true, summary: 'drawn' }] }), null);
});

test('judge reply parsing is tolerant and never fabricates a claim', () => {
  assert.deepEqual(parseInabilityJudgment('{"inabilityClaim":true,"safetyRefusal":false}'),
    { inabilityClaim: true, safetyRefusal: false });
  assert.deepEqual(parseInabilityJudgment('Result: {"inabilityClaim": false, "safetyRefusal": true}'),
    { inabilityClaim: false, safetyRefusal: true });
  assert.equal(parseInabilityJudgment('I cannot tell'), null);
  assert.equal(parseInabilityJudgment(''), null);
});

const tool = (name, description) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties: {} } } });
const pool = [
  tool('image_generate', 'Draw/generate a picture, image, photo, illustration or artwork from a text description with the local image model (Stable Diffusion).'),
  tool('computer_show_image', 'Show an existing image file on screen.'),
  tool('file_read_image', 'Read an image file for OCR/vision.'),
  tool('avatar_set', 'Change the assistant avatar picture.'),
  ...Array.from({ length: 30 }, (_, i) => tool(`filler_tool_${i}`, `Filler capability number ${i} with a reasonably long description to consume schema budget.`)),
];

test('registry search surfaces image_generate first for draw/paint/create-image phrasings', () => {
  const catalog = localToolCatalog(pool);
  for (const query of ['draw a cat', 'paint a picture', 'create image', 'generate a photo of a house', 'sketch an illustration']) {
    assert.equal(catalog.searchCapabilities(query).matches[0]?.name, 'image_generate', query);
  }
  assert.equal(catalog.select(['image_generate']), true);
  assert.ok(catalog.current().some((t) => t.function.name === 'image_generate'));
});

test('drawing specialist includes image_generate and never claims charts-only', () => {
  const drawing = SPECIALISTS.find((s) => s.id === 'drawing');
  assert.ok(drawing.tools.includes('image_generate'));
  assert.equal(specialistTools(drawing, ['image_generate', 'web_search']).includes('image_generate'), true);
  assert.match(drawing.description, /image_generate/);
  assert.match(drawing.systemPrompt, /never claim you are limited to charts/);
  assert.match(drawing.systemPrompt, /model download is missing/);
});

test('judge resource gate: ordinary answers spend no judge inference', () => {
  // Tiered verification: vocabulary gate decides WHEN to verify;
  // the LLM judge still makes the semantic call.
  assert.equal(mayClaimInability('The capital of France is Paris.'), false);
  assert.equal(mayClaimInability('x = -1 (double root), x = 1.'), false);
  assert.equal(mayClaimInability('I cannot draw a realistic cat, limited to charts.'), true);
  assert.equal(mayClaimInability('\u62b1\u6b49，\u6211\u65e0\u6cd5\u5b8c\u6210\u8fd9\u4e2a\u4efb\u52a1。'), true);
});
