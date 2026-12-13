// Tencent iLink HTTP client for the WeChat channel (v0.2.38).
// The wire shape follows the public protocol of Tencent's own
// `@tencent-weixin/openclaw-weixin` plugin (MIT): QR login, long-poll
// message delivery, and sending over the iLink bot API at
// https://ilinkai.weixin.qq.com. This is an independent implementation
// written for OpenBuddy — no plugin code is vendored or imported.
// All code, comments, log messages and docs in this project are English only.

import crypto from 'node:crypto';

/** iLink bot API base. */
export const ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com';
/** iLink-App-Id header value (the plugin's package.json ilink_appid). */
export const ILINK_APP_ID = 'bot';
/** bot_type for get_bot_qrcode (this channel build). */
export const ILINK_BOT_TYPE = '3';
/** Client-side timeout for long-poll requests (getUpdates, QR status). */
export const LONG_POLL_TIMEOUT_MS = 35_000;
/** Client-side timeout for regular API requests (send, upload URL). */
export const API_TIMEOUT_MS = 15_000;
/** Client-side timeout for lightweight requests (getConfig, typing). */
export const CONFIG_TIMEOUT_MS = 10_000;

/** QR login status values reported by get_qrcode_status. */
export type QrStatus =
  | 'wait'
  | 'scaned'
  | 'confirmed'
  | 'expired'
  | 'scaned_but_redirect'
  | 'need_verifycode'
  | 'verify_code_blocked'
  | 'binded_redirect';

export interface QrCodeResponse {
  qrcode: string;
  qrcode_img_content: string;
}

export interface QrStatusResponse {
  status: QrStatus;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  /** The user id of the person who scanned the QR code (the owner). */
  ilink_user_id?: string;
  /** New host to redirect polling to when status is scaned_but_redirect. */
  redirect_host?: string;
}

export interface BaseInfo {
  channel_version?: string;
  bot_agent?: string;
}

/** Item kinds inside a message (proto MessageItemType). */
export const MessageItemType = {
  NONE: 0,
  TEXT: 1,
  IMAGE: 2,
  VOICE: 3,
  FILE: 4,
  VIDEO: 5,
  TOOL_CALL_START: 11,
  TOOL_CALL_RESULT: 12,
} as const;

/** Message direction (proto MessageType). */
export const MessageType = {
  NONE: 0,
  USER: 1,
  BOT: 2,
} as const;

/** Message state (proto MessageState). */
export const MessageState = {
  NEW: 0,
  GENERATING: 1,
  FINISH: 2,
} as const;

export interface MessageItem {
  type?: number;
  create_time_ms?: number;
  update_time_ms?: number;
  is_completed?: boolean;
  /** uint64 on the wire; parsed losslessly as a string. */
  msg_id?: string;
  text_item?: { text?: string };
  image_item?: { url?: string };
  voice_item?: { text?: string; playtime?: number };
  file_item?: { file_name?: string };
  video_item?: { play_length?: number };
}

/** One message from getUpdates (proto WeixinMessage). */
export interface WeixinMessage {
  seq?: number;
  /** uint64 on the wire; parsed losslessly as a string. */
  message_id?: string;
  from_user_id?: string;
  to_user_id?: string;
  client_id?: string;
  create_time_ms?: number;
  update_time_ms?: number;
  delete_time_ms?: number;
  session_id?: string;
  group_id?: string;
  message_type?: number;
  message_state?: number;
  item_list?: MessageItem[];
  context_token?: string;
  run_id?: string;
}

export interface GetUpdatesResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WeixinMessage[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
}

export interface SendMessageResp {
  /** uint64 on the wire; parsed losslessly as a string. */
  message_id?: string;
  ret?: number;
  errmsg?: string;
}

export interface GetConfigResp {
  ret?: number;
  errmsg?: string;
  /** Base64-encoded typing ticket for sendTyping. */
  typing_ticket?: string;
}

export type FetchFn = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/**
 * iLink-App-ClientVersion: uint32 encoded as 0x00MMNNPP —
 * major<<16 | minor<<8 | patch. e.g. "0.2.38" -> 0x00000226.
 */
export function buildClientVersion(version: string): number {
  const parts = version.split('.').map((p) => parseInt(p, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  const patch = parts[2] ?? 0;
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

/** Default `bot_agent` value when nothing is configured. */
export const DEFAULT_BOT_AGENT = 'OpenBuddy';

/**
 * Sanitize a user-supplied `botAgent` value into a wire-safe string
 * (UA-style `Name/Version` tokens, ASCII only, at most 256 bytes).
 * Invalid tokens are dropped silently; falls back to OpenBuddy.
 */
export function sanitizeBotAgent(raw: string | undefined): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_BOT_AGENT;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_BOT_AGENT;
  const productRe = /^[A-Za-z0-9_.\-]{1,32}\/[A-Za-z0-9_.+\-]{1,32}$/;
  const commentCharRe = /^[\x20-\x27\x2A-\x7E]{1,64}$/;
  const rawTokens = trimmed.split(/\s+/);
  const tokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i];
    if (tok.startsWith('(') && !tok.endsWith(')')) {
      let acc = tok;
      while (i + 1 < rawTokens.length && !acc.endsWith(')')) {
        i += 1;
        acc += ' ' + rawTokens[i];
      }
      tokens.push(acc);
    } else {
      tokens.push(tok);
    }
  }
  const accepted: string[] = [];
  let pendingProduct: string | null = null;
  for (const tok of tokens) {
    if (tok.startsWith('(') && tok.endsWith(')')) {
      const inner = tok.slice(1, -1);
      if (pendingProduct && commentCharRe.test(inner)) {
        accepted.push(`${pendingProduct} (${inner})`);
        pendingProduct = null;
      } else if (pendingProduct) {
        accepted.push(pendingProduct);
        pendingProduct = null;
      }
      continue;
    }
    if (pendingProduct) {
      accepted.push(pendingProduct);
      pendingProduct = null;
    }
    if (productRe.test(tok)) pendingProduct = tok;
  }
  if (pendingProduct) accepted.push(pendingProduct);
  if (accepted.length === 0) return DEFAULT_BOT_AGENT;
  const joined = accepted.join(' ');
  if (Buffer.byteLength(joined, 'utf-8') <= 256) return joined;
  const truncated: string[] = [];
  let len = 0;
  for (const t of accepted) {
    const add = (truncated.length === 0 ? 0 : 1) + Buffer.byteLength(t, 'utf-8');
    if (len + add > 256) break;
    truncated.push(t);
    len += add;
  }
  return truncated.length > 0 ? truncated.join(' ') : DEFAULT_BOT_AGENT;
}

/** Build the `base_info` payload included in every API request. */
export function buildBaseInfo(channelVersion: string, botAgent?: string): BaseInfo {
  return {
    channel_version: channelVersion,
    bot_agent: sanitizeBotAgent(botAgent),
  };
}

/** X-WECHAT-UIN header: random uint32 -> decimal string -> base64. */
export function randomWechatUin(randomBytes?: (n: number) => Buffer): string {
  const bytes = randomBytes ? randomBytes(4) : crypto.randomBytes(4);
  const uint32 = bytes.readUInt32BE(0);
  return Buffer.from(String(uint32), 'utf-8').toString('base64');
}

function buildCommonHeaders(channelVersion: string): Record<string, string> {
  return {
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': String(buildClientVersion(channelVersion)),
  };
}

function buildHeaders(opts: {
  channelVersion: string;
  botAgent?: string;
  token?: string;
  randomBytes?: (n: number) => Buffer;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': randomWechatUin(opts.randomBytes),
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': String(buildClientVersion(opts.channelVersion)),
  };
  if (opts.token?.trim()) {
    headers.Authorization = `Bearer ${opts.token.trim()}`;
  }
  return headers;
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

/** Classify a fetch-level error for logging / diagnostics. */
export function classifyFetchError(err: unknown): {
  type: 'dns' | 'tcp' | 'tls' | 'timeout' | 'unknown';
  description: string;
  code?: string;
} {
  if (err instanceof Error && err.name === 'AbortError') {
    return { type: 'timeout', description: 'request timeout' };
  }
  const cause = (err as NodeJS.ErrnoException)?.cause;
  const causeCode = (cause as { code?: string })?.code ?? '';
  const causeStr = String(cause ?? err ?? '') + ' ' + String(causeCode);
  const matchedCode = causeCode || (typeof cause === 'string' ? cause : '');
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(causeStr)) {
    return {
      type: 'dns',
      description: 'DNS resolution failed, check DNS configuration',
      ...(matchedCode ? { code: matchedCode } : {}),
    };
  }
  if (/ECONNREFUSED/i.test(causeStr)) {
    return { type: 'tcp', description: 'TCP connection refused', ...(matchedCode ? { code: matchedCode } : {}) };
  }
  if (/UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH/i.test(causeStr)) {
    return { type: 'tcp', description: 'TCP connection timeout or unreachable', ...(matchedCode ? { code: matchedCode } : {}) };
  }
  if (/UND_ERR_SOCKET|SSL|TLS|CERT|UNABLE_TO_VERIFY|DEPTH_ZERO/i.test(causeStr)) {
    return { type: 'tls', description: 'TLS handshake error', ...(matchedCode ? { code: matchedCode } : {}) };
  }
  return { type: 'unknown', description: 'network request failed' };
}

const LOSSLESS_ID_FIELDS = new Set(['message_id', 'msg_id', 'svr_id']);

/**
 * Parse a Weixin JSON body, quoting uint64 message identifiers before
 * JSON.parse sees them — otherwise ids above 2^53 lose precision and
 * dedup / quoting silently breaks. Only rewrites actual object
 * properties, never matching text inside JSON strings.
 */
export function parseWeixinJson<T>(rawText: string): T {
  let output = '';
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index++];
      continue;
    }
    const stringStart = index;
    index++;
    let escaped = false;
    while (index < rawText.length) {
      const char = rawText[index++];
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        break;
      }
    }
    const stringToken = rawText.slice(stringStart, index);
    output += stringToken;
    let cursor = index;
    while (/\s/.test(rawText[cursor] ?? '')) cursor++;
    if (rawText[cursor] !== ':') continue;
    let key: unknown;
    try {
      key = JSON.parse(stringToken);
    } catch {
      continue;
    }
    if (typeof key !== 'string' || !LOSSLESS_ID_FIELDS.has(key)) continue;
    output += rawText.slice(index, cursor + 1);
    cursor++;
    while (/\s/.test(rawText[cursor] ?? '')) {
      output += rawText[cursor++];
    }
    const numberStart = cursor;
    if (rawText[cursor] === '-') cursor++;
    while (/\d/.test(rawText[cursor] ?? '')) cursor++;
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === '-')) {
      output += `"${rawText.slice(numberStart, cursor)}"`;
      index = cursor;
    } else {
      index = numberStart;
    }
  }
  return JSON.parse(output) as T;
}

export interface IlinkClientOptions {
  /** App version string, e.g. "0.2.38" — encoded into iLink-App-ClientVersion. */
  channelVersion: string;
  botAgent?: string;
  fetchFn?: FetchFn;
  randomBytes?: (n: number) => Buffer;
}

async function postJson<T>(opts: {
  client: IlinkClientOptions;
  baseUrl: string;
  endpoint: string;
  body: string;
  token?: string;
  timeoutMs?: number;
  label: string;
  abortSignal?: AbortSignal;
}): Promise<T> {
  const fetchFn = opts.client.fetchFn ?? (globalThis.fetch as unknown as FetchFn);
  const base = ensureTrailingSlash(opts.baseUrl);
  const url = new URL(opts.endpoint, base).toString();
  const headers = buildHeaders({
    channelVersion: opts.client.channelVersion,
    botAgent: opts.client.botAgent,
    token: opts.token,
    randomBytes: opts.client.randomBytes,
  });
  const controller = new AbortController();
  const t =
    opts.timeoutMs !== undefined ? setTimeout(() => controller.abort(), opts.timeoutMs) : undefined;
  const onExternalAbort = () => controller.abort();
  if (opts.abortSignal) {
    if (opts.abortSignal.aborted) controller.abort();
    else opts.abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers,
      body: opts.body,
      signal: controller.signal,
    });
    if (t !== undefined) clearTimeout(t);
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`${opts.label} ${res.status}: ${rawText.slice(0, 200)}`);
    }
    return parseWeixinJson<T>(rawText);
  } catch (err) {
    if (t !== undefined) clearTimeout(t);
    throw err;
  } finally {
    if (opts.abortSignal) opts.abortSignal.removeEventListener('abort', onExternalAbort);
  }
}

async function getJson<T>(opts: {
  client: IlinkClientOptions;
  baseUrl: string;
  endpoint: string;
  timeoutMs?: number;
  label: string;
}): Promise<T> {
  const fetchFn = opts.client.fetchFn ?? (globalThis.fetch as unknown as FetchFn);
  const base = ensureTrailingSlash(opts.baseUrl);
  const url = new URL(opts.endpoint, base).toString();
  const controller = opts.timeoutMs !== undefined ? new AbortController() : undefined;
  const t =
    controller != null && opts.timeoutMs !== undefined
      ? setTimeout(() => controller.abort(), opts.timeoutMs)
      : undefined;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: buildCommonHeaders(opts.client.channelVersion),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (t !== undefined) clearTimeout(t);
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`${opts.label} ${res.status}: ${rawText.slice(0, 200)}`);
    }
    return JSON.parse(rawText) as T;
  } catch (err) {
    if (t !== undefined) clearTimeout(t);
    throw err;
  }
}

/** Request a login QR code. Returns the code id and the login link to encode. */
export async function fetchQrCode(
  client: IlinkClientOptions,
  opts: { baseUrl?: string; botType?: string; localTokenList?: string[] } = {},
): Promise<QrCodeResponse> {
  return postJson<QrCodeResponse>({
    client,
    baseUrl: opts.baseUrl ?? ILINK_BASE_URL,
    endpoint: `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(opts.botType ?? ILINK_BOT_TYPE)}`,
    body: JSON.stringify({ local_token_list: opts.localTokenList ?? [] }),
    timeoutMs: API_TIMEOUT_MS,
    label: 'fetchQrCode',
  });
}

/** Long-poll the login status for a QR code. A client-side timeout is
 *  normal for long-poll and comes back as "wait" so the caller retries. */
export async function pollQrStatus(
  client: IlinkClientOptions,
  opts: { baseUrl?: string; qrcode: string; verifyCode?: string },
): Promise<QrStatusResponse> {
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(opts.qrcode)}`;
  if (opts.verifyCode) {
    endpoint += `&verify_code=${encodeURIComponent(opts.verifyCode)}`;
  }
  try {
    return await getJson<QrStatusResponse>({
      client,
      baseUrl: opts.baseUrl ?? ILINK_BASE_URL,
      endpoint,
      timeoutMs: LONG_POLL_TIMEOUT_MS,
      label: 'pollQrStatus',
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { status: 'wait' };
    }
    // A gateway timeout or other network error is also "wait" — the
    // caller keeps polling instead of failing the whole login.
    return { status: 'wait' };
  }
}

/** Long-poll for new messages. A client-side timeout returns an empty
 *  response so the caller simply retries — normal for long-poll. */
export async function getUpdates(
  client: IlinkClientOptions,
  opts: { baseUrl: string; token?: string; getUpdatesBuf?: string; timeoutMs?: number; abortSignal?: AbortSignal },
): Promise<GetUpdatesResp> {
  const timeout = opts.timeoutMs ?? LONG_POLL_TIMEOUT_MS;
  try {
    return await postJson<GetUpdatesResp>({
      client,
      baseUrl: opts.baseUrl,
      endpoint: 'ilink/bot/getupdates',
      body: JSON.stringify({
        get_updates_buf: opts.getUpdatesBuf ?? '',
        base_info: buildBaseInfo(client.channelVersion, client.botAgent),
      }),
      token: opts.token,
      timeoutMs: timeout,
      label: 'getUpdates',
      abortSignal: opts.abortSignal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ret: 0, msgs: [], get_updates_buf: opts.getUpdatesBuf };
    }
    throw err;
  }
}

function generateClientId(): string {
  return `openbuddy-weixin-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/** Send one text message downstream; returns the server message id. */
export async function sendTextMessage(
  client: IlinkClientOptions,
  opts: { baseUrl: string; token?: string; to: string; text: string; contextToken?: string },
): Promise<{ messageId?: string; serverMessageId?: string }> {
  const clientId = generateClientId();
  const resp = await postJson<SendMessageResp>({
    client,
    baseUrl: opts.baseUrl,
    endpoint: 'ilink/bot/sendmessage',
    body: JSON.stringify({
      msg: {
        from_user_id: '',
        to_user_id: opts.to,
        client_id: clientId,
        message_type: MessageType.BOT,
        message_state: MessageState.FINISH,
        item_list: opts.text ? [{ type: MessageItemType.TEXT, text_item: { text: opts.text } }] : undefined,
        context_token: opts.contextToken ?? undefined,
      },
      base_info: buildBaseInfo(client.channelVersion, client.botAgent),
    }),
    token: opts.token,
    timeoutMs: API_TIMEOUT_MS,
    label: 'sendMessage',
  });
  if (resp.ret && resp.ret !== 0) {
    throw new Error(`sendMessage ret=${resp.ret} errmsg=${resp.errmsg ?? '(none)'}`);
  }
  return { messageId: clientId, serverMessageId: resp.message_id };
}

/** Fetch bot config (includes the typing ticket) for a user. */
export async function getConfig(
  client: IlinkClientOptions,
  opts: { baseUrl: string; token?: string; ilinkUserId: string; contextToken?: string },
): Promise<GetConfigResp> {
  return postJson<GetConfigResp>({
    client,
    baseUrl: opts.baseUrl,
    endpoint: 'ilink/bot/getconfig',
    body: JSON.stringify({
      ilink_user_id: opts.ilinkUserId,
      context_token: opts.contextToken,
      base_info: buildBaseInfo(client.channelVersion, client.botAgent),
    }),
    token: opts.token,
    timeoutMs: CONFIG_TIMEOUT_MS,
    label: 'getConfig',
  });
}

/** Send a typing indicator to a user (1 = typing, 2 = cancel). */
export async function sendTyping(
  client: IlinkClientOptions,
  opts: { baseUrl: string; token?: string; ilinkUserId: string; typingTicket?: string; status?: number },
): Promise<void> {
  await postJson<unknown>({
    client,
    baseUrl: opts.baseUrl,
    endpoint: 'ilink/bot/sendtyping',
    body: JSON.stringify({
      ilink_user_id: opts.ilinkUserId,
      typing_ticket: opts.typingTicket,
      status: opts.status ?? 1,
      base_info: buildBaseInfo(client.channelVersion, client.botAgent),
    }),
    token: opts.token,
    timeoutMs: CONFIG_TIMEOUT_MS,
    label: 'sendTyping',
  });
}

/** Tell Weixin this channel client is starting. */
export async function notifyStart(
  client: IlinkClientOptions,
  opts: { baseUrl: string; token?: string },
): Promise<void> {
  await postJson<unknown>({
    client,
    baseUrl: opts.baseUrl,
    endpoint: 'ilink/bot/msg/notifystart',
    body: JSON.stringify({ base_info: buildBaseInfo(client.channelVersion, client.botAgent) }),
    token: opts.token,
    timeoutMs: CONFIG_TIMEOUT_MS,
    label: 'notifyStart',
  });
}

/** Tell Weixin this channel client is stopping. */
export async function notifyStop(
  client: IlinkClientOptions,
  opts: { baseUrl: string; token?: string },
): Promise<void> {
  await postJson<unknown>({
    client,
    baseUrl: opts.baseUrl,
    endpoint: 'ilink/bot/msg/notifystop',
    body: JSON.stringify({ base_info: buildBaseInfo(client.channelVersion, client.botAgent) }),
    token: opts.token,
    timeoutMs: CONFIG_TIMEOUT_MS,
    label: 'notifyStop',
  });
}
