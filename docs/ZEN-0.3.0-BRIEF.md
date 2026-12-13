# ZEN v0.3.0 — Complete product development brief

## Mission and delivery contract

Act as lead software architect, developer, QA engineer and release engineer for ZEN (Zero Effort Nexus), a stable, lightweight, local-first autonomous personal AI desktop product. The owner has spent too much time manually testing small fixes. The owner should perform final acceptance only, except for unavoidable authorization or physical-environment blockers. Complete engineering and integration in coherent workstreams before requesting final acceptance. Do not confuse a passing compile or mock test with a validated product.

Repository: https://github.com/gentlelion1971/ZEN
Baseline: develop at 77b2356b4694132226d8edca443ed09db4e3ff0d (prior to this documentation handoff). Codex environment onboarding reported 140 acceptance tests passing with Node 22.16.0. Confirm current checkout and test results. Use Node 22 and Python 3.12 unless a documented compatible update is required. main is not the development baseline.

## 1. Reuse-first architecture

Study actual source, architecture, tests, dependencies and licenses of OpenClaw (https://github.com/openclaw/openclaw) and DeepSeek Harness (https://github.com/deepseek-ai/deepseek-harness). The owner authorizes studying public implementation details, refactoring and replacing immature ZEN internals. Prefer full mature functional modules or pinned dependencies with narrow adapters over rewriting infrastructure. Do not add unused vendor code merely to claim reuse.

Evaluate and integrate as appropriate: agent execution loop, dynamic tool discovery and lazy tool schemas, lean prompt/context management, plugin/service registry, durable session runtime, subagents and teams, background job runtime, subprocess lifecycle/cancellation, model provider framework, skill discovery and task recovery. Assess the actual dependency graph and runtime overhead. Avoid importing an entire heavyweight framework when a coherent component suffices. Retain simpler existing implementations only when the evidence supports that decision; document alternatives and tradeoffs. Upstream APIs and licenses must be verified at the pinned revision, with required copyright notices, modifications and transitive dependency records. No copying from closed-source or incompatible implementations.

Current known direct reuse is OpenClaw bounded-line-framer.ts, with MIT license and pinned blob documented in THIRD_PARTY_NOTICES.md. DeepSeek Harness has informed subprocess architecture but no implementation is yet integrated at the baseline. Do not overstate reuse. Provide a traceable upstream-component inventory, showing actual call sites and tests.

## 2. Architecture and UX

Platform-independent core, Windows/Linux/macOS adapters. Native APIs first, accessibility second, visual GUI models third. Semantic LLM task routing, not keyword or regex intent classifiers. Deterministic validation and execution are appropriate after semantic planning. Resident lightweight orchestrator directly answers self-contained simple requests and delegates complex tasks. Avoid redundant planning/inference, unnecessary context expansion, model reloads and tool initialization. No false claims of actions or completion. Report partial outcomes explicitly and verify observable effects where possible.

Local-first without mandatory external API or subscription. Hardware-aware model and resource management: resident small model (e.g. qwen3:1.7b), everyday model (e.g. 8b), stronger model on demand (e.g. 14b or 30b where feasible). These are examples, not hardcoded hardware assumptions. Support CPU-only hosts and GPUs with different VRAM capacities, including 8 GB and 12 GB. Keep model provider adapters extensible. Manage GPU use across chat, vision, GUI, image and voice. Automate model/runtime provisioning, verify installed models and report genuine readiness. A dedicated GUI grounding model may be selected from ShowUI, UI-TARS, GUI-Owl or other tested candidates based on evidence, hardware and licenses.

Keep independent optional final Result Validator OFF by default, not an intermediate supervisor. Ordinary explicitly authorized local actions should not trigger repetitive confirmations. Keep safeguards for destructive, privileged, sensitive, ambiguous and external actions. Do not bypass OS security or approval requirements.

Make installation and normal use accessible to a nontechnical person: desktop icon, intuitive natural-language interaction and clickable settings, no mandatory CLI, localhost URLs, manual API-key setup or dependency installation. Preserve existing useful functions unless replaced with a tested superior implementation.

## 3. Known defect backlog

Create reproducible regression tests and fix root causes, not just symptoms:
1. After pressing Enter on almost every request, including pure mathematics such as roots of x^3=1, five or six CMD/PowerShell console windows flash and disappear, sometimes more. Earlier versions did not exhibit this. Inspect common turn paths and child/descendant processes; windowsHide on direct children does not prove the issue fixed. Collect timestamped process metadata and actual Windows evidence.
2. Unnecessary model loading/unloading and latency. The prior screenshot showed a semantic front desk at 565 ms but an inaccurate total of 1 ms. Verify true end-to-end timing, residency and model calls.
3. Model/app identity hallucination (e.g. reply v2.0 while application is 0.2.57 and model is Qwen3). Source application version, selected model and actual answering model from runtime facts.
4. Action requests falsely reported as complete without tool execution or verification (mouse movement, typing).
5. Application labels treated as relative filesystem paths (including Word, browser and placeholder application), producing ENOENT.
6. Edge request incorrectly launches Chrome; explicit Microsoft Edge can launch the correct browser but the requested URL is ignored. Example: navigate to http://www.wenxuecity.com in Edge. Preserve both browser and destination, do not substitute another browser, distinguish launch from navigation and verify actual outcome where possible.
7. Unreliable keyboard/mouse/foreground window handling. Ensure input reaches intended app, not ZEN or another window; support ordinary action continuation.
8. Partial execution treated as whole task success. Track required effects and their actual outcomes.
9. Unnecessary approvals for ordinary local operations, including read-only process diagnostics. Avoid generic shell fallback when safe typed native tools suffice.
10. Context errors such as Content references do not match source selection mode, unnecessary retries and escalation to larger models or HTTP 500. Preserve relevant context and fix source-selection contract.
11. Installation workspaces and backups accumulated across upgrades and consumed disk. Keep latest verified rollback only, bound rebuildable staging/cache retention, preserve incomplete recovery data when necessary. Safely identify legacy orphaned workspaces; never blindly delete arbitrary folders or personal data.
12. Fragile installs/upgrades, repeated manual troubleshooting. Transactional staging, build/test before switching, dependency reuse, verified rollback and reliable desktop shortcuts.
13. App branding still legacy in active files, identifiers and UI, version still 0.2.57. Complete rename and versioning as described below.
14. Incomplete execution diagnostics; log factual task, tool and model transitions, timing, errors, scope and verification, without recording credentials or unnecessary private content.

## 4. Integrated product scope

- One-click install and automatic dependency setup; reusable dependency caches; safe upgrade, rollback and bounded disk retention.
- Local-first models, optional explicit remote providers, hardware-aware scheduling and residency, local inference without mandatory paid services.
- Native application discovery/launch/focus/control, keyboard and mouse, accessibility, GUI visual grounding fallback and specialized GUI model installation/benchmarking.
- Browser navigation using the explicitly requested installed browser, and Office automation through platform-appropriate adapters.
- Autonomous multistep execution, task continuation/recovery/cancellation, background jobs and scheduled work, selective subagent collaboration.
- Long-term personal memory, reusable learned skills, per-chat/per-project/per-task isolation, contextual retrieval and natural-language application management.
- Complete document processing, source provenance, coverage/partitioning and no silent truncation; retain originals and do not confuse previous tasks or attachments.
- Existing voice, email, calendar, file and other capabilities should not regress. Use synthetic data for engineering tests; protect credentials and project boundaries.

## 5. ZEN branding and data migration

The only active product name is ZEN (Zero Effort Nexus). Remove the old product name from active code, comments, file/folder names, package identifiers, UI, app IDs, logs, docs, installers, shortcuts and configuration names. Preserve legally required attribution. If essential to import existing user data, isolate unavoidable legacy migration identifiers in a narrowly scoped migration adapter and document the exception; never falsify legal notices or rewrite Git history merely for naming.

Prefer D:\ZEN for final Windows installation when appropriate. Use isolated source/test paths during development; never overwrite a live user installation without a verified safe upgrade process. Reuse existing Ollama models. Migrate conversations, settings, memories, skills and application data with verification and backup. Never delete the original data before verified migration. Audit encrypted credential migration, pointer-based data locations and old output paths. Do not change actual user files in cloud tests. Set version 0.3.0 only when release criteria are met; use clearly identified preview builds otherwise.

## 6. Engineering quality gates

Maintain AGENTS.md, docs/ARCHITECTURE.md, docs/PRODUCT-SPEC.md, docs/ACCEPTANCE-CRITERIA.md, docs/UPSTREAM-INTEGRATION.md, docs/KNOWN-ISSUES.md and DEVELOPMENT-STATUS.md. Do not let document writing replace implementation. Preserve useful existing docs and update stale repository status.

Run baseline tests, full unit suite, regression, integration, installation/upgrade/rollback tests and cross-platform CI (Windows, Linux, macOS). Test real effects, not just static source assertions. Use fake providers for deterministic tests and separately run real model/desktop tests. Measure time to first token, end-to-end latency, model call count, prompt tokens, model loading, RAM/VRAM, completion rate, approval/intervention count, and disk usage across repeated upgrades. Benchmark against direct Ollama and equivalent OpenClaw/DeepSeek Harness setups where feasible. Never fabricate results or claim mock results prove real desktop behavior.

Release targets: warm simple chat 1–2 seconds; simple native actions 1–3 seconds where feasible; at least 99% basic local task success on a documented representative suite; zero unnecessary console flashes or approval dialogs; zero silent data loss or false completion claims; no unbounded workspace accumulation; correct version and model reporting; verified migration and one-click install. Treat these as targets until measured. Report unmet targets and environmental blockers. Do not label a release fully validated based only on Linux cloud tests.

## 7. Development workflow and budget

Manage one integrated engineering assignment; decompose internally into workstreams. Use selective parallel agents only where justified, with shared interface coordination. Use deterministic scripts for repetitive changes, renaming, builds, tests, packaging, scans and release verification. Avoid rereading entire repository, repeating research, oversized context and unnecessary expensive reasoning. Reuse checkpoints.

Begin actual engineering work, not just a plan. Update DEVELOPMENT-STATUS.md with concrete evidence, commit hashes, remaining tasks, and exact restart instructions. Commit coherent changes to feature branches based on latest develop and create PRs targeting develop. No force-push or unapproved merge to main. If cloud task cannot push, preserve changes via available task diff/PR mechanism and explain required action. Do not discard another agent's work or switch a dirty checkout destructively.

Do not purchase credits, use paid external APIs or incur additional cost without explicit authorization. If usage/execution limits interrupt work, preserve verified progress and continue from the checkpoint on the next task, not the original baseline. Do not request manual user testing for every patch.

## 8. Final delivery

Deliver one integrated ZEN v0.3.0 product, not incremental manual test builds: Windows installer ZEN-Setup-v0.3.0.exe, appropriate Linux and macOS packages, complete GitHub source, automated release workflows, third-party notices, real test/benchmark evidence and final acceptance checklist. Verify installer asset names and contents, safe setup, updates, and rollback. Do not publish an unvalidated stable release.

Cloud CI cannot prove behavior on the owner's physical Windows desktop and GPU. Prepare an automated local verification harness with minimal human intervention for those cases. Clearly identify remaining real-machine checks. Request final acceptance only when engineering gates are satisfied or report a genuine blocker.
