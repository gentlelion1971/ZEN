// Adapted from DeepSeek Harness ReactLoopAgent.turn (MIT, copyright 2026 DeepSeek).
// bb6cdc38265d7e445b9ae6e18ff025cc918a9b87 packages/core/agent-loop/src/agent.ts
// One serialized ZEN turn. Replace Cordis session/inbox with typed callbacks.
// No queued re-entry or replay of tool calls after interruption.
export type Step<T> = {kind:'continue'} | {kind:'completed'; value:T};
type Event = 'turn/start'|'step/start'|'step/end'|'turn/end';
export async function runTurn<T>(options: {
  signal?: AbortSignal;
  limit: number;
  step: (number: number) => Promise<Step<T>>;
  record?: (event:Event, number:number, reason?:string)=>void;
  exhausted: T;
}): Promise<T> {
  const {signal,record} = options;
  signal?.throwIfAborted();
  let step = 0;
  let reason = 'error';
  record?.('turn/start',step);
  try {
    while (step < options.limit) {
      signal?.throwIfAborted();
      step++;
      record?.('step/start',step);
      let result: Step<T>;
      try {
        result = await options.step(step);
      } finally {
        record?.('step/end',step);
      }
      signal?.throwIfAborted();
      if (result.kind === 'completed') {
        reason = 'completed';
        return result.value;
      }
    }
    reason = 'step-limit';
    return options.exhausted;
  } finally {
    record?.('turn/end', step, signal?.aborted ? 'aborted' : reason);
  }
}
