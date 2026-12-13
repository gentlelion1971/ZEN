// Persisted per-turn traces (v0.2.24).
//
// One JSONL file, turn-traces.jsonl, in the app data dir:
//   {"type":"turn","trace":{...TurnTrace}}
//   {"type":"download","download":{...TraceDownload}}
//
// Turns are persisted when they finish (and the running turn is also
// flushed to memory on every update via the main process, which pushes it
// live to the renderer). Downloads are recorded when their state changes
// (started / ready / failed) — progress ticks are NOT persisted, so a long
// model download does not spam the log.
//
// What is persisted vs session-only:
//   * Persisted: finished turns (thinking, tools, files, plan, outcome,
//     timestamps) and download state-change events. These survive a chat
//     switch and an app restart.
//   * Session-only: the live running trace while a turn is in flight — it
//     is only written to disk when the turn finishes. If the app is killed
//     mid-turn, that turn has no trace on restart (the answer itself may
//     also be missing, since it is saved at the same moment).
//   * NOT recorded at all: message bodies, tool arguments, email contents,
//     passwords or tokens — the trace holds the question snippet, the tool
//     NAMES and their ok/failed state, and file paths, never content.
//
// The file is capped: only the newest TRACE_MAX_TURNS turns and
// TRACE_MAX_DOWNLOADS downloads are kept; older lines are dropped on
// compact. A corrupt line is skipped, never fatal.
import * as fs from 'fs';
import * as path from 'path';
import {
  TRACE_MAX_DOWNLOADS,
  TRACE_MAX_TURNS,
  withDownloads,
  type TraceDownload,
  type TurnTrace,
} from './chat-trace.js';

export const TRACE_FILE_NAME = 'turn-traces.jsonl';

interface TurnLine {
  type: 'turn';
  trace: TurnTrace;
}
interface DownloadLine {
  type: 'download';
  download: TraceDownload;
}
type TraceLine = TurnLine | DownloadLine;

export class TraceStore {
  private readonly filePath: string;
  private turns: TurnTrace[] = [];
  private downloads: TraceDownload[] = [];
  private loaded = false;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, TRACE_FILE_NAME);
  }

  load(): void {
    this.turns = [];
    this.downloads = [];
    this.loaded = true;
    if (!fs.existsSync(this.filePath)) return;
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf-8');
    } catch {
      return;
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as TraceLine;
        if (parsed.type === 'turn' && parsed.trace && typeof parsed.trace.turnId === 'string') {
          this.turns.push(parsed.trace);
        } else if (
          parsed.type === 'download' &&
          parsed.download &&
          typeof parsed.download.kind === 'string'
        ) {
          this.downloads.push(parsed.download);
        }
      } catch {
        // Corrupt line: skip it, keep the rest.
      }
    }
    // A turn may appear twice (recordTurn replaces in memory but appends a
    // new line); keep the last occurrence so a reload shows each turn once.
    const byId = new Map<string, TurnTrace>();
    for (const t of this.turns) byId.set(t.turnId, t);
    this.turns = [...byId.values()];
    this.trimInMemory();
  }

  /** All traces for one chat, oldest first, with their downloads attached. */
  tracesForChat(chatId: string): TurnTrace[] {
    this.ensureLoaded();
    return this.turns
      .filter((t) => t.chatId === chatId)
      .map((t) => withDownloads(t, this.downloads));
  }

  allDownloads(): TraceDownload[] {
    this.ensureLoaded();
    return [...this.downloads];
  }

  /** Record a finished turn (insert or replace by turn id). */
  recordTurn(trace: TurnTrace): void {
    this.ensureLoaded();
    const idx = this.turns.findIndex((t) => t.turnId === trace.turnId);
    if (idx >= 0) this.turns[idx] = trace;
    else this.turns.push(trace);
    this.trimInMemory();
    this.appendLine({ type: 'turn', trace });
    this.maybeCompact();
  }

  /** Record a download state change (started / ready / failed). */
  recordDownload(download: TraceDownload): void {
    this.ensureLoaded();
    this.downloads.push(download);
    this.trimInMemory();
    this.appendLine({ type: 'download', download });
    this.maybeCompact();
  }

  private ensureLoaded(): void {
    if (!this.loaded) this.load();
  }

  private trimInMemory(): void {
    if (this.turns.length > TRACE_MAX_TURNS) {
      this.turns = this.turns.slice(this.turns.length - TRACE_MAX_TURNS);
    }
    if (this.downloads.length > TRACE_MAX_DOWNLOADS) {
      this.downloads = this.downloads.slice(this.downloads.length - TRACE_MAX_DOWNLOADS);
    }
  }

  private appendLine(line: TraceLine): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, JSON.stringify(line) + '\n', 'utf-8');
    } catch {
      // Tracing must never break the chat.
    }
  }

  /** Rewrite the file once it grows far past the caps, so it stays small. */
  private maybeCompact(): void {
    let lines = 0;
    try {
      lines = fs.readFileSync(this.filePath, 'utf-8').split('\n').length;
    } catch {
      return;
    }
    if (lines <= TRACE_MAX_TURNS + TRACE_MAX_DOWNLOADS + 200) return;
    try {
      const out = [
        ...this.turns.map((trace) => JSON.stringify({ type: 'turn', trace })),
        ...this.downloads.map((download) => JSON.stringify({ type: 'download', download })),
      ].join('\n');
      fs.writeFileSync(this.filePath, out ? out + '\n' : '', 'utf-8');
    } catch {
      // Best effort only.
    }
  }
}
