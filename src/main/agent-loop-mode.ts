// Stage 6 Lane A, bounded direct entry (docs/UPSTREAM-INTEGRATION.md):
// flag-first direct Agent Loop entry. Default OFF; default behavior is
// unchanged until shadow-compare and real-model evidence justify a flip.
//
// This is deliberately NOT a second flag competing with
// `stage4-direct-text`: that setting only opts other local hosts into the
// read-only specialist-proposal path for long current text. It does not
// bypass the mandatory Semantic Planner for ordinary turns, so it cannot
// serve as the Agent Loop migration flag. `ZEN_AGENT_LOOP=direct` (env,
// wins) or the `agent-loop` setting = `direct` enables direct entry;
// `ZEN_AGENT_LOOP=planner` forces the legacy path back (rollback).
//
// Eligibility is structural only - never keyword intent routing. The
// model itself decides to answer directly or discover tools; deterministic
// validation stays at the tool dispatch boundary (identity, arguments,
// origin/path, permissions, current intent), exactly as on the planner
// path.
// Boolean-only callers cannot prove source or task identity. Use
// directLoopCandidate with the same turn's registry for richer requests.

import type { ActiveTask, ContentRegistry } from './content-registry.js';
import type { SemanticPlan } from './semantic-planner.js';

export const AGENT_LOOP_SETTING = 'agent-loop';
export const DIRECT_LOOP_MAX_TEXT = 6000;

export function agentLoopDirectEnabled(
  env: Record<string, string | undefined>,
  setting: string | undefined,
): boolean {
  const flag = env.ZEN_AGENT_LOOP?.trim().toLowerCase();
  if (flag === 'direct') return true;
  if (flag === 'planner' || flag === 'off') return false;
  return setting?.trim().toLowerCase() === 'direct';
}

export interface DirectLoopFacts {
  enabled: boolean;
  sourceLocal: boolean;
  projectChat: boolean;
  remote: boolean;
  localModel: boolean;
  hasCurrentAttachment: boolean;
  hasPriorAttachment: boolean;
  previousTaskActive: boolean;
  resultValidatorOn: boolean;
  textLength: number;
}

function withinBounds(facts: DirectLoopFacts): boolean {
  return facts.enabled
    && facts.sourceLocal
    && !facts.projectChat
    && !facts.remote
    && facts.localModel
    && Number.isSafeInteger(facts.textLength)
    && !facts.resultValidatorOn
    && facts.textLength > 0
    && facts.textLength <= DIRECT_LOOP_MAX_TEXT;
}

export function directLoopEligible(facts: DirectLoopFacts): boolean {
  return withinBounds(facts) && !facts.hasCurrentAttachment
    && !facts.hasPriorAttachment && !facts.previousTaskActive;
}

// The caller uses the returned plan as-is or falls back to the planner.
// A continuation must be explicitly selected by the model or UI. Never
// infer it from words, filenames, a recent upload or an unfinished task.
export function directLoopCandidate(
  facts: DirectLoopFacts, model: string, registry: ContentRegistry,
  previous?: ActiveTask, continueRequestId?: string,
): SemanticPlan | undefined {
  if (!withinBounds(facts)) return;
  const { current, entries, offered } = registry;
  if (!current?.current || current.role !== 'user' || current.type !== 'text'
      || current.text?.length !== facts.textLength || !current.text.trim()
      || !offered.includes(current) || !entries.includes(current)
      || new Set(entries.map(e => e.id)).size !== entries.length
      || new Set(entries.map(e => e.ref)).size !== entries.length) return;

  const files = entries.filter(e => e.type === 'attachment');
  const uploads = files.filter(e => e.current);
  const active = previous?.status === 'running' || previous?.status === 'stopped';
  if (facts.hasCurrentAttachment !== !!uploads.length
      || facts.hasPriorAttachment !== files.some(e => !e.current)
      || facts.previousTaskActive !== active) return;

  const plan = directLoopPlan(model);
  if (active) {
    if (!continueRequestId || previous.kind !== 'chat' || previous.awaitingPhotoLanguage
        || previous.requestIds.at(-1) !== continueRequestId || uploads.length
        || !entries.some(e => !e.current && e.type === 'text' && e.role === 'user'
          && e.messageId === continueRequestId)) return;
    plan.contextScope = 'task';
    plan.continuation = true;
    if (!previous.sourceIds.length) return files.length ? undefined : plan;
    if (previous.sourceIds.length !== 1) return;
  } else if (continueRequestId !== undefined) return;
  if (!files.length) return active ? undefined : plan;

  // Only one user document, bound by its storage identity. Images,
  // ambiguous uploads and unselected historical files need the planner.
  const file = active ? files.find(e => e.id === previous.sourceIds[0])
    : uploads.length === 1 ? uploads[0] : undefined;
  if (!file || !offered.includes(file) || file.role !== 'user'
      || !file.attachment?.storedPath || file.attachment.createdFile
      || file.attachment.kind !== 'file'
      || file.id !== 'attachment:' + file.messageId + ':' + file.attachment.storedPath) return;
  return { ...plan, sourceMode: 'single', sourceRefs: [file.ref], effort: 'normal' };
}

// The synthetic plan that lets the existing downstream pipeline run
// without a planner classification. kind `chat` keeps desktop/image
// tools planner-gated; intent `uncertain` avoids the question-only
// follow-up paths that would strip tools; contextScope `recent` keeps
// the bounded same-chat history so multi-turn constraints survive.
export function directLoopPlan(model: string): SemanticPlan {
  return {
    kind: 'chat',
    intent: 'uncertain',
    effort: 'small',
    contextScope: 'recent',
    plannerModel: model,
  };
}

export const DIRECT_LOOP_GUIDANCE =
  'Direct Agent Loop turn: answer ordinary questions directly in one response. '
  + 'When the request needs an action or live information, discover and call the '
  + 'appropriate tools instead of describing what you would do. Preserve exact '
  + 'user-provided parameters and constraints from recent messages. Never claim '
  + 'an action, search, or result happened without a tool result in this turn; '
  + 'if a tool fails, say so plainly and what happens next.';

// Production composition: an existing directPlan always wins; otherwise
// the candidate plan is used intact, or undefined means planner fallback.
export function chooseDirectLoopPlan(
  directPlan: SemanticPlan | undefined, facts: DirectLoopFacts, model: string,
  registry: ContentRegistry, previous?: ActiveTask, continueRequestId?: string,
): SemanticPlan | undefined {
  if (directPlan) return directPlan;
  return directLoopCandidate(facts, model, registry, previous, continueRequestId);
}
