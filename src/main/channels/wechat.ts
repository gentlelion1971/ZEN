// WeChat channel adapter (v0.2.38): QR login, long-poll monitor and
// sending over the Tencent iLink bot API. The adapter owns the channel
// protocol only — routing, the allowlist and the agent turn live in the
// app (main.ts) and the tools (tools/channels.ts), behind the generic
// channel contract in channel.ts, so another chat app plugs in later.
// The bot token is a secret: it is stored through the injected
// setToken/getToken (production: Windows Credential Manager via
// credentials.ts) and is never written to a plain file or a log.
// All code, comments, log messages and docs in this project are English only.

import {
  ILINK_BASE_URL,
  fetchQrCode,
  getUpdates,
  notifyStart,
  notifyStop,
  pollQrStatus,
  sendTextMessage,
  MessageType,
  MessageItemType,
  type FetchFn,
  type WeixinMessage,
} from './wechat-ilink.js';
import type { ChannelAdapter, ChannelMessage, ChannelMessageKind, ChannelStatus, ChannelStatusValue } from './channel.js';

export interface WeChatAccountRecord {
  accountId: string;
  userId: string;
  baseUrl: string;
}

export type WeChatLoginPhase =
  | 'idle'
  | 'waiting'
  | 'scanning'
  | 'verify-needed'
  | 'expired'
  | 'connected'
  | 'already-connected'
  | 'error';

export interface WeChatLoginState {
  phase: WeChatLoginPhase;
  detail: string;
  qrUrl?: string;
  sessionKey?: string;
}

export interface WeChatAdapterDeps {
  getToken: () => string | null;
  setToken: (token: string) => void;
  deleteToken: () => void;
  getAccount: () => WeChatAccountRecord | null;
  saveAccount: (account: WeChatAccountRecord) => void;
  deleteAccount: () => void;
  getSyncBuf: () => string;
  saveSyncBuf: (buf: string) => void;
  channelVersion: string;
  botAgent?: string;
  fetchFn?: FetchFn;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randomBytes?: (n: number) => Buffer;
  /** Called for diagnostics (never with tokens or message bodies). */
  log?: (line: string) => void;
}

const LOGIN_TTL_MS = 5 * 60_000;
const LOGIN_DEADLINE_MS = 8 * 60_000;
const MAX_QR_REFRESHES = 3;
const MAX_CONSECUTIVE_FAILURES = 3;
const BACKOFF_DELAY_MS = 30_000;
const RETRY_DELAY_MS = 2_000;
const SEEN_IDS_CAP = 1000;
/** Server error code for a stale/expired session (ilink errcode -14). */
const STALE_TOKEN_ERRCODE = -14;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new Error('aborted'));
      },
      { once: true },
    );
  });
}

/**
 * Normalize one wire message into a channel message, or null when the
 * app must ignore it: group chats (out of scope in v1), the bot's own
 * messages, messages from the owner's own id (sent from another
 * device), and messages with no content at all.
 */
export function normalizeWeixinMessage(
  msg: WeixinMessage,
  ownUserId: string | undefined,
): ChannelMessage | null {
  if (msg.group_id) return null;
  if (msg.message_type === MessageType.BOT) return null;
  const fromId = (msg.from_user_id ?? '').trim();
  if (!fromId) return null;
  if (ownUserId && fromId === ownUserId) return null;
  const items = msg.item_list ?? [];
  const text = items
    .filter((i) => i.type === MessageItemType.TEXT)
    .map((i) => i.text_item?.text ?? '')
    .join('');
  const kind: ChannelMessageKind = text.trim()
    ? 'text'
    : items.some((i) => i.type === MessageItemType.IMAGE)
      ? 'image'
      : items.length > 0
        ? 'other'
        : 'other';
  if (kind === 'other' && items.length === 0) return null;
  return {
    id: msg.message_id ?? `${fromId}:${msg.create_time_ms ?? 0}`,
    channel: 'wechat',
    accountId: '',
    fromId,
    text,
    kind,
    ts: msg.create_time_ms ?? Date.now(),
    contextToken: msg.context_token,
  };
}

export class WeChatAdapter implements ChannelAdapter {
  readonly id = 'wechat' as const;
  private deps: WeChatAdapterDeps;
  private status: ChannelStatus;
  private loginState: WeChatLoginState = { phase: 'idle', detail: '' };
  private messageListeners: Array<(msg: ChannelMessage) => void> = [];
  private statusListeners: Array<(s: ChannelStatus) => void> = [];
  private monitorAbort: AbortController | null = null;
  private monitorRunning = false;
  private loginAbort: AbortController | null = null;
  private loginSession: { sessionKey: string; qrcode: string; qrUrl: string; startedAt: number } | null = null;
  private pendingVerifyCode: string | undefined;
  private seenIds = new Set<string>();
  private seenOrder: string[] = [];

  constructor(deps: WeChatAdapterDeps) {
    this.deps = deps;
    this.status = {
      channel: 'wechat',
      status: 'off',
      detail: 'Not connected. Scan the QR code in Settings → WeChat to connect.',
    };
  }

  getStatus(): ChannelStatus {
    return { ...this.status };
  }

  getLoginState(): WeChatLoginState {
    return { ...this.loginState };
  }

  onMessage(cb: (msg: ChannelMessage) => void): () => void {
    this.messageListeners.push(cb);
    return () => {
      this.messageListeners = this.messageListeners.filter((f) => f !== cb);
    };
  }

  onStatus(cb: (s: ChannelStatus) => void): () => void {
    this.statusListeners.push(cb);
    return () => {
      this.statusListeners = this.statusListeners.filter((f) => f !== cb);
    };
  }

  private setStatus(status: ChannelStatusValue, detail: string): void {
    this.status = {
      channel: 'wechat',
      status,
      detail,
      accountId: this.deps.getAccount()?.accountId,
      userId: this.deps.getAccount()?.userId,
      lastEventAt: this.deps.now?.() ?? Date.now(),
    };
    const snapshot = { ...this.status };
    this.statusListeners.forEach((cb) => {
      try {
        cb(snapshot);
      } catch {
        // A listener must never break the adapter.
      }
    });
  }

  private setLoginState(next: WeChatLoginState): void {
    this.loginState = { ...next };
  }

  private log(line: string): void {
    try {
      this.deps.log?.(`[wechat] ${line}`);
    } catch {
      // Logging must never break the adapter.
    }
  }

  private client() {
    return {
      channelVersion: this.deps.channelVersion,
      botAgent: this.deps.botAgent,
      fetchFn: this.deps.fetchFn,
      randomBytes: this.deps.randomBytes,
    };
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    const fn = this.deps.sleep ?? defaultSleep;
    return fn(ms, signal);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Start a QR login. Returns the login link to encode as a QR code.
   *  The poll loop runs in the background; the UI polls getLoginState. */
  async startLogin(): Promise<{ qrUrl: string; sessionKey: string; alreadyConnected?: boolean }> {
    if (this.status.status === 'connected') {
      return { qrUrl: '', sessionKey: '', alreadyConnected: true };
    }
    const now = this.now();
    if (this.loginSession && now - this.loginSession.startedAt < LOGIN_TTL_MS && this.loginState.qrUrl) {
      return { qrUrl: this.loginState.qrUrl, sessionKey: this.loginSession.sessionKey };
    }
    // A previous login attempt is over — stop its poll loop first.
    this.loginAbort?.abort();
    const existingToken = this.deps.getToken();
    const qr = await fetchQrCode(this.client(), {
      localTokenList: existingToken ? [existingToken] : [],
    });
    const sessionKey = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    this.loginSession = { sessionKey, qrcode: qr.qrcode, qrUrl: qr.qrcode_img_content, startedAt: now };
    this.pendingVerifyCode = undefined;
    this.setLoginState({
      phase: 'waiting',
      detail: 'Scan this QR code with WeChat on your phone.',
      qrUrl: qr.qrcode_img_content,
      sessionKey,
    });
    this.setStatus('qr-waiting', 'Waiting for you to scan the QR code with WeChat on your phone.');
    const abort = new AbortController();
    this.loginAbort = abort;
    void this.pollLoginLoop(abort.signal).catch((e: unknown) => {
      this.log(`login loop ended: ${e instanceof Error ? e.message : String(e)}`);
    });
    return { qrUrl: qr.qrcode_img_content, sessionKey };
  }

  /** Submit the number shown on the phone (need_verifycode step). */
  submitVerifyCode(code: string): boolean {
    const trimmed = code.trim();
    if (!trimmed) return false;
    this.pendingVerifyCode = trimmed;
    return true;
  }

  private async pollLoginLoop(signal: AbortSignal): Promise<void> {
    const session = this.loginSession;
    if (!session) return;
    const deadline = this.now() + LOGIN_DEADLINE_MS;
    let currentBaseUrl = ILINK_BASE_URL;
    let qrRefreshes = 0;
    while (!signal.aborted && this.now() < deadline) {
      // need_verifycode: wait until the user submits a code instead
      // of hammering the status endpoint.
      if (this.loginState.phase === 'verify-needed' && !this.pendingVerifyCode) {
        try {
          await this.sleep(1000, signal);
        } catch {
          return;
        }
        continue;
      }
      const res = await pollQrStatus(this.client(), {
        baseUrl: currentBaseUrl,
        qrcode: session.qrcode,
        verifyCode: this.pendingVerifyCode,
      });
      if (signal.aborted) return;
      switch (res.status) {
        case 'wait':
          break;
        case 'scaned':
          this.pendingVerifyCode = undefined;
          this.setLoginState({ phase: 'scanning', detail: 'QR code scanned — confirm the login on your phone.', qrUrl: session.qrUrl, sessionKey: session.sessionKey });
          this.setStatus('scanning', 'QR code scanned — confirm the login on your phone.');
          break;
        case 'need_verifycode': {
          const wrongBefore = Boolean(this.pendingVerifyCode);
          this.pendingVerifyCode = undefined;
          this.setLoginState({
            phase: 'verify-needed',
            detail: wrongBefore
              ? 'That number did not match — enter the number shown on your phone.'
              : 'Enter the number shown on your phone to finish connecting.',
            qrUrl: session.qrUrl,
            sessionKey: session.sessionKey,
          });
          this.setStatus('verify-needed', 'Enter the number shown on your phone to finish connecting.');
          break;
        }
        case 'expired': {
          qrRefreshes += 1;
          if (qrRefreshes > MAX_QR_REFRESHES) {
            this.loginSession = null;
            this.setLoginState({ phase: 'error', detail: 'The QR code expired several times. Please try again.' });
            this.setStatus('error', 'The QR code expired several times. Please try again.');
            return;
          }
          try {
            const qr = await fetchQrCode(this.client(), {});
            session.qrcode = qr.qrcode;
            session.qrUrl = qr.qrcode_img_content;
            session.startedAt = this.now();
            this.setLoginState({ phase: 'waiting', detail: 'The QR code expired — a new one is shown. Scan it with WeChat on your phone.', qrUrl: qr.qrcode_img_content, sessionKey: session.sessionKey });
            this.setStatus('qr-waiting', 'The QR code expired — a new one is shown. Scan it with WeChat on your phone.');
          } catch (e) {
            this.loginSession = null;
            this.setLoginState({ phase: 'error', detail: `Could not refresh the QR code: ${e instanceof Error ? e.message : String(e)}` });
            this.setStatus('error', 'Could not refresh the QR code. Check the network and try again.');
            return;
          }
          break;
        }
        case 'verify_code_blocked': {
          this.pendingVerifyCode = undefined;
          qrRefreshes += 1;
          if (qrRefreshes > MAX_QR_REFRESHES) {
            this.loginSession = null;
            this.setLoginState({ phase: 'error', detail: 'Too many wrong numbers. Please wait a while and try again.' });
            this.setStatus('error', 'Too many wrong numbers. Please wait a while and try again.');
            return;
          }
          try {
            const qr = await fetchQrCode(this.client(), {});
            session.qrcode = qr.qrcode;
            session.qrUrl = qr.qrcode_img_content;
            session.startedAt = this.now();
            this.setLoginState({ phase: 'waiting', detail: 'Too many wrong numbers — a new QR code is shown. Scan it with WeChat on your phone.', qrUrl: qr.qrcode_img_content, sessionKey: session.sessionKey });
            this.setStatus('qr-waiting', 'Too many wrong numbers — a new QR code is shown.');
          } catch {
            this.loginSession = null;
            this.setLoginState({ phase: 'error', detail: 'Could not refresh the QR code. Check the network and try again.' });
            this.setStatus('error', 'Could not refresh the QR code. Check the network and try again.');
            return;
          }
          break;
        }
        case 'scaned_but_redirect': {
          if (res.redirect_host) {
            currentBaseUrl = `https://${res.redirect_host}`;
            this.log(`login polling redirected to ${res.redirect_host}`);
          }
          break;
        }
        case 'binded_redirect': {
          // This bot is already bound to this app — the saved login
          // is still valid, so there is nothing new to store.
          this.loginSession = null;
          this.setLoginState({ phase: 'already-connected', detail: 'This WeChat account is already connected — no need to log in again.' });
          if (this.deps.getToken()) {
            await this.start();
          } else {
            this.setStatus('off', 'This WeChat account is already connected, but no login was saved. Scan the QR code to connect.');
          }
          return;
        }
        case 'confirmed': {
          if (!res.ilink_bot_id) {
            this.loginSession = null;
            this.setLoginState({ phase: 'error', detail: 'Login was confirmed but the server sent no account id.' });
            this.setStatus('error', 'Login was confirmed but the server sent no account id. Please try again.');
            return;
          }
          if (res.bot_token) this.deps.setToken(res.bot_token);
          this.deps.saveAccount({
            accountId: res.ilink_bot_id,
            userId: res.ilink_user_id ?? '',
            baseUrl: res.baseurl ?? ILINK_BASE_URL,
          });
          this.loginSession = null;
          this.setLoginState({ phase: 'connected', detail: 'Connected to WeChat.' });
          await this.start();
          return;
        }
      }
      try {
        await this.sleep(1000, signal);
      } catch {
        return;
      }
    }
    if (!signal.aborted && this.loginSession) {
      this.loginSession = null;
      this.setLoginState({ phase: 'error', detail: 'Login timed out. Please try again.' });
      this.setStatus('error', 'Login timed out. Please try again.');
    }
  }

  /** Start the monitor (reconnect with a saved login when there is one). */
  async start(): Promise<void> {
    if (this.monitorRunning) return;
    const token = this.deps.getToken();
    const account = this.deps.getAccount();
    if (!token || !account) {
      this.setStatus('off', 'Not connected. Scan the QR code in Settings → WeChat to connect.');
      return;
    }
    this.setStatus('connecting', 'Connecting to WeChat…');
    try {
      await notifyStart(this.client(), { baseUrl: account.baseUrl, token });
    } catch (e) {
      this.log(`notifyStart failed (continuing): ${e instanceof Error ? e.message : String(e)}`);
    }
    const abort = new AbortController();
    this.monitorAbort = abort;
    this.monitorRunning = true;
    void this.monitorLoop(abort.signal).catch((e: unknown) => {
      this.monitorRunning = false;
      this.log(`monitor ended: ${e instanceof Error ? e.message : String(e)}`);
    });
  }

  private async monitorLoop(signal: AbortSignal): Promise<void> {
    const account = this.deps.getAccount();
    const token = this.deps.getToken();
    if (!account || !token) {
      this.monitorRunning = false;
      this.setStatus('off', 'Not connected. Scan the QR code in Settings → WeChat to connect.');
      return;
    }
    let buf = this.deps.getSyncBuf();
    let consecutiveFailures = 0;
    this.setStatus('connected', 'Connected to WeChat.');
    while (!signal.aborted) {
      try {
        const resp = await getUpdates(this.client(), {
          baseUrl: account.baseUrl,
          token,
          getUpdatesBuf: buf,
          abortSignal: signal,
        });
        if (signal.aborted) return;
        const isApiError =
          (resp.ret !== undefined && resp.ret !== 0) || (resp.errcode !== undefined && resp.errcode !== 0);
        if (isApiError) {
          if (resp.errcode === STALE_TOKEN_ERRCODE || resp.ret === STALE_TOKEN_ERRCODE) {
            this.monitorRunning = false;
            this.setStatus('error', 'The WeChat session expired. Scan the QR code again in Settings → WeChat to reconnect.');
            return;
          }
          consecutiveFailures += 1;
          this.log(`getUpdates failed ret=${resp.ret} errcode=${resp.errcode} (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES})`);
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            consecutiveFailures = 0;
            this.setStatus('reconnecting', 'Connection lost — reconnecting…');
            try {
              await this.sleep(BACKOFF_DELAY_MS, signal);
            } catch {
              return;
            }
          } else {
            try {
              await this.sleep(RETRY_DELAY_MS, signal);
            } catch {
              return;
            }
          }
          continue;
        }
        consecutiveFailures = 0;
        if (this.status.status === 'reconnecting') {
          this.setStatus('connected', 'Connected to WeChat.');
        }
        if (resp.get_updates_buf != null && resp.get_updates_buf !== '') {
          buf = resp.get_updates_buf;
          this.deps.saveSyncBuf(buf);
        }
        for (const raw of resp.msgs ?? []) {
          if (signal.aborted) return;
          const normalized = normalizeWeixinMessage(raw, account.userId);
          if (!normalized) continue;
          normalized.accountId = account.accountId;
          if (this.seenIds.has(normalized.id)) continue;
          this.seenIds.add(normalized.id);
          this.seenOrder.push(normalized.id);
          if (this.seenOrder.length > SEEN_IDS_CAP) {
            const oldest = this.seenOrder.shift();
            if (oldest) this.seenIds.delete(oldest);
          }
          const snapshot = { ...normalized };
          this.messageListeners.forEach((cb) => {
            try {
              cb(snapshot);
            } catch {
              // A listener must never break the monitor.
            }
          });
        }
      } catch (err) {
        if (signal.aborted) return;
        consecutiveFailures += 1;
        this.log(`getUpdates error (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}): ${err instanceof Error ? err.message : String(err)}`);
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          consecutiveFailures = 0;
          this.setStatus('reconnecting', 'Connection lost — reconnecting…');
          try {
            await this.sleep(BACKOFF_DELAY_MS, signal);
          } catch {
            return;
          }
        } else {
          try {
            await this.sleep(RETRY_DELAY_MS, signal);
          } catch {
            return;
          }
        }
      }
    }
    this.monitorRunning = false;
  }

  /** Stop polling and disconnect. Keeps the saved login. */
  async stop(): Promise<void> {
    this.loginAbort?.abort();
    this.loginAbort = null;
    this.loginSession = null;
    this.monitorAbort?.abort();
    this.monitorAbort = null;
    this.monitorRunning = false;
    const account = this.deps.getAccount();
    const token = this.deps.getToken();
    if (account && token) {
      try {
        await notifyStop(this.client(), { baseUrl: account.baseUrl, token });
      } catch {
        // Best-effort: stopping must succeed even when the network is down.
      }
    }
    this.setStatus('off', 'Not connected. Scan the QR code in Settings → WeChat to connect.');
  }

  /** Forget the saved login entirely. */
  async logout(): Promise<void> {
    await this.stop();
    this.deps.deleteToken();
    this.deps.deleteAccount();
    this.deps.saveSyncBuf('');
    this.seenIds.clear();
    this.seenOrder = [];
  }

  async sendText(
    toId: string,
    text: string,
    opts?: { contextToken?: string },
  ): Promise<{ ok: boolean; messageId?: string; error?: string }> {
    const account = this.deps.getAccount();
    const token = this.deps.getToken();
    if (!account || !token) {
      return { ok: false, error: 'WeChat is not connected. Scan the QR code in Settings → WeChat first.' };
    }
    if (this.status.status !== 'connected' && this.status.status !== 'reconnecting') {
      return { ok: false, error: 'WeChat is not connected. Scan the QR code in Settings → WeChat first.' };
    }
    try {
      const res = await sendTextMessage(this.client(), {
        baseUrl: account.baseUrl,
        token,
        to: toId,
        text,
        contextToken: opts?.contextToken,
      });
      return { ok: true, messageId: res.serverMessageId ?? res.messageId };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
