// Morning mailbox scan (v0.2.28): the 7 AM job the user asked for —
// "scan my mailbox every morning 7am to see if there is something
// urgent to process?"
//
// What "urgent" means (concrete rule, also in BUILD_STATUS.md): unread
// mail received since the last scan (first run: the last 24 hours).
// The chat model reads sender + subject + date + snippet and flags the
// items that need action today or soon — deadlines, school notices,
// bills and payments, appointment changes, replies owed, account or
// security alerts. Newsletters, ads and social notifications are NOT
// urgent. Every urgent item is reported with sender, subject, date and
// a one-line why. When the chat model is unavailable (Ollama down),
// the scan falls back to listing every unread message since the last
// scan with a plain note that triage was skipped — never a bare
// "I could not scan your mailbox".
//
// The triage itself is injected (production: a no-tools Ollama chat
// with the selected chat model; tests: a fake). This module never
// touches Ollama or the database directly.
// All code, comments, log messages and docs in this project are English only.

import type { InboxMessage } from './tools/email.js';

export interface ScanItem {
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

export interface UrgentItem {
  from: string;
  subject: string;
  date: string;
  why: string;
}

export interface MailScanResult {
  /** Labels of the accounts checked. */
  accountsChecked: string[];
  /** Unread messages since the last scan, across all checked accounts. */
  unreadCount: number;
  /** Items the triage flagged as urgent (empty when none). */
  urgent: UrgentItem[];
  /** False when the chat model was unavailable and the fallback list
   *  is reported instead of a triaged list. */
  triaged: boolean;
  /** The "since" boundary used, for the result text. */
  checkedSince: Date;
}

export interface MailScanDeps {
  listAccounts: () => { id: string; label: string }[];
  listUnread: (accountId: string, limit: number) => Promise<InboxMessage[]>;
  /** Return null when the chat model is unavailable. */
  triage: (items: ScanItem[]) => Promise<UrgentItem[] | null>;
}

/** Prompt for the triage call: strict JSON out, one line of why per
 *  item. Pure, unit-tested through parseTriageResponse. */
export function buildTriagePrompt(items: ScanItem[]): string {
  const lines = items.map(
    (m, i) => `${i + 1}. From: ${m.from || '(unknown sender)'}\n   Subject: ${m.subject || '(no subject)'}\n   Date: ${m.date}\n   Preview: ${m.snippet || ''}`,
  );
  return (
    'You are triaging unread email for the user. Flag ONLY the messages that need action today or soon: ' +
    'deadlines, school notices, bills and payments, appointment changes, replies owed, account or security alerts. ' +
    'Newsletters, advertisements, marketing mail and social notifications are NOT urgent.\n' +
    'Reply with JSON ONLY — a JSON array, nothing else. Each flagged message is one object with "index" (the number from the list) and "why" (one short line). ' +
    'When nothing needs action, reply with an empty array [].\n\n' +
    lines.join('\n')
  );
}

/** Parse the triage model's reply: a JSON array of { index, why } (a
 *  ```json fence is stripped first). Each index is matched back to the
 *  scanned item. Returns null when the reply is not usable JSON — the
 *  caller then falls back to listing every unread message. Pure,
 *  unit-tested. */
export function parseTriageResponse(text: string, items: ScanItem[]): UrgentItem[] | null {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const urgent: UrgentItem[] = [];
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) continue;
    const index = (entry as { index?: unknown }).index;
    const why = (entry as { why?: unknown }).why;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > items.length) continue;
    if (typeof why !== 'string' || !why.trim()) continue;
    const item = items[index - 1];
    urgent.push({ from: item.from, subject: item.subject, date: item.date, why: why.trim() });
  }
  return urgent;
}

/** Run one mailbox scan. `since` is the last scan time (first run: 24 h
 *  ago). All accounts are checked unless `accountId` pins one. */
export async function runMailboxScan(
  deps: MailScanDeps,
  opts: { accountId?: string; since: Date },
): Promise<MailScanResult> {
  const accounts = deps.listAccounts();
  const wanted = opts.accountId ? accounts.filter((a) => a.id === opts.accountId) : accounts;
  const items: ScanItem[] = [];
  const checked: string[] = [];
  for (const account of wanted) {
    checked.push(account.label);
    const unread = await deps.listUnread(account.id, 50);
    for (const m of unread) {
      const date = new Date(m.date);
      if (!m.date || Number.isNaN(date.getTime()) || date <= opts.since) continue;
      items.push({ from: m.from, subject: m.subject, date: m.date, snippet: m.snippet });
    }
  }
  if (items.length === 0) {
    return { accountsChecked: checked, unreadCount: 0, urgent: [], triaged: true, checkedSince: opts.since };
  }
  const triaged = await deps.triage(items);
  if (triaged === null) {
    // Model unavailable: list everything unread as "needs a look" —
    // the user still sees the mail instead of a failure.
    return {
      accountsChecked: checked,
      unreadCount: items.length,
      urgent: items.map((m) => ({
        from: m.from,
        subject: m.subject,
        date: m.date,
        why: 'Could not triage automatically — please have a look.',
      })),
      triaged: false,
      checkedSince: opts.since,
    };
  }
  return { accountsChecked: checked, unreadCount: items.length, urgent: triaged, triaged: true, checkedSince: opts.since };
}

/** Format a scan result for the chat message. `lateNote` is prepended
 *  when the run happened long after its scheduled time (missed run).
 *  Pure, unit-tested. */
export function formatScanResult(
  result: MailScanResult,
  jobName: string,
  opts: { lateNote?: string } = {},
): { title: string; body: string } {
  const title = jobName;
  const head = opts.lateNote ? `${opts.lateNote}\n\n` : '';
  const accounts =
    result.accountsChecked.length > 0 ? `Checked: ${result.accountsChecked.join(', ')}.` : 'No email accounts are connected.';
  if (result.unreadCount === 0) {
    return { title, body: `${head}Nothing urgent — no unread mail since ${result.checkedSince.toLocaleString()}.\n${accounts}` };
  }
  const lines = result.urgent.map(
    (u) => `- ${u.from || '(unknown sender)'}: ${u.subject || '(no subject)'} (${u.date ? new Date(u.date).toLocaleString() : 'unknown date'}) — ${u.why}`,
  );
  if (result.triaged && result.urgent.length === 0) {
    return {
      title,
      body:
        `${head}Nothing urgent — ${result.unreadCount} unread message${result.unreadCount === 1 ? '' : 's'} since ` +
        `${result.checkedSince.toLocaleString()}, but none of them needs action today.\n${accounts}`,
    };
  }
  const intro = result.triaged
    ? `${result.urgent.length} message${result.urgent.length === 1 ? '' : 's'} need${result.urgent.length === 1 ? 's' : ''} attention (${result.unreadCount} unread in total):`
    : `${result.unreadCount} unread message${result.unreadCount === 1 ? '' : 's'} — the chat model was not available to triage them, so please have a look:`;
  return { title, body: `${head}${intro}\n${lines.join('\n')}\n${accounts}` };
}
