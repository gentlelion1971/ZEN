# ZEN development checkpoint

## Handoff baseline

- Application baseline: develop commit 77b2356b4694132226d8edca443ed09db4e3ff0d, app version 0.2.57.
- GitHub Actions application validation 49049262380 and runtime checks 49049262375 completed successfully for Windows, Linux and macOS. This is compilation/automated test evidence, not real desktop validation.
- Codex cloud environment onboarding reported Node 22.16.0, 760 dependencies installed, successful npm build and 140 passing acceptance tests. Verify current checkout rather than repeating onboarding unnecessarily.
- Direct OpenClaw reuse: bounded-line-framer.ts, used for GUI runtime readiness; see THIRD_PARTY_NOTICES.md. No direct DeepSeek Harness implementation yet integrated.
- Recent runtime changes: hidden-process wrapper and metadata logging; semantic fast response using a running-model probe; runtime-derived identity response; timing correction.
- Recent installer changes: clean rebuildable staging/cache and retire previous registered rollback backup. Real upgrade/storage behavior still needs validation.
- Remaining high-priority regressions: console flashes on virtually every request; browser-specific navigation ignores URL; desktop input/action completion; full brand migration; broader mature-source reuse; physical Windows/GPU verification.
- No release-ready 0.3.0 installer exists at this baseline.
- Codex reported a wider unit suite TypeScript-loading issue during its initial task. This is a report, not independently verified in this handoff; inspect and fix if reproducible.

## Resume

Read AGENTS.md and docs/ZEN-0.3.0-BRIEF.md in full. Preserve any current work. Incorporate this documentation commit into the active branch without resetting or overwriting local changes. Then implement and validate the integrated product. Maintain a chronological record of actual changes, tests, remaining work and exact next steps below. Do not mark tasks complete without evidence.

## Work log

- Initial requirements handoff committed to develop; no application code changes in this documentation commit.

### Integrated preview checkpoint

- Fast-forwarded develop to ced190c21a21416b042939bade3842ae69563a41 without discarding local edits. Feature branch feature/zen-integrated-preview targets develop through [draft PR 1](https://github.com/gentlelion1971/ZEN/pull/1).
- 438cd63 fixed TypeScript test loading, stalled downloads, OCR cache isolation, translation retry/cancellation and warm routing. Baseline acceptance was 125 application plus 15 runtime tests.
- 6e2ea46 integrated the 0.3.0-preview.1 identity, optional profile import, semantic source selection, browser dispatch, keyboard safeguards, cursor readback, action evidence, OpenClaw stream framing, transactional upgrade fixes and automated harnesses.
- Node 22.16.0 and Python 3.12.14 on Linux. Build and Python compilation passed. The acceptance runner passed 146 application/maintenance and 19 runtime tests. The separate unit command passed 848 tests with no skips. These sets overlap. OCR downloads used the environment HTTPS proxy. Run the unit suite before Electron packaging changes SQLite ABI.
- Packaged Linux x64 using the installed Electron distribution. Smoke passed on an isolated Xvfb profile including the first-run UI, SQLite, OCR worker, licenses and disabled phone access. A separate GTK fixture received the expected text and Enter and verified cursor coordinates (112, 232). Synthetic installer tests covered four successive upgrades and registry-write rollback. GIO preserved a complete URL with query and fragment. No real browser navigation was inferred.
- GitHub runtime [49054844045](https://github.com/gentlelion1971/ZEN/actions/runs/49054844045) passed on all three platforms. Application [49054844243](https://github.com/gentlelion1971/ZEN/actions/runs/49054844243) was running at checkpoint. Real local inference was unavailable and the model registry returned 403. No release was published.

### Restart from the feature branch

Fetch origin and inspect git status before switching. Resume feature/zen-integrated-preview at its latest commit, keeping any local changes. Read AGENTS.md and the linked brief. Check the newest PR workflow jobs first, fix failures, then run npm run build, node scripts/acceptance-tests.mjs and npm run test:unit. Run bash scripts/test-desktop-x11.sh with the listed X11 dependencies. Continue with [known issues](docs/KNOWN-ISSUES.md) and [acceptance criteria](docs/ACCEPTANCE-CRITERIA.md), especially startup model policy, effect tracking, physical Windows and GPU evidence. Do not tag stable or merge to main.

### Startup and diagnostics checkpoint after 495597b

Application run 49054844243 finished successfully on Windows, Linux and macOS. Removed the startup path that could pull missing weights before setup. The optional warm-up checks local residency, free host memory and installed size, yields to a new turn, then confirms residency. Reused the installed-model inventory for executor selection, supplied verified application identity to the full prompt, and removed arbitrary tool error strings from agent event logs. Local build, 850 unit tests and 165 acceptance/runtime checks passed. The proxy preload used for OCR adds stderr warnings to child processes, so run acceptance with NODE_OPTIONS unset. Next, validate the cross-platform first-run installer and repeat packaged smoke.

### Platform setup checkpoint after 3d86eb4

The first-run wizard previously selected a Windows executable on every platform. Added pinned per-platform Ollama v0.40.22 assets, byte count and SHA-256 verification, staged native extraction and managed loopback launch. Verified Linux x64 and macOS archive digests against upstream release metadata. The Linux adapter verified and extracted the real archive in 23.621 seconds on this host. A fresh isolated Linux profile served /api/version with 0.40.22. With no weights, the front desk delegated after one /api/ps probe and made no chat request. The server was stopped after the check. No inference latency claim. Added native preview packaging jobs with identity, resource and checksum verification. Inspect the latest run for all three platforms before distributing any package.

### Action evidence and repeat packaging after b27b842

- The structured planner now carries a list of requested effects. The execution ledger counts repeated effects separately and distinguishes verified, unverified and missing calls. Multistep plans bypass the single-action shortcut. This is bounded by the planner identifying all effects.
- Local Node 22 checks passed 854 unit and 165 acceptance/runtime tests. Repeat Linux packaging exposed stale native module metadata after switching SQLite back to Node. All package commands now exercise the SQLite binding under Electron and force a rebuild on failure. The reproduced mismatch was repaired and the new packaged app mounted with SQLite.
- In [49055455519](https://github.com/gentlelion1971/ZEN/actions/runs/49055455519) Windows PowerShell passed only the word never to the NSIS builder. Package scripts now specify the no-publish option directly. Check the superseding application run, including the macOS disk image, Windows NSIS and Linux archive verification steps. No GitHub release or paid service was requested.
