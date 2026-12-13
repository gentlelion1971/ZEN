// Unit tests for the v0.2.31 supervisor (src/main/supervisor.ts):
// rule-based verification of a finished turn — bare refusals,
// external-tool pushes, model-alone answers, and completeness —
// plus the deterministic repairs it flags.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUPERVISOR_RULES,
  cleanAnswerText,
  detectExternalToolPush,
  hasHallucinatedPath,
  hasToolErrorText,
  isBareRefusal,
  isFileCreationRequest,
  isMailScanRequest,
  isScheduleRequest,
  stripExternalToolPushSentences,
  stripHallucinatedPathSentences,
  stripToolErrorLines,
  summarizeViolations,
  superviseTurn,
} from '../../dist/main/supervisor.js';

const base = (over = {}) => ({
  planKind: 'chat',
  requestText: 'what is the capital of France?',
  toolsUsed: [],
  createdFiles: [],
  answerText: 'The capital of France is Paris.',
  ...over,
});

test('supervisor rules: eleven rules, numbered 1-11 (v0.2.34 adds rule 5; v0.2.41 adds rule 6 + Scope D rules 7-11)', () => {
  assert.equal(SUPERVISOR_RULES.length, 11);
  assert.deepEqual(
    SUPERVISOR_RULES.map((r) => r.id),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );
  assert.equal(SUPERVISOR_RULES[5].name, 'Never use an invented file path');
  assert.equal(SUPERVISOR_RULES[6].name, 'Never leak raw photo context or OCR text into the answer');
  assert.equal(SUPERVISOR_RULES[7].name, 'Bare math must be typeset');
  assert.equal(SUPERVISOR_RULES[8].name, 'Never promise background work the app does not do');
  assert.equal(SUPERVISOR_RULES[9].name, 'Reply in the language the user used');
  assert.equal(SUPERVISOR_RULES[10].name, 'Reuse what this chat already knows');
});

test('isBareRefusal: the v0.2.28 scheduling refusal is bare', () => {
  assert.equal(
    isBareRefusal(
      'I currently don\'t support scheduling tasks directly. However, you can use external tools or systems to schedule tasks and trigger my assistance when needed.',
    ),
    true,
  );
  assert.equal(isBareRefusal('I cannot perform scheduled tasks.'), true);
  assert.equal(isBareRefusal("I can't draw images directly."), true);
  assert.equal(isBareRefusal("I couldn't find any information about NVDA."), true);
});

test('isBareRefusal: a failure with a next step is not bare', () => {
  assert.equal(
    isBareRefusal(
      'I could not draw the picture: the picture engine needs a repair. I will keep trying to set the picture engine up in the background — ask me to draw the picture again in a few minutes.',
    ),
    false,
  );
  assert.equal(
    isBareRefusal("No emails found for 'legacy tennis' — try a single word or the sender domain."),
    false,
  );
  assert.equal(isBareRefusal('The capital of France is Paris.'), false);
  assert.equal(isBareRefusal('I cannot send email without your approval.'), false);
});

test('detectExternalToolPush: the v0.2.28 answer names cron, Task Scheduler, Zapier, IFTTT, scripts, API', () => {
  const answer =
    '1. Cron Jobs (Linux/Unix systems): You can set up cron jobs to run scripts or commands at specific times, which can then interact with me through an API or other means. ' +
    '2. Task Scheduler (Windows): You can use the Task Scheduler to run scripts or programs at specific times. ' +
    '3. Third-party automation tools: Tools like Zapier, IFTTT, or other automation platforms can be used to trigger actions at specific times. ' +
    '4. Custom scripts: You can write custom scripts that run at specific times and interact with me through an API or other means.';
  const found = detectExternalToolPush(answer);
  for (const label of ['cron', 'Task Scheduler', 'Zapier', 'IFTTT', 'API', 'custom scripts']) {
    assert.ok(found.includes(label), `missing ${label} in ${found.join(', ')}`);
  }
});

test('detectExternalToolPush: pip install and run-a-command are pushes; explaining cron is not', () => {
  assert.deepEqual(detectExternalToolPush("You can install it with pip: `pip install -U 'transformers>=4.41.2'`"), ['pip install']);
  assert.ok(detectExternalToolPush('Run the command `ollama pull qwen3:14b` to install it.').includes('run a command'));
  assert.deepEqual(detectExternalToolPush('Cron is a time-based job scheduler on Unix systems.'), []);
  assert.deepEqual(detectExternalToolPush('The capital of France is Paris.'), []);
});

test('isScheduleRequest: mail scan and reminders parse; a bare time does not', () => {
  assert.equal(isScheduleRequest('scan my mailbox every morning 7am to see if there is something urgent'), true);
  assert.equal(isScheduleRequest('remind me tomorrow 3pm to call the dentist'), true);
  assert.equal(isScheduleRequest('every morning 7am'), false);
  assert.equal(isScheduleRequest('what is the weather today?'), false);
  assert.equal(isMailScanRequest('scan my mailbox every morning 7am'), true);
  assert.equal(isMailScanRequest('remind me tomorrow 3pm to call the dentist'), false);
});

test('isFileCreationRequest: Word/Excel requests match; "write an email" does not', () => {
  assert.equal(isFileCreationRequest('create a Word document with the solution'), true);
  assert.equal(isFileCreationRequest('make an Excel spreadsheet of the budget'), true);
  assert.equal(isFileCreationRequest('write an email to my teacher'), false);
  assert.equal(isFileCreationRequest('what is a spreadsheet?'), false);
});

test('cleanAnswerText: strips the refusal and the cron push, keeps the rest', () => {
  const cleaned = cleanAnswerText(
    "I cannot perform scheduled tasks. However, you can use cron jobs to run scripts at specific times. The job itself would scan your mailbox every morning.",
  );
  assert.equal(cleaned, 'The job itself would scan your mailbox every morning.');
  assert.equal(cleanAnswerText('I cannot perform scheduled tasks.'), null);
});

test('superviseTurn: the v0.2.28 scheduling turn fails rules 2, 3 and 4 — and flags a deterministic job create', () => {
  const decision = superviseTurn(
    base({
      planKind: 'chat',
      requestText: 'scan my mailbox every morning 7am to see if there is something urgent to process?',
      answerText:
        "I currently don't support scheduling tasks directly. However, you can use external tools or systems to schedule tasks and trigger my assistance when needed. For example: 1. Cron Jobs (Linux/Unix systems): You can set up cron jobs to run scripts or commands at specific times, which can then interact with me through an API or other means. 2. Task Scheduler (Windows): You can use the Task Scheduler to run scripts or programs at specific times.",
    }),
  );
  const rules = decision.violations.map((v) => v.rule);
  assert.ok(rules.includes(2), `rule 2 missing: ${JSON.stringify(decision.violations)}`);
  assert.ok(rules.includes(3), `rule 3 missing: ${JSON.stringify(decision.violations)}`);
  assert.ok(rules.includes(4), `rule 4 missing: ${JSON.stringify(decision.violations)}`);
  assert.equal(decision.needsScheduleCreate, true);
  assert.equal(decision.needsEmailFetch, false);
  assert.match(summarizeViolations(decision.violations), /rule 2/);
});

test('superviseTurn: the email turn from the user screenshot fails rules 1 and 4 and flags the fetch', () => {
  const decision = superviseTurn(
    base({
      planKind: 'email',
      requestText: 'show me the content of 2nd email',
      answerText: 'I could not find the email you asked for.',
      toolsUsed: [],
    }),
  );
  const rules = decision.violations.map((v) => v.rule);
  assert.ok(rules.includes(1), `rule 1 missing: ${JSON.stringify(decision.violations)}`);
  assert.ok(rules.includes(4), `rule 4 missing: ${JSON.stringify(decision.violations)}`);
  assert.equal(decision.needsEmailFetch, true);
});

test('superviseTurn: a clean turn passes with no violations and no repairs', () => {
  const decision = superviseTurn(
    base({
      planKind: 'email',
      requestText: 'show me the content of 2nd email',
      toolsUsed: ['email_list_accounts', 'email_list_inbox', 'email_read'],
      answerText: 'Here is the 2nd email — from Lenovo US, "Save Up to $890 on PCs".',
      emailContentFetched: true,
    }),
  );
  assert.deepEqual(decision.violations, []);
  assert.equal(decision.needsEmailFetch, false);
  assert.equal(decision.needsScheduleCreate, false);
  assert.equal(decision.cleanedText, null);
  assert.equal(decision.needsPlainFallback, false);
});

test('superviseTurn: a picture turn with the setup-status line passes rule 1; without it, it fails', () => {
  const withStatus = superviseTurn(
    base({
      planKind: 'image',
      requestText: 'draw a cat catching a mouse',
      toolsUsed: ['image_generate'],
      answerText: 'The picture engine and model (about 6.5 GB) are still downloading in the background (42% downloaded). I will let you know when it is ready — ask me to draw the picture again then.',
    }),
  );
  assert.ok(!withStatus.violations.some((v) => v.rule === 1), JSON.stringify(withStatus.violations));
  const silent = superviseTurn(
    base({
      planKind: 'image',
      requestText: 'draw a cat catching a mouse',
      toolsUsed: [],
      answerText: 'A cat, with its eyes gleaming and body tense, crouches low and silent in the dim light of a room.',
    }),
  );
  const rules = silent.violations.map((v) => v.rule);
  assert.ok(rules.includes(1), `rule 1 missing: ${JSON.stringify(silent.violations)}`);
  assert.ok(rules.includes(4), `rule 4 missing: ${JSON.stringify(silent.violations)}`);
});

test('superviseTurn: an answer that claims a file was created with no file fails rule 1', () => {
  const decision = superviseTurn(
    base({
      requestText: 'create a Word document with the solution',
      toolsUsed: [],
      answerText: 'I created the Word document and saved it to answer.docx. Here is what it contains.',
    }),
  );
  assert.ok(decision.violations.some((v) => v.rule === 1), JSON.stringify(decision.violations));
  const withFile = superviseTurn(
    base({
      requestText: 'create a Word document with the solution',
      toolsUsed: ['file_create_docx'],
      createdFiles: [{ mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }],
      answerText: 'I created the Word document and saved it to answer.docx.',
    }),
  );
  assert.deepEqual(withFile.violations, []);
});

test('superviseTurn: a created scheduled job passes; a reminder request has no deterministic create', () => {
  const created = superviseTurn(
    base({
      requestText: 'scan my mailbox every morning 7am',
      toolsUsed: ['scheduled_job_create'],
      answerText: 'Done — I created the "Morning mailbox scan" job. It runs every day at 7:00 AM.',
      scheduleCreated: true,
    }),
  );
  assert.deepEqual(created.violations, []);
  const reminder = superviseTurn(
    base({
      requestText: 'remind me tomorrow 3pm to call the dentist',
      toolsUsed: [],
      answerText: 'I cannot perform scheduled tasks.',
    }),
  );
  assert.ok(reminder.violations.some((v) => v.rule === 4), JSON.stringify(reminder.violations));
  assert.equal(reminder.needsScheduleCreate, false);
});

// ---------------------------------------------------------------------------
// v0.2.32 — the exact 2026-11-29 17:42 screenshot answer ("can you draw
// a cat", v0.2.31). The chat answer quoted the raw pip instruction and
// doubled the "Could not draw the picture:" prefix, and the trace said
// the model was "not downloaded yet" while DOWNLOADS stayed (0).
// The supervisor must flag it, and the push-stripper must remove only
// the pip sentence while keeping the reason and the retry line.
// ---------------------------------------------------------------------------

/** The exact chat answer from the user's 17:42 EST screenshot. */
const SCREENSHOT_ANSWER =
  "I could not draw the picture: Could not draw the picture: " +
  "StableDiffusionPipeline requires `transformers>=4.41.2` but a compatible " +
  "version was not found in your environment. " +
  "You can install it with pip: `pip install -U 'transformers>=4.41.2'`. " +
  "I will keep trying to set the picture engine up in the background — " +
  "ask me to draw the picture again in a few minutes.";

test('supervisor: the exact 17:42 screenshot answer is flagged (rule 3) and cleaned to the retry line', () => {
  const reminder = superviseTurn({
    planKind: 'image',
    requestText: 'can you draw a cat',
    toolsUsed: ['image_generate'],
    createdFiles: [],
    answerText: SCREENSHOT_ANSWER,
  });
  assert.deepEqual(
    reminder.violations.map((v) => v.rule),
    [3],
    JSON.stringify(reminder.violations),
  );
  assert.match(summarizeViolations(reminder.violations), /pip install/);
  // The refusal sentence and the pip sentence are dropped; the retry
  // line survives, so no plain fallback is needed — and nothing that
  // reaches the user mentions pip.
  assert.match(reminder.cleanedText, /keep trying to set the picture engine up in the background/);
  assert.equal(reminder.cleanedText.includes('pip install'), false);
  assert.equal(reminder.needsPlainFallback, false);
  assert.equal(
    cleanAnswerText(SCREENSHOT_ANSWER),
    'I will keep trying to set the picture engine up in the background — ask me to draw the picture again in a few minutes.',
  );
});

test('stripExternalToolPushSentences: removes only the pip sentence, keeps the reason and the retry line', () => {
  const stripped = stripExternalToolPushSentences(SCREENSHOT_ANSWER);
  assert.equal(stripped.includes('pip install'), false);
  // The reason sentence survives (what went wrong) …
  assert.match(stripped, /StableDiffusionPipeline requires `transformers>=4\.41\.2`/);
  assert.match(stripped, /compatible version was not found/);
  // … and so does the retry line (what happens next).
  assert.match(stripped, /keep trying to set the picture engine up in the background/);
});

test('stripExternalToolPushSentences: a clean answer passes through untouched', () => {
  const answer = 'Here is the picture of a cat you asked for.';
  assert.equal(stripExternalToolPushSentences(answer), answer);
  assert.equal(stripExternalToolPushSentences(''), null);
});

test('supervisor rule 5: a raw "Tool error:" line is stripped, never shown (v0.2.34)', () => {
  assert.equal(SUPERVISOR_RULES.length, 11);
  assert.equal(SUPERVISOR_RULES[4].id, 5);
  assert.match(SUPERVISOR_RULES[4].name, /tool error/i);
  // The exact 2026-11-30 failure: the model pasted the web_search
  // error into its answer, and agent.ts appended it again.
  const answer =
    'The graph of y=x^x rises steeply after x=1.\n\nTool error: Web search for "plot x^x" failed.\n\nTool error: Web search for "graph of y=x^x" failed.';
  assert.equal(hasToolErrorText(answer), true);
  assert.equal(stripToolErrorLines(answer), 'The graph of y=x^x rises steeply after x=1.');
  assert.equal(hasToolErrorText(stripToolErrorLines(answer)), false);
  // A fragment pasted mid-line after the model's own prose: the prose
  // stays, the fragment goes.
  const inline = 'Here is the graph. Tool error: Web search for "plot x^x" failed.';
  assert.equal(stripToolErrorLines(inline), 'Here is the graph.');
  // No tool error: untouched, including blank lines and chart fences.
  const clean = 'A chart:\n\n```chart\n{"type":"scatter"}\n```\n\nDone.';
  assert.equal(hasToolErrorText(clean), false);
  assert.equal(stripToolErrorLines(clean), clean);
  assert.equal(stripToolErrorLines(''), '');
});

test('supervisor rule 5: superviseTurn flags the raw error and cleans it (v0.2.34)', () => {
  const decision = superviseTurn({
    planKind: 'chart',
    requestText: 'draw the graph of y=x^x',
    toolsUsed: ['web_search'],
    createdFiles: [],
    answerText: 'The function rises after x=1.\n\nTool error: Web search for "plot x^x" failed.',
  });
  assert.ok(decision.violations.some((v) => v.rule === 5));
  assert.ok(decision.cleanedText);
  assert.doesNotMatch(decision.cleanedText, /Tool error:/);
  // The bare math is wrapped too (rule 8, Scope D): x=1 typesets.
  assert.match(decision.cleanedText, /The function rises after \$x=1\$/);
  // cleanAnswerText strips tool-error lines too (it is the sanitizer
  // on the abort path and the supervisor repair) and wraps bare math.
  assert.equal(
    cleanAnswerText('The function rises after x=1.\n\nTool error: Web search failed.'),
    'The function rises after $x=1$.',
  );
});

// ---- v0.2.41 rule 6 (Scope C): never use an invented file path ----
// The 2026-12-01 MATHCOUNTS follow-up quoted the hallucinated
// 'D:\OpenBuddy\path\to\the\math\question\image.png' instead of
// answering from the previous vision text. Scope D folds this rule
// into the Layer 1 rule pack — see the rule 6 block in superviseTurn
// (src/main/supervisor.ts) and the Repair 4 block in main.ts.

test('supervisor rule 6: hasHallucinatedPath detects the invented MATHCOUNTS path', () => {
  assert.equal(
    hasHallucinatedPath(
      'I read the image at D:\\OpenBuddy\\path\\to\\the\\math\\question\\image.png and the answer is 5x.',
    ),
    true,
  );
  assert.equal(hasHallucinatedPath('I saved it to /path/to/answer.docx.'), true);
  assert.equal(hasHallucinatedPath('The photo is saved at D:\\OpenBuddy Files\\photo.jpg.'), false);
  assert.equal(hasHallucinatedPath('The remainder is 5x.'), false);
});

test('supervisor rule 6: superviseTurn flags the invented path and asks for a memory repair', () => {
  const decision = superviseTurn(
    base({
      requestText: 'solve the math question on the paper',
      answerText:
        'I read the image at D:\\OpenBuddy\\path\\to\\the\\math\\question\\image.png. The remainder is 5x.',
      photoReference: true,
      photoReadText: 'Find the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 − x.',
    }),
  );
  assert.ok(decision.violations.some((v) => v.rule === 6), JSON.stringify(decision.violations));
  // An invented path on a photo-reference turn is amnesia too
  // (rule 11, Scope D): one memory repair covers both.
  assert.ok(decision.violations.some((v) => v.rule === 11), JSON.stringify(decision.violations));
  assert.equal(decision.needsMemoryRepair, true);
  assert.ok(decision.cleanedText);
  assert.doesNotMatch(decision.cleanedText, /path\/to/);
  assert.doesNotMatch(decision.cleanedText, /path\\to/);
  // "5x" on its own is prose, not bare math (no exponent/operator/"="),
  // so it stays unwrapped — the path sentence is what goes.
  assert.match(decision.cleanedText, /The remainder is 5x/);
});

test('supervisor rule 6: stripHallucinatedPathSentences keeps the good sentences', () => {
  assert.equal(
    stripHallucinatedPathSentences(
      'The remainder is 5x. I read the image at D:\\OpenBuddy\\path\\to\\the\\math\\question\\image.png to check it.',
    ),
    'The remainder is 5x.',
  );
  assert.equal(stripHallucinatedPathSentences('The remainder is 5x.'), 'The remainder is 5x.');
  assert.equal(
    stripHallucinatedPathSentences('I read it at /path/to/image.png.'),
    null,
  );
});

test('supervisor rule 6: cleanAnswerText strips the invented-path sentence too', () => {
  assert.equal(
    cleanAnswerText(
      'The remainder is 5x. The image is at D:\\OpenBuddy\\path\\to\\the\\math\\question\\image.png.',
    ),
    'The remainder is 5x.',
  );
});

test('supervisor rule 6: a clean turn passes with no memory repair', () => {
  const decision = superviseTurn(base({}));
  assert.equal(decision.violations.length, 0);
  assert.equal(decision.needsMemoryRepair, false);
});
