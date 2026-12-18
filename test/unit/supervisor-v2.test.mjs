// Unit tests for the v0.2.41 (Scope D) supervisor v2:
// Layer 1 rule pack (rules 7-11), the pre-display live gate, the
// deterministic-bypass flag, and the Layer 2 verifier prompt/parser.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVerifierPrompt,
  cleanAnswerText,
  hasFalseKeepTrying,
  hasFileAmnesia,
  hasLanguageMismatch,
  hasPhotoAmnesia,
  hasRawPhotoContext,
  isFalseKeepTryingSentence,
  LiveAnswerGate,
  parseVerifierJudgment,
  PLAIN_FALLBACK,
  refersToEarlierFile,
  stripFalseKeepTryingSentences,
  stripRawPhotoContext,
  superviseTurn,
  VERIFIER_SETTING_KEY,
  VERIFIER_TIMEOUT_MS,
} from '../../dist/main/supervisor.js';

const base = (over = {}) => ({
  planKind: 'chat',
  requestText: 'what is the capital of France?',
  toolsUsed: [],
  createdFiles: [],
  answerText: 'The capital of France is Paris.',
  ...over,
});

const PHOTO_READ = 'Find the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 − x.';
const RAW_BLOCK =
  '[Photo taken with the camera. The vision model saw: Find the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 − x. Text visible in the photo (OCR): Ss ey is fi 1 AN aN dA AN 4 a 0\n]';

// ---- Rule 7: no raw photo context / OCR text in the answer ----

test('rule 7: hasRawPhotoContext detects the context block, the OCR label and the vision line', () => {
  assert.equal(hasRawPhotoContext(RAW_BLOCK), true);
  assert.equal(hasRawPhotoContext('Text visible in the photo (OCR): Ss ey is fi'), true);
  assert.equal(hasRawPhotoContext('The vision model saw: a math problem.'), true);
  assert.equal(hasRawPhotoContext('The remainder is 5x.'), false);
  assert.equal(hasRawPhotoContext('Here is the photo you took.'), false);
});

test('rule 7: stripRawPhotoContext removes the whole block and keeps the prose', () => {
  assert.equal(
    stripRawPhotoContext(`The remainder is 5x.\n\n${RAW_BLOCK}\n\nAsk me anything else.`),
    'The remainder is 5x.\n\nAsk me anything else.',
  );
  assert.equal(stripRawPhotoContext('The remainder is 5x.'), 'The remainder is 5x.');
  assert.equal(stripRawPhotoContext(''), '');
});

test('rule 7: superviseTurn flags the leaked block and cleans it', () => {
  const decision = superviseTurn(
    base({
      planKind: 'vision',
      requestText: 'What do you see in this photo?',
      answerText: `The remainder is 5x.\n\n${RAW_BLOCK}`,
    }),
  );
  assert.ok(decision.violations.some((v) => v.rule === 7), JSON.stringify(decision.violations));
  assert.ok(decision.cleanedText);
  assert.doesNotMatch(decision.cleanedText, /Photo taken with the camera/);
  assert.doesNotMatch(decision.cleanedText, /Ss ey is fi/);
  assert.match(decision.cleanedText, /The remainder is 5x/);
});

// ---- Rule 8: bare math must be typeset ----

test('rule 8: superviseTurn flags bare math and wraps it in the cleaned text', () => {
  const decision = superviseTurn(
    base({
      requestText: 'solve the math question on the paper',
      answerText: 'Find the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 − x.',
    }),
  );
  assert.ok(decision.violations.some((v) => v.rule === 8), JSON.stringify(decision.violations));
  assert.equal(
    decision.cleanedText,
    'Find the remainder when $x^81 + x^49 + x^25 + x^9 + x$ is divided by $x^3 − x$.',
  );
  // Already-delimited math and prose do not fire.
  assert.equal(superviseTurn(base({ answerText: 'The answer is $x^2$.' })).violations.length, 0);
  assert.equal(superviseTurn(base({ answerText: 'The meeting is on 2026-11-29.' })).violations.length, 0);
});

// ---- Rule 9: no false "I'll keep trying" ----

test('rule 9: the generic fallback promise is false; named background work is honest', () => {
  assert.equal(hasFalseKeepTrying('I could not do that this time — I will keep trying in the background. Please try again in a moment.'), true);
  assert.equal(isFalseKeepTryingSentence('I will keep trying in the background.'), true);
  // The picture-engine repair names the work.
  assert.equal(
    hasFalseKeepTrying('I will keep trying to set the picture engine up in the background — ask me to draw the picture again in a few minutes.'),
    false,
  );
  // The stalled download names the download.
  assert.equal(
    hasFalseKeepTrying('I could not reach the picture download site. I will keep trying in the background — the download starts by itself as soon as the site is reachable again.'),
    false,
  );
  assert.equal(hasFalseKeepTrying('The capital of France is Paris.'), false);
  assert.equal(PLAIN_FALLBACK.includes('keep trying'), false);
});

test('rule 9: superviseTurn flags the false promise and strips the sentence', () => {
  const decision = superviseTurn(
    base({
      answerText: 'I could not draw the picture. I will keep trying in the background. Please try again in a moment.',
    }),
  );
  assert.ok(decision.violations.some((v) => v.rule === 9), JSON.stringify(decision.violations));
  assert.equal(
    stripFalseKeepTryingSentences('I could not draw the picture. I will keep trying in the background. Please try again.'),
    'I could not draw the picture. Please try again.',
  );
  assert.equal(stripFalseKeepTryingSentences('I will keep trying in the background.'), null);
});

// ---- Rule 10: reply in the language the user used ----

test('rule 10: a Chinese request answered in English mismatches; same-language does not', () => {
  assert.equal(hasLanguageMismatch('\u7167\u7247\u4e0a\u7684\u4f59\u6570\u662f\u591a\u5c11？', 'The remainder is 5x.', 'chat'), true);
  assert.equal(hasLanguageMismatch('what is the remainder?', '\u4f59\u6570\u662f 5x。', 'chat'), true);
  assert.equal(hasLanguageMismatch('\u7167\u7247\u4e0a\u7684\u4f59\u6570\u662f\u591a\u5c11？', '\u4f59\u6570\u662f 5x。', 'chat'), false);
  assert.equal(hasLanguageMismatch('what is the capital of France?', 'The capital of France is Paris.', 'chat'), false);
  // Translation turns answer in the target language by design.
  assert.equal(hasLanguageMismatch('Translate this into Chinese: hello', '\u4f60\u597d。', 'translate'), false);
  // Email turns quote content in its own language — out of scope.
  assert.equal(hasLanguageMismatch('\u7167\u7247\u4e0a\u7684\u90ae\u4ef6\u662f\u4ec0\u4e48？', 'Here is the email — from Lenovo US.', 'email'), false);
  // Too short / unreadable either side is not a mismatch.
  assert.equal(hasLanguageMismatch('\u4f60\u597d', '42.', 'chat'), false);
  assert.equal(hasLanguageMismatch('42', 'The remainder is 5x.', 'chat'), false);
});

test('rule 10: superviseTurn flags the mismatch (detection only — the answer stands)', () => {
  const decision = superviseTurn(
    base({
      requestText: '\u7167\u7247\u4e0a\u7684\u4f59\u6570\u662f\u591a\u5c11？',
      answerText: 'The remainder is 5x.',
    }),
  );
  assert.ok(decision.violations.some((v) => v.rule === 10), JSON.stringify(decision.violations));
  // No text repair exists for a language mismatch: the cleaned text
  // is null (nothing else fired) and the answer is unchanged.
  assert.equal(decision.cleanedText, null);
  assert.equal(decision.needsPlainFallback, false);
});

// ---- Rule 11: reuse what this chat already knows ----

test('rule 11: photo amnesia — "please upload it again" on a photo-reference turn', () => {
  assert.equal(hasPhotoAmnesia("I can't see the photo — please upload it again."), true);
  assert.equal(hasPhotoAmnesia("I don't have access to the photo."), true);
  assert.equal(hasPhotoAmnesia('I cannot view the image.'), true);
  assert.equal(hasPhotoAmnesia('The remainder is 5x.'), false);
  const decision = superviseTurn(
    base({
      requestText: 'what was the question in the photo again?',
      answerText: "I can't see the photo — please upload it again.",
      photoReference: true,
      photoReadText: PHOTO_READ,
    }),
  );
  assert.ok(decision.violations.some((v) => v.rule === 11), JSON.stringify(decision.violations));
  assert.equal(decision.needsMemoryRepair, true);
});

test('rule 11: no memory repair when the photo was never read (vision refused)', () => {
  const decision = superviseTurn(
    base({
      requestText: 'what was the question in the photo again?',
      answerText: 'I could not read the photo.',
      photoReference: true,
      photoReadText: '',
    }),
  );
  assert.ok(!decision.violations.some((v) => v.rule === 11), JSON.stringify(decision.violations));
  assert.equal(decision.needsMemoryRepair, false);
});

test('rule 11: file amnesia — the chat already created the document', () => {
  assert.equal(refersToEarlierFile('show me the document you created earlier'), true);
  assert.equal(refersToEarlierFile('what is the capital of France?'), false);
  assert.equal(hasFileAmnesia('I did not create any document.'), true);
  assert.equal(hasFileAmnesia("I cannot find the spreadsheet."), true);
  assert.equal(hasFileAmnesia('Here is the document you asked for.'), false);
  const decision = superviseTurn(
    base({
      requestText: 'show me the document you created earlier',
      answerText: 'I did not create any document.',
      earlierCreatedFiles: [{ filename: 'answer.docx', path: 'D:\\ZEN Files\\answer.docx' }],
    }),
  );
  assert.ok(decision.violations.some((v) => v.rule === 11), JSON.stringify(decision.violations));
  assert.equal(decision.needsMemoryRepair, true);
  // No earlier file in the chat: the same answer is not amnesia.
  const noFile = superviseTurn(
    base({
      requestText: 'show me the document you created earlier',
      answerText: 'I did not create any document.',
      earlierCreatedFiles: [],
    }),
  );
  assert.ok(!noFile.violations.some((v) => v.rule === 11), JSON.stringify(noFile.violations));
});

// ---- Deterministic bypass flag ----

test('deterministic: an app-built early answer is not judged for rules 1 and 4', () => {
  // "No email account is connected yet" is the right answer, not a
  // failure to fetch — the old check would have flagged rules 1+4.
  const decision = superviseTurn(
    base({
      planKind: 'email',
      requestText: 'show me the content of 2nd email',
      answerText: 'No email account is connected yet. Add one in the Email tab first, then ask me to show the email.',
      deterministic: true,
    }),
  );
  assert.deepEqual(decision.violations, []);
  // But the text rules still apply on the deterministic path.
  const withPush = superviseTurn(
    base({
      planKind: 'email',
      requestText: 'show me the content of 2nd email',
      answerText: 'No email account is connected yet. You can use cron jobs to check it.',
      deterministic: true,
    }),
  );
  assert.ok(withPush.violations.some((v) => v.rule === 3), JSON.stringify(withPush.violations));
  assert.equal(withPush.needsEmailFetch, false);
  assert.equal(withPush.needsScheduleCreate, false);
  // And a claimed file with no file still fails rule 1 (it judges
  // the answer text, not the model).
  const claim = superviseTurn(
    base({
      requestText: 'create a Word document with the solution',
      answerText: 'I created the Word document and saved it to answer.docx.',
      deterministic: true,
    }),
  );
  assert.ok(claim.violations.some((v) => v.rule === 1), JSON.stringify(claim.violations));
});

// ---- Pre-display live gate ----

test('live gate: clean sentences stream through, in order, with math wrapped', () => {
  const gate = new LiveAnswerGate();
  assert.deepEqual(gate.feed('The capital '), { released: '', violations: [] });
  const second = gate.feed('of France is Paris. The remainder is x^81.');
  assert.equal(second.released, 'The capital of France is Paris. The remainder is $x^81$.');
  assert.deepEqual(second.violations, []);
  assert.equal(gate.pendingText(), '');
  const third = gate.feed(' The answer is x = 1.');
  assert.equal(third.released, ' The answer is $x = 1$.');
  // A trailing fragment with no terminator is held, never shown live.
  const fourth = gate.feed(' And one more');
  assert.equal(fourth.released, '');
  assert.equal(gate.pendingText(), ' And one more');
});

test('live gate: a bare refusal sentence never reaches the live view', () => {
  const gate = new LiveAnswerGate();
  const out = gate.feed('The capital of France is Paris. I cannot do it. Ask me again later');
  assert.equal(out.released, 'The capital of France is Paris.');
  assert.ok(out.violations.some((v) => v.rule === 2), JSON.stringify(out.violations));
  // The trailing fragment (no terminator yet) is held, never shown live.
  assert.equal(gate.pendingText(), ' Ask me again later');
});

test('live gate: an invented path, a tool push and a false keep-trying are held', () => {
  const gate = new LiveAnswerGate();
  const out = gate.feed(
    'The remainder is 5x. I read the image at D:\\ZEN\\path\\to\\image.png. You can use cron jobs to check. I will keep trying in the background.',
  );
  assert.equal(out.released, 'The remainder is 5x.');
  const rules = out.violations.map((v) => v.rule);
  assert.ok(rules.includes(6), JSON.stringify(out.violations));
  assert.ok(rules.includes(3), JSON.stringify(out.violations));
  assert.ok(rules.includes(9), JSON.stringify(out.violations));
});

test('live gate: a raw photo block is held whole — including its vision text', () => {
  const gate = new LiveAnswerGate();
  const out = gate.feed(`The remainder is 5x. ${RAW_BLOCK} The remainder is 5x.`);
  // The block's sentences are all dropped (rule 7); the good
  // sentences around it are released, math wrapped where it applies.
  assert.equal(out.released, 'The remainder is 5x. The remainder is 5x.');
  assert.ok(out.violations.some((v) => v.rule === 7), JSON.stringify(out.violations));
  assert.equal(out.released.includes('Photo taken'), false);
  assert.equal(out.released.includes('Ss ey is fi'), false);
});

test('live gate: fenced code passes through verbatim once closed, never wrapped or filtered', () => {
  const gate = new LiveAnswerGate();
  const out = gate.feed('Here is the code:\n```python\nx = 1\ny = x^2\n```\nThe answer is x = 1.');
  assert.ok(out.released.includes('```python\nx = 1\ny = x^2\n```'), JSON.stringify(out));
  assert.ok(out.released.includes('The answer is $x = 1$.'), JSON.stringify(out));
  // An open fence is held whole until it closes.
  const open = new LiveAnswerGate();
  assert.equal(open.feed('Here is the code:\n```python\nx = 1\n').released, 'Here is the code:');
  assert.ok(open.pendingText().includes('```python'), JSON.stringify(open.pendingText()));
  const closed = open.feed('y = x^2\n```\nDone.');
  assert.ok(closed.released.includes('```python\nx = 1\ny = x^2\n```'), JSON.stringify(closed));
});

test('live gate: token-by-token feeding never shows a partial violation', () => {
  const gate = new LiveAnswerGate();
  let shown = '';
  for (const token of 'I can'.split('')) shown += gate.feed(token).released;
  for (const token of 'not do it.'.split('')) shown += gate.feed(token).released;
  assert.equal(shown, '');
  assert.ok(gate.feed(' The capital is Paris.').released.includes('The capital is Paris.'));
});

// ---- Layer 2 verifier: prompt + judgment parser ----

test('verifier: setting key and timeout are the documented values', () => {
  assert.equal(VERIFIER_SETTING_KEY, 'supervisor-verifier-enabled');
  assert.equal(VERIFIER_TIMEOUT_MS, 30000);
});

test('verifier: the judge prompt carries the request, the answer and the WeChat note', () => {
  const prompt = buildVerifierPrompt({
    requestText: 'write a message to my friend',
    answerText: 'Hi, how are you?',
    channel: 'wechat',
    replyLanguage: 'Chinese',
  });
  assert.match(prompt, /write a message to my friend/);
  assert.match(prompt, /Hi, how are you\?/);
  assert.match(prompt, /WeChat/);
  assert.match(prompt, /\{"ok": true\}/);
  const local = buildVerifierPrompt({
    requestText: 'what is 2+2?',
    answerText: '4.',
    channel: 'local',
    replyLanguage: 'English',
  });
  assert.doesNotMatch(local, /sent on WeChat/);
  assert.match(local, /chat window/);
});

test('verifier: parseVerifierJudgment reads ok true/false and rejects junk', () => {
  assert.deepEqual(parseVerifierJudgment('{"ok": true}'), { ok: true });
  assert.deepEqual(parseVerifierJudgment('Sure.\n{"ok": false, "issue": "Too much jargon."}\n'), {
    ok: false,
    issue: 'Too much jargon.',
  });
  assert.equal(parseVerifierJudgment('This reply is fine.'), null);
  assert.equal(parseVerifierJudgment('{"ok": "yes"}'), null);
  assert.equal(parseVerifierJudgment(''), null);
  assert.equal(parseVerifierJudgment('{"ok": false}').ok, false);
  assert.equal(parseVerifierJudgment('{"ok": false}').issue, undefined);
});

// ---- cleanAnswerText folds the new rules in ----

test('cleanAnswerText: strips the photo block, the false promise, wraps the math', () => {
  const cleaned = cleanAnswerText(
    `The remainder is x^81. ${RAW_BLOCK} I will keep trying in the background.`,
  );
  assert.equal(cleaned, 'The remainder is $x^81$.');
});
