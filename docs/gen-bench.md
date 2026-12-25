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
