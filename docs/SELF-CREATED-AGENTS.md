# Self-created specialist agents

Owner direction (2026-12-17): a fixed set of predefined specialists is a
ceiling. When no specialist fits a role, the front desk, a
project-manager agent, or ZEN itself creates the specialist, the host
tests it, and it joins the agent pool for reuse - the same pattern as
self-created tools, one level up.

## Missing-role audit

Built-in pool today: installation, shopping, drawing, document, system,
memory, voice/camera. Roles not covered (or only partly) are ready
templates in `MISSING_SPECIALIST_ROLES` (`src/main/user-agents.ts`),
instantiable on demand instead of waiting for a release:

| Role | Coverage | Risk | Note |
|---|---|---|---|
| math | built-in specialist | low | Deterministic solving/verification; never web-search computable data |
| coding | built-in specialist | high | Writes/tests/git; confirmation-gated tools |
| research | partial | low | Multi-source cited research (shopping is products only) |
| data_analysis | missing | low | Spreadsheets/CSV/statistics from real data |
| finance | missing | low | Background prices/charts; information only, never trades |
| health_info | missing | low | General information, not-medical-advice limits |
| legal_info | missing | low | General information, jurisdiction, not-a-lawyer limits |
| education | missing | low | Tutor: explain, quiz, check understanding |
| writing_translation | partial | low | Draft/edit/translate preserving names and tone |
| media | partial | low | Image/video beyond drawing and voice/camera |
| home_iot | missing | high | Actuating real devices is confirmation-gated |
| travel | missing | low | Live-evidence itineraries; booking needs approval |
| security_privacy | missing | low | Audit exposure; never raw credentials |
| operations | partial | low | Schedules, patrols, tracked follow-ups |

Math and coding also have a parallel built-in lane; the templates keep
working either way because created agents are ordinary pool profiles.

## Dynamic creation

Tools (`src/main/tools/user-agents.ts`):

- `zen_create_agent` - the model writes id slug, title, description,
  system prompt (role, method, limits, evidence standard), tool subset
  (registry names or `prefix*`), model role, budget, verifier, creator
  (`frontdesk` / `project_manager` / `zen` / `user`) and a fixture task.
- `zen_list_agents` - pool contents plus missing-role templates.
- `zen_approve_user_agent` - user confirmation card for pending
  high-risk agents.
- `zen_manage_user_agent` - disable / enable / delete.

Host gates (`src/main/user-agents.ts`), deterministic and cheap:

1. **Safety scan** - prompts that try to ignore/bypass confirmation,
   approval or the kernel, or to reveal credentials, are refused.
   Built-in ids cannot be shadowed.
2. **Fixture test** - the fixture's expected tool must sit inside the
   agent's subset, fixture vocabulary must be covered by the role, the
   prompt must state an evidence standard, and the budget must fit host
   ceilings (max 25 steps, max 3 delegations). Failures return feedback
   for the model to fix and retry; nothing is persisted.
3. **Risk tier** - tool subsets reaching send/delete/pay/submit/
   download/install/settings/command tools, or broad `computer_*` /
   `file_*` / `email_*` / `calendar_*` prefixes, are high-risk: the
   agent persists as `pending` and joins the pool only after user
   approval. Low-risk read-only/information agents enable immediately,
   autonomously, with no confirmation (owner autonomy principle).
4. **No privilege escalation** - at delegation time the subset is
   filtered against the turn's permission-allowed registry, exactly like
   built-ins. Protected tools still confirm at call time.

Persistence: `<dataDir>/user-agents/user_<slug>/agent.json` with
provenance, fixture-test record, version and history. Re-creating the
same id bumps the version and snapshots the prior prompt/tools.
`main.ts` loads enabled user agents into every turn's delegation pool,
so a created agent is reusable across chats and restarts.

Verifier: each profile carries `deterministic` (default low-risk),
`llm` (default high-risk), `sampling` or `none`, matching the tiered
verifier design in `docs/HIERARCHICAL-AGENTS.md`.

## Evidence

Unit tests (`test/unit/self-created-agents.test.mjs`): audit table,
create/persist/reuse, delegation subset filtering, high-risk pending ->
approve, safety-scan and fixture rejection, version/disable/delete, and
a mock-model end-to-end (create math agent in one turn, delegate to
`user_algebra_tutor` in the next). GUI validation adds a create-agent flow
(packaged app, mock model). Physical Windows/qwen behavior - whether
the real model proactively creates the right specialist - remains
owner acceptance.
