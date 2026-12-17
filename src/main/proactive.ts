// Proactive patrol and briefing (owner-approved 2026-12-17).
//
// Opt-in, default OFF, local only: when the user enables it, ZEN
// prepares a morning briefing from its own local data (tracked goals
// and commitments, tasks, reminders, calendar) and follows up on
// overdue or blocked tracked items. Quiet hours suppress patrol
// notifications. Nothing is sent anywhere; briefings land in the
// local notification list (and the paired phone, when enabled).
// Pure decision/briefing logic here; the scheduler tick runs it.
// All code, comments and docs in this project are English only.
import { attentionItems, describeItem, type TrackedItem } from './goals-tracking.js';

export interface ProactiveConfig {
  enabled: boolean;
  /** Local "HH:MM" when the morning briefing becomes due. */
  briefingTime: string;
  /** Quiet hours local "HH:MM" start/end; patrol stays silent inside. */
  quietStart: string;
  quietEnd: string;
  /** Minimum hours between overdue/blocked follow-up patrols. */
  followUpHours: number;
}

export const DEFAULT_PROACTIVE: ProactiveConfig = {
  enabled: false,
  briefingTime: '07:30',
  quietStart: '22:00',
  quietEnd: '07:00',
  followUpHours: 24,
};

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseProactiveConfig(raw: string | null | undefined): ProactiveConfig {
  if (!raw) return { ...DEFAULT_PROACTIVE };
  try {
    const p = JSON.parse(raw) as Partial<ProactiveConfig>;
    return {
      enabled: p.enabled === true,
      briefingTime: CLOCK.test(p.briefingTime ?? '') ? p.briefingTime! : DEFAULT_PROACTIVE.briefingTime,
      quietStart: CLOCK.test(p.quietStart ?? '') ? p.quietStart! : DEFAULT_PROACTIVE.quietStart,
      quietEnd: CLOCK.test(p.quietEnd ?? '') ? p.quietEnd! : DEFAULT_PROACTIVE.quietEnd,
      followUpHours: Number.isFinite(p.followUpHours)
        ? Math.min(168, Math.max(1, Math.round(p.followUpHours!)))
        : DEFAULT_PROACTIVE.followUpHours,
    };
  } catch {
    return { ...DEFAULT_PROACTIVE };
  }
}

function minutesOf(clock: string): number {
  const [h, m] = clock.split(':').map(Number);
  return h * 60 + m;
}

/** Quiet window may wrap midnight (22:00-07:00). Equal start/end means
 *  no quiet hours. */
export function inQuietHours(config: ProactiveConfig, now = new Date()): boolean {
  const start = minutesOf(config.quietStart);
  const end = minutesOf(config.quietEnd);
  if (start === end) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return start < end ? t >= start && t < end : t >= start || t < end;
}

export interface PatrolState {
  /** Local date (YYYY-MM-DD) of the last morning briefing. */
  lastBriefingDate: string | null;
  /** ISO time of the last follow-up patrol. */
  lastFollowUpAt: string | null;
}

export type PatrolAction = 'briefing' | 'follow-up' | 'none';

/** Decide what a scheduler tick should do. Briefing wins over
 *  follow-up; both respect opt-in and quiet hours. */
export function patrolDecision(
  config: ProactiveConfig, state: PatrolState, now = new Date(),
): PatrolAction {
  if (!config.enabled || inQuietHours(config, now)) return 'none';
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const t = now.getHours() * 60 + now.getMinutes();
  if (state.lastBriefingDate !== today && t >= minutesOf(config.briefingTime)) return 'briefing';
  const last = state.lastFollowUpAt ? new Date(state.lastFollowUpAt).getTime() : 0;
  if (now.getTime() - last >= config.followUpHours * 3_600_000) return 'follow-up';
  return 'none';
}

export interface BriefingInput {
  tracked: TrackedItem[];
  tasks: { title: string; status: string; dueAt: string | null }[];
  reminders: { title: string; remindAt: string; done: number }[];
  events: { title: string; startAt: string; location: string }[];
}

/** Morning briefing from local data only. Honest when empty: says so
 *  instead of inventing items. Bounded to a notification-sized text. */
export function buildBriefing(input: BriefingInput, now = new Date()): string {
  const lines: string[] = [];
  const attention = attentionItems(input.tracked, now);
  if (attention.length) {
    lines.push('Goals & commitments needing attention:');
    for (const item of attention.slice(0, 8)) lines.push(`- ${describeItem(item, now)}`);
  }
  const dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const dueTasks = input.tasks.filter((t) => t.status === 'open' && t.dueAt && new Date(t.dueAt).getTime() < dayEnd);
  if (dueTasks.length) {
    lines.push('Tasks due by today:');
    for (const t of dueTasks.slice(0, 8)) lines.push(`- ${t.title} (due ${String(t.dueAt).slice(0, 10)})`);
  }
  const dueReminders = input.reminders.filter((r) => !r.done && new Date(r.remindAt).getTime() < dayEnd);
  if (dueReminders.length) {
    lines.push('Reminders:');
    for (const r of dueReminders.slice(0, 8)) lines.push(`- ${r.title} at ${r.remindAt.slice(11, 16)}`);
  }
  const todayEvents = input.events.filter((e) => new Date(e.startAt).getTime() < dayEnd);
  if (todayEvents.length) {
    lines.push('Today on the calendar:');
    for (const e of todayEvents.slice(0, 8)) {
      lines.push(`- ${e.startAt.slice(11, 16)} ${e.title}${e.location ? ` (${e.location})` : ''}`);
    }
  }
  if (!lines.length) return 'Nothing tracked needs attention today: no overdue goals or commitments, tasks, reminders or events.';
  return lines.join('\n').slice(0, 2000);
}

/** Follow-up patrol text, or null when nothing needs following up
 *  (a patrol with nothing to say stays silent). */
export function buildFollowUp(tracked: TrackedItem[], now = new Date()): string | null {
  const attention = attentionItems(tracked, now)
    .filter((i) => i.status === 'blocked' || (i.dueAt && new Date(i.dueAt).getTime() < now.getTime()));
  if (!attention.length) return null;
  return ['Follow-up on tracked items:', ...attention.slice(0, 8).map((i) => `- ${describeItem(i, now)}`)]
    .join('\n').slice(0, 2000);
}
