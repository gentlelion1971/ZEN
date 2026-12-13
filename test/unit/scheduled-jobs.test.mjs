// Unit tests for v0.2.28 scheduled jobs + morning mailbox scan:
// schedule parsing and next-run math (src/main/scheduled-jobs.ts),
// the mail-scan triage prompt / response parsing / result formatting
// (src/main/mail-scan.ts), and the cancel matcher in the chat tools
// (src/main/tools/scheduled-jobs.ts).
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeJob,
  describeSchedule,
  nextRunAfter,
  parseClockTime,
  parseSchedule,
} from '../../dist/main/scheduled-jobs.js';
import {
  buildTriagePrompt,
  formatScanResult,
  parseTriageResponse,
  runMailboxScan,
} from '../../dist/main/mail-scan.js';
import { findJobToCancel as findJobToCancelTool } from '../../dist/main/tools/scheduled-jobs.js';

// 2026-11-29 is a Sunday; 2026-11-27 is a Friday, 2026-11-30 a Monday.
const SUN_06_00 = new Date(2026, 10, 29, 6, 0, 0);
const SUN_08_00 = new Date(2026, 10, 29, 8, 0, 0);
const FRI_18_00 = new Date(2026, 10, 27, 18, 0, 0);
const SAT_10_00 = new Date(2026, 10, 28, 10, 0, 0);

test('scheduled jobs: clock times from plain words', () => {
  assert.equal(parseClockTime('every morning 7am'), '07:00');
  assert.equal(parseClockTime('at 7:00'), '07:00');
  assert.equal(parseClockTime('7:00pm'), '19:00');
  assert.equal(parseClockTime('7.30pm'), '19:30');
  assert.equal(parseClockTime('12am'), '00:00');
  assert.equal(parseClockTime('12pm'), '12:00');
  assert.equal(parseClockTime('19:00'), '19:00');
  assert.equal(parseClockTime('every morning 7'), '07:00');
  assert.equal(parseClockTime('every evening 6'), '18:00');
  assert.equal(parseClockTime('every night 9'), '21:00');
  assert.equal(parseClockTime('every afternoon 3'), '15:00');
  assert.equal(parseClockTime('25:00'), null);
  assert.equal(parseClockTime('7:99'), null);
  assert.equal(parseClockTime('no time here'), null);
});

test('scheduled jobs: the user\'s 7am request parses to a daily job', () => {
  const parsed = parseSchedule('scan my mailbox every morning 7am to see if there is something urgent');
  assert.deepEqual(parsed, { kind: 'daily', time: '07:00', weekdaysOnly: false });
  assert.deepEqual(parseSchedule('every weekday at 8:30 check my email'), {
    kind: 'daily',
    time: '08:30',
    weekdaysOnly: true,
  });
  assert.deepEqual(parseSchedule('every day at 7:00'), { kind: 'daily', time: '07:00', weekdaysOnly: false });
  assert.deepEqual(parseSchedule('daily 07:00'), { kind: 'daily', time: '07:00', weekdaysOnly: false });
  assert.deepEqual(parseSchedule('every evening 6pm'), { kind: 'daily', time: '18:00', weekdaysOnly: false });
});

test('scheduled jobs: one-off "tomorrow" parses, and an ambiguous hour does not', () => {
  const parsed = parseSchedule('scan my mailbox tomorrow at 3pm', SUN_06_00);
  assert.equal(parsed?.kind, 'once');
  if (parsed?.kind === 'once') {
    const at = new Date(parsed.at);
    assert.equal(at.getDate(), 30);
    assert.equal(at.getMonth(), 10);
    assert.equal(at.getHours(), 15);
  }
  // "every day at 7" is genuinely ambiguous (morning or evening) —
  // the caller asks the user instead of guessing.
  assert.equal(parseSchedule('every day at 7'), null);
  assert.equal(parseSchedule('scan my mailbox'), null);
});

test('scheduled jobs: next run is today when the time is still ahead, tomorrow when past', () => {
  const daily = { kind: 'daily', time: '07:00', weekdaysOnly: false };
  const today = nextRunAfter(daily, SUN_06_00);
  assert.equal(today?.getDate(), 29);
  assert.equal(today?.getHours(), 7);
  const tomorrow = nextRunAfter(daily, SUN_08_00);
  assert.equal(tomorrow?.getDate(), 30);
  assert.equal(tomorrow?.getHours(), 7);
});

test('scheduled jobs: weekdays-only skips Saturday and Sunday', () => {
  const weekdays = { kind: 'daily', time: '07:00', weekdaysOnly: true };
  const fromFriday = nextRunAfter(weekdays, FRI_18_00);
  assert.equal(fromFriday?.getDate(), 30); // Monday
  assert.equal(fromFriday?.getDay(), 1);
  const fromSaturday = nextRunAfter(weekdays, SAT_10_00);
  assert.equal(fromSaturday?.getDate(), 30); // Monday
});

test('scheduled jobs: a one-off run in the past has no next run', () => {
  const future = nextRunAfter({ kind: 'once', at: new Date(2026, 10, 30, 15, 0, 0).toISOString() }, SUN_06_00);
  assert.equal(future?.getDate(), 30);
  const past = nextRunAfter({ kind: 'once', at: new Date(2026, 10, 28, 15, 0, 0).toISOString() }, SUN_06_00);
  assert.equal(past, null);
});

test('scheduled jobs: human schedule lines', () => {
  assert.equal(describeSchedule({ kind: 'daily', time: '07:00', weekdaysOnly: false }), 'every day at 7:00 AM');
  assert.equal(describeSchedule({ kind: 'daily', time: '08:30', weekdaysOnly: true }), 'weekdays at 8:30 AM');
  assert.equal(
    describeSchedule({ kind: 'once', at: new Date(2026, 10, 30, 15, 0, 0).toISOString() }),
    'once on Nov 30, 2026 at 3:00 PM',
  );
  const job = {
    id: 'j1',
    name: 'Morning mailbox scan',
    kind: 'mail-scan',
    schedule: JSON.stringify({ kind: 'daily', time: '07:00', weekdaysOnly: false }),
    config: '{}',
    active: 1,
    lastRunAt: null,
    nextRunAt: new Date(2026, 10, 30, 7, 0, 0).toISOString(),
    lastResult: null,
    createdAt: new Date().toISOString(),
  };
  assert.match(describeJob(job), /Morning mailbox scan — every day at 7:00 AM/);
});

test('scheduled jobs: cancel finds by id, name or clock time', () => {
  const jobs = [
    {
      id: 'j1',
      name: 'Morning mailbox scan',
      kind: 'mail-scan',
      schedule: JSON.stringify({ kind: 'daily', time: '07:00', weekdaysOnly: false }),
      config: '{}',
      active: 1,
      lastRunAt: null,
      nextRunAt: null,
      lastResult: null,
      createdAt: '',
    },
    {
      id: 'j2',
      name: 'Evening mailbox scan',
      kind: 'mail-scan',
      schedule: JSON.stringify({ kind: 'daily', time: '18:00', weekdaysOnly: false }),
      config: '{}',
      active: 1,
      lastRunAt: null,
      nextRunAt: null,
      lastResult: null,
      createdAt: '',
    },
  ];
  assert.equal(findJobToCancelTool(jobs, { id: 'j2' }).job?.id, 'j2');
  assert.equal(findJobToCancelTool(jobs, { name: 'morning' }).job?.id, 'j1');
  assert.equal(findJobToCancelTool(jobs, { time: '18:00' }).job?.id, 'j2');
  assert.equal(findJobToCancelTool(jobs, { name: 'mailbox scan' }).error?.startsWith('Several jobs match'), true);
  assert.match(findJobToCancelTool(jobs, { name: 'nope' }).error ?? '', /No scheduled job matches/);
  // The tool module exports the same matcher.
});

const ITEMS = [
  { from: 'Legacy Youth Tennis', subject: 'Winter camp discount ends today', date: '2026-11-29T10:00:00.000Z', snippet: 'Register before midnight.' },
  { from: 'Newsletter', subject: 'Weekly deals', date: '2026-11-29T09:00:00.000Z', snippet: '50% off everything.' },
];

test('mail scan: triage prompt lists the items and demands JSON only', () => {
  const prompt = buildTriagePrompt(ITEMS);
  assert.match(prompt, /Winter camp discount ends today/);
  assert.match(prompt, /JSON ONLY/);
  assert.match(prompt, /Newsletters.*NOT urgent/s);
});

test('mail scan: triage reply parses JSON and matches indexes back to items', () => {
  const parsed = parseTriageResponse('[{"index": 1, "why": "Discount deadline is today."}]', ITEMS);
  assert.deepEqual(parsed, [
    { from: 'Legacy Youth Tennis', subject: 'Winter camp discount ends today', date: '2026-11-29T10:00:00.000Z', why: 'Discount deadline is today.' },
  ]);
  assert.deepEqual(parseTriageResponse('```json\n[]\n```', ITEMS), []);
  assert.equal(parseTriageResponse('not json at all', ITEMS), null);
  assert.equal(parseTriageResponse('{"index": 1}', ITEMS), null);
  // Out-of-range and reason-less entries are skipped, not fatal.
  assert.deepEqual(parseTriageResponse('[{"index": 9, "why": "x"}, {"index": 2, "why": ""}]', ITEMS), []);
});

test('mail scan: no accounts means nothing urgent', async () => {
  const result = await runMailboxScan(
    { listAccounts: () => [], listUnread: async () => [], triage: async () => [] },
    { since: new Date(2026, 10, 28, 7, 0, 0) },
  );
  assert.equal(result.unreadCount, 0);
  assert.deepEqual(result.urgent, []);
  assert.equal(result.triaged, true);
});

test('mail scan: only mail since the last scan counts, and triage flags a subset', async () => {
  const unread = [
    { uid: 1, from: 'Legacy Youth Tennis', subject: 'Winter camp discount ends today', date: '2026-11-29T10:00:00.000Z', snippet: 'Register before midnight.', seen: false, attachments: [] },
    { uid: 2, from: 'Old Sender', subject: 'Last week', date: '2026-11-20T10:00:00.000Z', snippet: '', seen: false, attachments: [] },
  ];
  const result = await runMailboxScan(
    {
      listAccounts: () => [{ id: 'a1', label: 'Hotmail' }],
      listUnread: async () => unread,
      triage: async (items) => [{ from: items[0].from, subject: items[0].subject, date: items[0].date, why: 'Deadline today.' }],
    },
    { since: new Date(2026, 10, 28, 7, 0, 0) },
  );
  assert.equal(result.unreadCount, 1);
  assert.equal(result.urgent.length, 1);
  assert.equal(result.urgent[0].why, 'Deadline today.');
  assert.equal(result.triaged, true);
});

test('mail scan: when the chat model is unavailable, every unread message is listed instead of failing', async () => {
  const unread = [
    { uid: 1, from: 'School', subject: 'Form due tomorrow', date: '2026-11-29T10:00:00.000Z', snippet: '', seen: false, attachments: [] },
  ];
  const result = await runMailboxScan(
    {
      listAccounts: () => [{ id: 'a1', label: 'Hotmail' }],
      listUnread: async () => unread,
      triage: async () => null,
    },
    { since: new Date(2026, 10, 28, 7, 0, 0) },
  );
  assert.equal(result.triaged, false);
  assert.equal(result.urgent.length, 1);
  assert.match(result.urgent[0].why, /Could not triage automatically/);
});

test('mail scan: result text says plainly when nothing is urgent, and names the urgent items', () => {
  const since = new Date(2026, 10, 28, 7, 0, 0);
  const none = formatScanResult(
    { accountsChecked: ['Hotmail'], unreadCount: 0, urgent: [], triaged: true, checkedSince: since },
    'Morning mailbox scan',
  );
  assert.match(none.body, /Nothing urgent — no unread mail/);
  const urgent = formatScanResult(
    {
      accountsChecked: ['Hotmail'],
      unreadCount: 2,
      urgent: [{ from: 'Legacy Youth Tennis', subject: 'Winter camp discount ends today', date: '2026-11-29T10:00:00.000Z', why: 'Deadline today.' }],
      triaged: true,
      checkedSince: since,
    },
    'Morning mailbox scan',
  );
  assert.match(urgent.body, /1 message needs attention \(2 unread in total\)/);
  assert.match(urgent.body, /Winter camp discount ends today.*Deadline today\./);
  const late = formatScanResult(
    { accountsChecked: ['Hotmail'], unreadCount: 0, urgent: [], triaged: true, checkedSince: since },
    'Morning mailbox scan',
    { lateNote: 'This was scheduled for 7:00 AM but ran at 8:12 AM because OpenBuddy was not running at the scheduled time.' },
  );
  assert.match(late.body, /scheduled for 7:00 AM but ran at 8:12 AM/);
  const untriaged = formatScanResult(
    {
      accountsChecked: ['Hotmail'],
      unreadCount: 1,
      urgent: [{ from: 'School', subject: 'Form due tomorrow', date: '2026-11-29T10:00:00.000Z', why: 'Could not triage automatically — please have a look.' }],
      triaged: false,
      checkedSince: since,
    },
    'Morning mailbox scan',
  );
  assert.match(untriaged.body, /chat model was not available to triage/);
});
