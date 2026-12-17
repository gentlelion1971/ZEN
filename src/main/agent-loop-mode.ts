// Direct LLM Agent Loop is the DEFAULT path (owner direction
// 2026-12-17 evening): the model creates the task and owns planning,
// tool choice, iteration and completion judgment. The semantic planner
// and its requiredEffects gate are demoted to fallback/rollback only and
// must never terminal-fail an LLM turn; deterministic host code guards
// only safety, permissions, evidence receipts and resource limits.
// Rule-based effect patching is explicitly not the fix.
//
// This is deliberately NOT a second flag competing with
// `stage4-direct-text`: that setting only opts other local hosts into the
// read-only specialist-proposal path for long current text. It does not
// bypass the mandatory Semantic Planner for ordinary turns, so it cannot
// serve as the Agent Loop migration flag. Direct entry is on by
// default; `ZEN_AGENT_LOOP=planner`/`off` (env, wins) or the
// `agent-loop` setting = `planner` forces the legacy planner fallback.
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
  if (flag === 'planner' || flag === 'off') return false;
  if (flag === 'direct') return true;
  const value = setting?.trim().toLowerCase();
  return value !== 'planner' && value !== 'off';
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
  // Structural bounds only. Prior attachments and an active previous
  // task are context the model reads and decides on, not reasons to
  // force the planner; a current image still needs the vision pipeline.
  return withinBounds(facts);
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
  // A current image needs the vision/OCR pipeline (planner fallback);
  // everything else is the model's task to create and run.
  if (uploads.some(e => e.attachment?.kind === 'image')) return;
  const plan = directLoopPlan(model);
  if (active) {
    // Continuation context is offered; the model decides whether this
    // turn continues, corrects or replaces the previous task.
    plan.contextScope = 'task';
    plan.continuation = true;
  }
  if (uploads.length === 1 && uploads[0].attachment?.kind === 'file'
      && uploads[0].attachment.storedPath && !uploads[0].attachment.createdFile) {
    return { ...plan, sourceMode: 'single', sourceRefs: [uploads[0].ref], effort: 'normal' };
  }
  return plan;
}

// The synthetic plan that lets the existing downstream pipeline run
// without a planner classification. kind `chat` is only a downstream
// container (tool filters special-case directLoop); intent `uncertain` avoids the question-only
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
  'Direct Agent Loop turn: you create the task yourself - decide the goal, '
  + 'plan, tool choice, iteration and completion from the request and recent '
  + 'history; no planner label constrains you. Answer ordinary questions '
  + 'directly. When the request needs an action or live information, discover '
  + 'and call the appropriate tools instead of describing what you would do; '
  + 'if no tool fits, create one (zen_create_tool) or a specialist '
  + '(zen_create_agent), then use it. Calendar/reminder requests use '
  + 'calendar_add/reminder_add directly, never a document unless a file was '
  + 'requested. Demo/try-all requests: demonstrate capabilities one by one '
  + 'with real tools and keep going across skills until done or honestly '
  + 'exhausted. Preserve exact user parameters and constraints. Never claim '
  + 'an action or result without a tool result in this turn; if a tool '
  + 'fails, try the next alternative, then say plainly what you tried.';

// Production composition: an existing directPlan always wins; otherwise
// the candidate plan is used intact, or undefined means planner fallback.
export function chooseDirectLoopPlan(
  directPlan: SemanticPlan | undefined, facts: DirectLoopFacts, model: string,
  registry: ContentRegistry, previous?: ActiveTask, continueRequestId?: string,
): SemanticPlan | undefined {
  if (directPlan) return directPlan;
  return directLoopCandidate(facts, model, registry, previous, continueRequestId);
}
