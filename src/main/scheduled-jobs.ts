// Scheduled jobs (v0.2.28): recurring and one-off work OpenBuddy does on
// its own — the user asks in plain chat language ("every morning 7am scan
// my mailbox for urgent mail") and the app creates the job itself. No
// cron, no Windows Task Scheduler, no Zapier/IFTTT, no scripts, no API:
// the product principle is that ordinary people cannot do those things,
// so scheduling lives inside the app.
//
// This module is pure logic (parsing, next-run math, descriptions), so
// it is unit-tested directly. Persistence lives in store.ts
// (scheduled_jobs table); running lives in scheduler.ts (60 s tick) and
// the mail scan itself in mail-scan.ts.
// All code, comments, log messages and docs in this project are English only.

/** What a job does. Only 'mail-scan' exists in v0.2.28; the kind field
 *  keeps the door open for later job types. */
export type ScheduledJobKind = 'mail-scan';

/** A parsed schedule: every day (or weekdays only) at a clock time, or
 *  a single run at a date/time. */
export type ParsedSchedule =
  | { kind: 'daily'; time: string; weekdaysOnly: boolean }
  | { kind: 'once'; at: string };

export interface ScheduledJobRow {
  id: string;
  name: string;
  kind: ScheduledJobKind;
  /** JSON of ParsedSchedule. */
  schedule: string;
  /** JSON of job config (mail-scan: { accountId?: string }). */
  config: string;
  active: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  /** Short plain-language summary of the last run (shown in Settings). */
  lastResult: string | null;
  createdAt: string;
}

export function parseScheduleObject(raw: string): ParsedSchedule | null {
  try {
    const parsed = JSON.parse(raw) as ParsedSchedule;
    if (parsed && (parsed.kind === 'daily' || parsed.kind === 'once')) return parsed;
    return null;
  } catch {
    return null;
  }
}

/** Day-part words that pin an hour to part of the day ("morning 7" is
 *  7:00, "evening 6" is 18:00, "afternoon 3" is 15:00, "night 9" is
 *  21:00). A bare hour with no day-part word and no am/pm marker is
 *  taken as-is (7 means 7:00). */
const DAY_PARTS: Array<{ pattern: RegExp; offset: number }> = [
  { pattern: /\bmorning\b/, offset: 0 },
  { pattern: /\bafternoon\b/, offset: 12 },
  { pattern: /\bevening\b/, offset: 12 },
  { pattern: /\bnight\b/, offset: 12 },
];

function dayPartOffset(text: string): number | null {
  for (const entry of DAY_PARTS) {
    if (entry.pattern.test(text)) return entry.offset;
  }
  return null;
}

/** Parse a clock time out of plain words: "7am", "7:00", "7:00am",
 *  "7 pm", "19:00", "7.30pm". Returns "HH:MM" (24-hour) or null. */
export function parseClockTime(text: string): string | null {
  const lower = text.toLowerCase();
  const match = lower.match(/(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\.?/);
  if (match) {
    let hour = parseInt(match[1], 10);
    const minute = match[2] ? parseInt(match[2], 10) : 0;
    const meridiem = match[3];
    if (hour < 1 || hour > 12 || minute > 59) return null;
    if (meridiem === 'p' && hour !== 12) hour += 12;
    if (meridiem === 'a' && hour === 12) hour = 0;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }
  const plain = lower.match(/(\d{1,2}):(\d{2})/);
  if (plain) {
    const hour = parseInt(plain[1], 10);
    const minute = parseInt(plain[2], 10);
    if (hour > 23 || minute > 59) return null;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }
  // Bare hour with a day-part word ("morning 7", "evening 6").
  const offset = dayPartOffset(lower);
  if (offset !== null) {
    const bare = lower.match(/\b(\d{1,2})\b/);
    if (bare) {
      let hour = parseInt(bare[1], 10);
      if (hour < 1 || hour > 12) return null;
      hour = hour === 12 ? (offset === 0 ? 0 : 12) : hour + offset;
      if (hour > 23) return null;
      return `${String(hour).padStart(2, '0')}:00`;
    }
  }
  return null;
}

/** Parse a schedule out of plain words. Understands:
 *  - "every morning 7am", "every day at 7:00", "daily 07:00",
 *    "every weekday at 8:30", "every evening 6pm"
 *  - "tomorrow at 3pm", "tomorrow 9:00" (one-off)
 *  Returns null when no schedule can be read — the caller then asks
 *  the user to say when, instead of guessing. Pure, unit-tested. */
export function parseSchedule(text: string, now = new Date()): ParsedSchedule | null {
  const lower = text.toLowerCase();
  const time = parseClockTime(lower);
  if (!time) return null;
  if (/\btomorrow\b/.test(lower)) {
    const [hour, minute] = time.split(':').map((n) => parseInt(n, 10));
    const at = new Date(now);
    at.setDate(at.getDate() + 1);
    at.setHours(hour, minute, 0, 0);
    return { kind: 'once', at: at.toISOString() };
  }
  if (/\bevery\b/.test(lower) || /\bdaily\b/.test(lower) || /\beach morning\b/.test(lower)) {
    return { kind: 'daily', time, weekdaysOnly: /\bweekday\b/.test(lower) };
  }
  return null;
}

/** Next run of a schedule after `from` (local time). Daily: today when
 *  the time is still ahead, otherwise tomorrow; weekdays-only skips
 *  Saturday and Sunday. Once: the date itself when it is still in the
 *  future, otherwise null (already passed). Pure, unit-tested. */
export function nextRunAfter(schedule: ParsedSchedule, from = new Date()): Date | null {
  if (schedule.kind === 'once') {
    const at = new Date(schedule.at);
    return Number.isNaN(at.getTime()) || at <= from ? null : at;
  }
  const [hour, minute] = schedule.time.split(':').map((n) => parseInt(n, 10));
  const next = new Date(from);
  next.setHours(hour, minute, 0, 0);
  if (next <= from) next.setDate(next.getDate() + 1);
  if (schedule.weekdaysOnly) {
    while (next.getDay() === 0 || next.getDay() === 6) next.setDate(next.getDate() + 1);
  }
  return next;
}

/** Human line for a schedule: "every day at 7:00 AM", "weekdays at
 *  8:30 AM", "once on Nov 30, 2026 at 3:00 PM". Pure, unit-tested. */
export function describeSchedule(schedule: ParsedSchedule): string {
  if (schedule.kind === 'once') {
    const at = new Date(schedule.at);
    return `once on ${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} at ${formatTimeOfDay(at.getHours(), at.getMinutes())}`;
  }
  return `${schedule.weekdaysOnly ? 'weekdays' : 'every day'} at ${formatTimeOfDay(
    parseInt(schedule.time.split(':')[0], 10),
    parseInt(schedule.time.split(':')[1], 10),
  )}`;
}

function formatTimeOfDay(hour: number, minute: number): string {
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

/** Human line for a job row (list views, confirmations). */
export function describeJob(job: ScheduledJobRow): string {
  const schedule = parseScheduleObject(job.schedule);
  const when = schedule ? describeSchedule(schedule) : 'unknown schedule';
  const next = job.nextRunAt ? `next run ${new Date(job.nextRunAt).toLocaleString()}` : 'no next run';
  return `${job.name} — ${when}, ${job.active ? next : 'paused'}${job.lastResult ? ` (last run: ${job.lastResult})` : ''}`;
}

/** Default name for a mail-scan job. */
export function defaultJobName(kind: ScheduledJobKind): string {
  return kind === 'mail-scan' ? 'Morning mailbox scan' : 'Scheduled job';
}
