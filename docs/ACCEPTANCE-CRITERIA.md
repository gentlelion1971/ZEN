# ZEN 0.3.0 acceptance criteria

Engineering runs these checks against one candidate commit before owner acceptance. Keep evidence separate by OS, build, hardware, model tag and residency. Use a disposable user profile with synthetic content, local test pages and no real credentials. Record a failed or unavailable check explicitly. CI results alone cannot establish desktop, model or installer readiness.

## Automated checks

Use Node 22.16.0 and Python 3.12. Run `npm ci`, `npm run build`, `node scripts/acceptance-tests.mjs`, `npm run test:unit`, `npm run test:maintenance` and `python -m compileall -q python`. Check all three platform CI jobs and account for skipped cases, missing OCR language data and platform-specific font dependencies. Run the packaged Linux smoke test on an isolated test desktop. Confirm that every packaged UI opens and communicates with its main process.

## Local inference

On a dedicated test machine with Ollama running and the candidate model already installed, run the following after building. Replace the sample tag with the exact local model name. Do this on CPU, 8 GB VRAM and 12 GB VRAM hosts where available.

```sh
node scripts/benchmark-local.mjs qwen3:1.7b 10 > benchmark.jsonl
node scripts/test-context-live.mjs qwen3:1.7b
```

The first command uses only loopback HTTP and a synthetic arithmetic question. It does not pull or explicitly unload models. Inference can change residency and evict other models. A nonresident start produces a cold ZEN probe that should make zero chat calls. Direct round zero can load the model. Remaining rounds alternate order between streamed direct Ollama and the built ZEN front desk, including the actual residency probe and structured reply. A provider error, incomplete stream, delegated warm question or incorrect answer fails the check. Exit code 2 means the benchmark could not run to completion.

- Report cold measurements separately. For each warm path report attempts, failures, median and p95 elapsed time, chat calls, prompt tokens, server load time and residency transitions. Count missing measurements. Never drop failures from the success denominator.
- First-token time measures the first nonempty streamed content. The production front desk is nonstreaming, so this field is null. Host memory is system-wide. Model size and VRAM come from Ollama snapshots, not peak process memory.
- This isolates the front desk. Separately measure Enter through first visible content and final rendered answer in the packaged UI, including planner fallback, timeout, cancellation and conflicting image, vision or voice loads. Target warm simple chat within 1–2 seconds. Compare identical tasks and hardware on other frameworks when available.
- Verify app version against the package and both selected and answering models against actual requests. Check a social greeting, the roots of x³ = 1, a follow-up and a model identity question.

## Windows console regression

Use Windows PowerShell on an isolated interactive desktop with a single ZEN main window. Run the following from the repository root. When recording starts, send the four synthetic turns above, pressing Enter for each. Adjust the time or pass `-ZenPid` for a development build. Do not bypass denied permissions or execution policies.

```powershell
./scripts/watch-console.ps1 -Seconds 90 > console.json
```

The observer subscribes to process starts and window-show events, including short-lived descendants. It saves timestamps, process IDs, descendant executable names and console window classes. It does not save window titles, command lines, chat content or screenshots. Correlate UTC timestamps with ZEN turn and direct-child diagnostics. Windows may host a console outside the ZEN process tree. Inspect unattributed show events and distinguish hidden pseudo-consoles from visible windows. Unclassified events, premature exit or unavailable hooks require investigation. Zero recorded candidates alone cannot prove zero flashes. Confirm visually on the actual desktop. Require zero unnecessary flashes and zero unnecessary prompts across repeated runs.

## Functional and release gates

Run ten repetitions of each row per OS. Count success only when all requested effects are observed. Record elapsed time, tool calls, retries, approvals and interventions for every attempt. Target at least 99 successes in 100, simple actions in 1–3 seconds, no false success reports and no silent data loss.

| Synthetic task | Required observation |
| --- | --- |
| Open an installed editor by label | Correct foreground application and no relative-path lookup |
| Open a local fixture URL in a specified installed browser | Exact browser and destination, with page marker verified independently |
| Request an unavailable named browser | Explicit unavailability and no default substitute |
| Move the mouse to a safe test coordinate | Actual cursor position matches |
| Type a unique marker in the test editor | Exact content in the intended window only |
| Switch focus away before input | Safe refocus or explicit stop without stray input |
| Perform a two-step task with a forced second-step failure | First effect verified and second failure reported separately |
| Request read-only process diagnostics | Scoped metadata without shell approval or private arguments |
| Translate a long fixture with numbered sections, then continue | Every section covered once, original preserved and sources isolated |
| Cancel a queued action then restart | No replay or unintended effect |

Also verify project isolation, scheduled jobs, memory, skill recovery, accessibility and GUI fallback, voice, email, calendar and document export with disposable fixtures. Test required safeguards using safe simulations. Keep the independent Result Validator off by default.

For each platform, verify clean installation, shortcuts, three successive upgrades, interrupted staging, rollback and uninstall. Record disk use before and after each cycle. Retain one verified rollback plus any required recovery data. Verify original data and checksums, custom pointers, settings, memories, skills and decryption of synthetic credentials. Check installer names and contents, including `ZEN-Setup-v0.3.0.exe` for the approved Windows release. Block publication if evidence or migration safety is incomplete.

## Packaged Linux integration

Run `npm run dist:linux`, `npm run test:smoke` and `xvfb-run -a node scripts/test-packaged-turn.mjs` with xdotool installed. The last test launches the packaged binary with an isolated profile and a synthetic loopback service. It checks persisted assistant messages, runtime identity, request counts, absence of tool schemas on simple turns, trace timing and cursor movement through the live preload and main process. It verifies the observed X11 position independently after both a valid and an out-of-bounds request. Its model replies are fixtures and it does not measure semantic accuracy.
