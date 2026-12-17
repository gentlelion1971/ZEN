// Goals and commitments tracking (owner-approved 2026-12-17).
//
// Durable outcomes the user cares about beyond one chat: goals,
// commitments, reservations, deliveries and ongoing projects. An item
// is opened when the commitment becomes concrete and closed only on
// evidence (a delivery received, a cancellation confirmed, a goal
// reached) - logging progress never closes it. Pure logic here;
// persistence is the tracked_items table in store.ts. Local only.
// All code, comments and docs in this project are English only.

export type TrackedKind = 'goal' | 'commitment' | 'reservation' | 'delivery' | 'project';
export type TrackedStatus = 'open' | 'waiting' | 'blocked' | 'completed' | 'cancelled';

export interface TrackedItem {
  id: string;
  kind: TrackedKind;
  title: string;
  detail: string;
  status: TrackedStatus;
  /** ISO date/time the outcome is due, or null for open-ended goals. */
  dueAt: string | null;
  projectId: string | null;
  /** Progress notes, newest last. Logging never closes the item. */
  activity: { at: string; note: string }[];
  /** Evidence that closed the item (required for completed/cancelled). */
  closeEvidence: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export const TRACKED_KINDS: TrackedKind[] = ['goal', 'commitment', 'reservation', 'delivery', 'project'];
export const TRACKED_STATUSES: TrackedStatus[] = ['open', 'waiting', 'blocked', 'completed', 'cancelled'];
export const OPEN_STATUSES: TrackedStatus[] = ['open', 'waiting', 'blocked'];

export function isOpen(item: Pick<TrackedItem, 'status'>): boolean {
  return OPEN_STATUSES.includes(item.status);
}

const SECRET_LIKE =
  /(password|passwd|api[_ -]?key|secret|token|ssn|social security|credit card|card number|cvv|private key|seed phrase)/i;

export function validateTrackedText(value: unknown, field: string, max = 500): string {
  if (typeof value !== 'string') throw new Error(`${field} must be text.`);
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length < 2 || clean.length > max) {
    throw new Error(`${field} must be 2-${max} characters.`);
  }
  // Deterministic boundary: credentials never enter tracking records.
  if (SECRET_LIKE.test(clean)) throw new Error(`${field} looks like a credential and was refused.`);
  return clean;
}

export function validateDueAt(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || Number.isNaN(new Date(value).getTime())) {
    throw new Error('dueAt must be an ISO date/time or null.');
  }
  return new Date(value).toISOString();
}

export interface NewTrackedItem {
  kind: TrackedKind;
  title: string;
  detail?: string;
  dueAt?: string | null;
  projectId?: string | null;
}

export function normalizeNewItem(input: NewTrackedItem): Required<Omit<NewTrackedItem, 'projectId'>> & { projectId: string | null } {
  if (!TRACKED_KINDS.includes(input.kind)) {
    throw new Error(`kind must be one of: ${TRACKED_KINDS.join(', ')}.`);
  }
  return {
    kind: input.kind,
    title: validateTrackedText(input.title, 'title', 200),
    detail: input.detail ? validateTrackedText(input.detail, 'detail', 1000) : '',
    dueAt: validateDueAt(input.dueAt),
    projectId: input.projectId ?? null,
  };
}

/** Lifecycle transitions. Closing (completed/cancelled) requires
 *  evidence; reopening a closed item clears the close record but keeps
 *  activity history. Returns the patch to persist. */
export function transition(
  item: TrackedItem,
  status: TrackedStatus,
  evidence: string | undefined,
  now = new Date(),
): Partial<TrackedItem> {
  if (!TRACKED_STATUSES.includes(status)) throw new Error(`Unknown status: ${status}.`);
  const at = now.toISOString();
  if (status === 'completed' || status === 'cancelled') {
    const proof = validateTrackedText(evidence ?? '', 'close evidence', 500);
    return { status, closeEvidence: proof, closedAt: at, updatedAt: at };
  }
  return { status, closeEvidence: null, closedAt: null, updatedAt: at };
}

export function logActivity(item: TrackedItem, note: string, now = new Date()): Partial<TrackedItem> {
  const clean = validateTrackedText(note, 'activity note', 500);
  return {
    activity: [...item.activity.slice(-49), { at: now.toISOString(), note: clean }],
    updatedAt: now.toISOString(),
  };
}

export type Urgency = 'overdue' | 'due-today' | 'due-soon' | 'later' | 'no-date' | 'closed';

export function urgency(item: TrackedItem, now = new Date()): Urgency {
  if (!isOpen(item)) return 'closed';
  if (!item.dueAt) return 'no-date';
  const due = new Date(item.dueAt).getTime();
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayEnd = dayStart + 86_400_000;
  if (due < dayStart) return 'overdue';
  if (due < dayEnd) return 'due-today';
  if (due < dayEnd + 6 * 86_400_000) return 'due-soon';
  return 'later';
}

/** Open items that deserve attention now: overdue, due today, blocked,
 *  or waiting with a date inside a week. Sorted most urgent first. */
export function attentionItems(items: TrackedItem[], now = new Date()): TrackedItem[] {
  const rank: Record<Urgency, number> = {
    overdue: 0, 'due-today': 1, 'due-soon': 2, later: 3, 'no-date': 4, closed: 5,
  };
  return items
    .filter((i) => isOpen(i) && (urgency(i, now) !== 'later' || i.status === 'blocked'))
    .sort((a, b) => rank[urgency(a, now)] - rank[urgency(b, now)] ||
      String(a.dueAt ?? '9999').localeCompare(String(b.dueAt ?? '9999')));
}

export function describeItem(item: TrackedItem, now = new Date()): string {
  const due = item.dueAt ? `, due ${item.dueAt.slice(0, 10)} (${urgency(item, now)})` : '';
  const last = item.activity.at(-1);
  return `[${item.kind}/${item.status}] ${item.title}${due}` +
    (last ? ` - last: ${last.note}` : '') +
    (item.closeEvidence ? ` - closed: ${item.closeEvidence}` : '');
}
