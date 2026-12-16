# Upstream component inventory

## Distributed component

[OpenClaw at 1228732](https://github.com/openclaw/openclaw/tree/1228732d682ee9c687e4914be6842e21d7a4ab97) supplies one complete module. The local [source](../src/main/vendor/openclaw/bounded-line-framer.ts) and [MIT license](../src/main/vendor/openclaw/LICENSE) were compared byte for byte with that revision. Both matched. The module is 1,162 source bytes, imports nothing and uses Node's Buffer. It adds no direct or transitive npm packages, timers, model calls or processes. Keep the [notice](../THIRD_PARTY_NOTICES.md) and full license in distribution artifacts.

| Live consumer | Contract | Local regression coverage |
| --- | --- | --- |
| [withManagedGui](../src/main/gui-runtime.ts) | Frame Python stdout at 64 KiB per record. Validate the first readiness record's port and model before invoking the client. | [Runtime test](../test/runtime/background-process.test.mjs) exercises the framer with split UTF-8 and overflow. Real model startup remains a hardware check. |
| [ollamaChatStream](../src/main/ollama.ts) used by [runAgentTurn](../src/main/agent.ts) and [translation](../src/main/translation.ts) | Frame before decoding, with a 4 MiB limit per event. Accept a final record without LF. Stop at the terminal event and cancel the reader. Fail on invalid JSON or incomplete tool streams. | [Ollama tests](../test/unit/ollama.test.mjs) use synthetic HTTP streams with split characters, missing delimiters, open sockets, overflow, malformed JSON and truncated tool calls. |

The adapter supplies the final LF at EOF only if bytes remain. It leaves the upstream generator unchanged. Limit enforcement is per record. Accumulated response text and the number of HTTP chunks are separate resource concerns. The [upstream tests](https://github.com/openclaw/openclaw/blob/1228732d682ee9c687e4914be6842e21d7a4ab97/src/process/bounded-line-framer.test.ts) cover byte preservation and early retirement. The upstream suites were inspected, not executed.

For a vendor update, compare both files against the proposed revision, review license and imports again, then run the application build, runtime tests and full unit suite. Expected Git blobs at this pin are `e2395772f795cd0597b854c478f9f1cfb69bb5ea` for the module and `ed064819ab537575d0cad902f7e5af4a3488b1d0` for the license.

## Evaluated alternatives

The following are source and manifest findings. Dependency counts do not measure startup time, memory or inference latency.

**OpenClaw.** The pinned [manifest](https://github.com/openclaw/openclaw/blob/1228732d682ee9c687e4914be6842e21d7a4ab97/package.json) declares 74 direct dependencies and Node `>=24.16.0 <25 || >=26.1.0`. The full host exceeds the current Node 22 baseline.

- [Deferred tool resolution](https://github.com/openclaw/openclaw/blob/1228732d682ee9c687e4914be6842e21d7a4ab97/src/agents/embedded-agent-runner/run/attempt-deferred-tool-resolver.ts) binds a run's catalog, session scope, permission hooks and abort signal when hydrating a tool. Its adjacent test checks that dispatch leaves the serialized tool list fixed. ZEN currently converts the selected definitions once per agent turn. Introducing a second catalog requires checking permission changes between discovery and dispatch, per-project isolation and actual prompt-token savings.
- [Process spawning](https://github.com/openclaw/openclaw/blob/1228732d682ee9c687e4914be6842e21d7a4ab97/src/process/exec-spawn.ts) imports execa, normalization utilities, custody and process identity, runtime environment and AppContainer helpers. Replacing the existing wrapper with just that file would omit parts of its lifecycle contract. The ZEN wrapper's direct-child telemetry cannot establish descendant visibility.

**DeepSeek Harness.** Reviewed [bb6cdc3](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87), [MIT](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/LICENSE), copyright 2026 DeepSeek. The workspace declares Node `^24.22.3 || >=26.13.1`. The following packages were evaluated as design references only.

- [ReactLoopAgent](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts) integrates session epochs, prompt assembly, tool-call recovery and scoped agents. Its manifest lists four dependencies and ten peers, including Cordis, session store, projection, tools and LLM services. The [cancellation tests](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/tests/cancel.spec.ts) cover queued input during abort and disposal. Adopting this loop would require explicit mapping of persisted sessions and pending approvals. Test restart after a side effect and before its receipt is saved before allowing any recovery or team fan-out.
- [Tool registry](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/registry.ts) refers to scoped agents, tool batches and framework error classes. A second registry would duplicate the local authorization boundary. Keep provider and learned-skill execution behind the same ZEN policy until cross-session denial tests demonstrate equivalence.
- [Local subprocess provider](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/subprocess/subprocess-local/src/index.ts) selects Linux scopes and Windows jobs. Its manifest includes a postinstall spawn helper, node-pty, koffi, lazy-require and win32-process. The output collector can retain private spill files beyond process exit. Native ABI compatibility, artifact cleanup and descendant cancellation need platform testing before adoption.
- [Job pump](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/jobs/jobs-local/src/pump.ts) drains offset-based sources, marks gaps and drains again at settlement. ZEN's GUI readiness and Ollama streams push bytes directly. Polling would add a timer and a separate cursor abstraction without supplying the durable scheduler or recovery semantics.

Neither host was run for comparative benchmarks. Subagents, teams, skill discovery and provider parity require separate functional evaluation. No code or model weights from those subsystems were imported.

## Local inference runtime

The desktop wizard selects a platform archive from [Ollama v0.40.22](https://github.com/ollama/ollama/releases/tag/v0.40.22). The [manifest](../src/main/ollama-release.json) records upstream GitHub asset sizes and SHA-256 digests. [Runtime setup](../src/main/ollama-runtime.ts) checks both before extraction or launch. Refresh all platforms together after checking the upstream license, native dependencies and asset layouts. Ordinary preview packages download the runtime separately. The optional Windows offline bundle must pass the same verification. Keep upstream license files with extracted runtimes.

The [package verifier](../scripts/verify-package.mjs) uses @electron/asar 3.4.1, already part of the locked Electron build graph. It runs at build time only. See package-lock.json for its transitive dependency versions.

## Runtime selection after 1693f90

This supersedes the earlier design-only assessment of DeepSeek Harness. ZEN adapts the MIT turn lifecycle at bb6cdc38265d7e445b9ae6e18ff025cc918a9b87 in src/main/vendor/deepseek/turn.ts. It brackets provider steps with cancellation and end events, stops at a terminal decision and limits iterations. Both localTurn and runAgentTurn use this driver. ZEN still owns provider requests, approval, execution and SQLite persistence. This subset adds no npm dependencies. It omits the Cordis inbox, session epochs, pending-call recovery and team dispatch. Tests in test/unit/local-turn.test.mjs cover cancellation and exhaustion. Do not infer durable upstream session recovery from these tests.

The alternative OpenClaw agent-core at 1228732 is private and requires three workspace modules plus typebox. Its agent-loop imports steering, streaming, batch execution, reasoning and transcript code. It is less isolated from the host than the adapted turn lifecycle. Retain the existing OpenClaw framing module. The packaged notices include both licenses. Additional comparisons and performance measurements are pending.

### Delegation and runtime alternatives

- [EasyCode 887b8bb](https://github.com/OrionStarAI/EasyCode/tree/887b8bb4b5a8acfbb3dfe8b69953e7d850c30547/packages/core/src) has an Apache-2.0 root license. Its acp-client/externalAgentRegistry.ts and tools/delegate-agent.ts implement external coding sessions over stdio ACP bridges. These can modify project files and may use existing accounts. Their permissions and billing require a separate opt-in boundary. A future official Codex App Server adapter would need scoped workspace access, explicit account and usage consent and per-request approvals. No delegation bridge is enabled in local mode.
- [Goose b87aff2](https://github.com/aaif-goose/goose/tree/b87aff279222ebf269f228651120043023c749bf/crates) has an Apache-2.0 root license. oi-kit-agent implements an ordered, persisted-conversation state machine. goose/src/acp/mod.rs exposes a server, provider and permission mapping. A Rust host or extra bridge would duplicate the Electron turn lifecycle and add packaging work. Neither alternative is distributed. Component-level notices, transitive review, and performance tests are still required before any adoption.

### Visible browser evaluation

Microsoft Playwright MCP candidate [0.0.87](https://www.npmjs.com/package/@playwright/mcp/v/0.0.87) declares Apache-2.0, Node 20 or later and 100,973 unpacked bytes for the adapter alone. The npm manifest pins playwright and playwright-core 1.66.0-alpha-2026-12-10. ZEN ships Playwright 1.65.1 through src/main/tools/browser.ts and src/main/browser-setup.ts. Adding this candidate would install a second engine version. No MCP code has been distributed or validated in Electron yet. Evaluate local transport, permissions, offline packaging and a real headed fixture before enabling it. Browser Use remains a comparison baseline.

### Live Windows MCP lookup (f020e0c)

The [Microsoft Playwright 1.65.1](https://github.com/microsoft/playwright/tree/v1.65.1) playwright-core bundle already contains the MCP server factory exported by the Microsoft adapter. ZEN uses this lockfile-pinned Apache-2.0 implementation directly through createRequire in src/main/browser-mcp.ts. This internal export needs revalidation on upgrades. No second engine, listening socket or extra packages are required. The separate 0.0.87 evaluation install occupied about 20 MiB without browsers and is excluded from the product.

The main chat path in main.ts supplies the user request to runAgentTurn for Windows local web and computer turns. The web_lookup handler in tools/browser.ts checks permissions and the supplied URL and browser, launches isolated headed Edge or Chrome with sandboxing, and permits same-origin GET and HEAD only. The in-process transport exposes browser_navigate only. The host reads status, URL, title and bounded text from the actual page and keeps the isolated session available to the same chat until stop or idle expiry. The observation can feed a text response with no further tool execution. Direct computer_open remains a separate native launch path.

Transient loopback fixture in a virtual display, with no personal profile or external shopping access. Both standalone MCP 0.0.87 and bundled 1.65.1 drove real Chromium search, product detail, variant selection, stale target rejection, back navigation and pagination. The integrated transport independently verified navigation, text and title, rejected HTTP 404 and honored pre-cancellation. The isolated fixture required Chromium sandboxing off in this container. Windows production launch explicitly enables it. The fixture does not establish packaged Edge compatibility or model-driven shopping behavior.

## 2026-12-14 Windows speech input

- [faster-whisper 1.2.1](https://github.com/SYSTRAN/faster-whisper/tree/v1.2.1) (MIT) calls av.open with metadata_errors. [PyAV](https://github.com/PyAV-Org/PyAV) (BSD-3-Clause) 19.0.0 raised TypeError. Version 18.1.0 decoded 47,440 samples from the same 30,511-byte synthetic WebM on Python 3.12. Both installation paths now use python/sidecar/requirements.txt. Windows amd64 wheel resolution passed in a cross-platform dry run. Windows execution, model resource cost and recognition accuracy remain unverified.
- Piper 1.9.1 (GPL-3.0-or-later) stays in the separate voice process. Review distribution obligations including binaries and model licenses before release. No new speech service. Whisper Tiny model.bin returned HTTP 403 here. The offline readiness probe correctly withheld success without weights.

## 2026-12-14 Local task admission

Reviewed [OpenClaw command lanes at 1228732](https://github.com/openclaw/openclaw/blob/1228732d682ee9c687e4914be6842e21d7a4ab97/src/process/command-queue.ts) (MIT). Adopted per-owner cancellation and stale-owner cleanup patterns. Direct embedding would pull in gateway, termination and diagnostics services. Promoted the already locked [p-limit 3.1.0](https://github.com/sindresorhus/p-limit/tree/v3.1.0) (MIT, yocto-queue 0.1.0, no service or new package download on this checkout) to runtime. Its clearQueue does not settle discarded work, so ZEN settles a cancelled waiter separately and skips its callback. A synthetic 20-job trial verified one active callback, FIFO, cancellation and release after rejection. SQLite owns restart reconciliation. No parallel model execution or distributed scheduler claimed.

### Local conversation retrieval

Reused OpenClaw memory-core [MMR](https://github.com/openclaw/openclaw/blob/1228732d682ee9c687e4914be6842e21d7a4ab97/extensions/memory-core/src/memory/mmr.ts) and its sibling tokenize.ts at the existing MIT pin. License in src/main/vendor/openclaw/LICENSE. Removed the unused SDK config type, used local lowercase normalization and ES2022 copy-and-sort. context-manager.ts groups same-chat results into exchanges and passes up to 16 distinct bounded excerpts to upstream diversity ranking. The two selected exchanges supply text-only evidence to the DeepSeek-derived local loop and the planned follow-up path. Host message IDs are stored separately from executable source selections. No additional service, model, embedding index or dependency download.

## 2026-12-16 Agent Loop selection (Stage 4)

Owner question: were mature EasyCode/OpenClaw/DeepSeek Harness developments considered, per AGENTS.md? Answer with evidence: yes, and parts are already in the product. This section records the pinned comparison and the selection for replacing the mandatory two-stage Semantic Planner with one model-driven Agent Loop. Revisions checked 2026-12-16 via upstream manifests and docs; no upstream host was run, no comparative benchmark is claimed.

### Already adopted in ZEN

- DeepSeek Harness turn lifecycle, adapted MIT subset at bb6cdc38265d7e445b9ae6e18ff025cc918a9b87 in `src/main/vendor/deepseek/turn.ts`, driving both `localTurn` and `runAgentTurn`. ZEN owns provider, approval, execution, SQLite.
- OpenClaw MIT modules at 1228732d682ee9c687e4914be6842e21d7a4ab97: bounded line framer (Ollama streaming, GUI readiness), memory MMR/tokenize (conversation retrieval), command-lane cancellation pattern (task admission).
- Microsoft Playwright MCP implementation bundled in playwright-core 1.65.1 (Apache-2.0), used in-process in `src/main/browser-mcp.ts`; no second engine or socket.
- ZEN's own `runAgentTurn` is already a model-driven tool loop over Ollama streaming tool calls with confirmation, trace, cancellation and deterministic action evidence. The defect is architectural placement: `main.ts` still gates entry through `semanticPlan`/`planWithRecovery`, so classification failures (translation instruction position, named-site phrasing, document misroute, capability questions) decide the outcome before the loop runs.

### Inventory at pinned revisions

| Candidate | Pin checked | License | Standalone fit | Ollama/local model | Session/cancel/hooks | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| OpenClaw agent-core | 89d2b4b8143f04a36e121f757d26da6440c1f866 (host 2026.12.13, MIT) | MIT host; agent-core package private 0.0.0-private | Depends on @openclaw/ai, llm-core, normalization-core, typebox; ai pulls Anthropic/Google/OpenAI SDKs, zod, OpenTelemetry peers, Node >=22.19. Embedded runner adds gateway/session/compaction/failover host. | Provider layer supports Ollama-class local servers; tool loop streams and batches. | Steering, abort, deferred tool resolution, transcript locks in host, not in core alone. | Adapt patterns, reject host/core dependency. Private package is not a stable public API; vendoring the loop would import provider surface ZEN already owns. Keep deferred-tool and session-lane patterns. |
| DeepSeek Harness agent-loop | d87fa15ef2c744cab21b4684eb7bd3d882c36a39 (0.3.0-rc.3); adapted subset at bb6cdc3 | MIT | agent-loop peers: Cordis plus dsh-agent/llm/scope/session/session-data/session-store/session-projection/system-prompt/tools (10 peers); workspace Node ^24.22.3 or >=26, above ZEN Node 22/Electron 37 baseline. | Provider seam is abstract; Ollama adapter would be ZEN's anyway. | Strongest lifecycle: inbox, epochs, durable append-only session log, guarded tool pipeline, cancellation tests. | Adapt (already done for turn lifecycle). Reject full Cordis runtime: second session store, second tool registry, Node upgrade, nested runtime. Borrow durable-event and pre/post-execute hook shapes in ZEN SQLite contracts. |
| EasyCode | 887b8bb4b5a8acfbb3dfe8b69953e7d850c30547 (1.1.14, Node >=20) | Apache-2.0 root | packages/core depends on Google GenAI, MCP SDK, OpenTelemetry exporters, ripgrep, mammoth, pdf/xlsx parsers and more; coding-agent host with own tools, hooks, sessions, paid-credit backend options. | OpenAI/Anthropic-compatible endpoints incl. Ollama/LM Studio per docs. | ACP client, externalAgentRegistry, delegate-agent implement Codex/Claude delegation over stdio bridges. | Reject as core loop. Defer ACP delegation as explicit opt-in specialist only, with account/usage consent, scoped workspace, per-request approval; never in local-only mode, never blanket auto-approval. |
| Goose / oi-kit | 9d6e5df419860f4764dc6e780d4521cfcf6d29a6; prior pin b87aff2 | Apache-2.0 | Rust workspace; oi-kit-agent is alpha state machine over persisted conversation; embedding means Rust sidecar or `goose acp` subprocess backend. | 85+ providers incl. Ollama; local GGUF inference in oi-kit. | Persisted conversation, permission levels AlwaysAllow/AskBefore/NeverAllow, ACP permission mapping, scheduler. | Reject/defer. Mature product, wrong substrate: duplicates Electron turn lifecycle, adds Windows native packaging/signing/offline surface, alpha SDK. Revisit only as optional ACP backend if delegation demand is proven. |
| Playwright MCP | 5b6f4fc2ab044b3029b0910bb187e1b2f34241d7 (0.0.87, Node >=20) | Apache-2.0 | Adapter pins playwright/playwright-core 1.67.0-alpha; ZEN ships 1.65.1 whose bundle already contains the MCP server factory. | N/A browser tools. | Headed session, snapshot refs, takeover remains ZEN-owned. | Adopt bundled implementation (done). Do not add standalone package until engine versions align; revalidate internal export on Playwright upgrades. OpenClaw browser session/recovery: adapt patterns only, ZEN session already implements scoped origin, takeover/resume, access-challenge detection. |

Criteria notes: token overhead is dominated by system prompt plus tool schemas, not loop code; lazy tool discovery (OpenClaw deferred resolution pattern) matters more than runtime choice for qwen3.5:9b-class models. RAM/VRAM: any in-process TypeScript loop is negligible beside 6.6 GB resident model; Rust/Goose sidecar or second Node host adds process and packaging cost without reducing model memory. Windows/offline: vendored subsets and bundled Playwright add no downloads; EasyCode/Goose/OpenClaw hosts add installers, native deps or provider SDKs. Tests: upstream suites inspected, not executed; ZEN fixture tests remain the regression gate.

### Selection

One loop: ZEN `runAgentTurn` on the adapted DeepSeek turn lifecycle, with OpenClaw patterns (deferred tool discovery, per-session lanes, MMR retrieval) and Playwright MCP browser tools. No second full runtime. This is adapt, not adopt, for OpenClaw and DeepSeek; reject EasyCode and Goose as core; defer both ACP delegation paths behind explicit opt-in.

### Narrow adapter plan

- Tool boundary: single capability registry exposing scoped tool definitions with lazy discovery (`discoverName`/`localToolCatalog` already exist in agent-context). Browser, desktop, document, memory, email/calendar, image and MCP tools register behind the same definition/confirmation/evidence contract; deterministic validation of identity, arguments, origin/path, permissions and current intent stays in ZEN at dispatch.
- Provider boundary: Ollama streaming adapter stays ZEN-owned (framer, tool-call parsing, cancellation, think switch). Specialist delegation (stronger local model, later ACP) is a tool, not a nested loop.
- Session boundary: SQLite chats/traces/task state stay authoritative; adopt DeepSeek-style append-only turn events (turn/step/tool/receipt) as trace records, not a second store. Crash recovery reconciles uncertain side effects before retry; no replay of tool calls.
- Planner removal: semantic planner becomes optional explicit planning for complex tasks and a source of deterministic literal bindings (URLs, paths, dates), never a mandatory classifier authorizing execution.

### Migration steps

1. Flag `ZEN_AGENT_LOOP=direct` (default off): ordinary chat enters `runAgentTurn` with bounded context and lazy tools, skipping `semanticPlan`; deterministic fast paths (identity, translation binding, document export, chat export) remain tools/fast responses, not routes.
2. Shadow-compare on fixture suite: direct answer one call, capability question, named-site variants, shopping with constraints, translation instruction positions, document/chat export, math no-tool, cancellation, partial tool failure. Count model calls, wrong-tool rate, false completion.
3. Real qwen3.5:9b trials on owner Windows/RTX 3060 before default flip; fixtures do not establish routing quality.
4. Flip default, keep planner behind explicit complex-task planning, then delete mandatory planner entry from `main.ts` and isolate legacy code; rollback is flag flip until deletion.
5. Only then evaluate ACP delegation (EasyCode patterns or Goose backend) as opt-in specialist with consent and usage limits.

Spike status: no new prototype in this checkpoint. The loop already exists and is exercised by packaged-turn fixtures; a flag spike requires touching `main.ts` routing owned by parallel Stage 4 lanes, so it is step 1 above rather than a throwaway duplicate. Risks: small-model tool-choice quality without planner scaffolding, tool-schema token cost, prompt-injection via tool results, and regression of deterministic fast paths. Mitigations are lazy discovery, bounded context, tool-boundary validation and the fixture suite.
