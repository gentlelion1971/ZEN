// Generic messaging-channel contract (v0.2.38, WeChat gateway).
// The core (this contract, routing, allowlist) is channel-agnostic and
// platform-independent; each chat app is ONE thin adapter behind it, so
// Telegram or WhatsApp plug into the same contract later. All code,
// comments, log messages and docs in this project are English only.

/** Channels OpenBuddy can talk on. One adapter per channel. */
export type ChannelId = 'wechat';

/** What kind of message arrived. v1 answers text; images and other
 *  kinds get a short plain reply instead of an agent turn. */
export type ChannelMessageKind = 'text' | 'image' | 'other';

export interface ChannelMessage {
  /** Server message id (dedup key). */
  id: string;
  channel: ChannelId;
  accountId: string;
  /** The sender's id on that channel (a WeChat user id). */
  fromId: string;
  /** Display name when the channel provides one; often just the id. */
  fromName?: string;
  /** Plain text of the message ('' for non-text kinds). */
  text: string;
  kind: ChannelMessageKind;
  /** Epoch ms the message arrived. */
  ts: number;
  /** Opaque per-sender context the channel needs to reply in-thread. */
  contextToken?: string;
}

export type ChannelStatusValue =
  | 'off'
  | 'qr-waiting'
  | 'scanning'
  | 'verify-needed'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export interface ChannelStatus {
  channel: ChannelId;
  status: ChannelStatusValue;
  /** Plain-language detail, e.g. what the user must do next. */
  detail: string;
  accountId?: string;
  userId?: string;
  lastEventAt?: number;
}

/** What an adapter must do. The adapter owns the channel protocol
 *  (login, polling, sending); the app owns routing and the allowlist. */
export interface ChannelAdapter {
  id: ChannelId;
  getStatus(): ChannelStatus;
  onMessage(cb: (msg: ChannelMessage) => void): () => void;
  onStatus(cb: (status: ChannelStatus) => void): () => void;
  /** Start the channel (reconnect with a saved login when there is one). */
  start(): Promise<void>;
  /** Stop polling and disconnect. Keeps the saved login. */
  stop(): Promise<void>;
  /** Send a text message to a sender on this channel. */
  sendText(
    toId: string,
    text: string,
    opts?: { contextToken?: string },
  ): Promise<{ ok: boolean; messageId?: string; error?: string }>;
}

/** A message the app sends proactively (a scheduled job, a notification). */
export interface ChannelSendTarget {
  channel: ChannelId;
  accountId: string;
  toId: string;
}
