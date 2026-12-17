# Specialist agents

Owner idea (2026-12-17): installation handled by an installation agent,
shopping by a shopping agent, drawing by a drawing agent, and so on.

## Design

Yes, it works in ZEN's case, with one constraint from the approved P0
architecture: specialists are **profiles inside the single model-driven
Agent Loop**, not nested full agent runtimes.

- The **front-desk LLM** (resident model, e.g. qwen3.5:9b) owns
  understanding and chooses: answer directly, select tools from the
  registry, or delegate to a specialist via `zen_delegate_specialist`.
  No rule routes a request to a specialist.
- A **specialist profile** (`src/main/specialist-agents.ts`) carries its
  own system prompt, a tool subset drawn from the capability registry
  (exact names and `prefix*` patterns, filtered to the turn's
  permission-allowed tools), a model role (`frontdesk` shares the
  resident model; `vision`/`image` may load a specialist model through
  the residency manager), task state, and host-recorded evidence
  receipts.
- The **deterministic kernel is shared**: permissions, confirmation for
  protected effects, same-origin read-only browsing, evidence checks,
  step/resource limits. Delegation can never widen authority; a
  specialist only ever sees tools the turn already allowed.
- **Capability acquisition**: when a needed capability is missing, the
  specialist does not give up. It searches the registry
  (`zen_select_tools` over tools/MCP/skills), checks dependencies
  (bundled component present but not enabled), proposes any
  download/install with size and purpose for user approval, verifies
  readiness after install, then uses it. Declined or failed acquisition
  falls back to the closest alternative with an honest report.
- Delegation is bounded (max 3 per turn) and side-effect-free in the
  delegation step itself, like tool discovery.

## Specialists

| Id | Scope | Example tools |
|---|---|---|
| `installation` | Install/download/repair models, voice, OCR, browser; dependency and readiness checks | `zen_prepare_*`, `zen_diagnostics` |
| `shopping` | Product search/compare/verify with constraint preservation and evidence | `web_search`, `web_lookup`, `web_current_page` |
| `drawing` | Charts/diagrams/pictures from real data (local inventory first for system data) | `computer_inventory`, `image_generate` |
| `document` | Read/create/export documents and spreadsheets | `file_*`, `computer_office_*` |
| `system` | Inventory, files, apps, desktop, settings | `computer_*`, `zen_setting` |
| `memory` | Remember/recall/correct/forget; memory is data, never authorization | `memory_*`, `zen_preferences_*` |
| `voice_camera` | Voice, calls, camera, image understanding | `zen_prepare_voice`, `file_read_image` |
| `math` | Solve equations, calculate, verify, plot functions; deterministic background solver, never browser/desktop for computable math | `math_solve`, `math_evaluate`, `math_plot_data` |
| `coding` | Read/write/edit/debug/test code in workspace, git status/diff, create own tools when capability missing | `file_read`, `file_write`, `computer_shell`, `zen_create_tool` |
| `research_data` | Research + data analysis: background data tools first, sourced web research, tables/charts from real numbers | `weather_*`, `finance_*`, `web_search`, `math_*` |

## Wiring

- `src/main/specialist-agents.ts` — registry, delegation tool
  definition, delegation resolution/validation, acquisition plan, task
  state and receipts.
- `src/main/agent-context.ts` — the tool catalog always offers
  `zen_delegate_specialist`; `catalog.delegate()` loads the specialist
  subset plus discovery/delegation so the model can still search the
  full registry.
- `src/main/agent.ts` — handles the delegation call (validate, inject
  specialist prompt as the next-step reminder, record tool receipts
  against the specialist task, log specialist id + receipt counts only).

## Evidence

Mock-model unit tests (`test/unit/specialist-agents.test.mjs`) cover
registry subsets, invalid delegation, acquisition plans, and end-to-end
delegation for shopping, drawing (disk/RAM from `computer_inventory`,
never a site search) and installation. Physical Windows/qwen behavior
remains owner acceptance; fixture evidence is not a quality claim.
