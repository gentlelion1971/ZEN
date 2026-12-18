# Durable blackboard (P0 #3+#4+#5)

`src/main/durable-blackboard.ts` is a separable host-boundary module. It
imports nothing from the puzzle board or the agent loop, so it can land
independently of puzzle work; the integrator wires three hook points.

## What it provides

- **#3 Checkpoint / snapshot / interrupt-resume.** A board state
  (contract, pieces, progress ledger, budget usage, status) persists to
  `<dataDir>/blackboards/<boardId>.json` atomically (temp file, fsync,
  rotate to `.bak`, rename) inside a SHA-256-checksummed envelope. Load
  verifies the checksum and falls back to the backup; a stale writer
  (lower sequence than stored) is refused, so progress never rewinds.
  `interrupt(reason)` checkpoints why work stopped and whether it may
  resume; `resumePlan()` returns only the open pieces (done pieces keep
  their receipts and are never redone), remaining budget, stall state,
  and a bounded system-context block. Resume is refused for terminal
  boards, non-resumable interrupts, passed deadlines, and exhausted
  budgets. `listResumable()` + `prune()` support startup recovery and
  retention (default: keep 20 boards, 7 days).
- **#4 Typed contract + budget/permission propagation.** Every unit of
  work carries a `TaskContract` (request id, goal, observable criterion,
  depth, budget, permissions, deadline). `deriveChildContract()` only
  narrows: budget clamps to the parent's remaining allowance, one
  delegation is spent on the child itself, permissions are intersected
  (folders by true set intersection, email accounts and tool pool by
  membership, booleans by AND), the deadline never extends past the
  parent's, and depth caps at 3. Every narrowing is reported in
  `adjustments` for model feedback. `BudgetAccount` records host-side
  consumption and refuses work past cap or deadline; unused child
  allocation can be released back to the parent. Folder grants are
  explicit (`'unrestricted'` vs an allow-list) so the main-chat/project
  empty-list ambiguity is resolved once, in `contractPermissionsFrom()`.
- **#5 Progress ledger + stall detection.** Host-recorded steps, tool
  outcomes, piece transitions, delegations, checkpoints, interrupts and
  resumes append to a bounded ledger (500 entries, compaction counted,
  sequence numbers monotonic across restore). `detectStall()` reads only
  ledger facts: time since last real progress (successful tool receipt
  or completed piece), steps without progress, and repeated identical
  failures. It returns reasons plus a deterministic suggestion
  (`continue`, `try-alternative`, `escalate`, `blocked-report` when the
  budget is exhausted). Model narration never counts as progress.

## Integration hooks (wired 2026-12-18, feature/p0-integrated)

1. **Turn start (wired):** `runAgentTurn` builds a root contract from
   the turn's resolved `ProjectPermissions` when the caller passes
   `blackboardDir` (main passes the data directory). The board stays
   in memory until the first tool receipt or puzzle plan, so a plain
   no-tool chat turn leaves no checkpoint file.
2. **Each receipt / terminal state (wired):** every handler receipt
   appends to the progress ledger, consumes budget, syncs puzzle
   pieces via `piecesFromSnapshot()`, and checkpoints; puzzle plans
   checkpoint too. At turn end an aborted/error turn is
   `interrupt(...)`-ed (resumable), a step-limit or unaligned-pieces
   turn checkpoints as `blocked`, otherwise `done`. Stall reasons
   from the ledger are fed into puzzle ping-pong alignment feedback.
   Checkpoint failures never fail the turn. Not yet wired:
   waiting-permission/answer interrupts, and child-contract
   derivation on delegation (`deriveChildContract` +
   `projectPermissionsFrom`) - specialist subsets are already
   permission-filtered, and deriving a contract the loop does not
   enforce would be decoration, so it stays deferred until budget
   enforcement lands with it.
3. **Startup (partially wired):** startup prunes terminal/expired
   boards and logs the resumable count (never request text).
   Deferred: the resume offer itself - `DurableBlackboard.restore`
   + `resumePlan()` context injection and `markResumed()` need a UI
   surface and a continue-turn path, which do not exist yet. Boards
   persist under `<dataDir>/blackboards/` for that step; nothing
   auto-resumes or replays effects.

## Safety notes

Board ids are validated (`[A-Za-z0-9_-]{1,80}`) so a checkpoint path can
never escape the blackboards directory. Checkpoint files are written
`0600`. The state stores caller-passed summaries only: never tool
arguments, credentials, or message bodies beyond the original request
text the caller explicitly checkpoints. A corrupt, tampered, or
malformed checkpoint is rejected whole, never half-trusted.

## Tests

`test/unit/durable-blackboard.test.mjs` (15 tests): permission
conversion and folder intersection, child-contract clamping and depth
cap, budget consumption/release/deadline, stall thresholds and
suggestions, ledger bounds, checkpoint round-trip with
interrupt/resume, backup fallback and tamper rejection, stale-writer
refusal, path-traversal rejection, resumable listing and pruning, and
resume refusal cases.
