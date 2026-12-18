// Bounded application shutdown coordination.
//
// Every owned subsystem registers one named step. Steps run in parallel
// (they are independent owners: browser, sidecars, MCP, scheduler, remote
// server, channels, resource leases), each step's outcome is recorded by
// name, and the whole drain has a hard deadline. A hung adapter must never
// leave the Electron main/renderer/GPU/utility process family alive after
// the user asked ZEN to quit: at the deadline the caller proceeds with quit
// and logs exactly which steps did not settle. User-owned external
// services (Ollama above all) are never shutdown steps.

export interface ShutdownStep {
  name: string;
  run: () => Promise<unknown> | unknown;
}

export interface ShutdownReport {
  /** Steps that settled successfully before the deadline. */
  completed: string[];
  /** Steps that rejected before the deadline. */
  failed: string[];
  /** Steps still pending at the deadline. */
  timedOut: string[];
  durationMs: number;
}

export const SHUTDOWN_DEADLINE_MS = 10_000;

export async function runShutdownSteps(
  steps: ShutdownStep[],
  deadlineMs: number = SHUTDOWN_DEADLINE_MS,
  now: () => number = Date.now,
): Promise<ShutdownReport> {
  const started = now();
  const state = new Map<string, 'pending' | 'completed' | 'failed'>();
  const running = steps.map((step) => {
    state.set(step.name, 'pending');
    return Promise.resolve()
      .then(step.run)
      .then(
        () => state.set(step.name, 'completed'),
        () => state.set(step.name, 'failed'),
      );
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    // No unref: the deadline must fire even when a hung step holds no
    // event-loop handle (otherwise the drain promise never settles).
    timer = setTimeout(resolve, Math.max(0, deadlineMs));
  });
  await Promise.race([Promise.all(running), deadline]);
  if (timer) clearTimeout(timer);
  const by = (wanted: string) =>
    steps.filter((s) => state.get(s.name) === wanted).map((s) => s.name);
  return {
    completed: by('completed'),
    failed: by('failed'),
    timedOut: by('pending'),
    durationMs: now() - started,
  };
}

export function describeShutdownReport(report: ShutdownReport): string {
  const parts = [`${report.completed.length} step(s) completed in ${report.durationMs} ms`];
  if (report.failed.length) parts.push(`failed: ${report.failed.join(', ')}`);
  if (report.timedOut.length)
    parts.push(`did not settle before the shutdown deadline: ${report.timedOut.join(', ')}`);
  return `Shutdown: ${parts.join('; ')}.`;
}
