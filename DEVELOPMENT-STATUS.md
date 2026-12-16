# ZEN development checkpoint

## Parallel integration candidate — 2026-12-15

Staged on feature/parallel-integration-candidate, targeting draft PR #1 integration branch (not develop/main). All five worker heads inspected: A e4631c4, B 942b88b (PR #3), C 5b4b99b (PR #2), D 40f777f (PR #6), E fe3e561 (PR #7). C already contains A. Compared every worker against A in both directions; no overlapping changed paths, no deletions or renames. Preserved exact worker blobs and parent history, except this additive checkpoint. MCP and resource admission remain isolated pilots, not wired into production. Installer interruption recovery is fail-closed, not automatic.

A application/runtime CI 49619885442 / 49619885458 failed at the same source-mode runtime import (context-manager.js not found from fast-response.ts). Application acceptance first passed 151, skipped 1. Candidate adds a test-only Node 22 source resolver, retaining all assertions; a minimal local Node 22.16.0 synthetic .js-to-.ts module probe passed, full repository unavailable due to GitHub DNS. Windows candidate workflow includes resource-admission and vision regression tests, and uses the existing Windows-first matrix while preserving all release/develop checks. MCP focused latest CI 49620360099 passed; B/C/D/E broad CI was queued at inspection. C's previous Linux packaged identity assertion remains an open cross-platform gate. Review and run candidate CI before merging to feature/zen-integrated-preview. Keep source PRs and original branch heads; no stable release, main/develop merge, paid credits, physical Windows/Qwen, or actual GPU validation claimed.

## Lane C · forward-merge handoff

Merged inspected integration e4631c4c995c5ce9653ff8d9f2020087d0e5ee2c into lane C only, preserving all lane A changes and all independent lane C file blobs from d050b716ca222c980a3831532f86e7273c693878. The only overlap since 1dcc71abf27dbcdce8da503520af753201c8d2a4 was additive DEVELOPMENT-STATUS.md sections; both histories retained. No change to the integration ref or shared interface implementation. Local Node 22.16.0: 4 camera tests against the exact committed camera-turn.ts blob and 5 extracted browser validator checks passed (9 total); no full checkout/build due to DNS restriction. The 5 browser checks include original request offsets, incomplete bare hostname path/port/query/fragment, mismatched browser, and alternate destinations. The vision and planner integration tests are committed but await repository CI. The earlier SQLite mismatch recovered successfully; packaged identity call-count assertion still requires lane A's shared runtime correction (PR #1 coordination comment). Draft PR #2 remains unmerged. New CI had not registered on the diverged branch; recheck after conflict reconciliation.

## Lane C · browser binding and photo regression checkpoint

Follow-up to 10dc7a5837685bead0fcdfa70028379a94a75f21: reject incomplete bare-host destinations rather than dropping a path, port, query or fragment. Do not infer an image-translation target from the reply-language preference. Added fixture regressions for both. Node 22.16.0 in isolated chat container: four camera tests passed against the exact Git blob bac10b3e8c245af187a6ab959b31afefe58d978f; four initial browser binding harness tests passed against an extracted validator. Full checkout unavailable (GitHub DNS blocked). Lane A coordination comment on PR #1 documents the shared identity-mode contract mismatch; no shared fast-response edits or weakened assertions. GitHub Actions had not registered a run for 10dc7a5 at the last check. Normal PR validation remains required.

Independent draft PR #2, prior head e1a3030, common base 1dcc71ab, inspected integration 9cd566b3 (12 ahead / 8 behind before this patch). Shared homepage binding now survives both native proposal and downstream dispatch validation without accepting alternate URLs or browsers. Conflicting photo shortcuts defer to scoped planning. Conflicting final analysis/translation flags fail safely. Structured vision transcription preserves short literal text and rejects incomplete output; blank camera descriptions yield a labeled unreadable receipt instead of a missing capture. Added focused fixture regressions. No shared kernel or MCP transport edits.

CI 49446809860: Windows and macOS passed. Ubuntu packaging detected SQLite ABI 127 vs 136, rebuilt, and reported SQLite ABI OK; actual failure was scripts/test-packaged-turn.mjs:69 (4 requests vs 2). Shared fast-response capability schema excludes identity mode while the fixture sends identity first; coordinate with lane A. Do not waive this assertion or claim the Linux gate passed. New regression tests await normal CI; no live Windows/Ollama/camera claims. No paid services or merge.

## ChatGPT browser research repair — independent PR #2

The owner confirmed the existing INSTALL-ZEN.cmd worked on the Windows test PC. The installed UI then reached document reasoning for an image problem (accuracy unverified), but the request "can you go online to check new deepseek models" stopped at an UnrequestedBrowser gate without running a tool. The displayed preview.1 version does not identify the exact installed SHA.

On feature/chatgpt-photo-goal-browser-binding (base 1dcc71ab), e31b6bd distinguishes public read-only research from native navigation and allows a bounded semantic correction rather than requiring a URL; e8f531e adds a fixture regression. b77ea0d binds a short current-request public search phrase to a host-generated DuckDuckGo Lite URL. e696ae8 routes eligible local web_search calls through the existing visible Playwright MCP / BrowserSession path, enforcing local main-chat permissions, exact search destination, browser choice, cancellation and existing same-origin restrictions. It does not bypass challenges or introduce another browser runtime. 1340469 adds target binding regressions. No real Windows or live model tests run by this session. Search results are read in the visible window; subsequent cross-site lookups may still use the existing non-visible reader. Generic click/fill/tab handling, persistent profiles, shopping coverage and native desktop verification remain open.

Prior PR #2 Windows and macOS CI at eb6c8cc passed; Linux packaged-turn assertion (4 versus 2 at scripts/test-packaged-turn.mjs:69) failed and is not waived. Validate this new revision with targeted planner/browser regressions and required CI before integrating. Do not change expected assertions merely to pass. No Codex invocation, paid credit purchase, stable release or merge. Use INSTALL-ZEN.cmd for desktop installs, preserving private data and compatible shared models.

## Lane A · current-source specialist migration (ordinary ChatGPT)

Base 9cd566b3df6cfba2f31410e3c7c9c5c241afe082. Added a single model-driven read-only proposal for explicit inline translation and one current non-image document. The host binds source refs, exact request and deterministic target; source content and historical data are excluded from selection. Main uses existing document and chunked translation execution. Ambiguous or unsupported requests remain on the existing planner path; no photo/native-action changes (lane C). Five fixture regressions in the Windows conversation-context suite. Node 22.16.0 isolated run passed six synthetic tests against the exact specialist-proposal.ts Git blob c29ddc492fae4730ef66d146f62ea0193615cfbc (verified with git hash-object): full inline source binding, document isolation, bound language, invalid proposals, zero-call guards, late cancellation. Local full clone unavailable (DNS); integrated tests/build await Windows CI. No live model or physical Windows result. Remaining migration: delegated/context specialist flows, remote/project paths and long-session benchmarks; coordinate lane C before changing its interfaces.


## Lane A · queued controls and small-context execution

Base b7685e1, owner instructions a17d4c1 integrated in d89e5df. 30ce877 and f77b672 connect queued pause/resume through TurnLane, main, preload and ChatView. Controls check the request ID. Held work frees the model and keeps its remaining queue timeout. Shutdown cancels held work without replay. Running actions still use Stop. Store closes early exits against matching running submissions. Context manager and fast response preserve formatted references in bounded adjacent prompts.

Typecheck and 80 existing checks passed. Temporary probes exercised 20 submissions, stale controls, cancellation, resume, shutdown, mailbox progress, SQLite rollback and early exits. Simulated 2048 and 8192 context prompts retained a middle equation. Windows UI, live Ollama and physical hardware remain unverified.

Next verify queued controls on packaged Windows, extend safe interruption boundaries for running tasks and coordinate lane D admission before scheduler changes. PRs #2 and #3 remain separate. No release or manual build.


## Windows kernel and linked context · 7d62a30

PR #1, base 1dcc71a. Main and store now commit tool replies, result IDs, task outcome, attachment metadata and running receipt removal in one SQLite transaction. Queued cancellation is conditional and atomic. Context manager and fast response include the original linked question, up to three intervening corrections and two recalled excerpts on the first local inference. File copies remain outside SQLite rollback guarantees.

Main/preload build and 80 existing focused checks passed. Temporary SQLite probes covered attachment rollback, duplicate completion, stale links, cancellation, restart, isolation and correction order. No live Windows or Qwen verification.

Draft PR #2 e1a3030 remains separate. Hosted Ubuntu log shows a better-sqlite3 load error and assertion failure. Reconcile that gate before integration. Next extend durable receipts to remaining early exits and verify linked first-turn context under small local model budgets, then check live Windows cancellation and recovery.


## Windows Agent Kernel and context · 2026-12-15

Draft PR #1 on feature/zen-integrated-preview, continuing from 43a4c0b.

- ea0a225 coordinates mailbox reads and shared model use. Scheduled output, alert and schedule advancement commit together.
- f6d7e34 checks local action receipts in the DeepSeek turn loop, bounds recovery after premature completion and stops dependent actions on uncertain outcomes.
- 452b0fd reuses OpenClaw tokenization for chat retrieval. Matching excerpts survive linked questions using message IDs and offsets.
- cf79add lets standalone requests reach local routing after an empty computer turn. Partial actions stay on the planner path.

Main/preload build passed. 102 existing checks passed. Temporary probes exercised 20 scheduled jobs, SQLite rollback and restart, seven action sequences, simulated browser dispatch and six middle-passage queries. No new regression files.

Next verify packaged Windows Qwen browser launch and navigation after failed discovery, then photo translation follow-ups, microphone compatibility and live mailbox scheduling. Real Windows execution and model accuracy remain unverified. No release or manual build triggered.


## Windows single-photo delegation — ec24502

On feature/zen-integrated-preview, explicit single-photo extraction and translation can now bind the current attachment in one local planning inference. Other operations delegate to existing planning. Main/preload build and 34 targeted checks passed. A temporary simulated provider probe verified current vs previous photo, both outputs, missing language, unsupported proposal and delegation. Live Windows Qwen remains unverified. Next continue migrating specialist operations and measure real multi-turn latency.

## Windows Agent Kernel and context — c413ed9, 95110d3, 50832b5

On feature/zen-integrated-preview, reused pinned OpenClaw MMR and multilingual tokenization in conversation search. The DeepSeek-derived loop now supports single-inference adjacent replies and bounded browser proposals. Recent history reads 13 rows and retrieves up to 14 linked rows by chat-scoped ID. Older topic search still scans the chat on demand. The active task keeps up to four recall IDs as text evidence only. Direct chat and camera answers, task state and pending submission removal commit together. Compaction preserves corrections, exchange boundaries and verification flags.

Main/preload build passed. 98 focused application checks and 12 runtime checks passed using the Node type-stripping flag for runtime tests. Five upstream MMR cases passed through a temporary Node assertion adapter. Temporary SQLite probe covered 2,000 unrelated messages, restart, cross-chat isolation, atomic rollback, stale completion and retrieval. Simulated provider probes checked inference count, browser argument validation, topic changes and bounded corrections. No live model speed or real Windows behavior claim.

Next review PR #1 Windows CI. Compare live Qwen with direct Ollama on adjacent questions, topic shifts and corrections. Finish migrating specialist planner paths and resource scheduling. Shared callback execution remains serialized. Keep Linux/macOS paused.

## Windows integrated preview — 87ecc88

On feature/zen-integrated-preview, 9e93391 and 19dd374 route eligible named homepages through the isolated visible browser with origin and response checks. Failed lookups omit page data. Chinese photo translations with multi-word Latin source and no Chinese script are flagged. 87ecc88 checks recordings before model load and separates capture, decode, loading and recognition failures.

Workspace unavailable. Used GitHub directly. Nine simulated wrapper cases and four script checks in an isolated JS harness. PR #1 Windows run 49433944681 and runtime run 49433944699 passed. Packaged startup, configured restart, installer identity and checksum passed. Artifact 16831525023 expires 2026-12-16 01:02 UTC. Installer SHA-256 7a2680e5c4cf86fc9ca9cfdf5913fff51c2b4fa90647e44f2087d720d20dd44b.

Next sync origin/feature/zen-integrated-preview into the local checkout with git fetch and git merge --ff-only after inspecting git status. Verify the installed build with real Qwen browser requests, camera translation and microphone recognition. Check off-origin resource restrictions and challenge pages. Continue Agent Kernel migration and installer upgrade validation. Keep Linux and macOS paused.

## Windows browser discovery retest — b945715

feature/zen-integrated-preview. Owner screenshot after the earlier report showed recent scope, current-message and discovery without execution. Installed revision unknown. Added one bounded current-request browser proposal when discovery stalls before any tool invocation. Retains tool permissions, cancellation, destination validation and trace receipts. Chat distinguishes blocked access and unverified dispatch.

Main/preload build and 102 focused checks passed. Temporary runAgentTurn probe exercised real computer_open with simulated Ollama responses and Electron shell. Stopped and repeated discovery each dispatched the expected Amazon URL once. Disabled web access dispatched nothing. Prior success and prior failure suppressed recovery. Three original planner prompt checks passed. No local Ollama service or Windows shell available. Next verify the packaged PR build on Windows with qwen3.5:9b, observe the actual destination and active tab and check cancellation. Keep the owner issue open until verified.

## Windows browser requests — 13647b2

feature/zen-integrated-preview. Preserve current default-browser launch proposals despite recent scope. For small browser actions missing usable parameters a bounded model call sees only the current request. Named homepages require an exact brand and a built-in destination. Exact URLs retain their existing validation. Main/preload build and 90 focused checks passed. Temporary simulated planner checks selected the correct native operation for all three owner prompts with and without an initial proposal. Rejected mismatched domains and conflicting destinations. Next verify with live qwen3.5:9b and Windows desktop, including actual page load. No live launch or navigation claim.

## Windows microphone recovery — ce679a7

feature/zen-integrated-preview. Reproduced metadata_errors TypeError with PyAV 19.0.0, faster-whisper 1.2.1 and voice-check.webm. The Python sidecar now decodes to 16 kHz mono float32 before calling Whisper. Setup requires decoder evidence for newer PyAV. Both 19.0.0 and 18.1.0 decoded the sample. Verified 47,440 finite samples at a simulated model boundary, setup evidence gating, main build and 20 voice tests. No weights available locally. Next verify packaged Windows Python with voice.py --check-speech voice-check.webm from the sidecar directory with cached weights and capture a live utterance. Check the prior book cover fix in the same build.

## Windows book cover retest — 2c086b3

On feature/zen-integrated-preview the owner trace confirmed vision transcription after four weak OCR passes, but no translation ran. Preserve both output choices separately and offer anonymous recent photo refs for same-chat follow-ups. Main/preload build and 94 focused checks passed after removing premature filename exposure. Temporary simulated vision plans for both screenshot prompts resolved the intended photo and Chinese target. No live device verification. Next verify read_document and translate_image_text both run with qwen3.5:9b on Windows, inspect translated output and follow-up behavior, then address camera latency.

## Windows photo orientation and identity — 8a19c62

On feature/zen-integrated-preview, drafts now carry a correlation UUID through IPC and storage alongside the main-process attachment ID. For weak OCR on photos up to 12 MP, retry quarter turns on separate canvases before vision. Original bytes remain unchanged. Typecheck and 68 focused tests passed. Real local Tesseract recovered all three lines including 7.5% and July 31 at confidence 95 in all four orientations of the generated leaflet. Translation transport was simulated.

Next check PR #1 Windows packaging including native canvas, then compare the same physical camera image in direct OCR, local vision and ZEN after restart. Verify the selected local translation model on actual output. Continue the outstanding Agent Kernel work below. Linux and macOS remain paused.

## Photo extraction retest — 3df6327 and 9364a33

Integrated owner report e5bb2d9 on feature/zen-integrated-preview. Both previous d94e152 workflows passed. The photo planner can correct a provisional computer proposal, bind the original photo and retain extraction plus translation across a missing-language clarification. Verified OCR is attempted before structured vision fallback. Translation receives source text, preserves short multiline input and checks percentage fidelity. Selected local models take precedence when installed and compatible.

Typecheck and main build passed. 94 focused checks plus 151 application and 19 runtime checks passed across the changes. Real Tesseract on a synthetic three-line leaflet recovered SUMMER SAVINGS, Special offer 7.5% and Valid until July 31 at confidence 95. A blank image plus simulated no-text response produced an extraction failure. Transport checks covered the two reported prompts in fresh and continued chats, a wrong initial computer proposal, both clarification languages, stale and cross-chat negatives, and exact source input to simulated translation. No live Qwen, physical camera or real translation quality claim.

Next check Windows CI, evaluate real camera orientation and low-light extraction, compare Qwen and Gemma image payloads, then continue shared execution resources and installer readiness. Existing limitations below still apply.

## Windows camera composition and waiting status — f06e570 and 9a96a1d

A delayed camera encode now honors an explicit Enter once and discards pending send intent after edits or a chat switch. Chat and project drafts remain separate during chat navigation. Waiting chats show queue position and restore Stop on reentry. Typecheck passed. Headed Chromium with a synthetic video device and simulated IPC exercised two captures, removal, no automatic inference, a thumbnail with the exact translation instruction, Send after chat change, double Enter during delayed encoding, and draft isolation. The 20-job lane and 20-chat SQLite probes passed again. Queue positions advanced from 2 to 1 to running to retired. No new test files added to the suite.

Next check installed CI on this revision, then address resource-specific concurrency, speech and image readiness on Windows, adaptive setup and remaining gates below. Unsent drafts are in memory only while ChatView remains mounted. Native camera, live model and installer upgrade claims remain open.

## Windows submission and image ownership — 3a0a155, a979f4b and 7f8305c

Previous checkpoint cca1c4b passed Windows process, installed startup and chat gates in run 49358154974. The newer changes below require their own CI result.

A bounded p-limit lane admits local, remote and WeChat turns, serializing legacy global callbacks. The app commits user input and pending state before dispatch. Repeated local IPC submission IDs bind to the original user message. Startup distinguishes queued work from uncertain execution without replay. Empty image messages ask for an instruction. Image processing validates SHA-256 before OCR and vision, shares the same byte buffer, prepares local vision on demand, suppresses low-confidence OCR and propagates cancellation to inference.

Typecheck and main build passed. Existing acceptance suites passed 151 and 19 checks after submission changes. 77 focused checks passed after image binding. Transient 20-job and 20-chat SQLite exercises verified capacity, queue cleanup, cancellation, duplicate rejection, deletion, restart and no replay. A transport probe returned two image payloads out of order and verified correct association and cancellation. These were synthetic checks.

Next verify Windows packaging for this checkpoint. Continue task monitoring and independent resource leases, clean-install voice and camera validation, shopping, provider migration and adaptive setup. Submitted requests are durable but running external effects still require reconciliation. The queue waits up to two minutes. No native hardware or real Qwen evidence.

## Windows voice and chat recovery — df70a0e and 47e799e

Windows run 49356946461 passed process isolation and release of the intended executable. It subsequently timed out waiting for Send after a chat switch. Fixed the renderer completion listener to compare the event chat ID and always retire the original stream. 14 stream checks passed. Repeat the installed Windows gate.

Reproduced faster-whisper 1.2.1 failing on PyAV 19.0.0. Version 18.1.0 decoded the synthetic sample. Windows wheel dry run, typecheck and 50 focused checks passed. Managed and frozen paths now share constraints. Routine readiness requires offline synthetic recognition. Missing weights correctly failed the check. Model download returned HTTP 403 here. Speech recognition success, microphone input, packaged installs, rollback and Windows GPU remain unverified. A separate mocked translation check selected the photo for empty, instruction-only and mixed refs.

Next check Windows CI, then continue shared scheduling, verified model provisioning, camera and speech acceptance on native Windows. Keep the Windows-only scope.

## Windows camera and conversation checkpoint — 7cd5686, 8c1cdc7, ccad0b0

Fast-forwarded feature/zen-integrated-preview through owner requirements ed5a8a5. Run 49291838780 failed in the Windows-only process inspection before force close. The old probe suppressed its cause. The separate 45s inspection deadline and failure code are a mitigation pending Windows evidence. 32 portable installer checks passed.

Camera captures now queue in the draft without automatic model setup or submission. Complete attachment sets and the user message commit together, with the stored message ID returned via IPC. A single attached photo can replace a missing or instruction-only source. Typecheck, main build, 101 focused checks and a real SQLite failed-prepare/reopen check passed. The local Front Desk and question fallback receive bounded adjacent references. 88 focused checks passed. A simulated Dirac exchange retained the exact display equation in both calls (2802 and 2801 bytes of user payload), with no tools and a cross-chat negative control.

Next inspect Windows CI, verify real camera and voice on clean Windows and exercise local Qwen. Still open are the shared resource scheduler, submission deduplication across restarts, richer shopping flows, adaptive installer readiness and the remaining release gates. No physical Windows, GPU or live inference claim. Keep Linux and macOS deferred.

## Windows task and search recovery — 71ae391 and 2f3fcf2

On feature/zen-integrated-preview, pending actions are saved before dispatch and up to three previous attempts remain separate from new verification. Search can return through the last ten verified results URLs within the same session. Typecheck and 57 rebuilt context, preview and planner checks passed. A serialization probe checked repeated effects and isolation. Main build and headed Chromium fixture passed including return, unchanged two-page coverage, history exhaustion and takeover controls. No physical Windows or live Qwen evidence. At 1cfdef2 runtime CI passed and Windows validation was in progress.

Next inspect the packaged Windows CI outcome, verify task recovery after interruption and extend product detail handling. Run npm run build:main before focused unit checks against dist. Retain the provider and physical desktop gates below.

## Windows checkpoint at owner-reported 9% remaining

Desktop proposals check named applications, document paths and coordinate pairs before approval. Direct native actions now save bounded receipts and distinguish unverified OS requests from verified completion. Standalone web questions retain web routing with read-only tools. Typecheck, 90 focused checks, 151 application checks and 19 runtime checks passed. No new regression tests. The fetched preview and develop branches had no missing commits. Existing DeepSeek Harness, OpenClaw and Playwright integrations remain in place.

Resume by checking draft PR #1 CI, then verify direct-action receipts and standalone web tool restrictions with the packaged Windows app. Check launch and navigation independently. Continue task recovery, browser takeover, provider migration and real local model trials. Registry HTTP 403 still blocks live Qwen evaluation here. Physical Windows, GPU and upgrade evidence remains outstanding. Linux and macOS remain deferred. No release approved.

## Front Desk diagnostics — 1c5b43d

Removed process diagnostics from the fixed response-mode list. An explicit delegated tool proposal must bind the process subject to text from this request. Existing fixture transports now supply the updated proposal. Main build and 74 focused checks passed. A transient simulated negative control rejected the old mode, an invented subject and the full polynomial as a diagnostics argument. A Chinese process request passed. Live semantic accuracy, including fallback planning, still requires Ollama. Next verify Windows packaging and complete real model and desktop evaluation.

## Windows task continuity — 1aba10b, 0b18e29 and 50a0ff4

Visible search reports distinct pages and separates merchant variants, known quantities and shipping currencies. Local web and computer agent steps retain bounded receipts and pending effects without tool arguments or page contents. A verified navigation cannot satisfy an unrelated click. Startup marks interrupted tasks stopped and preserves receipts without replay. Chat deletion removes related task settings transactionally and ignores late message and task writes.

Typecheck, main build, 100 focused checks and 151 application plus 19 runtime checks passed across these changes. Real SQLite reopen verified idempotent recovery and isolation of two chats. The headed fixture verified two-page coverage, missing count handling, color and size isolation and conflicting shipping currencies. This does not prove real-site completion. Next verify packaged Windows behavior, extend structured task recovery and browser controls, and run the remaining real-model, provider storage and installer gates.

## Windows site search and pagination — 4f9a374

Local web actions with one explicit URL can supply a verbatim search phrase to a unique visible GET search form. The host omits hidden inputs and verifies the resulting query. A declared next link must preserve origin, route, search and filters and increment one numeric page parameter. Main build and 88 focused checks passed. The transient headed fixture exercised visible input, omitted hidden fields, page two and rejection of altered search terms. Dynamic, multi-origin and nonstandard forms still need coverage. Next address product variants, tab handling, verified comparison coverage, model-driven multilingual tests and Windows acceptance.

## Windows page inspection — 1d4ff09 and 9037a99

Bounded web observations can scroll and inspect a visible listing using a fresh same-origin link reference. After a scoped lookup, only page reading is offered for up to five observations. Host validation denies unrelated tools. Public product metadata yields up to five merchant-reported offers and per-item amounts only for stated counts. Query strings and fragments stay out of browser-reported links. Previous Windows build fa083f9 passed packaged startup in run 49288145378.

Typecheck, main build and 151 application plus 19 runtime checks passed. 88 focused checks covered the initial inspection change. A temporary headed Chromium fixture verified scroll position, stale and substituted refs, different total and unit-price winners and absent quantities. Simulated inference verified denial of an unrelated tool after reading. These are separate checks. Next implement constrained search and multi-page inspection, test real model decision quality, and verify Windows effects and recovery.

## Windows browser controls — 00280ea and e985d78

Per-chat isolated windows can remain open for same-origin follow-ups for five minutes. Pause, Take over, Resume and Stop browser are wired through the chat UI. A scoped web_current_page tool refreshes verified visible text for recent or task-scoped local web follow-ups. It refuses changed addresses, stale sessions and cross-chat reads. Sessions are in memory, with same-origin GET/HEAD restrictions. No personal browser profile is used.

Typecheck, 88 focused checks on the controls and 151 application plus 19 runtime checks passed. Real headed Chromium loopback using a temporary virtual display exercised pause, takeover, resume, fresh observations, same-site reuse, stale sessions, changed URL rejection and stop. This used the container fixture with Chromium sandbox disabled. Windows production keeps sandboxing enabled. Next verify packaged controls and real model routing, implement bounded action references and multi-page comparison, then finish Windows storage and recovery gates.

## Front Desk selection and benchmark — 4e376b1, 39d2e4a

The passive Windows startup probe now checks the chosen tag. Local planning with an explicit selection cannot silently escalate to another tag. Automatic retains installed fallback candidates. The benchmark uses localTurn for warm calls and reports p50/p95, unrelated proposals and failures. Typecheck and 58 focused checks passed. The live command found no Ollama service at localhost port 11434. Next run node scripts/benchmark-local.mjs --installed 20 on a provisioned Windows runner. It checks the four requested installed candidates without pulling weights. This arithmetic benchmark alone cannot measure broader task quality. Continue browser controls, real multilingual task evaluation and the outstanding release gates.

## Windows visible lookup — f020e0c

Integrated a narrow, in-process Microsoft Playwright MCP navigation path for explicit local web lookups. The existing bundled engine passed a real Chromium loopback exercise in a virtual display. The integrated adapter verified title, address, readable text, 404 rejection and pre-cancellation. Main build and 88 focused checks passed. See docs/UPSTREAM-INTEGRATION.md for the separate fixture limitations. Previous checkpoint ec15ed7 passed GitHub Windows NSIS installation and packaged fixture checks including conflicting drawing proposals (run 49285425013).

Next implement bounded persistent scoped observations and user controls, then exercise the live shopping workflow and real local inference. This lookup currently closes after reading one page. Windows Edge and Chrome sandboxing, provider migration, desktop effects and final release evidence remain open.

## Windows Orchestrator V2 — 4abb9ca and f47b913

Integrated the intent of 1075c08 and dd0375b after reviewing both patches. Automatic planning prioritizes the selected local tag, Settings exposes the independent Front Desk choice, and conflicting image proposals end without approval or provisioning. The direct navigation schema now binds the user's single URL locally. Repeated discovery and failed calls are bounded. HTTP 400 responses use sanitized categories. Result Validator remains independent. Merged develop 841122a (same patch as d16b541) and owner instructions 8f896f9.

Windows Ollama preflight compares the service inventory with candidate manifest hashes and distinguishes empty configured stores from matching inventories. Matching does not prove ownership. No service restart or provider migration was introduced.

Typecheck, main build, 188 focused checks and 151 application plus 19 runtime checks passed with overlapping coverage. Updated existing Windows conflict and selected-model assertions for the new owner contract. Simulations verified exact URL binding, discovery termination after three calls with zero handlers, HTTP 400 sanitization and manifest ambiguity. No real Qwen inference or physical Windows acceptance. Next integrate the scoped headed browser and controls, then run the local shopping fixture, measure selected model candidates and validate installer recovery.

## Windows model relocation (0c9b465)

Change model drive now transfers recognized, complete shared image, OCR and voice catalogs. It checks hashes, readiness and both inventories before switching, retains originals and reuses identical copies after interruption. Conflicts, links, unknown files and nonportable runtimes block switching. Ollama remains separate. Typecheck, main build, 151 application and 19 runtime checks passed. Synthetic files with mocked drive selection exercised late interruption, conflict, retry, hardlink refusal and private profile isolation. Next verify real NTFS and installed runtime handling, interrupted staging recovery and Ollama ownership. Live inference, desktop effects and installer acceptance remain release gates.

## Windows drive choice (984d3d9)

Settings can override automatic placement before installation using the protected fixed secondary NTFS drive selector. Changing drives restarts ZEN and leaves provider-owned Ollama and private files in place. Installed shared resource groups block switching until a verified transfer is available. Typecheck, installer syntax, 42 focused checks, 151 application and 19 runtime checks passed. Simulated selection verified busy rejection, policy rollback on a locked rename, successful selection and refusal with installed assets. Next verify real Windows ACLs and restart, implement populated-cache relocation and verify provider ownership. Release still requires real inference and desktop effects.

## Windows P0 storage (70223fd)

Settings now reports bytes copied per model set, verification and cache reuse. Cache identity is checked before publishing, persisting policy and cleaning failed staging. Cleanup retries transient locks. Typecheck, 42 focused checks and main build passed. Two synthetic profile transfers with mocked volume selection showed byte totals, cached file reuse and private recording retention. Next verify real NTFS lock recovery, interrupted transfer and storage location overrides. Windows release remains blocked on those checks and real model and desktop acceptance.

## Windows phase 3 — semantic recall (b255642)

After a same-chat search miss, local chat can select one exchange by meaning from up to 24 previews within the last 80 rows and the model budget. Selection and answer share a 15-second deadline without tools. Standalone turns bypass recall. Typecheck, 48 focused checks, main build and 151 application plus 19 runtime checks passed. A simulated English-to-Chinese lookup recovered the selected pair and rejected three invalid or absent references. Real multilingual accuracy and timing remain unverified. Next measure recall on Windows with Ollama, verify desktop effects and exercise storage migration and recovery on the packaged installer. Release remains blocked.

## Windows phase 4 — denial and approval lifecycle

A declined or expired confirmation terminates the agent batch and cannot be retried by the model during that turn. Earlier files are retained. Queued prompts close by ID on response, cancellation, navigation or window close. Typecheck and 65 focused checks passed. 151 application and 19 runtime checks passed before the window-close cleanup. A simulated two-action denial yielded one inference, one prompt and zero executions. Packaged Windows and live Ollama behavior require separate validation.

## Windows phases 3–4 — scoped tool discovery and local context budget

The local DeepSeek-based loop now loads up to three model-selected tool schemas at once for large allowed catalogs, with no execution in the discovery step. It reserves space for the current request, latest tool results and reply at each iteration. Earlier oversized observations can become explicit status receipts. A step too large to fit stops without a verified completion claim. Remote behavior unchanged. Main build, 151 application checks, 19 runtime checks and 64 targeted checks passed (overlapping coverage). Simulated 40-tool session kept the request over three calls and ran one selected handler once. Real Ollama routing, timing and desktop verification remain outstanding.

## Windows storage recovery — missing or replaced drives

Windows startup requires an existing nonempty database at a configured private location, with SQLite create disabled. Retry reloads the saved paths without requiring restart. New Windows imports and moves bind the pointer to a profile marker. A protected cache marker guards against drive-letter reuse. Older unmarked private profiles retain compatibility and cannot establish identity from a marker. Typecheck and 28 selected checks passed, plus 151 application and 19 runtime checks before the private marker change. A synthetic replacement folder was rejected and the original accepted. Native drive removal, ACL changes, and full restart require Windows verification.

## Windows Settings — storage visibility and verified separation

Settings shows shared, private and generated output locations, including measured output and cache sizes and free space. Separate existing models copies recognized compatible picture, Piper and OCR assets to the protected cache with file progress. Originals retained. Verified npm build and 160 selected checks with cached OCR data, plus synthetic two-profile reuse. Still open: physical Windows ACL and migration verification, user-selected alternate cache drives, output relocation with preserved links, independent Ollama relocation, and remaining phases 3–9.

## Windows installer and Ollama coordination

Both installer and desktop use scripts/select-resource-volume.ps1. Configure OLLAMA_MODELS only for fresh default-local setups without evidence of an existing provider/store or configuration. Keep default private profiles account-local, preserve existing pointers and check estimated disk space before standard local pulls. System-drive approval can be deferred. No active provider restarts or existing model moves. Typecheck and 151 application plus 19 runtime acceptance checks passed. Source installer syntax checked. Windows volume/ACL, real provider environment and system-only flow need physical validation. Remaining work includes storage controls and verified migration/rollback for existing providers.

## Windows legacy resource import

When a protected cache is available, import now separates catalogued SD, Piper and OCR assets and verifies their hashes before publishing the private profile. Reuse matching cached files. Keep unknown content, recordings and existing Python environments private. Added private and shared disk checks. 148 selected checks passed using cached OCR fixtures. Two synthetic imports using a mocked disk selector kept the same cached file identity and separate recordings. Native Windows permissions and actual model readiness still need physical validation. Continue Windows phases 1–9 only.

## Windows phases 1–9 — resource storage and private moves

Windows startup now selects an account-protected fixed NTFS resource location outside the system drive where possible. Image, voice, OCR and GUI installers and workers resolve their paths there for new resources. Existing assets stay in place. Recordings and speech output stay private. Settings reports the cache path and sizes. Large managed downloads check free space and allow deferral on the system disk. Windows private moves use a new restricted folder, SHA-256 verification, SQLite quick_check and atomic pointer replacement. Originals are retained. No real user data was moved.

Typecheck, 148 selected checks (OCR with cached language files after network fetch failed) and 19 acceptance checks passed locally. Packaged CI uses an isolated profile and cannot establish real Windows ACL or drive behavior. Remaining P0 work includes legacy asset migration without duplicate copies, installer and Ollama ownership coordination, explicit resource relocation and rollback, physical Windows validation and full Windows phase acceptance. Linux and macOS paused.

## Windows preview — concurrent profile import

Acquire the Windows Electron profile lock before setup and focus an existing window on relaunch. Retain exclusive pointer publication with a specific conflict message for competing older clients. Main build and 16 existing checks passed. Two concurrent synthetic imports produced one pointer, one staged profile and an unchanged source. No live profile changes. Next verify packaged startup and physical Windows concurrent launches. Shared storage and transactional relocation remain open.

## Windows preview — repeated version replies

Integrated d16b541. Removed identity mode from desktop quick replies, withheld version metadata from the routing prompt and prioritized the selected local model. If only a different model is warm and the selected model is installed, normal model management handles the turn. Build and 133 existing checks passed. Simulated identity responses for QFT, browser launch and model change delegated correctly with 8B selected. Live model behavior and Windows desktop effects remain unverified. Next address the P0 storage architecture in AGENTS.md. No data moved.

## Windows preview — mid-conversation corrections

Linked local follow-ups retain up to eight intermediate user updates within the model budget. Recent question planning can see those corrections. New tasks exclude unrelated previous chat from the linked reply. Ordinary chat follow-up replies have no tools. Main build, 82 selected unit and 19 runtime checks passed locally. Checked a route with a changed origin, toll restriction and unit preference. No live Ollama service here. Next verify Windows packaging and evaluate live topic selection, semantic recall and longer summaries.

## Windows preview — linked chat continuity

Local text follow-ups now preserve the first request in a continuing chat task alongside recent context. The stored result must still be the latest assistant message. Fresh replies and older-topic searches start separate tasks. Build, 82 unit checks and 19 runtime checks passed. A 26-message example preserved the original cities and excluded the anchor with a stale result ID. Live model selection and Windows verification remain pending.

## Windows preview — older conversation retrieval

Local quick answers can search this chat by topic. Local search-scoped chat questions can now carry up to two matching exchanges into a tool-free answer. Ranking weights uncommon terms and supports Chinese character pairs. Build, 82 selected unit checks and 19 runtime checks passed locally. Model selection, paraphrases without shared terms, long-term summarization and live Windows inference remain open. Next evaluate model choices and improve continuity across task changes.

## Windows preview — same-chat follow-ups

Quick replies and recent question execution now bind bounded prior chat to the current request. Older turns yield space before the most recent exchange. Main build and 82 existing checks passed. Live Ollama and Windows behavior unverified. Next address missed context selection and retrieval across longer threads, preserving chat isolation.

## Windows preview — capability questions

Blocked model-supplied browser destinations absent from the current request in native planning and agent dispatch. Guide general capability questions to text examples. Main build, 91 selected unit checks and 19 runtime checks passed locally. No new tests added. Windows desktop behavior with live Ollama remains unverified. Next check Windows CI and desktop launch behavior.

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

## Paused at owner request, 2026-12-13

Owner reported 6% remaining in the five-hour allowance. Stopped development and saved the in-progress work at 81f32621254b82fa91eada42bbe3dadcaa847c7a on feature/zen-integrated-preview, [draft PR #1](https://github.com/gentlelion1971/ZEN/pull/1) into develop. Checkpoint commits use [skip ci] to avoid another workflow run during the pause. No stable release, merge, purchase or owner testing request.

### Completed and verified before the final work in progress

- Handoff ced190c was incorporated. Checkpoints 438cd63, 6e2ea46, 495597b, 3d86eb4, b27b842 and 1ad3682 cover ZEN 0.3.0-preview.1 branding, verified copy-first migration, bounded upgrade recovery, model residency and timing, semantic source selection, browser targeting, cursor and keyboard guards, effect reporting, native runtime provisioning and packaging checks.
- Last locally exercised product code was 1ad3682. Node 22.16.0 on Linux passed 854 unit tests and 146 application/maintenance plus 19 runtime acceptance tests. Suites overlap. The packaged Linux app mounted with SQLite, OCR worker and license checks. Linux archive checksum verified locally. Xvfb and GTK verified cursor movement, typing and Enter. The initial packaged-turn fixture passed runtime identity, timing, persistence, cursor readback and rejected invalid coordinates with synthetic model replies. The subsequently added tool-free false-completion case is untested.
- The [runtime matrix](https://github.com/gentlelion1971/ZEN/actions/runs/49055713750) passed on Windows, Linux and macOS for 1ad3682. The [application matrix](https://github.com/gentlelion1971/ZEN/actions/runs/49055713759) had passed macOS and Linux and was building Windows NSIS at the last check. Inspect its final result on resume. These runs do not cover 81f3262.
- Direct upstream reuse remains OpenClaw 1228732 bounded-line-framer, MIT, integrated into GUI readiness and Ollama NDJSON with synthetic regressions. DeepSeek Harness bb6cdc3 was reviewed, with no direct code imported. See docs/UPSTREAM-INTEGRATION.md and THIRD_PARTY_NOTICES.md. Pinned Ollama 0.40.22 Linux and macOS archives matched their digests. The Linux runtime served its version and an empty inventory. Both model registries returned HTTP 403. Real inference, accuracy, latency and VRAM comparisons are outstanding.

### Immediate resume order

1. Fetch origin, inspect git status and resume the latest feature/zen-integrated-preview without resetting. Read AGENTS.md, docs/ZEN-0.3.0-BRIEF.md and this log. Review git diff 1ad3682..81f3262. The final edit to src/main/ollama-heal.ts accidentally removed declarations and npm run build:main failed with TS1131. The missing declarations were restored when saving the checkpoint. No build was rerun after restoration. Check the configured /api/ps endpoint, empty non-generating load and stale ping comments before relying on this code.
2. Use Node 22.16.0 and Python 3.12. Run npm run build, node --test --import=./test/unit/register.mjs test/unit/ollama-heal.test.mjs, node scripts/acceptance-tests.mjs, npm run test:unit and python -m compileall -q python. Restore the Node SQLite ABI with npm rebuild better-sqlite3 if required. Use a proxy for OCR downloads only where necessary. Keep NODE_OPTIONS unset for runtime subprocess tests.
3. Run npm run dist:linux, npm run test:smoke, bash scripts/test-desktop-x11.sh and xvfb-run -a node scripts/test-packaged-turn.mjs with xdotool. Check the new ninth model request and false-success suppression. Inspect run 49055713759, correct failures and rerun all three platforms with the next normal push. Keep PR #1 in draft.
4. Continue docs/KNOWN-ISSUES.md and docs/ACCEPTANCE-CRITERIA.md. Remaining defects and evidence gaps include console flashes on Windows, real Edge page verification, focus races, planner omissions, arbitrary multistep effect verification, credential and pointer migration, real upgrades and rollback, local model and GPU measurements, GUI grounding and remaining product-scope integration. No final acceptance until gates are met.

### Resume from owner instructions 1693f90

Fast-forwarded PR #1, preserved the checkpoint, verified main compilation and 16 recovery tests. Adapted the DeepSeek Harness turn lifecycle, added a local direct answer and scoped diagnostics path, and gated image provisioning on a separate current-request proposal. Removed generic image execution and fallback redraw. Focused Linux checks passed 64 unit and 19 runtime tests with synthetic providers. Physical Windows, live inference, context fallback and complete migration remain open. Next harden cold residency and image denial, then exercise packaged CI.

### Integrated checkpoint following 2183e96

- Local Linux Node 22.16 main/preload compiled. Focused local-turn, agent, recovery, semantic planner, browser, preview, image and benchmark suites passed 128 tests. Runtime passed 19. Synthetic responses cover fresh mathematics, context change, image proposal checks, ambiguous residency, cancellation, step limits and direct-child event counts. No real inference or physical Windows result inferred.
- Guarded cold selection on an explicitly empty running-model list. Picture setup now asks before downloading missing model weights. Removed dormant eager warm-up. Added packaged fresh and post-diagnostics math fixtures for CI. Compared EasyCode and Goose in docs/UPSTREAM-INTEGRATION.md.
- Prior application run 49055713759 built NSIS but failed the archive verifier on Windows path separators. Normalize paths for @electron/asar. Ubuntu and macOS passed that prior run.
- Resume on feature/zen-integrated-preview via draft PR #1. Inspect the latest CI job summary, especially Windows verification and the new packaged-turn test. Address any errors with targeted checks. Complete migration of delegated specialist/context requests from the legacy planner, validate image revisions and access scopes, and measure real end states and process starts on Windows. The turn driver is an adapted subset, not the full DeepSeek service. Live inference remains unmeasured. No stable release.

### Local pointer integration after 1dc010a

- Application CI 49128588053 passed Windows (including installer archive verification) and macOS. Linux passed smoke assertions then failed with ESRCH during shutdown. Reproduced signal termination with a detached Linux child and verified the cleanup tolerates the absent group. Other termination errors still propagate.
- Local standalone absolute cursor proposals now bypass model inventory and both planner stages, reuse the existing native handler and require the exact current request and one matching coordinate pair. Malformed proposals stop without planner retry. Intent still depends on the model. Updated packaged fixture to expect one inference per move with independent pointer readback.
- Linux Node 22.16 main/preload build, 54 focused unit and 19 runtime tests passed. Model replies were synthetic. Next inspect push CI for Linux smoke and packaged cursor/math results. Exercise negative and quoted commands with real local weights when available, migrate delegated/context tools, and trace the six startup flashes on physical Windows. Installer CI does not establish desktop behavior. Release gates remain open.

### Windows startup and local actions on feature/zen-integrated-preview

- 03bfa5a passed runtime and application CI (49129056899 and 49129056916). Merged origin/develop 4ffae8d at 61d6221. No instruction conflicts.
- e3be529 requires an exact current-message quote and matching image operation for retrieval, generation, repeat and revision. Failed generations no longer replace successful history. 8b98f18 sends standalone URL proposals directly through existing browser permission checks with exact destination and browser validation.
- Windows startup now checks residency without initiating cold model loads. This can increase first-response time. Added a disposable packaged Windows first-run and configured restart check in application CI. Counts instrumented children only. The reported six flashes still need native window evidence.
- Node 22.16 Linux main/preload build and 143 affected tests passed. Windows script syntax passed. Model responses were fixtures. Next inspect the Windows CI startup step, isolate remaining planner fallback, test actual model routing and verify physical desktop outcomes. No release or installer distribution yet.

### Owner sequencing update after cd2734f

Windows first. Pause Linux and macOS work until owner satisfaction with Windows, then Linux, then macOS. Keep shared release requirements intact. The two PR workflows select only Windows on feature/zen-integrated-preview. Existing runs may finish with their original matrix.

020173c added scoped, read-only recent conversation responses. Main/preload compiled and 25 affected tests passed with fixtures. New workflow checks install the per-user NSIS package on an ephemeral hosted Windows runner, compare installed app.asar, exercise first launch and restart, then verify and retain the PR #1 preview and checksum for one day. YAML parsing and script syntax passed. Inspect the Windows job and artifact before announcing availability. No physical Windows evidence yet.

### Windows preview aabf83c

Windows-only application run 49131901714 and runtime run 49131901824 passed. NSIS x64 per-user silent install, installed archive comparison, first launch, restart and checksum succeeded on a hosted Windows VM. Fresh setup recorded three GPU probe attempts (nvidia-smi, nvidia-smi.exe, wmic), all with windowsHide. Configured restart recorded zero direct starts. This does not identify the reported six per-message flashes. SQLite packaging recovered from the ABI mismatch and reported SQLite ABI OK.

Unsigned preview artifact 16683995675 expires 2026-12-14 16:09 UTC. Installer SHA256 67ceca2230474a50d7e8599a2f9cb2cdfa5cb7270f3c316ccab8cee6fdf9cbbe. 95294d3 adds installed UI Enter submissions with mock Ollama, syntax checked. Inspect the next Windows startup test log for actual results. Continue Windows focus. No stable release or verified physical desktop claim.

### Windows drawing and math regression

036c3d0 adds a first-turn image proposal, retains the independent current-request check and prevents unrelated cursor proposals when no coordinate pair is present. Added bounded roots-of-unity calculation and SVG diagrams, and repair of JSON control escapes in saved LaTeX. The installed engine is checked on the first authorized picture request. Approved setup can prepare shared Python without voice models.

Typecheck passed. 147 targeted tests passed with fixture providers. The Windows installed-app regression now covers rendered fractions, a diagram follow-up and the cat request through setup denial. Inspect application CI for that step. Actual Ollama tool selection, GPU inference, model downloads and physical Windows visibility are unverified. No Linux/macOS development resumed.

### Windows camera regression after 9f0b6ef

Windows application 49145448162 and runtime 49145448108 passed, including installed KaTeX, follow-up SVG and picture setup cancellation with simulated replies. The camera already had a local vision response but resubmitted it as context to the broad-source planner. A single-use ID now binds that response to one matching saved image SHA256 for up to 60 seconds. Pending composer uploads remain separate. No expansion of history access. 43 camera, vision, attachment and source-selection tests passed. Check next installed Windows fixture for one vision call, persisted attachment and camera trace. Physical camera, model quality and generation from actual weights remain open.

### Windows Git installer lock recovery after addd22f

Owner requested automatic forced closure and retry. INSTALL-ZEN.cmd now warns about unsaved work, stages before shutdown on Windows, asks for an idle exit when supported and force-closes surviving same-session Electron processes by exact installed executable path. Locked renames retry three times inside rollback. No termination of the installer lock owner, unrelated applications or Ollama. The NSIS installer already has its own running-app handling. Local maintenance suite passed 32 tests. Check Windows CI for the two-process isolation test and runtime directory rename.

### On-demand Windows recovery

75b239f removes mandatory verbatim copying from the image verifier. Its tool now references the current message. A conflicting decision offers an explicit one-request confirmation. Missing component setup retains the pending prompt for up to 30 minutes and Stop cancels the pending generation. Automatic eager fallback drawing remains disabled. Reconnected the OCR manager to missing worker data. Camera calls wait up to three minutes for verified readiness. When no chat candidate is installed the main local Windows flow can use the selected chat model's existing recovery before planning.

Typecheck and 126 focused tests passed (synthetic models/downloads). Inspect Windows application CI for the exact “can you draw a cat” disagreement case, setup cancellation and installer isolation. No real weights downloaded or physical GPU tested.

### Windows translation and runtime migration

After dd6aafd, the planner now requires a target field for translation parameters. An explicit target in the instruction survives an omitted model field. A model-selected standalone translation with a delimited target and body uses the original current message without another source-selection call. Missing language or unresolved source asks for clarification without escalating to a larger model. Main/preload build and 74 targeted tests passed with simulated provider responses including the Portuguese article and Traditional Chinese speech cases. Check PR #1 Windows CI. Real inference quality remains unverified.

Runtime phases remain incomplete. DeepSeek Harness supplies an adapted bounded turn lifecycle, OpenClaw supplies stream record framing, and EasyCode delegation has been evaluated only. ZEN still owns scoped history, retrieval, chunking and persistence. Next compare licensed context compaction and retrieval modules at the documented pins, then integrate and benchmark long sessions while preserving source IDs, user permissions and complete translation input. Finish specialist migration and Windows acceptance before expanding platform work.


## Stage 2 isolated integration candidate (owner approved, 2026-12-15)

Diagnostic merge commit `f3dd8f8d502d1495f95fbc32b60a8ac91ecff259` on `feature/stage2-integration-candidate` has the common base `97502349734152094334a1a2e0fb207b22cc67e3` and all five exact lane heads as parents, preserving 21 worker commits. All 37 distinct overlay paths verified by blob SHA and file mode; no overlap and zero commits behind any lane. No merge into feature/zen-integrated-preview, develop or main.

Shared composition checkpoint: install trusted local scoped MCP provider, native default-deny IPC and preload, revocation on deletion/data move, agent-only discovery path; startup cached resource survey, standalone media admission, queued-to-active lease cancellation, mail signal propagation, shared scheduler and quit drain; use verified browser handler with original request, page-reader continuation and bounded observations. Integrator now includes actual SDK/runner, new resource/agent/browser and maintenance tests in Windows candidate workflow; retains existing Windows assertions and Windows preview artifact. Added synthetic runner regression for verified native open then read. Full build, new tests, actual packaged MCP child exit, real Windows desktop/model/GPU and installer recovery not yet verified; provider child-process/VRAM quiescence, remaining planner migration, packaged upgrade/rollback and live UI approval remain open. Lane E scoped work still reports installer gates incomplete. Linux application checks on lanes A/B/C show same packaged-turn assertion (4 vs 2 at scripts/test-packaged-turn.mjs:69) after unit passes; not established on Windows-only base, retain deferred cross-platform blocker. Stage 2 not ready for final merge; next use candidate exact-head CI and fix scoped failures, review actual resource/provider cleanup. No stable release, paid credits or owner-data access.

## Stage 3 Lane A checkpoint (2026-12-16, local commit pending push)

Branch `feature/stage3-agent-runtime`, based on develop `cf48a5915f37`. All five Stage 3 lanes have open draft PRs to develop (#25 A, #26 C, #27 E, #28 D, #29 B), each reporting STAGE3_BLOCKED; every stage3 branch is ahead of develop and zero behind. Shared Ubuntu blocker on B/C/D/E: `scripts/test-packaged-turn.mjs:69` sees 4 model requests for the first two synthetic turns instead of 2. Root cause is Lane A territory: on develop, `fastResponse` excluded `identity` mode whenever capabilities were offered and rejected identity decisions, so the identity turn fell through to the semantic planner for extra calls. This branch already carries the warm-identity fix (identity mode offered and accepted in the capability path); merging Lane A first should clear the shared assertion for the other lanes. Packaged/CI confirmation still required; no physical Windows evidence claimed.

Owner P0 defect fixed in this checkpoint: long-text translation failed when the instruction came after the article (routed computer/small, zero tools, deterministic gate refusal), while instruction-first worked. Three root causes, all reproduced with deterministic fixtures before fixing: (1) `translationArguments` checked only one message edge, so a colon in the article's first line suppressed a trailing instruction and a colon-less leading instruction bound no target; (2) the planner preview buried a trailing instruction under source text, so the model classified the article topic (browser/computer vocabulary) as the operation; (3) a standalone computer plan with no native action and no required effect short-circuited straight into the deterministic gate. Fixes: target language binds independently at either edge (conflicting edges stay unbound), the specialist offer accepts a trailing instruction, long requests reach the planner as labeled head/middle/tail excerpts with bounded payload, browser-decision shortcuts no longer run on long supplied text, and an actionless computer route must re-select its operation in the parameter pass instead of authorizing execution. This is boundary validation plus context presentation, not keyword routing.

Evidence (Linux, Node 24.22.1, fixture providers only): `npm run build:main` passed; `npm run typecheck` passed; semantic-planner + translation + conversation-context tests 61/61 passed including new instruction-before/after/within, browser-vocabulary and quoted-command article, edge-binding and specialist-offer regressions; local-turn + agent-lifecycle tests 18/18 passed. Not verified: real qwen3.5:9b routing quality, packaged Ubuntu/Windows CI at this head, physical Windows/GPU acceptance. Next: push branch, update draft PR #25, let CI run the packaged-turn assertion, then integrator merges Lane A to develop before B-E so the shared regression clears serially. Do not merge to main or publish a release without owner approval.

## Stage 3 Lane E checkpoint (2026-12-16)

Branch `feature/stage3-windows-readiness`, PR #27, issue #24. Corrupt voice assets and an interrupted portable Python bootstrap no longer block repair forever: Piper model files that are missing, zero-size, or unparseable JSON are re-downloaded to staging, validated, and renamed over the destination; portable Python completeness now checks core DLL/stdlib files, and an incomplete extraction is repaired by re-extracting over the top, preserving installed packages. Readiness reporting names incomplete Python files and corrupt model files. Local Linux evidence: typecheck passed, voice unit tests 22/22, maintenance tests 57/57, Python sidecar tests 4/4. Remaining gates: CI on the new head, and physical Windows clean install, interrupted upgrade, credential retention, shared-drive reuse, microphone and real Whisper/Piper acceptance. No physical acceptance claimed.

## Stage 3 integration checkpoint (2026-12-16)

All five Stage 3 lanes merged to `develop`, head `3c309334746425a13e8e5e2be5a942c00c00d3e4`: A Agent Runtime PR #25 (`0b4a59e1`), C Computer Agent PR #26 (`7b5f3906`), D Resource Runtime PR #28 (`e8690808`), B MCP PR #29 (`a136158f`), E Windows Delivery PR #30 (`3c309334`, superseding conflicted PR #27). Windows and Ubuntu CI green on every lane head; macOS jobs were still queued at merge time and are not claimed verified. Owner tests from a local git checkout on Windows 11 / RTX 3060; console-window flashing confirmed fixed by owner 2026-12-16 and removed from tracking. Deferred: Lane B CI workflow wiring (packaged MCP probe step, mcp-pilot develop trigger and SDK pin) - the Meta Muse AI GitHub App has no Workflows permission and no pending request for the owner to approve; recorded on issue #21. Next: Stage 4 integrated stabilization toward v0.3.0. No merge to `main` or stable release without owner approval.

## Stage 4 doc-export checkpoint (2026-12-16)

Branch `feature/stage4-doc-export` from develop `ed2684cf`. Owner Windows report: after a long translation, "put the translated text into a word document and a pdf" created only the docx and the gate rejected the whole task for missing app-launch/text-entry. Root causes: no native PDF creation tool existed (only desktop Office export, hence computer routing and launch/type effects), and the deterministic gate treated a created artifact plus incidental effects as whole-task failure. Fixes: new `file_create_pdf` tool (Electron printToPDF with system fonts injected from main, dependency-free Identity-H writer as fallback), planner guidance that document creation/export from conversation content is kind file with no launch/type effects, empty-paragraphs error now directs the model to pass previous conversation text and retry, supervisor file-tool/format coverage includes PDF, and the gate reports partial success naming created files while still listing what is missing. Evidence (Linux, fixture): typecheck and full build passed; doc-export + files-tools + supervisor + semantic-planner tests passed; stage2-computer browser tests fail only on missing system Chrome in this environment (pre-existing). Fallback PDF verified readable by pdftotext including CJK. Remaining: physical Windows verification of printToPDF rendering, real qwen3.5:9b routing to file kind, and both artifacts in one turn. Not pushed; integrator merges.

## Stage 4 web navigation checkpoint (2026-12-16)

Branch `feature/stage4-web-navigation`, based on develop `ed2684cf`. Owner-reported on physical Windows: "can you shop on walmart" and "can you go to wenxuecity web site?" routed web/small, ran zero tools and ended in the deterministic gate refusal; "can you open amazon shopping site?" entered document execution with the request itself as the document and exposed an instruction-edge error; "can you go to amazon.com do online shopping?" worked. Root causes: only five homepages could bind a named site, browser recovery required prior tool discovery, the gate replaced the model answer when zero tools ran, and a short request could be selected as its own document source. Fixes: general named-site binding (model-quoted brand token present in the request binds to its .com homepage, revalidated at dispatch; unnamed brands, generic words, paths and substitutions still refuse), browser-decision prompt treats polite named-site opening as visit and item shopping as research, unbindable browser requests degrade to a web question, zero-tool action plans attempt browser recovery then one bounded correction before a helpful answer stands, the gate no longer overrides a zero-attempt answer, short current-message-only sources with no substantial supplied material drop out of document execution, document errors no longer expose internal exceptions, and browser state labels explain idle/manual/Resume (manual is entered only by explicit Take over; finished navigation is idle). Evidence (Linux fixtures): build including typecheck passed; web-navigation + semantic-planner + stage2-agent-browser + agent + supervisor tests 69/69. Not verified: real qwen3.5:9b routing across phrasings, physical Windows headed browser rendering (owner saw a blank-looking page area; scoped session blocks off-origin subresources by design), or live site behavior. Integrator pushes and merges to develop when CI is green; no main/stable release.

## Stage 4 browser rendering checkpoint (2026-12-16)

Branch `feature/stage4-browser-rendering` from develop `0e6fc6b`. Owner Windows report: ZEN opened amazon.com in the visible browser and the page was blank. Root cause: the scoped session aborted every off-origin request and every redirect, so CDN scripts/styles/images/data never loaded. Fix: passive read-only subresources (GET/HEAD, including asset redirect chains and subframe embeds) may load cross-origin so real sites render, while agent authority stays scoped - agent top-level navigation remains on the session origin, non-read methods stay blocked in agent mode, downloads/service workers/sockets stay blocked, script popups close in agent mode, and agent tools keep verifying the session origin. Manual takeover mode lets the human navigate and post (sign-in/MFA/payment); Resume is unchanged. Same-origin redirect chains now land on their final page; a truly blank render is an honest failure, never verified success, and bot-wall text still surfaces via access-challenge detection. Evidence (Linux fixture, bundled Chromium): new browser-rendering test with two local origins passes (cross-origin script/style/data render, asset redirect followed, POST blocked, off-origin top-level navigation refused, takeover/resume unchanged) and fails on the pre-fix code; typecheck and full build pass. stage2-computer expectations updated for followed asset/same-origin redirects; that suite needs system Chrome locally and runs in CI. Remaining: physical Windows verification that Amazon/Walmart/wenxuecity render visibly (Amazon may still bot-wall, which must show as a challenge, not blank). Integrator pushes/merges to develop when CI is green; no main/stable release.

## Stage 4 CI race and desktop capability checkpoint (2026-12-16)

PR #32 Ubuntu build failed twice at about 1m52s while Windows/macOS build and both runtimes were green. Clean Node 22.16.0 reproduction: npm ci, build, acceptance, compileall and preview all passed; the full unit suite exposed a parallel-test race - the Electron stub mapped every test process to the same /tmp/zen-test output folder, so doc-export/files-tools cleanup could delete another process's in-flight artifacts (ENOENT on pdf/xlsx/docx creation). Stub paths are now per-process. Desktop capability questions ("can open any app on this desktop?", "what can you do with the desktop?") routed computer/small with zero tools now answer conversationally as chat when no concrete action/effect is named; the zero-tool correction also covers computer plans. Evidence (Node 22.16.0): build, acceptance 182/182, preview, web-navigation+doc-export+files-tools 30/30; full unit 984/990 with only local-environment failures (missing system Chrome/OCR data; browser-rendering passes with Playwright Chromium). Integrator pushes; physical Windows verification remains owner-side.

## Stage 4 upstream Agent Loop selection checkpoint (2026-12-16)

Branch `feature/stage4-upstream-agent-loop` from develop `d4fcc1f`. Owner asked whether mature EasyCode/OpenClaw/DeepSeek Harness development was considered per AGENTS.md. Evidence recorded in docs/UPSTREAM-INTEGRATION.md: DeepSeek turn lifecycle and OpenClaw framer/MMR/lane patterns are already vendored/adapted, Playwright MCP bundled implementation is in use, and ZEN `runAgentTurn` is already the model-driven loop; the remaining defect is mandatory Semantic Planner gating in main.ts. Pinned comparison checked OpenClaw 89d2b4b, DeepSeek Harness d87fa15, EasyCode 887b8bb, Goose 9d6e5df, Playwright MCP 5b6f4fc. Selection: adapt DeepSeek/OpenClaw patterns in the single ZEN loop, reject full OpenClaw/DeepSeek/EasyCode/Goose runtimes, defer ACP delegation to explicit opt-in. Migration is flag-first direct loop, fixture shadow-compare, real qwen3.5:9b Windows trials, default flip, planner removal. No code change or benchmark claimed in this checkpoint; integrator merges docs to develop when green.

## Stage 4 chat-export checkpoint (2026-12-16)

Branch `feature/stage4-chat-export` from develop `d4fcc1f7`. Owner Windows report: "can you convert all chats history in a pdf?" entered document execution, processed messages as document units, and claimed no access to chat history and no PDF creation. Fix: deterministic pre-planner export in main (local source, no attachments) reading the chat store directly - all conversations (archived included; project chats scoped to their project) or current chat, titles/timestamps/user+assistant messages verbatim in order, system/tool rows excluded, long messages chunked losslessly, PDF/DOCX via existing file tools with created-file cards, counts and scope stated in the answer. printToPDF renderer failure on very large exports falls back to the dependency-free PDF writer. Evidence (Linux fixtures): build including typecheck passed; chat-export + doc-export tests 11/11 (multi-chat PDF/DOCX verbatim incl. CJK, current-only, empty chat, parse negatives). Remaining: physical Windows repeat of all-chats PDF export. Integrator merges to develop when CI green; no main/stable release.

## Stage 4 browser follow-up checkpoint (2026-12-16)

Branch `feature/stage4-browser-followup` from develop `d4fcc1f`. Owner Windows report: Walmart opened, rendered and was clickable with no lock, then a follow-up search ("search a pair of boy's shoes size 7, black") closed the browser, reopened it, closed it again and failed with "The page changed while it was being read." Root causes: the current-page tool was only offered when the planner guessed recent/task scope (this follow-up was standalone, so the model reopened the site), a page mutating during read failed the turn, and any visible-lookup failure closed the session. Fixes: an idle visible browser is itself follow-up context regardless of planner scope; same-site follow-ups get only web_current_page (computer_open/web_lookup withheld, explicit URL or named different site still navigates); page-changed-during-read retries bounded after settling; a failed read/search keeps the same window open on its current same-origin page with an honest error. Takeover semantics: the window was never locked, so user click/type or navigation while idle now switches to manual (ZEN paused until Resume) and the label says so; agent synthetic input while running does not trigger it. Evidence (Linux fixture, bundled Chromium): new browser-followup test passes (search reuses same page/session and verifies results, mutating page lands, click -> manual -> Resume -> idle), browser-rendering and web-navigation 11/11 pass, typecheck and full build pass. Remaining: physical Windows repeat of Walmart open then shoe search in the same window. Integrator pushes/merges to develop when CI is green; no main/stable release.

## Stage 4 browser search-binding checkpoint (2026-12-16)

Branch `feature/stage4-browser-search-binding` from develop `847111a` (Stage 4 lanes A-E merge, PR #47; that range did not touch browser-search.ts, tools/browser.ts or agent.ts, and main.ts changed only for opt-in direct-text specialist recovery, so this defect was still present). Owner Windows report: Walmart open in the visible browser; "can you find a pair of shoes for size 7?" drew clarifying questions, then "sneaker, less than $50, no brand required, no other requirement" failed web_current_page in 1ms with the generic unverified error and ended the turn, browser left idle. Root causes: boundSearch required the model query to be an exact substring of the current request with a charset excluding `$`, so a query assembled across turns (size 7 from the previous message) or containing $50 failed instantly; currentPageTool collapsed every error into the generic message; agent.ts ended the turn on any web_current_page failure with no correction retry. Fixes: token-level binding against the current request plus the recent same-chat user messages (last 6, host-supplied; assistant/tool/page text never enters the corpus), multiset token consumption with singular/plural variants and a small filler set, `$`/`%`/hyphens allowed, email/long-digit/secret-shaped guards kept (digit-run, total-digit and token-length caps); binding failures return a specific actionable error and the agent loop allows up to two corrected retries (identical retries still blocked, no false success); current-page system guidance now says search first with the constraints already given instead of asking clarifying questions. Evidence (Linux fixture, bundled Chromium): build including typecheck passed; new browser-search-binding tests (two-turn sequence executes in the same session, invented/assistant-only/email/long-number queries rejected with no navigation) plus browser-followup and semantic-planner 27/27; agent + web-navigation + browser-rendering 24/24. Remaining: physical Windows repeat of the Walmart two-turn shoe search with real qwen3.5:9b. Integrator pushes/merges to develop when CI is green; no main/stable release.

## Handover document checkpoint (2026-12-16)

Branch `feature/handover-doc` from develop `5fc0c45f` (PR #48 merge; all Windows/Ubuntu/macOS build and runtime CI green). Added `docs/HANDOVER-2026-12-16.md`: the owner's English engineering handover and Stage 5 roadmap, updated to the post-PR-#48 baseline (integration commit, no open PRs at baseline, expected handover baseline in the git workflow section). Documentation only; no code, workflow, or behavior change. Next: Stage 5 Lane A unified Agent Loop migration on `feature/stage5-agent-runtime`; integrator pushes/merges to develop when CI is green; no main/stable release.

## Stage 5 Lane A direct Agent Loop step 1 checkpoint (2026-12-16)

Branch `feature/stage5-agent-runtime` from develop `5fc0c45f` (PR #48 merge). Per AGENTS.md P0 and docs/UPSTREAM-INTEGRATION.md migration step 1: `ZEN_AGENT_LOOP=direct` env flag (wins) or `agent-loop=direct` setting, default off, `ZEN_AGENT_LOOP=planner` rollback. Checked first: `stage4-direct-text` is only the opt-in specialist-proposal path for long current text on other local hosts, not an Agent Loop flag, so no competing mechanism was created. New `src/main/agent-loop-mode.ts`: structural eligibility only (local main chat, local model, no current/prior attachments, no active previous task, result validator off, text <= 4000 chars; no keyword intent routing), synthetic direct plan (kind chat, intent uncertain, bounded recent context), direct-loop guidance. main.ts: eligible turns skip mandatory `semanticPlan` and skill-selection inference, enter the single `runAgentTurn` loop with lazy tool discovery; visible-browser follow-up, page reader, browser request binding and site search are wired for direct turns; deterministic validation remains at tool dispatch. Planner-retained: project/remote/cloud, attachment/document/photo, long source text, active-task continuation, validator turns, desktop/image actions. Evidence (Linux fixtures, mocked Ollama): build including typecheck passed; new agent-loop-mode shadow-compare tests 7/7 (ordinary question planner 2 calls vs direct 1 with no tools, shopping follow-up searches via web_current_page with zero planner calls, long translation-at-end source stays planner/short direct, wrong tool honest failure, flag/eligibility negatives); semantic-planner + agent + browser-search-binding 37 pass with 1 local-environment failure (system Chrome absent), browser-search-binding 3/3 with bundled Chromium. Full regression delegated to CI at integration per usage budget. Remaining: step 2 broader shadow-compare suite, step 3 real qwen3.5:9b trials on owner Windows/RTX 3060 before any default flip, then planner demotion/removal. No physical Windows evidence claimed. Integrator pushes/merges to develop when CI is green; no main/stable release.

## Stage 5 Lane B · second bundled MCP capability — 2026-12-16

Branch feature/stage5-mcp-capabilities from develop 5fc0c45f. The bundled read-only MCP server now exposes two host-approved tools through the existing scoped consent, per-call confirmation, project isolation and revocation path: runtime_info and the new system_resources (CPU count, total/free memory, arch, OS release, uptime; no hostname, files or personal data). Runtime discovery requires the exact two-tool catalog before publishing a grant; results remain marked untrusted_mcp_server with effectVerified false. Settings and native consent text name both tools (main.ts consent message one-line change). Evidence (Linux fixture, real SDK stdio child in mcp-production): build including typecheck passed; mcp-runtime + mcp-production + mcp-approved + mcp-session 24/24, covering discovery of both tools, wrong-project denial, untrusted marking, revoke withholding stale handles and child exit. Remaining: physical Windows Settings consent/denial/revoke with both tools, richer capabilities (project file listing needs a host-supplied scoped root), full regression in CI at integration. No main/stable release.

## Stage 5 Lane C browser execution checkpoint (2026-12-16)

Branch `feature/stage5-browser-execution` from develop `5fc0c45f` (PR #48 merged). Handover P0 scenario increment, general mechanisms only, no site-specific hardcoding, no purchase/payment, visible takeover/resume unchanged: (1) session shopping context - last search phrase, observed result offers and detail offers tagged by phrase survive refinement and cross-site continuation (explicit Stop clears carry-over; new origin still gets a fresh session/authority); (2) `web_current_page` action `refine` for "show me cheaper ones" keeps every earlier constraint, appends only newly bound user words, re-searches in the same window and applies the site's declared price-ascending sort only when verifiable (visible same-origin link or GET select, route and existing parameters preserved, only sort-like parameters change), otherwise returns observed offers cheapest-first with an explicit coverage note; (3) action `compare_first` (count 2-5) host-opens the first N observed listing detail pages, records structured offers, returns to results and compares via existing compareObservedOffers, including offers carried from the previous site so best-value spans both; (4) cross-site same-item search: web_lookup siteQuery now binds against recent same-chat user text (host-supplied through ToolContext) and site search is offered for named-site requests, not only literal URLs. Minimal Lane A-owned hunks: agent.ts (browserRecentUserText option/ctx, siteQuery description, compare_first repeat guard) and main.ts (allowSiteSearch for named sites, pass recentUserText) - integrator to reconcile with Lane A. Evidence (Linux fixture, bundled Chromium): typecheck and build:main pass; full `npm run build` exceeded a 110s local timeout during vite transform (not a failure; CI at integration); new browser-shopping-flow fixture (search -> refine sort applied with constraints preserved -> compare first three -> cross-site carry -> cross-site best value) plus browser-followup, browser-search-binding, web-navigation, browser-rendering and agent tests 29/29 pass. Remaining physical Windows retest with real qwen3.5:9b: open Walmart, find black boys shoes size 7, "show me cheaper ones", "compare the first three", "now look for the same thing on Amazon", "which one is the best value" - verify same-window refinement, detail visits, cross-site constraints and honest coverage; real sites may bot-wall (challenge, not blank) and may not declare a verifiable sort. Integrator pushes/merges to develop when CI green; no main/stable release.

## Stage 5 Lane C phase 2 checkpoint (2026-12-16)

Branch `feature/stage5-browser-deep-shopping` from develop `5fc0c45f`, rebased onto develop `b41eca7` (Lane A directLoop, Lane B MCP, Lane C phase 1) with both shopping phases kept: refine/compare_first/cross-site carry plus verify/constraint binding; stop clears both carry and saved reopen context. Owner Windows evidence: Walmart search worked ("boy sneaker under $50", 433 results) but size 7 was dropped, max $50 treated as keyword, ZEN stopped at the results list, a screenshot correction was routed to document OCR (44s), and the browser auto-closed while manual/paused awaiting Resume. Fixes: host-bound shopping constraints across turns (item/gender/size/color, budget as numeric cap verified against observed price, brand optional/required) in new `shopping-constraints.ts`; search query built from constraints; `web_current_page` action `verify` browses candidates like a human (bounded 8 candidates / 3 verified matches, sponsored labeled and checked after organic, detail-page evidence for size/gender/price/availability, reject reasons, return to results, per-candidate progress, bot-wall honest stop, no purchase/add-to-cart/POST); screenshot correction with an active browser task routes to browser continuation, OCR only on explicit read/extract requests. Auto-close root cause: idle timer armed in every non-running mode including manual/paused. Now auto-close only for agent-idle with no task/shopping context, with closing-soon warning/countdown in the UI, reset on interaction or any chat message, and closed state preserves page+shopping context with one-click Reopen. Evidence (Linux fixture, bundled Chromium): full build incl. typecheck pass; browser-deep-shopping + browser-followup + browser-search-binding + web-navigation 19/19 (loop opens details, only verified matches recorded, wrong-size/over-budget/wrong-gender rejected with reasons, sponsored labeled, bound respected; manual/paused and shopping-context sessions do not auto-close, idle warns, touch resets, reopen state preserved). Remaining: physical Windows retest with real qwen3.5:9b on Walmart (size 7 boys sneaker under $50, screenshot correction, leave browser manual >5 min). No main/stable release.
