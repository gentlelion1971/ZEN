# CPU small-model validation (real model, no mock)

Owner question (2026-12-17): the VM has no GPU, but can its CPU run a small
LLM so validation uses a real model instead of a mock? Yes — with honest
limits below. Mock tests missed real planner/tool-call behavior; this lane
exists to catch exactly that.

## Setup used (2026-12-17)

- VM: 4 vCPU (1.5 shared), 7.8 GiB RAM, no GPU, 129 GB free disk.
- Ollama 0.40.23 linux-amd64 tarball in `~/workspace/tools/ollama`,
  serving on `127.0.0.1:11435` (11434 may hold a mock from GUI validation),
  models in `~/workspace/tools/ollama-models`.
- Models pulled: `qwen3:0.6b` (522 MB) and `qwen3:1.7b` (1.4 GB, the
  resident/frontdesk tag). Direct inference smoke: qwen3:0.6b answered
  "OK" in 4.3 s cold; a one-tool weather prompt returned empty content
  with no tool call (0.6b tool calling is weak).

## How to run

```sh
# Ollama serving with the model pulled, app packaged:
npm run build && npm run dist:linux
ZEN_CPU_MODEL=qwen3:1.7b npm run test:cpu-model
```

`scripts/cpu-model-validation.mjs` launches the packaged app under Xvfb,
drives the GUI over CDP, and runs real-model scenarios: wizard with an
installed small model, direct chat, weather (background data), NVIDIA
6-month stock chart, disk/RAM diagram, continuation "yes", demo
one-by-one, self-tool creation attempt (shopping optional via
`ZEN_CPU_SHOPPING=1`). Report JSON at `/tmp/zen-cpu-model-report.json`,
screenshots in `/tmp/zen-cpu-shots`.

## Findings (record -> fix -> retest)

| # | Problem (real model only) | Fix | Retest |
|---|---------------------------|-----|--------|
| 1 | Small models (qwen3:0.6b, qwen2.5:0.5b/1.5b) absent from acceptable/fallback model lists; a CPU-only PC with only a small model installed was treated as having no usable model. | Added to self-check acceptable list, planner/chat/validator/doc fallback lists, context known list. Wizard already prefers any installed model. | Wizard reached Done with qwen3:1.7b/0.6b installed, no forced download. |
| 2 | Planner timeout 90 s: CPU prompt eval alone (~3,600-token planner prompt at ~21 tok/s on qwen3:1.7b) exceeds it; first direct chat ended "Error: The operation was aborted due to timeout". | Planner/photo/validator timeout 90 s -> 300 s, skill selection 60 s -> 180 s (local model, generous budgets). | Direct chat no longer aborts on timeout; see #3. |
| 3 | Direct chat "Reply with exactly: OK" ended in canned gate failure "No tool succeeded" — the small planner labeled plain chat as an action and the zero-tool gate replaced the model's answer. | `zeroToolAnswerStands` now lets a declarative answer stand unless it claims a completed external action or substantive effects (search/navigate/launch/open/submit/click/window) are pending. | Unit tests in preview.test.mjs; Unit retest pass; GUI direct-chat retest still timed out at 600 s under CPU contention (#4), so gate fix is unit-verified, not yet GUI-verified. |
| 4 | Speed: each model call re-evaluates a ~3,600-token prompt with almost no prefix-cache reuse (cached 3 tokens), ~130 s/call on this shared CPU; multi-call turns take many minutes and weather timed out at 300 s in run 1. | Prompt slimming + stable prefix (branch `feature/prompt-slimming`, base develop `888178b`): planner intent system 5,225 -> 3,388 chars (~1,307 -> ~847 est. tokens), planner call payload ~1,601 -> ~1,136 est. tokens; frontdesk total 9,468 -> 6,725 chars (~2,367 -> ~1,682 est. tokens) with a byte-stable static head and variable data appended after it; lazy tool catalog drops the all-tool-names enum, delegation drops per-specialist tool lists, search-match descriptions truncate (90-tool catalog ~1,770 -> ~712 est. tokens/step); reminders/MCP note/personal context moved after the static head so corrections no longer invalidate the prefix. Budgets pinned by `test/unit/prompt-budget.test.mjs`. Owner's RTX 3060 + qwen3.5:9b is far faster; do not extrapolate VM timings to it. | Focused unit 102/102 (prompt-budget + planner/agent/capability/specialist/shopping/shadow/persistence/demo); packaged GUI validation 24/25 (mock model; the 1 failure is the pre-existing create-agent GUI flow from the integration checkpoint). Real CPU-model timing retest still pending a clean VM run. |
| 5 | Sidebar label shows qwen3:14b while a small model actually answers (known cosmetic issue #4 in GUI-VALIDATION.md, reproduced with real model). | Not fixed here. | — |

## Honest limits

- qwen3:0.6b/1.7b are far weaker than qwen3.5:9b: planner JSON, tool
  selection and self-tool authoring failures at this size do not prove
  failure at 9b, and passes here are strong evidence only for host-side
  behavior (gates, timeouts, routing, rendering).
- VM CPU is shared with other lanes (1.5 cores); timings are worst-case.
- Full scenario suite (weather/stock/disk/demo/self-tool) still needs a
  clean end-to-end pass now that prompt size/caching (#4) is addressed, or when the
  VM is less contended; runs so far: wizard + launch + composer PASS,
  direct chat FAIL (#2/#3, fixes above; retest TIMEOUT #4), weather TIMEOUT (#4).
