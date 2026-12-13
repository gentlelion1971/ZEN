// Deterministic email-content fetch (v0.2.31): the main process
// resolves an ordinal email reference against the inbox list and
// fetches the content BEFORE the chat model answers — never depending
// on the model calling the email tool.
//
// Why (user, 2026-11-29): "show me the content of 2nd email" → trace
// TOOLS USED (0), answered from the chat model alone, no content shown.
// But the Email tab lists the Gmail inbox fine (2nd = Lenovo "Save Up
// to $890 on PCs") — the mailbox is readable, the chat just never
// fetched it. Same class as the image bug: a small model skips the
// tool call. So the fetch is deterministic, like the picture draw:
// the app fetches first, the model shows/summarizes what was fetched.
//
// The inbox list is newest-first (fetchSummaries sorts UIDs
// descending), so "1st email" is the newest message — the same order
// the Email tab shows.
// All code, comments, log messages and docs in this project are English only.

import type { FullMessage, InboxMessage } from './tools/email.js';

/** What the user asked for, parsed out of plain words. */
export type EmailContentRequest =
  | { kind: 'ordinal'; ordinal: number }
  | { kind: 'latest'; count: number }
  | { kind: 'match'; from?: string; date?: 'today' | 'yesterday'; subject?: string }
  | { kind: 'ambiguous'; reason: string };

const ORDINAL_WORDS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};

/** Max full bodies fetched for "first N emails" — a full-body fetch
 *  per message is slow, and five is enough to answer "read my first
 *  few emails" without a wall of text. */
export const MAX_EMAIL_BODIES = 5;
/** Body characters shown per message in the chat (the model gets the
 *  same capped text — a newsletter body is never pasted whole). */
export const EMAIL_BODY_CHARS = 4000;

function clampOrdinal(n: number): number {
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(30, Math.floor(n));
}

/** Parse an email-content request out of the user's words. Returns
 *  null when the text is not asking for email content at all ("how
 *  many emails do I have" is not — the model answers that from the
 *  inbox list tool). Pure, unit-tested. */
export function parseEmailContentRequest(text: string): EmailContentRequest | null {
  const lower = String(text ?? '').toLowerCase();
  if (!/\bemail/.test(lower)) return null;

  // "read my first 3 emails" / "show me the latest 3 emails".
  const countMatch = lower.match(/\b(first|latest|newest|last)\s+(\d+)\s+emails?\b/);
  if (countMatch) {
    return { kind: 'latest', count: Math.max(1, Math.min(MAX_EMAIL_BODIES, parseInt(countMatch[2], 10))) };
  }
  // "show me the content of 2nd email" / "what does the first email say".
  const numOrd = lower.match(/\b(\d+)(st|nd|rd|th)\s+email\b/);
  if (numOrd) return { kind: 'ordinal', ordinal: clampOrdinal(parseInt(numOrd[1], 10)) };
  const wordOrd = lower.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+email\b/);
  if (wordOrd) return { kind: 'ordinal', ordinal: ORDINAL_WORDS[wordOrd[1]] };
  // A bare "any email from …?" is a search/list question ("Any email
  // from legacy tennis?"), not a request to read one specific email —
  // the model answers those from the inbox list tool. With a content
  // verb ("show me any email from Lenovo") it is a content request.
  const isBareSearch = /\bany\s+email\b/.test(lower) && !/\b(show|read|open|get|content|what does)\b/.test(lower);
  // "the email from yesterday" — the date word wins over the sender.
  if (!isBareSearch && /\bemail from (today|yesterday)\b/.test(lower)) {
    return { kind: 'match', date: lower.includes('yesterday') ? 'yesterday' : 'today' };
  }
  // "the email from Lenovo" / "the email from lenovo@…".
  const fromMatch = lower.match(/\bemail from\s+([a-z0-9][a-z0-9@._-]*)/);
  if (fromMatch && !isBareSearch) return { kind: 'match', from: fromMatch[1] };
  // "the email about the recall" / "the email on Cyber Monday".
  const subjectMatch = lower.match(/\bemail (about|on|regarding|re:?)\s+([a-z0-9][a-z0-9\s'-]{1,60})/);
  if (subjectMatch && !isBareSearch) return { kind: 'match', subject: subjectMatch[2].trim() };
  // A bare reference with no selector: "that email", "the email",
  // "show me the email" — never guess which one.
  if (/\b(that|this|the)\s+email\b/.test(lower) || /\bshow me\b[^.\n]{0,20}\bemail\b/.test(lower)) {
    return { kind: 'ambiguous', reason: 'No selector — the request does not say which email.' };
  }
  return null;
}

export interface EmailContentDeps {
  listInbox: (limit: number) => Promise<InboxMessage[]>;
  getMessage: (uid: number) => Promise<FullMessage>;
}

export type EmailContentResult =
  | { ok: true; messages: FullMessage[] }
  | {
      ok: false;
      /** Plain error for the chat (states what was checked + what to do next). */
      error: string;
      /** When set, the turn asks this instead of answering. */
      clarifyingQuestion?: string;
      candidates?: InboxMessage[];
    };

function dayKey(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toDateString();
}

function matchesDate(msg: InboxMessage, date: 'today' | 'yesterday'): boolean {
  const target = new Date();
  if (date === 'yesterday') target.setDate(target.getDate() - 1);
  return dayKey(msg.date) === target.toDateString();
}

/** Resolve a parsed request against the inbox. The list is the same
 *  mailbox data the Email tab already reads (newest first). Pure
 *  except for the injected inbox/message calls, so unit tests inject
 *  a fake inbox. */
export async function resolveEmailContent(
  request: EmailContentRequest,
  deps: EmailContentDeps,
): Promise<EmailContentResult> {
  if (request.kind === 'ambiguous') {
    return {
      ok: false,
      error: 'I could not tell which email you mean.',
      clarifyingQuestion:
        'Which email do you mean? Say the number (for example "the 2nd email"), the sender ("the email from Lenovo"), or the day ("the email from yesterday").',
    };
  }
  if (request.kind === 'ordinal') {
    const inbox = await deps.listInbox(30);
    if (inbox.length === 0) {
      return { ok: false, error: 'The inbox is empty — there is no email to show.' };
    }
    if (inbox.length < request.ordinal) {
      return {
        ok: false,
        error: `The inbox only shows ${inbox.length} email${inbox.length === 1 ? '' : 's'} at the moment, so there is no ${request.ordinal}${ordinalSuffix(request.ordinal)} email. Ask for one of the first ${inbox.length}, or say which sender or subject you mean.`,
      };
    }
    const target = inbox[request.ordinal - 1];
    return { ok: true, messages: [await deps.getMessage(target.uid)] };
  }
  if (request.kind === 'latest') {
    const inbox = await deps.listInbox(request.count);
    if (inbox.length === 0) {
      return { ok: false, error: 'The inbox is empty — there is no email to show.' };
    }
    const messages: FullMessage[] = [];
    for (const m of inbox.slice(0, request.count)) messages.push(await deps.getMessage(m.uid));
    return { ok: true, messages };
  }
  // match: sender / date / subject — 0, 1, or several matches.
  const inbox = await deps.listInbox(30);
  let matches = inbox;
  if (request.from) {
    const needle = request.from.toLowerCase();
    matches = matches.filter((m) => m.from.toLowerCase().includes(needle));
  }
  if (request.date) {
    const date = request.date;
    matches = matches.filter((m) => matchesDate(m, date));
  }
  if (request.subject) {
    const needle = request.subject.toLowerCase();
    matches = matches.filter((m) => m.subject.toLowerCase().includes(needle));
  }
  if (matches.length === 0) {
    return {
      ok: false,
      error: `No email matches that in the inbox — I checked the newest ${inbox.length} messages. Try a sender name, a subject word, or ask for the newest emails instead.`,
    };
  }
  if (matches.length > 1) {
    const lines = matches
      .slice(0, 5)
      .map((m, i) => `${i + 1}. ${m.from || '(unknown sender)'} — "${m.subject || '(no subject)'}" (${m.date ? new Date(m.date).toLocaleString() : 'unknown date'})`)
      .join('\n');
    return {
      ok: false,
      error: `${matches.length} emails match that.`,
      clarifyingQuestion: `Several emails match — which one do you mean?\n${lines}${matches.length > 5 ? `\n... and ${matches.length - 5} more.` : ''}`,
      candidates: matches,
    };
  }
  return { ok: true, messages: [await deps.getMessage(matches[0].uid)] };
}

function ordinalSuffix(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return 'th';
  if (n % 10 === 1) return 'st';
  if (n % 10 === 2) return 'nd';
  if (n % 10 === 3) return 'rd';
  return 'th';
}

/** Format one fetched message for the chat (and for the model's
 *  context). The body is capped — a newsletter is never pasted whole. */
export function formatEmailForChat(msg: FullMessage): string {
  const body = (msg.body ?? '').trim();
  const shown = body.length > EMAIL_BODY_CHARS ? `${body.slice(0, EMAIL_BODY_CHARS)}…` : body;
  const lines = [
    `From: ${msg.from || '(unknown sender)'}`,
    `Subject: ${msg.subject || '(no subject)'}`,
    `Date: ${msg.date ? new Date(msg.date).toLocaleString() : 'unknown date'}`,
    '',
    shown || '(This email has no text content.)',
  ];
  if (msg.attachments.length > 0) {
    lines.push('', `Attachments: ${msg.attachments.map((a) => a.filename).join(', ')}`);
  }
  return lines.join('\n');
}

/** System-message context for the model: the content was already
 *  fetched, so the model shows it instead of calling email tools for
 *  the same message again. */
export function emailContentContext(messages: FullMessage[]): string {
  const formatted = messages.map((m) => formatEmailForChat(m)).join('\n\n---\n\n');
  return (
    `The email content the user asked for has ALREADY been fetched from the mailbox — it is below. ` +
    `Show it to the user (a short summary plus the key content, or the full text when it is short). ` +
    `Do NOT call email_read again for the same message, and do NOT invent content that is not below.\n\n${formatted}`
  );
}
