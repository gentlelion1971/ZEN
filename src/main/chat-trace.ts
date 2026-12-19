// Chat trace: the per-turn record of HOW ZEN solved a problem.
//
// One TurnTrace per user turn, keyed by the user message id (the natural
// turn key). The trace is built in the main process while the turn runs
// (thinking stream, tool calls, created files, plan, outcome) and persisted
// to turn-traces.jsonl by trace-store.ts, so past turns survive a chat
// switch and an app restart. Downloads are recorded as separate events
// (they happen outside any single turn) and attached to a trace when the
// download finished inside that turn's time window.
//
// Pure module: no Electron, no fs. The renderer imports the types and
// the pure helpers only; trace-store.ts owns the file format.
// The TurnTrace shape is mirrored in src/preload/preload.ts (the preload
// cannot import from src/main — its tsconfig rootDir is src/preload);
// keep the two in sync.
import { deriveTaskState, type TaskState } from './task-state.js';
export type { TaskState } from './task-state.js';

/** Minimal message shape buildOutline needs — both the store's
 *  MessageRow and the preload's ChatMessage satisfy it. */
export interface OutlineMessage {
  id: string;
  role: string;
  content: string;
}

export type TraceToolResult = 'ok' | 'failed' | 'denied';
export type TraceDownloadState = 'started' | 'downloading' | 'ready' | 'failed';
export type TraceOutcome = 'running' | 'done' | 'stopped' | 'error';
export type TraceDownloadKind = 'vision' | 'browser' | 'voice' | 'model' | 'ocr' | 'image';

export interface TraceToolCall {
  name: string;
  ok: boolean;
  error?: string;
  durationMs?: number;
  ts: number;
}

export interface TraceDownload {
  kind: TraceDownloadKind;
  label: string;
  state: TraceDownloadState;
  message?: string;
  ts: number;
}

export interface TraceCreatedFile {
  name: string;
  path: string;
  ts: number;
}

/** One model lifecycle event in a turn (v0.2.35): which model was
 *  loaded, offloaded, reloaded, or found not ready yet — in plain
 *  words, with a timestamp. The user asked (2026-12-01 screenshot)
 *  why the trace panel never said which model was offloaded for a
 *  picture or which model/tool was loaded for the task: the picture
 *  path unloads qwen3:14b with `ollama stop` to free VRAM and reloads
 *  it after the draw, but neither step emitted a trace event.
 *  - loaded: the model served this turn (chat model after the heal,
 *    vision model for a photo, picture model when a draw starts).
 *  - offloaded: the model was unloaded from VRAM (`ollama stop`) to
 *    make room — e.g. the chat model before a picture draw.
 *  - reloaded: the model was loaded back after the draw (the warm-up
 *    after the picture).
 *  - waiting: the model is not ready yet (still downloading, engine
 *    being checked/repaired) — the turn could not use it. */
export type TraceModelEventKind = 'loaded' | 'offloaded' | 'reloaded' | 'waiting';

export interface TraceModelEvent {
  kind: TraceModelEventKind;
  name: string;
  detail: string;
  ts: number;
}

/** Which code path produced the turn's answer (v0.2.35): the
 *  deterministic main-process gate (a picture/email early answer —
 *  the chat model was never called) or the chat model itself. The
 *  2026-12-01 report showed the same old "still downloading"
 *  sentence in a screenshot and nobody could tell from the trace
 *  which build or code path had answered that turn. Unset for turns
 *  that produced no answer (heal failure, stopped before answering)
 *  and for traces persisted before v0.2.35. */
export type TraceAnswerSource = 'model' | 'deterministic';

export interface TurnPlan {
  kind: string;
  thinking: boolean;
  model: string;
  reason: string;
}

export interface TurnTrace {
  turnId: string;
  chatId: string;
  question: string;
  plan: TurnPlan;
  thinking: string;
  /** Latest tool/action progress line (owner 2026-12-17): actions live
   *  in the right panel only, as ONE coalesced updating line — never
   *  appended spam in the main chat. Absent on older traces. */
  progress?: string;
  tools: TraceToolCall[];
  downloads: TraceDownload[];
  files: TraceCreatedFile[];
  /** Model lifecycle events for this turn (v0.2.35), in order. Older
   *  persisted traces have no field at all — the renderer treats a
   *  missing array as "not recorded", never as "nothing happened". */
  models: TraceModelEvent[];
  /** Which code path produced the answer (v0.2.35); unset while the
   *  turn is still running and for turns that produced no answer. */
  answerSource?: TraceAnswerSource;
  /** The app version that ran this turn (v0.2.35, e.g. "0.2.35") —
   *  so a turn's trace says which build answered it. Unset for
   *  traces persisted before v0.2.35. */
  appVersion?: string;
  startedAt: number;
  endedAt: number | null;
  outcome: TraceOutcome;
  /** Authoritative unified task lifecycle (Stage 6); absent on old traces. */
  taskState?: TaskState;
  error?: string;
}

export interface OutlineTurn {
  userMessageId: string;
  answerMessageId: string | null;
  question: string;
  index: number;
}

export const THINKING_MAX_CHARS = 4000;
export const QUESTION_MAX_CHARS = 64;
export const TRACE_MAX_TURNS = 500;
export const TRACE_MAX_DOWNLOADS = 500;

/** Strip the attachment context blocks the renderer prepends to the saved
 *  user message, so the outline shows the question the user actually typed. */
export function stripContextBlocks(content: string): string {
  let text = content;
  // <photo:...> lines and [Uploaded document ...] blocks are added by
  // ChatView.send() before the user's own text.
  text = text.replace(/^<photo:[^>]*>\s*/gm, '');
  text = text.replace(/^\[Uploaded document[^\]]*\][^\n]*\n?/gm, '');
  text = text.replace(/^\[Text file[^\]]*\][^\n]*\n?/gm, '');
  return text.trim();
}

/** Short one-line question snippet for the outline. */
export function questionSnippet(content: string, maxChars = QUESTION_MAX_CHARS): string {
  const stripped = stripContextBlocks(content);
  // Supplied source material plus a short edge instruction: the
  // instruction is the question, not the article's first line (owner
  // 2026-12-18 trace title showed article text for a translate+draw
  // request). Prefer a short final line when the message is long.
  if (stripped.length > maxChars * 4) {
    const lastLine = stripped.slice(stripped.lastIndexOf('\n') + 1).replace(/\s+/g, ' ').trim();
    if (lastLine && lastLine.length <= 160) {
      return lastLine.length <= maxChars ? lastLine
        : lastLine.slice(0, maxChars - 1).trimEnd() + '…';
    }
  }
  const text = stripped.replace(/\s+/g, ' ').trim();
  if (!text) return '(empty question)';
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars - 1).trimEnd() + '…';
}

export function newTurnTrace(
  turnId: string,
  chatId: string,
  question: string,
  plan: TurnPlan,
  startedAt = Date.now(),
): TurnTrace {
  return {
    turnId,
    chatId,
    question: questionSnippet(question),
    plan,
    thinking: '',
    tools: [],
    downloads: [],
    files: [],
    models: [],
    startedAt,
    endedAt: null,
    outcome: 'running',
    taskState: 'running',
  };
}

export function traceAddTool(trace: TurnTrace, tool: TraceToolCall): TurnTrace {
  return { ...trace, tools: [...trace.tools, tool] };
}

/** Append one model lifecycle event (v0.2.35). A trace loaded from
 *  disk before v0.2.35 has no models array — treat it as empty. */
export function traceAddModel(trace: TurnTrace, event: TraceModelEvent): TurnTrace {
  const models = trace.models ?? [];
  // Collapse consecutive duplicate lifecycle events for the same
  // model (owner 2026-12-18: qwen3.5:9b listed twice as Loaded at
  // the same second, inflating MODELS (4)). The latest detail wins;
  // a later state change (offloaded/reloaded) is a new event.
  const last = models.at(-1);
  if (last && last.name === event.name && last.kind === event.kind) {
    return { ...trace, models: [...models.slice(0, -1), event] };
  }
  return { ...trace, models: [...models, event] };
}

/** Distinct models named in a trace's lifecycle events - the panel
 *  heading counts models, not events. */
export function traceModelCount(trace: TurnTrace): number {
  return new Set((trace.models ?? []).map((m) => m.name)).size;
}

/** Record which code path produced the turn's answer (v0.2.35). */
export function traceSetAnswerSource(trace: TurnTrace, source: TraceAnswerSource): TurnTrace {
  return { ...trace, answerSource: source };
}

/** Plain-language reason no tool ran in this turn (v0.2.35) — never
 *  a bare "(0)". A picture turn whose model was not ready yet says
 *  so; any other picture turn with no tool says the picture could
 *  not be drawn yet; an ordinary turn says the chat model answered
 *  alone. Returns null when a tool DID run (no reason needed). */
export function noToolReason(trace: TurnTrace): string | null {
  if (trace.tools.length > 0) return null;
  const waiting = (trace.models ?? []).find((m) => m.kind === 'waiting');
  if (waiting) return `No tool ran — ${waiting.name} is not ready yet.`;
  if (trace.plan.kind === 'image') return 'No tool ran — the picture could not be drawn yet.';
  return 'No tools used — answered from the chat model alone.';
}

/** Set the single coalesced progress line (right panel only). Each new
 *  progress message replaces the previous one, so a file search scanning
 *  390,000 files shows one updating line, not hundreds of appended lines. */
export function traceSetProgress(trace: TurnTrace, message: string): TurnTrace {
  const progress = message.trim().slice(0, 2000);
  if (!progress || progress === trace.progress) return trace;
  return { ...trace, progress };
}

/** Progress-template key: same words with different numbers are the same
 *  updating line (e.g. "File search: 367000 files scanned"). */
function progressTemplate(line: string): string {
  return line.replace(/[0-9][0-9,.]*/g, '#').trim();
}

export function traceAddThinking(trace: TurnTrace, chunk: string): TurnTrace {
  // Defense in depth: a repeated progress-style line replaces the last
  // line instead of appending, whichever path emitted it.
  let thinking = trace.thinking;
  const lines = chunk.split('\n');
  for (const line of lines) {
    if (!line) { if (!thinking.endsWith('\n')) thinking += '\n'; continue; }
    const prevEnd = thinking.endsWith('\n') ? thinking.length - 1 : thinking.length;
    const prevStart = thinking.lastIndexOf('\n', prevEnd - 1) + 1;
    const prev = thinking.slice(prevStart, prevEnd);
    if (prev && progressTemplate(prev) === progressTemplate(line) && prev !== line) {
      thinking = thinking.slice(0, prevStart) + line + '\n';
    } else {
      thinking += line + '\n';
    }
  }
  return { ...trace, thinking: thinking.slice(-THINKING_MAX_CHARS) };
}

/** Replace the model named in the trace plan — the send-time heal may
 *  switch models after the trace was created, and the panel must name
 *  the model that actually answered. Pure function. */
export function traceSetPlanModel(trace: TurnTrace, model: string): TurnTrace {
  return { ...trace, plan: { ...trace.plan, model } };
}

export function traceAddFile(trace: TurnTrace, file: TraceCreatedFile): TurnTrace {
  return { ...trace, files: [...trace.files, file] };
}

export function traceSetTaskState(trace: TurnTrace, taskState: TaskState): TurnTrace {
  return { ...trace, taskState };
}

export function traceFinish(
  trace: TurnTrace,
  outcome: Exclude<TraceOutcome, 'running'>,
  error?: string,
  endedAt = Date.now(),
  taskState?: TaskState,
): TurnTrace {
  // A finished turn has no live progress: clearing it keeps the
  // panel from showing "Checking remaining steps..." beside Done
  // (owner 2026-12-18).
  return { ...trace, outcome, error, endedAt, progress: undefined,
    taskState: taskState ?? deriveTaskState({ outcome, toolErrors: trace.tools.map(t => t.error) }) };
}

/** Downloads that happened while this turn was running. */
export function downloadsInWindow(
  downloads: TraceDownload[],
  startedAt: number,
  endedAt: number | null,
): TraceDownload[] {
  const end = endedAt ?? Date.now();
  return downloads.filter((d) => d.ts >= startedAt && d.ts <= end);
}

export function withDownloads(trace: TurnTrace, downloads: TraceDownload[]): TurnTrace {
  return { ...trace, downloads: downloadsInWindow(downloads, trace.startedAt, trace.endedAt) };
}

/** Build the Q&A outline from a chat's stored messages. One outline item
 *  per user turn, in order; the answer is the first assistant message after
 *  the user message (a turn still running has no answer yet). Optimistic
 *  error bubbles (id "err-…") and non-chat roles are skipped. */
export function buildOutline(messages: OutlineMessage[]): OutlineTurn[] {
  const turns: OutlineTurn[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      turns.push({
        userMessageId: m.id,
        answerMessageId: null,
        question: questionSnippet(m.content),
        index: turns.length,
      });
    } else if (m.role === 'assistant' && turns.length > 0) {
      const last = turns[turns.length - 1];
      if (last.answerMessageId === null && !m.id.startsWith('err-')) {
        last.answerMessageId = m.id;
      }
    }
  }
  return turns;
}

export function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s % 60)} s`;
}
