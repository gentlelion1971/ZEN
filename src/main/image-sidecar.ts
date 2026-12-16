// Image sidecar manager (v0.2.26): spawns the Python image sidecar
// (python/sidecar/image.py) and speaks the newline-delimited JSON
// protocol over stdio — the same pattern as the voice sidecar
// (voice.ts), one request at a time, one response line each.
// All code, comments, log messages and docs in this project are English only.

import { spawn, type ChildProcessWithoutNullStreams } from './background-process.js';
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { imageDataDir } from './image-model.js';
import { logSetup } from './setup.js';
import { voicePythonDir } from './setup.js';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/** Candidate locations for the Python image sidecar script, in
 *  preference order. electron-builder.yml puts the python folder in
 *  extraResources, so in a packaged app the script lives at
 *  <resources>/python/sidecar/image.py (process.resourcesPath) — NOT
 *  inside app.asar. The dev layout (app.getAppPath()) is the fallback. */
export function imageSidecarCandidates(resourcesPath: string, appPath: string): string[] {
  return [
    path.join(resourcesPath, 'python', 'sidecar', 'image.py'),
    path.join(appPath, 'python', 'sidecar', 'image.py'),
  ];
}

export function findImageSidecarScript(resourcesPath: string, appPath: string): string | null {
  for (const candidate of imageSidecarCandidates(resourcesPath, appPath)) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Unreadable path — keep looking.
    }
  }
  return null;
}

/** Entry point for the image sidecar: the script plus the portable
 *  Python that runs it. Null when either is missing (the voice engine
 *  was never installed, or the package was built without the script). */
export function imageSidecarEntryPoint(): { script: string; pythonExe: string } | null {
  const script = findImageSidecarScript(process.resourcesPath, app.getAppPath());
  if (!script) {
    logSetup(
      `Image sidecar script not found. Checked: ${imageSidecarCandidates(process.resourcesPath, app.getAppPath()).join(' ; ')}`,
    );
    return null;
  }
  const pythonExe = path.join(voicePythonDir(), 'python.exe');
  try {
    if (!fs.existsSync(pythonExe)) return null;
  } catch {
    return null;
  }
  return { script, pythonExe };
}

export class ImageSidecar {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stopping: Promise<void> | null = null;
  private buffer = '';
  private queue: PendingRequest[] = [];
  private starting: Promise<void> | null = null;

  /** Start the sidecar if it is not already running. */
  start(): Promise<void> {
    if (this.stopping) return this.stopping.then(() => this.start());
    if (this.starting) return this.starting;
    if (this.child) return Promise.resolve();
    this.starting = (async () => {
      const entry = imageSidecarEntryPoint();
      if (!entry) {
        throw new Error(
          'The picture engine is not installed yet. Install the voice engine from Settings first, then ask for a picture again.',
        );
      }
      const dataDir = imageDataDir();
      fs.mkdirSync(dataDir, { recursive: true });
      const env = { ...process.env, IMAGE_DATA_DIR: dataDir };
      this.child = spawn(entry.pythonExe, [entry.script], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const child = this.child;
      this.child.stdout.setEncoding('utf8');
      this.child.stdout.on('data', (chunk: string) => { if (this.child === child && !this.stopping) this.onData(chunk); });
      this.child.stderr.on('data', (chunk: Buffer) => {
        // Sidecar logs go to stderr; keep them out of the protocol stream.
        console.error(`[image] ${chunk.toString().trim()}`);
      });
      child.once('close', () => {
        if (this.child !== child) return;
        this.buffer = '';
        this.child = null;
        this.starting = null;
        const err = new Error('Picture engine exited.');
        while (this.queue.length > 0) this.queue.shift()!.reject(err);
      });
      child.on('error', () => { void this.stop(); });
      child.stdin.on('error', () => { void this.stop(); });
      // Confirm the sidecar answers before reporting ready.
      const pong = (await this.request({ type: 'ping' })) as { type?: string };
      if (pong.type !== 'pong') throw new Error('Picture engine did not answer the ping.');
    })();
    const startup = this.starting;
    void startup.catch(() => { if (this.starting === startup) void this.stop(); });
    return startup;
  }

  /** Best-effort stop (app quit, or after a generation frees VRAM). */
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const child = this.child;
    if (!child) { this.starting = null; return Promise.resolve(); }
    // Keep ownership and pending requests until the exact child closes.
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    this.stopping = closed.finally(() => { this.stopping = null; });
    try { child.kill(); } catch { /* No close evidence: retain ownership. */ }
    return this.stopping;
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
        if (msg.type === 'error') pending.reject(new Error(msg.message ?? 'Picture engine error.'));
        else pending.resolve(msg);
      } catch (e) {
        pending.reject(e instanceof Error ? e : new Error(String(e)));
      }
    }
  }

  private request(payload: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.stopping || !this.child || !this.child.stdin.writable) {
        reject(new Error('Picture engine is not running.'));
        return;
      }
      this.queue.push({ resolve, reject });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  /** Draw one picture and save it as a PNG at outPath. Generation
   *  takes ~20-60 s on a GPU, so there is deliberately no timeout here
   *  — the caller (the image_generate tool) reports progress instead.
   *  Returns the output path. */
  async generate(
    prompt: string,
    outPath: string,
    opts: { width?: number; height?: number; steps?: number; seed?: number } = {},
  ): Promise<string> {
    await this.start();
    const res = (await this.request({
      type: 'generate',
      prompt,
      outPath,
      width: opts.width ?? 512,
      height: opts.height ?? 512,
      steps: opts.steps ?? 25,
      ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    })) as { type?: string; imagePath?: string };
    if (res.type !== 'generated' || !res.imagePath) {
      throw new Error('The picture engine did not return a picture.');
    }
    return res.imagePath;
  }

  /** Free the video memory the picture pipeline holds (v0.2.35):
   *  after a draw the chat model must load back onto the 12 GB card,
   *  and it cannot while the ~4 GB SD pipeline is still resident —
   *  on 2026-12-01 the very next chat turn failed with "couldn't be
   *  reached" for exactly this reason. The sidecar process stays
   *  alive; the next generate reloads the pipeline lazily. Never
   *  throws and never blocks a turn: a sidecar that is not running
   *  (nothing to free) or does not answer in 30 s is a no-op. */
  async release(): Promise<void> {
    if (!this.child) return;
    try {
      const reply = await Promise.race([
        this.request({ type: 'release' }),
        new Promise((resolve) => setTimeout(() => resolve({ type: 'release-timeout' }), 30_000)),
      ]);
      if ((reply as { type?: string }).type !== 'released') {
        await this.stop();
      }
    } catch (e) {
      await this.stop();
    }
  }
}
