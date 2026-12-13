// Persistent agent diagnostics: one JSON line per tool call and per turn,
// appended to agent-log.jsonl in the app data dir (Settings > Data folder
// opens that folder). The log records ONLY the tool name, whether it
// succeeded, and the error string when it failed — never tool arguments,
// message bodies, passwords, tokens, or email contents, so it is safe to
// read back to the user when a turn fails. Logging is best-effort: if the
// data dir is unavailable the call is a no-op and never breaks a chat.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from './store.js';

export function logAgentEvent(event: Record<string, unknown>): void {
  try {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
    fs.appendFileSync(path.join(getDataDir(), 'agent-log.jsonl'), `${line}\n`);
  } catch {
    // Diagnostics must never break a chat turn.
  }
}
