// Inbound channel routing (v0.2.38): the allowlist-first core that every
// chat channel (WeChat today, Telegram or WhatsApp later) routes through.
// The router never answers a stranger: an unknown or pending sender gets
// no reply at all, only a notification for the user to approve or block
// them. An approved sender gets one agent turn per message, in arrival
// order, and the agent's reply is sent back on the same channel.
// All code, comments, log messages and docs in this project are English only.

import type { ChannelMessage } from './channel.js';

export interface ChannelRouterDeps {
  getAccount: () => { accountId: string } | null;
  getSenderStatus: (accountId: string, senderId: string) => 'approved' | 'pending' | 'blocked' | undefined;
  addPendingSender: (accountId: string, senderId: string, senderName: string) => void;
  notifyPendingSender: (senderId: string, senderName: string) => void;
  getOrCreateChatId: (senderId: string, senderName: string) => string;
  runTurn: (chatId: string, text: string) => Promise<void>;
  getLatestAssistantReply: (chatId: string) => string;
  sendText: (toId: string, text: string, opts?: { contextToken?: string }) => Promise<{ ok: boolean; error?: string }>;
  /** Called after an inbound turn finishes, so the UI can show the
   *  new/updated chat (the sidebar only reloads on view or selection
   *  change, so a chat created by an inbound message would otherwise
   *  stay invisible until the user navigates away and back). */
  onChatUpdated?: (chatId: string) => void;
  log: (line: string) => void;
}

/** Short plain reply for pictures, voice and files: v1 reads text only. */
export const CHANNEL_NON_TEXT_REPLY =
  'I got your message, but I can only read text over WeChat in this version — pictures, voice and files are not supported yet. Please send it as text.';
/** Sent back when a turn produced no answer at all. */
export const CHANNEL_TURN_FAILED_REPLY = 'Sorry, I could not answer that right now. Please try again in a moment.';

export function createChannelRouter(deps: ChannelRouterDeps) {
  /** Turns run one at a time per sender, in arrival order. */
  const chains = new Map<string, Promise<void>>();

  return async function routeMessage(msg: ChannelMessage): Promise<void> {
    const account = deps.getAccount();
    if (!account) return;
    const status = deps.getSenderStatus(account.accountId, msg.fromId);
    if (status === 'blocked') return;
    if (!status || status === 'pending') {
      if (!status) deps.addPendingSender(account.accountId, msg.fromId, msg.fromName ?? '');
      deps.notifyPendingSender(msg.fromId, msg.fromName ?? '');
      return;
    }
    const prev = chains.get(msg.fromId) ?? Promise.resolve();
    const run = prev
      .then(async () => {
        if (msg.kind !== 'text') {
          await deps.sendText(msg.fromId, CHANNEL_NON_TEXT_REPLY, { contextToken: msg.contextToken });
          return;
        }
        const chatId = deps.getOrCreateChatId(msg.fromId, msg.fromName ?? msg.fromId);
        await deps.runTurn(chatId, msg.text);
        const reply = deps.getLatestAssistantReply(chatId);
        await deps.sendText(msg.fromId, reply || CHANNEL_TURN_FAILED_REPLY, { contextToken: msg.contextToken });
        deps.onChatUpdated?.(chatId);
      })
      .catch((e: unknown) => {
        deps.log(`Channel reply failed for ${msg.fromId}: ${e instanceof Error ? e.message : String(e)}`);
      });
    chains.set(msg.fromId, run);
  };
}
