import type { ChildProcess } from 'node:child_process';

// A signal or successful kill request is not evidence of termination.
// The caller must register this while the owned child is still tracked.
export function terminateOwnedChild(child: ChildProcess): Promise<void> {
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
  signal?.throwIfAborted();
  let cleanup: Promise<void> | undefined;
  const abort = () => { cleanup ??= stop(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const result = await run();
    signal?.throwIfAborted();
    return result;
  } finally {
    signal?.removeEventListener('abort', abort);
    if (cleanup) await cleanup;
    signal?.throwIfAborted();
  }
}
