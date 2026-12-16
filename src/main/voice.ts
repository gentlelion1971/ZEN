// Voice sidecar manager: spawns the Python sidecar (frozen exe or embeddable
// Python) and speaks the newline-delimited JSON protocol over stdio.
// Requests are sequential: one request at a time, one response line each.
// All code, comments, log messages and docs in this project are English only.

import { spawn, type ChildProcessWithoutNullStreams } from './background-process.js';
import { terminateOwnedChild, withProviderCancellation } from './resource-provider.js';
import { createBoundedLineFramer } from './vendor/openclaw/bounded-line-framer.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {resolveDataDir} from './data-dir.js';
import { sidecarEntryPoint, voiceDataDir, voicePythonDir } from './setup.js';

interface PendingRequest {
  line: string;
  expected: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class VoiceSidecar {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stopping: Promise<void> | null = null;
  private starting: Promise<void> | null = null;
  private queue: PendingRequest[] = [];
  private timer?: NodeJS.Timeout;
  private failure?: Error;

  private readonly deadlines: { startup: number; operation: number };

  constructor(deadlines = { startup: 30_000, operation: 120_000 }) {
    this.deadlines = deadlines;
  }

  isBusy(): boolean { return !!this.stopping || this.queue.length > 0; }

  protected launch(): ChildProcessWithoutNullStreams {
    const entry = sidecarEntryPoint();
    if (!entry) throw new Error('Voice engine is not installed. Install it from Settings or the setup wizard.');
    const dataDir = voiceDataDir();
    fs.mkdirSync(dataDir, { recursive: true });
    const env = { ...process.env, VOICE_DATA_DIR: dataDir, HF_HUB_OFFLINE: '1' };
    const python = entry.kind === 'python';
    return spawn(python ? path.join(voicePythonDir(), 'python.exe') : entry.path,
      python ? [entry.path] : [], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  }

  start(): Promise<void> {
    if (this.stopping) return Promise.reject(Error('Voice engine is stopping. Retry in a moment.'));
    if (this.starting) return this.starting;
    if (this.child) return Promise.resolve();
    let child: ChildProcessWithoutNullStreams;
    try { child = this.launch(); }
    catch (error) { return Promise.reject(error); }
    this.child = child;
    this.failure = undefined;
    const frames = createBoundedLineFramer(1024 * 1024, 'Oversized voice response');
    const broken = () => this.fail(child, 'Voice engine disconnected. Retry or repair Voice in Settings.');
    child.once('close', () => {
      if (this.child !== child) return;
      clearTimeout(this.timer);
      this.child = null;
      this.starting = null;
      const error = this.failure ?? new Error('Voice engine exited. Retry or repair Voice in Settings.');
      for (const pending of this.queue.splice(0)) pending.reject(error);
    });
    child.on('error', broken);
    child.stdin.on('error', broken);
    child.stdout.on('error', broken);
    child.stderr.on('error', broken);
    // Drain diagnostics without copying native errors or private paths into logs.
    child.stderr.resume();
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child || this.stopping) return;
      try {
        for (const frame of frames.push(chunk)) {
          const line = frame.toString('utf8').trim();
          if (!line) continue;
          const pending = this.queue[0];
          const msg = JSON.parse(line);
          if (!pending || !msg || (msg.type !== pending.expected && msg.type !== 'error'))
            throw Error('Unexpected voice response');
          if (pending.expected === 'pong' && (msg.type !== 'pong' || msg.ready !== true || msg.stt === false))
            throw Error('Voice engine not ready');
          clearTimeout(this.timer);
          this.queue.shift();
          if (msg.type === 'error') {
            pending.reject(new Error(typeof msg.message === 'string' && msg.message.trim()
              ? msg.message : 'Voice engine failed. Repair Voice in Settings.'));
          } else pending.resolve(msg);
          if (this.queue.length) this.dispatch(child);
          if (this.stopping) break;
        }
      } catch {
        this.fail(child, 'Invalid voice engine response. Retry or repair Voice in Settings.');
      }
    });
    this.starting = this.request({ type: 'ping' }, 'pong').then(() => undefined);
    return this.starting;
  }

  private fail(child: ChildProcessWithoutNullStreams, detail: string): void {
    if (child !== this.child || this.stopping) return;
    this.failure = new Error(detail);
    // An untagged late response cannot safely be paired with any other request.
    // Reject the whole generation on close and never replay a recording.
    void this.stop();
  }

  private dispatch(child: ChildProcessWithoutNullStreams): void {
    const pending = this.queue[0];
    const stage = pending.expected === 'pong' ? 'startup'
      : pending.expected === 'transcript' ? 'transcription' : 'synthesis';
    this.timer = setTimeout(() => this.fail(child,
      `Voice ${stage} timed out. Retry or repair Voice in Settings.`),
      stage === 'startup' ? this.deadlines.startup : this.deadlines.operation);
    try { child.stdin.write(pending.line); }
    catch { this.fail(child, 'Voice engine disconnected. Retry or repair Voice in Settings.'); }
  }

  private request(payload: Record<string, unknown>, expected: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const child = this.child;
      if (this.stopping || !child || !child.stdin.writable) {
        if (child) this.fail(child, 'Voice engine disconnected. Retry or repair Voice in Settings.');
        reject(new Error('Voice engine is not running. Retry the request.'));
        return;
      }
      this.queue.push({ line: JSON.stringify(payload) + '\n', expected, resolve, reject });
      if (this.queue.length === 1) this.dispatch(child);
    });
  }

  /** Transcribe an audio file to text. */
  async transcribe(audioPath: string, model = 'tiny', signal?: AbortSignal): Promise<string> {
    return withProviderCancellation(signal, () => this.stop(), async () => {
      await this.start();
      signal?.throwIfAborted();
      let res: { type?: string; text?: string };
      try {
        res = (await this.request({ type: 'transcribe', audioPath, model }, 'transcript')) as {
          type?: string;
          text?: string;
        };
      } catch (e) {
        // The sidecar's raw error can be a library TypeError (e.g. the
        // PyAV 19 metadata_errors breakage) — map it to plain language
        // with the fix, never show the raw error to the user.
        throw new Error(describeTranscribeError(e));
      }
      if (typeof res.text !== 'string' || !res.text.trim())
        throw Error('No speech was recognized. Check your microphone and record again.');
      return res.text.trim();
    });
  }

  /** Synthesize speech to a wav file. Returns the wav path. */
  async speak(text: string, voice = 'zh_CN-huayan-medium', signal?: AbortSignal): Promise<string> {
    return withProviderCancellation(signal, () => this.stop(), async () => {
      await this.start();
      signal?.throwIfAborted();
      const privateVoice=path.join(resolveDataDir(),'voice');
      fs.mkdirSync(privateVoice,{recursive:true});
      const outPath = path.join(privateVoice, `tts-${randomUUID()}.wav`);
      const res = (await this.request({ type: 'speak', text, voice, outPath }, 'spoken')) as {
        type?: string;
        audioPath?: string;
      };
      if (res.audioPath !== outPath) throw Error('Voice synthesis returned no matching audio. Repair Voice in Settings.');
      return outPath;
    });
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const child = this.child;
    if (!child) { this.starting = null; return Promise.resolve(); }
    // Keep ownership and pending requests until the exact child closes.
    clearTimeout(this.timer);
    const closed = terminateOwnedChild(child);
    this.stopping = closed.finally(() => { this.stopping = null; });
    return this.stopping;
  }
}

/** Plain-language message for a failed transcription. The known case is
 *  the PyAV 19 breakage: faster-whisper 1.2.1 calls av.open(...,
 *  metadata_errors="ignore") and PyAV 19 removed that keyword, so every
 *  transcription fails with a raw TypeError — the user must hear what to
 *  do (reinstall the voice engine, which downgrades PyAV), never the raw
 *  TypeError. Anything else passes through unchanged. Pure function,
 *  unit-tested. */
export function describeTranscribeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/metadata_errors/.test(raw)) {
    return 'Voice input failed because the audio library (PyAV 19) is too new for the speech engine. Reinstall the voice engine in Settings → Voice — the install downgrades it to a compatible version.';
  }
  return raw;
}
