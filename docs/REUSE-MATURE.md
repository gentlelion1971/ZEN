# Reuse-mature audit (2026-12-17)

Owner principle: always reuse mature, licensed, maintained components instead
of reinventing and spending long test cycles on unstable new code. Build
in-house only what is a must-have durable advantage once stable. Cloud
connection is user-configured in Settings; the local model stays the default,
so integration/stability/signed distribution can be improved on our side
without giving up local-first.

Decisions: **keep** = already mature upstream, stay; **adopt** = wire it in
(next integration step, low risk); **spike** = time-boxed evaluation against
written criteria before any adoption; **reject** = do not use, with reason.
Effort is engineering time excluding owner physical acceptance.

## Audit table

| Area | Current state | Mature option | Decision | Effort / risk | License |
|---|---|---|---|---|---|
| Cloud model providers | OpenAI-compatible client (`openai-chat.ts`), presets OpenAI/DeepSeek/custom, key in OS credential store, local default | Same client + official compatibility endpoints: Anthropic `https://api.anthropic.com/v1`, Gemini `https://generativelanguage.googleapis.com/v1beta/openai`, OpenRouter `https://openrouter.ai/api/v1` | **adopt — done in this change** (presets added; Anthropic/Gemini compat layers are provider-labeled testing/beta, note in Settings copy later) | Hours / low | Provider terms; user pays own key |
| Local inference | Ollama + residency/admission in-house | Ollama (keep); llama.cpp direct only if Ollama blocks a must-have | **keep** | — | MIT |
| Desktop shell | Electron 37 + React 19 + Vite 6 | Same | **keep** | — | MIT |
| Packaging | electron-builder 26, NSIS, env-driven CSC signing prep, no cert yet | electron-builder (keep); signing via Azure Trusted Signing (~$10/mo, cloud HSM, SmartScreen reputation) or OV cert (~$200–300/yr) | **adopt signing at release decision** (owner purchase) | Half day wiring / low; cost decision is owner's | MIT; signing is a paid service |
| Auto-update | None (manual installer) | electron-updater (same project as electron-builder) + GitHub Releases feed | **adopt** once signing exists; unsigned auto-update trains users to ignore warnings | 1 day / medium (update UX, rollback, delta) | MIT |
| Crash reporting | None | Electron built-in `crashReporter` (minidumps, local-first, upload only with consent) before any SaaS | **adopt** built-in, local-only first | Half day / low | MIT (Electron) |
| Error/telemetry SaaS | None | Sentry (self-host heavy; SaaS sends data out) | **reject for now** — conflicts local-first; revisit only opt-in with redaction | — | BSL/Apache parts |
| Logging | In-house agent-log/trace store | Keep trace store (product evidence, must-have); add `electron-log` only if file-log rotation becomes a pain | **keep** | — | MIT |
| MCP | Official `@modelcontextprotocol/sdk` 1.32, scoped consent in-house | Same SDK; Playwright MCP bundled | **keep** | — | MIT / Apache-2.0 |
| Browser | Playwright 1.55 visible session, in-house iteration/evidence | Playwright (keep); no second browser runtime | **keep** | — | Apache-2.0 |
| Speech | faster-whisper + Piper via Python sidecar | Same; whisper.cpp only if sidecar install pain dominates | **keep** | — | MIT |
| OCR | tesseract.js 7 | Same | **keep** | — | Apache-2.0 |
| Database | better-sqlite3 | Same | **keep** | — | MIT |
| Charts / diagrams | Chart.js 4 + Mermaid 12 (error-bomb fixed PR #78) | Same | **keep** | — | MIT |
| Scheduler | node-cron 4 + in-house priority scheduler | node-cron for wall-clock jobs; in-house scheduler is core organization (must-have) | **keep** | — | ISC |
| Workflow / checkpoint | In-house hierarchy + task state | Mastra (`@mastra/core`, TS, Apache-2.0, Node ≥22.13, supervisor subagents, graph workflows suspend/resume, scorers) or LangGraph JS (supervisor/subgraphs, checkpointing) | **spike** per docs/HIERARCHICAL-AGENTS.md criteria: bundle size, Electron packaging, Ollama admission fit, kernel ownership, measured win. Patterns already borrowed; no second full runtime | Spike 0.5–1 day each / medium | Apache-2.0 / MIT |
| Agent framework wholesale | Single Agent Loop + specialist/hierarchy profiles | CrewAI (Python), Microsoft Agent Framework (.NET/Python/Go, no TS), OpenAI Agents SDK (cloud-first) | **reject** as runtime; borrow patterns only | — | MIT |
| Email/calendar | imapflow + nodemailer | Same | **keep** | — | MIT |
| Documents | docx, mammoth, pdf-parse, xlsx, KaTeX, react-markdown | Same | **keep** | — | MIT/Apache-2.0 |
| Telemetry (product) | None | Opt-in, local-aggregated, explicit export only (aligns AGENTS readiness rules) | **adopt later, opt-in only**; never default-on | 1 day / privacy review | — |
| Upstream agent code | Vendored DeepSeek turn lifecycle, OpenClaw modules (MIT, notices shipped) | Keep vendoring narrow pieces with license checks | **keep** | — | MIT |

## What stays in-house on purpose (must-have advantage)

- Operating the user's real local environment (files, processes, devices,
  logged-in visible browser) with permission/evidence boundaries.
- Hierarchical organization: frontdesk → project manager → sub-agents,
  tool/agent pools, priority scheduling, recursive escalation, tiered
  verification sized for a 12 GB consumer GPU.
- Capability registry search + acquisition (check dependencies, propose
  install, verify, use) instead of fixed routing.
- SOUL/MEMORY/USER personal memory with approval queue and citations.
- Installer/bootstrap that repairs itself for non-technical users.

## Next adopt steps (in order)

1. Cloud presets — done here; Settings copy should note Anthropic/Gemini
   compatibility layers are provider-labeled testing/beta.
2. Electron `crashReporter` local-only + explicit export in Settings.
3. Signing decision (Azure Trusted Signing vs OV) → signed NSIS →
   electron-updater with GitHub Releases feed.
4. Mastra/LangGraph checkpoint spike against the written criteria; adopt a
   component only if it measurably beats the in-house piece.
