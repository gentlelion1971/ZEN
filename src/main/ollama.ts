import { ollamaResidency } from './model-residency.js';
// Ollama client (local LLM backend). Talks to the Ollama HTTP API.
// Default model: qwen3:14b (about 9 GB VRAM). Supports tool calling.
// All code, comments, log messages and docs in this project are English only.

import { createBoundedLineFramer } from './vendor/openclaw/bounded-line-framer.js';

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OllamaToolCall[];
}

export interface OllamaToolCall {
  function: {
    name: string;
    arguments: Record<string, unknown>;
  };
}

export interface OllamaToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * Normalize a raw OLLAMA_HOST value into a fetchable base URL.
 * OLLAMA_HOST is a server-side setting ("listen on all interfaces" when it
 * is 0.0.0.0), so users sometimes set exactly that — but as a client address
 * 0.0.0.0 has no scheme and no port and fetch() throws. Map it to
 * 127.0.0.1, add a missing scheme, and default the port to 11434.
 */
export function normalizeOllamaBaseUrl(raw?: string): string {
  const fallback = 'http://127.0.0.1:11434';
  const value = (raw ?? '').trim();
  if (!value) return fallback;
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return fallback;
  }
  if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1';
  if (!url.port) url.port = '11434';
  return url.toString().replace(/\/$/, '');
}

export function ollamaBaseUrl(): string {
  return normalizeOllamaBaseUrl(process.env.OLLAMA_HOST);
}

export async function ollamaAvailable(baseUrl = ollamaBaseUrl()): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function listOllamaModels(baseUrl = ollamaBaseUrl()): Promise<string[]> {
  const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Ollama returned ${res.status}`);
  const data = (await res.json()) as { models?: { name: string }[] };
  return (data.models ?? []).map((m) => m.name);
}

export interface ChatStreamOptions {
  model: string;
  messages: OllamaMessage[];
  tools?: OllamaToolDef[];
  /** Qwen3 thinking mode. When true the model reasons step by step first. */
  think?: boolean;
  /** Context window for this call (v0.2.37). Defaults to
   *  DEFAULT_NUM_CTX. Ollama's own default is 2048 tokens — with no
   *  `options` sent at all, a long user text plus the system prompt
   *  plus the full chat history silently overflowed it and the model
   *  lost the instruction (2026-12-01: a long text + "translate into
   *  Chinese" was answered with English analysis instead of a
   *  translation). */
  numCtx?: number;
  requireDone?: boolean;
  onToken?: (token: string) => void;
  /** Streamed thinking deltas (only when think is on). */
  onThinking?: (token: string) => void;
  baseUrl?: string;
  signal?: AbortSignal;
}

/** One parsed /api/chat stream event. Exported for unit tests. */
export interface ParsedChatEvent {
  content: string;
  thinking: string;
  toolCalls: OllamaToolCall[];
}

/** Pull the content, thinking and tool calls out of one /api/chat stream
 *  event. Qwen3 sends its reasoning in `message.thinking` when thinking
 *  mode is on; earlier versions of this client ignored that field, so the
 *  model "thought" invisibly and the user saw no thinking mode at all. */
export function parseOllamaChatEvent(evt: {
  message?: { content?: string; thinking?: string; tool_calls?: OllamaToolCall[] };
}): ParsedChatEvent {
  return {
    content: evt.message?.content ?? '',
    thinking: evt.message?.thinking ?? '',
    toolCalls: evt.message?.tool_calls ?? [],
  };
}


/** The local model sometimes emits a tool call as XML text instead of a
 *  structured tool call, and Ollama's own parser then rejects it with a
 *  raw "XML syntax error ... element <function> closed by </parameter>"
 *  (owner Windows demo crash, 2026-12-17). That raw parser text must
 *  never become the final answer, and the intended call is usually
 *  recoverable: Qwen-style blocks look like
 *  <function=name><parameter=key>value</parameter></function>, with
 *  variants for the name/parameter attributes and mismatched or missing
 *  closing tags. Extract what is unambiguous; the agent loop retries
 *  with correction feedback for anything else. Pure, unit-tested. */
export class OllamaXmlToolCallError extends Error {
  readonly partialContent: string;
  constructor(partialContent = '') {
    super('Ollama: malformed XML tool call');
    this.name = 'OllamaXmlToolCallError';
    this.partialContent = partialContent;
  }
}

export function isOllamaXmlToolCallError(error: unknown): boolean {
  if (error instanceof OllamaXmlToolCallError) return true;
  const text = error instanceof Error ? error.message : String(error ?? '');
  return /XML syntax error|malformed XML tool call|element <function>|closed by <\/parameter>/i.test(text);
}

function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function coerceXmlValue(raw: string): unknown {
  const value = decodeXmlText(raw).trim();
  if (!value) return '';
  if (/^[{["]/.test(value) || /^(true|false|null|-?\d+(\.\d+)?)$/.test(value)) {
    try { return JSON.parse(value); } catch { /* keep the plain text */ }
  }
  return value;
}

export interface XmlToolCallExtraction {
  toolCalls: OllamaToolCall[];
  /** Content with the extracted XML blocks removed. */
  content: string;
}

export function parseXmlToolCalls(text: string): XmlToolCallExtraction {
  const source = String(text ?? '');
  const toolCalls: OllamaToolCall[] = [];
  const spans: Array<[number, number]> = [];
  const openRe = /<function(?:\s*=\s*"?([\w.-]+)"?|\s+name\s*=\s*"([\w.-]+)")?\s*>/g;
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(source)) !== null) {
    const start = match.index;
    const bodyStart = start + match[0].length;
    const nextOpen = source.indexOf('<function', bodyStart);
    const closeIdx = source.indexOf('</function>', bodyStart);
    let bodyEnd: number;
    let spanEnd: number;
    if (closeIdx !== -1 && (nextOpen === -1 || closeIdx < nextOpen)) {
      bodyEnd = closeIdx;
      spanEnd = closeIdx + '</function>'.length;
    } else if (nextOpen !== -1) {
      bodyEnd = nextOpen;
      spanEnd = nextOpen;
    } else {
      bodyEnd = source.length;
      spanEnd = source.length;
    }
    // A wrapping <tool_call> ... </tool_call> belongs to the same block.
    const wrapperEnd = source.slice(spanEnd).match(/^\s*<\/tool_call>/);
    if (wrapperEnd) spanEnd += wrapperEnd[0].length;
    const body = source.slice(bodyStart, bodyEnd);
    let name = match[1] ?? match[2] ?? '';
    if (!name) {
      const nameTag = body.match(/<name>\s*([\w.-]+)\s*<\/name>/);
      if (nameTag) name = nameTag[1];
    }
    if (!name) continue;
    const args: Record<string, unknown> = {};
    const jsonBlock = body.match(/<(?:arguments|parameters)>\s*(\{[\s\S]*?\})\s*<\/(?:arguments|parameters)>/);
    if (jsonBlock) {
      try { Object.assign(args, JSON.parse(jsonBlock[1])); } catch { /* fall through to parameters */ }
    }
    if (!Object.keys(args).length) {
      const paramRe = /<parameter(?:\s*=\s*"?([\w.-]+)"?|\s+name\s*=\s*"([\w.-]+)")\s*>/g;
      let param: RegExpExecArray | null;
      while ((param = paramRe.exec(body)) !== null) {
        const key = param[1] ?? param[2];
        const valueStart = param.index + param[0].length;
        const rest = body.slice(valueStart);
        const endMatch = rest.match(/<\/parameter>|<parameter[\s=>]|<\/function>|<\/tool_call>/);
        const rawValue = endMatch ? rest.slice(0, endMatch.index) : rest;
        args[key] = coerceXmlValue(rawValue);
      }
    }
    if (!Object.keys(args).length) {
      const trimmed = body.replace(/<name>[\s\S]*?<\/name>/, '').trim();
      if (trimmed.startsWith('{')) {
        try { Object.assign(args, JSON.parse(trimmed)); } catch { /* not JSON arguments */ }
      }
    }
    toolCalls.push({ function: { name, arguments: args } });
    spans.push([start, spanEnd]);
    openRe.lastIndex = Math.max(openRe.lastIndex, spanEnd);
  }
  if (!toolCalls.length) return { toolCalls, content: source };
  let content = '';
  let cursor = 0;
  for (const [start, end] of spans) {
    content += source.slice(cursor, start);
    cursor = end;
  }
  content += source.slice(cursor);
  return { toolCalls, content: content.replace(/<\/?tool_call>/g, '').trim() };
}

/** Stream one chat turn. Returns the assistant text, any tool calls the
 *  model requested, and the thinking text (empty unless think is on).
 *  Qwen3 emits tool calls in the final message. */
// Never forward provider bodies, prompts or machine paths into chat or logs.
export async function ollamaBadRequest(response:Response){
  const fallback='The model service rejected the request format.';
  const reader=response.body?.getReader();
  if(!reader)return fallback;
  try{
    const {value}=await reader.read();
    if(!value||value.length>4096)return fallback;
    const message=JSON.parse(new TextDecoder().decode(value)).error;
    if(typeof message!=='string')return fallback;
    if(/does not support tools|tool calling.*unsupported/i.test(message))return 'This model does not support tool calls.';
    if(/does not support thinking|think.*unsupported/i.test(message))return 'This model does not support thinking mode.';
    if(/context length|context window/i.test(message))return 'The request exceeds the model context window.';
    if(/XML syntax error|element <function>|closed by <\/parameter>/i.test(message))return 'Malformed XML tool call.';
    if(/json schema|invalid format/i.test(message))return 'The model service rejected the structured output schema.';
    return fallback;
  }catch{return fallback;}
  finally{await reader.cancel().catch(()=>{});}
}

export async function ollamaChatStream(opts: ChatStreamOptions): Promise<{
  content: string;
  toolCalls: OllamaToolCall[];
  thinking: string;
}> {
  const baseUrl = opts.baseUrl ?? ollamaBaseUrl();
  return ollamaResidency.use({base:baseUrl,model:opts.model,signal:opts.signal},
    keepAlive => streamWithLease(opts,baseUrl,keepAlive));
}

async function streamWithLease(opts: ChatStreamOptions, baseUrl: string, keepAlive?: number | string) {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: opts.model,
      keep_alive: keepAlive,
      messages: opts.messages,
      tools: opts.tools && opts.tools.length > 0 ? opts.tools : undefined,
      stream: true,
      think: opts.think,
      // v0.2.37: explicit context window (see DEFAULT_NUM_CTX) — the
      // old code sent no `options` at all, so Ollama used its 2048
      // default and silently truncated long turns.
      options: { num_ctx: opts.numCtx ?? numCtxForModel(opts.model) },
    }),
    signal: opts.signal,
  });
  if(res.status===400)throw Error('Ollama chat failed (400). '+await ollamaBadRequest(res));
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Ollama chat failed (${res.status}). Is Ollama running with model ${opts.model}?`);
  }
  const reader = res.body.getReader();
  // Limit each JSON record, not the entire answer. Tool arguments can be
  // larger than text deltas. No action may run from an incomplete stream.
  const framer = createBoundedLineFramer(4 * 1024 * 1024, 'Ollama: stream record exceeds 4 MiB');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let content = '';
  let emittedContent = 0;
  let thinking = '';
  let toolCalls: OllamaToolCall[] = [];
  let completed = false;
  const strict = opts.requireDone || Boolean(opts.tools?.length);
  try {
    while (!completed) {
      const { done, value } = await reader.read();
      opts.signal?.throwIfAborted();
      if (done && !framer.pendingByteLength) break;
      // Some servers omit the final LF. Parse the remaining bytes exactly once.
      const bytes = done ? Buffer.from('\n') : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      for (const frame of framer.push(bytes)) {
        let evt: Parameters<typeof parseOllamaChatEvent>[0] & {
          done?: boolean; done_reason?: string; error?: string;
        };
        try {
          const line = decoder.decode(frame);
          if (!line.trim()) continue;
          evt = JSON.parse(line);
        } catch {
          // Parser exceptions may include private model output.
          throw new Error('Ollama: malformed stream record');
        }
        if (!evt || typeof evt !== 'object' || Array.isArray(evt) ||
            (evt.done !== undefined && typeof evt.done !== 'boolean') ||
            (evt.message !== undefined && (!evt.message || typeof evt.message !== 'object' || Array.isArray(evt.message)))) {
          throw new Error('Ollama: invalid stream event');
        }
        if (evt.error) {
          if (isOllamaXmlToolCallError(evt.error)) throw new OllamaXmlToolCallError(content);
          throw new Error(`Ollama: ${evt.error}`);
        }
        const parsed = parseOllamaChatEvent(evt);
        if (typeof parsed.content !== 'string' || typeof parsed.thinking !== 'string' || !Array.isArray(parsed.toolCalls)) {
          throw new Error('Ollama: invalid stream message');
        }
        if (parsed.toolCalls.length) toolCalls = parsed.toolCalls;
        if (evt.done_reason === 'length' && (strict || toolCalls.length)) throw new Error('Ollama: output truncated');
        if (parsed.content) {
          content += parsed.content;
          if (opts.tools?.length) {
            // Hold back a possible XML tool-call block (and a trailing
            // partial tag) so raw <function> markup never streams into
            // the chat; the cleaned remainder flushes at completion.
            let safeEnd = content.length;
            for (const marker of ['<function', '<tool_call']) {
              const idx = content.indexOf(marker, emittedContent);
              if (idx !== -1) safeEnd = Math.min(safeEnd, idx);
            }
            const tail = content.slice(emittedContent, safeEnd);
            const partial = tail.match(/<\/?[a-z_]*$/);
            if (partial && ('<function'.startsWith(partial[0]) || '</function'.startsWith(partial[0]) ||
                '<tool_call'.startsWith(partial[0]) || '</tool_call'.startsWith(partial[0]))) safeEnd -= partial[0].length;
            if (safeEnd > emittedContent) {
              opts.onToken?.(content.slice(emittedContent, safeEnd));
              emittedContent = safeEnd;
            }
          } else {
            opts.onToken?.(parsed.content);
            emittedContent = content.length;
          }
        }
        if (parsed.thinking) {
          thinking += parsed.thinking;
          opts.onThinking?.(parsed.thinking);
        }
        if (evt.done) {
          completed = true;
          break;
        }
      }
      if (done) break;
    }
    if ((strict || toolCalls.length) && !completed) throw new Error('Ollama: incomplete stream');
  } finally {
    framer.clear();
    // Retire at the protocol boundary even if the server keeps the socket open.
    try { await reader.cancel?.(); } catch { /* Keep the original stream error. */ }
    reader.releaseLock?.();
  }
  opts.signal?.throwIfAborted();
  if (content.includes('<function')) {
    const extracted = parseXmlToolCalls(content);
    if (extracted.toolCalls.length) {
      if (!toolCalls.length) toolCalls = extracted.toolCalls;
      content = extracted.content;
    }
  }
  if (emittedContent < content.length) opts.onToken?.(content.slice(emittedContent));
  return { content, toolCalls, thinking };
}

/** Map a raw Ollama chat failure to plain language (v0.2.35).
 *
 *  The old catch-all hid the real cause: ANY status became "the chat
 *  model couldn't be reached — it may have been removed". A 404 and a
 *  500 are different failures with different fixes, and the user saw
 *  the wrong one on 2026-12-01 (the model was unloaded for a draw
 *  and never came back — a load failure, not a removed model):
 *  - 404: the model is installed but not loaded (stopped for a draw,
 *    or Ollama restarted). It is being reloaded — retry in a moment.
 *  - 500: the GPU runner failed to start the model (CUDA / driver).
 *    Restarting the PC is the fix that worked on 2026-11-30.
 *  - anything else: keep the old "couldn't be reached" line.
 *  Returns null when the text is not an Ollama chat failure at all,
 *  so callers can pass other errors through unchanged. Pure,
 *  unit-tested. */
export function mapOllamaChatError(raw: string): { code: number; userMessage: string } | null {
  const match = /Ollama chat failed \((\d+)\)/.exec(raw);
  if (!match) return null;
  const code = Number(match[1]);
  if(code===400){
    const detail=raw.split('Ollama chat failed (400). ')[1];
    return {code,userMessage:'Ollama HTTP 400. '+(detail||'The model service rejected the request.')};
  }
  if (code === 404) {
    return {
      code,
      userMessage:
        'The chat model was not loaded — I am reloading it now. Try sending your message again in a moment.',
    };
  }
  if (code === 500) {
    return {
      code,
      userMessage:
        'The graphics driver failed to start the chat model — try restarting the PC, then send your message again.',
    };
  }
  return {
    code,
    userMessage:
      "The chat model couldn't be reached — it may have been removed while the turn was running. Try sending your message again.",
  };
}

/** Default context window for local Ollama chat calls (v0.2.37).
 *
 *  VRAM math for the user's card (RTX 3060, 12 GB) with qwen3:14b
 *  (Q4_K_M, ~9.3 GB of weights): the KV cache costs about 160 KB
 *  per token (40 layers x 8 KV heads x 128 head-dim x 2 bytes x 2
 *  for K+V), so 8192 tokens cost ~1.3 GB and the loaded model totals
 *  ~10.6 GB — inside 12 GB with room for CUDA overhead. 16384
 *  tokens would cost ~2.6 GB (~11.9 GB total) — too tight once the
 *  picture pipeline or anything else also holds VRAM. The old code
 *  sent no `options` at all, so Ollama used its 2048-token default:
 *  a long user text plus the system prompt plus the full history
 *  overflowed it silently and the model lost the instruction. */
export const DEFAULT_NUM_CTX = 8192;

/** Context window by model size (owner demo, 2026-12-17: long history
 *  stopped the turn at 8192). qwen3.5:9b-class models (<=10B) get 16384:
 *  ~6.6 GB weights + KV cache still fits a 12 GB RTX 3060. Larger tags
 *  (14B+) stay at 8192 where KV cache would crowd VRAM. Unknown tags
 *  keep the safe default. Compaction (agent-context.ts) still bounds
 *  every step, so a bigger window is headroom, not a crutch. */
export function numCtxForModel(model: string): number {
  const size = /:(\d+(?:\.\d+)?)b\b/i.exec(String(model ?? ''));
  if (size && Number(size[1]) <= 10) return 16384;
  return DEFAULT_NUM_CTX;
}

/** Tokens held back for the model's reply when trimming history
 *  (v0.2.37): the input must leave room for the answer, or the
 *  model stops mid-sentence. */
export const CHAT_REPLY_RESERVE_TOKENS = 1500;

/** Rough token estimate for a piece of text (v0.2.37). Deliberately
 *  conservative, never exact: CJK characters (Chinese, Japanese,
 *  Korean) cost about one token each; Latin text costs about one
 *  token per four characters. Used only for sizing chunks and
 *  trimming history — an overestimate wastes a little context, an
 *  underestimate would overflow it. Pure, unit-tested. */
export function estimateTokens(text: string): number {
  const value = String(text ?? '');
  if (!value) return 0;
  let cjk = 0;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
      (code >= 0x3400 && code <= 0x4dbf) || // CJK Extension A
      (code >= 0x3040 && code <= 0x30ff) || // Hiragana + Katakana
      (code >= 0xac00 && code <= 0xd7af) || // Hangul syllables
      (code >= 0xff00 && code <= 0xffef) // Full-width forms
    ) {
      cjk += 1;
    }
  }
  return Math.ceil(cjk + (value.length - cjk) / 4);
}

/** Trim a message list to fit the context window (v0.2.37). The
 *  system prompt and the current user message (the LAST message)
 *  are never dropped; older history is dropped oldest-first until
 *  the estimated total fits numCtx minus the reply reserve. Returns
 *  a new array — system messages first, then the kept history in
 *  its original order. Pure, unit-tested. */
export function trimHistoryForContext(
  messages: OllamaMessage[],
  opts?: { numCtx?: number; replyReserveTokens?: number },
): OllamaMessage[] {
  const budget = (opts?.numCtx ?? DEFAULT_NUM_CTX) - (opts?.replyReserveTokens ?? CHAT_REPLY_RESERVE_TOKENS);
  const system = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');
  let total = system.reduce((n, m) => n + estimateTokens(m.content), 0);
  const kept: OllamaMessage[] = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const msg = rest[i];
    const cost = estimateTokens(msg.content);
    // The last message is the current user message — it is never
    // dropped, even when it alone exceeds the budget (the caller
    // still sends it; a too-long single message is handled by the
    // deterministic paths, e.g. chunked translation).
    if (i === rest.length - 1 || total + cost <= budget) {
      kept.unshift(msg);
      total += cost;
    } else {
      break;
    }
  }
  return [...system, ...kept];
}
