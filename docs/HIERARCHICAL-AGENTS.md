# Hierarchical agent organization

Owner design, 2026-12-17. Implemented in `src/main/hierarchical-agents.ts`.

## Organization

```
User
  Frontdesk agent        takes the request, creates the project, delivers
    Project manager      analyzes, creates sub-agents + workflow, assembles
      Sub-agents         dedicated tasks (shopping, drawing, installation, ...)
      Verifier           separate role, checks sub-results (tiered, below)
```

The frontdesk takes a request and creates a project with a project-manager
(PM) agent. The PM analyzes the request, creates sub-agents and a workflow
(sub-tasks with priorities and dependencies), dispatches dedicated tasks to
sub-agents, assembles their results into one piece, and hands it back to the
frontdesk, which hands it to the user. Task state propagates upward from
authoritative child facts, never from model prose.

This is an organization of **roles inside the single Agent Loop kernel**, not
nested full runtimes. Every node is a profile — prompt scope, tool pool,
agent pool, step budget — executed by the same loop under the same
deterministic boundary (permissions, evidence checks, resource limits).
Different roles may share the same physical local LLM with separate bounded
contexts. Specialist profiles (installation, shopping, drawing, document,
system, memory, voice/camera) plug in as sub-agent profiles.

## Pools and scheduling

Each agent has:

- a **tool pool**: tools it may use directly. Delegation never widens it.
- an **agent pool**: agent profiles it may delegate to.
- an **in-memory schedule**: a priority queue (`urgent > high > normal >
  low`, with aging so low-priority work is not starved) under per-resource
  concurrency caps. Local-PC reality is explicit: model-class and GPU-class
  work default to concurrency 1 (one resident model on an RTX 3060-class
  card), CPU 4, IO 8. A blocked resource class never blocks other classes.
  An admission callback can further gate starts on live RAM/VRAM pressure.

## Recursive resolution

For any need, an agent resolves in this order, recursively:

1. **Tool pool** — if the needed tool is in its own pool, use it.
2. **Agent pool** — if an agent in its pool can take the capability,
   delegate and wait for the result.
3. **Web** — search the web for a solution (including capability
   acquisition: check dependencies, propose download/install with user
   approval, then use it).
4. **Escalate** — return the issue to the parent agent, which retries the
   same order with its own pools. The frontdesk escalating means the user
   receives an honest blocked report naming everything that was tried.

Never easy give-up: every escalation carries the tried list.

## Verification, and the PC-resource question

Yes, a parent should verify a child's result — but not with a full LLM pass
on everything, because the verifier would compete with the work for the same
GPU. Verification is tiered:

| Tier | When | Cost |
| --- | --- | --- |
| Deterministic (always) | Every sub-result: claimed effects need successful receipts, evidence must exist, empty/failed results fail | No model call |
| LLM verifier | High-stakes tasks, low producer confidence (< 0.7), or missing evidence | One bounded model call, scheduled as model-class work |
| Sampled LLM | Routine confident work, sampled (default 10%) | Amortized |
| Deferred | LLM tier earned but RAM/VRAM pressure is high (routine stakes only; high-stakes is never deferred) | Zero now; result is explicitly marked unverified, never silently approved |

The verifier is a **separate role** with no tools and no mutation authority;
an agent never approves its own work. Deterministic receipt checks catch
false completion (claiming an effect no tool receipt supports) for free,
which is the most common failure; the LLM verifier is reserved for semantic
correctness where it earns its GPU time.

## Limits

Depth ≤ 3 (frontdesk → PM → sub-agent → verifier), ≤ 12 agents and ≤ 16
sub-tasks per project, 25-step budget per agent, dependency waves with
cycle detection (unresolvable dependencies escalate, never hang). All
limits are constructor-injected for tests and hardware profiles.

## Status

Runtime, scheduler, resolution, verifier tiers, and PM assembly are
implemented with injected model/tool callbacks (the LLM owns planning,
delegation choice, and assembly wording; host code owns bounds, scheduling,
evidence, and state). Wiring the callbacks to the production turn path and
physical Windows/qwen3.5:9b behavior are integration/acceptance steps;
fixture evidence does not claim them.

## Upstream evaluation (checked 2026-12-17)

Closest reusable systems for the hierarchy. Pattern adopted in every case:
**adapt the pattern into the ZEN kernel; do not add a second full runtime**
(P0 architecture rule). ZEN already owns the Agent Loop, tool boundary,
SQLite session/trace store, resource admission, and Electron packaging.

| System | Stack / license | Hierarchy pattern | Fit for ZEN | Decision |
| --- | --- | --- | --- | --- |
| Mastra | TypeScript, Apache-2.0, Node >= 22.13 | Supervisor with subagents-as-tools, delegation hooks, step caps; graph workflows with suspend/resume; memory + scorers | Closest: same language/runtime generation (ZEN Node 22.16 / Electron 37), subagents-as-tools matches our delegation, scorers match tiered verification, suspend/resume matches waiting-permission/answer states | Adapt patterns now (done: delegation caps, tiered verifier). Spike candidate for workflow/checkpoint pieces only |
| LangGraph JS | TypeScript, MIT | Supervisor / subgraphs, checkpointing; LangChain now recommends supervisor via tool calling, wrapping subagents as tools | Checkpointing and subgraph state are the valuable parts; graph DSL would compete with the model-driven loop if adopted wholesale | Adapt patterns (checkpointed project state, subagents-as-tools). Spike candidate for checkpoint piece only |
| Microsoft Agent Framework 1.0 | .NET / Python / Go (AutoGen + Semantic Kernel), Magentic orchestrator | Manager-led multi-agent orchestration | No TypeScript; would mean a second runtime/process and IPC boundary on the user's PC | Reference only (Magentic manager pattern), no adoption |
| CrewAI | Python | Hierarchical process with manager agent delegating to crew | Manager/crew shape validates the owner design; Python runtime does not fit the Electron app | Reference only |
| OpenAI Agents SDK | Python / TypeScript | Agents-as-tools, handoffs, guardrails | Agents-as-tools + guardrails validate delegation + boundary design; cloud-first assumptions, no local resource admission | Adapt patterns (guardrails = deterministic boundary), no runtime adoption |

### Spike criteria (@mastra/core or @langchain/langgraph pieces)

A spike may adopt a **piece** (workflow suspend/resume, checkpointing,
scorers) only if all of these hold, measured on the packaged app:

1. **Bundle size**: added asar size and startup time stay within budget
   (record before/after; no multi-MB dependency for a pattern we already
   implement in ~600 lines).
2. **Electron fit**: runs in the main process under Electron 37 / Node
   22.16 with no native rebuilds, no worker assumptions that break
   packaging, and no network calls in local-only mode.
3. **Ollama fit**: works against the local Ollama endpoint through ZEN's
   residency/admission gate — never bypasses leases, never loads a second
   model copy, respects VRAM caps.
4. **Kernel ownership**: ZEN keeps the Agent Loop, tool boundary,
   permissions, evidence checks, and SQLite trace; the piece is replaceable
   behind our interface, with its tests adapted, license/NOTICE recorded.
5. **Measured win**: the piece must beat the in-kernel implementation on a
   named scenario (e.g. suspend/resume across app restart for a waiting
   project) in the acceptance matrix, not just exist.

Until a spike passes all five, the in-kernel hierarchy in
`src/main/hierarchical-agents.ts` is the implementation.


## PM orchestrator puzzle loop (owner design 2026-12-17 evening)

The PM does not forward sub-results to the user. It decomposes the request
into puzzle pieces (`zen_puzzle_plan`: title, observable criterion, route
tool / create-tool / create-agent / delegate / answer, expected tools),
gets each piece, checks feedback for missing or incorrect pieces against
the original request, and ping-pongs (max 3 alignment rounds, step budget
unchanged) until every piece aligns - only then does it assemble and
deliver. Piece state is host-derived from tool receipts
(`src/main/orchestrator-puzzle.ts`): action pieces close only on a
successful receipt, answer pieces on cited evidence, failures mark a piece
incorrect for an alternative retry. Tiered verification applies per piece.
Budget exhaustion delivers an honest blocked report naming open pieces.
Progress is one coalesced line in the right panel. Demo one-by-one runs as
pieces, one skill per piece.
