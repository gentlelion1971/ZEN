// Plain-language translations for model download/pull failures.
// An ordinary user must never see a raw network error ("dial tcp
// 104.18.17.170:443: i/o timeout") dumped in the chat — OpenBuddy is the
// agent that takes care of downloads in the background, so it must say
// what happened in plain English and what it is doing about it. The raw
// error still goes to setup-log.txt for diagnosis, never to the user.
// All code, comments, log messages and docs in this project are English only.

export type DownloadErrorKind =
  | 'transient-network'
  | 'ollama-not-running'
  | 'not-found'
  | 'no-space'
  | 'unknown';

export interface PlainDownloadError {
  kind: DownloadErrorKind;
  /** True when trying again later could succeed. */
  retryable: boolean;
  /** Plain-English message for the user. Never contains URLs, IPs, or
   *  raw network error text. */
  message: string;
}

/** Classify a download/pull failure and translate it into plain English.
 *  `context` is 'background' when OpenBuddy is downloading on its own
 *  (it can promise to keep trying) and 'foreground' when the user
 *  explicitly clicked Download (it must ask them to try again instead). */
export function describeDownloadError(error: unknown, context: 'background' | 'foreground' = 'background'): PlainDownloadError {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const text = raw.toLowerCase();

  if (/no space|enospc|disk full|not enough (disk )?space/.test(text)) {
    return {
      kind: 'no-space',
      retryable: false,
      message:
        context === 'background'
          ? "There isn't enough disk space to download the model. Free some space and I'll try again automatically."
          : "There isn't enough disk space to download this model. Free some space and try downloading again.",
    };
  }
  if (/manifest not found|model .* not found|not found \(404\)|\(404\)/.test(text)) {
    return {
      kind: 'not-found',
      retryable: false,
      message:
        context === 'background'
          ? "That model isn't available to download right now. I'll check again later."
          : "That model isn't available to download right now.",
    };
  }
  if (/econnrefused|connection refused/.test(text)) {
    return {
      kind: 'ollama-not-running',
      retryable: true,
      message:
        context === 'background'
          ? "Ollama isn't running yet, so I can't download the model. I'll try again once it starts."
          : "Ollama isn't running, so the model can't be downloaded right now. Start Ollama and try downloading again.",
    };
  }
  if (
    /dial tcp|i\/o timeout|timed out|etimedout|econnreset|connection reset|socket hang up|network error|fetch failed|failed to fetch|econnaborted|eai_again|getaddrinfo/.test(
      text,
    )
  ) {
    return {
      kind: 'transient-network',
      retryable: true,
      message:
        context === 'background'
          ? "I couldn't reach the model download server — the connection dropped. I'll keep trying in the background."
          : 'The download was interrupted — I couldn\'t reach the model download server. Check your internet connection and try downloading again.',
    };
  }
  return {
    kind: 'unknown',
    retryable: true,
    message:
      context === 'background'
        ? "The model download hit a problem. I'll keep trying in the background."
        : 'The model download failed. Try downloading again.',
  };
}

/** True when the failure is the kind that can succeed on a later try. */
export function isRetryableDownloadError(error: unknown): boolean {
  return describeDownloadError(error).retryable;
}
