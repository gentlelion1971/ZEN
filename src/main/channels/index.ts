// Channel registry (v0.2.38): one adapter per chat app, all behind the
// generic contract in channel.ts. Today only WeChat exists; Telegram or
// WhatsApp register here the same way later.
// All code, comments, log messages and docs in this project are English only.

import type { ChannelAdapter, ChannelId } from './channel.js';

const adapters = new Map<ChannelId, ChannelAdapter>();

export function registerChannelAdapter(adapter: ChannelAdapter): void {
  adapters.set(adapter.id, adapter);
}

export function getChannelAdapter(id: ChannelId): ChannelAdapter | undefined {
  return adapters.get(id);
}

export function listChannelAdapters(): ChannelAdapter[] {
  return [...adapters.values()];
}

export async function startAllChannels(): Promise<void> {
  for (const adapter of adapters.values()) {
    try {
      await adapter.start();
    } catch {
      // One channel failing to start must never block the others.
    }
  }
}

export async function stopAllChannels(): Promise<void> {
  for (const adapter of adapters.values()) {
    try {
      await adapter.stop();
    } catch {
      // Stopping must succeed even when a channel is already down.
    }
  }
}
