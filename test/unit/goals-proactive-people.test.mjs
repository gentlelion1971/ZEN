// Goals/commitments tracking, proactive patrol, people/groups profiles.
// Concepts from mature personal-agent patterns; original implementation.
// All code, comments and docs in this project are English only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  attentionItems, logActivity, normalizeNewItem, transition, urgency,
} from '../../dist/main/goals-tracking.js';
import {
  approveProfileProposal, buildPeopleContext, listProfileProposals, listProfiles,
  queueProfileProposal, rejectProfileProposal, writeProfile,
} from '../../dist/main/people-profiles.js';
import {
  buildBriefing, buildFollowUp, inQuietHours, parseProactiveConfig, patrolDecision,
} from '../../dist/main/proactive.js';
import * as store from '../../dist/main/store.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zen-goals-'));
const item = (patch = {}) => ({
  id: 'x', kind: 'delivery', title: 'Package', detail: '', status: 'open',
  dueAt: null, projectId: null, activity: [], closeEvidence: null,
  createdAt: '2026-12-17T00:00:00.000Z', updatedAt: '2026-12-17T00:00:00.000Z',
  closedAt: null, ...patch,
});

test('tracking lifecycle: close requires evidence, progress never closes', () => {
  const open = item();
  assert.throws(() => transition(open, 'completed', ''), /close evidence/);
  assert.throws(() => transition(open, 'cancelled', undefined), /close evidence/);
  const closed = transition(open, 'completed', 'Delivery received Dec 17, signed by front desk.');
  assert.equal(closed.status, 'completed');
  assert.ok(closed.closedAt);
  const reopened = transition({ ...open, ...closed }, 'open', undefined);
  assert.equal(reopened.closeEvidence, null);
  const noted = logActivity(open, 'Carrier says out for delivery.');
  assert.equal(noted.activity.length, 1);
  assert.equal(noted.status, undefined); // logging does not change status
  assert.throws(() => normalizeNewItem({ kind: 'goal', title: 'wifi password is hunter2' }), /credential/);
  assert.throws(() => normalizeNewItem({ kind: 'nope', title: 'Valid title' }), /kind/);
});

test('tracking urgency and attention ordering', () => {
  const now = new Date(2026, 11, 17, 9, 0);
  const overdue = item({ id: 'a', dueAt: new Date(2026, 11, 15).toISOString() });
  const today = item({ id: 'b', dueAt: new Date(2026, 11, 17, 18).toISOString() });
  const later = item({ id: 'c', dueAt: new Date(2027, 0, 30).toISOString() });
  const blocked = item({ id: 'd', status: 'blocked', dueAt: new Date(2027, 0, 30).toISOString() });
  const closed = item({ id: 'e', status: 'completed', dueAt: new Date(2026, 11, 1).toISOString() });
  assert.equal(urgency(overdue, now), 'overdue');
  assert.equal(urgency(today, now), 'due-today');
  assert.deepEqual(attentionItems([later, closed, blocked, today, overdue], now).map((i) => i.id),
    ['a', 'b', 'd']);
});

test('tracked items persist in SQLite with activity and close evidence', () => {
  const dir = tmp();
  store.initDb(dir);
  const created = store.createTrackedItem(normalizeNewItem({
    kind: 'reservation', title: 'Hotel in Chicago', dueAt: '2026-12-20T15:00:00Z', projectId: null,
  }));
  assert.equal(created.status, 'open');
  store.updateTrackedItem(created.id, logActivity(created, 'Confirmation email received.'));
  const afterNote = store.getTrackedItem(created.id);
  assert.equal(afterNote.status, 'open');
  assert.equal(afterNote.activity.length, 1);
  store.updateTrackedItem(created.id, transition(afterNote, 'cancelled', 'Hotel confirmed cancellation.'));
  const closed = store.getTrackedItem(created.id);
  assert.equal(closed.status, 'cancelled');
  assert.match(closed.closeEvidence, /cancellation/);
  assert.equal(store.listTrackedItems().length, 1);
  store.deleteTrackedItem(created.id);
  assert.equal(store.listTrackedItems().length, 0);
  store.closeDb();
});

test('people/groups profiles: proposal approval, dedupe, cited bounded retrieval', () => {
  const dir = tmp();
  writeProfile(dir, 'people', 'Emily', '# Emily\n- Plays cello in the youth orchestra.\n');
  const proposal = queueProfileProposal(dir, 'people', 'Emily', 'Applying to college for astrophysics.', 'chat-1');
  assert.ok(proposal);
  // Not saved before approval; duplicate queue refused.
  assert.doesNotMatch(listProfiles(dir, 'people')[0].content, /astrophysics/);
  assert.equal(queueProfileProposal(dir, 'people', 'Emily', 'Applying to college for astrophysics.', null), null);
  const page = approveProfileProposal(dir, proposal.id);
  assert.match(page.content, /astrophysics\. \(approved \d{4}-\d{2}-\d{2}\)/);
  assert.equal(listProfileProposals(dir).length, 0);
  const rejected = queueProfileProposal(dir, 'groups', 'Chess Club', 'Meets on Fridays.', null);
  rejectProfileProposal(dir, rejected.id);
  assert.equal(listProfiles(dir, 'groups').length, 0);
  assert.throws(() => queueProfileProposal(dir, 'people', 'Emily', 'Her password is hunter2.', null), /credential/);
  const context = buildPeopleContext(dir, 'What does Emily play in the orchestra?');
  assert.match(context, /Emily: Plays cello/);
  assert.match(context, /\[people:emily\.md\]/);
  assert.equal(buildPeopleContext(dir, 'What is the weather tomorrow?'), '');
  assert.ok(buildPeopleContext(dir, 'Emily college astrophysics orchestra cello', { maxChars: 200 }).length <= 400);
});

test('proactive patrol: opt-in default off, quiet hours, briefing and follow-up', () => {
  const off = parseProactiveConfig('');
  assert.equal(off.enabled, false);
  assert.equal(patrolDecision(off, { lastBriefingDate: null, lastFollowUpAt: null },
    new Date(2026, 11, 17, 8, 0)), 'none');
  const on = parseProactiveConfig(JSON.stringify({ enabled: true, briefingTime: '07:30' }));
  assert.equal(inQuietHours(on, new Date(2026, 11, 17, 23, 0)), true);
  assert.equal(inQuietHours(on, new Date(2026, 11, 17, 3, 0)), true);
  assert.equal(inQuietHours(on, new Date(2026, 11, 17, 12, 0)), false);
  assert.equal(patrolDecision(on, { lastBriefingDate: null, lastFollowUpAt: null },
    new Date(2026, 11, 17, 23, 0)), 'none'); // quiet hours win
  assert.equal(patrolDecision(on, { lastBriefingDate: null, lastFollowUpAt: null },
    new Date(2026, 11, 17, 8, 0)), 'briefing');
  assert.equal(patrolDecision(on, { lastBriefingDate: '2026-12-17', lastFollowUpAt: null },
    new Date(2026, 11, 17, 12, 0)), 'follow-up');
  assert.equal(patrolDecision(on, { lastBriefingDate: '2026-12-17', lastFollowUpAt: new Date(2026, 11, 17, 11).toISOString() },
    new Date(2026, 11, 17, 12, 0)), 'none');

  const now = new Date(2026, 11, 17, 8, 0);
  const overdue = item({ title: 'Package delivery', dueAt: new Date(2026, 11, 15).toISOString() });
  const briefing = buildBriefing({
    tracked: [overdue],
    tasks: [{ title: 'Call the school', status: 'open', dueAt: new Date(2026, 11, 17, 17).toISOString() }],
    reminders: [], events: [{ title: 'Dentist', startAt: new Date(2026, 11, 17, 10).toISOString(), location: 'Clinic' }],
  }, now);
  assert.match(briefing, /Package delivery/);
  assert.match(briefing, /Call the school/);
  assert.match(briefing, /Dentist/);
  assert.match(buildBriefing({ tracked: [], tasks: [], reminders: [], events: [] }, now), /Nothing tracked/);
  assert.match(buildFollowUp([overdue], now), /Follow-up/);
  assert.equal(buildFollowUp([item({ dueAt: new Date(2027, 0, 30).toISOString() })], now), null);
});
