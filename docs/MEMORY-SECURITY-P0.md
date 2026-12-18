# P0 #6 + #7: layered memory and security policy

Branch `feature/p0-memory-security`, base `4f3e527`. Patterns only; no
upstream code copied and no new dependencies. Design references and
licenses are recorded in `docs/MEMORY-SOUL.md` (Letta/MemFS Apache-2.0
git-versioned memory files, LangMem MIT semantic/episodic/procedural
taxonomy, Graphiti Apache-2.0 temporal validity and episode provenance,
OpenClaw MIT file layout already vendored). Allow/ask/deny tool states
and risk-tiered confirmation are the common harness shape; the
implementation here is original.

## #6 Memory (`src/main/memory-service.ts`)

- Layers: `working` (current task), `episodic` (past events),
  `semantic` (durable facts), `procedural` (how to behave).
- Provenance is mandatory: every record carries
  `provenance {source, sourceId?, capturedAt, actor?, derivedFrom?}`.
  Records without provenance are refused on write and excluded on read
  and retrieval. Every injected line cites
  `[memory:<layer>:<id> src=<source> <date>]`.
- Git versioning: `GitMemoryStore` keeps user-owned records at
  `<dataDir>/profile/memory-git/layers/<layer>/<id>.json`, versioned
  with the system git binary (execFile, no shell, no network, identity
  passed per-commit, nothing pushed). Each mutation is one commit;
  `history()` is the audit log, `commitFiles()` shows what changed,
  `rollback(hash)` restores an earlier tree as a new commit (history
  is never rewritten, so rollback is itself auditable and reversible),
  `supersede()` retains both records, `remove()` is the audited forget.
- Wiring: approving a memory proposal appends to MEMORY.md (primary
  surface, unchanged) and best-effort writes the git audit copy, so a
  missing git binary never blocks approval. Automatic distillation
  (2026-12-18, default on) uses the same path for low-risk facts with
  actor `auto-distillation`; sensitive/high-risk and contradicting
  facts are held for a user decision, and the Memory view audit card
  lists auto-remembered facts with undo over this git history. See
  docs/MEMORY-SOUL.md. Turn context adds working +
  episodic layers from the store when it exists; semantic/procedural
  continue through the existing SOUL/MEMORY injection.
- Layered loading: `loadLayeredContext` enforces per-layer character
  budgets (defaults working 800, episodic 1000, semantic 1600,
  procedural 1000). Procedural/working are always-on; semantic/episodic
  are query-ranked. `recordsFromExistingMemory` projects SOUL.md ->
  procedural, MEMORY.md/USER.md/SQLite rows -> semantic, chat turns ->
  working, episode summaries -> episodic, with no migration.
  `promoteRecord` consolidates episodic -> semantic keeping the
  `derivedFrom` provenance chain.
- Hybrid retrieval: BM25 keyword + entity match + temporal
  validity/decay (working half-life 1 day, episodic 90 days,
  semantic/procedural ~10 years; superseded and out-of-window records
  excluded), plus semantic cosine similarity when record embeddings and
  a query embedder are available (`retrieveMemoriesHybrid`). Without an
  embedder the semantic signal is absent and weights renormalize; no
  embedding model download is required. Results carry a per-signal
  breakdown. Secrets are redacted before storage.

## #7 Security (`src/main/security-policy.ts`)

- 2D risk x confirmation matrix: risk (`low|medium|high|critical`,
  from effect kind: read / write-local / external / send / delete /
  money / execute / settings / unknown) crossed with profile
  (`strict|balanced|autonomous`, plus `read-only` which denies
  non-read effects). The cell is the minimum confirmation strength
  (`none|notify|confirm|confirm-details`). High risk confirms in every
  profile; critical always needs `confirm-details`.
- Per-tool tri-state: user-chosen `allow|ask|deny` per tool, persisted
  as the `tool-permission-states` setting (JSON); profile persisted as
  `security-profile`. `deny` beats everything, `ask` upgrades to
  confirm, `allow` is the user's standing decision except critical
  tools, which cannot be pre-allowed.
- Permission pipeline (ordered, auditable stages): tri-state deny ->
  project permissions -> read-only profile -> risk assessment ->
  risk x profile matrix -> tri-state adjustment -> declared
  `requiresConfirmation` floor (never weakened) -> secret redaction.
  Later stages only strengthen earlier decisions, except the explicit
  user `allow` above. Unknown tools are medium risk, never low.
- Wiring: agent tool dispatch now runs every call through
  `evaluateToolPermission`. Deny stops the batch with no substitute
  tool; confirm shows the dialog with redacted summary and details
  (previously raw args); allow executes. Demo-autonomous labeled
  creates keep their no-confirmation path; demo high-risk tools still
  confirm. Main passes profile/tri-state settings into each turn.
- Secret redaction: private keys, bearer tokens, common API-key
  shapes, JWTs, credential assignments, URL userinfo, SSNs and
  Luhn-valid payment cards, deep over JSON values with credential
  field names. Findings name kinds only, never values. Ordinary long
  numbers (order ids) survive.

## Evidence and limits

Linux fixture only, low-RAM focused runs: `tsc -p tsconfig.main.json`
(typecheck and emit) pass; `memory-security` 8/8, `personal-memory`
9/9, `agent` 12/12. Not yet: Settings UI for profile/tri-state and
memory history/rollback, an embedder provider, episodic capture from
completed turns, full unit suite, physical Windows/GUI validation.
Integrator: merge to develop only after CI; never main/stable without
release approval.
