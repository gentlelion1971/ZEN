# ZEN — Zero Effort Nexus

ZEN is a local-first personal AI assistant for Windows, Linux and macOS.
It runs a local large language model (Ollama) on your own machine, operates
your real local environment — files, browser, email, calendar, desktop —
and keeps your data on your computer. No cloud model calls by default, no
telemetry. An optional cloud model can be configured in Settings.

Core principle: **Local Intelligence, Visible Actions, Human Control.**
The model plans and acts; deterministic host code guards safety, permissions,
evidence and resource limits; you approve anything high-risk.

## Main features

- **Agent loop** — a resident front-desk model answers directly, searches a
  capability registry for tools, delegates to specialist agents, creates
  missing tools or agents itself, and assembles multi-part work piece by
  piece with evidence receipts before delivering.
- **Specialist agents** — shopping, drawing/charts, documents, system,
  installation, memory, voice/camera, math, coding, research/data, plus
  user-created specialists persisted and reused.
- **Visible browser** — search across providers, open candidates one by one,
  verify size/price/stock on detail pages, record evidence; take over
  manually at any time, ZEN pauses until you resume.
- **Local environment** — files and documents (PDF/DOCX/XLSX), email,
  calendar, reminders, desktop control, screenshots and OCR, camera, voice
  input and speech output, local image generation.
- **Background data** — weather, stock history, math solving and plotting,
  and current time fetched directly and charted in the answer.
- **Memory** — editable SOUL/MEMORY/USER profile files and people/group
  pages in the GUI, with an approval queue for model-proposed memories.
- **Goals and proactive patrol** — tracked goals/commitments closed only
  with evidence; optional morning briefing and follow-up patrol, local data
  only, quiet hours respected.
- **Phone remote** — pair a phone on your LAN or Tailscale to send tasks,
  see results and answer approvals. Off by default.
- **Self-repairing install** — installer verifies components, repairs
  incomplete downloads, stops running ZEN processes before replacing files,
  and never leaves background processes after installation.

## Modules

| Area | Where | What it does |
| --- | --- | --- |
| Agent runtime | `src/main/agent.ts`, `agent-loop-mode.ts` | Direct LLM agent loop, tool discovery, delegation, completion checks |
| Orchestrator | `src/main/orchestrator-puzzle.ts`, `hierarchical-agents.ts` | Piece decomposition, alignment check, ping-pong retries, tiered verification |
| Specialists | `src/main/specialist-agents.ts`, `user-agents.ts` | Built-in and self-created specialist profiles |
| Self-tools | `src/main/self-tools.ts` | Model-created tools: safety scan, sandboxed tests, registry |
| Tools | `src/main/tools/` | Browser, files, email, calendar, computer, math, background data, MCP |
| Browser | `src/main/browser-*.ts` | Visible browser session, iteration, evidence, takeover |
| Memory | `src/main/personal-memory.ts`, `people-profiles.ts` | Profile files, proposals, bounded cited retrieval |
| Tracking | `src/main/goals-tracking.ts`, `proactive.ts` | Goals/commitments, briefing and patrol |
| Phone remote | `src/main/phone-remote.ts` | Pairing, task submission, approval mirroring |
| Models | `src/main/models.ts`, `model-residency.ts`, `ollama*.ts` | Model selection, residency, VRAM/RAM admission |
| Renderer | `src/renderer/` | Chat, Tasks, Memory editor, Settings, trace panel |
| Sidecar | `python/sidecar/` | Voice (speech recognition/synthesis) and image helpers |
| Installer | `scripts/install-manager.mjs`, `setup-windows.ps1` | Install, upgrade, repair, shutdown-before-replace |

## Repository structure

```
src/main/       Electron main process: agent runtime, tools, services
src/preload/    Preload bridge between renderer and main
src/renderer/   React/TypeScript user interface
python/         Python sidecar (voice, image)
scripts/        Installer, benchmarks, validation harnesses
test/           Unit, maintenance and runtime tests
docs/           Architecture and feature documentation
```

## Build and check

Use Node.js 22.16.0 and Python 3.12 to match CI.

```sh
npm ci
npm run build
npm run test:unit
node scripts/acceptance-tests.mjs
python -m compileall -q python
```

Packaged GUI validation: `npm run dist:linux && npm run test:gui`.
VM skill tests: `npm run test:vm-skills`.

## Documentation

Architecture and feature docs live in `docs/` — start with
`docs/ARCHITECTURE.md`, `docs/HIERARCHICAL-AGENTS.md`,
`docs/SPECIALIST-AGENTS.md`, `docs/SELF-TOOLS.md` and
`docs/SELF-CREATED-AGENTS.md`. Known issues: `docs/KNOWN-ISSUES.md`.
Third-party notices: `THIRD_PARTY_NOTICES.md`.

## License

Apache License 2.0. See `LICENSE`.
