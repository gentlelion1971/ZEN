# ZEN v0.3.0 release gates

The application source is present on the development branch. Release validation is ongoing.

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

## Verification scope

The Linux development build and local acceptance checks exercise the imported application. Runtime tests use mocked model endpoints. They verify routing decisions, cancellation and context reuse but cannot establish actual model accuracy, latency, memory use or console visibility. Record those results separately on each target platform before release.
