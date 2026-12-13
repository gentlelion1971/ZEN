// Unit tests for the v0.2.19 "Today" aggregation (src/main/today.ts): the
// four existing data sources merge into one chronological list for TODAY
// only — events, reminders, open tasks and watches due today, plus open
// items that are overdue. Nothing is invented: an item appears only when
// its stored time falls today or before and it is still open.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateToday, startOfLocalDay, todayLabel } from '../../dist/main/today.js';

// A fixed local noon, so "today" is stable no matter when the test runs.
const NOW = new Date(2026, 10, 29, 12, 0, 0);
const iso = (y, m, d, h, min = 0) => new Date(2026, m, d, h, min, 0).toISOString();

const input = {
  events: [
    { id: 'e-morning', title: 'Morning event', startAt: iso(2026, 10, 29, 9), endAt: iso(2026, 10, 29, 10), location: 'Hall' },
    { id: 'e-afternoon', title: 'Afternoon event', startAt: iso(2026, 10, 29, 15), endAt: iso(2026, 10, 29, 16), location: '' },
    { id: 'e-tomorrow', title: 'Tomorrow event', startAt: iso(2026, 10, 30, 9), endAt: iso(2026, 10, 30, 10), location: '' },
  ],
  reminders: [
    { id: 'r-today', title: 'Reminder today', remindAt: iso(2026, 10, 29, 8), done: 0 },
    { id: 'r-overdue', title: 'Overdue reminder', remindAt: iso(2026, 10, 28, 18), done: 0 },
    { id: 'r-done', title: 'Done reminder', remindAt: iso(2026, 10, 28, 18), done: 1 },
  ],
  tasks: [
    { id: 't-today', title: 'Task due today', status: 'open', dueAt: iso(2026, 10, 29, 17) },
    { id: 't-overdue', title: 'Overdue task', status: 'open', dueAt: iso(2026, 10, 27, 12) },
    { id: 't-done', title: 'Done task due today', status: 'done', dueAt: iso(2026, 10, 29, 17) },
    { id: 't-nodate', title: 'Task with no due date', status: 'open', dueAt: null },
  ],
  watches: [
    { id: 'w-today', name: 'Watch due today', kind: 'email', active: 1, nextRunAt: iso(2026, 10, 29, 7) },
    { id: 'w-inactive', name: 'Inactive watch', kind: 'web', active: 0, nextRunAt: iso(2026, 10, 29, 7) },
    { id: 'w-norun', name: 'Watch with no next run', kind: 'web', active: 1, nextRunAt: null },
    { id: 'w-tomorrow', name: 'Watch tomorrow', kind: 'web', active: 1, nextRunAt: iso(2026, 10, 30, 7) },
  ],
};

test('today: only today items appear, earliest first', () => {
  const { today } = aggregateToday(input, NOW);
  assert.deepEqual(
    today.map((i) => i.id),
    ['watch:w-today', 'reminder:r-today', 'event:e-morning', 'event:e-afternoon', 'task:t-today'],
  );
  assert.equal(today.every((i) => !i.overdue), true);
});

test('today: overdue open items appear separately, oldest first', () => {
  const { overdue } = aggregateToday(input, NOW);
  assert.deepEqual(
    overdue.map((i) => i.id),
    ['task:t-overdue', 'reminder:r-overdue'],
  );
  assert.equal(overdue.every((i) => i.overdue), true);
});

test('today: done reminders/tasks, undated tasks, inactive watches and future items are excluded', () => {
  const { today, overdue } = aggregateToday(input, NOW);
  const ids = [...today, ...overdue].map((i) => i.id);
  for (const excluded of ['event:e-tomorrow', 'reminder:r-done', 'task:t-done', 'task:t-nodate', 'watch:w-inactive', 'watch:w-norun', 'watch:w-tomorrow']) {
    assert.equal(ids.includes(excluded), false, `${excluded} must not appear`);
  }
});

test('today: item kinds and navigation targets', () => {
  const { today } = aggregateToday(input, NOW);
  const byId = Object.fromEntries(today.map((i) => [i.id, i]));
  assert.equal(byId['event:e-morning'].kind, 'event');
  assert.equal(byId['event:e-morning'].target, 'calendar');
  assert.equal(byId['event:e-morning'].detail, 'Hall');
  assert.equal(byId['task:t-today'].kind, 'task');
  assert.equal(byId['task:t-today'].target, 'tasks');
  assert.equal(byId['watch:w-today'].detail, 'Email watch');
  // v0.2.19: the row already shows the kind label, so reminders and tasks
  // carry no detail — otherwise the row reads "Reminder · Reminder".
  assert.equal(byId['reminder:r-today'].detail, '');
  assert.equal(byId['task:t-today'].detail, '');
});

test('today: empty sources give empty lists', () => {
  const result = aggregateToday({ events: [], reminders: [], tasks: [], watches: [] }, NOW);
  assert.deepEqual(result, { today: [], overdue: [] });
});

test('today: startOfLocalDay is local midnight', () => {
  const start = startOfLocalDay(NOW);
  assert.equal(start.getHours(), 0);
  assert.equal(start.getMinutes(), 0);
  assert.equal(start.getDate(), 29);
});

test('today: label names the day', () => {
  assert.match(todayLabel(NOW), /November 29, 2026/);
});
