// Unit tests for the v0.2.31 deterministic email-content fetch
// (src/main/email-turn.ts): ordinal parsing, inbox resolution,
// ambiguous references, and the chat formatting.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMAIL_BODY_CHARS,
  emailContentContext,
  formatEmailForChat,
  parseEmailContentRequest,
  resolveEmailContent,
} from '../../dist/main/email-turn.js';

const INBOX = [
  { uid: 101, from: 'Example Newsletter <newsletter@example.net>', subject: 'Example Technology News', date: '2026-11-29T15:48:03.000Z', snippet: '', seen: false, attachments: [] },
  { uid: 102, from: 'Lenovo US <sales@example.com>', subject: 'Save Up to $890 on PCs', date: '2026-11-29T15:31:59.000Z', snippet: '', seen: false, attachments: [] },
  { uid: 103, from: 'Example Store Cyber Monday <offers@example.net>', subject: 'Cyber Monday sale is on!', date: '2026-11-29T15:00:36.000Z', snippet: '', seen: true, attachments: [] },
  { uid: 104, from: 'Google <alerts@example.net>', subject: 'Security alert', date: '2026-11-29T10:58:10.000Z', snippet: '', seen: true, attachments: [] },
];

const BODIES = {
  101: 'Full body of the Example Newsletter email about technology.',
  102: 'Save up to $890 on selected PCs this Cyber Monday. Shop now.',
  103: 'The Cyber Monday sale is on! Up to 40% off crates.',
  104: 'A fictional account sign-in notification.',
};

const deps = {
  listInbox: async (limit) => INBOX.slice(0, limit),
  getMessage: async (uid) => {
    const m = INBOX.find((x) => x.uid === uid);
    return { uid, subject: m.subject, from: m.from, to: '', date: m.date, body: BODIES[uid] ?? '', attachments: [], attachmentTexts: [] };
  },
};

test('parseEmailContentRequest: the user screenshot case — "show me the content of 2nd email"', () => {
  assert.deepEqual(parseEmailContentRequest('show me the content of 2nd email'), { kind: 'ordinal', ordinal: 2 });
  assert.deepEqual(parseEmailContentRequest('what does the first email say?'), { kind: 'ordinal', ordinal: 1 });
  assert.deepEqual(parseEmailContentRequest('read the second email'), { kind: 'ordinal', ordinal: 2 });
  assert.deepEqual(parseEmailContentRequest('show me the 10th email'), { kind: 'ordinal', ordinal: 10 });
});

test('parseEmailContentRequest: "read my first 3 emails" is a latest-N request', () => {
  assert.deepEqual(parseEmailContentRequest('read my first 3 emails'), { kind: 'latest', count: 3 });
  assert.deepEqual(parseEmailContentRequest('show me the latest 2 emails'), { kind: 'latest', count: 2 });
  assert.deepEqual(parseEmailContentRequest('read my first 12 emails'), { kind: 'latest', count: 5 });
});

test('parseEmailContentRequest: sender, date and subject matches', () => {
  assert.deepEqual(parseEmailContentRequest('show me the email from Lenovo'), { kind: 'match', from: 'lenovo' });
  assert.deepEqual(parseEmailContentRequest('the email from yesterday'), { kind: 'match', date: 'yesterday' });
  assert.deepEqual(parseEmailContentRequest('the email about Cyber Monday'), { kind: 'match', subject: 'cyber monday' });
});

test('parseEmailContentRequest: bare references are ambiguous; other questions are not requests', () => {
  assert.deepEqual(parseEmailContentRequest('show me that email'), { kind: 'ambiguous', reason: 'No selector — the request does not say which email.' });
  assert.deepEqual(parseEmailContentRequest('show me the email'), { kind: 'ambiguous', reason: 'No selector — the request does not say which email.' });
  assert.equal(parseEmailContentRequest('how many emails do I have?'), null);
  assert.equal(parseEmailContentRequest('what is the weather today?'), null);
  assert.equal(parseEmailContentRequest('Any email from legacy tennis?'), null);
});

test('resolveEmailContent: 2nd email is the Lenovo mail (newest-first order, like the Email tab)', async () => {
  const result = await resolveEmailContent({ kind: 'ordinal', ordinal: 2 }, deps);
  assert.equal(result.ok, true);
  assert.equal(result.messages[0].uid, 102);
  assert.equal(result.messages[0].subject, 'Save Up to $890 on PCs');
  assert.match(result.messages[0].body, /Save up to \$890/);
});

test('resolveEmailContent: ordinal past the end of the inbox says so plainly', async () => {
  const result = await resolveEmailContent({ kind: 'ordinal', ordinal: 9 }, deps);
  assert.equal(result.ok, false);
  assert.match(result.error, /only shows 4 emails/);
  assert.match(result.error, /no 9th email/);
});

test('resolveEmailContent: first 3 emails returns three full bodies', async () => {
  const result = await resolveEmailContent({ kind: 'latest', count: 3 }, deps);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.messages.map((m) => m.uid),
    [101, 102, 103],
  );
});

test('resolveEmailContent: sender match with several hits asks which one', async () => {
  const many = {
    ...deps,
    listInbox: async () => [
      ...INBOX,
      { uid: 105, from: 'Lenovo US <sales@example.com>', subject: 'Cyber Monday deals up to 47% off', date: '2026-11-29T09:27:35.000Z', snippet: '', seen: true, attachments: [] },
    ],
  };
  const result = await resolveEmailContent({ kind: 'match', from: 'lenovo' }, many);
  assert.equal(result.ok, false);
  assert.ok(result.clarifyingQuestion);
  assert.match(result.clarifyingQuestion, /Several emails match/);
  assert.match(result.clarifyingQuestion, /Save Up to \$890 on PCs/);
  assert.match(result.clarifyingQuestion, /Cyber Monday deals up to 47% off/);
  assert.equal(result.candidates.length, 2);
});

test('resolveEmailContent: sender match with no hits says what was checked', async () => {
  const result = await resolveEmailContent({ kind: 'match', from: 'nasa' }, deps);
  assert.equal(result.ok, false);
  assert.match(result.error, /No email matches/);
  assert.match(result.error, /newest 4 messages/);
});

test('resolveEmailContent: ambiguous request asks for a selector', async () => {
  const result = await resolveEmailContent({ kind: 'ambiguous', reason: 'No selector — the request does not say which email.' }, deps);
  assert.equal(result.ok, false);
  assert.match(result.clarifyingQuestion, /Which email do you mean/);
  assert.match(result.clarifyingQuestion, /2nd email/);
});

test('formatEmailForChat: caps long bodies and names attachments', () => {
  const long = { uid: 1, subject: 'Long', from: 'A <a@b.c>', to: '', date: '2026-11-29T10:00:00.000Z', body: 'x'.repeat(EMAIL_BODY_CHARS + 100), attachments: [{ part: '2', filename: 'schedule.pdf', mimeType: 'application/pdf', size: 10 }], attachmentTexts: [] };
  const formatted = formatEmailForChat(long);
  assert.match(formatted, /From: A <a@b\.c>/);
  assert.match(formatted, /Subject: Long/);
  assert.match(formatted, /Attachments: schedule\.pdf/);
  assert.ok(formatted.length < EMAIL_BODY_CHARS + 500);
  assert.match(formatted, /…\n\nAttachments: schedule\.pdf/);
});

test('emailContentContext: tells the model the content is already fetched', () => {
  const ctx = emailContentContext([
    { uid: 102, subject: 'Save Up to $890 on PCs', from: 'Lenovo US <sales@example.com>', to: '', date: '2026-11-29T15:31:59.000Z', body: 'Save up to $890.', attachments: [], attachmentTexts: [] },
  ]);
  assert.match(ctx, /ALREADY been fetched/);
  assert.match(ctx, /Do NOT call email_read again/);
  assert.match(ctx, /Save Up to \$890 on PCs/);
});
