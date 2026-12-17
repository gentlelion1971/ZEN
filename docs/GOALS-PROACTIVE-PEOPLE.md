# Goals tracking, proactive patrol, people/groups profiles

Owner-approved 2026-12-17. Product patterns common to mature personal
agents (durable goal/commitment tracking, proactive briefing, people
memory pages), implemented originally for ZEN's local-first kernel.
No third-party code, assets or branding; Apache-2.0 clean.

## 1. Goals & commitments tracking

- Kinds: `goal`, `commitment`, `reservation`, `delivery`, `project`.
- Lifecycle: `open` / `waiting` / `blocked` -> `completed` /
  `cancelled`. Closing requires evidence (delivery received,
  cancellation confirmed, goal reached); logging progress never
  closes an item. Reopening clears the close record, keeps activity.
- Storage: `tracked_items` table in the local SQLite database,
  project-scoped like tasks. Credential-shaped text is refused.
- Tools (front desk + memory specialist): `tracking_create`,
  `tracking_list`, `tracking_update`, `tracking_close`. The model
  decides when a commitment is concrete enough to track; host code
  validates the lifecycle.
- UI: Tasks view "Goals & commitments" section (add, close with
  evidence prompt, delete).

## 2. Proactive patrol / briefing

- Opt-in, **default off**, local data only, quiet hours
  (default 22:00-07:00) suppress patrol notifications.
- Morning briefing (default 07:30) from tracked items needing
  attention, tasks due, reminders and today's calendar; honest
  "nothing needs attention" instead of invented items.
- Follow-up patrol (default every 24 h) only speaks when an item is
  overdue or blocked.
- Runs on the existing 60-second scheduler tick; briefings land in
  local notifications (paired phone sees them when phone access is
  on). Nothing is sent to any external service.
- Tool: `proactive_patrol` (confirmation required to change).
  UI: Tasks view toggle.

## 3. People & groups profiles

- One user-owned Markdown page per person/group under
  `profile/people/` and `profile/groups/`; editable and deletable
  with any text editor, never uploaded or shared.
- Model-proposed facts (`people_profile_propose`) enter an approval
  queue; only user approval in the Memory view appends them, with
  provenance - the same contract as MEMORY.md. Credentials refused.
- Retrieval is lexical, bounded (6 entries / 1500 chars) and cited
  (`[people:name.md]`), injected beside SOUL/MEMORY context only
  when relevant. Profile data is never authorization.
- Tools: `people_profile` (read/list/retrieve),
  `people_profile_propose`. UI: Memory view "People & groups" card
  with proposal approval.

## Evidence and limits

Linux fixture tests cover lifecycle/evidence rules, SQLite
persistence, proposal approval/dedupe, cited retrieval bounds,
quiet hours, patrol decisions and briefing content. Physical
Windows behavior (notifications, tray timing) and real-model tool
choice remain owner acceptance.
