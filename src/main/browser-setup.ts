// Browser setup: how OpenBuddy gets a browser to drive, and how it
// installs one itself when the machine has none.
//
// Background (user-reported, v0.2.21): asking for live data (e.g. the
// USD->RMB exchange rate) failed with a raw Playwright error —
// "browserType.launch: Executable doesn't exist at .../ms-playwright/
// chromium_headless_shell-1255/..." — because the app never downloads
// the Playwright browser (installing the `playwright` npm package does
// not fetch browsers) and nothing in setup ever ran the install.
//
// Product principle: an ordinary user must never need a command line
// and must never see a raw technical error. So the launch order is:
//   1. the Playwright managed browser, if it is already there;
//   2. the browsers already installed on the machine, in order — Edge
//      (preinstalled on Windows 11), Chrome, Brave, Opera, Firefox —
//      via Playwright's channel launch where supported (Edge, Chrome)
//      and via the default install location otherwise (Brave, Opera,
//      Firefox). OpenBuddy must NOT assume Edge: every installed browser
//      is tried before the error below. The user explicitly allows
//      OpenBuddy to take control of his browser, so no download is needed
//      at all in the common case. (A channel launch opens its own
//      automation window and profile, so sites where he is logged in ask
//      to log in again there — his open tabs are never taken over.)
//   3. only when no browser is found at all, OpenBuddy downloads
//      Playwright's Chromium itself, in the background, with progress,
//      retry with backoff and resume after restart — never a command
//      line, never a raw error in the chat.
// All code, comments, log messages and docs in this project are English only.

import { app } from 'electron';
import { spawn, type ChildProcess } from './background-process.js';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser } from 'playwright';
import playwright from 'playwright';

// Playwright is a CommonJS module that re-exports through
// `module.exports = require('playwright-core')`, so Node's ESM loader
// cannot resolve named imports from it on some platforms (same startup
// crash as tesseract.js in ocr.ts). Use the default import instead.
const { chromium, firefox } = playwright;
import { retryDelayMs } from './background-downloads.js';
import { resolveDataDir } from './data-dir.js';
import { logSetup } from './setup.js';

/** Where OpenBuddy found a usable browser. */
export type BrowserSource = 'managed' | 'msedge' | 'chrome' | 'brave' | 'opera' | 'firefox';

/** States of the background browser download (mirrors the vision-model
 *  download states in background-downloads.ts). */
export type BrowserDownloadState = 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';

export interface BrowserDownloadStatus {
  state: BrowserDownloadState;
  /** 0..1 while a download reports progress, otherwise null. */
  progress: number | null;
  /** Attempts so far (1-based). */
  attempt: number;
  /** Epoch ms of the next scheduled retry, or null. */
  nextRetryAt: number | null;
  /** How the browser was found, once known. */
  source: BrowserSource | null;
  /** Plain-language status for the UI. Never a raw error. */
  message: string;
}

/** Thrown when no browser is usable right now — the background install
 *  has been kicked off (or is already running) and the caller should
 *  tell the user plainly to try again in a minute. The message is
 *  always plain language, never a raw Playwright error. */
export class BrowserNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserNotReadyError';
  }
}

/** Error text Playwright produces when the browser binary it was asked
 *  for is not on the machine at all — the managed browser was never
 *  downloaded, or the Edge/Chrome channel was asked for and that
 *  browser is not installed. */
const BROWSER_MISSING_PATTERNS = [
  /executable doesn't exist/i,
  /chromium distribution '.*' is not found/i,
  /browser .* is not found/i,
  /not installed/i,
  /enoent/i,
  /no such file or directory/i,
];

/** True when the failure means "no such browser on this machine"
 *  (as opposed to a browser that exists but failed to start). Pure
 *  function, unit-tested. */
export function isBrowserMissingError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return BROWSER_MISSING_PATTERNS.some((pattern) => pattern.test(raw));
}

/** Translate any browser failure into plain language for the user.
 *  A BrowserNotReadyError passes through unchanged (its message is
 *  already plain). A missing-browser error becomes the downloading
 *  message. A launch crash becomes a plain "couldn't be started" with
 *  the details in setup-log.txt. Anything else (page load errors,
 *  timeouts, bad URLs) passes through untouched — those messages are
 *  already about the page, not the browser install. Pure function,
 *  unit-tested. Never returns a path, an IP, or raw Playwright text. */
export function describeBrowserError(error: unknown): { message: string } {
  if (error instanceof BrowserNotReadyError) {
    return { message: error.message };
  }
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (isBrowserMissingError(error)) {
    return {
      message:
        "The web browser isn't ready yet — OpenBuddy is downloading it in the background. Try again in a minute.",
    };
  }
  if (/browserType\.launch|failed to launch/i.test(raw)) {
    return {
      message:
        "The web browser couldn't be started. The details are in setup-log.txt in the app data folder.",
    };
  }
  return { message: raw };
}

/** Plain-language message for the chat/UI when the browser is not
 *  ready yet, from the background download status. Pure function,
 *  unit-tested. Never contains a raw error, URL or IP. `tried` names
 *  the system browsers that were checked (v0.2.23) so the user can see
 *  OpenBuddy really looked everywhere before asking to wait. */
export function browserNotReadyMessage(status: BrowserDownloadStatus | null, tried: string[] = []): string {
  const checked =
    tried.length > 0
      ? `I checked ${formatTriedList(tried)} and none of them is installed on this computer — `
      : '';
  if (status?.state === 'downloading' && status.progress !== null) {
    return `${checked}The web browser is still downloading in the background (${Math.round(status.progress * 100)}%). You can keep chatting — try the web lookup again in a minute.`;
  }
  if (status?.state === 'downloading' || status?.state === 'waiting-retry') {
    return `${checked}The web browser is still downloading in the background. You can keep chatting — try the web lookup again in a minute.`;
  }
  if (status?.state === 'failed') {
    return "I couldn't download the web browser — please check your internet connection. I'll keep trying in the background, and I'll let you know when it's ready.";
  }
  return `${checked}The web browser isn't ready yet — OpenBuddy is downloading it in the background. Try again in a minute.`;
}

/** "Edge, Chrome, Brave, Opera and Firefox" — Oxford-comma-free list
 *  for the plain-language error. */
export function formatTriedList(tried: string[]): string {
  if (tried.length === 0) return '';
  if (tried.length === 1) return tried[0];
  return `${tried.slice(0, -1).join(', ')} and ${tried[tried.length - 1]}`;
}

// ---- Launch chain -------------------------------------------------------

/** One system browser: how to launch it (Playwright channel where
 *  supported, otherwise the default Windows install locations) and
 *  what to call it in plain-language messages. */
export interface SystemBrowserSpec {
  source: Exclude<BrowserSource, 'managed'>;
  /** Plain name for messages, e.g. "Edge". */
  label: string;
  /** Playwright channel (Edge, Chrome) — null when the browser is only
   *  launchable by its executable path (Brave, Opera, Firefox). */
  channel: 'msedge' | 'chrome' | null;
  /** Default Windows install locations, %VAR% placeholders expanded
   *  from the environment. Only used when there is no channel. */
  paths: string[];
}

/** The system browsers, in launch order, with %VAR% placeholders
 *  expanded from `env` (defaults to process.env). Pure function,
 *  unit-tested. */
export function systemBrowserSpecs(env: NodeJS.ProcessEnv = process.env): SystemBrowserSpec[] {
  const expand = (p: string): string => p.replace(/%([^%]+)%/g, (_m, name: string) => env[name] ?? '');
  const specs: SystemBrowserSpec[] = [
    {
      source: 'msedge',
      label: 'Edge',
      channel: 'msedge',
      paths: [
        '%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe',
        '%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe',
        '%LOCALAPPDATA%\\Microsoft\\Edge\\Application\\msedge.exe',
      ],
    },
    {
      source: 'chrome',
      label: 'Chrome',
      channel: 'chrome',
      paths: [
        '%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe',
        '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe',
        '%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe',
      ],
    },
    {
      source: 'brave',
      label: 'Brave',
      channel: null,
      paths: [
        '%LOCALAPPDATA%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
        '%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
        '%ProgramFiles(x86)%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      ],
    },
    {
      source: 'opera',
      label: 'Opera',
      channel: null,
      paths: [
        '%LOCALAPPDATA%\\Programs\\Opera\\opera.exe',
        '%ProgramFiles%\\Opera\\opera.exe',
        '%ProgramFiles(x86)%\\Opera\\opera.exe',
      ],
    },
    {
      source: 'firefox',
      label: 'Firefox',
      channel: null,
      paths: [
        '%ProgramFiles%\\Mozilla Firefox\\firefox.exe',
        '%ProgramFiles(x86)%\\Mozilla Firefox\\firefox.exe',
        '%LOCALAPPDATA%\\Mozilla Firefox\\firefox.exe',
      ],
    },
  ];
  return specs.map((spec) => ({ ...spec, paths: spec.paths.map(expand) }));
}

export interface BrowserLaunchDeps {
  /** Explicit binary from PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, if set. */
  executablePath?: string;
  launchManaged: () => Promise<Browser>;
  launchChannel: (channel: 'msedge' | 'chrome') => Promise<Browser>;
  /** Launch a Chromium-family binary by its executable path (Brave,
   *  Opera). Defaults to chromium.launch. */
  launchExecutable?: (executablePath: string) => Promise<Browser>;
  /** Launch Firefox by its executable path. Defaults to firefox.launch. */
  launchFirefox?: (executablePath: string) => Promise<Browser>;
  /** Test seam for "does this install location exist". Defaults to
   *  fs.existsSync. */
  exists?: (path: string) => boolean;
  /** Environment for %VAR% expansion in the install locations.
   *  Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Called when no browser was found anywhere, so the background
   *  install can start. Must not throw. */
  onInstallNeeded: () => void;
  /** Diagnostics only (setup-log.txt), never shown to the user. */
  log?: (message: string) => void;
}

export interface ResolvedBrowser {
  browser: Browser;
  source: BrowserSource;
}

/** Find a usable browser, in order: explicit path, Playwright managed
 *  browser, then every installed system browser — Edge, Chrome, Brave,
 *  Opera, Firefox. The first launch that works wins. A browser that
 *  exists but fails to start does NOT stop the chain: the next browser
 *  is tried, because a broken Edge must not block Chrome. When every
 *  candidate fails and the managed browser is missing, the background
 *  install is kicked off and a plain-language BrowserNotReadyError is
 *  thrown that names every browser that was tried — never the raw
 *  Playwright error. When every candidate fails for another reason (a
 *  browser that exists but would not start), the install is NOT started
 *  — downloading another copy would not fix a launch crash — and a
 *  plain launch error is thrown instead. */
export async function resolveBrowser(deps: BrowserLaunchDeps): Promise<ResolvedBrowser> {
  const log = deps.log ?? (() => undefined);
  const exists = deps.exists ?? ((p: string) => fs.existsSync(p));
  const launchExecutable =
    deps.launchExecutable ?? ((executablePath: string) => chromium.launch({ headless: true, executablePath }));
  const launchFirefox =
    deps.launchFirefox ?? ((executablePath: string) => firefox.launch({ headless: true, executablePath }));
  const env = deps.env ?? process.env;
  /** Plain names of the system browsers already checked, for the error. */
  const tried: string[] = [];
  let managedMissing = false;
  let lastError: unknown = null;

  const tryCandidate = async (
    label: string,
    launch: () => Promise<Browser>,
    source: BrowserSource,
  ): Promise<ResolvedBrowser | null> => {
    try {
      const browser = await launch();
      log(`Web browser launched from ${label}.`);
      return { browser, source };
    } catch (e) {
      lastError = e;
      if (isBrowserMissingError(e)) {
        if (source === 'managed') managedMissing = true;
        log(`No browser at ${label} (${e instanceof Error ? e.message : String(e ?? '')}).`);
      } else {
        log(`Browser launch failed at ${label}: ${e instanceof Error ? e.message : String(e ?? '')}`);
      }
      return null;
    }
  };

  if (deps.executablePath) {
    const found = await tryCandidate(
      `explicit path ${deps.executablePath}`,
      () => deps.launchManaged(),
      'managed',
    );
    if (found) return found;
  } else {
    const found = await tryCandidate('Playwright managed browser', () => deps.launchManaged(), 'managed');
    if (found) return found;
  }

  for (const spec of systemBrowserSpecs(env)) {
    tried.push(spec.label);
    if (spec.channel) {
      const found = await tryCandidate(`system ${spec.label}`, () => deps.launchChannel(spec.channel as 'msedge' | 'chrome'), spec.source);
      if (found) return found;
      continue;
    }
    const executablePath = spec.paths.find((p) => p && exists(p));
    if (!executablePath) {
      log(`No ${spec.label} found at its usual install locations.`);
      continue;
    }
    const launch = spec.source === 'firefox' ? () => launchFirefox(executablePath) : () => launchExecutable(executablePath);
    const found = await tryCandidate(`system ${spec.label} at ${executablePath}`, launch, spec.source);
    if (found) return found;
  }

  if (managedMissing) {
    try {
      deps.onInstallNeeded();
    } catch {
      // The install trigger must never mask the plain-language error.
    }
    throw new BrowserNotReadyError(browserNotReadyMessage(null, tried));
  }
  const plain = describeBrowserError(lastError);
  throw new Error(plain.message);
}

/** Real launcher dependencies: Playwright's chromium, the background
 *  install as the last resort, setup-log diagnostics. */
export function realBrowserLaunchDeps(): BrowserLaunchDeps {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
  return {
    executablePath,
    launchManaged: () => chromium.launch({ headless: true, executablePath }),
    launchChannel: (channel) => chromium.launch({ headless: true, channel }),
    onInstallNeeded: () => {
      getBrowserInstallManager().ensureStarted();
    },
    log: (message) => logSetup(message),
  };
}

// ---- Playwright browser install ------------------------------------------

export interface PlaywrightInstallDeps {
  /** Path of the Playwright CLI. Defaults to the bundled copy. */
  cliPath?: string;
  /** Electron binary path. Defaults to process.execPath. */
  execPath?: string;
  /** Test seam: defaults to node:child_process spawn. */
  spawnFn?: (
    command: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; stdio: ['ignore', 'pipe', 'pipe'] },
  ) => ChildProcess;
  /** Progress callback: 0..1 while the CLI reports a percentage. */
  onProgress?: (progress: { progress: number | null; detail: string }) => void;
  /** Diagnostics only (setup-log.txt). */
  log?: (message: string) => void;
}

/** Path of the bundled Playwright CLI inside the app (dev and packaged
 *  alike — app.getAppPath() is the app folder in dev and app.asar in a
 *  packaged build). The CLI is what `npx playwright install` runs. */
export function resolvePlaywrightCliPath(): string {
  return path.join(app.getAppPath(), 'node_modules', 'playwright', 'cli.js');
}

/** Wall-clock cap for one install run (download + unpack). A slow
 *  connection downloading ~150 MB can take minutes; past this the run
 *  is killed and retried later with backoff instead of hanging forever. */
export const PLAYWRIGHT_INSTALL_TIMEOUT_MS = 15 * 60_000;

/** Download Playwright's Chromium (which also installs the headless
 *  shell the headless launch needs) by running the bundled Playwright
 *  CLI under Electron itself: the packaged portable app ships no node
 *  or npm on the user's PATH, so `npx playwright install` is not
 *  available — but Electron run as Node (`ELECTRON_RUN_AS_NODE=1`)
 *  is a full Node runtime and can execute the CLI script directly.
 *  Raw CLI output goes to setup-log.txt only; progress is reported
 *  through onProgress. Throws on a non-zero exit or a timeout. */
export async function runPlaywrightBrowserInstall(deps: PlaywrightInstallDeps = {}): Promise<void> {
  const cliPath = deps.cliPath ?? resolvePlaywrightCliPath();
  const execPath = deps.execPath ?? process.execPath;
  const spawnFn =
    deps.spawnFn ??
    ((command: string, args: string[], options: { env: NodeJS.ProcessEnv; stdio: ['ignore', 'pipe', 'pipe'] }) =>
      spawn(command, args, options));
  const log = deps.log ?? ((message: string) => logSetup(message));

  if (!fs.existsSync(cliPath)) {
    throw new Error(`Playwright CLI not found at ${cliPath}`);
  }
  log(`Installing the Playwright browser with the bundled CLI (${cliPath}).`);
  const child = spawnFn(execPath, [cliPath, 'install', 'chromium'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  const tailLines = (text: string): string => text.trim().split('\n').slice(-5).join('\n');
  const reportProgress = (chunk: string): void => {
    output += chunk;
    const percent = chunk.match(/(\d{1,3})%/);
    if (percent) {
      const value = Math.min(100, Math.max(0, Number(percent[1]))) / 100;
      deps.onProgress?.({ progress: value, detail: 'Downloading the web browser…' });
    }
  };
  child.stdout?.on('data', (data: Buffer) => reportProgress(data.toString('utf8')));
  child.stderr?.on('data', (data: Buffer) => reportProgress(data.toString('utf8')));

  let timeoutId: NodeJS.Timeout | undefined;
  const exit = await Promise.race([
    new Promise<{ code: number | null }>((resolve) => {
      child.on('error', () => resolve({ code: -1 }));
      child.on('close', (code) => resolve({ code }));
    }),
    new Promise<{ code: 'timeout' }>((resolve) => {
      // Clearable timer: a fast install must not leave a 15-minute
      // timer keeping the process alive afterwards.
      timeoutId = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already gone.
        }
        resolve({ code: 'timeout' });
      }, PLAYWRIGHT_INSTALL_TIMEOUT_MS);
    }),
  ]);
  if (timeoutId !== undefined) clearTimeout(timeoutId);
  log(`Playwright browser install finished (exit ${String(exit.code)}). Last output:\n${tailLines(output)}`);
  if (exit.code === 'timeout') {
    throw new Error('Playwright browser install timed out after 15 minutes.');
  }
  if (exit.code !== 0) {
    throw new Error(`Playwright browser install failed (exit ${String(exit.code)}). Last output: ${tailLines(output)}`);
  }
}

// ---- Background install manager ------------------------------------------

export interface BrowserInstallDeps {
  checkInstalled: () => Promise<boolean>;
  install: (onProgress: (p: { progress: number | null; detail: string }) => void) => Promise<void>;
  /** Called on every status change, with the previous state. */
  emit?: (status: BrowserDownloadStatus, prevState: BrowserDownloadState) => void;
  /** Test seam: defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Test seam: defaults to Date.now. */
  now?: () => number;
  /** Test seam: defaults to reading/writing the state file on disk. */
  loadState?: () => BrowserDownloadStatus | null;
  saveState?: (status: BrowserDownloadStatus) => void;
  /** Test seam: stop after this many attempts (production: unlimited). */
  maxAttempts?: number;
}

export function browserInstallStatePath(): string {
  return path.join(resolveDataDir(), 'browser-download.json');
}

function defaultLoadState(): BrowserDownloadStatus | null {
  try {
    const file = browserInstallStatePath();
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<BrowserDownloadStatus>;
    if (typeof parsed.attempt !== 'number') return null;
    return {
      state:
        parsed.state === 'ready'
          ? 'ready'
          : parsed.state === 'failed'
            ? 'failed'
            : parsed.state === 'downloading' || parsed.state === 'waiting-retry'
              ? 'idle'
              : 'idle',
      progress: null,
      attempt: parsed.attempt,
      nextRetryAt: null,
      source: null,
      message: '',
    };
  } catch {
    return null;
  }
}

function defaultSaveState(status: BrowserDownloadStatus): void {
  try {
    const file = browserInstallStatePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(status, null, 2)}\n`);
  } catch {
    // Diagnostics must never break a download.
  }
}

/** One background browser install, with retry and persisted state.
 *  Mirrors BackgroundDownloadManager (background-downloads.ts): the
 *  download never blocks the chat, retries transient failures with
 *  backoff, and a restart resumes instead of starting over. */
export class BrowserInstallManager {
  private _status: BrowserDownloadStatus;
  private running = false;
  private stopped = false;

  constructor(private readonly deps: BrowserInstallDeps) {
    const persisted = (deps.loadState ?? defaultLoadState)();
    this._status = persisted ?? {
      state: 'idle',
      progress: null,
      attempt: 0,
      nextRetryAt: null,
      source: null,
      message: '',
    };
    if (this._status.state === 'ready') this._status.progress = 1;
    else this._status.progress = null;
  }

  get status(): BrowserDownloadStatus {
    return { ...this._status };
  }

  /** Start the background install if it is not already running or done.
   *  Safe to call on every failed browser launch. */
  ensureStarted(): void {
    if (this.running || this._status.state === 'ready') return;
    this.running = true;
    void this.run().finally(() => {
      this.running = false;
    });
  }

  /** Best-effort stop (app quit). A later start resumes from disk. */
  stop(): void {
    this.stopped = true;
  }

  private setStatus(patch: Partial<BrowserDownloadStatus>): void {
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
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    while (!this.stopped) {
      let installed = false;
      try {
        installed = await this.deps.checkInstalled();
      } catch {
        installed = false;
      }
      if (installed) {
        this.setStatus({ state: 'ready', progress: 1, nextRetryAt: null, message: 'The web browser is ready.' });
        logSetup('Background browser install ready: the Playwright browser is installed.');
        return;
      }
      const attempt = this._status.attempt + 1;
      if (this.deps.maxAttempts !== undefined && attempt > this.deps.maxAttempts) {
        this.setStatus({
          state: 'failed',
          progress: null,
          nextRetryAt: null,
          message: "I couldn't download the web browser — please check your internet connection. I'll keep trying in the background.",
        });
        return;
      }
      this.setStatus({
        state: 'downloading',
        attempt,
        progress: null,
        nextRetryAt: null,
        message: 'Downloading the web browser in the background…',
      });
      try {
        await this.deps.install((p) => {
          this.setStatus({
            progress: p.progress ?? null,
            message:
              p.progress !== null && p.progress !== undefined
                ? `Downloading the web browser in the background — ${Math.round(p.progress * 100)}%.`
                : 'Downloading the web browser in the background…',
          });
        });
        // The install can report success without the browser actually
        // being there — verify before calling it ready.
        if (await this.deps.checkInstalled()) {
          this.setStatus({ state: 'ready', progress: 1, nextRetryAt: null, message: 'The web browser is ready.' });
          logSetup('Background browser install ready: the Playwright browser is installed.');
          return;
        }
        throw new Error('Playwright browser was not found after installing.');
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e ?? '');
        logSetup(`Background browser install failed (attempt ${attempt}): ${raw}`);
        const delay = retryDelayMs(attempt);
        const nextRetryAt = (this.deps.now ?? Date.now)() + delay;
        this.setStatus({
          state: 'waiting-retry',
          progress: null,
          nextRetryAt,
          message: "The web browser download was interrupted — I'm retrying automatically. Check your internet connection if this keeps failing.",
        });
        await sleep(delay);
      }
    }
  }
}

/** Probe: is the Playwright managed browser launchable right now?
 *  Launch + close immediately; true only when it actually starts. */
export async function probeManagedBrowser(): Promise<boolean> {
  try {
    const browser = await chromium.launch({ headless: true });
    await browser.close().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

type StatusListener = (status: BrowserDownloadStatus, prevState: BrowserDownloadState) => void;

const statusListeners = new Set<StatusListener>();

/** Register a listener for background-install status changes (the main
 *  process wires this to the renderer at startup). */
export function setBrowserInstallStatusListener(listener: StatusListener): void {
  statusListeners.add(listener);
}

let installManager: BrowserInstallManager | null = null;

/** The app-wide install manager (lazy singleton with the real
 *  dependencies). Created on first use — the install only ever starts
 *  after a browser tool found no browser at all. */
export function getBrowserInstallManager(): BrowserInstallManager {
  if (installManager) return installManager;
  installManager = new BrowserInstallManager({
    checkInstalled: () => probeManagedBrowser(),
    install: (onProgress) => runPlaywrightBrowserInstall({ onProgress }),
    emit: (status, prev) => {
      for (const listener of statusListeners) listener(status, prev);
    },
  });
  return installManager;
}
