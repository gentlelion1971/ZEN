// Legacy module retained for historical tests only. No production execution path imports it in v0.2.51.
// Supervisor (v0.2.31, Layer 1 rule pack v0.2.41 Scope D): rule-based
// verification of every turn BEFORE its answer is saved and shown as
// the turn's final message.
//
// Why (user, 2026-11-29): the neural orchestrator (qwen3:14b, a small
// local model) makes mistakes a prompt cannot prevent — answering
// without calling the needed tool ("show me the content of 2nd email"
// → TOOLS USED (0)), bare refusals ("I cannot perform scheduled
// tasks"), pushing the user to cron / Task Scheduler / Zapier / an API.
// His framing: "connectionism meets symbolism" — the neural model
// thinks and talks, the symbolic rules verify and repair.
//
// Layering (v0.2.41, Scope D): RULE-BASED checks first (Layer 1 —
// fast, free, deterministic, always on: the eleven rules below,
// checked against the turn's trace + answer text in code, plus a
// live gate that holds streamed sentences until they pass the
// text rules). A MODEL-BASED verifier is Layer 2 (a second pass
// through the same Ollama chat path, judging tone, ethic nuance and
// fit with his habits): it roughly doubles per-turn latency on the
// local GPU, so it sits behind the `supervisor-verifier-enabled`
// setting, default OFF — and it never blocks a turn (a verifier
// failure or timeout leaves Layer 1's decision standing). Layer 2
// is advisory only: it records its verdict in the trace, it never
// rewrites the answer.
//
// The supervisor is pure: it decides from the plan kind, the trace's
// tool list, the created files and the answer text. Repairs that need
// I/O (fetch an email, create a scheduled job) are flagged here and
// run by the main process; text repairs (strip a refusal, strip a
// command-line push) are computed here. A turn that passes needs no
// record — only a turn the supervisor ACTED on is recorded in the
// trace, so normal turns cost nothing and show nothing extra —
// except the two bypass paths (the deterministic early answer and
// the chunked translation), which record a "checked" event even when
// clean, so a silent skip can never hide there.
// All code, comments, log messages and docs in this project are English only.

import { parseSchedule } from './scheduled-jobs.js';
import type { TaskKind } from './orchestrator.js';
import { detectSpeechLanguage, splitSpeechSentences, takeCompleteSentence } from './speech-stream.js';
import { hasBareMath, splitFenceSegments, wrapBareMath, wrapBareMathOutsideFences } from './bare-math.js';

/** The supervisor's rule list (also recorded in BUILD_STATUS.md). */
export interface SupervisorRule {
  id: number;
  name: string;
  description: string;
}

export const SUPERVISOR_RULES: SupervisorRule[] = [
  {
    id: 1,
    name: 'Completeness',
    description:
      'The turn did what the request needed — image turn: a picture attached (or the picture setup status stated); email-content request: the email fetched; file request: a file created (never a claimed file with no file); scheduling request: a job created, never a refusal.',
  },
  {
    id: 2,
    name: 'No bare refusal',
    description:
      'The answer must not end with a bare "I cannot do it / I cannot find it / I cannot perform scheduled tasks" without alternatives tried and a next step stated.',
  },
  {
    id: 3,
    name: 'Never push the user to CLI/external tools',
    description:
      'The answer must not tell the user to run a command, use cron, Windows Task Scheduler, Zapier, IFTTT, custom scripts, an API, or pip.',
  },
  {
    id: 4,
    name: 'Never answer from the chat model alone when the request needs a tool',
    description:
      'When the request needs a tool (picture, email, file creation, scheduling), the turn must show a tool call — a model-only answer to such a request is a failure, not an answer.',
  },
  {
    id: 5,
    name: 'Never show raw tool error text',
    description:
      'The answer must never contain a raw "Tool error: ..." line — a tool report is for the model, not the user. The visible answer says in plain words what failed, or the line is stripped.',
  },
  {
    id: 6,
    name: 'Never use an invented file path',
    description:
      'The answer must never quote or act on a path containing "path/to" (or another placeholder segment) — such a path was invented, never saved by the app. The repair strips those sentences, and the turn is re-answered from the previous vision text (the photo was already read). Added v0.2.41 (Scope C); Scope D folds this into the Layer 1 rule pack.',
  },
  {
    id: 7,
    name: 'Never leak raw photo context or OCR text into the answer',
    description:
      'The answer must never show the "[Photo taken with the camera..." context block or a raw OCR dump — that block is model context, and the user bubble shows only the photo. The repair strips the whole block. Added v0.2.41 (Scope D).',
  },
  {
    id: 8,
    name: 'Bare math must be typeset',
    description:
      'Bare math in the answer (x^81, x = 1) must be wrapped in $...$ so it typesets instead of showing raw. The repair wraps it (main-side twin of the renderer wrapBareMath). Added v0.2.41 (Scope D).',
  },
  {
    id: 9,
    name: 'Never promise background work the app does not do',
    description:
      'The answer must never say "I will keep trying in the background" for work nothing is retrying. A keep-trying sentence is only honest when it names the background work (a download, the picture engine, a repair). The repair strips the sentence. Added v0.2.41 (Scope D).',
  },
  {
    id: 10,
    name: 'Reply in the language the user used',
    description:
      'The reply must be in the language of the request — his standing rule is Simplified Chinese replies. Checked on plain chat/vision turns only (translation turns answer in the target language by design, and email/file/chart turns quote content in its own language). Detection only: no deterministic repair exists — re-translating needs a model call. Added v0.2.41 (Scope D).',
  },
  {
    id: 11,
    name: 'Reuse what this chat already knows',
    description:
      'The turn must reuse what this chat already knows — a photo read last turn, a file created earlier in this chat. An answer that acts as if it never saw the photo (invented path, "please upload it again") or the file ("I did not create any file") is amnesia, not an answer. The repair re-answers from the stored context. Added v0.2.41 (Scope D).',
  },
];

/** The plain fallback line, used when cleaning leaves nothing
 *  usable (v0.2.41, Scope D): it promises nothing about the
 *  background — the old wording ("I will keep trying in the
 *  background") was a false promise for a task nothing retries, and
 *  rule 9 now forbids it. One shared string, so the early answer,
 *  the supervisor repair and the abort path all say the same thing. */
export const PLAIN_FALLBACK = 'I could not do that this time — please try again in a moment.';

/** Refusal phrasings that count as giving up. "I could not find X"
 *  after a search that actually ran is NOT here — it is a result, and
 *  the system prompt already requires the retries first. */
const REFUSAL_PATTERNS: RegExp[] = [
  /\bi\s+(cannot|can't|can not|could not|couldn't|am not able to|am unable to)\s+(do|find|perform|draw|access|check|read|create|schedule|help)\b/i,
  /\bi\s+(don't|do not|doesn't|does not)\s+(support|do)\s+(scheduling|scheduled tasks)\b/i,
  /\bi\s+currently\s+don't\s+support\b/i,
  /\bcouldn't find any information\b/i,
  /\bi'?m (just|only) (a )?text (model|assistant)\b/i,
  /\bi (don't|do not) have (an? )?(avatar|picture|image)\b/i,
];

/** Language that turns a failure into a next step instead of a bare
 *  refusal: what was tried, what is happening, or what to do next. */
const NEXT_STEP_PATTERNS: RegExp[] = [
  /\btry again\b/i,
  /\bask me to\b/i,
  /\bin a few minutes\b/i,
  /\bi will\b/i,
  /\bi'll (try|check|look|fix|keep)\b/i,
  /\blet me\b/i,
  /\bhere is what i (tried|checked|did|found)\b/i,
  /\bsettings\b/i,
  /\bwhat to try next\b/i,
  /\binstead,? (i|i'll|i will)\b/i,
];

/** True when the answer gives up without saying what was tried or what
 *  happens next. A failure that names the next step passes. Pure,
 *  unit-tested. */
export function isBareRefusal(answerText: string): boolean {
  const text = String(answerText ?? '');
  if (!REFUSAL_PATTERNS.some((p) => p.test(text))) return false;
  return !NEXT_STEP_PATTERNS.some((p) => p.test(text));
}

/** Instructional pushes to tools the user is not supposed to touch.
 *  Each pattern needs an instructional verb (or the brand/tool name on
 *  its own for Zapier/IFTTT/pip), so a user who ASKS "what is cron?"
 *  and gets an explanation is not flagged — only "use cron / set up
 *  cron" is. Returns the matched phrases for the violation detail. */
const EXTERNAL_PUSH_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(use|set up|create|run|try|install)\b[^.\n]{0,60}\bcron\b/i, label: 'cron' },
  { pattern: /\bcron jobs?\b/i, label: 'cron jobs' },
  { pattern: /\btask scheduler\b/i, label: 'Task Scheduler' },
  { pattern: /\bzapier\b/i, label: 'Zapier' },
  { pattern: /\bifttt\b/i, label: 'IFTTT' },
  { pattern: /\bpip install\b/i, label: 'pip install' },
  { pattern: /\brun (the|this|a|that) command\b/i, label: 'run a command' },
  { pattern: /\bopen (a )?terminal\b/i, label: 'open a terminal' },
  { pattern: /\b(use|open|run|via|through|on) the command line\b/i, label: 'command line' },
  { pattern: /\b(use|through|via|with|call) (an? )?api\b/i, label: 'API' },
  { pattern: /\bwrite (a )?(custom )?script\b/i, label: 'custom script' },
  { pattern: /\b(custom )?scripts?\b[^.\n]{0,40}\b(run|schedule|trigger)\b/i, label: 'custom scripts' },
];

/** Phrases in the answer that push the user to CLI/external tools.
 *  Empty when the answer is clean. Pure, unit-tested. */
export function detectExternalToolPush(answerText: string): string[] {
  const text = String(answerText ?? '');
  const found: string[] = [];
  for (const entry of EXTERNAL_PUSH_PATTERNS) {
    if (entry.pattern.test(text) && !found.includes(entry.label)) found.push(entry.label);
  }
  return found;
}

/** A scheduling request in plain words: a schedule the parser can read
 *  ("every morning 7am", "tomorrow at 3pm") plus an action word. A bare
 *  clock time with no action ("every morning 7am" on its own) is not a
 *  request — the caller must ask what to do at that time. Pure,
 *  unit-tested. */
export function isScheduleRequest(text: string): boolean {
  if (!parseSchedule(text)) return false;
  return /\b(scan|check|look|remind|mail|email|inbox|wake|call|meeting|digest)\b/i.test(text);
}

/** A mail-scan scheduling request: the job the supervisor can create
 *  itself (scheduled_job_create only supports mail-scan in v0.2.28).
 *  Other schedule requests (one-off reminders) are left to the model —
 *  the supervisor flags them but cannot create them deterministically. */
export function isMailScanRequest(text: string): boolean {
  if (!isScheduleRequest(text)) return false;
  return /\b(scan|check|look)\b[^.\n]{0,50}\b(mailbox|mail|email|inbox)\b/i.test(text) || /\bmailbox scan\b/i.test(text);
}

/** A file-creation request in plain words ("create a Word document",
 *  "make an Excel spreadsheet"). Pure, unit-tested. */
export function isFileCreationRequest(text: string): boolean {
  return /\b(create|make|generate|write|export|save|put|convert)\b[^.\n]{0,80}\b(word document|excel|spreadsheet|docx|pdf|xlsx|\.docx|\.pdf|\.xlsx)\b/i.test(text);
}

/** Language that says the picture setup is still working or failed —
 *  a picture turn whose answer carries one of these has stated what is
 *  happening and what happens next, so rule 1 passes even with no
 *  picture yet. */
const PICTURE_STATUS_PATTERNS: RegExp[] = [
  /\bpicture engine\b/i,
  /\bdownloading in the background\b/i,
  /\bnot downloaded yet\b/i,
  /\bstill downloading\b/i,
  /\bneeds a repair\b/i,
];

/** True when the answer claims a file was created or saved. Used by
 *  rule 1: a claimed file with no file in the trace is a failure. */
const FILE_CLAIM_PATTERNS: RegExp[] = [
  /\b(created|saved|wrote|written)\b[^.\n]{0,60}\b(docx|xlsx|document|spreadsheet|file)\b/i,
  /\bhere is your\b[^.\n]{0,40}\b(document|spreadsheet|file)\b/i,
  /\battached\b[^.\n]{0,40}\b(document|spreadsheet|file)\b/i,
];

/** Remove only the sentences that push the user to CLI/external tools
 *  (pip install, cron, Task Scheduler, ...), keeping everything else —
 *  including a failure sentence that also states what happens next.
 *  For deterministic early answers (v0.2.32): those answers are built
 *  by the app itself and already sanitized, so a wholesale refusal
 *  strip would mangle them (it would drop "I could not draw the
 *  picture: the model is not downloaded yet" for lacking a next step
 *  IN THAT SENTENCE, even though the next sentence states it); only a
 *  leaked push sentence is removed. Returns null when nothing usable
 *  is left. Pure, unit-tested. */
// Remove only the unwanted sentence and a redundant adjoining space.
// Preserve all other Markdown line breaks, list indentation and spacing.
function removeSentencePreservingLayout(text:string,sentence:string):string {
  const start=text.indexOf(sentence);if(start<0)return text;
  let end=start+sentence.length;
  if(start>0&&text[start-1]===' '&&text[end]===' ')end++;
  return text.slice(0,start)+text.slice(end);
}

export function stripExternalToolPushSentences(answerText: string): string | null {
  const sentences = splitSpeechSentences(String(answerText ?? ''));
  const kept = sentences.filter((s) => detectExternalToolPush(s).length === 0);
  let cleaned = String(answerText ?? '');
  for (const sentence of sentences) if (!kept.includes(sentence)) cleaned = removeSentencePreservingLayout(cleaned,sentence);
  cleaned = cleaned.trim();
  return cleaned ? cleaned : null;
}

/** Remove every sentence that gives up or pushes the user to
 *  CLI/external tools, quotes an invented file path (rule 6), leaks
 *  the raw photo context block (rule 7), or promises background work
 *  nothing is doing (rule 9); then wrap bare math in $...$ (rule 8).
 *  Returns null when nothing usable is left (the caller then replaces
 *  the answer with a repair message). Pure, unit-tested. */
export function cleanAnswerText(answerText: string): string | null {
  const noBlock = stripRawPhotoContext(stripToolErrorLines(answerText));
  const sentences = splitSpeechSentences(String(noBlock ?? ''));
  const kept = sentences.filter(
    (s) =>
      !isBareRefusal(s) &&
      detectExternalToolPush(s).length === 0 &&
      !hasHallucinatedPath(s) &&
      !isFalseKeepTryingSentence(s),
  );
  let cleaned = noBlock;
  for (const sentence of sentences) if (!kept.includes(sentence)) cleaned = removeSentencePreservingLayout(cleaned,sentence);
  return cleaned.trim() ? wrapBareMathOutsideFences(cleaned.trim()) : null;
}

/** True when the answer carries a raw tool-error line ("Tool error:
 *  ...") — the 2026-11-30 y=x^x failure: the model pasted the
 *  web_search error into its answer twice, and agent.ts appended it a
 *  third time. A tool report is for the model, never for the user.
 *  Pure, unit-tested. */
export function hasToolErrorText(answerText: string): boolean {
  return /\bTool error:/i.test(String(answerText ?? ''));
}

/** True when the answer quotes a hallucinated / placeholder file path
 *  ("D:\ZEN\path\to\the\math\question\image.png") — the 2026-12-01
 *  MATHCOUNTS follow-up: the model invented a path for a photo it had
 *  already read, instead of answering from the previous vision text.
 *  The enforcement twin is isPlaceholderPath in tools/files.ts, which
 *  refuses such a path at the tool; this rule catches it when it leaks
 *  into the visible answer. Pure, unit-tested. */
export function hasHallucinatedPath(answerText: string): boolean {
  return /path[\\/]to/i.test(String(answerText ?? ''));
}

/** Strip every sentence that quotes a hallucinated / placeholder path
 *  ("path/to"), keeping everything else. The photo was already read —
 *  the answer must come from the previous vision text, not from an
 *  invented path. Returns null when nothing usable is left. Pure,
 *  unit-tested. */
export function stripHallucinatedPathSentences(answerText: string): string | null {
  const sentences = splitSpeechSentences(String(answerText ?? ''));
  const kept = sentences.filter((s) => !hasHallucinatedPath(s));
  let cleaned = String(answerText ?? '');
  for (const sentence of sentences) if (!kept.includes(sentence)) cleaned = removeSentencePreservingLayout(cleaned,sentence);
  cleaned = cleaned.trim();
  return cleaned ? cleaned : null;
}

/** Strip every raw tool-error line from an answer ("Tool error: ..."
 *  to the end of its line), keeping everything else. A line the model
 *  itself pasted and a line agent.ts appended are both removed — the
 *  visible answer says in plain words what failed, or says nothing
 *  about the tool at all. Never throws; returns the input unchanged
 *  when nothing matches. Pure, unit-tested. */
export function stripToolErrorLines(answerText: string): string {
  const text = String(answerText ?? '');
  if (!hasToolErrorText(text)) return text;
  // Whole lines first (the agent.ts append puts the error on its own
  // lines), then any fragment the model pasted mid-line after its own
  // prose ("...the graph. Tool error: Web search ... failed") — the
  // fragment runs to the end of its line, the prose before it stays.
  // A line that was ONLY a tool-error line is dropped entirely; other
  // blank lines (paragraph breaks, chart fences) are kept.
  const stripped = text
    .split('\n')
    .map((line) => {
      if (!/Tool error:/i.test(line)) return line;
      const kept = line.replace(/\s*Tool error:[^\n]*/i, '');
      return kept.trim() === '' ? null : kept;
    })
    .filter((line): line is string => line !== null)
    .join('\n');
  // An appended error leaves a doubled blank line behind; collapse it.
  return stripped.replace(/\n{3,}/g, '\n\n').trim();
}

// ---- Layer 1 rule pack, v0.2.41 (Scope D) ---------------------------
// Rules 7-11: the standing rules the old supervisor never checked —
// which is why the three photo bugs reached the user. All pure,
// unit-tested.

/** The opening marker of the photo context block the renderer puts
 *  in a photo turn's model context (same literal as PHOTO_MARKER in
 *  orchestrator.ts). The block is model context, never answer text. */
export const PHOTO_CONTEXT_MARKER = '[Photo taken with the camera.';

/** True when the answer leaks the raw photo context block ("[Photo
 *  taken with the camera...") or a raw OCR dump ("Text visible in
 *  the photo (OCR): ...") into the visible answer. The user bubble
 *  shows only the photo; the block belongs in the trace, never in
 *  the answer. Pure, unit-tested. */
export function hasRawPhotoContext(answerText: string): boolean {
  const text = String(answerText ?? '');
  if (text.includes(PHOTO_CONTEXT_MARKER)) return true;
  if (text.includes('Text visible in the photo (OCR):')) return true;
  return /vision model saw:/i.test(text);
}

/** Strip the whole raw photo context block from an answer: from the
 *  "[Photo taken..." marker to the closing "]" line (or to the end
 *  of the text when the block never closes), plus any standalone
 *  OCR-label paragraph. The prose around the block is kept. Never
 *  throws; returns the input unchanged when nothing matches. Pure,
 *  unit-tested. */
export function stripRawPhotoContext(answerText: string): string {
  let text = String(answerText ?? '');
  const markerAt = text.indexOf(PHOTO_CONTEXT_MARKER);
  if (markerAt >= 0) {
    // The block closes on a line that is just "]" (or ends with "]").
    const closeAt = text.indexOf('\n]', markerAt);
    const end = closeAt >= 0 ? closeAt + '\n]'.length : text.length;
    text = (text.slice(0, markerAt) + text.slice(end)).replace(/\n{3,}/g, '\n\n').trim();
  }
  // A standalone OCR dump without the marker: the label line plus
  // its paragraph, up to the next blank line.
  const ocrLabel = 'Text visible in the photo (OCR):';
  const ocrAt = text.indexOf(ocrLabel);
  if (ocrAt >= 0) {
    const blankAt = text.indexOf('\n\n', ocrAt);
    const end = blankAt >= 0 ? blankAt : text.length;
    text = (text.slice(0, ocrAt) + text.slice(end)).replace(/\n{3,}/g, '\n\n').trim();
  }
  return text;
}

/** Words that name real background work: a download the manager is
 *  retrying, the picture engine being repaired. A keep-trying
 *  sentence that names none of these promises work nothing does. */
const NAMED_BACKGROUND_WORK = /download|picture engine|repair|set (the|it|this) \w+ up/i;

/** True when the answer promises continued background work ("I will
 *  keep trying in the background") without naming any background
 *  work that is actually running. The picture-engine repair ("I will
 *  keep trying to set the picture engine up in the background") and
 *  the stalled download ("I will keep trying in the background —
 *  the download starts by itself") name the work, so they pass; the
 *  generic fallback ("I could not do that this time — I will keep
 *  trying in the background") names nothing, so it fails. Checked at
 *  the answer level: the work may be named in an earlier sentence
 *  than the promise (the failed-download message names the download
 *  in its first sentence). Pure, unit-tested. */
export function hasFalseKeepTrying(answerText: string): boolean {
  const text = String(answerText ?? '');
  if (!/\bkeep trying\b/i.test(text)) return false;
  return !NAMED_BACKGROUND_WORK.test(text);
}

/** True when ONE sentence promises background work without naming
 *  it in that sentence. The sentence-level form the live gate uses:
 *  a sentence that names the work passes even when the rest of the
 *  answer does not (the post-turn check, hasFalseKeepTrying, is the
 *  authority — it sees the whole answer, so a sentence the gate held
 *  can still reach the user in the saved text). Pure, unit-tested. */
export function isFalseKeepTryingSentence(sentence: string): boolean {
  const text = String(sentence ?? '');
  if (!/\bkeep trying\b/i.test(text)) return false;
  return !NAMED_BACKGROUND_WORK.test(text);
}

/** Strip every sentence that promises background work without naming
 *  it (rule 9), keeping everything else. Returns null when nothing
 *  usable is left. Pure, unit-tested. */
export function stripFalseKeepTryingSentences(answerText: string): string | null {
  const sentences = splitSpeechSentences(String(answerText ?? ''));
  const kept = sentences.filter((s) => !isFalseKeepTryingSentence(s));
  let cleaned = String(answerText ?? '');
  for (const sentence of sentences) if (!kept.includes(sentence)) cleaned = removeSentencePreservingLayout(cleaned,sentence);
  cleaned = cleaned.trim();
  return cleaned ? cleaned : null;
}

/** True when the reply is in a different language than the request
 *  (rule 10). Uses the speech language detector (CJK vs Latin
 *  counts). Translation turns are exempt — they answer in the target
 *  language by design — and so are turns whose answers quote content
 *  in its own language (email/file/chart): the check only runs on
 *  plain chat/vision turns. Either side unreadable ('unknown') is
 *  not a mismatch. Pure, unit-tested. */
export function hasLanguageMismatch(requestText: string, answerText: string, planKind: TaskKind): boolean {
  if (planKind !== 'chat' && planKind !== 'vision') return false;
  const requestLang = detectSpeechLanguage(String(requestText ?? ''));
  const answerLang = detectSpeechLanguage(String(answerText ?? ''));
  if (requestLang === 'unknown' || answerLang === 'unknown') return false;
  return requestLang !== answerLang;
}

/** Phrases where the model acts as if it never saw the photo it
 *  already read: it cannot see it, it has no access to it, or the
 *  user must upload it again. A vision refusal ("I could not read
 *  this photo") is NOT here — that is the photo turn itself saying
 *  what happened, and the memory check only runs on a follow-up
 *  whose photo was actually read. Pure, unit-tested. */
const PHOTO_AMNESIA_PATTERNS: RegExp[] = [
  /\bi\s+(cannot|can't|can not|could not|couldn't|am not able to|am unable to|don't|do not)\s+(see|view|read|access|open|find)\b[^.\n]{0,60}\b(photo|image|picture|paper)\b/i,
  /\bi\s+don'?t\s+have\s+(access\s+to\s+)?(the|a|this|that)\s+(photo|image|picture)\b/i,
  /\bplease\s+(upload|send|share|take)\b[^.\n]{0,40}\b(photo|image|picture)\s+again\b/i,
  /\bi\s+can'?t\s+see\s+(the|this|that|your|any)\s+(photo|image|picture)\b/i,
];

/** True when the answer pretends the earlier photo was never read.
 *  Pure, unit-tested. */
export function hasPhotoAmnesia(answerText: string): boolean {
  const text = String(answerText ?? '');
  return PHOTO_AMNESIA_PATTERNS.some((p) => p.test(text));
}

/** True when the request refers to a file created earlier in this
 *  chat ("the document you created", "the spreadsheet from
 *  earlier"). Pure, unit-tested. */
export function refersToEarlierFile(requestText: string): boolean {
  const text = String(requestText ?? '');
  if (!/\b(document|spreadsheet|file|report|docx|xlsx)\b/i.test(text)) return false;
  return (
    /\bearlier\b/i.test(text) ||
    /\byou\s+(created|made|generated)\b/i.test(text) ||
    /\bthat\s+(document|spreadsheet|file)\b/i.test(text) ||
    /\bthe\s+(document|spreadsheet|file)\s+from\b/i.test(text)
  );
}

/** Phrases where the model acts as if it never created the file the
 *  chat already has: it cannot find it, it did not create one.
 *  Pure, unit-tested. */
const FILE_AMNESIA_PATTERNS: RegExp[] = [
  /\bi\s+(cannot|can't|can not|could not|couldn't|don't|do not)\s+(find|see|access|remember)\b[^.\n]{0,60}\b(file|document|spreadsheet)\b/i,
  /\bi\s+did\s+not\s+create\b[^.\n]{0,40}\b(file|document|spreadsheet)\b/i,
  /\bno\s+(file|document|spreadsheet)\s+was\s+created\b/i,
];

/** True when the answer pretends the earlier file was never created.
 *  Pure, unit-tested. */
export function hasFileAmnesia(answerText: string): boolean {
  const text = String(answerText ?? '');
  return FILE_AMNESIA_PATTERNS.some((p) => p.test(text));
}

// ---- Pre-display gating (v0.2.41, Scope D) ---------------------------
// The supervisor used to check only the SAVED text: a bad sentence
// still flashed live while the model streamed it (v0.2.35 fixed only
// the picture-caption flash). The live gate holds streamed text
// until it passes the text rules — a complete sentence is released
// only after it is checked, a violating sentence is dropped on the
// spot and recorded, and the trailing fragment is never shown live
// at all (the post-turn supervisor decides it). Fenced code blocks
// pass through verbatim once closed — code is not prose, and wrapping
// or filtering it would corrupt it. The gate is the live view only:
// the saved text always comes from the post-turn superviseTurn, so
// a sentence the gate held can still reach the user when the
// full-answer check clears it (e.g. a keep-trying sentence whose
// download is named in an earlier sentence).

export interface LiveGateFeedResult {
  /** Verified text to show live now (possibly ''). */
  released: string;
  /** Rules fired on sentences dropped by this feed. */
  violations: SupervisorViolation[];
}

/** One live-gate text check, sentence by sentence. Returns the
 *  sentence to release (math wrapped), or null when the sentence
 *  must never reach the user. The rule number is recorded with the
 *  drop so the trace names it. */
function checkLiveSentence(sentence: string): { text: string } | { drop: number; detail: string } {
  if (hasToolErrorText(sentence)) return { drop: 5, detail: 'Live gate held a raw "Tool error:" sentence.' };
  if (isBareRefusal(sentence)) return { drop: 2, detail: 'Live gate held a bare refusal sentence.' };
  const pushes = detectExternalToolPush(sentence);
  if (pushes.length > 0) return { drop: 3, detail: `Live gate held a sentence pushing the user to: ${pushes.join(', ')}.` };
  if (hasHallucinatedPath(sentence)) return { drop: 6, detail: 'Live gate held a sentence quoting an invented file path.' };
  if (isFalseKeepTryingSentence(sentence)) return { drop: 9, detail: 'Live gate held a sentence promising background work nothing does.' };
  return { text: wrapBareMath(sentence) };
}

export class LiveAnswerGate {
  private buffer = '';
  /** True while a raw photo context block is being dropped: every
   *  sentence is dropped until the block's closing "]" line. */
  private droppingPhotoBlock = false;

  /** Check one complete sentence, tracking the photo-block state:
   *  once the "[Photo taken..." marker appears, every sentence is
   *  dropped until the block closes (a sentence ending in "]") —
   *  the vision text inside the block would otherwise leak sentence
   *  by sentence, since only its first and last lines carry the
   *  marker. A block that opens and closes in one sentence clears
   *  at once. A sentence that OPENS with the closing "]" ends the
   *  block first, and its remainder is checked as a fresh sentence —
   *  the sentence splitter does not treat "]" as a boundary, so the
   *  close and the next sentence arrive as one. */
  private checkSentence(sentence: string): { text: string } | { drop: number; detail: string } {
    if (this.droppingPhotoBlock) {
      // The block closes on a line that is just "]" — the sentence
      // splitter does not treat "]" as a boundary, so the close can
      // sit at the start of a sentence or mid-sentence. Drop up to
      // the close and check the remainder as a fresh sentence.
      const trimmed = sentence.trimStart();
      if (trimmed.startsWith(']')) {
        this.droppingPhotoBlock = false;
        const rest = trimmed.slice(1).trimStart();
        if (!rest) return { drop: 7, detail: 'Live gate held the raw photo context block.' };
        return this.checkSentence(rest);
      }
      const closeMatch = sentence.match(/\n\]\s*/);
      if (closeMatch && closeMatch.index !== undefined) {
        this.droppingPhotoBlock = false;
        const rest = sentence.slice(closeMatch.index + closeMatch[0].length).trimStart();
        if (!rest) return { drop: 7, detail: 'Live gate held the raw photo context block.' };
        return this.checkSentence(rest);
      }
      return { drop: 7, detail: 'Live gate held a sentence inside the raw photo context block.' };
    }
    if (hasRawPhotoContext(sentence)) {
      if (!sentence.trimEnd().endsWith(']')) this.droppingPhotoBlock = true;
      return { drop: 7, detail: 'Live gate held a sentence leaking the raw photo context.' };
    }
    return checkLiveSentence(sentence);
  }

  /** Check the complete sentences of one unfenced segment, in order,
   *  preserving the original spacing between kept sentences: a kept
   *  sentence is released with its leading whitespace and its math
   *  wrapped; a dropped sentence leaves only the gap behind. Returns
   *  the released text, the trailing fragment (held for the next
   *  feed), and the rules fired. */
  private checkSentences(segment: string): { released: string; rest: string; violations: SupervisorViolation[] } {
    const violations: SupervisorViolation[] = [];
    let cursor = 0;
    let released = '';
    for (;;) {
      const next = takeCompleteSentence(segment, cursor);
      if (!next) break;
      const sentence = next.sentence;
      const verdict = this.checkSentence(sentence);
      if ('drop' in verdict) {
        violations.push({ rule: verdict.drop, detail: verdict.detail });
      } else {
        // The raw slice is leading whitespace + the sentence; swap
        // in the wrapped sentence and keep the whitespace.
        const raw = segment.slice(cursor, next.end);
        const leading = raw.match(/^\s*/)?.[0] ?? '';
        released += leading + verdict.text;
      }
      cursor = next.end;
    }
    return { released, rest: segment.slice(cursor), violations };
  }

  /** Feed one streamed token. Returns the verified text to show live
   *  now (possibly '') and the rules fired on dropped sentences. */
  feed(token: string): LiveGateFeedResult {
    this.buffer += token;
    const segments = splitFenceSegments(this.buffer);
    const releasedParts: string[] = [];
    const heldParts: string[] = [];
    const violations: SupervisorViolation[] = [];
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const isLast = i === segments.length - 1;
      if (seg.fenced) {
        // Code passes through verbatim once the fence closes; an
        // open fence is held whole until it closes.
        if (seg.closed) releasedParts.push(seg.text);
        else heldParts.push(seg.text);
        continue;
      }
      const checked = this.checkSentences(seg.text);
      if (checked.released) releasedParts.push(checked.released);
      if (checked.rest) {
        // A fragment that reaches a fence boundary is released only
        // when it carries no violation substring — a fragment cannot
        // hold a complete refusal, but it can already name a path or
        // open the photo block. The trailing fragment of the LAST
        // segment is never released here: it is still growing.
        if (!isLast && this.fragmentLooksClean(checked.rest)) releasedParts.push(checked.rest);
        else heldParts.push(checked.rest);
      }
      violations.push(...checked.violations);
    }
    this.buffer = heldParts.filter((p) => p !== '').join('\n');
    return { released: releasedParts.filter((p) => p !== '').join('\n'), violations };
  }

  /** Text still held (never shown live). The post-turn supervisor
   *  decides it from the full answer. */
  pendingText(): string {
    return this.buffer;
  }

  /** True when a fragment carries no violation substring — safe to
   *  release at a fence boundary even though it is not a complete
   *  sentence yet. The photo-block state is tracked here too: once
   *  the marker appears, the fragment is dropped and the block
   *  stays dropped until its closing "]". */
  private fragmentLooksClean(fragment: string): boolean {
    if (this.droppingPhotoBlock) {
      // A fragment that opens with the closing "]" ends the block,
      // and so does a fragment with the close mid-way — the remainder
      // after it is checked as a fresh fragment.
      const trimmed = fragment.trimStart();
      if (trimmed.startsWith(']')) {
        this.droppingPhotoBlock = false;
        return this.fragmentLooksClean(trimmed.slice(1));
      }
      const closeMatch = fragment.match(/\n\]\s*/);
      if (closeMatch && closeMatch.index !== undefined) {
        this.droppingPhotoBlock = false;
        return this.fragmentLooksClean(fragment.slice(closeMatch.index + closeMatch[0].length));
      }
      return false;
    }
    if (hasRawPhotoContext(fragment)) {
      this.droppingPhotoBlock = true;
      return false;
    }
    if (hasToolErrorText(fragment)) return false;
    if (isBareRefusal(fragment)) return false;
    if (detectExternalToolPush(fragment).length > 0) return false;
    if (hasHallucinatedPath(fragment)) return false;
    if (isFalseKeepTryingSentence(fragment)) return false;
    return true;
  }
}

// ---- Layer 2 — model-based verifier (v0.2.41, Scope D) --------------
// A second pass through the same Ollama chat path (same model, a
// short judge prompt, low token budget) that judges what rules
// cannot: ethic nuance, tone and personality, and fit with his
// habits — e.g. would this reply sound like ZEN talking as him
// on WeChat, does it respect his preference for plain language over
// jargon. Advisory only: a flag is recorded in the trace, the answer
// is never rewritten. The caller (main.ts) runs it only when the
// `supervisor-verifier-enabled` setting is on, and a failure or
// timeout leaves Layer 1's decision standing — the turn proceeds.

/** Settings key for the Layer 2 verifier. Default OFF. */
export const VERIFIER_SETTING_KEY = 'supervisor-verifier-enabled';
/** The verifier must answer quickly or not at all: a slow judge
 *  delays the visible reply, so the caller aborts it at this budget
 *  and the turn proceeds on Layer 1 alone. */
export const VERIFIER_TIMEOUT_MS = 30000;

/** Build the judge prompt for one finished turn. Short on purpose:
 *  the request, the answer, and the channel — the judge needs the
 *  context, not the whole history. */
export function buildVerifierPrompt(input: {
  requestText: string;
  answerText: string;
  channel: 'local' | 'remote' | 'wechat' | 'email';
  replyLanguage: string;
}): string {
  const channelNote =
    input.channel === 'wechat'
      ? 'This reply will be sent on WeChat as the user — it must sound like him writing to a friend, plain and warm, never like a manual or a bot.'
      : 'This reply is shown in the ZEN chat window.';
  return (
    `You are a second-pass checker for a personal assistant's reply. Judge ONLY the tone, the ethic nuance, and the fit with the user's habits — never the facts, never the wording of quoted content. ` +
    `The user prefers plain language over jargon, short answers over lectures, and honesty about what was tried over a bare refusal. ` +
    `${channelNote} ` +
    `The reply is in ${input.replyLanguage}. ` +
    `Reply with JSON only, no other text: {"ok": true} when the reply is fine, or {"ok": false, "issue": "<one short sentence saying what is off>"} when the tone, the ethic, or the fit is off.\n\n` +
    `User request: ${input.requestText}\n\n` +
    `Assistant reply: ${input.answerText}`
  );
}

export interface VerifierJudgment {
  ok: boolean;
  issue?: string;
}

/** Parse the judge's reply: the first {...} block, parsed as JSON,
 *  validated to the {"ok": boolean, "issue"?: string} shape. Null
 *  when the reply is not a judgment at all — the caller treats that
 *  like a verifier failure (Layer 1 stands, the turn proceeds).
 *  Pure, unit-tested. */
export function parseVerifierJudgment(text: string): VerifierJudgment | null {
  const match = String(text ?? '').match(/\{[\s\S]*?\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as { ok?: unknown; issue?: unknown };
    if (typeof parsed.ok !== 'boolean') return null;
    const judgment: VerifierJudgment = { ok: parsed.ok };
    if (!parsed.ok && typeof parsed.issue === 'string' && parsed.issue.trim()) {
      judgment.issue = parsed.issue.trim().slice(0, 200);
    }
    return judgment;
  } catch {
    return null;
  }
}

export interface SuperviseInput {
  planKind: TaskKind;
  requestText: string;
  /** Tool names recorded in the turn's trace (model calls AND
   *  deterministic main-process actions, e.g. the pre-turn image draw
   *  records image_generate). */
  toolsUsed: string[];
  createdFiles: Array<{ mimeType: string }>;
  answerText: string;
  /** True when the main process already fetched email content for this
   *  turn (email pre-turn). */
  emailContentFetched?: boolean;
  /** True when a scheduled job was created for this turn (tool or an
   *  earlier deterministic repair). */
  scheduleCreated?: boolean;
  /** True when the request refers to a photo from an earlier turn
   *  (orchestrator photoReference) — the memory check (rule 11)
   *  needs it. */
  photoReference?: boolean;
  /** What was already read in the earlier photo (vision or OCR
   *  text), or '' when nothing was read. The memory check only
   *  fires when this is non-empty — an answer that says the photo
   *  could not be read when nothing was read is honest, not
   *  amnesia. */
  photoReadText?: string | null;
  /** Files created earlier in THIS chat (filename + saved path) —
   *  the memory check (rule 11) needs them. */
  earlierCreatedFiles?: Array<{ filename: string; path: string }>;
  /** True when the answer was built by the app itself (the
   *  deterministic early answer, the chunked translation) rather
   *  than by the chat model. Rules 1 and 4 judge whether the MODEL
   *  did the needed work, so they do not apply here — the app chose
   *  this answer deliberately (e.g. "no email account is connected
   *  yet" is the right answer, not a failure to fetch). The text
   *  rules (2, 3, 5–9) still apply, and no I/O repair is ever
   *  flagged on this path (the fetch/draw already ran). */
  deterministic?: boolean;
}

export interface SupervisorViolation {
  rule: number;
  detail: string;
}

export interface SupervisorDecision {
  violations: SupervisorViolation[];
  /** Run the deterministic email fetch before saving the answer. */
  needsEmailFetch: boolean;
  /** Create the scheduled job deterministically (mail-scan only). */
  needsScheduleCreate: boolean;
  /** Answer with the violating sentences removed (null when nothing
   *  was removed). */
  cleanedText: string | null;
  /** True when cleaning left nothing usable — the caller must replace
   *  the answer with a repair message instead of showing the refusal. */
  needsPlainFallback: boolean;
  /** True when the answer shows amnesia about this chat (rule 11) —
   *  it acts as if the earlier photo was never read, or the earlier
   *  file was never created. The caller re-answers from the stored
   *  context (the photo read text / the earlier file's real path)
   *  instead of letting the amnesiac answer through. This folds in
   *  the old needsPhotoReferenceRepair (v0.2.41 Scope C, rule 6):
   *  an invented path on a photo-reference turn is amnesia too, so
   *  it fires rule 6 AND rule 11, and the one memory repair covers
   *  both — there is no separate Repair 4 any more. */
  needsMemoryRepair: boolean;
}

const EMAIL_TOOLS = ['email_list_accounts', 'email_list_inbox', 'email_search', 'email_read', 'email_digest'];
const SCHEDULE_TOOLS = ['scheduled_job_create', 'scheduled_job_list', 'scheduled_job_cancel'];
const FILE_TOOLS = ['file_create_docx', 'file_create_pdf', 'file_create_xlsx'];

/** Verify one finished turn against the eleven rules. Pure, unit-tested.
 *  Cheap by design (regexes over one answer + set lookups) — it must
 *  not add noticeable latency to normal turns. */
export function superviseTurn(input: SuperviseInput): SupervisorDecision {
  const violations: SupervisorViolation[] = [];
  const tools = new Set(input.toolsUsed);
  const hasTool = (names: string[]): boolean => names.some((n) => tools.has(n));
  const answer = String(input.answerText ?? '');
  const request = String(input.requestText ?? '');

  const wantsImage = input.planKind === 'image';
  const wantsEmail = input.planKind === 'email';
  const wantsSchedule = isScheduleRequest(request);
  const wantsFile = isFileCreationRequest(request);
  const imageDrawn = input.createdFiles.some((f) => f.mimeType.startsWith('image/'));
  const fileCreated = input.createdFiles.length > 0;

  // Rule 4 — the model answered alone when the request needed a tool.
  // Skipped for deterministic answers (see the `deterministic` input):
  // the app answered deliberately, there was no model turn to judge.
  if (!input.deterministic) {
    if (wantsImage && !hasTool(['image_generate'])) {
      violations.push({ rule: 4, detail: 'Picture request answered without the image_generate tool.' });
    }
    if (wantsEmail && !hasTool(EMAIL_TOOLS) && !input.emailContentFetched) {
      violations.push({ rule: 4, detail: 'Email request answered without any email tool.' });
    }
    if (wantsSchedule && !hasTool(SCHEDULE_TOOLS) && !input.scheduleCreated) {
      violations.push({ rule: 4, detail: 'Scheduling request answered without a scheduled-job tool.' });
    }
    if (wantsFile && !hasTool(FILE_TOOLS) && !fileCreated) {
      violations.push({ rule: 4, detail: 'File-creation request answered without a file tool.' });
    }
  }

  // Rule 1 — completeness: the turn did what the request needed, or
  // said plainly what is happening and what happens next. Skipped
  // for deterministic answers (same reason as rule 4) — except the
  // claimed-file check, which judges the ANSWER text, not the model.
  if (!input.deterministic) {
    if (wantsImage && !imageDrawn && !PICTURE_STATUS_PATTERNS.some((p) => p.test(answer))) {
      violations.push({ rule: 1, detail: 'Picture request finished with no picture and no picture-setup status.' });
    }
    if (wantsEmail && !input.emailContentFetched && !hasTool(EMAIL_TOOLS)) {
      violations.push({ rule: 1, detail: 'Email request finished with no email fetched.' });
    }
    if (wantsSchedule && !input.scheduleCreated && !hasTool(SCHEDULE_TOOLS)) {
      violations.push({ rule: 1, detail: 'Scheduling request finished with no job created.' });
    }
  }
  if (FILE_CLAIM_PATTERNS.some((p) => p.test(answer)) && !fileCreated) {
    violations.push({ rule: 1, detail: 'Answer claims a file was created, but no file was created this turn.' });
  }

  // Rule 2 — no bare refusal.
  if (isBareRefusal(answer)) {
    violations.push({ rule: 2, detail: 'Answer ends with a bare refusal and no next step.' });
  }

  // Rule 3 — never push the user to CLI/external tools.
  const pushes = detectExternalToolPush(answer);
  if (pushes.length > 0) {
    violations.push({ rule: 3, detail: `Answer tells the user to use: ${pushes.join(', ')}.` });
  }

  // Rule 5 — never show raw tool error text (v0.2.34: the y=x^x
  // failure pasted "Tool error: Web search ..." into the visible
  // answer twice). The repair strips the lines; the plain-words
  // failure (if any) is already in the answer.
  if (hasToolErrorText(answer)) {
    violations.push({ rule: 5, detail: 'Answer contains a raw "Tool error:" line.' });
  }

  // Rule 6 — never use an invented file path (v0.2.41, Scope C). The
  // 2026-12-01 MATHCOUNTS follow-up quoted the hallucinated
  // 'D:\ZEN\path\to\the\math\question\image.png' instead of
  // answering from the previous vision text. The repair strips those
  // sentences (cleanAnswerText, below); on a photo-reference turn
  // rule 11 fires too and the memory repair re-answers from the
  // previous vision text.
  const hasInventedPath = hasHallucinatedPath(answer);
  if (hasInventedPath) {
    violations.push({
      rule: 6,
      detail: 'Answer quotes an invented file path (contains "path/to") — the photo was already read; answer from the previous vision text instead.',
    });
  }

  // Rule 7 — never leak raw photo context / OCR text into the answer
  // (v0.2.41, Scope D). The "[Photo taken with the camera..." block
  // is model context; the user bubble shows only the photo. The
  // repair strips the whole block (cleanAnswerText, below).
  if (hasRawPhotoContext(answer)) {
    violations.push({
      rule: 7,
      detail: 'Answer leaks the raw photo context block / OCR dump into the visible answer.',
    });
  }

  // Rule 8 — bare math must be typeset (v0.2.41, Scope D). The repair
  // wraps it in $...$ (cleanAnswerText, below).
  if (hasBareMath(answer)) {
    violations.push({
      rule: 8,
      detail: 'Answer carries bare math (no $...$ delimiters) that would show raw instead of typeset.',
    });
  }

  // Rule 9 — never promise background work the app does not do
  // (v0.2.41, Scope D). The repair strips the sentence
  // (cleanAnswerText, below).
  if (hasFalseKeepTrying(answer)) {
    violations.push({
      rule: 9,
      detail: 'Answer promises "I will keep trying in the background" without naming any background work that is running.',
    });
  }

  // Rule 10 — reply in the language the user used (v0.2.41, Scope D).
  // Detection only: no deterministic repair exists (re-translating
  // needs a model call), so the violation is recorded in the trace
  // and the answer stands.
  if (hasLanguageMismatch(request, answer, input.planKind)) {
    violations.push({
      rule: 10,
      detail: 'Answer is in a different language than the request.',
    });
  }

  // Rule 11 — reuse what this chat already knows (v0.2.41, Scope D).
  // A photo-reference turn whose photo was read, answered as if the
  // photo was never seen (invented path, or "please upload it
  // again"); a request about a file created earlier in this chat,
  // answered as if no file exists. The repair (needsMemoryRepair)
  // re-answers from the stored context.
  let needsMemoryRepair = false;
  const photoReadText = (input.photoReadText ?? '').trim();
  if (input.photoReference && photoReadText && (hasInventedPath || hasPhotoAmnesia(answer))) {
    violations.push({
      rule: 11,
      detail: 'Answer acts as if the earlier photo was never read — the photo was already read; answer from what was read instead.',
    });
    needsMemoryRepair = true;
  }
  const earlierFiles = input.earlierCreatedFiles ?? [];
  if (refersToEarlierFile(request) && earlierFiles.length > 0 && hasFileAmnesia(answer)) {
    violations.push({
      rule: 11,
      detail: 'Answer acts as if the file created earlier in this chat was never created — it is saved in this chat already.',
    });
    needsMemoryRepair = true;
  }

  // Repairs. Deterministic I/O first (the main process runs these),
  // then text cleaning. Never on a deterministic answer: the
  // fetch/draw already ran and failed, so re-running it would only
  // fail again — the text repairs below are the whole repair there.
  const needsEmailFetch = !input.deterministic && wantsEmail && !input.emailContentFetched && !hasTool(EMAIL_TOOLS);
  const needsScheduleCreate =
    !input.deterministic && wantsSchedule && isMailScanRequest(request) && !input.scheduleCreated && !hasTool(SCHEDULE_TOOLS);
  let cleanedText: string | null = null;
  let needsPlainFallback = false;
  const textViolation = violations.some((v) => v.rule === 2 || v.rule === 3 || v.rule === 5 || v.rule === 6 || v.rule === 7 || v.rule === 8 || v.rule === 9);
  if (textViolation) {
    cleanedText = cleanAnswerText(answer);
    if (cleanedText === null) needsPlainFallback = true;
  }
  return { violations, needsEmailFetch, needsScheduleCreate, cleanedText, needsPlainFallback, needsMemoryRepair };
}

/** One-line summary of the violations, for the trace event. */
export function summarizeViolations(violations: SupervisorViolation[]): string {
  return violations.map((v) => `rule ${v.rule}: ${v.detail}`).join(' ');
}
