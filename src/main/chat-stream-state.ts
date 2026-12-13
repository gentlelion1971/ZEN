// Per-chat stream state for the renderer chat view.
//
// The answering state of a chat (is a turn running, the half-finished
// streamed answer, the streamed thinking text) used to be single
// component-level state in ChatView: one `busy`, one `streaming`, one
// `thinkingText` shared by every chat. That broke the moment the user
// switched chats mid-answer (v0.2.16, user-reported): while chat A was
// still streaming, "+ New chat" opened chat B, and B showed A's
// half-finished text and had every control disabled forever — the
// chatId-change effect only cleared the text when chatId was null, never
// cleared `busy`, and A's `agent:done` (id === A, chatId === B) never
// cleared it either. Stop could not rescue it: it called `chat:stop`
// with B's id, whose abort controller does not exist in the main
// process, and only cleared busy in its catch path.
//
// This module keeps that state per chat id instead: every token, done
// and error event updates the entry for ITS chat id, and the view only
// ever reads the entry of the chat it is showing. Switching chats shows
// the new chat's own state (empty + enabled when it has no running
// turn) and never another chat's partial output; switching back to a
// still-streaming chat shows its live output again from its buffer.
// Switching away never cancels the old chat's turn — the main process
// keeps streaming it and saves the answer there.
//
// The module is framework-free (no React, no Electron) so the unit
// tests can drive the exact user scenario. All updates are immutable
// and idempotent: finishing or stopping a chat that is not running is
// a no-op, so a late `agent:done` can never re-lock the UI or duplicate
// anything. A token that arrives for a finished entry re-marks it
// running — that is the self-heal for the stop-then-send race (Stop
// clears the state, the user sends a new message before the old turn's
// `agent:done` arrives, the late done clears the new turn's flag, and
// the new turn's first token sets it again).
//
// Stop keeps the partial answer (v0.2.19, user-reported): pressing Stop
// only halts generation and gives control back — it must not discard
// what was already output. So `stopChatTurn` sets running=false but
// KEEPS the streamed text (and thinking text) on screen. The main
// process persists the partial as the assistant's message when the turn
// aborts (since v0.2.12), and the following `agent:done` clears the
// buffers via `finishChatTurn` after the message list reloads with the
// saved partial — so the text is shown exactly once, as a normal
// message. A new turn (`startChatTurn`) still resets the buffers.
// All code, comments, log messages and docs in this project are English only.

/** The answering state of one chat. */
export interface ChatStreamEntry {
  /** A turn is currently streaming for this chat. */
  running: boolean;
  /** Half-finished streamed answer text for the current turn. */
  streamed: string;
  /** Streamed thinking text for the current turn. */
  thinking: string;
}

/** Per-chat stream state: one entry per chat id that ever had a turn. */
export interface ChatStreamState {
  entries: Record<string, ChatStreamEntry>;
}

/** The state of a chat with no turn: not running, no partial text. */
export const EMPTY_CHAT_STREAM_ENTRY: ChatStreamEntry = {
  running: false,
  streamed: '',
  thinking: '',
};

export function emptyChatStreamState(): ChatStreamState {
  return { entries: {} };
}

/** The entry for the viewed chat, or the empty entry when it has none. */
export function chatStreamEntry(state: ChatStreamState, chatId: string | null): ChatStreamEntry {
  if (!chatId) return EMPTY_CHAT_STREAM_ENTRY;
  return state.entries[chatId] ?? EMPTY_CHAT_STREAM_ENTRY;
}

/** True when the viewed chat has a turn streaming right now. */
export function isChatRunning(state: ChatStreamState, chatId: string | null): boolean {
  return chatStreamEntry(state, chatId).running;
}

function withEntry(
  state: ChatStreamState,
  chatId: string,
  update: (entry: ChatStreamEntry) => ChatStreamEntry,
): ChatStreamState {
  const prev = state.entries[chatId] ?? EMPTY_CHAT_STREAM_ENTRY;
  const next = update(prev);
  if (next === prev) return state;
  return { entries: { ...state.entries, [chatId]: next } };
}

/** A turn starts in this chat: running, with empty buffers. */
export function startChatTurn(state: ChatStreamState, chatId: string): ChatStreamState {
  return withEntry(state, chatId, () => ({ running: true, streamed: '', thinking: '' }));
}

/** One streamed answer token for this chat. */
export function appendChatToken(state: ChatStreamState, chatId: string, token: string): ChatStreamState {
  if (!token) return state;
  return withEntry(state, chatId, (entry) => ({
    running: true,
    streamed: entry.streamed + token,
    thinking: entry.thinking,
  }));
}

/** One streamed thinking token for this chat. */
export function appendChatThinking(state: ChatStreamState, chatId: string, token: string): ChatStreamState {
  if (!token) return state;
  return withEntry(state, chatId, (entry) => ({
    running: true,
    streamed: entry.streamed,
    thinking: entry.thinking + token,
  }));
}

/** This chat's turn ended (done or error): not running, buffers cleared. */
export function finishChatTurn(state: ChatStreamState, chatId: string): ChatStreamState {
  return withEntry(state, chatId, (entry) => {
    if (!entry.running && entry.streamed === '' && entry.thinking === '') return entry;
    return EMPTY_CHAT_STREAM_ENTRY;
  });
}

/** Stop this chat's turn: unlock the controls (running=false) but KEEP
 *  the streamed text and thinking text on screen. Stop means "halt and
 *  give control back", not "discard what was already output" — the user
 *  may have stopped because the answer was already good enough. The
 *  kept text is cleared by the following `agent:done` (via
 *  `finishChatTurn`) once the message list reloads with the partial the
 *  main process saved on abort, so it is shown exactly once. Stopping a
 *  chat with no running turn is a no-op for the buffers. Idempotent. */
export function stopChatTurn(state: ChatStreamState, chatId: string): ChatStreamState {
  return withEntry(state, chatId, (entry) => {
    if (!entry.running && entry.streamed === '' && entry.thinking === '') return entry;
    return { running: false, streamed: entry.streamed, thinking: entry.thinking };
  });
}
