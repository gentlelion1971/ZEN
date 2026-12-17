// Unified task lifecycle (Stage 6). State comes only from authoritative
// runtime facts: execution receipts, tool outcomes, pending permission
// prompts, cancellation, and host-classified clarifying-question outcomes.
// Never derive it from elapsed time, model text, or UI animation.

export type TaskState =
  | 'running'
  | 'waiting-answer'
  | 'waiting-permission'
  | 'done'
  | 'blocked'
  | 'cancelled'
  | 'failed';

export const TASK_STATE_LABELS: Record<TaskState, string> = {
  running: 'Running',
  'waiting-answer': 'Waiting for your answer',
  'waiting-permission': 'Waiting for your permission',
  done: 'Done — awaiting your next instruction',
  blocked: 'Blocked',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

export interface TaskStateFacts {
  outcome: 'running' | 'done' | 'stopped' | 'error';
  pendingPermission?: boolean;
  awaitingAnswer?: boolean;
  blocked?: boolean;
  toolErrors?: Array<string | undefined>;
}

/** Access challenges are tool-outcome facts recorded on the trace, not
 *  guesses from the assistant's prose. */
export function isBlockedToolError(error: string | undefined): boolean {
  return !!error && /captcha|access challenge|login wall|sign[- ]in required|multi-factor|\bmfa\b|bot check|verify you are human/i.test(error);
}

export function deriveTaskState(facts: TaskStateFacts): TaskState {
  if (facts.outcome === 'stopped') return 'cancelled';
  if (facts.outcome === 'error') {
    return facts.blocked || facts.toolErrors?.some(isBlockedToolError) ? 'blocked' : 'failed';
  }
  if (facts.outcome === 'done') return facts.awaitingAnswer ? 'waiting-answer' : 'done';
  if (facts.pendingPermission) return 'waiting-permission';
  if (facts.blocked) return 'blocked';
  return 'running';
}

export function isTaskState(value: unknown): value is TaskState {
  return typeof value === 'string' && value in TASK_STATE_LABELS;
}
