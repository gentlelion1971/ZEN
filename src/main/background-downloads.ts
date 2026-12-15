// Background model downloads with automatic retry.
//
// Product principle: ZEN is the agent that takes care of downloads
// in the background. An ordinary user must never need a command line and
// must never see a raw technical error. So a model that is not installed
// yet (the camera's vision model is the first one) is downloaded
// automatically when the app starts, with progress, automatic retry with
// backoff on transient network errors, and state saved to disk so a
// restart resumes instead of starting over. The download never blocks
// app startup or the chat — it runs detached, and the UI only ever shows
// plain-language status.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from './data-dir.js';
import { describeDownloadError } from './download-errors.js';
import { logSetup } from './setup.js';

/** Delays between retries of a failed background download: 30s, 2 min,
 *  5 min. After the third failure the download is reported as failed,
 *  but the background loop keeps trying every 15 minutes. */
export const BACKGROUND_RETRY_DELAYS_MS = [30_000, 120_000, 300_000] as const;
/** Delay between further attempts once the first three retries are used up. */
export const BACKGROUND_RETRY_LATER_MS = 15 * 60_000;

/** Delay before attempt N (1-based). Falls back to the 15-minute cadence
 *  once the scheduled retries are used up. Pure function, unit-tested. */
export function retryDelayMs(attempt: number): number {
  if (attempt >= 1 && attempt <= BACKGROUND_RETRY_DELAYS_MS.length) {
    return BACKGROUND_RETRY_DELAYS_MS[attempt - 1];
  }
  return BACKGROUND_RETRY_LATER_MS;
}

export type BackgroundDownloadState = 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';

export interface BackgroundDownloadStatus {
  model: string;
  state: BackgroundDownloadState;
  /** 0..1 while a pull reports progress, otherwise null. */
  progress: number | null;
  /** Attempts so far (1-based). */
  attempt: number;
  /** Epoch ms of the next scheduled retry, or null. */
  nextRetryAt: number | null;
  /** Plain-language status for the UI. Never a raw error. */
  message: string;
}

export interface BackgroundDownloadDeps {
  checkInstalled: () => Promise<boolean>;
  pull: (model: string, onProgress: (p: { stage: string; detail: string; progress: number | null }) => void) => Promise<void>;
  /** Test seam: defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Test seam: defaults to Date.now. */
  now?: () => number;
  /** Test seam: defaults to reading/writing the state file on disk. */
  loadState?: () => BackgroundDownloadStatus | null;
  saveState?: (status: BackgroundDownloadStatus) => void;
  /** Called on every status change, with the previous state. */
  emit?: (status: BackgroundDownloadStatus, prevState: BackgroundDownloadState) => void;
  /** Test seam: stop after this many attempts (production: unlimited). */
  maxAttempts?: number;
}

export function backgroundDownloadStatePath(): string {
  return path.join(resolveDataDir(), 'background-downloads.json');
}

function defaultLoadState(model: string): BackgroundDownloadStatus | null {
  try {
    const file = backgroundDownloadStatePath();
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<BackgroundDownloadStatus>;
    if (parsed.model !== model || typeof parsed.attempt !== 'number') return null;
    return {
      model,
      state: parsed.state === 'ready' ? 'ready' : parsed.state === 'failed' ? 'failed' : 'idle',
      progress: null,
      attempt: parsed.attempt,
      nextRetryAt: null,
      message: '',
    };
  } catch {
    return null;
  }
}

function defaultSaveState(status: BackgroundDownloadStatus): void {
  try {
    const file = backgroundDownloadStatePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(status, null, 2)}\n`);
  } catch {
    // Diagnostics must never break a download.
  }
}

/** Plain-language message for the camera when the vision model is not
 *  ready yet, from the background download status. Pure function,
 *  unit-tested. Never contains a raw error, URL or IP. */
export function visionNotReadyMessage(status: BackgroundDownloadStatus | null): string {
  if (status?.state === 'downloading' && status.progress !== null) {
    return `The camera model is still downloading in the background (${Math.round(status.progress * 100)}%). You can keep chatting — I'll let you know when it's ready, then you can take the photo again.`;
  }
  if (status?.state === 'downloading' || status?.state === 'waiting-retry') {
    return "The camera model is still downloading in the background. You can keep chatting — I'll let you know when it's ready, then you can take the photo again.";
  }
  if (status?.state === 'failed') {
    return "I couldn't reach the model download server, so the camera isn't ready yet. Please check your internet connection — I'll keep trying in the background, and I'll let you know when it's ready.";
  }
  return "The camera model is still downloading in the background. You can keep chatting — I'll let you know when it's ready, then you can take the photo again.";
}

/** One background model download, with retry and persisted state. */
export class BackgroundDownloadManager {
  private _status: BackgroundDownloadStatus;
  private running = false;
  private stopped = false;

  constructor(
    private readonly model: string,
    private readonly deps: BackgroundDownloadDeps,
  ) {
    const persisted = (deps.loadState ?? (() => defaultLoadState(model)))();
    this._status = persisted ?? {
      model,
      state: 'idle',
      progress: null,
      attempt: 0,
      nextRetryAt: null,
      message: '',
    };
    // A previous run that ended mid-download resumes from scratch on the
    // attempt count, but never pretends the model is ready.
    if (this._status.state === 'ready') this._status.progress = 1;
    else this._status.progress = null;
  }

  get status(): BackgroundDownloadStatus {
    return { ...this._status };
  }

  /** Start the background download if it is not already running or done.
   *  Safe to call on every app start and on every Camera click. */
  ensureStarted(): void {
    if (this.running || this._status.state === 'ready') return;
    this.running = true;
    void this.run().finally(() => {
      this.running = false;
    });
  }

  /** Wait only for a capability already requested by the user. Concurrent
   * callers share the pull. A timeout leaves background recovery intact. */
  async readyOnDemand(timeoutMs:number):Promise<boolean>{
    if(this.stopped)return false;
    if(await this.recheck())return true;
    this.ensureStarted();
    const deadline=Date.now()+timeoutMs;
    while(!this.stopped && this.running && Date.now()<deadline){
      if(this._status.state==='ready')return true;
      if(this._status.state==='failed'||this._status.state==='waiting-retry')break;
      await new Promise(resolve=>setTimeout(resolve,Math.min(500,deadline-Date.now())));
    }
    return !this.stopped && this._status.state==='ready';
  }

  /** Best-effort stop (app quit). A later start resumes from disk. */
  stop(): void {
    this.stopped = true;
  }

  /** Re-verify the persisted state against the REAL files right now
   *  (v0.2.34) and correct it: the 'ready' verdict comes from the
   *  files on disk, never from a stale state file.
   *  - Files ready but state is not 'ready' (a previous run ended
   *    mid-download, or the state file says 'downloading' after a
   *    data-dir move): flip to 'ready' (persisted + emitted), so the
   *    next draw does not wait on a download that already finished.
   *  - Files NOT ready but state is 'ready' (files deleted, or the
   *    data dir moved and the state file came along without them):
   *    back to 'idle', so the download starts again instead of the
   *    app trusting a stale 'ready' forever.
   *  Safe to call while run() is sleeping between retries — the loop
   *  re-checks on its next iteration and the transitions are
   *  idempotent. Returns the real verdict. */
  async recheck(): Promise<boolean> {
    let installed = false;
    try {
      installed = await this.deps.checkInstalled();
    } catch {
      installed = false;
    }
    if (installed) {
      if (this._status.state !== 'ready') {
        this.setStatus({ state: 'ready', progress: 1, nextRetryAt: null, message: `The ${this.model} model is ready.` });
        logSetup(`Background download re-checked: ${this.model} is ready (stale state corrected).`);
      }
      return true;
    }
    if (this._status.state === 'ready') {
      this.setStatus({ state: 'idle', progress: null, nextRetryAt: null, message: '' });
      logSetup(`Background download re-checked: ${this.model} is no longer installed (stale 'ready' corrected).`);
    }
    return false;
  }

  private setStatus(patch: Partial<BackgroundDownloadStatus>): void {
    const prev = this._status.state;
    this._status = { ...this._status, ...patch };
    try {
      (this.deps.saveState ?? defaultSaveState)(this._status);
    } catch {
      // Diagnostics must never break a download.
    }
    this.deps.emit?.({ ...this._status }, prev);
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      let installed = false;
      try {
        installed = await this.deps.checkInstalled();
      } catch {
        installed = false;
      }
      if (installed) {
        this.setStatus({ state: 'ready', progress: 1, nextRetryAt: null, message: `The ${this.model} model is ready.` });
        logSetup(`Background download ready: ${this.model}.`);
        return;
      }
      const attempt = this._status.attempt + 1;
      if (this.deps.maxAttempts !== undefined && attempt > this.deps.maxAttempts) {
        this.setStatus({ state: 'failed', progress: null, nextRetryAt: null });
        return;
      }
      this.setStatus({
        state: 'downloading',
        attempt,
        progress: null,
        nextRetryAt: null,
        message: `Downloading the ${this.model} model in the background…`,
      });
      try {
        await this.deps.pull(this.model, (p) => {
          this.setStatus({
            progress: p.progress ?? null,
            message:
              p.progress !== null && p.progress !== undefined
                ? `Downloading the ${this.model} model in the background — ${Math.round(p.progress * 100)}%.`
                : `Downloading the ${this.model} model in the background…`,
          });
        });
        // Pulls can report success without the model actually being there
        // (or the model may have been removed since) — verify before
        // calling it ready.
        if (await this.deps.checkInstalled()) {
          this.setStatus({ state: 'ready', progress: 1, nextRetryAt: null, message: `The ${this.model} model is ready.` });
          logSetup(`Background download ready: ${this.model}.`);
          return;
        }
        throw new Error(`Model ${this.model} was not found after pulling.`);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e ?? '');
        logSetup(`Background download of ${this.model} failed (attempt ${attempt}): ${raw}`);
        const plain = describeDownloadError(e);
        const delay = retryDelayMs(attempt);
        const nextRetryAt = (this.deps.now ?? Date.now)() + delay;
        if (!plain.retryable) {
          this.setStatus({
            state: 'failed',
            progress: null,
            nextRetryAt,
            message: `${plain.message} I'll check again later.`,
          });
        } else if (attempt >= BACKGROUND_RETRY_DELAYS_MS.length) {
          this.setStatus({
            state: 'failed',
            progress: null,
            nextRetryAt,
            message: plain.message,
          });
        } else {
          const inSeconds = Math.round(delay / 1000);
          const when = inSeconds >= 60 ? `in ${Math.round(inSeconds / 60)} minutes` : `in ${inSeconds} seconds`;
          this.setStatus({
            state: 'waiting-retry',
            progress: null,
            nextRetryAt,
            message: `${plain.message} Trying again ${when}.`,
          });
        }
        await (this.deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(delay);
      }
    }
  }
}
