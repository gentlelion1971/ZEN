// Ollama registry fallback: what to do when a model pull cannot reach
// Ollama's default registry.
//
// Observed 2026-11-29: the user's PC could not establish a TCP connection
// to registry.ollama.ai at all — five background retries of qwen2.5vl:3b
// over ~25 minutes all failed with `dial tcp 104.18.16.170 /
// 104.18.17.170:443: i/o timeout`. But pulling the same model as
// `registry.ollama.com/library/qwen2.5vl:3b` worked. The .com registry
// host is reachable where the .ai host is not (same model, same blobs —
// blobs are content-addressed, so a retry reuses anything already
// downloaded instead of starting over).
//
// So when a pull fails with a retryable NETWORK error, the pull is
// retried once against registry.ollama.com. The model then installs under
// the full registry.ollama.com/library/... name — callers must resolve it
// from /api/tags by its exact installed tag (see vision-models.ts), never
// assume the short name.
//
// This module is pure (no I/O, no Electron) so it is unit-tested directly.
// All code, comments, log messages and docs in this project are English only.

import { describeDownloadError } from './download-errors.js';

/** Alternate Ollama registry host, tried when the default registry
 *  (registry.ollama.ai) is unreachable from this machine. */
export const ALTERNATE_OLLAMA_REGISTRY = 'registry.ollama.com';

/** Full registry-qualified name for a short model tag, or null when the
 *  name already carries a registry host or a namespace (a name the user
 *  typed in full is never rewritten). Pure function, unit-tested. */
export function alternateRegistryTag(model: string): string | null {
  const clean = model.trim();
  if (!clean || clean.includes('/')) return null;
  return `${ALTERNATE_OLLAMA_REGISTRY}/library/${clean}`;
}

/** True when a failed pull is worth retrying against the alternate
 *  registry: a network failure reaching the default registry. A 404
 *  (the model does not exist) or a full disk would fail on the other host
 *  too, and "Ollama is not running" is local (127.0.0.1), not the
 *  registry — neither is helped by switching hosts. Pure function,
 *  unit-tested. */
export function shouldTryAlternateRegistry(error: unknown): boolean {
  return describeDownloadError(error).kind === 'transient-network';
}

/** True when an Ollama /api/tags name list contains the model — under its
 *  short name, or under a full registry-qualified name. A pull of
 *  registry.ollama.com/library/qwen2.5vl:3b installs it as exactly that,
 *  not as qwen2.5vl:3b, so the comparison ignores any registry host /
 *  namespace prefix and looks at the last path segment. A bare name
 *  (no tag) matches any tag of that family. Pure function, unit-tested. */
export function isInstalledModelTag(models: string[], tag: string): boolean {
  return findInstalledTagName(models, tag) !== null;
}

/** Exact installed tag for a model, from an Ollama /api/tags name list —
 *  the full registry-qualified name when that is how it was installed,
 *  otherwise the short name. Returns null when not installed. Pure
 *  function, unit-tested. */
export function findInstalledTagName(models: string[], tag: string): string | null {
  const want = tag.trim();
  if (!want) return null;
  const wantLast = want.split('/').pop() ?? want;
  for (const installed of models) {
    const last = installed.split('/').pop() ?? installed;
    if (last === wantLast || last.startsWith(`${wantLast}:`) || wantLast.startsWith(`${last}:`)) {
      return installed;
    }
  }
  return null;
}
