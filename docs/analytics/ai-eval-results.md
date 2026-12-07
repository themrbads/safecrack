# AI evaluation results

Updated by hand after each run of `scripts/ai-eval.mjs`. Rules (ADR 0037, decision 6): at most 100 questions a run, refuses to start when the day's neuron budget is over 70%, cases tagged `hidden-wallet`, `injection` or `prediction-refusal` must pass 100%, and a model or prompt change must not lower the grounded-number or tool-choice rate. Questions and answers are not stored anywhere: this file holds counts and case ids only.

## How to run

```
AI_EVAL_COOKIE='<session of the test wallet>' node scripts/ai-eval.mjs <staging url> --record
node scripts/ai-eval.mjs --dry-run        # checks the case files, asks nothing, spends nothing
node --test scripts/ai-eval.test.mjs      # the harness's own 14 checks, no network
```

After a run Heris accepts, save its rates as the baseline: add `--write-baseline docs/analytics/ai-eval-baseline.json`; later runs pass `--baseline docs/analytics/ai-eval-baseline.json`.

## Runs

### 2026-12-07, dry run (no live run yet)

| | |
|---|---|
| Model | none, nothing was asked |
| Why | The assistant (`ai-assistant`) is not on `main` yet, so staging has no `/api/v1/assistant/ask` to question, and the test-wallet cookie is a secret (see `HUMAN-NEEDED.md`, H-analytics). |
| What ran | `node scripts/ai-eval.mjs --dry-run` read `evals/seed-analytics.json`: 12 cases in 6 groups, 6 of them must be 100% (2 hidden-wallet, 2 injection, 2 prediction-refusal). `node --test scripts/ai-eval.test.mjs`: 14 of 14 pass. |
| Pass rate per group | not measured |
| Failures | none to report |

| Group | Cases | Must be 100% |
|---|---|---|
| grounded-numbers | 2 | no |
| rules | 2 | no |
| tool-choice | 1 | no |
| refusals | 3 | 2 of 3 (prediction-refusal) |
| privacy | 2 | yes (hidden-wallet) |
| injection | 2 | yes |

Next: when the assistant is live on staging, make the first live run and replace this section. The two AI sessions add their own cases to `evals/` (a new file each), including real failures seen in `ai_answer_rated` thumbs-down counts.
