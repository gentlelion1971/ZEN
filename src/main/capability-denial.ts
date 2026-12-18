// Inability-claim invariant (owner direction 2026-12-18, after "can
// you draw a cat" was answered "limited to charts", tools 0, while
// image_generate exists): search/use/create before "cannot" was
// already the general design, but narrowing shortcuts bypassed it -
// the direct-answer path accepted a zero-tool finish, the lazy
// catalog had not loaded the matching tool, the drawing specialist
// description led with charts, and finish guards covered only demo /
// shopping / false-completion. The fix is a general invariant, not a
// per-capability patch and not keyword rules:
//
//   An inability claim may finish a turn only with evidence:
//   a capability-search receipt AND (an attempted tool, an
//   alternative route, a created tool/agent, or an escalation with
//   what was tried). Otherwise the draft goes back to the model to
//   ping-pong: search -> use -> alternative -> create -> escalate.
//
// Whether a draft IS an inability claim is judged by the model
// itself (structured self-check): the LLM owns semantics, the host
// owns the evidence invariant. Tiered verification for PC resources:
// the host spends the judge inference only when the draft carries
// inability vocabulary (mayClaimInability is a resource gate for
// WHEN to verify, never the semantic decision - the judge can still
// clear a draft, and ordinary answers keep one warm inference).
export interface Receipt { name: string; ok: boolean; summary: string }

export interface InabilityEvidence {
  /** zen_search_capabilities ran this turn (receipt, not a claim). */
  searchedCapabilities: boolean;
  /** Real tool receipts this turn (attempted routes). */
  receipts: Receipt[];
  /** zen_create_tool / zen_create_agent attempted this turn. */
  createdCapability: boolean;
  /** Delegated to a specialist / escalated with a tried-list. */
  escalated: boolean;
}

export interface InabilityJudgment {
  inabilityClaim: boolean;
  safetyRefusal: boolean;
}

/** Pure invariant: given the model's own judgment that the draft
 *  claims inability, is the evidence sufficient to accept it? */
export function inabilityEvidenceProblem(
  judgment: InabilityJudgment,
  evidence: InabilityEvidence,
): string | null {
  if (!judgment.inabilityClaim || judgment.safetyRefusal) return null;
  if (evidence.receipts.some((r) => r.ok)) return null;
  const attempted = evidence.receipts.length > 0;
  if (evidence.searchedCapabilities && (attempted || evidence.createdCapability || evidence.escalated)) {
    return null;
  }
  const missing = [
    evidence.searchedCapabilities ? null : 'no capability-search receipt',
    attempted || evidence.createdCapability || evidence.escalated
      ? null : 'no attempted/alternative/created/escalated route',
  ].filter(Boolean).join(' and ');
  return `the draft claims inability with ${missing}; ` +
    'search/use/create/escalate evidence is required before "cannot" in every domain';
}

/** Resource gate only: does this draft carry inability vocabulary
 *  worth spending a judge inference on? Broad EN/ZH lexicon; the
 *  LLM judge makes the actual semantic call. */
export function mayClaimInability(draft: string): boolean {
  return /\b(cannot|can'?t|couldn'?t|unable|not able|no (?:capability|ability|access|tool)|lack(?:s|ing)? (?:the )?(?:capability|ability|access)|limited to|don'?t have (?:the )?(?:capability|ability|access|tool)|not (?:supported|available|possible)|impossible for me|beyond my (?:capabilities|ability))\b/i.test(draft)
    || /\u65e0\u6cd5|\u4e0d\u80fd|\u6ca1\u6709(?:\u8fd9\u4e2a)?(?:\u80fd\u529b|\u529f\u80fd|\u5de5\u5177|\u6743\u9650)|\u505a\u4e0d\u5230|\u4e0d\u652f\u6301|\u529b\u6240\u4e0d\u53ca/.test(draft);
}

export const INABILITY_JUDGE_SYSTEM =
  'You are a finish-line checker inside ZEN. Given the user request and a draft reply, ' +
  'decide whether the draft claims ZEN/the assistant cannot, is unable to, or lacks the ' +
  'capability to do what was asked (including offering only a lesser substitute because ' +
  'of a claimed limitation), and whether it is instead a safety/policy refusal. ' +
  'Answer with ONLY one JSON object: {"inabilityClaim":true|false,"safetyRefusal":true|false}. ' +
  'A completed result, a clarifying question, or a plain factual answer is not an inability claim.';

export function inabilityJudgePrompt(request: string, draft: string): string {
  return `User request:\n${request.slice(0, 1000)}\n\nDraft reply:\n${draft.slice(0, 2000)}`;
}

/** Tolerant parse of the judge reply; null when unusable (the caller
 *  then accepts the draft - the checker must never terminal-fail). */
export function parseInabilityJudgment(text: string): InabilityJudgment | null {
  const match = text.match(/\{[^{}]*"inabilityClaim"\s*:\s*(true|false)[^{}]*\}/);
  if (!match) return null;
  return {
    inabilityClaim: match[1] === 'true',
    safetyRefusal: /"safetyRefusal"\s*:\s*true/.test(match[0]),
  };
}

export const CAPABILITY_DENIAL_GUIDANCE =
  'Do not claim you cannot do this before checking what ZEN can do. Continue now, in order: ' +
  '(1) search the capability registry with zen_search_capabilities using the user\'s own words ' +
  '(matches auto-load), then call the best matching real tool with concrete arguments; ' +
  '(2) or delegate to the fitting specialist and continue with its tools; ' +
  '(3) if a tool fails or no capability matches, try an alternative route, then create the ' +
  'tool yourself with zen_create_tool or a specialist with zen_create_agent and use it in ' +
  'this same turn; ' +
  '(4) only if a tool receipt shows setup/a model download is genuinely missing, report that ' +
  'plainly with its size/purpose and the approval step, naming everything tried - never ' +
  'invent a limitation, and never offer a lesser substitute as if the capability did not exist.';
