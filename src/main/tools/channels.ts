// Messaging-channel tools (v0.2.38): the orchestrator's way to send a
// message on a connected channel. Sending is an outward action, so the
// runner asks the user to confirm first (like email_send), and the
// recipient must already be approved — a stranger can never be messaged.
// All code, comments, log messages and docs in this project are English only.

import type { ToolDefinition } from './types.js';

export interface ChannelToolDeps {
  isWeChatConnected: () => boolean;
  isWeChatSenderApproved: (senderId: string) => boolean;
  sendWeChatText: (toId: string, text: string) => Promise<{ ok: boolean; error?: string }>;
}

export function createChannelTools(deps: ChannelToolDeps): ToolDefinition[] {
  return [
    {
      name: 'wechat_send',
      description:
        'Send a text message on WeChat to an approved sender. Only call this when the user explicitly asked to send a WeChat message (or a scheduled job the user created says to send one). The recipient must already be approved in Settings → WeChat — sending to a stranger is refused. Never send anything the user did not ask for.',
      parameters: {
        type: 'object',
        properties: {
          to: {
            type: 'string',
            description: 'The WeChat sender id to send to (from the approved list in Settings → WeChat).',
          },
          text: { type: 'string', description: 'The message text to send.' },
        },
        required: ['to', 'text'],
      },
      requiresConfirmation: true,
      handler: async (args) => {
        const to = String(args.to ?? '').trim();
        const text = String(args.text ?? '').trim();
        if (!to) {
          return { ok: false, error: 'I need a WeChat recipient — a sender id from the approved list in Settings → WeChat.' };
        }
        if (!text) {
          return { ok: false, error: 'I need the message text to send on WeChat.' };
        }
        if (!deps.isWeChatConnected()) {
          return { ok: false, error: 'WeChat is not connected. Scan the QR code in Settings → WeChat first.' };
        }
        if (!deps.isWeChatSenderApproved(to)) {
          return {
            ok: false,
            error: 'That sender is not approved in Settings → WeChat. Only approved senders can receive messages — approve them first.',
          };
        }
        const res = await deps.sendWeChatText(to, text);
        if (!res.ok) {
          return { ok: false, error: `Could not send the WeChat message: ${res.error ?? 'unknown error'}` };
        }
        return { ok: true, data: { to, sent: true } };
      },
    },
  ];
}
