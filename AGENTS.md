# ZEN engineering instructions

The product is ZEN (Zero Effort Nexus). Read [the complete v0.3.0 engineering brief](docs/ZEN-0.3.0-BRIEF.md) and [development status](DEVELOPMENT-STATUS.md) before changing code. These files are the durable handoff from the product owner. Treat actual source and test evidence as authoritative for implementation status.

- Deliver one integrated product, not a series of manual user-test patches.
- Reuse mature licensed upstream components first; redesign the architecture where useful. Verify integration into live execution paths.
- Start from the latest develop branch or a feature branch based on it. Never force-push or merge into main without release approval.
- Work autonomously within the approved workspace. Keep local actions appropriately scoped, do not access unrelated personal files, and protect data, credentials and external operations.
- Use actual tests and measurements; distinguish mock tests, CI and real desktop/GPU evidence.
- Keep DEVELOPMENT-STATUS.md current with commit hashes, test results, blockers and exact next steps. Preserve work when limits interrupt execution.
- No additional paid credits, services or API costs without explicit authorization.
- Do not stop at a plan. Implement, integrate, debug and validate within available execution limits; do not claim release readiness when gates remain unmet.

## Mandatory development usage budget

Optimize verified engineering progress per unit of model allowance, not the number of tool calls or tests. These rules apply to every task and override any instruction to repeat full validation after every edit; final release gates remain mandatory.

- Prefer Light reasoning and a single agent when sufficient. Escalate only for a concrete difficult problem; do not spawn parallel agents by default. If the host does not expose model settings, do not pretend to change them.
- Resume from DEVELOPMENT-STATUS.md, current diffs and prior upstream research. Read only relevant files and line ranges; do not repeatedly scan or summarize the whole repository, reread the full brief within a session, or regenerate mature implementations. Reuse pinned upstream code and tests with license checks.
- Batch related edits into coherent implementation workstreams. Use deterministic scripts for search, renames, formatting, code transformations, builds, tests and packaging instead of model-driven repetitive operations.
- During implementation run the smallest meaningful affected tests and type/build checks. For shared interfaces, data migration, permissions, security or other high-impact changes, expand coverage as warranted. Never disable, weaken, skip failing assertions or fabricate results to save allowance.
- Delegate full regression suites, cross-platform builds and packaging to GitHub Actions at integration checkpoints and release candidates. Do not package incomplete previews repeatedly. Avoid duplicate local/CI full runs unless a concrete diagnostic or release requirement justifies it. Do not continuously poll CI; use completed run summaries, or move to independent work/checkpoint while CI runs. Do not bypass required CI.
- Redirect verbose build/test logs to files or CI artifacts. Inspect exit codes, totals, failing test names and short relevant error excerpts first. Retrieve additional context only when needed. Keep success reports concise. Never discard evidence required for diagnosis or release.
- For repeated failures, reproduce and diagnose, then make at most two materially distinct repair attempts before documenting a blocker and changing approach or proceeding with independent work. Do not loop on identical failures or endlessly retry downloads and builds.
- Commit coherent progress early and frequently, including before long-running or risky operations when practical. Update DEVELOPMENT-STATUS.md at workstream boundaries with exact branch/commit, concise changes, actual tests, outstanding blockers and next commands. Mark unverified work accurately. Preserve dirty work safely; do not overwrite others' changes.
- If actual remaining five-hour or weekly allowance is exposed, checkpoint at 25% and pause safely by 15% remaining, unless the owner explicitly directs otherwise. If unavailable, never invent balances: keep frequent checkpoints and use owner-reported allowance immediately. When asked to pause, stop new implementation and prioritize saving work over more tests or prose. Do not purchase credits, enable automatic reload, or trigger paid services without explicit authorization.
- Do not request intermediate manual user testing. Keep the integrated-product acceptance standard. Before final delivery, run required full regression, packaging, migration and platform checks; report any real desktop/GPU limitations honestly. Efficiency must not reduce correctness, safety, data integrity or final quality.
