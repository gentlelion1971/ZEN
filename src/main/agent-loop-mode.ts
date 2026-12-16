// Stage 5 Lane A, migration step 1 (docs/UPSTREAM-INTEGRATION.md):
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
// path. Request classes that still require the mandatory planner in this
// step: project chats, remote/cloud turns, turns with current or prior
// attachments (document/photo execution), long source text over the bound
// below (translation/document specialist binding), a running or awaiting
// previous task, result-validator turns, and - because the synthetic
// direct plan is kind `chat` - desktop computer actions and image
// generation, whose tools stay planner-gated. Those classes keep the
// existing planner path unchanged.

import type { SemanticPlan } from './semantic-planner.js';

export const AGENT_LOOP_SETTING = 'agent-loop';
export const DIRECT_LOOP_MAX_TEXT = 4000;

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

export function directLoopEligible(facts: DirectLoopFacts): boolean {
  return facts.enabled
    && facts.sourceLocal
    && !facts.projectChat
    && !facts.remote
    && facts.localModel
    && !facts.hasCurrentAttachment
    && !facts.hasPriorAttachment
    && !facts.previousTaskActive
    && !facts.resultValidatorOn
    && facts.textLength > 0
    && facts.textLength <= DIRECT_LOOP_MAX_TEXT;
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
