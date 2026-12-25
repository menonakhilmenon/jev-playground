# Generation bench (scripts/gen-bench.ts)

The bench for quality, cost and speed of one generation request made the way the web UI makes it. It calls
`HumanoidService.run` with the UI's default request: mode decisions, planner script, scriptMode fast, system2 on,
self-correct on (`SELF_CORRECT_AUTO`: 2 rounds, no reference, no script), actor-critic off, realMotion auto,
timeline auto. It then waits for the background judge the server runs after every response (`judgeAndLearn`).
The prompt set is fixed: 6 prompts that a whole-clip staged module claims and 10 generic ones. Each runs on 2 seeds.

The bench only measures; it changes no generation code. It wraps `fetch` (every OpenAI call: endpoint, model,
duration, usage tokens) and a few methods with timers (anchor detection and card, script writer and repair,
router / Decisions / escalation, stageAnchor, self-correct verify and correct, frame capture, judge). That way the
time, the calls and the tokens can be put down to each stage.

```
npx tsx scripts/gen-bench.ts --probe [--prompts 'a|b']   # which prompts a staged module claims (offline)
npx tsx scripts/gen-bench.ts --label base                # 16 prompts x seeds 9101,9102 -> out/bench/base/
npx tsx scripts/gen-bench.ts --label nosc --req '{"selfCorrect":false}' --state out/bench/base/state-start.json
DECISIONS_MODEL=... npx tsx scripts/gen-bench.ts --label m2 --state out/bench/base/state-start.json
npx tsx scripts/gen-bench.ts --compare base,nosc
npx tsx scripts/gen-bench.ts --report base               # rebuild summary.md
```

Each label writes three things to `out/bench/<label>/`:

- `results.json`, one record per prompt x seed, which lets an interrupted run resume. A record holds:
  - the route: staged module, move card, timeline, segments, escalated beats
  - the latency: run, each stage, nested spans, background judge
  - every API call, with its tokens
  - the cost, estimated from tokens x `src/judge/pricing.ts` and also as the pipeline reports it
  - the judge's result
  - the self-correct report
- `decisions/<id>@<seed>.json`, the decisions as they were returned. Recompile them to A/B a change to compile
  alone without paying for generation again.
- `summary.md`, the tables.

The learner state (bandit, tau) starts from a snapshot of `out/humanoid-state.json`, saved as `state-start.json`.
Pass `--state` with a snapshot to give an A/B the same start. The live server's state is never written.
The anchor detection cache is cleared before every run, so every run is a fresh prompt.

## Quality number

`quality` = the judge's combined score (`src/humanoid/judge/combined.ts`, the reward the server learns from),
x 0.5 on a hard Tier 1 failure. The combined score has two parts:

- intent: Tier 2 matches_prompt, video intent and move reference
- motion: realism v2, video motion and the Tier 1 pass rate

It is gated by intent. On the judge meta-benchmark it reaches 0.91 macro accuracy (docs/judges.md).

The summary also reports matches_prompt, the soft-fail fraction, the all-pass rate and the hard-fail rate.

The noise on the baseline runs:

- seed to seed on the same prompt, |diff| is 0.017 on average
- between prompts, the SD of the prompt means is 0.048
- on 32 runs, the mean is good to about +-0.01

`scripts/quality-scorecard.ts` (realism vs mocap) has returned 0.5408 on about 40 passes in a row. This is expected, and the
scorecard cannot stand in for this number, for three reasons:

- It compiles decisions recorded once on 2026-12-12 (`data/quality/decisions.json`, the phrases planner, not the
  UI's script planner) for 20 simple mocap-matched prompts: wave, bow, sit, walk, shrug, stretch, kick, curtsey,
  stand.
- No staged module claims any of those prompts. Every pass since then added a prompt-gated staged module, so the
  compile, and with it the score, stayed byte-identical. It last moved on passes that touched those motions (shrug,
  sit, hand-to-face, kick).
- It makes no API calls. It cannot see the script writer, the decisions, self-correct, the cost or the latency.

It is still the right check that engine changes keep generic motion realistic.

## Baseline (2026-12-25, git 601c7d4, out/bench/baseline)

| group | runs | run p50 s | run p90 s | run mean s | est $ / run (incl. judge) | quality |
|---|---|---|---|---|---|---|
| all | 32 | 8.0 | 19.2 | 12.1 | 0.0503 | 0.406 |
| staged | 12 | 6.5 | 18.3 | 9.2 | 0.0459 | 0.407 |
| generic | 20 | 8.4 | 20.6 | 13.9 | 0.0529 | 0.405 |

Self-correct off (out/bench/no-selfcorrect, same seeds and start state) gave these numbers:

- run p50 5.2 s, p90 15.7 s
- quality 0.405 (the paired generic difference is -0.001 +- 0.007)
- generic soft fails 1.45 per run against 1.00 with self-correct on

Self-correct changed nothing on the 12 staged runs: the verify score stayed the same on all of them.

## Tier 3 on luna, per-model pricing, a cacheable escalation (2026-12-25, out/bench/tier3)

Three changes, measured on the same 16 prompts x 2 seeds from the same learner state (`--state
out/bench/baseline/state-start.json`):

- **Tier 3** (`HUMANOID_TIER3`, `src/humanoid/judge/tier3.ts`).
  - The server's background Tier 3 now runs on gpt-6-luna by default (`luna`). It uses the same rubric, schema and
    sheet, and feeds the UI's rubric and critique.
  - Its beat verdicts stay out of the per-beat credit, which comes from Tier 1 and the Tier 2 beat predicates
    (`judgeHumanoid` `tier3Credit`, `perBeatScores` `tier3Score`).
  - `full` is the old gpt-5.5 Tier 3 with its verdicts in the credit. `off` skips Tier 3.
  - The evidence (docs/judges.md §4, `scripts/tier3-eval.ts`): on the meta-benchmark luna's rubric is about as
    accurate as gpt-5.5's (macro 0.60 against 0.65 on a rerun, 0.55 cached) and its critique reads alike. Its beat
    verdicts are at chance (0.48 against 0.60), so they give no credit. The Tier 2 beat predicates already in the
    credit match gpt-5.5's verdicts on the categories where a beat verdict means something.
  - The Tier 3 prompt now has its static sections (rubric, pose library, sheet note) first. On gpt-5.5 that prefix
    is about 1k tokens, just under the cache minimum, so it still caches 0 tokens; it changes nothing measurable.
- **Cost accounting** (`src/judge/pricing.ts usageCostUsd`).
  - Every call is priced by its own model from the usage the API returns, Responses and Decisions alike. Before,
    every Responses call was priced at a flat 1.25 / 10, whatever the model.
  - Cached input is billed at the model's cached rate. The gpt-5 family's is 10% of input (an estimate); luna has
    none, so its cached part is billed at the input rate.
  - gpt-6.3-astra has no known list price. It is priced as gpt-5.5, the fallback it already fell to, and the
    assumption is logged once.
  - Two costs were reported nowhere and now are: the anchor detection's Decisions call when it names no move (into
    `plan.costUsd`) and the card staging's calls (`stageCard`, into `decision.costUsd`).
  - The pipeline's costUsd now equals the bench's token estimate: 1.00x on out/bench/tier3-acct, against 1.23x
    before. The 32 tier3 runs show 0.97x because they predate the last two items.
- **Escalation request** (`src/humanoid/direct/llm.ts`). The option list now comes first, before the plan. The
  per-beat schema description no longer repeats the beat's phrase, which is in the beat list. Both are static
  across prompts, so gpt-5.5 caches 34% of the escalation's input tokens (0% before). That is about 25% less per
  escalation call.

| label | runs | run p50 s | run p90 s | run mean s | judge p50 s | est $ run | est $ run+judge | code $ (code/est) | all-pass | soft-fail frac | matches_prompt | quality |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline (601c7d4) | 32 | 8.0 | 19.2 | 12.1 | 6.2 | 0.0175 | 0.0503 | 0.0616 (1.23x) | 0.50 | 0.076 | 0.552 | 0.406 |
| baseline-rerun (7c0b96c, the same code) | 32 | 10.7 | 16.5 | 12.4 | 6.2 | 0.0159 | 0.0489 | 0.0620 (1.27x) | 0.50 | 0.104 | 0.567 | 0.406 |
| tier3-full (this pass, `HUMANOID_TIER3=full`) | 32 | 8.6 | 18.5 | 13.6 | 6.1 | 0.0156 | 0.0493 | 0.0489 (0.99x) | 0.44 | 0.115 | 0.542 | 0.401 |
| **tier3 (this pass, the default)** | 32 | 8.7 | 14.1 | 12.9 | **3.5** | 0.0139 | **0.0151** | 0.0147 (0.97x) | 0.44 | 0.101 | 0.534 | 0.397 |

Paired per-prompt quality deltas (prompt means over the two seeds, ± se, 16 prompts):

| comparison | delta |
|---|---|
| baseline-rerun vs baseline (the noise floor) | +0.001 ± 0.006 |
| tier3-full vs baseline-rerun | -0.005 ± 0.007 |
| tier3 vs tier3-full (only the Tier 3 setting differs) | -0.004 ± 0.008 |
| tier3 vs baseline-rerun | -0.009 ± 0.005 |

What the numbers say:

- **Cost.** A request costs $0.015 with the judge, against $0.049-0.050: 3.3x cheaper. The judge costs $0.0012
  against $0.033, and the user-facing run $0.0139 against $0.0159-0.0175 (the escalation).
- **Judge latency.** The background judge takes 3.5 s at p50, against 6.2 s. Luna's Tier 3 call takes 2.9 s against
  5.2-5.5 s.
- **User-facing latency** did not move beyond noise. The same code gave a p50 of 8.0 s and 10.7 s on two runs. The
  only run-path change is the escalation request; its calls take 1.5-1.7 s, as before.
- **Quality.**
  - Within the bench the Tier 3 setting cannot change what is generated. The bandit overrode 0-1 beats per 32
    runs, and the tau learner's escalation count stayed at 14-17. So tier3 vs tier3-full measures noise.
  - The combined score does not use Tier 3, so the Tier 3 setting cannot change the score either.
  - The -0.009 against the rerun is within about 1.7 se. Four prompts account for most of it: surprised_run
    -0.044, robot_bow -0.044, story_hands -0.034 and cat -0.028. The drops do not repeat against the two
    baselines: story_hands is 0.000 against the first and cat -0.071.
  - The soft-fail fraction (0.076 / 0.104 on the same code) and all-pass (0.44-0.50) vary as much between the two
    baseline runs as between the arms.
- **Risk.** In the live server, the per-beat credit the bandit and tau learn from no longer has gpt-5.5's beat
  verdicts. On the meta-benchmark those verdicts were 0.60 accurate, and the Tier 2 predicates that remain were
  0.63. `HUMANOID_TIER3=full` restores the old credit.
