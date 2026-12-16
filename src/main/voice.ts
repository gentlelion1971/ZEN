// Voice sidecar manager: spawns the Python sidecar (frozen exe or embeddable
// Python) and speaks the newline-delimited JSON protocol over stdio.
// Requests are sequential: one request at a time, one response line each.
// All code, comments, log messages and docs in this project are English only.

import { spawn, type ChildProcessWithoutNullStreams } from './background-process.js';
import { terminateOwnedChild, withProviderCancellation } from './resource-provider.js';
import fs from 'node:fs';
import path from 'node:path';
import {resolveDataDir} from './data-dir.js';
import { sidecarEntryPoint, voiceDataDir, voicePythonDir } from './setup.js';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class VoiceSidecar {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stopping: Promise<void> | null = null;
  private buffer = '';
  private queue: PendingRequest[] = [];
  private starting: Promise<void> | null = null;
  isBusy(): boolean { return !!this.stopping || this.queue.length > 0; }

  /** Start the sidecar if it is not already running. */
  start(): Promise<void> {
    if (this.stopping) return Promise.reject(new Error('Provider is stopping.'));
    if (this.starting) return this.starting;
    if (this.child) return Promise.resolve();
    const startup = (async () => {
      const entry = sidecarEntryPoint();
      if (!entry) throw new Error('Voice engine is not installed. Install it from Settings or the setup wizard.');
      const dataDir = voiceDataDir();
      fs.mkdirSync(dataDir, { recursive: true });
      const env = { ...process.env, VOICE_DATA_DIR: dataDir };
      if (entry.kind === 'exe') {
        this.child = spawn(entry.path, [], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      } else {
        const pythonExe = path.join(voicePythonDir(), 'python.exe');
        this.child = spawn(pythonExe, [entry.path], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      }
      const child=this.child;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',(chunk:string)=>{if(this.child===child&&!this.stopping)this.onData(chunk);});
      this.child.stderr.on('data', (chunk: Buffer) => {
        // Sidecar logs go to stderr; keep them out of the protocol stream.
        console.error(`[voice] ${chunk.toString().trim()}`);
      });
      const retire=()=>{
        if(this.child!==child)return;
        this.child=null;
        this.starting=null;
        this.buffer='';
        while(this.queue.length)this.queue.shift()!.reject(new Error('Voice engine exited.'));
      };
      child.once('close',retire);
      child.on('error',()=>{void this.stop();});
      child.stdin.on('error',()=>{void this.stop();});
      // Confirm the sidecar answers before reporting ready.
      const pong = (await this.request({ type: 'ping' })) as { type?: string };
      if (pong.type !== 'pong') throw new Error('Voice engine did not answer the ping.');
    })();
    this.starting=startup;
    void startup.catch(()=>{
      if(this.starting===startup){void this.stop();}
    });
    return startup;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      const pending = this.queue.shift();
      if (!pending) continue;
      try {
        const msg = JSON.parse(line) as { type?: string; message?: string };
        if (msg.type === 'error') pending.reject(new Error(msg.message ?? 'Voice engine error.'));
        else pending.resolve(msg);
      } catch (e) {
        pending.reject(e instanceof Error ? e : new Error(String(e)));
      }
    }
  }

  private request(payload: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.stopping || !this.child || !this.child.stdin.writable) {
        reject(new Error('Voice engine is not running.'));
        return;
      }
      this.queue.push({ resolve, reject });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  /** Transcribe an audio file to text. */
  async transcribe(audioPath: string, model = 'tiny', signal?: AbortSignal): Promise<string> {
    return withProviderCancellation(signal, () => this.stop(), async () => {
    await this.start();
    signal?.throwIfAborted();
    let res: { type?: string; text?: string };
    try {
      res = (await this.request({ type: 'transcribe', audioPath, model })) as {
        type?: string;
        text?: string;
      };
    } catch (e) {
      // The sidecar's raw error can be a library TypeError (e.g. the
      // PyAV 19 metadata_errors breakage) — map it to plain language
      // with the fix, never show the raw error to the user.
      throw new Error(describeTranscribeError(e));
    }
    return res.text ?? '';
    });
  }

  /** Synthesize speech to a wav file. Returns the wav path. */
  async speak(text: string, voice = 'zh_CN-huayan-medium', signal?: AbortSignal): Promise<string> {
    return withProviderCancellation(signal, () => this.stop(), async () => {
    await this.start();
    signal?.throwIfAborted();
    const privateVoice=path.join(resolveDataDir(),'voice');
    fs.mkdirSync(privateVoice,{recursive:true});
    const outPath = path.join(privateVoice, `tts-${Date.now()}.wav`);
    const res = (await this.request({ type: 'speak', text, voice, outPath })) as {
      type?: string;
      audioPath?: string;
    };
    return res.audioPath ?? outPath;
    });
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const child = this.child;
    if (!child) { this.starting = null; return Promise.resolve(); }
    // Keep ownership and pending requests until the exact child closes.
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
