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
