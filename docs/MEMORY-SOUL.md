# SOUL / MEMORY personalization — research and design

Owner question (2026-12-16): Muse shows SOUL and MEMORY cards;
OpenAI memory is similar. Personalization is valuable but users do not
want private settings exposed. Is there mature open source to integrate?

Short answer: yes, several mature projects exist, but none should be
embedded whole into ZEN. The right move is the pattern the most
privacy-aligned projects converged on — user-owned plain Markdown files
(SOUL.md / MEMORY.md) plus structured local storage, model-proposed
memories behind explicit user approval, and bounded cited retrieval —
implemented on ZEN's existing SQLite store and vendored OpenClaw
retrieval code. This document records the evidence and the increment
that was built.

## What ZEN already had (audit, develop 5fc0c45f)

- SQLite `memories` table (better-sqlite3): `scope` global/project,
  `project_id`, `key`, `value` — project isolation already existed.
- Memory view UI: list/add/delete global and project memories.
- Injection: **all** global + project memories were concatenated into
  every system prompt, unbounded and uncited.
- Vendored OpenClaw memory-core (MIT, pin 1228732): `tokenize.ts`
  (CJK-aware) and `mmr.ts` (maximal marginal relevance), already used
  by `context-manager.ts` for history ranking.
- Personal Skills precedent: model drafts, user reviews before saving.
- Missing: SOUL/persona file, MEMORY.md, extraction, approval queue,
  retrieval ranking for memories, citations, forget workflow beyond
  row delete. No embedding model anywhere in the app.

## Mature open-source options (checked 2026-12-16)

| Project | License | Model | Local/offline | Embedding need | Windows packaging weight | Fit for ZEN |
| --- | --- | --- | --- | --- | --- | --- |
| Mem0 (mem0ai/mem0) | Apache-2.0 | LLM fact extraction, per user/agent/session, vector search; library, self-hosted Docker server, managed platform | Yes with Ollama + local vector store; defaults are OpenAI extraction + embeddings, Qdrant on disk, SQLite history | Yes (default text-embedding-3-small) | Python/TS library is embeddable, but adds vector DB + embedder + extraction calls; self-hosted server is Docker/Postgres | Adapt patterns (extraction, scoping, dedupe), do not embed: second store, embedding download, default-cloud gravity |
| Letta / MemGPT (letta-ai) | Apache-2.0 | Stateful agents, editable persona/human core-memory blocks + archival search; current product Letta Code, git-versioned MemFS Markdown memory, local backend with Ollama | Yes, local backend, no account; cloud is default backend, V1 self-hosted server retired 2026 | Archival search uses embeddings in classic design; MemFS is file-based | Whole agent harness — would be a second runtime, which AGENTS.md forbids | Adapt patterns (core vs archival memory, editable blocks, git-versioned files), do not embed runtime |
| Zep / Graphiti (getzep/graphiti) | Apache-2.0 (Graphiti); Zep service proprietary | Temporal knowledge graph: entities, facts with validity windows, episodes as provenance, hybrid BM25+vector+graph search | Self-hostable but needs Neo4j/FalkorDB/Neptune + LLM + embedder | Yes | Heavy: Python + graph database service | Borrow temporal-validity idea later (superseded facts), far too heavy now |
| LangMem (langchain-ai/langmem) | MIT | Python memory primitives for LangGraph: manage/search tools, background extraction/consolidation, semantic/episodic/procedural | Library only; storage is LangGraph store (in-memory/Postgres) | Yes for search index | Python-only, LangGraph-coupled, last release 0.0.30 (Oct 2025) | Borrow the three-type taxonomy (fact/preference/decision kinds), not the library |
| OpenClaw memory | MIT | Workspace Markdown: SOUL.md, USER.md, MEMORY.md, daily notes; hybrid retrieval, provenance, private-session-only long-term memory | Yes, plain files | Optional hybrid vector search | Already partially vendored in ZEN (tokenize/MMR) | **Closest fit.** Adopt file layout + retrieval; already licensed and integrated |
| Khoj (khoj-ai/khoj) | AGPL-3.0 | AI second brain over notes/docs, custom agents with persona, local embeddings, Ollama support | Self-host only since Khoj Cloud closed Apr 2026; Docker + Postgres/pgvector | Local sentence-transformers | Heavy server stack; AGPL copyleft conflicts with Apache-2.0 distribution | Do not embed (license + weight); persona-agent idea only |
| Basic Memory (basicmachines-co) | AGPL-3.0 | Markdown knowledge base, MCP-native, SQLite index derived from files, wikilink graph | Yes, local-first plain text | No model calls of its own | Python MCP server; AGPL | Do not embed (license); validate file-first + derived-index pattern |
| Markdown-memory pattern (OpenClaw/Hermes/Muse style) | n/a | SOUL.md + MEMORY.md + USER.md, user-visible/editable, bounded injection | Yes by construction | None required | Zero | **Adopt as primary surface** |

Verified facts above come from project repositories/docs and dated
third-party reviews read 2026-12-16; star counts and hosted pricing
were not relied on. Inference: packaging-weight and fit judgments are
ours, based on ZEN's Electron + better-sqlite3 + Ollama stack and the
AGENTS.md rules (single Agent Loop, no second runtime, no paid
services, storage separation).

## Recommendation

Local-first, transparent, user-owned:

1. **SOUL.md / MEMORY.md** in the private profile folder
   (`<dataDir>/profile/`), plain Markdown, editable in the Memory view
   cards or any editor, exportable by copying the file, deletable by
   deleting lines. Never uploaded; extraction and retrieval run only
   against the local Ollama endpoint.
2. **SQLite structured memory stays** for key/value facts with
   global/project isolation. Project memories are only injected into
   that project's chats.
3. **Extraction is proposal-only.** The local model suggests durable
   facts/preferences/relationships/decisions from a chat; they wait in
   a queue until the user approves (append to MEMORY.md with date and
   kind, or store project-scoped in SQLite) or rejects. Credential- or
   identifier-shaped proposals are refused deterministically before
   they can be queued.
4. **Retrieval is bounded and cited.** SOUL excerpt always; memory
   entries ranked by lexical relevance (vendored OpenClaw tokenize)
   and diversified with vendored MMR; top entries only, each line
   cited `[MEMORY.md]` or `[memory:<scope>:<key>]`. No embedding
   model download; revisit embeddings only if lexical recall proves
   insufficient on real data, using a small local Ollama embedder.
5. **Forget** is delete: remove the MEMORY.md line or the SQLite row;
   rejected proposals are discarded. Memory is user data, never
   authorization for external actions.

Why not embed Mem0/Letta: both are mature and permissively licensed,
but Mem0 adds a vector store + embedding dependency + a second memory
database to keep consistent with SQLite, and Letta is a competing
agent runtime (explicitly rejected in docs/UPSTREAM-INTEGRATION.md).
Their extraction/scoping/core-memory patterns are adopted instead.
Graphiti's temporal validity (facts supersede, never silently vanish)
is the most valuable future borrow once memory volume grows.

## Increment built (feature/stage5-memory-soul)

- `src/main/personal-memory.ts`: SOUL/MEMORY file storage with
  templates, size caps and atomic writes; proposal queue
  (validate/parse/queue/approve/reject, dedupe, secret refusal);
  local-model extraction; bounded cited retrieval via vendored
  tokenize + MMR.
- `src/main/main.ts` (minimal hunks): IPC `soul-memory:*`; turn
  context now injects the cited personal-context block instead of
  concatenating all memories unbounded.
- `src/preload/preload.ts`: `soulMemory` bridge + types.
- Memory view: SOUL and MEMORY cards (view/edit/save, file paths
  shown), proposal review (suggest from chat, approve/reject),
  existing global/project tables unchanged.
- `test/unit/personal-memory.test.mjs`: file round-trip, queue
  approve/reject/dedupe, project isolation, secret refusal, bounded
  cited retrieval.

Remaining: automatic post-turn extraction proposals (opt-in setting),
USER.md profile card, temporal supersession, optional local embeddings
behind measured recall need, physical Windows verification.

## Stage 6 improvements (2026-12-16)

- USER.md joins SOUL.md/MEMORY.md as a user-owned card (who the user is),
  injected as a bounded cited excerpt.
- Opt-in automatic post-turn memory proposals: default off, local Ollama
  only, approval queue only; nothing is remembered without approval.
- Temporal supersession: extraction may mark a proposal as superseding an
  exact older approved memory; on approval the old bullet is retained
  struck through with provenance and excluded from retrieval.
- Retrieval: superseded entries skipped, provenance stripped before
  injection, approved-date recency boost, near-duplicate suppression.
  Project isolation unchanged; no second runtime or vector database.

## Automatic distillation (owner direction 2026-12-18)

Remembering must be grandma-usable: no approval chore. Post-turn
extraction is **default ON** (local Ollama only; an explicit user OFF
in the Memory view is kept). Extracted candidates go through
`distillProposals` in `src/main/personal-memory.ts`:

- **Low-risk facts auto-apply** with provenance: appended to MEMORY.md
  marked `(kind, auto-remembered YYYY-MM-DD)`, one git commit in
  `profile/memory-git` with source chat and actor `auto-distillation`
  (project facts go to SQLite project memory instead).
- **Sensitive/high-risk facts are held** for an explicit user
  decision: deterministic keyword boundary for health, money, identity
  documents, precise location, legal/immigration, beliefs/identity
  attributes and contact identifiers. Credential-shaped text is still
  refused before queueing.
- **Contradictions are quarantined**: a candidate that supersedes or
  conflicts with an existing memory (same subject, different negation,
  number, weekday or month) is held with the earlier fact shown;
  nothing is silently overwritten. Approving a held contradiction
  uses the existing supersession path.
- **Undo/audit**: the Memory view "Remembered automatically" card
  lists every auto-remembered fact with one-click undo (removes the
  MEMORY.md bullet and the git record as a new audit commit; approved
  or hand-written memories are never touched by undo) and shows the
  git history audit log - the same history as
  `git -C profile/memory-git log`.

Regression tests: `test/unit/memory-distillation.test.mjs`.
