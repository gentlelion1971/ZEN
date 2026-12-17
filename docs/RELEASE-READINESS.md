# ZEN v0.3.0 release-readiness audit (Stage 8, 2026-12-17)

Candidate: `develop` at `e04f8e6912618b33868ac0238e1035b51d8ef7eb`.
`main` remains `2dad74ed`; no merge to main, no stable publication, and no
code-signing purchase without explicit owner approval.

Version stays `0.3.0-preview.1` until every gate below is met, per
[the brief](ZEN-0.3.0-BRIEF.md): "Set version 0.3.0 only when release criteria
are met; use clearly identified preview builds otherwise." Consequently the
Windows artifact is currently `ZEN-Setup-v0.3.0-preview.1.exe`, not yet
`ZEN-Setup-v0.3.0.exe`.

Evidence labels: **fixture** = Linux unit/acceptance fixtures with mock model;
**CI** = GitHub Actions hosted runners; **physical** = owner Windows 11 /
RTX 3060 / real qwen3.5:9b. Fixture/CI evidence never establishes physical
readiness.

## Gate table

| # | Gate (source) | Status | Evidence / blocker |
| --- | --- | --- | --- |
| 1 | Automated checks: build, acceptance, full unit, maintenance, Python compile (ACCEPTANCE-CRITERIA) | Met (fixture) | 2026-12-17 local: `npm run build` pass; unit 1110/1110, 0 fail/skip (bundled Chromium); acceptance pass; maintenance 71/71; `python -m compileall` pass. Local Node is v24.22.1, not CI's 22.16.0 — CI remains authoritative for the pinned toolchain. |
| 2 | Three-platform CI green on candidate | Met (CI) | PRs #70–#76 merged with Windows/Ubuntu/macOS build+runtime green (macOS build green after tmpdir-symlink fixture fix). |
| 3 | Packaged Linux smoke + packaged turn (ACCEPTANCE-CRITERIA) | Partial | CI build jobs package per OS; local `dist:linux`/`test:smoke`/packaged-turn not rerun in this audit (needs xdotool/Xvfb). Run before release candidate. |
| 4 | Local inference benchmarks CPU / 8 GB / 12 GB VRAM, cold vs warm, 1–2 s warm chat target | Unmet (physical) | Harness ready (`benchmark-local.mjs`, `benchmark-turns.mjs` with concurrency/cancel probe). No physical RTX 3060 numbers recorded yet. Owner commands in DEVELOPMENT-STATUS Stage 7 Lane D. |
| 5 | Windows console-flash regression zero flashes | Met by owner report; formal capture unmet | Owner confirmed 2026-12-16 flashing fixed and removed from tracking. `scripts/watch-console.ps1` capture on the release candidate still required by ACCEPTANCE-CRITERIA for the record. |
| 6 | Functional matrix 10 tasks × 10 reps × OS, ≥99/100, no false success, no silent data loss | Unmet (physical) | Harness + checklist generator ready (`stage6-acceptance.mjs`, `windows-acceptance-checklist.mjs`); blank plan correctly fails. No physical run recorded. |
| 7 | Installer lifecycle per platform: clean, 3 upgrades, interrupted staging, rollback, uninstall, data/credential retention | Partial (fixture) | Maintenance fixtures 71/71 incl. lifecycle simulations. Physical Windows clean install without dev tools, C:-only vs C:+D:, DPAPI retention unmet. |
| 8 | Installer artifact name/contents `ZEN-Setup-v0.3.0.exe` | Unmet by design | Version is preview; artifactName template is correct (`${productName}-Setup-v${version}.exe`). Bump to 0.3.0 only when gates pass. |
| 9 | Code signing | Unmet (owner decision) | Unsigned; SmartScreen will show Unknown Publisher. OV certificate ~$200–300/yr, purchase is owner's decision, not made. |
| 10 | Direct Agent Loop default flip (planner exits default path) | Unmet (physical) | Opt-in `ZEN_AGENT_LOOP=direct`, shadow-compare fixtures pass, rollback preserved. Needs owner qwen3.5:9b trials before default flip; planner still default. |
| 11 | Browser shopping acceptance (owner scenario + follow-ups, takeover >5 min, screenshot correction) | Partial | Fixtures cover iteration/evidence/takeover; owner physical retest on current develop pending. |
| 12 | Voice/camera/OCR real-device acceptance | Unmet (physical) | Fixtures + self-check repairs ready; real microphone, camera, Whisper/Piper inference pending owner. |
| 13 | Third-party notices / license audit | Met (this audit) | Direct dependencies tabled in THIRD_PARTY_NOTICES.md; lockfile license census recorded; notices shipped in package `licenses/` and verified by `verify-package.mjs`. |
| 14 | Version identity consistency | Met (this audit) | `app.getVersion()` in main; hardcoded literals in browser-mcp (`0.3.0`) and mcp-session removed, both now read package.json via `src/main/app-version.ts`. |
| 15 | No secrets/credentials in repo | Met (spot check) | No credential files tracked; profile-migration legacy identifiers isolated in `src/main/profile-migration.ts` per brief exception. Full secret scan still recommended pre-release. |
| 16 | Release notes | Draft (this audit) | `docs/RELEASE-NOTES-0.3.0-draft.md`; finalize with physical evidence and exact artifact hashes. |
| 17 | Owner final acceptance | Unmet | Owner performs final acceptance only after engineering gates; not yet requested. |

## Conclusion

Not release-ready. Engineering/fixture/CI gates are green; every remaining
blocker is physical Windows/GPU/model evidence, the Direct Loop default-flip
decision, code-signing purchase decision, or the final version bump that must
follow them. Do not merge to `main` or publish stable until gates 4, 6, 7
(physical parts), 10–12 and 17 close.
