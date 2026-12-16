import { AsyncLocalStorage } from 'node:async_hooks';
import type { ChildProcess } from 'node:child_process';

// Scope cancellation to the executing lease, including legacy callers
// that omit the optional provider signal. Expire inherited timer contexts.
const leases = new AsyncLocalStorage<{signal: AbortSignal; active: boolean}>();

export async function runInProviderScope<T>(signal: AbortSignal, execute: () => T | Promise<T>): Promise<T> {
  const lease = {signal, active: true};
  try { return await leases.run(lease, execute); }
  finally { lease.active = false; }
}

// A signal or successful kill request is not evidence of termination.
// The caller must register this while the owned child is still tracked.
export function terminateOwnedChild(child: ChildProcess): Promise<void> {
  // The exact child may already have closed before ownership is handed
  // here; its close event will not fire again, so do not wait for it.
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    const closed = () => { clearTimeout(escalate); resolve(); };
    child.once('close', closed);
    const escalate = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* Retain ownership until close. */ }
    }, 5000);
    escalate.unref();
    try { child.kill(); } catch { /* Retain ownership until close. */ }
  });
}

// Cancellation waits for provider cleanup, including during startup.
// Do not race the operation against an abort promise and release early.
export async function withProviderCancellation<T>(
  signal: AbortSignal | undefined, stop: () => Promise<void>, run: () => Promise<T>,
): Promise<T> {
  const lease = leases.getStore();
  if (lease && !lease.active) throw Error('Provider lease expired');
  if (lease) signal = signal ? AbortSignal.any([signal, lease.signal]) : lease.signal;
  signal?.throwIfAborted();
  let cleanup: Promise<void> | undefined;
  // Capture a synchronous stop() failure as a rejected cleanup instead of
  // throwing out of the abort event and releasing the lease early.
  const abort = () => {
    if (!cleanup) { cleanup = Promise.resolve().then(stop); cleanup.catch(() => {}); }
  };
  signal?.addEventListener('abort', abort, { once: true });
  let result: T;
  try {
    result = await run();
  } catch (error) {
    signal?.removeEventListener('abort', abort);
    // Cleanup must settle before the lease is released, but its failure
    // must not mask the operation/abort error already being reported.
    if (cleanup) await cleanup.catch(() => {});
    throw error;
  }
  signal?.removeEventListener('abort', abort);
  if (cleanup) await cleanup.catch(() => {});
  signal?.throwIfAborted();
  return result;
}
