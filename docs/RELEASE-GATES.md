# ZEN v0.3.0 release gates

Development branch only; this is a runtime foundation, not a full app or a release.

## Product principles
- Native-first, local-first, cross-platform.
- No keyword-based task routing. A tool-free semantic front desk may answer simple self-contained requests, otherwise delegate.
- Ordinary explicit local actions should not require redundant confirmations. Preserve authorization and target validation for destructive, external, sensitive, and privileged actions.
- No default visible console, unnecessary model loading, or automatic action replay.
- Preserve original user data and compatibility identifiers during migration.

## Release requirements
1. Import the complete audited OpenBuddy 0.2.57 baseline, preserving license, settings, and migration compatibility.
2. Integrate and typecheck runtime modules; run all existing acceptance tests and cross-platform builds.
3. Measure actual warm and cold latency against direct Ollama, including unsuccessful routing and timeouts. No simulated performance claims.
4. Verify native desktop actions on real Windows, Linux and macOS; check GUI model and resource management on supported hardware.
5. Test clean install, upgrade, data preservation, rollback and uninstall. No secret data or credentials in the public repo.
6. Provide verified installer and user acceptance checklist only after engineering checks pass.

Current local evidence: 11 runtime tests passed in Linux with Node.js 22.16.0. Fast-response tests mock the model endpoint; they do not demonstrate real model accuracy, latency, or Windows console visibility. Full app migration/build is pending. CI configuration checks these runtime modules only.
