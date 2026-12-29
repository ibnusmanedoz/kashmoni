# bench results — harness on deepseek/deepseek-v4.1-flash-1214 (2026-12-29)

10 seeded tasks, single model, live OpenRouter, `compactAt` 30000 unless noted. Every arm: **10/10 pass**.
Raw data in `bench/results/*.json`; re-run any arm with `node bench/run.mjs --label <name> [flags]`.

| arm | runs | pass | steps | tool calls | prompt tok | cost/run | sec |
|---|---|---|---|---|---|---|---|
| baseline (no change, default provider routing) | 3 | 30/30 | 50.7 | 53.0 | 310.8k | $0.0072 | 116 |
| #1 syntax check after write + #2 duplicate-call skip | 4 | 40/40 | 49.0 | 51.2 | 294.2k | $0.0069 | 98 |
| #6 `--providerOrder "Baidu,Ornn,PrimaLabs,ModelRun,DekaLLM"` | 2 | 20/20 | 50.5 | 55.5 | 311.4k | **$0.0012** | 137 |
| #6b `--providerSort price` | 1 | 10/10 | 45.0 | 41.0 | 265.8k | $0.0027 | 114 |
| #5 `--compactAt 60000` | 1 | 10/10 | 47.0 | 48.0 | 411.9k | $0.0048 | 133 |

## What the numbers say

- **Run-to-run noise is small on steps** (baseline 51/51/50) but large on cost (default routing picked 11
  different providers: $0.0060–$0.0090 for the same work). So step counts are trustworthy; single-run cost
  comparisons are not.
- **#1 and #2 never fired** in 4 runs (0 syntax failures, 0 duplicate calls — grep result files). They are
  neutral in this suite (49.0 vs 50.7 steps, within or just outside noise) and only matter as safety nets
  in real work where the model loops or writes broken code. Keep or drop on judgement, not on data.
- **#6 is the real win.** OpenRouter prices for this model range from Baidu $0.015/$0.060 per 1M
  (cache $0.0003) to ~$0.30+ out. `provider.sort = "price"` picks the cheapest available provider with no
  hardcoded names and cut cost 2.7x; an explicit cheap-first order cut it 6x. Pass rate, steps and answers
  were unchanged; wall time was ~20% longer (~137s vs 116s).
  Caveat: cheap providers can be slower or briefly unavailable — `allow_fallbacks: true` is what keeps that safe.
- **#5 rejected**: `compactAt` 60000 saved nothing — prompt tokens rose 311k → 412k because the whole
  long chat is re-sent uncompacted. Keep 30000.
- **#3 (extra verify step) and #4 (checklist surviving compaction) not run**: pass rate is already 10/10
  with no regression to fix, and #3 necessarily adds a step per task. No data would justify them here.

## Code under test (uncommitted at time of writing)

- `pc/extension/js/tools.js`: `syntaxCheck(ctx, filePath)` + `SYNTAX_CHECKS`; called at the end of
  `write_file` / `edit_file` so a parse error comes back in the tool result.
- `pc/extension/js/agent.js`: `settings.providerOrder` / `settings.providerSort` → `body.provider` in
  `callModel`; `READ_ONLY_CALLS` / `doneCalls` duplicate guard in `runAgent`.
- `bench/run.mjs`: new flags `--providerOrder` and `--providerSort`.
