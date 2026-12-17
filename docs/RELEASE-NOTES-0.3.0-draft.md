# ZEN v0.3.0 release notes (DRAFT — do not publish)

Status: draft prepared 2026-12-17 against develop `e04f8e6`
(0.3.0-preview.1). Finalize only after the gates in
[RELEASE-READINESS.md](RELEASE-READINESS.md) close, the version is bumped to
0.3.0, and artifact hashes are recorded here.

## What ZEN is

ZEN (Zero Effort Nexus) is a local-first personal AI desktop assistant for
Windows, Linux and macOS. It runs a local Ollama model on your own machine —
no mandatory cloud inference, API keys or subscription. Local Intelligence,
Visible Actions, Human Control.

## Highlights

- **LLM-driven agent loop.** The model understands, plans, chooses tools and
  iterates from what it observes; deterministic host code only guards safety,
  permissions and evidence. Ordinary chat answers directly; complex tasks use
  tools with visible progress.
- **Visible browser agent.** Opens a real browser window you can watch, pause,
  take over and resume. Shopping and research iterate candidate by candidate —
  open, verify size/color/price against your constraints, record evidence,
  go back, next — across follow-ups like "show me cheaper ones" or "same
  thing on Amazon". Constraints accumulate across turns; budgets are checked
  against observed prices. No purchase without your explicit confirmation.
- **Task state you can see.** Running, waiting for your answer or permission,
  done awaiting your next instruction, blocked, cancelled or failed — derived
  from actual runtime outcomes, not guesswork.
- **SOUL / MEMORY / USER.** Transparent local files you can read and edit.
  ZEN proposes memories; nothing is remembered until you approve. Extraction
  runs on your local model only; project memories stay in their project.
- **MCP tools with consent.** Bundled read-only capabilities plus scoped
  project file access, each behind native opt-in and per-call confirmation,
  revocable, with untrusted-result marking.
- **Model residency.** Front-desk model stays warm; specialists expire under
  VRAM pressure; your own Ollama is never terminated.
- **Windows delivery.** Graphical installer, storage separation (shared models
  off the system drive where possible), functional self-check with one-click
  repair, transactional upgrade/rollback preserving your data.
- **Documents and chat export.** Word/PDF creation from conversation content,
  full chat-history export, long-text translation with source binding.

## Requirements

- Windows 11 (primary), Linux or macOS.
- Ollama with a compatible local model (qwen3.5:9b is the reference candidate
  on RTX 3060-class hardware; smaller models for constrained machines).
- Disk space for shared models on a suitable fixed volume where available.

## Known limitations

See [KNOWN-ISSUES.md](KNOWN-ISSUES.md). In particular: unsigned installer
(SmartScreen shows Unknown Publisher) unless a signing certificate is added
before release; Direct Agent Loop is opt-in (`ZEN_AGENT_LOOP=direct`) pending
final real-model acceptance.

## Artifacts

To be completed at release: `ZEN-Setup-v0.3.0.exe` (Windows), Linux and macOS
packages, SHA-256 hashes, and third-party notices (shipped in the package
under `licenses/`).
