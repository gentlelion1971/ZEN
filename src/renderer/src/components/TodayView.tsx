// "Today" view: everything due today in one place — calendar events,
// reminders, tasks and watches due today, plus open items that are overdue.
// Uses only the app's existing data (calendar events/reminders, all tasks,
// watches); nothing is invented. Clicking an item navigates to the view
// that owns it. All code, comments, log messages and docs in this project
// are English only.

import React, { useEffect, useState } from 'react';
import { aggregateToday, todayLabel, type TodayItem } from '../../../main/today.js';

interface Props {
  onNavigate: (view: 'calendar' | 'tasks') => void;
}

const KIND_LABEL: Record<TodayItem['kind'], string> = {
  event: 'Event',
  reminder: 'Reminder',
  task: 'Task',
  watch: 'Watch',
};

function formatTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function TodayRow({ item, onNavigate }: { item: TodayItem; onNavigate: (view: 'calendar' | 'tasks') => void }) {
  return (
    <button className="today-row" onClick={() => onNavigate(item.target)}>
      <span className="today-time">{formatTime(item.time)}</span>
      <span className="today-body">
        <span className="today-title">{item.title}</span>
        <span className="muted today-detail">
          {KIND_LABEL[item.kind]}
          {item.detail ? ` · ${item.detail}` : ''}
        </span>
      </span>
      {item.overdue && <span className="today-badge-overdue">Overdue</span>}
    </button>
  );
}

export default function TodayView({ onNavigate }: Props) {
  const [today, setToday] = useState<TodayItem[]>([]);
  const [overdue, setOverdue] = useState<TodayItem[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const now = new Date();
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString();
    Promise.all([
      window.agent.calendar.events(dayStart, dayEnd).catch(() => []),
      window.agent.calendar.reminders().catch(() => []),
      window.agent.tasks.listAll().catch(() => []),
      window.agent.watches.list().catch(() => []),
    ])
      .then(([events, reminders, tasks, watches]) => {
        // v0.2.32: each source's .catch only handles a rejection — a
        // source resolving null would flow straight into
        // aggregateToday and throw there. Normalize to [] first.
        const result = aggregateToday(
          {
            events: (Array.isArray(events) ? events : []) as { id: string; title: string; startAt: string; endAt: string; location: string }[],
            reminders: (Array.isArray(reminders) ? reminders : []) as { id: string; title: string; remindAt: string; done: number }[],
            tasks: (Array.isArray(tasks) ? tasks : []) as { id: string; title: string; status: 'open' | 'done'; dueAt: string | null }[],
            watches: (Array.isArray(watches) ? watches : []) as { id: string; name: string; kind: 'email' | 'web'; active: number; nextRunAt: string | null }[],
          },
          now,
        );
        setToday(result.today);
        setOverdue(result.overdue);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  const now = new Date();
  return (
    <div className="view">
      <h2>Today</h2>
      <p className="muted">{todayLabel(now)}</p>
      {!loaded ? (
        <p className="muted">Loading today…</p>
      ) : today.length === 0 && overdue.length === 0 ? (
        <div className="empty">
          Nothing scheduled for today. Events, reminders, tasks and watches due today will show up here.
        </div>
      ) : (
        <>
          {overdue.length > 0 && (
            <>
              <div className="section">Overdue</div>
              {overdue.map((item) => (
                <TodayRow key={item.id} item={item} onNavigate={onNavigate} />
              ))}
            </>
          )}
          {today.length > 0 && (
            <>
              <div className="section">Today</div>
              {today.map((item) => (
                <TodayRow key={item.id} item={item} onNavigate={onNavigate} />
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
