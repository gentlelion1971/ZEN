// "Today" aggregation (pure, framework-free): merge the app's existing
// data sources — calendar events, reminders, tasks and watches — into one
// chronological list for TODAY only. No new data sources, no fake entries:
// an item appears only if its stored time falls today (or is overdue and
// still open). All stored times are ISO strings; day boundaries are local
// time, so "today" means the user's local day.
// All code, comments, log messages and docs in this project are English only.

export type TodayItemKind = 'event' | 'reminder' | 'task' | 'watch';

export interface TodayItem {
  id: string;
  kind: TodayItemKind;
  /** ISO time the item is due/starts, or null when it has no time. */
  time: string | null;
  title: string;
  /** Secondary line (location, project, watch kind). */
  detail: string;
  /** Still open but its time is before today. */
  overdue: boolean;
  /** Where clicking the item navigates: the calendar or the tasks view. */
  target: 'calendar' | 'tasks';
}

export interface TodayInput {
  events: { id: string; title: string; startAt: string; endAt: string; location: string }[];
  reminders: { id: string; title: string; remindAt: string; done: number }[];
  tasks: { id: string; title: string; status: 'open' | 'done'; dueAt: string | null }[];
  watches: { id: string; name: string; kind: 'email' | 'web'; active: number; nextRunAt: string | null }[];
}

export interface TodayResult {
  /** Items due today (or earlier today), earliest first. */
  today: TodayItem[];
  /** Open items whose time is before today, oldest first. */
  overdue: TodayItem[];
}

/** Local midnight at the start of the day containing `now`. */
export function startOfLocalDay(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function toTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function byTime(a: TodayItem, b: TodayItem): number {
  const ta = toTime(a.time);
  const tb = toTime(b.time);
  if (ta === null && tb === null) return 0;
  if (ta === null) return 1;
  if (tb === null) return -1;
  return ta - tb;
}

/** Merge the four sources into today's list. `now` is the current instant
 *  (passed in so tests can pin it). */
export function aggregateToday(input: TodayInput, now: Date): TodayResult {
  const dayStart = startOfLocalDay(now).getTime();
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;
  const today: TodayItem[] = [];
  const overdue: TodayItem[] = [];
  const push = (item: TodayItem) => {
    const ms = toTime(item.time);
    if (ms === null) return;
    if (ms < dayStart) overdue.push({ ...item, overdue: true });
    else if (ms < dayEnd) today.push(item);
    // After today: not shown — Today only lists today and overdue items.
  };

  for (const e of input.events) {
    push({
      id: `event:${e.id}`,
      kind: 'event',
      time: e.startAt,
      title: e.title,
      detail: e.location ? e.location : '',
      overdue: false,
      target: 'calendar',
    });
  }
  for (const r of input.reminders) {
    if (r.done) continue;
    push({
      id: `reminder:${r.id}`,
      kind: 'reminder',
      time: r.remindAt,
      title: r.title,
      // No detail: the row already shows the "Reminder" kind label.
      detail: '',
      overdue: false,
      target: 'calendar',
    });
  }
  for (const t of input.tasks) {
    if (t.status !== 'open' || !t.dueAt) continue;
    push({
      id: `task:${t.id}`,
      kind: 'task',
      time: t.dueAt,
      title: t.title,
      // No detail: the row already shows the "Task" kind label.
      detail: '',
      overdue: false,
      target: 'tasks',
    });
  }
  for (const w of input.watches) {
    if (!w.active || !w.nextRunAt) continue;
    push({
      id: `watch:${w.id}`,
      kind: 'watch',
      time: w.nextRunAt,
      title: w.name,
      detail: w.kind === 'email' ? 'Email watch' : 'Web watch',
      overdue: false,
      target: 'tasks',
    });
  }

  today.sort(byTime);
  overdue.sort(byTime);
  return { today, overdue };
}

/** Friendly label for the day, e.g. "Saturday, November 29, 2026". */
export function todayLabel(now: Date): string {
  return now.toLocaleDateString(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}
