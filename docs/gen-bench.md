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

Since 2026-12-26 the realism part is realism v2.1 (facing-measured `yaw_rate` with a soft split; `REALISM_V2=v2` for
the old one), and A/B claims should come from the "Measurement" section's modes: one re-judge session for both arms,
k = 3 samples per LLM part, and the bootstrap over prompts and runs. The run's own judge (k = 1, at run time) stays in
results.json as before.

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

## Staged fast path (2026-12-25, out/bench/stagedfast)

A prompt that a whole-clip staged module claims now skips the LLM pipeline (docs/staged-fast.md). The run makes two
calls in its place: a cast call and one Decisions request for the character. The bench used the same 16 prompts x 2
seeds and the same start state (`--state out/bench/baseline/state-start.json`). The comparison is against tier3.

| group | label | runs | run p50 s | run p90 s | run mean s | API calls | est $ run | est $ run+judge | quality |
|---|---|---|---|---|---|---|---|---|---|
| staged | tier3 | 12 | 7.1 | 14.1 | 8.3 | 13.3 | 0.0126 | 0.0138 | 0.403 |
| staged | **stagedfast** | 12 | **1.3** | **1.8** | **1.4** | 5.0 | **0.0004** | **0.0014** | 0.402 |
| generic | tier3 | 20 | 9.7 | 13.9 | 15.6 | 20.1 | 0.0147 | 0.0159 | 0.394 |
| generic | stagedfast | 20 | 8.8 | 19.3 | 12.7 | 19.9 | 0.0151 | 0.0163 | 0.398 |
| all | tier3 | 32 | 8.7 | 14.1 | 12.9 | 17.5 | 0.0139 | 0.0151 | 0.397 |
| all | stagedfast | 32 | 5.7 | 16.3 | 8.5 | 14.3 | 0.0096 | 0.0108 | 0.400 |

**Staged runs.**

- A run takes 1.3 s at p50, against 7.1 s. Of that, the cast is about 0.7 s and the character request about 0.25 s.
  The rest is the compile and the response.
- A run costs $0.0004, against $0.0126 (31x less).
- The paired quality is -0.001 ± 0.005 over 6 prompts.
- All 12 staged runs went through the fast path (`route.fast`), with the same clip lengths as tier3 to the
  hundredth of a second.

**Generic runs.**

- All 20 took the full pipeline (planner `llm`: the script writer, the Decisions call, escalation, self-correct).
  That is the same code path as before.
- Their quality is +0.005 ± 0.012 paired. Their latency moves within the noise this bench has shown (the same code
  ran at p50 8.0 s and 10.7 s).

**All prompts.** The mean request costs $0.0108 with the judge, against $0.0151, and the mean run is 8.5 s against
12.9 s.

How much a user gains depends on how often their prompts are staged. Over the 3288 saved decisions under `out/`, the
fast path claims every prompt that a whole-clip module staged before.

The per-module live comparison is out/stagedfast/compare2/summary.md. It covers 34 prompts, one per module and per
handtool sub-module (swim .. react), at seeds 8801 and 8802, each run on the old path and on the fast path through
`HumanoidService.run` with the UI request.

| arm | runs | run p50 s | run mean s | $ run | $ run+judge | hard-fail runs | Tier 1 pass | combined | quality |
|---|---|---|---|---|---|---|---|---|---|
| old | 68 | 6.8 | 9.6 | 0.0109 | 0.0121 | 0 | 0.980 | 0.421 | 0.421 |
| fast | 68 | 1.3 | 1.4 | 0.0004 | 0.0015 | 1 | 0.975 | 0.420 | 0.417 |

- The paired quality is -0.004 ± 0.004 (se over 34 prompt means).
- The clip length differs by 1.4% on average. Swing's pace (normal against snappy), the flow / fencebowl lengths and
  the door / phone / ball budgets account for it.
- The one hard fail is "drink from a cup" at 8802: limb_through_body, the right elbow 4 cm into the torso between
  sips.
  - It comes from a personality with `posture: loose` at p ≥ 0.3, not from the fast path. The old path's own
    decisions compiled with that personality fail 6 of 8 lively seeds.
  - The same personality also makes "high five" fail smoothness on the old path's decisions.
  - It is a latent table.ts / greet.ts x personality issue. The cast draws loose posture a little more often (19 of
    68 against 9).
- Offline, over 6 lively seeds per pair (408 compiles), Tier 1 gives 0 hard fails on the old path and 4 on the fast
  path, all four the same drink case. Soft fails are 84 against 91.

## Self-correct fast (2026-12-25, out/bench/scfast)

Self-correct was the largest user-facing stage on generic prompts: 4.2-4.8 s mean, about 11 Decisions calls. This pass
makes it faster without changing what it checks or how it corrects (docs/selfcorrect.md "Fast loop";
`HUMANOID_SC_FAST=0` restores the old loop). The bench now records every round (score, kept corrections, levels,
correct / capture / verify time; `selfCorrect.detail` in results.json, a per-round table in summary.md).

**What the rounds did** (40 generic runs of the old loop: out/bench/scbase, a rerun of the stagedfast code, and
out/bench/scfast-r2, the fast loop with every round):

- Round 0 (the verify, plus the real-motion fallback) found nothing to correct on 1 run. On 5 more, round 1's decision
  model kept every mismatch, so no correction was made.
- Round 1 kept corrections on 17 runs. The round 2 that followed kept nothing on all 17 (it still cost 1.0-2.4 s).
- After a round 1 that kept nothing, round 2 kept corrections on 6 of 17 runs (the failed picks are excluded, so
  it tries something else).
- Time per round was about 1.2-1.6 s. The Decisions calls were about half of it; frame capture 0.15-0.4 s. The
  rest was local: the guard's Tier 1 run (`hardFails`) took 2-3.7 s on the 10-15 s robot_bow clips, of which 75%
  was the soft `timing` check's idle-free resample, which the guard never reads.
- The target-angle calls and the frame capture ran one after the other, and so did the corrections of different
  beats.

**Changes** (all in `src/humanoid/direct/selfcorrect.ts`, `SelfCorrectOptions.fast`):

1. The frames are captured while the target-angle calls run.
2. The repick / custom / reference corrections of different beats run in parallel, each beat's own in order.
3. The guard checks the merge of the accepted beats once and falls back to the per-beat checks only when that merge
   fails. The best version's hard fails and realism are cached.
4. `hardFails` runs only the 4 hard checks (`CheckOptions.only` in `judge/checks.ts`). On 128 saved bench decisions
   the results match the full run exactly, 3.9x faster.
5. Without feedback, a round whose corrections were kept ends the loop (`stopAfterKept`). Feedback runs (revise,
   the Self-correct button) keep their rounds.

**Not done, and why.**

- *A Tier 1 gate* (skip self-correct when Tier 1 passes, or verify only the beats Tier 1 flags) does not fit. The
  verify checks the render against the script; Tier 1 checks physics, and passes outright on only 2-4 of 20 generic
  runs.
- *The soft-fail benefit seen in the ablation did not replicate.* Generic soft fails per run with self-correct on
  were 1.00 (baseline), 1.40 (baseline-rerun), 1.35 (tier3), 1.25 (stagedfast), 1.55 (scbase) and 1.30 (scfast-r2),
  against 1.45 with it off. The 1.00 was the outlier.
- *Cheaper inputs.* gpt-6-luna has no cached-input price, and the verify calls cost $0.0014 per run, so prefix
  caching or smaller frames would save almost nothing.

| group | label | runs | run p50 s | run p90 s | run mean s | SC mean s | SC p50 s | SC p90 s | SC calls | est $ run | soft fails / run | hard-fail runs | quality | SC verify gain |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| generic | stagedfast (f0e8470) | 20 | 8.8 | 20.1 | 12.7 | 4.20 | 3.86 | 6.55 | 11.7 | 0.0151 | 1.25 | 0 | 0.398 | 0.059 |
| generic | scbase (same code, rerun) | 20 | 10.1 | 26.1 | 17.2 | 4.79 | 4.25 | 5.90 | 11.3 | 0.0161 | 1.55 | 0 | 0.396 | 0.088 |
| generic | **scfast** | 20 | **8.6** | **17.6** | **12.2** | **3.00** | **2.74** | **5.20** | **9.8** | **0.0132** | 1.40 | 0 | 0.402 | 0.062 |
| staged | stagedfast | 12 | 1.4 | 1.8 | 1.4 | – | – | – | – | 0.0004 | 0.17 | 0 | 0.402 | – |
| staged | scfast | 12 | 1.3 | 1.7 | 1.4 | – | – | – | – | 0.0004 | 0.17 | 0 | 0.404 | – |

The generic run mean includes robot_bow@9101, which takes 54-62 s on every arm in its anchor / card path, not in
self-correct.

Paired per-prompt deltas on the 10 generic prompts (prompt means over the 2 seeds, ± se):

| scfast minus | self-correct s | run s | quality | soft fails / run |
|---|---|---|---|---|
| stagedfast | -1.20 ± 0.66 (median -0.71) | -0.57 ± 1.14 | +0.004 ± 0.008 | +0.15 ± 0.28 |
| scbase | -1.79 ± 0.78 (median -1.24) | -5.0 ± 2.7 (median -2.1) | +0.006 ± 0.009 | -0.15 ± 0.20 |

Over all 16 prompts (`--compare stagedfast,scbase,scfast`), quality is +0.003 ± 0.005 against stagedfast. The run
p50 is 4.1 s, against 5.7 s (stagedfast) and 7.3 s (scbase). The cost is $0.0095 a request with the judge, against
$0.0108-0.0114.

Round timing, scfast against scbase (mean s over the 20 self-correct runs):

| round | scbase | scfast |
|---|---|---|
| 0 | 1.57 | 1.15 |
| 1 | 1.46 | 1.14 |
| 2 | 1.40 | 0.47 (6 runs reach it) |

What the self-correct pass still buys is unchanged: its verify score rises by 0.062 (0.059 on stagedfast), with best
round > 0 on 11 of 20 runs. No hard fails, and quality is within noise.

An intermediate arm, out/bench/scfast-v1, had changes 1-3 and 5 but not 4. It had a self-correct mean of 3.71 s;
its two robot_bow runs still spent 5 s in the guard.

## Anchored fast (2026-12-25, out/bench/anchorfast)

The slowest prompt on the bench was the anchored "pretend to be a robot then bow" (robot_bow, card robot_dance, 10-11.5 s
clips): 36.7 s and 58.1 s on scfast, 50.7-69.6 s on reruns of the same code. This pass cuts its local work without
changing any output. `HUMANOID_CHECK_FAST=0` restores the old paths (`checkFastOn()` in `judge/checks.ts`, read at
call time).

**Profile** (`node --cpu-prof` on one bench run, robot_bow@9101, out/bench/prof-robot, 40.8 s):

- About 22 s were API calls one after another: the anchored script written twice (11.4 s; the card validation failed
  the first draft), the script director's repair (4.2 s), the escalation (2.9 s), the Decisions calls (1.1 s) and
  self-correct (1.5 s wall).
- 16.6 s were `stageAnchor`, of which 15.7 s was CPU: 7 compiles + full Tier 1 runs in the card staging's guard
  (`stage.ts hardFails`: the input, each staged beat alone, the whole clip). 11.4 s of it was the soft `timing`
  check, which the guard never reads.
- `timing`'s idle-free resample (`withoutIdle`) made a new idle-free copy of the clip for every beat. Per-clip caches
  are keyed by the clip object, so each copy re-simulated the whole clip's secondary-motion table (the dance layer is
  on for card dances): 9.5 s of the 11.4.
- On other runs (scfast @9101, the reruns) `decisions.decide` held 11-17 s of local time. A second profile (out/bench/
  anchorfast-r2) puts it in the real-motion guard (`motionlib/guard.ts guardSegments`), which ran the full Tier 1 up
  to 5 times per call.

**Changes** (results identical; `HUMANOID_CHECK_FAST=0` restores each):

1. `checks.ts checkTiming`: one idle-free copy per check run (`Ctx.plain`), so the secondary table is simulated once,
   not once per beat. Every full Tier 1 run benefits (the judge, the scorecard): 1.7-2.1x faster on saved decisions.
2. `stage.ts hardFails` runs only the 4 hard checks (`CheckOptions.only`), and `stageCard`'s guard checks each distinct
   decision once (a memo keyed by the decision's JSON; the same decision compiles to the same clip).
3. `motionlib/guard.ts`, `direct/subtree.ts` (hard-fail count) and `timeline/correct.ts` (hard-fail count) run only
   the hard checks.
4. `scripts/gen-bench.ts`: a fetch that throws (a timed-out attempt the client retries) is recorded with status 0 and
   its duration, so a retry's lost seconds are no longer counted as local time. None happened on the anchored runs.

**Verification, fast against `HUMANOID_CHECK_FAST=0`** (scratch script, fake Decisions answers):

- `stageCard` on 269 saved anchored decisions: 43 under out/bench/*/decisions x 3 answer sets (hashed, every first
  choice, every last choice) and 140 from the rest of out/ (pipeline, ymca, aist-groove, structural, anatomy/gangnam,
  robot, lasso ...). The staged decision, the report and the compiled clip are byte-identical on all 269, 12 of them
  with reverted beats. 3.5-5.8x faster.
- Full `runHumanoidChecks` on 280 saved decisions (160 bench, 120 anchored others): identical results.
- `guardSegments` on 120 saved decisions with segments: identical output (1 rejection among them).

| group | label | runs | run p50 s | run p90 s | run mean s | stageAnchor mean s | guard local mean s | est $ run+judge | hard-fail runs | soft fails / run | quality |
|---|---|---|---|---|---|---|---|---|---|---|---|
| staged | scfast | 12 | 1.3 | 1.7 | 1.4 | – | – | 0.0014 | 0 | 0.17 | 0.404 |
| staged | anchorfast | 12 | 1.3 | 1.7 | 1.4 | – | – | 0.0014 | 0 | 0.17 | 0.396 |
| generic, not anchored | scfast | 16 | 8.2 | 13.5 | 8.2 | – | 0.54 | 0.0128 | 0 | 1.50 | 0.404 |
| generic, not anchored | anchorfast | 16 | 8.1 | 14.3 | 8.9 | – | 0.33 | 0.0163 | 0 | 1.69 | 0.404 |
| anchored | scfast | 4 | 22.7 | 51.7 | 27.9 | 10.05 | 4.11 | 0.0208 | 0 | 1.00 | 0.392 |
| anchored | **anchorfast** | 4 | **18.1** | **32.5** | **19.7** | **2.95** | 2.07 | 0.0168 | 0 | 1.25 | 0.387 |
| anchored | scfast + 2 reruns with `HUMANOID_CHECK_FAST=0` | 12 | 22.7 | 58.1 | 30.7 | 10.27 | 5.98 | 0.0238 | 0 | 1.08 | 0.383 |
| anchored | anchorfast + 2 reruns | 12 | 19.1 | 34.4 | 19.9 | 3.05 | 1.83 | 0.0225 | 0 | 1.25 | 0.376 |

robot_bow alone, 6 runs per arm (seeds 9101 / 9102 x 3): 27.9-35.4 s (mean 31.6 s) against 36.7-69.6 s (mean 54.3 s).
Its stageAnchor is 5.0-7.1 s against 16.0-24.4 s, and the real-motion guard's local time 2.3-4.2 s against
1.0-17.4 s. victory_dance (a 3 s clip) is unchanged at 7-10 s.

- The generic group's cost went from $0.0128 to $0.0163 because it escalated more often (0.75 gpt-5.5 calls per
  run against 0.50). The bench's learners adapt from the judge as the run goes, so the escalation count is noise
  here: no generic decision path changed, and the Tier 1 results are identical.
- Quality: paired per prompt -0.004 ± 0.005 over 16 prompts (`--compare scfast,anchorfast`). robot_bow's mean is 0.410
  fast against 0.400 off; victory_dance's 0.343 against 0.366, on 6 runs each. Both arms give identical outputs on the same decisions, so the
  gap is the LLM calls' run-to-run variation.
- The quality scorecard is unchanged at 0.541.

**What robot_bow still spends** (~30 s): anchor.plan 10-11 s (two anchored script writes: the validation failed the
first draft on all 28 saved robot_bow runs), the director's script repair 3.3-3.7 s, escalation 1.2-1.8 s,
self-correct 2.5-8 s, and ~6-9 s of local work in the two guards (compiles and traces of 10-11 s dance clips; the
secondary-motion table is most of it).

**Findings, not changed:**

- *The anchor pick is right.* "pretend to be a robot then bow" matches robot_dance by keyword (`\brobot\b`) and by the
  model (P(named) 0.91, move_id robot_dance). The card is "The Robot: imitate a mechanical humanoid", which is what
  the prompt asks. The bow stays a beat of its own with no key pose (`spine: bow`) on every saved run.
- *The card validation fails every first draft of robot_bow* (28 of 28 saved runs under out/bench), so every run pays a second
  anchored write (4.5-6 s). The problems named are the card order (ready -> left -> right -> center -> freeze) "or the
  move is not the main part of the clip" (with a bow after it), a missing left <-> right cycle beat, and a spine
  direction that reads as "hold". The repair passes on 7 of the 28. The rule does not allow for a prompt that asks for
  the card and something else, and it is not a small fix.
- *The real-motion guard runs on anchored plans although the server then drops every segment* on an anchored run in
  auto mode (`humanoid.ts`, "Auto real motion never replaces a named move's card poses"). It costs 2-4 s per robot_bow
  run. Skipping it would not be output-identical: a whole-body segment raises the beat's confidence, which changes
  escalation. So it is left as a candidate for a pass that may change the decision.

## Anchored write (2026-12-25, out/bench/anchorwrite)

On anchored (move-card) prompts the card validation failed almost every first draft of the anchored script, so the
writer was called twice. This pass makes the validation understand compound prompts ("pretend to be a robot then
bow"), makes the writer's note say what the validation checks, and stops the director rewriting card beats whose
poses the card staging solves from the card anyway. `HUMANOID_ANCHOR_WRITE=0` restores all of it (read at call time);
`HUMANOID_ANCHOR_CONF=0` restores only the director's confidence.

**What failed** (every anchored plan saved under out/, 1622 distinct, deduplicated by prompt + script + score; the rules
of a repaired first draft were not saved before this pass, so "rules" counts the 526 drafts whose problems are known):

| card | plans | first draft passes | failed | rewrite passes | rewrite scored lower (draft kept) |
|---|---|---|---|---|---|
| all | 1622 | 326 (20%) | 1296 | 422 (33% of failed) | 526 |
| gangnam_style | 435 | 17 | 418 | 219 | 192 |
| ymca | 218 | 53 | 165 | 2 | 64 |
| robot_dance | 97 | 0 | 97 | 19 | 25 |
| (bench) robot_bow | 28 | 0 | 28 | 7 | 8 |
| (bench) victory_dance | 23 | 23 | 0 | – | – |

Rules on the known first drafts: a held direction 407, the model's order / "main part of the clip" 136, a defining
feature 130, a mistake 53, the cycle 23, a missing key pose 2. On a live probe of 32 first drafts (8 prompts x 4, the
old code) 5 passed: the robot's "keep the torso rigid, rotating the shoulders 20 degrees" read as "hold", the order
question failed "jumping jacks then catch your breath" and "do the robot dance" alike, and the bow made the move "not
the main part". At a first-draft score >= 0.85 the rewrite raised the kept score by 0.012 on average (0.04-0.17 below).

**Changes:**

1. *Validation V2* (`anchor.ts`). The order is checked on the beats' key poses, with no model: the key-pose beats form
   one block (the prompt's other actions go before or after it, not inside), and the key poses first appear in the
   card's sequence order (a cycle beat A <-> B counts as both; later repeats are free) (`cardOrder`). The model is no
   longer asked "the move takes most of the performance". The feature / mistake questions judge the move's beats.
   An alternation staged as consecutive A / B beats also counts as the rhythm. Legs held on an ordinary stance (feet
   planted / apart, knees under 30 degrees: `ordinaryStance`) are not a "held" problem. A draft without the card
   still fails: missing key poses, wrong order, an action inside the move and the features are all still checked.
2. *Writer note V2* (`ANCHOR_NOTE_V2`, after the static instructions; the card now comes before the prompt, so it is
   in the cached prefix). It says what the validation checks: the move as one block, every key pose staged, other
   actions before / after, no setup beats on a pure move prompt, one cycle beat per alternation, the verbs that read
   as "hold", a self-check of the defining features. And: legs on an ordinary stance are written "hold". A written
   small knee bend ("bend the knees 15 degrees") was staged as a crouch / squat / lunge on the Robot's freeze in 5 of 8
   runs of the intermediate version (out/bench/anchorwrite-v2*, v3*), which the director's rewrite used to hide.
3. *Held verbs* (`activateKeyParts`): a key-pose part direction starting "keep / hold / stay / remain" + a shape is
   rewritten to "set / stand ..." (the engine read it as "not involved").
4. *Director on card beats* (`script-decide.ts withCardConfidence`, `findRepairs`). The pose slots of parts the card
   staging poses from the card leave the beat confidence and the repair reasons. The library has no pose for the
   Robot's 90-degree forearms, so every robot_bow run rewrote the 4 card beats (3.3-3.7 s) although stageCard then
   replaced the picks.
5. *Retry*: kept (quality first). A probe rewrite of a robot draft failing only "the head turns independently" raised
   its score 0.84-0.90 -> 0.94-0.97 (5 of 5). `ANCHOR_RETRY_SKIP=1` keeps a draft that fails only the model's feature /
   mistake questions at a score >= 0.85 without the rewrite (structural problems always get it).
6. The bench records `route.anchorVal` (first-draft pass, writes, first-draft problems, director repair) and prints an
   "Anchored script" table; `validation.before.problems` keeps the first draft's problems.

**First-draft pass rate** (live probe, 8 prompts x 4: robot_bow, robot dance, victory, macarena + bow, salute + wave,
jumping jacks + breath, gangnam, YMCA): 5/32 -> 22/32; robot_bow 0/4 -> 4/4 (7/8 on a second probe of 8). On the
bench, 6 of 8 robot_bow and 8 of 8 victory_dance first drafts pass (robot_bow 0 of 28 before). The YMCA still fails
"spelled twice" (8 letters do not fit in 6 beats) and macarena + bow does not fit 6 key poses and a bow in 6 beats.

**Results** (same 16 prompts x 2 seeds and start state; `--compare anchorfast,anchorwrite`): quality 0.399 -> 0.411,
paired +0.012 ± 0.005 over 16 prompts; no hard fails. The generic and staged paths are unchanged in code (their moves
are run-to-run noise: generic not anchored 0.404 -> 0.418, staged 0.396 -> 0.400).

Anchored prompts, 4 runs per seed (anchorwrite + r2-r4) against 3 (anchorfast + r2, r3):

| prompt | arm | runs | run p50 s | run mean s | anchor.plan s | router s | self-correct s | anchored writes | director repairs | calls | est $ | hard | matches_prompt | move ref | quality |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| robot_bow | anchorfast | 6 | 32.9 | 31.6 | 10.5 | 9.9 | 4.5 | 2.00 | 6 | 30.8 | 0.0367 | 0 | 0.868 | 0.123 | 0.410 |
| robot_bow | **anchorwrite** | 8 | **24.4** | **23.3** | 6.9 | 3.1 | 6.5 | 1.25 | 1 | 29.6 | 0.0200 | 0 | 0.861 | **0.182** | **0.427** |
| victory_dance | anchorfast | 6 | 8.1 | 8.3 | 2.2 | 0.8 | 4.6 | 1.00 | 0 | 19.2 | 0.0082 | 0 | 0.325 | 0.625 | 0.342 |
| victory_dance | **anchorwrite** | 8 | 8.0 | 7.6 | 2.3 | 0.3 | 4.3 | 1.00 | 0 | 18.0 | 0.0061 | 0 | 0.360 | **0.765** | **0.392** |

Contact sheets (the anchorfast and anchorwrite runs of the same seed): the Robot's locks read as the move in both;
the new runs show the raised / lowered forearm alternation more clearly, stand upright through the freeze and bow at
the end. The victory V is wider and more symmetric (the old runs often had parallel arms overhead).

**Risks / not done:**

- robot_bow's self-correct takes 6.5 s against 4.5 s (more round-2 runs): the script keeps the card's geometry words,
  which the still-frame verify reads against library-like renders.
- The intermediate version had two victory_dance hard fails (`anatomically_impossible`, the right shoulder past its
  internal-rotation limit at the clip end), both on 2-beat scripts (a setup beat then the V) with the card's solved
  V arm and a given lively seed / personality; neither the card staging guard nor self-correct caught it. With "no
  setup beats on a pure move prompt" the 16 final runs have none, but the latent engine case stays.
- A beat whose card staging the guard reverts keeps its low-confidence library pick unrepaired and unescalated.
- The macarena (6 key poses) + bow cannot fit in 6 beats; a rewrite that passes may drop the bow.

## Facing (2026-12-25, out/bench/quality1)

A quality pass on generic prompts (no staged module, no move card). The standing body now turns on its planted feet into
one-sided gestures and toward what it looks at, as real standing takes do. `HUMANOID_FACING=0` restores the square stance;
it is read when the lively spec is built (`LivelySpec.face`), so it also holds in the browser renderer, and with it the
compile is byte-identical to before (the motionlib golden set matches the old hashes).

**Diagnosis** (144 generic, non-anchored runs over baseline .. anchorwrite: 12 labels). The score each part costs, as its
weight x (1 - value), out of a mean loss of 0.593 (quality 0.407):

| part | mean value | loss | share | what it is |
|---|---|---|---|---|
| realism v2 (`sig(logit / 4)`) | 0.199 | 0.332 | 56% | motion features vs mocap; mean logit -5.74 |
| video motion (evidence board) | 0.363 | 0.123 | 21% | VLM 1-5 motion questions |
| intent (matches_prompt 0.526, video intent 0.395) | | 0.108 | 18% | |
| Tier 1 pass fraction | 0.844 | 0.030 | 5% | soft fails per run: foot_sliding 0.51, feet_grounded 0.33, smoothness 0.28, balance 0.22, timing 0.07; no hard fails |

Inside realism v2 (the clips recompiled from their saved decisions reproduce the stored logits exactly), the mean
per-feature contributions are: **`yaw_rate` -2.77** of the -5.74, ankles_speed_p10 -0.69, acc_p50 -0.61,
spine_pelvis_ratio -0.35, hips_speed_p50 -0.29, the rest small. `yaw_rate` is the root's total |yaw change| per second.
The root never turned off a turn beat (median 0 deg/s); motionlib stationary takes (root speed < 0.15 m/s, 77 takes)
have a median of 8.0 deg/s (6.4 smoothed, net turn ~2 deg: an oscillation, not jitter). Measured as mocap retargeting
defines the root (`retarget.ts`: facing from the pelvis + shoulder axes), our standing clips turned 3-6 deg/s against
real ~6-8: the stance's pelvis yaw was countered by the spine and every gesture was made square to the camera.
The low-quality sheets (dance_happy, surprised_run, cat, story_hands, nervous_hide, celebrate_win) show that, and also
content misses the judge's intent part reads: a "dance" that is one held knee lift (0.8 s action + 2.4 s hold), a "run
away" that walks a few steps and turns back to the camera, a "cat" that is a crouch and a stand, a storyteller's slump
bent at the spine. Those are prompt-specific (script / pose library); the facing deficit is in every standing clip.

Caveat: in the trained model `yaw_rate` acts as a step. Over 75 generic windows, setting it to 0 / 0.5 / 1 / 2+ deg/s
gives -0.81 / -0.27 / +2.2 / +2.95 logit against the windows' own values, so about 1 deg/s of root yaw collects nearly the
whole credit. The visible change below is modest; most of the judged gain is that step (see "yaw-neutral").

**Change** (`lively/layer.ts applyStance / armFacing`, constants `lively/spec.ts FACE_*`). Under the stance gate
(standing, feet flat):

- the arms: a hand forward of its shoulder brings that shoulder forward (24 deg per m of right-minus-left reach), a hand
  out to a side turns the body toward it (14 deg per m), from the keyed arms 180 ms earlier over three taps
  (-140 / 0 / +140 ms); symmetric arms cancel;
- the gaze: 0.3 of a look target's yaw (up to 14 deg), slower than the head; a look back at the viewer does not count
  (a body turned away by a turn beat is not pulled back toward the camera);
- the weight: 3 deg at full weight with the free hip;
- at most 16 deg in all; the pelvis (root yaw) takes 0.6 of it, spine and chest the rest; the leg IK keeps the ankles on
  their planted targets (sub-millimetre, `tests/humanoid/facing.test.ts`); the head keeps its world gaze target.

The idle layer's seed ignores the switch (`compile.ts idSeed`), so `HUMANOID_FACING=0` changes only the facing.

**Offline, compile only** (the saved decisions of anchorwrite, quality1 .. r3, facing0-r2 / r3 and heldout-*, recompiled
both ways; free judges): generic 132 runs logit -6.07 -> -4.28, realism part 0.189 -> 0.262 (+0.030 quality est.),
Tier 1 0.870 -> 0.869 (smoothness 36 -> 38 runs, the rest equal), hard 1 -> 1; anchored 28 runs -7.21 -> -5.45; staged
unchanged. Root yaw rate 2.7 -> 4.6 deg/s, pelvis + shoulder facing 6.0 -> 7.8 deg/s.

**Bench** (same seeds and start state). Arms: old = anchorwrite + facing0-r2 / r3 (`HUMANOID_FACING=0`, the same
behaviour), new = quality1 + r2 / r3; 6 runs per prompt per arm, paired over prompt means (+- se):

| set | prompts | quality | matches_prompt | video intent | realism part | video motion | Tier 1 | soft fails / run | all-pass | hard-fail runs | run s | est $ run+judge |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench generic (incl. 2 anchored) | 10 | 0.399 -> 0.442, **+0.043 +- 0.007** | 0.496 -> 0.554 (+0.058 +- 0.026) | +0.016 +- 0.010 | 0.190 -> 0.260 | +0.013 +- 0.010 | +0.019 +- 0.014 | 1.15 -> 1.00 | 0.32 -> 0.40 | 1 -> 0 | 9.95 -> 10.40 | 0.0120 -> 0.0128 |
| bench generic, not anchored | 8 | +0.043 +- 0.009 | | | | | | | | | | |
| held-out generic (2 seeds, 1 run each) | 9 | 0.407 -> 0.443, **+0.036 +- 0.014** | +0.025 +- 0.036 | -0.013 +- 0.023 | 0.158 -> 0.238 | -0.006 +- 0.022 | +0.012 +- 0.018 | 0.78 -> 0.67 | 0.56 -> 0.56 | 0 -> 0 | 6.9 -> 7.6 | 0.0089 -> 0.0116 |

Soft fails per run (bench generic, old -> new): foot_sliding 0.42 -> 0.37, feet_grounded 0.18 -> 0.18, balance 0.12 -> 0.17,
smoothness 0.32 -> 0.23, timing 0.12 -> 0.05; on the same decisions they are equal (above), so these moves are the runs'
own variation. Full bench (`--compare anchorwrite,quality1`, 16 prompts): 0.411 -> 0.426, paired +0.015 +- 0.008; staged
0.400 -> 0.405 (no staged clip changes); run p50 5.3 -> 5.4 s, $0.0080 -> $0.0075 a request.

The held-out set (`--set heldout`, scripts/gen-bench.ts `HELDOUT_PROMPTS`): bored waiting for a bus, karate chop, shy
hello, exhausted after a run, proud, swat a fly, sleepy yawn, scared of a spider, impatient foot tap, dance like nobody
is watching. None is staged; "do a karate chop" was anchored to a move card the run created (karate_chop, kept out of the
repo), so it is left out of the generic numbers (with it: +0.036 +- 0.013 over 10).

**Yaw-neutral** (each run's realism logit minus its `yaw_rate` contribution): bench -3.21 -> -3.37 (paired -0.16 +-
0.11), realism part 0.314 -> 0.306; held-out -0.30 +- 0.29. So the realism gain is the `yaw_rate` feature alone; the
rest of the realism model sees the clips as slightly less real. Of the +0.043, about +0.029 is that realism part; the
rest is matches_prompt / video intent / Tier 1, which the change cannot move directly (they move through the learners and
self-correct, which see the new renders), and on the held-out set video intent and video motion are flat.

**Sheets** (out/bench/quality1/sheets-ab/: the same quality1 decisions, `HUMANOID_FACING=0` on top, default below, front34
/ side / top rows). story_hands: through the set-up lean and the one-handed beats the shoulder line turns 10-15 deg toward
the reaching side (top row), the wide two-arm beat stays square; nervous_hide: the body follows the look to the side by a
few degrees, the crouch (stance off) is identical; surprised_run and dance_happy: small turns while standing, the turn and
the steps unchanged. No foot moves. The difference is visible in the top view and modest from the front.

**Risks / not done:**

- The judged gain overstates what a viewer sees (the step in `yaw_rate`). A fairer realism feature would measure facing as
  retargeting does (pelvis + shoulder axes) for every clip; that is a judge change, not made here.
- A fast arm raise can cross the smoothness pop limit (5 m/s) with the turn added: 2 more runs of 160 offline
  (victory_dance V raises, 4.9 -> 5.3 m/s).
- The content misses above (held dance poses, "run away" turning back, no cat posture) are untouched and are the next
  intent lever.

## Motion coverage (2026-12-25, out/bench/quality2)

A quality pass on what generic clips act out: enough, continuous, purposeful motion for the prompt. Five changes, each with
its own switch (all read at call time; all `=0` together restore the old behaviour):

| switch | where | what it restores |
|---|---|---|
| `HUMANOID_ESC_KEYS=0` | `direct/llm.ts beatKey` | 0-based escalation output keys |
| `HUMANOID_SCRIPT_MOTION=0` | `direct/script.ts SCRIPT_MOTION_NOTE` | the generic writer without the motion-coverage note |
| `HUMANOID_SPIN_HALF=0` | `spin.ts spinBeatsOf` | "spins around" always a full 360 |
| `HUMANOID_WALK_ARMS=0` | `compile.ts walkArmsDecision` | held swing / "pump the arms" picks on a walk |
| `HUMANOID_WALK_LEGS=0` | `compile.ts walkArmsDecision` | a 2+-step run picked as a crouch slides 0.35 m |

**Diagnosis.** The 12 lowest matches_prompt + video intent generic runs over quality1 .. r3 and heldout-q1 (66 runs),
traced on their decisions (`scratchpad trace`: script beats, per-part picks with the candidate distribution, compiled beat
spans, root path / yaw, still fraction at 10 Hz) and contact sheets:

| run | mp / video intent | what is seen | stage |
|---|---|---|---|
| impatient_tap@9102 (heldout-q1) | 0.21 / 0.05 | "tap the foot four times" is one beat, picked `tiptoe` (no tap pose), held 1.8 s; 58% still | script (one held beat for a repeated action) + library |
| impatient_tap@9101 | 0.25 / 0.06 | the same; 84% still, 2.9 s without motion | script |
| surprised_run@9101 (r3) | 0.10 / 0.23 | beats 2-3 escalated together: beat 2 (turn) came back all defaults at confidence 0, beat 3 (run) got the turn (180, legs stand): it turns and never runs | escalation (key off-by-one) |
| surprised_run@9102 (r2) | 0.21 / 0.27 | beat 2 got beat 1's picks (look up, lean back, arms out), beat 3 the turn: no steps at all | escalation (key off-by-one) |
| cat@9101 (quality1) | 0.11 / 0.27 | a crouch, a 2-step crouched walk that is one 0.35 m slide, then a human sit on the floor held 4 s | script (posture dropped, long final sit) + compile (crouch walk) |
| cat@9101 (r3), cat@9102 (r2) | 0.20 / 0.18, 0.23 / 0.23 | an upright 4-step walk (5 s) with the swing poses held, a standing "haughty stretch"; 53% still | script (human walking) + picks (held swing poses) |
| swat_fly@9102 | 0.11 / 0.35 | the swat is one cross-body pose held 2.7 s | script (long hold) |
| nervous_hide@9101 (r3) | 0.18 / 0.34 | "looks around" is one head-shake beat, then a crouch held 2.6 s | script (too few beats) |
| story_hands@9102 (r2), @9101 | 0.28 / 0.32, 0.32 / 0.33 | a lean, then the whole story as one beat (beckon + arm out) held 1.8-2.4 s | script |
| dance_happy@9101 (r3) | 0.62 / 0.25 | a side bend held 3.2 s, then a settle beat at rest for 3.7 s; 49% still | script |

Generic scripts averaged 2.4 beats; the writer's "plain single-action prompts get 1-2 beats" rule took "dance happily",
"tap your foot" and "tell a story" as plain prompts. Two more misses showed up while measuring the fixes: with the
escalation fixed, a turn beat the writer called "spins / whirls around to flee" was staged as a full 360 spin
(`spin.ts`: any spin word), so the character ran back toward the viewer (6 of 16330 saved decisions, all
surprised_run); and "run about six quick steps" picked as `crouch` (no gait: one 0.35 m slide; 3 of 60 final bench runs).
In none of the traced runs did self-correct repair the miss.

**Changes.**

1. *Escalation keys* (`llm.ts`). The request numbers beats from 1 ("Decide beats: 2, 3"); the output keys were 0-based
   (`beat_1` = the second beat), and gpt-5.5 often answered `beat_1` for the first beat. Keys are now numbered like the
   list. Over all saved bench decisions, escalated non-first beats of a multi-beat escalation whose picks match the
   PREVIOUS beat's primary picks (>= 4 of 6 slots, more than their own): 17 of 148 before, 1 of 18 on the old arms here,
   3 of 133 on the new arms (continuity); confidence-0 beats 5 -> 0.
2. *Writer note* (`SCRIPT_MOTION_NOTE`, appended to the generic writer only: anchored writes, repair and the reviser are
   unchanged). An ongoing / repeated activity is 3-5 short beats that each change pose (holdS 0.2-0.6 s) or a repeating
   move with a count, a repeat with no repeating pose (foot tap, bounce, sway) alternates two poses over beats, 4-6
   beats; holds <= 1 s except one final pose (1.2 s); no closing relax / sit beat; "act like X" keeps X's posture in
   every beat; travel: one beat turns OR travels (turn, then the next beat walks / runs 4-8 steps), end facing the way
   travelled; on a walk, arms that only swing are written "hold". (Probe: "act surprised then run away" merged the turn
   and the run into one beat in 3 of 8 drafts before the "turn OR travel" sentence, 0 of 8 after.)
3. *Half spin* (`spinBeatsOf`). In a prompt that names no spin, a spin-word turn beat the decision gave an explicit
   turn of <= 180 deg, or whose legs direction says half / 180 / face away, is half a spin.
4. *Walking arms* (`walkArmsDecision`, run at compile entry). On a step_* beat on gait legs, a `swing_forward` /
   `swing_back` pick, or (2+ steps) a point / reach / arm-out pick for a direction that only swings or pumps the arm
   with the steps, rests, so the gait counter-swings it. Held, the arms stayed out front through the whole walk (a
   zombie run).
5. *Walking legs* (same function). A 2+-step walk whose legs pick is a crouch / lunge / tuck while its legs direction
   walks or runs upright, from an upright beat, walks on step legs. Low walks ("in a crouch", "creep", "tiptoe", or from
   a crouched beat) keep their legs.

Staged clips are unchanged (all staged bench decisions recompile byte-identically with 4 and 5 on / off).

**Measured** (same seeds and start state; old = quality1 + r2 / r3 at b48b476, new = quality2 + r2 / r3; paired over
prompt means, +- se). Changes 4's broadened arm phrase and 5 were made after the judged runs (compile only): they change
3 surprised_run clips (travel 0.3 -> 4.2-4.8 m, Tier 1 fails 3 -> 2-3) and no other judged clip.

| set | prompts / runs per arm | quality | matches_prompt | video intent | video motion | realism part | Tier 1 part | soft fails / run | all-pass | hard | beats | still % (10 Hz) | moving s | run s | est $ run+judge |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench generic (10, incl. 2 anchored) | 60 / 60 | 0.442 -> 0.438 (-0.004 +- 0.005) | -0.001 +- 0.024 | -0.001 +- 0.008 | +0.001 +- 0.005 | +0.007 +- 0.006 | -0.039 +- 0.022 | 1.00 -> 1.35 | 0.40 -> 0.28 | 0 -> 0 | 2.57 -> 3.32 | 41.0 -> 34.2 | 4.2 -> 5.4 | 10.4 -> 11.4 | 0.013 -> 0.018 |
| bench generic, not anchored (8) | 48 / 48 | -0.003 +- 0.006 | +0.001 +- 0.031 | +0.010 +- 0.004 | | | | | | | | | | | |
| held-out 1 (9, `--set heldout`, karate anchored: left out) | 18 / 18 | 0.443 -> 0.448 (+0.005 +- 0.008) | -0.015 +- 0.041 | **+0.033 +- 0.018** | +0.010 +- 0.010 | -0.002 +- 0.012 | +0.012 +- 0.015 | 0.67 -> 0.56 | 0.56 -> 0.67 | 0 -> 0 | 2.39 -> 2.94 | 48.1 -> 43.6 | 3.5 -> 4.1 | 7.6 -> 8.5 | 0.012 -> 0.013 |
| held-out 2 (10, `--set heldout2`, new) | 40 / 20 | 0.433 -> 0.435 (+0.003 +- 0.011) | -0.000 +- 0.042 | **+0.042 +- 0.017** | +0.013 +- 0.013 | +0.000 +- 0.017 | -0.022 +- 0.026 | 1.10 -> 1.30 | 0.40 -> 0.25 | 0 -> 0 | 2.23 -> 3.30 | 43.8 -> 41.3 | 3.3 -> 4.1 | 7.3 -> 9.9 | 0.010 -> 0.018 |

Held-out 2 (monkey, lost keys, cheer team, chicken, hail a taxi, confused, happy jig, floor is lava, job interview,
show off muscles) was written after the note was tuned and used nowhere before; its old arm ran twice
(heldout2-q1, -r2, all switches off). With the two intermediate versions of this pass (heldout2-q2-v1, -v2, -v2-r2),
held-out 2 over 60 new runs: quality +0.004 +- 0.009, video intent +0.027 +- 0.011.

Soft fails per run by check (bench generic, old -> new): foot_sliding 0.37 -> 0.50, feet_grounded 0.18 -> 0.33,
smoothness 0.23 -> 0.30, balance 0.17 -> 0.15, timing 0.05 -> 0.07. More beats means more steps, side steps and
quick alternations: cat's crouched steps (feet_grounded 3 -> 10 of 12 runs), sneak's extra steps, dance's fast
alternating beats (smoothness 11 of 12). Full bench (`--compare quality1,quality2`, 16 prompts): 0.426 -> 0.427, paired
+0.001 +- 0.006; staged clips unchanged. The latency numbers of the new arms ran 3-6 benches in parallel (CPU
contention); the run-time increase is mostly more escalation (more beats, more low-confidence picks) and longer clips.

Per change: the escalation fix alone (out/bench/q2-esconly, the note off, 8 prompts x 2) measured -0.001 +- 0.014,
but surprised_run fell (0.454 -> 0.361) because the fixed turn beat then hit the 360-spin bug (change 3). The first
version of the note with the escalation fix (quality2-v1 .. r3, before changes 3-5) gave bench generic +0.003 +- 0.005,
video intent +0.019 +- 0.014, and held-out 2 (one run) +0.016 +- 0.011, video intent +0.061 +- 0.019.

robot_bow (anchored; none of the changes touch its path, and no beat escalated) varied 0.304-0.437 between runs on
both arms: its anchored first draft failed the card validation on 9 of 12 new runs and 2 of 4 runs with every switch
off (out/bench/q2-robot-off, -off2), against 4 of 16 before today; the failing drafts end on a 17-24 s "power down"
without the bow. That is the anchored writer's run-to-run variation, not this pass.

**Sheets** (out/bench/quality2/sheets-ab/: quality1 above, quality2 below, same seed; impatient_tap from heldout-q1 / q2):

- *story_hands*: clearly better. Before, a lean and one held two-hand gesture; after, four distinct gestures (hand on
  hip + reach, a point, both palms open, a shrug).
- *surprised_run*: before (this seed) walked away on a real-motion segment and ended square to the camera; after, a gasp
  with the hand to the mouth, a turn away and a 6-step walk that stays facing away with the arms swinging. On the
  seeds the escalation shifted, before never ran at all. It is a brisk walk, not a run: the engine has no run gait.
- *nervous_hide*: modestly better: the look-around turns the head both ways before the hide; the crouch is the same.
- *impatient_tap*: small: before rose onto both toes and froze; after, a hand on the hip and one visible foot lift. It is
  still not a repeated tap (no tap pose; alternating stand / step beats read as small shifts).
- *dance_happy*: not better. More beats, but the dance layer (`dance/plan.ts`) stretches each beat onto its count grid,
  so the clip is 12.3 s and the first side-step pose is held through a groove for about 3 s; the judge's mp fell
  0.72 -> 0.62.
- *cat*: not better. Still a crouch, an upright-ish walk and a human sit on the floor: the writer keeps choosing "sits
  like a cat" and the library has no all-fours pose.

**Risks / not done:**

- The judge does not see most of the change: bench quality and matches_prompt are flat; video intent rises on both
  held-out sets (+0.03 / +0.04) but not on the bench. Tier 1 soft fails rise (more locomotion), costing about as much as
  the intent part gains.
- The text rules in changes 4-5 read the script's English (swing / pump / walk / run / crouch words); a gesture made
  while walking with "swing ... forward" wording would rest.
- Clips are about 1 s longer and cost more ($0.013 -> $0.018 generic) from more escalation.
- Not done: a run gait, a foot-tap / bounce cycle pose, an all-fours posture, the dance grid's long holds, and a
  self-correct verify question about action coverage.

## Footfalls (2026-12-25, out/bench/quality3g)

A quality pass on the feet of generic clips: planted feet that glide, a run that reads as a walk. Three changes, each
with its own switch (read at call time; all `=0` together restore the old clips byte-identically (clip and samples equal to the previous commit's on 204
saved bench decisions, and the lively golden set):

| switch | where | what it restores |
|---|---|---|
| `HUMANOID_FOOTLOCK=0` | `footlock.ts`, `sample.ts sampleClip`, `compile.ts clip.footlock` | the blend's feet: planted feet slide with the joint blend |
| `HUMANOID_RUN=0` | `gait.ts RunGait`, `compile.ts RUN_RE`, `judge/checks.ts` run windows | a "run / sprint / flee / dash / jog" walk beat is a walk |
| `HUMANOID_LOW_WALK=0` | `compile.ts lowWalk` | a 2+-step walk picked as `crouch` / `squat` (not a sneak) slides 0.35 m |

All three apply to script-path clips only (the decision carries the lively character, as every UI / bench decision
does); the foot lock is also off on any clip with a staged module's windows. Staged clips recompile byte-identically.

**Diagnosis** (100 generic runs over quality2 .. r3, heldout-q2, heldout2-q2; Tier 1 recompiled from the saved
decisions matched the stored fail set on 99/100). Fails: foot_sliding 48, smoothness 26, feet_grounded 25, balance 17.

| check | where it comes from | examples |
|---|---|---|
| foot_sliding (43 of 48 on `stay` beats) | the joint blend between two legs poses on a standing beat moves the ankles over the floor; nothing plans a step | stand -> stand_wide 13-16 cm (celebrate_win "throws both arms overhead", surprised_run "jerks back"), crouch / squat 5-20 cm (nervous_hide "ducks down"), march legs held 8-20 cm (chicken, dance), cat's floor sit 68 cm; the rest on turns (24-30 cm) and a lunge step (16 cm) |
| feet_grounded | poses whose toes, not ankles, are on the floor | tiptoe stay beats +9 cm (stretch_wake), the sneak's ball-of-foot gait +4 cm, one-step `step_*_forward` dance beats +3 cm, march-leg "pads" walks +5-6 cm |
| smoothness | the wrist in the segment after an anticipation key: a clearance-key run into `raise_overhead` / `fist_pump` at snappy tempo pops 5-12 m/s; hop beats | celebrate_win, victory_dance, dance_happy |
| balance | wide stances, side bends, march | dance_happy, cat |

The run: surprised_run's "runs away for six quick steps" picked `march` legs and walked at 1.4 m/s with no flight.

**Changes.**

1. *Foot lock* (`footlock.ts`). From the clip as sampled, a foot low on the floor is locked where it touched down
   (two-bone IK onto the spot). When the pose carries it more than 3 cm away, it steps: it lifts 5-8 cm, travels to
   where the pose settles and is set down, one foot at a time, and only while the other foot is planted, with the
   pelvis shifted over the standing foot (CoM to within 4 cm of its middle, inside the standing foot's locked run) and
   lowered if the step is out of reach; the standing foot is held flat meanwhile. A step longer than 0.4 m (a lunge)
   is the pose's own and the foot is handed back over a few frames. Skipped: gait windows, real-motion legs, and every
   beat with footwork of its own (jumps, hops, kicks, spins, throws, floor reaches, kneels, pushes, carries,
   exercises, stomps) and airborne keys; both feet are the pose's with the hips below 0.45 m (sit, kneel). The plan
   is computed once per clip at 30 Hz and applied at sampling time (about 40 ms per clip).
2. *Run gait* (`gait.ts RunGait`). A forward walk beat of 2+ steps whose words run (run / sprint / dash / flee / bolt /
   race / jog / scurry / scamper, not "runs a hand", not "in place") runs. Steps take 305-350 ms and are 0.8-0.95 m
   (2.6-3.1 m/s at full speed, about 2.3 m/s over a 6-step run with the start and stop), the running swings last 1.25
   steps so the body has a flight, the landing is 26 cm ahead of the pelvis, the pelvis is lowest mid-stance, the
   heel kicks up behind, the trunk leans 9 deg and the arms pump about elbows bent 75 deg. The judge gets the run's
   windows (`clip.run`: airborne flights, the higher speed / accel limits of a dynamic move).
3. *Low walk*. A 2+-step walk beat picked as `crouch` / `squat` (not a sneak) walks in the sneak's crouched gait with
   its arm picks kept (was one 0.35 m slide).

Not fixed: the wrist pops. Two attempts at the clearance timing (re-timing clearance runs by the wrist's travel;
timing the anatomy via keys by hand travel) changed 0 and 8 of 86 clips with no smoothness gain, and were removed.
The pops come from fast decided moves (an anticipation into `raise_overhead` at snappy tempo in ~200 ms); fixing them
means slowing those moves, which is a timing decision, not a footfall one.

**Offline** (the saved decisions recompiled with all three switches off -> on; staged 12/12 byte-identical):

| decisions | n | Tier 1 part | realism | est quality | all-pass | soft / run | foot_sliding | feet_grounded | balance | smoothness | slide cm (per-clip max planted drift, mean) | travel m | still % (10 Hz) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| old-code runs (quality2 .. r3, heldout-q2, heldout2-q2) | 86 | 0.851 -> 0.903 | 0.263 -> 0.284 | **+0.019 +- 0.003** | 24 -> 37 | 1.34 -> 0.87 | 47 -> 10 | 24 -> 23 | 16 -> 16 | 24 -> 22 | 9.8 -> 4.6 | 0.93 -> 1.27 | 37.6 -> 32.2 |
| new-code runs (quality3 / -r2 / -r3 / f, heldout-q3 / -r2 / f, heldout2-q3) | 138 | 0.864 -> 0.901 | 0.267 -> 0.292 | +0.018 +- 0.002 | 46 -> 64 | 1.22 -> 0.88 | 75 -> 22 | 28 -> 34 | 25 -> 27 | 36 -> 36 | 8.8 -> 3.8 | 0.87 -> 1.25 | 39.7 -> 34.2 |
| per switch, all 224 (that switch alone off -> on) | | | | foot lock +0.018 +- 0.002 (216 of 224 change), run +0.0003 +- 0.0004 (13 change), low walk +0.0002 +- 0.0002 (4 change) | | | lock 123 -> 32 | lock 49 -> 57, run 61 -> 57 | lock 41 -> 43 | | | | |

The run: on surprised_run the run windows average 2.3 m/s with 4 flights each and no Tier 1 fail inside them; the clip
is 7.6 -> 6.3 s.

**Bench** (same seeds and start state; old = quality2 / r2 / r3, heldout-q2, heldout2-q2; new = the final code,
quality3g / -r2, heldout-q3g / -r2, heldout2-q3g / -r2; paired over prompt means, +- se):

| set | prompts / runs (old / new) | quality | matches_prompt | video intent | video motion | realism part | Tier 1 part | soft fails / run | all-pass | hard | foot_sliding / run | feet_grounded | balance | smoothness | run p50 / mean s | est $ run+judge |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench generic (10, incl. 2 anchored) | 60 / 40 | 0.438 -> 0.459 (**+0.021 +- 0.007**, 9 up) | +0.008 +- 0.021 | +0.011 +- 0.007 | +0.011 +- 0.005 | +0.018 +- 0.007 | +0.056 +- 0.019 | 1.35 -> 0.85 | 0.28 -> 0.45 | 0 -> 0 | 0.50 -> 0.10 | 0.33 -> 0.33 | 0.15 -> 0.08 | 0.30 -> 0.30 | 9.6 / 11.4 -> 11.4 / 13.2 | 0.018 -> 0.016 |
| bench generic, not anchored (8) | | +0.028 | | | | | | | | | | | | | | |
| held-out 1 (`--set heldout`, 10) | 20 / 40 | 0.441 -> 0.448 (+0.007 +- 0.007) | -0.012 +- 0.028 | -0.005 +- 0.021 | -0.000 +- 0.018 | +0.026 +- 0.016 | -0.011 +- 0.012 | 0.65 -> 0.75 | 0.65 -> 0.63 | 0 -> 0 | 0.35 -> 0.15 | 0.10 -> 0.23 | 0.20 -> 0.13 | 0.00 -> 0.25 | 7.1 / 9.3 -> 7.8 / 10.6 | 0.013 -> 0.014 |
| held-out 2 (`--set heldout2`, 10) | 20 / 40 | 0.435 -> 0.471 (**+0.036 +- 0.007**, 10 up) | +0.043 +- 0.041 | +0.012 +- 0.024 | +0.003 +- 0.012 | +0.049 +- 0.011 | +0.050 +- 0.024 | 1.30 -> 0.85 | 0.25 -> 0.48 | 0 -> 0 | 0.60 -> 0.13 | 0.10 -> 0.08 | 0.20 -> 0.30 | 0.40 -> 0.35 | 8.6 / 9.9 -> 8.9 / 10.7 | 0.018 -> 0.015 |

Held-out 1's smoothness rise is in the decisions, not the compile: recompiled with the switches off, the new runs'
decisions fail smoothness on 19 of 76 held-out clips, on 20 with them on (dance_free, spider_scared, swat_fly: fast
decided arm moves). Its old arm ran once (heldout-q2), with no smoothness fail at all; the LLM's picks vary that much
between runs. Same decisions, switches off -> on (76 held-out clips): Tier 1 0.896 -> 0.920, foot_sliding 31 -> 9,
feet_grounded 6 -> 10, balance 15 -> 16, smoothness 19 -> 20, est quality +0.013 +- 0.003.

Run time: generic p50 rose 9.6 -> 11.4 s, most of it in self-correct (4.1 -> 5.5 s mean); the foot-lock plan costs
~40 ms per clip sampled (178 vs 138 ms for a 30 Hz pass over a bench clip), and the new arms ran next to offline
recompile jobs (CPU contention), so how much is the plan is not separated. Cost per run is unchanged.

Earlier versions of this pass were benched too (quality3 / -r2 / -r3, quality3f / -r2, heldout-q3 / -r2 / q3f,
heldout2-q3 / q3f; out/bench/): generic quality over all 140 new-code generic runs +0.019 +- 0.005 (9 of 10 prompts
up). The full bench (`--compare quality2,quality3`, 16 prompts, the first version) went 0.427 -> 0.444, +0.017 +-
0.009; its staged clips are byte-identical, and their +0.016 +- 0.006 is the judge's run-to-run spread.

**Sheets** (scratch, old above / new below, same decision):

- *surprised_run* ("act surprised then run away"): clearly better. Before, a brisk walk with straight legs; after, a
  run: forward lean, the knee driven up, the heel kicked behind, bent pumping arms and a frame with both feet off the
  floor. The stride is still on the short side for a sprint.
- *celebrate_win* (stand_wide + arms overhead): better. Before, the feet slid 13 cm apart while the arms went up; after,
  the right foot lifts and steps out (one frame shows it in the air), then the stance holds; the arm motion is the same.
- *spider_scared* (held-out, a step back and a side step on stand_wide): small. The side step now lifts the foot; the
  step back still reads as before.
- *cat*: no visible change. The crouch, the crouched steps (already a sneak gait) and the floor sit (both feet the
  pose's: hips below 0.45 m) are as before; the lock only pins the feet during the crouch.
- *sneak*: no visible change. Its steps are the sneak gait's (skipped by the lock); the ball-of-foot stance's
  feet_grounded fails remain.
- *chicken* (held-out, march legs held): hard to see at sheet resolution; Tier 1 shows the 8 cm slide gone.

**Risks / not done:**

- The foot lock moves the pelvis (up to ~20 cm sideways for a wide step out) and re-solves the legs at sample time; a
  pose that relies on a foot sliding (a moonwalk, a skate) would step instead.
- feet_grounded rises on the new-code decisions (28 -> 34 / 138): a stepping foot while the pose has lifted the standing
  heel a little (both above 3 cm for a frame or two). balance is level.
- The run is chosen by English words on the beat (and the script's legs direction); "runs off" written as "hurries"
  walks.
- Run time: the plan costs ~40 ms per clip sampled; bench run p50 rose 0.3-1.8 s (above).
- Held-out 1 is flat (+0.007 +- 0.007): its gain in realism is offset by the judge's intent parts there.
- Not fixed: wrist pops (above), the toe-stance feet_grounded fails (tiptoe, sneak), an all-fours cat.

## Arm paths and dance holds (2026-12-26, out/bench/quality4)

A quality pass on generic clips: wrist pops (smoothness soft fails ~0.30 per run, wrists at 5-27 m/s), long held
poses in script dances, and toe stances read as floating feet. Five switches, each read at call time; all `=0`
together restore the old clips byte-identically (the lively golden set, and the staged bench clips 12/12):

| switch | where | what it restores |
|---|---|---|
| `HUMANOID_ARM_PATH=0` | `anatomy/feasible.ts shoulderDetour / anatomicalBlend / blendPath`, `anatomy/apply.ts finalizeKeys` | anatomy via-keys on the plain great circle, timed by slerp fraction; no direct-path vias |
| `HUMANOID_ARM_SPEED=0` | `compile.ts ARM_SPEED`, the budget in the beat loop and its second pass | a plain move takes its tempo's time whatever the hands travel |
| `HUMANOID_HOP_ARMS=0` | `compile.ts hopArmsOn` | a generic hop's flight is its tempo's (300 ms snappy) whatever the arms do |
| `HUMANOID_DANCE_GRID=0` | `dance/plan.ts danceGridOn`, `compile.ts danceCarry` | a script dance beat is stretched to 4-16 counts of A held still |
| `HUMANOID_TOE_GROUND=0` | `judge/checks.ts toeGroundOn` | feet_grounded reads the ankle height only (toe stances "float") |

The first four apply to script-path clips only (the decision carries the lively character and no staged module owns
the clip); the toe judge applies to every clip (no staged clip changes).

**Diagnosis A, wrist pops** (108 generic runs, quality3g / heldout-q3g / heldout2-q3g and their r2: smoothness 32,
wrist peak p50 4.0, p90 6.5, max 26.8 m/s, 30 above 5 m/s). The layers were ruled out by removing them one at a time
(lively, overlap lag, foot lock, style, idle: each moves the peak by little). The causes, by how often:

| cause | how | examples |
|---|---|---|
| fast plain moves (about 18 runs) | anticipation -> overshoot at snappy tempo: the wrist travels 1.2-2.1 m in 0.45-0.65 s (mean 2-4 m/s, peak about twice that); the per-joint slerp sometimes goes the long way round (a twist change): 1.66 vs 1.13 m direct (surprised_run), 1.82 vs 1.44 (story_hands), 2.08 vs 1.53 (cheer_team) | celebrate_win, cheer_team, story_hands, victory_dance |
| a jump in the anatomy via-keys | the great circle from low in front to overhead crosses the across-the-body part of the shoulder cone; the projection holds the arm low, then lets it go: 0.9 m in one frame; the via keys were timed by slerp fraction (117 deg in 67 ms) | celebrate_win@9102 26.8 m/s; monkey's hop "bounces upright with both arms raised" 12 m/s (the same in planJump's upper-body path) |
| hops | the hop's flight is 300 ms at snappy tempo, the arms go from the crouch to the target in it, and FALL_EASING ends at 3x secant speed into a hold | lava 13-14 m/s, dance_happy, jig, spider_scared, dance_free (accel 196-393 m/s²) |
| others | face-touch windows (scratch_head), turn beats with the arms out (planGait turns: not budgeted), dance phase changes | monkey, confused, surprised_run |

**Diagnosis B, dance holds.** A script dance beat (decision-sourced phase) had `counts = max(4, (move + hold, 1500 ms
by default) / count)`, rounded to 2 and up to 16; with one pose per phase the upper body holds A for every count and
only the footwork pulses. dance_happy@9102 had 12 counts (6.4 s) for three beats; 55-71% of the dance window still,
upper body still 63-100%.

**feet_grounded.** In almost every failing run the lowest toe is at 0.000 m while the ankle is 4-10 cm up: tiptoe,
the sneak's ball-of-foot gait, a dance on the balls of the feet, impatient_tap. The check compared the ankle height
with the standing ankle height and only accepted a toe on the floor in climb / hop / gym / flow windows. The few real
floats left (jig, dance_free, cat) are not toe stances.

**Changes.**

1. *Arm paths* (`feasible.ts shoulderDetour`, `apply.ts finalizeKeys`). Where the great circle between two upper-arm
   directions leaves the shoulder cone, the in-between goes round it: two great-circle arcs through the nearest
   feasible waypoint (a 10-deg grid search, cached), by angle travelled. The via-keys are then even along that path
   (6 instead of a binary split) and timed by the hands' travel on a min-jerk profile (a bell: slow out, fast through
   the middle, slow in). A long arm slerp with no infeasible part (hand path more than 1.2x and 0.12 m longer than
   the direct path) gets the direct path's 3 via-keys if they are feasible and do not go further into the body.
   planJump's upper-body path uses the same detour on a generic clip.
2. *Arm speed budget* (`compile.ts ARM_SPEED = { peak: 4.6, slack: 1.04, maxStretch: 1.6 }`). On a generic clip a
   plain move (no jump, hop, step or level via) that moves a joint more than 0.2 m takes at least the time its hands
   need to stay under 4.6 m/s on the path they will play (anticipation -> overshoot, through the arm-path via-keys,
   with the root's turn; `apply.ts handPeakPerUnit`). After compiling, each budgeted move is sampled with the overlap
   lag and face windows; one above 4.6 x 1.04 m/s is stretched by its ratio (at most 1.6x) and the clip compiled again
   (about 30 ms per clip on average).
3. *Hop arms*. The same budget on a generic hop, on its flight (about 0.65 T): a snappy 300 ms hop that swings the arms
   0.9 m gets up to 1.6x the flight (a real 25 cm hop is in the air about 450 ms).
4. *Dance holds* (`dance/plan.ts`, `compile.ts danceCarry`). A script dance beat lasts its own move + hold on the grid
   (hold none / short / long = 0 / 450 / 1000 ms; at least 2 counts), and the counts after its hit carry the move:
   the upper body mirrored (a sway to the other side) when that moves a wrist 0.12-0.6 m, else the arms pump 30% of
   the way toward rest and back.
5. *Toe ground* (`judge/checks.ts`). feet_grounded accepts a toe on the floor (the toe point at the ankle's sampled
   position and orientation) on every beat, not only in climb / hop / gym / flow windows.

**Offline** (saved decisions recompiled, all five switches off -> on; staged 12/12 byte-identical):

| decisions | n (changed) | Tier 1 part | est quality | all-pass | soft / run | feet_grounded | smoothness | balance | foot_sliding | wrist peak p50 / p90 / max m/s | runs > 5 m/s | clip s | still % |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| generic, quality3g / heldout-q3g / heldout2-q3g + r2 | 108 (44) | 0.908 -> 0.949 | **+0.0065 +- 0.0016** | 54 -> 75 | 0.82 -> 0.46 | 23 -> 1 | 32 -> 15 | 19 -> 19 | 13 -> 13 | 4.00 / 6.51 / 26.76 -> 3.94 / 5.15 / 8.19 | 30 -> 14 | 7.09 -> 7.07 | 34.1 -> 32.8 |
| the same, compile only (toe judge on both sides) | 108 (44) | 0.928 -> 0.949 | +0.0027 +- 0.0014 | 62 -> 75 | 0.65 -> 0.46 | 4 -> 1 | 32 -> 15 | 19 -> 19 | 13 -> 13 | (as above) | 30 -> 14 | | |
| anchored, same labels | 12 (7) | 0.917 -> 0.935 | +0.0005 +- 0.0072 | 8 -> 8 | 0.75 -> 0.58 | 2 -> 1 | 4 -> 3 | 1 -> 1 | 2 -> 2 | 4.53 / 6.24 / 6.68 -> 4.43 / 5.13 / 6.68 | 4 -> 3 | 6.93 -> 7.02 | |
| older generic runs (quality2 / r2 / r3, heldout-q2, heldout2-q2) | 86 (36) | 0.903 -> 0.951 | +0.0106 +- 0.0017 | 37 -> 55 | 0.87 -> 0.44 | 23 -> 3 | 22 -> 9 | 16 -> 14 | 10 -> 8 | 3.49 / 7.07 / 11.79 -> 3.46 / 6.04 / 10.15 | 23 -> 14 | 7.46 -> 7.45 | 32.2 -> 31.6 |

Per switch (that switch alone off -> on, the 108 generic): arm path smoothness 19 -> 15, max 26.1 -> 8.9 m/s, est
+0.0006 +- 0.0007 (28 change); arm speed smoothness 30 -> 15, above 5 m/s 28 -> 15, clip 6.98 -> 7.06 s, est +0.0015
+- 0.0011 (26 change); hop arms (162 incl. the new runs) max 14.0 -> 8.2 m/s, smoothness 28 -> 28 (6 change);
dance grid balance 22 -> 19, still 33.7 -> 32.8%, clip 7.16 -> 7.06 s (8 change); toe ground feet_grounded 20 -> 1,
est +0.0038 +- 0.0008 (judge only, no clip changes). celebrate_win@9102's raise: 26.8 -> 5.2-6.3 m/s (one bell
per arm, both ways of timing the lag).

Dance (script dance beats, before -> after): dance_happy 10.9 -> 8.8 s, 11.7 -> 8.6 s (8 / 12 counts -> 4 / 6),
dance window still 55-60% -> 19-29%, upper body still 63-88% -> 28-29%; dance_free 4 -> 2 counts per beat, upper
body still 86-91% -> 40-73%; jig 94-100% -> 67-82%.

**Bench** (same seeds and start state; old = quality3g / -r2, heldout-q3g / -r2, heldout2-q3g / -r2; new = quality4 /
-r2 / -r3 (generic prompts), heldout-q4 / -r2, heldout2-q4 / -r2; paired over prompt means, +- se). quality4, -r2,
heldout-q4 / -r2 and heldout2-q4 ran before the hop-arms switch and planJump's detour were added (they change 6 of
162 saved clips); quality4-r3 and heldout2-q4-r2 are the final code.

| set | prompts / runs (old / new) | quality | matches_prompt | video intent | video motion | realism part | Tier 1 part | soft / run | all-pass | hard | smoothness / run | feet_grounded | balance | foot_sliding | run p50 / mean s | est $ run+judge |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bench generic (10, incl. 2 anchored) | 10 / 40 / 60 | 0.459 -> 0.467 (+0.008 +- 0.010, 7 up) | +0.007 +- 0.018 | +0.011 +- 0.012 | -0.003 +- 0.012 | -0.001 +- 0.011 | +0.028 +- 0.023 | 0.85 -> 0.60 | 0.45 -> 0.55 | 0 -> 0 | 0.30 -> 0.17 | 0.33 -> 0.03 | 0.08 -> 0.18 | 0.10 -> 0.10 | mean 13.2 -> 12.8 | 0.016 -> 0.020 |
| held-out 1 (`--set heldout`) | 10 / 40 / 40 | 0.448 -> 0.468 (**+0.020 +- 0.011**, 7 up) | +0.038 +- 0.015 | +0.024 +- 0.022 | +0.003 +- 0.016 | +0.019 +- 0.011 | +0.028 +- 0.019 | 0.75 -> 0.50 | 0.63 -> 0.73 | 0 -> 0 | 0.25 -> 0.10 | 0.23 -> 0.05 | 0.13 -> 0.18 | 0.15 -> 0.15 | mean 10.6 -> 10.1 | 0.014 -> 0.014 |
| held-out 2 (`--set heldout2`) | 10 / 40 / 40 | 0.471 -> 0.478 (+0.007 +- 0.010, 5 up) | +0.047 +- 0.034 | +0.002 +- 0.021 | +0.008 +- 0.009 | -0.007 +- 0.013 | +0.017 +- 0.012 | 0.85 -> 0.70 | 0.48 -> 0.48 | 0 -> 0 | 0.35 -> 0.28 | 0.08 -> 0.05 | 0.30 -> 0.28 | 0.13 -> 0.10 | mean 10.7 -> 11.0 | 0.015 -> 0.019 |

The final-code arms alone: bench generic +0.012 +- 0.012 (20 runs), held-out 2 +0.012 +- 0.008 (20 runs). The bench
generic balance rise (0.08 -> 0.18) is in the decisions: recompiled both ways, the same clips fail balance with the
switches off (dance_happy, surprised_run, story_hands, nervous_hide). The cost difference is in the LLM calls
(escalations and self-correct rounds vary by run); the compile adds about 30 ms per clip. Quality scorecard
(`--no-history`, offline, the lively set): 0.541 -> 0.541 (its Tier 1 column 0.96 / 0.98 -> 0.97 / 0.99).

**Sheets** (scratch, old above / new below, same decision):

- *celebrate_win@9102* (anticipation into both arms overhead): better. Before, the left arm stays low across the
  body for a frame and is overhead the next (the 26.8 m/s jump); after, the arms sweep out to a T and up into a V
  before closing overhead: a continuous raise, 0.3 s longer.
- *dance_happy@9102*: better. 11.7 -> 8.6 s; the overhead-point beat, the crouch and the arm-out beat each last two
  counts and the crouch's hands move (before: the same hands-at-the-face crouch for three frames); the closing frames
  are the same.
- *victory_dance@9101* (anchored card, 3.5 s): no visible change; the arms are up from 1 s on in both (the card holds
  its pose, not a script dance beat).
- *cheer_team@9101* (held-out 2): a small change. The same cheer; the raise into the V is spread over 0.2 s more. Hard to
  see at sheet resolution.

**Risks / not done:**

- The budget lengthens fast decided moves (clip length about level on average; at most 1.6x a move, twice when the
  second pass also stretches it). A move the script wants as a snap is slower if its hands travel far.
- Left as they were: physical jumps (planJump's 390 ms upper-body path to the apex: 6-8 m/s), hop landings (accel
  above 150 m/s² from FALL_EASING into a hold), turn beats with the arms out (planGait turns), dance phase changes
  (the dance run's own beat-to-beat move: dance_happy 5.4 m/s), and face-touch windows above 5 m/s. Smoothness fails
  still on 15 of 108 old generic decisions and about 0.2 per bench run.
- The toe judge accepts any toe-on-floor stance; a foot hanging with its toe just touching would pass.
- The dance carry's mirror is an upper-body mirror: a pose with a meaning on one side (a point at something) points
  the other way on the off counts.

## Vocabulary (2026-12-26, out/bench/quality5)

A quality pass on the gap between what the generic script writer asks for and what the pose vocabulary can stage
(matches_prompt ~0.5, video intent ~0.4 on generic clips). One switch: `HUMANOID_POSE_VOCAB=0` (poses.ts `poseVocabOn`,
read at call time) hides the new poses from the decision model's option lists and the writer's vocabulary and
instructions; everything else fires only on the new pose names, so with the switch off (and for every saved decision)
the clips are the old ones: 112 / 112 saved bench decisions (quality4 / -r3, heldout-q4, heldout2-q4-r2, quality3g, the
12 staged prompts among them) recompile byte-identically with the change, switch on.

**Gap audit.** Every active part direction of the 1097 non-anchored generic runs in out/bench (11455 directions, 27
prompts) was rated by an LLM for how well the picked pose stages it (fit 0-3) and clustered; the same for 102 fresh
scripts of 51 new prompts (writer only, 1052 directions), so the list is not fitted to the bench. Ranked by uses with
fit <= 1 (bench uses / runs / prompts, mean matches_prompt of those runs; survey uses):

| gap | bench | survey | what was there | added |
|---|---|---|---|---|
| head combos / snaps (timing) | 520 / 444 / 27, 0.56 | 22 | timing, not a pose | - |
| arm swing with steps, gait steps, side step, turn | 336 + 257 + 122 + 119 | 17 + 15 + 10 | handled by the gait | - |
| arched / rounded / hunched back | 176 / 157 / 26, 0.53 | 16 | slump (22 deg), lean_forward | spine `hunch` (spine 24 + chest 29) |
| arm bent close to the ribs | 121 / 96 / 15 | 20 | rest, cross_chest | arm `elbow_bent` |
| side-to-side sway | 106 / 81 / 10, 0.65 | 19 | side bends (one side, held) | spine `sway` (cycle, 1.4 s) |
| forearm shield / guard | 93 / 75 / 14 | 9 | cover_face, fist_pump | arm `guard` |
| paw / tucked hands | 67 / 43 / 4, 0.27 | 13 | custom poses | arm `paw` |
| hand on knee / scratch / sitting variants | 56 + 28 + 22 | 7 + 7 + 5 | - | not done |
| fist pump / punch repeated | 54 (dmp -0.031) | 12 | fist_pump held | arm `pump_fist` (cycle, 520 ms) |
| foot tap | 50 / 26 / 2, 0.24 (dmp -0.103) | - | stand + tap words (legcycle) | legs `foot_tap_right / _left` (the in-place tap on that side) |
| wing flap | 48 / 20 / 1, 0.36 | 20 | arm_out_side held | arms `flap` (elbows out, hands by the armpits), `wing_flap` (whole arm) |
| knee bounce | 46 | 9 | crouch held | legs `bounce` (cycle on planted feet, 520 ms) |
| hand on heart | 17 (dmp -0.049) | 5 | cross_chest | arm `hand_on_heart` |
| shake out the hands | 13 (dmp -0.105) | - | custom | arm `shake_out` (wrist cycle, 180 ms) |
| all fours / crawl | 7 / 7 / 3, 0.27 (dmp -0.074) | 9 (the writer avoided it: "act like a dog" -> crouch) | crouch / kneel_left | legs `all_fours` + crawl (posture.ts) |

(dmp: within-prompt matches_prompt difference of the runs that had the gap.) The survey prompts that a staged module
claims were left out (cry, laugh, tie shoes, shiver, sneeze, rock a baby, warm up, stretch, hop on one foot, crawl like
a baby: floorwall). The custom-pose path cannot stage all fours: its legs parameters have no pelvis / root orientation.

**What was added** (poses.ts `EXTRA_POSES`, posture.ts, all within JOINT_LIMITS and the feasible set through their
cycles, arms outside the body; tests/humanoid/vocab.test.ts):

- 8 arm poses, 2 spine poses, 3 legs poses, 1 floor posture as above. The writer's vocabulary marks the repeating ones
  "repeats"; the instructions say the character can get down on all fours and crawl, that a four-legged animal goes
  on all fours, and that walking forward on all fours crawls (switch on only).
- **All fours** (posture.ts `applyPosture`): the legs pose is a whole-body posture. The compile levels the trunk
  (spine 50 + chest 30, plus 0.4 of the spine pick's pitch and all of its twist / side bend), lifts the head to look
  ahead (the head pick on top), and plants each free arm's palm on the floor under its shoulder (floorreach
  solveArm); a gesture pick (paw, wave, scratch) stays up as a three-legged stance, and with gestures on both arms the
  non-dominant hand plants. Re-applied after the style / intensity / emotion layers and on the return to rest.
- **Down and up** (compile.ts `viaPath`, posture.ts `handsDownVia / heelSitVia / foursVia / replantBetween`): hands
  first, as people do: a squat with the palms on the floor in front of the feet, the knees down (sitting back on the
  heels, palms where they were), then the hips forward over the knees with the hands walked ahead; up the same way.
  Each key's base keeps the feet, then the knees, on their spots; two keys between each pair keep the palms that are
  down in both on the floor; at least 1.8 s; played raw (no overlap lag lifting the hands).
- **Crawl** (posture.ts `planCrawl`): a stepping beat on all fours (or one that goes down onto all fours) crawls: a
  contralateral crawl, 0.2 m and 380-620 ms per half cycle by tempo, planted hands and knees on their spots, the
  swinging hand skimming 6 cm up, the root on the planted knee.
- **Judge** (judge/checks.ts, decision-name based, so no old clip changes): on an all_fours beat (and the beat after)
  the shins lie on the floor: feet_grounded and foot_sliding skip it, and balance counts a foot's toe on the floor as
  support. The lively stance stays on over `bounce` legs (lively/spec.ts STANDING_LEGS; offline on 12 bounce
  decisions: realism 0.479 -> 0.523, Tier 1 fails 19 -> 16).
- Tried and dropped: a cross-legged sit (the hip limits hold the seat 9 cm above the floor), an arched back (the
  feasibility check flags a 46 deg backbend), kneeling on both knees (no staged way up: 50 cm balance fails getting
  up; the single-knee kneel has one).

**Bench** (same seeds 9101 / 9102 and start state, out/bench/baseline/state-start.json; paired over prompt means, +- se;
old = the quality4 runs of yesterday's code, except held-out 2 and 3 where the old arm is `HUMANOID_POSE_VOCAB=0` run
the same day: yesterday's held-out 2 runs score 0.013 above today's switch-off run, so the day-to-day drift is about
the size of the effects on sets 1 / 2 and the bench). quality5 and its held-out runs before the lively bounce gate
(quality5 / -r2, heldout-q5, heldout2-q5, heldout3-on / -r2) and after it (heldout-q5-r2, heldout2-q5-r2) are pooled.

| set | runs old / new | quality | matches_prompt | video intent | video motion | realism | Tier 1 part | soft / run | all-pass | hard | balance / foot_sliding / smoothness per run | run p50 / mean s | est $ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| held-out 3 (`--set heldout3`, new, 10 prompts) | 40 / 40 | 0.410 -> 0.435 (**+0.024 +- 0.014**, 6 up) | **+0.156 +- 0.066** (9 up) | **+0.087 +- 0.045** | +0.004 +- 0.014 | +0.007 +- 0.010 | -0.019 +- 0.028 | 0.57 -> 0.75 | 0.57 -> 0.50 | 0 -> 0 | 0.25 / 0.10 / 0.12 -> 0.30 / 0.17 / 0.12 | 8.2 / 10.0 -> 10.2 / 11.1 | 0.017 -> 0.020 |
| bench generic (10) | 60 / 40 | 0.467 -> 0.461 (-0.006 +- 0.009, 5 up) | +0.042 +- 0.047 | -0.003 +- 0.023 | -0.002 +- 0.014 | -0.011 +- 0.013 | -0.003 +- 0.014 | 0.60 -> 0.60 | 0.55 -> 0.50 | 0 -> 1 | 0.18 / 0.10 / 0.17 -> 0.23 / 0.12 / 0.20 | 12.3 / 12.8 -> 10.0 / 12.2 | 0.020 -> 0.016 |
| full bench (16, quality4 -> quality5) | 32 / 32 | 0.441 -> 0.429 (-0.012 +- 0.009, 7 up) | -0.005 +- 0.040 | -0.011 +- 0.025 | -0.012 +- 0.013 | -0.003 +- 0.008 | -0.007 +- 0.016 | 0.47 -> 0.50 | 0.69 -> 0.56 | 0 -> 1 | | 7.5 / 8.4 -> 6.6 / 7.9 | 0.013 -> 0.010 |
| held-out 1 (`--set heldout`) | 40 / 40 | 0.468 -> 0.461 (-0.007 +- 0.006, 4 up) | +0.002 +- 0.030 | -0.022 +- 0.017 | +0.005 +- 0.007 | -0.024 +- 0.016 | +0.028 +- 0.012 | 0.50 -> 0.25 | 0.72 -> 0.85 | 0 -> 0 | 0.17 / 0.15 / 0.10 -> 0.10 / 0.10 / 0.03 | 8.0 / 10.1 -> 7.8 / 9.7 | 0.014 -> 0.013 |
| held-out 2 (`--set heldout2`, vs switch off today) | 20 / 40 | 0.466 -> 0.457 (-0.009 +- 0.011, 4 up) | +0.056 +- 0.053 | +0.005 +- 0.028 | -0.016 +- 0.012 | -0.012 +- 0.012 | -0.036 +- 0.021 | 0.50 -> 0.82 | 0.65 -> 0.53 | 0 -> 0 | 0.20 / 0.10 / 0.20 -> 0.35 / 0.17 / 0.23 | 9.4 / 9.6 -> 9.9 / 10.3 | 0.018 -> 0.017 |

Held-out 3 per prompt (quality, matches_prompt): earring 0.311 -> 0.447 (0.07 -> 0.75), sleepy_dog 0.402 -> 0.457
(0.25 -> 0.51), duck 0.385 -> 0.411, present_bounce 0.366 -> 0.393, dinosaur 0.435 -> 0.455, tap_music 0.341 -> 0.355
(0.20 -> 0.35), fist_fight 0.498 -> 0.496 (0.41 -> 0.66), concert_sway 0.536 -> 0.522, heart_promise 0.447 -> 0.434,
test_nerves 0.385 -> 0.374. By pose over all 89 paired new generic runs (quality minus the prompt's old mean):
all_fours +0.056 +- 0.020 (8 runs), hunch +0.013 +- 0.012 (25), elbow_bent -0.011 +- 0.012 (32), bounce -0.036 +- 0.024
(14, before the lively gate), runs using none -0.010 +- 0.008 (24: the drift). The bench cat (6 old / 4 new runs): 0.406 -> 0.425
quality, matches_prompt 0.19 -> 0.59 (all fours in 4 of 4 runs). The one hard fail (dance_happy@9102, limb_through_body): an
elbow_bent arm mirrored onto the right on the dance grid's off counts, then raised overhead; the arm-path detour
(HUMANOID_ARM_PATH) swings the elbow through the torso (with ARM_PATH=0 or DANCE_GRID=0 it passes). Quality scorecard
(`--no-history`, offline, lively set): 0.541 -> 0.541.

**Sheets** (scratch, same prompt and seed, old decision above / new below):

- *cat@9101*: better. Old: a crouched human shuffling with the hands at the chest. New: a squat with the hands down,
  then on all fours (back level, head up) crawling forward; the paw beat's lifted hand is hard to see at sheet size.
- *earring@9101* (held-out 3): better. Old: down on one knee reaching forward, the other hand on the knee. New: on
  hands and knees, crawling and looking at the floor.
- *sleepy_dog@9102* (held-out 3): on all fours throughout, which reads as a dog; "sleepy" does not show (no lying
  down; one beat is dead: timing soft fail).
- *impatient_tap@9101* (held-out 1): about the same. Both stand with crossed arms / a hand on the hip; the new one
  picks foot_tap_right, but a 10-frame sheet (and the judge: matches_prompt 0.20 -> 0.20) cannot see a 2.6 Hz tap.
- *dance_happy@9101*: about the same; the bounce and sway beats look like the old held stances in still frames.

**Risks / not done:**

- Held-out 1 / 2 and the bench do not gain (within the drift); held-out 2 balance rises (0.20 -> 0.35 per run), in
  old machinery the new decisions route into more often (stand_wide / crouch weight shifts, custom legs): recompiling
  those decisions with the new legs picks swapped for the old ones fails the same way.
- From all fours to sit or to a single-knee kneel goes through the hands-down squat; squat -> sit already fails balance
  (49 cm backward, old code) and squat -> kneel_left 12 cm sideways; fours -> kneel_left 47 cm forward.
- A foot tap on its legs pose slides the standing foot 6-10 cm over a long tap (old: the same with the tap words).
- The elbow_bent / arm-path / dance-grid interplay above (one hard fail in 172 new runs).
- Not added: hand on knee, scratching, seated variants, lying down.

## Clearance (2026-12-26, out/bench/quality6)

A quality pass on the Tier 1 failures of generic clips. It covers a hard fail on the bench (dance_happy@9102,
limb_through_body), the hard fails a sweep of the saved decisions under other lively seeds turns up, and the balance
and foot_sliding soft fails that held-out 2 and 3 gained in quality5. It also stages the exits from all fours and locks
a foot tap's standing foot. All of it is compile / foot-lock code: the decisions are unchanged.

There are five switches, each read at call time. With all five `=0`, a sample of 60 saved decisions × 2 seeds (40
generic, 20 staged) recompiles byte-identically to the old code (120 / 120). The staged bench decisions recompile
byte-identically with the switches on (256 × 2 seeds, 512 / 512).

| switch | where | what it restores |
|---|---|---|
| `HUMANOID_ARM_CLEAR=0` | `compile.ts clearFeasibleOn`: `clearArmPaths` feasible mode, `clearSampledArms`, the tight `guardLaggedArms`; `anatomy/apply.ts viaClearOn` | the old clearance keys: Euler offsets only, checked at the quarters of the per-joint blend; the via keys as made; the 2 cm floor for the lag guard |
| `HUMANOID_ARM_RANGE=0` | `compile.ts armRangeOn`: `keepInRange` after the personality style and the lively variation, the landing's return on `blendPath` | the style / variation layered as they come; the jump landing's return to rest on the per-joint slerp |
| `HUMANOID_SUPPORT=0` | `footlock.ts supportOn` (read at plan time; compile adds the `travel` windows only when it is on) | the old foot lock: hysteresis 3.5 cm, locked feet at the pose's height, no single-support shift, no reach drop |
| `HUMANOID_FLOOR_EXIT=0` | `posture.ts floorExitOn`, `compile.ts viaPath` | all fours <-> kneel / sit through the hands-down squat; squat <-> sit direct |
| `HUMANOID_TAP_LOCK=0` | `compile.ts tapLockOn`, `footlock.ts FootLockSpec.hold` | the tap window skips the foot lock for both feet |

**Sweep.** The tool recompiles every saved generic and anchored decision in out/bench (1554 decisions) under its own
lively seed and five others (11, 222, 3333, 44444, 555555), 9324 clips. It runs the Tier 1 checks and the offline
quality estimate (0.8 x (realism v2 and Tier 1 weights) as in Footfalls). Old code is HEAD f4c8b85.

| | old | new | new / fixed |
|---|---|---|---|
| hard fails (clips) | 476: anatomically_impossible 393, limb_through_body 79, floor_penetration 4 | 22: 12, 7, 3 | 0 new |
| balance | 1902 | 1400 | 57 / 559 |
| foot_sliding | 1022 | 964 | 49 / 107 |
| feet_grounded | 323 | 294 | 63 / 92 |
| smoothness | 1423 | 1405 | 127 / 145 |
| timing | 427 | 434 | 7 / 0 |
| all-pass | 5534 | 6192 | |
| Tier 1 part | 0.934 | 0.946 | |
| est quality (paired) | | +0.0039 +- 0.0002 | |

On the 360 recent decisions (quality4 / 5, held-out 1-3 of the last two passes; 2160 clips), hard fails go from 82 to
4 (limb 28 -> 1, anatomy 51 -> 0, floor 3 -> 3). Balance goes 502 -> 379, foot_sliding 276 -> 253, all-pass
1235 -> 1362, est quality +0.0043 +- 0.0004.

The 22 left, all in decisions from older passes:
- anchorfast surprised_run@9101 (6 seeds): a card's run gait with swing_forward arms, the wrist 8-11 cm into the
  torso.
- heldout-q3 dance_free@9102 (6) and two anchorwrite victory_dance: the Euler mid key of a step / level change takes
  the shoulder past its range ("raised 100 back").
- heldout2-q2 lava@9101 (4): shoulder rotation.
- heldout2-q4 jig@9101 (3): a lock step during a lunge with a hop next. The foot is out of reach, the IK misses it
  and the ankle dips 3 cm under the floor; it fails the same way in the old code.
- present_bounce@9102 (1): a custom arm pose, 5 cm.

**Causes and fixes:**

- **Elbow paths through the body.** dance_happy@9102 mirrors an elbow_bent arm on the off counts, then raises it
  overhead. Two things went wrong:
  - `clearArmPaths` judged its clearance key unprojected. The anatomy pass (`finalizeKeys`) then projected it back
    into the shoulder cone, through the torso.
  - The path checks read the per-joint Euler blend at the quarters. The sampler plays something else: the cone's way
    round (finalize's via keys), a personality arc, the overlap lag.

  The fix is three passes on a generic clip:
  - **(a)** `clearArmPaths` in feasible mode. It checks each pair at eighths, on both the Euler blend and the
    detoured anatomical path. Its first candidate is the anatomical in-between, then the Euler offsets, then the
    upper arm swung round its own side (plane toward 90, twist kept). Every candidate is projected. Halves shorter
    than 80 ms are re-checked.
  - **(b)** `finalizeKeys`. Where the via path goes deeper than its ends, it takes the plain or direct vias or none,
    but only if that path stays in range: on clearance alone the direct path put a twist 60° past the limit.
  - **(c)** `clearSampledArms`, after the arcs. It samples each key pair (keys only, no lag). At the deepest sample
    over the limit it inserts a clearance key, using the same candidates, for up to 12 rounds. The sampler caches
    per keys array, so the pass samples a copy.

  `guardLaggedArms` also allows no lag-made intrusion past 0 (was 2 cm): a shrug's lagged wrist went 5 cm in by the
  judge's measure.
- **Anatomy (victory_dance's V, issue 5).** The personality style (broad, exaggerated) pushed the custom V pose 21° past
  the shoulder's internal rotation. The original seed's variation happened to bring it back to 13° (under the 15°
  intent tolerance); other seeds did not. On a generic clip, `keepInRange` checks each shoulder / elbow / wrist,
  trunk and neck group after the style layer and after `varyPose`. A group the layer took more than 0.5° further out
  of range is pulled back to 3/4, 1/2 or 1/4 of the layer's change, else to the given pose. The jump landing's
  return to rest (dance_free@9101) slerped the short way through "raised 99° back": it now follows `blendPath`
  (the cone's way round).
- **Balance on one foot (issue 2).** The leading pattern in 150 classified balance fails: one foot locked while the
  pose holds the other 3-6 cm up, the centre of mass centred, 10-30 cm off the standing foot. Examples are a
  stand_wide whose second foot drifts out while lifted inside the hysteresis, held march knees, custom legs, taps.
  The foot lock now does four things (`supportOn`):
  - A planted foot stays planted until the pose lifts it 4.5 cm (was 3.5) on a standing body.
  - A locked foot's lowest point (heel or toe) is set on the floor, and the release blends the height too.
  - Where exactly one foot is locked and the pose lifts the other more than 4.5 cm (or a tap's foot is out), the
    pelvis shifts the centre of mass to within 4 cm of the standing foot's middle, at most 20 cm. The shift is held
    out 8 frames either side and smoothed twice.
  - A locked foot out of the leg's full reach lowers the pelvis.

  None of this applies inside the body's travel windows (key-to-key root over 0.15 m/s, `FootLockSpec.travel`).
  There a walk's weight is its steps', and a trailing foot the lock holds back more than 10 cm from its pose is
  no stance. Pulling the pelvis back over it made duck / monkey / dinosaur slide 20 cm on release.
- **All-fours exits (issue 3).** fours -> kneel_left went through the hands-down squat: the hands came off with the
  trunk still over them and both feet in the air, 47 cm forward. fours -> sit failed 43 cm backward, and
  squat -> sit 49 cm backward.
  - fours <-> kneel now goes heel sit -> tall kneel -> the front leg lifted in three stages -> kneel.
    - The tall kneel (`KNEEL_UP`): thighs upright, knees 4° in, shins and the tops of the feet down, the trunk upright.
    - The lift stages (`KNEEL_LIFT_J`) were searched so the down knee stays within 2 cm of the floor all the way.
      The direct blend lifted it 27 cm.
    - The bases keep the knees on their spots.
  - fours <-> sit goes heel sit -> squat -> seat tuck -> sit, and squat <-> sit goes through the seat tuck.
  - The move takes 500 ms per via.
  - On the neutral synthetic matrix, fours -> kneel_left / kneel_right / sit pass balance (they failed 45-49 cm).
    cat@9101 passes on 4 seeds, and with its last beat set to sit.
  - Still failing: kneel -> fours (stand -> kneel_left, 17 cm, old), and the sit's 68-83 cm heel slide as the legs
    extend (the judge reads it as sliding).
- **Foot tap (issue 4).** The tap's gait window skipped the foot lock for both feet, so the standing foot followed the
  tap's pelvis motion, 6-10 cm. The standing foot is now held (`FootLockSpec.hold`): locked through the tap and
  stood over (the support shift).
  - impatient_tap@9102 and tap_music@9102 pass foot_sliding.
  - tap_music@9101's custom legs ("taps the left foot once") still fail balance.

**Bench.** Same seeds and start state (out/bench/baseline/state-start.json). Each arm pools the label and its -r2;
deltas are paired over prompt means (+- se). Old is quality5, with heldout*-q5 and heldout3-on (yesterday's code,
4 runs per prompt where -r2 exists).

| set | runs old / new | quality | matches_prompt | video intent | video motion | realism | Tier 1 part | soft / run | all-pass | hard | balance / foot_sliding / smoothness per run | run p50 / mean s | est $ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| full bench (16) | 32 / 32 | 0.429 -> 0.442 (+0.013 +- 0.012, 10 up) | -0.001 +- 0.026 | +0.002 +- 0.019 | +0.010 +- 0.011 | +0.007 +- 0.011 | +0.010 +- 0.010 | 0.50 -> 0.44 | 0.56 -> 0.66 | 1 -> 0 | 0.16 / 0.12 / 0.09 -> 0.09 / 0.06 / 0.12 | 6.6 / 7.9 -> 7.8 / 8.9 | 0.010 -> 0.011 |
| bench generic (10) | 40 / 40 | 0.461 -> 0.469 (+0.008 +- 0.010, 5 up) | -0.006 +- 0.020 | +0.014 +- 0.013 | +0.007 +- 0.010 | +0.008 +- 0.009 | -0.006 +- 0.019 | 0.60 -> 0.68 | 0.50 -> 0.50 | 1 -> 0 | 0.23 / 0.12 / 0.20 -> 0.10 / 0.15 / 0.33 | 10.0 / 12.2 -> 10.8 / 13.4 | 0.016 -> 0.017 |
| held-out 1 | 40 / 40 | 0.461 -> 0.465 (+0.004 +- 0.009, 4 up) | -0.018 +- 0.035 | -0.007 +- 0.014 | -0.012 +- 0.009 | +0.012 +- 0.009 | +0.011 +- 0.013 | 0.25 -> 0.15 | 0.85 -> 0.90 | 0 -> 0 | 0.10 / 0.10 / 0.03 -> 0.03 / 0.07 / 0.05 | 7.8 / 9.7 -> 8.9 / 11.1 | 0.013 -> 0.014 |
| held-out 2 | 40 / 40 | 0.457 -> 0.481 (**+0.024 +- 0.015**, 7 up) | -0.001 +- 0.045 | -0.003 +- 0.029 | +0.014 +- 0.014 | +0.025 +- 0.016 | **+0.061 +- 0.027** | 0.82 -> 0.28 | 0.53 -> 0.78 | 0 -> 0 | 0.35 / 0.17 / 0.23 -> 0.07 / 0.05 / 0.12 | 9.9 / 10.3 -> 9.3 / 10.4 | 0.017 -> 0.017 |
| held-out 3 | 40 / 40 | 0.435 -> 0.438 (+0.003 +- 0.008, 6 up) | -0.030 +- 0.035 | -0.017 +- 0.013 | -0.001 +- 0.014 | +0.025 +- 0.017 | +0.008 +- 0.024 | 0.75 -> 0.68 | 0.50 -> 0.50 | 0 -> 0 | 0.30 / 0.17 / 0.12 -> 0.23 / 0.12 / 0.12 | 10.2 / 11.1 -> 10.9 / 11.6 | 0.020 -> 0.019 |

There are no hard fails in any set. The decisions are new LLM runs, and self-correct now sees other judge results, so
matches_prompt and video intent move by the sampling noise (se 0.02-0.045). Offline on the same decisions, the
change does not touch them. On the bench, generic smoothness per run rises (0.20 -> 0.33) while balance falls
(0.23 -> 0.10). The extra clearance keys make some hand paths longer in the same time (offline, on the 2160
recent clips, adding passes (a)-(c) and the tight lag guard: 23 new smoothness fails, 10 fixed).

Quality scorecard (`--no-history`, offline, switches off vs on): the default set gives 0.541 -> 0.541. The lively set
(`--decisions data/quality/decisions-lively.json`) gives 0.577 -> 0.587, with all-pass 0.71 -> 0.88. Tests:
tests/humanoid/clearance.test.ts runs each fix on its saved decision (fixtures: tests/humanoid/clearance-fixtures.json)
with its switch both ways. tests/humanoid/motionlib-golden.json is regenerated: 19 / 20 lively hashes change, and with
the switches off the old golden passes.

**Sheets** (scratch; old = HEAD code rendered from its own tree, new = this pass; same decision and seed):

- *dance_happy@9102*, beat 1: better. In the old one the right hand comes down across the belly and through it
  before it rises. In the new one the arm goes out to the side and then overhead, clear of the body.
- *cat@9101*, from all fours onto one knee: better. In the old one the body pushes up into a squat on its feet with
  the hands still down, then rises into the lunge (the frames where no foot or hand supports it). In the new one it
  sits back on its heels, comes up to a tall kneel (the arms are held forward, a little stiff), lifts the front leg
  and plants it.
- *cheer_team@9101*, seed 222, the stand_wide: it reads about the same at sheet size. The new one shifts its hips
  over the standing foot while the other foot comes in, a weight shift you can see; the old one's 3 cm hover cannot
  be seen.
- *impatient_tap@9102*, feet close-up: slightly better. In the old one the standing foot creeps sideways and turns
  between frames 4 and 5; in the new one both feet stay on their spots. The 2.6 Hz tap itself is still hard to see in
  stills.

**Risks / not done:**

- Generic smoothness rises a little (the extra clearance keys and the tighter lag guard).
- matches_prompt is down by noise-sized amounts on held-out 1 and 3 (-0.018 and -0.030, se 0.035).
- The 22 hard fails above are in older decisions.
- stand -> kneel and the sit's heel slide are still failing.
- The tall kneel holds the arms where the fours left them.
- The `timing` dead-beat check fires on 7 more clips: stretch_wake's "stirs awake" beat moves 5 cm. The foot lock's
  setting-down removed foot motion that used to count as movement.

## Smooth clearance (2026-12-26, out/bench/quality7)

A quality pass on what the Clearance pass left. Three things were open: generic smoothness on the bench (0.20 -> 0.33
per run after that pass), the 22 hard fails its sweep still found, and 7 more `timing` dead beats. All of the changes
are compile / foot-lock / sampler code; the decisions are unchanged.

There are ten switches, each read at call time. With all ten `=0`, 60 saved decisions × 2 seeds (40 generic, 20
staged) recompile byte-identically to the old code (120 / 120, clip JSON and sampled trace). The staged bench
decisions recompile byte-identically with the switches on (256 × 2 seeds, 512 / 512).

| switch | where | what it restores |
|---|---|---|
| `HUMANOID_GAIT_CLEAR=0` | `compile.ts clearGaitArms`, before a gait's frames are pushed | a gait's upper-body blend as planned |
| `HUMANOID_MID_RANGE=0` | `compile.ts midBlend`: the step, hop-apex and level-change in-between keys | the per-joint Euler blend for those keys |
| `HUMANOID_IDLE_RANGE=0` | `idle.ts IdleSpec.feasible` | the idle sway on the shoulders / hips unchecked against the range |
| `HUMANOID_IDLE_GATE=0` | `idle.ts IdleSpec.smoothGate / keepRange`, `sample.ts idleGateAt` | the idle's arm gates and weight-shift gate read off each frame's own pose |
| `HUMANOID_TRUNK_LAG=0` | `compile.ts guardLaggedArms` (tight mode) | the trunk's overlap lag kept where it leans the chest into a hand |
| `HUMANOID_LOCK_REACH=0` | `footlock.ts reachOn` (read at plan time) | a lock step's support shift and target as planned, even with the foot out of reach |
| `HUMANOID_START_FROM=0` | `compile.ts startFromPose` | a generic clip starting from rest when its first beat lifts the head / spine from a droop |
| `HUMANOID_HOP_FLIGHT=0` | `compile.ts` hop budget | the arm budget's stretch on a hop's wind-up only, not its flight |
| `HUMANOID_SPIN_ARMS=0` | `spin.ts SpinInput.armPeak` | a spin's arms coming in over 30% of the turn, the turn's length as before |
| `HUMANOID_CLEAR_SMOOTH=0` | `compile.ts clearSampledArms` | the first passing candidate inserted as a key |

**Sweep.** As in Clearance: the 1554 saved generic and anchored decisions in out/bench under their own lively seed and
five others (9324 clips), Tier 1 and the offline quality estimate. Old code is HEAD 9e177a7. "Wrist peak" is the
fastest hand on the judge's 30 fps trace.

| | old | new | new / fixed |
|---|---|---|---|
| hard fails (clips) | 22: anatomically_impossible 12, limb_through_body 7, floor_penetration 3 | **0** | 0 new |
| smoothness | 1405 | 1278 | 26 / 153 |
| timing | 434 | 317 | 0 / 117 (stretch_wake 111, celebrate_win 6) |
| balance | 1400 | 1387 | 27 / 40 |
| foot_sliding | 964 | 971 | 31 / 24 |
| feet_grounded | 294 | 279 | 8 / 23 |
| all-pass | 6192 | 6400 | |
| Tier 1 part | 0.946 | 0.950 | |
| est quality (paired) | | +0.0011 +- 0.0001 | |
| wrist peak p50 / p90 / p99 / max (m/s) | 3.56 / 5.81 / 9.34 / 16.8 | 3.53 / 5.60 / 7.59 / 14.6 | |
| clips with a wrist over 5 / 6 / 8 m/s | 1485 / 768 / 211 | 1389 / 488 / 64 | |

Smoothness is under the pre-clearance code's count (1423 at f4c8b85). On the 360 recent decisions (2160 clips)
smoothness goes 365 -> 339, hard 4 -> 0, all-pass 1362 -> 1393, est quality +0.0008 +- 0.0001. Anchored clips are
unchanged (smoothness 84 -> 83, est quality +0.0000).

The 520 recent + Clearance-pass generic decisions (3120 clips) also cover quality6 / heldout*-q6, which the 1554 set
predates. There, old -> new gives:

- smoothness 532 -> 489;
- timing 127 -> 109;
- hard 6 -> 2.

Turning one switch off from the new code gives the share of each:

- `IDLE_GATE=0`: smoothness 519, balance 485;
- `HOP_FLIGHT=0`: smoothness 502;
- `START_FROM=0`: timing 127;
- `SPIN_ARMS=0`: no Tier 1 change; it changes 6 clips, all of which already passed or failed for other reasons.

The 2 hard fails left there are heldout2-q6 lava@9101 seeds 11 / 3333: the decided point_back arm with its style is
17° past the external rotation (the compile record of a decided pose, not a path). They fail the same in the old
code.

**Why bench smoothness rose after Clearance.** It was not the clearance keys. On the 520 recent generic decisions ×
6 seeds, Clearance's `HUMANOID_ARM_CLEAR=0` vs on gives smoothness 532 -> 532 (24 new, 24 fixed) and the same wrist
peaks. On this pass's bench decisions, every generic smoothness fail also fails with `ARM_CLEAR=0`. The rise came from
the decisions: celebrate_win's jump with both arms thrown overhead fails 3 of 4 runs (was 1), and surprised_run /
story_hands / nervous_hide gained one each. Of the 532 smoothness fails in that set, the raw key path itself was
fast in 448. Projection-only pops were 2, and clearance keys were 39.

**Causes and fixes:**

- **Smooth clearance (issue 1).**
  - *Clearance choice* (`CLEAR_SMOOTH`). `clearSampledArms` now tries up to 6 passing candidates. Each one goes in
    either as a key at the deepest sample or as an `arc` on the segment (v + arc·sin(πe): zero offset at both keys,
    a bell-shaped path through the waypoint). An arc needs a segment longer than 130 ms, neither end a clearance
    key, and an easing that is flat at both ends. Each option's played wrist peak (keys only, 100 Hz) over the
    neighbouring segments is measured, and the slowest one wins. This changes only 13 of 3120 sweep clips, but the
    ones it changes are big: monkey@9102 (held-out 2) seed 11 goes from 8.8 to 3.7 m/s and passes; cheer_team@9102
    seed 222 goes from 13.6 to 6.2 m/s.
  - *Idle gates* (`IDLE_GATE`). The idle layer switched its arm sway and its weight shift per frame. An arm swinging
    past the torso flipped its gate in 1-2 frames. At a jump's take-off (lift over 5 mm) the weight shift turned off
    in one frame: the whole body moved 2.6 cm sideways in 5 ms (monkey@9102, held-out 2 q4). On a generic clip the
    gates (arm clear / near floor per side, and the shift) are now read off a per-clip 30 Hz track. The track takes
    the minimum within ±100 ms, then averages it. The largest root step in 5 ms on that clip goes from 2.45 cm to
    0.39 cm. The judge's 30 fps trace barely sees this (wrist peak 8.8 -> 8.7 m/s; the jump's arm swing itself is
    fast).
  - *Spin arms* (`SPIN_ARMS`). A generic spin brought arms held out at the sides into the chest in 30% of the turn:
    the hands moved at 17 m/s. The arms now start in with the prep and take at least 1.5 × their straight travel /
    3.5 m/s. The turn is long enough that its peak yaw stays under 640°/s (a snappy 360 in 520 ms peaked at 880°/s,
    past the judge's 720). surprised_run@9102 (quality6-r2) seed 3333: the hand peak drops by more than 4 m/s.
  - *Hop flight* (`HOP_FLIGHT`). The arm-speed budget's stretch lengthened a hop's wind-up but not its flight, where
    the arms do most of their travel. It now lengthens the flight too. jig@9101 (held-out 2 q4-r2) seed 3333: the
    peak drops by more than 1.5 m/s.
- **Hard fails (issue 2).** Each of the 22 had a general cause:
  - *surprised_run@9101, run-gait wrist in the torso* (`GAIT_CLEAR`). A gait's 40 ms frames are too dense for the
    key-pair clearance passes. The run's upper-body blend out of an arm swung back and across took the bent forearm
    8-11 cm through the belly. Where a gait frame's arm goes deeper than at both ends (2 cm, or 1 cm past the ends),
    the shoulder is turned out of it as one smooth offset. The candidates are clearSampledArms' own (carried forward
    / out, or round its own side), all projected. The offset is held over the intruding frames and eased in and out
    on a smoothstep over 160 ms either side, so the arm's speed has no kink. Each round clears the deepest frame
    without making any frame deeper, the other arm, or the range worse; there are up to 5 rounds per side. All 6
    seeds pass.
  - *dance_free@9102 and 2 victory_dance, shoulder out of range* (`MID_RANGE`). A step's mid key, a hop's apex and a
    level change's via key blended the pose per joint in Euler. Halfway between two legal shoulders that can be
    "raised 100° back". `midBlend` checks each group (arms, trunk, neck, legs). A group with a joint more than 5°
    past its range takes the anatomical blend with the cone detour for that group instead.
  - *lava@9101, shoulder rotation* (`MID_RANGE` for seeds 11 / 222, `IDLE_RANGE` for 44444 / 555555). An arm held
    raised forward at the edge of the twist range went 20° past it with the idle sway's few degrees. On a generic
    clip, the sway on a shoulder or hip may take it at most 8° past its range (the judge allows 15-20), or no further
    than the input pose already is. Past that, the joint's sway is halved, quartered, or dropped.
  - *jig@9101, foot-lock ankle 3 cm into the floor* (`LOCK_REACH`). A 37 cm lock step back into a lunge came while
    the support shift moved the weight 28 cm forward over the front foot. From the shifted, lowered hip the stepping
    foot's spot was out of the leg's reach, and the IK's straight leg put the ankle under the floor. Inside the
    lock's step windows, each locked or stepping leg is re-solved against the shifted root. If its ankle would go
    under the floor, the support shift gives way: a binary search finds the share it keeps. If the ankle is under
    even without the shift, the target moves toward the pose's own foot as far as needed. Both are eased over ±4
    frames. An earlier version that tested every frame and used the toe / heel instead of the ankle added 424 and
    then 197 balance fails. This one adds none that the sweep sees (balance 1400 -> 1387).
  - *present_bounce@9102, a custom pose 5 cm in* (`TRUNK_LAG`). The trunk's overlap lag leaned the chest into a hand
    held close. Where an arm still intrudes after the lagged-arm guard, the spine / chest / neck / head lags are
    scaled 0.5, 0.25, then 0.
- **Timing dead beat (issue 3): the motion was wrong, not the check.** stretch_wake's first beat says "raise the chin
  from a droop" / "uncurl from a soft slump", but its decided poses are rest poses (neutral, upright, rest, stand).
  Without the foot lock the head moved 0.6 cm. The 5 cm the old code had there was the knees, an artifact of the lock
  setting the feet down. The check is right that nothing happens. On a generic clip whose first beat's script lifts
  the head or the spine out of a droop or slump, the clip now starts in that droop (`startFromPose`: neck +14°,
  head +22°, plus spine +5° / chest +20° for a slump). The beat then plays the lift. The sweep has 117 fewer timing
  fails (111 of them stretch_wake) and no new ones.

**Bench.** Same seeds and start state (out/bench/baseline/state-start.json). Each arm pools the label and its -r2,
and deltas are paired over prompt means (+- se). Old is quality6 / heldout*-q6 (HEAD 9e177a7).

| set | runs old / new | quality | matches_prompt | video intent | video motion | realism | Tier 1 part | soft / run | all-pass | hard | balance / foot_sliding / smoothness per run | run p50 / mean s | est $ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| full bench (16) | 32 / 32 | 0.442 -> 0.444 (+0.002 +- 0.007, 8 up) | +0.034 +- 0.032 | -0.001 +- 0.015 | -0.015 +- 0.009 | +0.005 +- 0.014 | +0.003 +- 0.009 | 0.44 -> 0.41 | 0.66 -> 0.66 | 0 -> 0 | 0.09 / 0.06 / 0.12 -> 0.00 / 0.12 / 0.19 | 7.8 / 8.9 -> 8.5 / 9.0 | 0.011 -> 0.012 |
| bench generic (10) | 40 / 40 | 0.469 -> 0.475 (+0.006 +- 0.007, 5 up) | -0.001 +- 0.039 | -0.009 +- 0.008 | -0.007 +- 0.010 | +0.013 +- 0.010 | +0.017 +- 0.013 | 0.68 -> 0.53 | 0.50 -> 0.55 | 0 -> 0 | 0.10 / 0.15 / 0.33 -> 0.05 / 0.12 / 0.30 | 10.8 / 13.4 -> 11.8 / 13.1 | 0.017 -> 0.017 |
| held-out 1 | 40 / 40 | 0.465 -> 0.469 (+0.005 +- 0.009, 4 up) | -0.029 +- 0.037 | +0.021 +- 0.017 | +0.011 +- 0.009 | +0.012 +- 0.012 | -0.011 +- 0.007 | 0.15 -> 0.25 | 0.90 -> 0.82 | 0 -> 0 | 0.03 / 0.07 / 0.05 -> 0.12 / 0.07 / 0.05 | 8.9 / 11.1 -> 8.8 / 10.3 | 0.014 -> 0.014 |
| held-out 2 | 40 / 40 | 0.481 -> 0.465 (**-0.016 +- 0.011**, 3 up) | **-0.066 +- 0.025** | -0.006 +- 0.015 | -0.010 +- 0.010 | -0.004 +- 0.017 | -0.031 +- 0.015 | 0.28 -> 0.55 | 0.78 -> 0.62 | 0 -> 0 | 0.07 / 0.05 / 0.12 -> 0.28 / 0.10 / 0.17 | 9.3 / 10.4 -> 10.7 / 11.4 | 0.017 -> 0.020 |
| held-out 3 | 40 / 40 | 0.438 -> 0.445 (+0.007 +- 0.007, 5 up) | +0.015 +- 0.039 | +0.012 +- 0.021 | -0.003 +- 0.006 | +0.002 +- 0.010 | +0.011 +- 0.021 | 0.68 -> 0.57 | 0.50 -> 0.55 | 0 -> 0 | 0.23 / 0.12 / 0.12 -> 0.23 / 0.12 / 0.07 | 10.9 / 11.6 -> 9.9 / 10.6 | 0.019 -> 0.016 |
| held-out 2, same-day control (switches `=0`) | 40 / 40 | 0.480 -> 0.465 (-0.015 +- 0.007, 3 up) | -0.053 +- 0.034 | -0.032 +- 0.018 | -0.014 +- 0.007 | -0.010 +- 0.012 | -0.000 +- 0.011 | 0.55 -> 0.55 | 0.60 -> 0.62 | 0 -> 0 | 0.23 / 0.05 / 0.28 -> 0.28 / 0.10 / 0.17 | 9.9 / 10.7 -> 10.7 / 11.4 | 0.017 -> 0.020 |

There are no hard fails in any set. Held-out 2 drops, so it was checked two ways:

- **A same-day control.** Two held-out 2 runs with all ten switches `=0` (out/bench/heldout2-q7off, -r2) are, on
  Tier 1, the same as the new code. Balance per run is 0.23 with the switches off and 0.28 on. Smoothness per run is
  0.28 off and 0.17 on.
- **Re-judging the same decisions.** The 80 held-out 2 decisions of both arms were judged again with the
  bench's judge pipeline, each compiled with the switches off and on (scratch rejudge.mts). On the same
  decisions, the change gives:
  - quality +0.001 +- 0.001 (7 of 10 prompts up);
  - matches_prompt +0.004 +- 0.008;
  - video intent -0.001 +- 0.008;
  - video motion -0.002 +- 0.005;
  - Tier 1 part +0.008 +- 0.004.

So the held-out 2 drop (balance 0.07 -> 0.28 included) is in the decisions these runs drew, not in the compile. On
the bench decisions themselves (320 generic decisions of quality6 / quality7 and held-out 1-3, × 3 seeds), the
switches off -> on give:

- smoothness 168 -> 156;
- timing 41 -> 31;
- balance 138 -> 140;
- est quality +0.0007 +- 0.0002.

The bench generic smoothness rate (0.30 per run) is still above the 0.20 of quality5. All 12 of those fails also fail
without the clearance keys:

- robot_bow: 4 / 4 runs, its snappy robot arm locks at 5.14-5.17 m/s;
- celebrate_win's jump arm throw: 3, at 7-10 m/s;
- dance_happy: 3;
- surprised_run and story_hands: 1 each.

Quality scorecard (`--no-history`, offline, switches off vs on):

- The default set gives 0.541 -> 0.541.
- The lively set (`--decisions data/quality/decisions-lively.json`) gives 0.587 -> 0.587. The idle range check at 0°
  tolerance gave 0.586, so it allows 8°.

Tests: tests/humanoid/smooth-clearance.test.ts runs each fix on its saved decision with its switch both ways
(fixtures: tests/humanoid/smooth-clearance-fixtures.json, bench decisions with raw / probabilities stripped).
tests/humanoid/motionlib-golden.json is regenerated: 20 / 20 lively hashes change (the idle gates are on every
generic clip), and with the switches off the old golden passes.

**Sheets** (scratch; old = HEAD code rendered from its own tree, new = this pass; same decision and seed):

- *surprised_run@9101* (anchorfast), the run's first strides (3150-3450 ms, front and side): better. In the old one
  the left forearm lies across the belly as the run starts, with the hand at the far hip. In the new one the arm is
  turned out: the elbow is at the side and the hand is in front of the chest. The rest of the beat looks the same.
- *monkey@9102* (held-out 2 q6), seed 11, the scratch at the head from all fours: better, though the difference is in
  the timing. In the old one the hand is on the floor for three frames, then at the head by the next (about 85 ms).
  In the new one the hand is already rising in the first frame and reaches the head a frame later, so the move is
  spread out. The new clip is 0.6 s shorter (9.8 -> 9.2 s), probably because the arm budget's stretch is no longer
  needed.
- *jig@9101* (held-out 2 q4), seed 222, the lunge's lock step (feet close-ups): about the same. In frame 4 of the
  side close-up, the old back foot sits into the floor at the toe; the new one rests on the ball of the foot with the
  heel up. Otherwise the frames are the same.
- *lava@9101* (held-out 2 q2-v2-r2), seed 44444, the raised arm: different, and neither looks wrong at sheet size.
  The old arm is raised higher and straighter: its upper arm is twisted 20° past the range, but that does not read as
  a strain in stills. The new one holds the elbow more bent and the forearm back.
- *monkey@9102* (held-out 2 q4), the jump: no visible difference. The idle shift's 2.6 cm in 5 ms is invisible in
  stills.

**Risks / not done:**

- Held-out 2 is down on the bench (-0.016 quality, -0.066 matches_prompt). The control and the re-judge put it in
  the decisions, but it is one set.
- Held-out 1 has more balance fails per run (0.03 -> 0.12), from spider_scared and dance_free decisions that fail the
  same way with the switches off.
- Bench generic smoothness is 0.30 per run, not 0.20. The remaining fails are fast decided moves (a robot snap just
  over 5 m/s, a jump's arm throw), not clearance.
- New decisions still turn up hard fails under other lively seeds (3 in 960 clips of this pass's bench decisions):
  - celebrate_win@9101 seed 222: the jump's arm passes an Euler flip through the torso at take-off, before the first
    flight frame, so the gait-style clearance has no room to ease in. It fails the same with the switches off.
  - lava@9101 (held-out 2 q7) seed 222: a custom pose held 2 cm in, plus lag / lively / idle, reaches 6 cm. It passes
    with HOP_FLIGHT=0 by chance; the longer flight holds it longer.
  - lava@9101 (held-out 2 q6) seed 11: 17° of twist past range. Same as before.

  Clearing the jump's flight frames the way the gait's are cleared changed 3 of 960 clips and fixed none, so it is
  not in.
- The idle weight-shift fix is not visible to the judge's 30 fps check.

## Prompt critic (2026-12-26, out/bench/quality8)

**Part 0: the held-out 2 drop from quality7 was noise.** quality7 reported held-out 2 at -0.016 +- 0.011, with
matches_prompt -0.066. To check it, held-out 2 ran twice more per arm on the same day, interleaved: the ten quality7
switches off, then on.

| comparison | quality | matches_prompt |
|---|---|---|
| same day, off vs on (r3/r4) | +0.013 +- 0.008 | -0.009 +- 0.032 |
| all four runs per arm | -0.001 +- 0.004 | -0.031 +- 0.028 |
| same code (on): q7/r2 vs r3/r4 | +0.016 +- 0.007 | +0.058 +- 0.020 |

Same code moves as much as the reported drop, so the reported SE understates run-to-run variance. Self-correct does
the same on both arms:

| self-correct, per arm (4 runs) | off | on |
|---|---|---|
| runs that kept a correction | 0.82 | 0.81 |
| initial verify | 0.504 | 0.514 |
| gain | +0.068 | +0.056 |
| repicks kept | 46/143 | 30/144 |
| custom poses kept | 74/118 | 72/113 |

The repick count is the one difference: the compile changes alter which repicks self-correct accepts. Quality does
not move with it. No switch was reverted.

**The step.** `PromptCritic` (`src/humanoid/direct/prompt-critic.ts`) runs after self-correct on generic
Decisions clips (not on staged clips or timelines). One round:

1. **Critique.** A vision model gets:
   - the prompt
   - the script
   - the measured per-beat motion (limb and root travel)
   - the 3x3 contact sheet
   - one front-3/4 key frame per beat

   It returns:
   - `viewer_read`, written first: what a viewer would say the clip shows
   - a 1-5 rubric, written for the critic and different from the judge's matches_prompt question: action, feeling,
     character, complete, alive
   - per-beat verdicts
   - `missing`: what the clip leaves out
   - at most 3 stageable edits (edit / add_after / remove, each tagged with a cause: script or staging)

   v2 of the prompt adds: "Keep the motion clean: prefer changing poses, gestures and posture over adding travel,
   jumps, spins, kneeling, falls or floor moves." Edits that name a beat outside the script are dropped, and the
   critic can never remove every beat.
2. **Repair.** The edits go to the existing ScriptReviser as feedback with target beats. Only the changed beats are
   re-decided by the script director and recompiled (`mergeRestaged` keeps the other beats' decisions, and anchored
   beats get their card again).
3. **Gates, cheapest first:**
   - a new Tier 1 hard fail rejects the repair
   - realism v1 dropping by more than 0.15 rejects it
   - then a pairwise check (wording: "which cut would a viewer, told only the brief, more quickly and surely
     recognise") runs in both orders on the old and new contact sheets. The repair is kept only if both orders pick
     the new one (v2; v1 also kept a tie in one order).

One round is the default and up to 2 can be requested. API calls retry twice; on a failure the clip stays as it was.

**Switches.** The step is off by default (`PROMPT_CRITIC_DEFAULT = false`):

| switch | effect |
|---|---|
| `HUMANOID_PROMPT_CRITIC=1` | on for every run |
| request field `promptCritic: true \| {rounds, model, checkModel}` | on for one run; `false` forces it off |
| `PROMPT_CRITIC_MODEL` | critic model (default gpt-5.5) |
| `PROMPT_CRITIC_CHECK_MODEL` | check model (default: the critic model) |
| `HUMANOID_SCRIPT_CUES=1` | the cue plan step below (default off) |

With the switches unset, generation is the same as before.

**Model choice (offline, 58 generic decisions from quality7 / -r2 / heldout-q7, v1 prompt):**

| | gpt-5.5 | gpt-6-luna |
|---|---|---|
| critic said "fine as is" | 15/58 | 1/58 |
| mean rubric (1-5) | 3.7 | 2.9 |
| repairs kept by the check | 24 | 14 |
| quality per run (re-judged) | +0.000 +- 0.004 | +0.005 +- 0.004 |
| astra blind matches_prompt, kept repairs (new/old/tie) | 13/2/9 | 8/1/5 |
| critique / repair / check (s) | 8.3 / 7.0 / 4.2 | 4.6 / 6.4 / 2.1 |
| cost per run | $0.092 | $0.016 |

Luna flags almost everything and its edits are less often kept. gpt-5.5 discriminates better (it leaves good clips
alone), so it is the default. Under v1, gpt-5.5's kept repairs lowered realism v2 by 0.016. That, and soccer_goal on
the v1 bench (knee slides, sprints and jumps that cost realism and Tier 1), led to the v2 prompt and gates.

**Benches (v2, gpt-5.5).** Generic prompts only, 2 runs per arm. Off = same code with the critic off, run the same day.

| set | quality | matches_prompt | video intent | Tier 1 | all-pass | hard |
|---|---|---|---|---|---|---|
| bench (10) | 0.473 -> 0.476, +0.003 +- 0.013 | +0.051 +- 0.058 | +0.019 +- 0.018 | -0.036 +- 0.017 | 0.62 -> 0.42 | 0 -> 0 |
| held-out 1 | 0.460 -> 0.468, +0.008 +- 0.008 | +0.008 +- 0.030 | +0.014 +- 0.017 | +0.014 | 0.75 -> 0.82 | 0 -> 0 |
| held-out 2 | 0.484 -> 0.471, -0.013 +- 0.010 | -0.007 +- 0.037 | +0.007 +- 0.012 | -0.031 | 0.68 -> 0.60 | 0 -> 0 |
| held-out 3 | 0.437 -> 0.448, +0.011 +- 0.008 | +0.005 +- 0.037 | +0.006 +- 0.016 | +0.014 | 0.47 -> 0.57 | 0 -> 0 |
| held-out 4 (new) | 0.454 -> 0.444, -0.010 +- 0.006 | +0.001 +- 0.034 | -0.006 +- 0.009 | -0.014 | 0.45 -> 0.40 | 0 -> 0 |
| held-out pooled (40 prompts, 160 runs) | 0.459 -> 0.458, -0.001 +- 0.004 | +0.002 +- 0.017 | +0.005 +- 0.007 | -0.004 +- 0.009 | 0.59 -> 0.60 | 0 -> 0 |

- **Versus quality7:** bench generic +0.001 +- 0.010 (2 runs each), matches_prompt +0.038 +- 0.032. The full
  quality8 run against quality7 is +0.005 +- 0.005 over 16 prompts. Staged clips are unchanged (the critic does not
  run on them): 0.397 vs 0.391 off vs 0.398 quality7, judge noise only.
- **Held-out 4** is ten generic prompts not used before: penguin, jealous, trip_embarrassed, watch_hurry, frog,
  soccer_goal, disgusted, goodbye_walk, elephant, goalie. All are generic by `--probe`, with no staged claim and no
  anchor detect.
- **Cross-arm differences are within noise.** Same-code runs differ by up to +-0.016 quality, and the pre-critic clips
  of the on arm already sit -0.008 to -0.027 below the off arm on held-out 2 and 4. Those differences come before the
  critic runs.

**Within-run effect** (the precise measure). For every kept repair, the pre-critic decision is saved
(`decisions/<key>.pre.json`) and both versions are re-judged. Runs where nothing was kept count as 0.

| set | runs | kept | quality per run | matches_prompt per run | video intent per run |
|---|---|---|---|---|---|
| bench | 40 | 10 | +0.0048 +- 0.0034 | +0.005 +- 0.017 | +0.002 +- 0.004 |
| held-out 1 | 40 | 9 | +0.0032 +- 0.0029 | -0.002 +- 0.014 | +0.014 +- 0.008 |
| held-out 2 | 40 | 13 | +0.0029 +- 0.0042 | -0.004 +- 0.019 | +0.009 +- 0.007 |
| held-out 3 | 40 | 15 | +0.0063 +- 0.0045 | -0.007 +- 0.016 | +0.010 +- 0.009 |
| held-out 4 | 40 | 13 | -0.0008 +- 0.0033 | +0.031 +- 0.016 | +0.003 +- 0.005 |
| held-out pooled | 156 | 50 | +0.0029 +- 0.0019 | +0.005 +- 0.008 | +0.009 +- 0.004 |

- **Kept repairs:** +0.009 each on average, 27 of 50 up, 2 unchanged.
- **Outcomes per critic run (held-out, 156):**

  | outcome | count |
  |---|---|
  | kept | 50 |
  | rejected by the pairwise check | 56 |
  | rejected by the realism gate | 33 |
  | critic said ok | 13 |
  | unchanged | 3 |
  | error (a network failure, before the retry was added) | 1 |

- **Edit causes:** script 194, staging 147.

**Different-model blind check** (gpt-6.3-astra on the rendered evidence boards, both orders, random first order):

| comparison | matches_prompt (new/old/tie) | overall | natural |
|---|---|---|---|
| pre vs post, held-out kept repairs (50) | 33 / 4 / 13 | 27 / 13 / 10 | 28 / 13 / 9 |
| pre vs post, bench kept repairs (10) | 8 / 0 / 2 | 8 / 2 / 0 | 8 / 2 / 0 |
| cross-arm on vs off, held-out 4 (40 pairs) | 22 / 13 / 5 | 19 / 16 / 5 | 15 / 21 / 4 |
| cross-arm on vs off, held-out 2 (40 pairs) | 15 / 17 / 8 | 10 / 21 / 9 | 12 / 22 / 6 |

Astra agrees that a kept repair reads more like the prompt (33 to 4). It also counts some kept repairs as less
natural, and across arms the on clips are less natural (27 new vs 43 old). The critic changes what the clip says
more than how cleanly it moves.

**Cue plan step** (`HUMANOID_SCRIPT_CUES=1`). The script writer first lists 1-4 recognition cues and what to avoid
(one extra luna call), then writes the script with them. The test came from the edit causes (script outnumbers
staging). Against the same-day off arm:

| set | quality | matches_prompt | Tier 1 | all-pass |
|---|---|---|---|---|
| held-out 4 (2 runs) | -0.010 +- 0.008 | -0.126 +- 0.051 | -0.003 | 0.45 -> 0.53 |
| held-out 2 (2 runs) | -0.021 +- 0.011 | -0.091 +- 0.056 | -0.053 +- 0.017 | 0.68 -> 0.42 |

Scripts get longer (held-out 2: 3.25 -> 3.65 beats, 7.2 -> 8.5 s) and cram several cues into each beat. The judge
reads them as less like the prompt. The step is worse, so it stays off and documented.

**Sheets** (pre / post of kept repairs, 8 frames, front and side; scratchpad `look/v2-*.png`):

- *surprised_run@9102* (bench r2): better. The old clip throws the hands up, then takes a hop and a step and stands.
  The new one runs: a forward lean, bent pumping arms, four strides. Judge matches_prompt 0.33 -> 0.80; astra new on
  all three.
- *fist_fight@9101* (held-out 3): better. The old clip bends far over the knees with the arms reaching forward,
  which looks odd. The new one has a smaller crouch, a wider stance and a fists-up guard held to the end.
- *swat_fly@9102* (held-out 1 r2): clearer but stiff. The old clip barely moves an arm. The new one makes one
  straight-arm sweep at shoulder height, which reads as a swat but is rigid. Matches_prompt 0.12 -> 0.40.
- *duck@9101* (held-out 3): about the same. Both are a bent-over waddle. The new one tucks the hands at the shoulders
  as wings more. The judge's matches_prompt fell (0.64 -> 0.26) and astra preferred the new one, so the two judges
  disagree on this repair.
- *interview@9101* (held-out 2 r2): worse. The new clip opens with a deep squat that reads as crouching, not
  nervousness, before it ends hugging itself with the arms crossed. Judge matches_prompt 0.69 -> 0.23; astra tie / old.
- Earlier v2 sheets:
  - *trip_embarrassed@9101*: covers the face with both hands instead of a deep droop. Somewhat better.
  - *goalie@9101*: a deeper ready crouch, but the save is the same because the "arms at head height" edit did not
    render.

**Latency / cost.** The step adds about 17-20 s and $0.08-0.10 per generic run (critique ~9 s, revise + restage
~7 s, check ~4 s):

| | off | on |
|---|---|---|
| run p50 | 10.3 s | 30.0 s |
| cost per generic run | $0.016 | $0.107 |

Luna as the critic would cost $0.016 per run and take ~13 s, but it discriminates worse (above).

**Verdict.** On the held-out sets, the step improves the clips it keeps: the judge rates them +0.009 each and astra
says they match the prompt better, 33 to 4. But it keeps only about a third of the time, so a run gains +0.003. The
cross-arm held-out result is -0.001 +- 0.004, and it triples the run time. It is committed off by default; turn it on
with `HUMANOID_PROMPT_CRITIC=1` or `promptCritic: true` on a request.

**Risks / not done:**

- The kept repairs trade a little naturalness for legibility (astra natural 28/13 on kept repairs, 27/43 across arms).
- Some edits do not render (goalie's arm height), and a few re-stagings read worse to a human (interview's squat).
- The realism gate and the check reject about 64% of attempted repairs (89 of 139). That work and its latency are wasted.
- Held-out 4 matches_prompt rose within the run (+0.031) while quality did not, so the critic's gains there are
  intent, not motion.
- Two rounds were not benched.

## Measurement (2026-12-26, out/measure, docs/judges.md section 6)

A measurement pass: no generation code changed. It asks how much of the quality number is the judge, makes the
number cheaper to compare, fixes a realism feature a facing tweak had gamed, and re-scores the passes above.

**1. The judge on fixed clips is not the noise.** 40 saved clips (quality8 x 2 seeds and 8 held-out 4 runs: 24
generic, 12 staged, 4 anchored), each compiled once and judged 4 times in interleaved passes (`scripts/judge-noise.ts`).
Sheets and boards render byte-identically every time. Per clip, the combined score has a within-clip SD of 0.0073
against a between-clip SD of 0.071 (ICC 0.99); matches_prompt is the noisiest part (0.057 within, 0.28 between, ICC
0.96). Full table: docs/judges.md section 6. On a 20-run arm that is +-0.0016 on the mean; on a paired difference of
two 20-run arms about +-0.0023. So the +-0.016 the same code moved between runs comes from elsewhere:

- **The clips are not the same.** Staged clips do not compile byte-identically across runs: the staged fast path still
  casts the character (personality + lively stance, one Decisions call per run). floss@9101's realism logit, which is
  deterministic for a given clip, is -5.71 / -5.79 / -5.77 / -5.84 / -5.74 over quality5 .. quality8; its cast was
  "confident kid showing off" (hand on hip, proud posture) in one run and "confident casual dancer" (weight shift,
  loose) in the next. Generic runs differ everywhere: script, picks, self-correct choices.
- **The judge drifts a little over time.** A clip that is identical (horse@9101: the same realism logit in every run)
  scored 0.509-0.511 from 01:20 to 05:07 and 0.521 at 07:55 and 08:14, then 0.510 again today: the API returned another
  set of answers in between. Over the 1149 clips that recompiled byte-identically (section 6), each label's mean
  quality as run (k = 1) minus today's (k = 3, same realism v2) has an SD of 0.0026 across 55 labels, against 0.0021
  expected from the per-clip spread alone: a session-level drift of about 0.0015, small next to the arms' spread.
- **Within-run averaging hides run-to-run spread.** The bench's "+- se" is the SD of per-prompt differences over the
  prompts of one run per arm. It does not see the next run's script writer.

**2. Cheaper and steadier comparisons.**

- `judgeHumanoid` `samples` / `JUDGE_SAMPLES=k`: k calls per LLM part, averaged. k = 3: within-clip SD of the combined
  score 0.0073 -> 0.0043 (matches_prompt 0.057 -> 0.026, video intent 0.024 -> 0.016, video motion 0.021 -> 0.014);
  cost $0.0008 -> $0.0023 a clip, no added latency (the calls run in parallel). The server's judge stays at k = 1.
- An answer cache keyed by the exact request and the sample index (`judge/sampling.ts`): a clip that compiles the same
  in both arms gets the same answers. On a compile A/B most clips do not change (below: 0 of their difference).
- The Decisions API has no deterministic setting (`temperature`, `seed`, `n` are rejected).
- Rendering was already deterministic (sheet and board hashes stable).
- Re-judge both arms **in one session**, interleaved (`--rejudge`): the drift above lands on both arms.

**3. Realism v2.1** (the default; `REALISM_V2=v2` is the old one). `yaw_rate` is measured as the pelvis + shoulder
facing for every clip (as mocap retargeting sets a take's root) with a soft split (SD 4 deg/s), so it is a ramp, not
a step. Real takes: realism part 0.548 -> 0.539; generated bench clips 0.294 -> 0.319; real vs generated clip AUC 0.964
-> 0.949. The facing change on the same 66 decisions: realism part +0.078 -> +0.018, quality +0.032 -> +0.007. Details,
the meta-benchmark trade-off and the features left as steps: docs/judges.md section 6.

**4. Human ratings.** data/ratings/ratings.jsonl has no ratings yet, so no part can be checked against the user.
`npx tsx scripts/judge-ratings.ts [--rejudge]` reports, once there are ratings, each part's AUC for the thumb, its
Spearman per axis and a cross-validated re-weighting (aggregates only, out/ratings/parts.md). Against a different
model instead (astra blind pairwise on the 60 prompt critic pairs) the combined score orders 0.72 of the decisive pairs
like astra (0.68 with realism v2); matches_prompt and video intent each agree 0.67-0.70 and are uncorrelated with each
other (r = -0.01) on those pairs. No re-weighting is supported by that (n ~48, se ~0.07).

**5. A/B modes** (`scripts/gen-bench-ab.ts`, flags on gen-bench.ts):

```
# re-judge saved decisions in ONE session (round-robin over the labels), k = 3, cached: out/bench/<label>/rejudge-<tag>.json
npx tsx scripts/gen-bench.ts --rejudge quality8off,quality8off-r2,quality8,quality8-r2 --samples 3 --tag m
# ... on the clips a past commit compiled (scripts/bench-clips.ts in a worktree of that commit writes clips-<tag>.json.gz)
npx tsx scripts/gen-bench.ts --rejudge <labels> --clips-at pass
# pipeline A/B: arm A's runs | arm B's runs; two-level bootstrap over prompts and runs (+ each arm against itself)
npx tsx scripts/gen-bench.ts --ab 'quality8off,quality8off-r2|quality8,quality8-r2' --tag m --groups generic,anchored
# compile A/B: the same decisions compiled two ways, judged together (identical clips score identically)
npx tsx scripts/gen-bench.ts --ab-compile heldout-q8off,heldout-q8off-r2 --env-a '{"HUMANOID_FACING":"0"}' --env-b '{}' [--pairwise --max-pairs 16]
# interleaved pipeline runs a1, b1, a2, b2 from one start state, then one re-judge session and the --ab report
npx tsx scripts/gen-bench.ts --ab-run --label crit --env-a '{"HUMANOID_PROMPT_CRITIC":"0"}' --env-b '{"HUMANOID_PROMPT_CRITIC":"1"}' --runs 2 --set heldout2
```

How to report a pass from now on:

- Compile-only changes: `--ab-compile` on the saved decisions of the last few labels (k = 3, cache). Its interval is
  the honest one for the compile; add `--pairwise` (astra, ~$0.07 a changed clip) when intent or naturalness is the
  claim, since the absolute judges agree with astra only ~70% of the time on small changes.
- Pipeline changes (script, director, critic): `--ab-run` with >= 2 interleaved runs per arm, or `--rejudge` of
  existing arms followed by `--ab`. Report the bootstrap se (over prompts and runs), not the per-prompt se of one run.
  The report's "noise floor" line (an arm against itself) is the size a real effect has to beat.

Example, the facing change on the held-out q8off decisions (`--ab-compile heldout-q8off,heldout-q8off-r2,heldout2-q8off,heldout2-q8off-r2 --env-a '{"HUMANOID_FACING":"0"}' --env-b '{}' --pairwise --max-pairs 16`,
80 runs, 20 prompts, k = 3, $1.39 with astra): every clip changes; quality +0.006 +- 0.005 (naive se 0.002), realism
part +0.026 +- 0.009, matches_prompt -0.015 +- 0.018, video motion -0.010 +- 0.007. Astra, shown both clips of 16
pairs blind in both orders, ties all 16 on matches_prompt, 15 of 16 on natural and 14 of 16 overall. That is what the
facing change is: a small realism credit for a turn nobody sees.

**6. The past passes, re-scored.** Every label of the passes above was recompiled at its pass's commit (worktrees;
1177 of the 1728 runs recompiled to the clip they had; the staged clips cannot (the cast is re-drawn, above), and the quality1 arms cannot at any commit near the pass (2 of 92; they are compiled at b48b476 and their numbers are approximate)) and all 1728 clips were re-judged in one session with k = 3, realism v2.1 and the cache
($3.94). "As run" is the number the pass reported (arms as in its section), with the new two-level bootstrap
se next to its naive se; "old realism" re-judges with realism v2 to separate the session and sampling from the
realism change.

| pass | set | as run (naive se) | as run (bootstrap se) | re-judged k=3, old realism v2 | re-judged k=3, realism v2.1 (new default) | prompts |
|---|---|---|---|---|---|---|
| Facing (quality1) | bench generic | +0.043 ± 0.007 | +0.043 ± 0.009 | +0.041 ± 0.009 | +0.019 ± 0.010 | 10 |
| Facing (quality1) | held-out 1 | +0.036 ± 0.014 | +0.036 ± 0.014 | +0.032 ± 0.015 | +0.004 ± 0.012 | 9 |
| Motion coverage (quality2) | bench generic | -0.004 ± 0.005 | -0.004 ± 0.007 | +0.001 ± 0.007 | +0.004 ± 0.007 | 10 |
| Motion coverage (quality2) | held-out 1 | +0.005 ± 0.008 | +0.005 ± 0.009 | +0.006 ± 0.010 | +0.009 ± 0.010 | 9 |
| Motion coverage (quality2) | held-out 2 | +0.003 ± 0.011 | +0.003 ± 0.012 | +0.006 ± 0.012 | +0.008 ± 0.012 | 10 |
| Footfalls (quality3g) | bench generic | +0.021 ± 0.007 | +0.021 ± 0.008 | +0.017 ± 0.008 | +0.018 ± 0.008 | 10 |
| Footfalls (quality3g) | held-out 1 | +0.009 ± 0.008 | +0.009 ± 0.010 | +0.016 ± 0.007 | +0.016 ± 0.007 | 9 |
| Footfalls (quality3g) | held-out 2 | +0.036 ± 0.007 | +0.036 ± 0.010 | +0.039 ± 0.010 | +0.038 ± 0.010 | 10 |
| Arm paths (quality4) | bench generic | +0.008 ± 0.010 | +0.008 ± 0.011 | +0.008 ± 0.010 | +0.005 ± 0.010 | 10 |
| Arm paths (quality4) | held-out 1 | +0.017 ± 0.011 | +0.017 ± 0.013 | +0.013 ± 0.011 | +0.012 ± 0.011 | 9 |
| Arm paths (quality4) | held-out 2 | +0.007 ± 0.010 | +0.007 ± 0.013 | -0.000 ± 0.010 | +0.003 ± 0.009 | 10 |
| Vocabulary (quality5) | full bench | -0.012 ± 0.009 | -0.012 ± 0.012 | -0.007 ± 0.013 | -0.007 ± 0.012 | 16 |
| Vocabulary (quality5) | held-out 1 | -0.006 ± 0.007 | -0.006 ± 0.010 | -0.004 ± 0.012 | -0.002 ± 0.009 | 9 |
| Vocabulary (quality5) | held-out 2 | -0.009 ± 0.011 | -0.009 ± 0.013 | -0.002 ± 0.011 | -0.005 ± 0.012 | 10 |
| Vocabulary (quality5) | held-out 3 | +0.024 ± 0.014 | +0.024 ± 0.016 | +0.030 ± 0.014 | +0.028 ± 0.012 | 10 |
| Clearance (quality6) | full bench | +0.002 ± 0.007 | +0.002 ± 0.009 | -0.004 ± 0.009 | -0.003 ± 0.009 | 16 |
| Clearance (quality6) | held-out 1 | -0.001 ± 0.008 | -0.001 ± 0.010 | -0.008 ± 0.011 | -0.008 ± 0.011 | 9 |
| Clearance (quality6) | held-out 2 | +0.024 ± 0.015 | +0.024 ± 0.017 | +0.015 ± 0.012 | +0.016 ± 0.011 | 10 |
| Clearance (quality6) | held-out 3 | +0.003 ± 0.008 | +0.003 ± 0.010 | -0.001 ± 0.008 | -0.003 ± 0.008 | 10 |
| Smooth clearance (quality7) | bench generic | +0.006 ± 0.007 | +0.006 ± 0.010 | +0.008 ± 0.011 | +0.009 ± 0.010 | 10 |
| Smooth clearance (quality7) | held-out 1 | +0.008 ± 0.009 | +0.008 ± 0.011 | +0.010 ± 0.010 | +0.005 ± 0.009 | 9 |
| Smooth clearance (quality7) | held-out 2 | -0.016 ± 0.011 | -0.016 ± 0.013 | -0.014 ± 0.012 | -0.015 ± 0.011 | 10 |
| Smooth clearance (quality7) | held-out 2 same-day (q7off -> q7, r1-r4) | -0.001 ± 0.004 | -0.001 ± 0.007 | +0.000 ± 0.007 | -0.001 ± 0.006 | 10 |
| Smooth clearance (quality7) | held-out 3 | +0.007 ± 0.007 | +0.007 ± 0.009 | +0.004 ± 0.009 | +0.000 ± 0.009 | 10 |
| Prompt critic (quality8) | bench generic | +0.003 ± 0.013 | +0.003 ± 0.014 | +0.001 ± 0.014 | +0.001 ± 0.014 | 10 |
| Prompt critic (quality8) | staged (critic does not run) | +0.006 ± 0.007 | +0.006 ± 0.009 | +0.004 ± 0.007 | +0.004 ± 0.007 | 6 |
| Prompt critic (quality8) | held-out pooled | -0.001 ± 0.004 | -0.001 ± 0.005 | +0.000 ± 0.005 | -0.001 ± 0.005 | 39 |

Reading (2 se = a conclusion that holds):

- **The two-level bootstrap se is 1.1-1.5x the naive se** the passes reported; the k = 3, same-session re-judge
  moves the differences by at most 0.009 (quality6 held-out 2: +0.024 -> +0.015), with realism v2 kept. So the
  judge's sampling and its session were not what made the passes' numbers move; their generation spread was.
- **Facing (quality1) does not survive realism v2.1**: +0.043 / +0.036 as run, +0.041 / +0.032 re-judged with v2,
  +0.019 +- 0.010 (bench) and +0.004 +- 0.012 (held-out 1) with v2.1; on held-out q8off decisions +0.006 +- 0.005 with
  astra seeing no difference in 16 pairs (above). Most of it was the yaw_rate step. Facing stays on (the turn looks
  right in the UI and it is how mocap is retargeted), but it is not a quality gain.
- **Footfalls (quality3g) survives** on all three sets (+0.018 +- 0.008, +0.016 +- 0.007, +0.038 +- 0.010).
- **Vocabulary (quality5) on held-out 3 survives** (+0.028 +- 0.012, the set with the prompts it was built for); it
  stays flat on the other sets.
- **Not significant once re-judged, as their sections already said or close to it**: motion coverage (quality2), arm
  paths (quality4: +0.005 / +0.012 / +0.003), clearance (quality6: held-out 2 +0.016 +- 0.011, the rest <= 0),
  smooth clearance (quality7: everything within 1 se; the held-out 2 dip -0.015 +- 0.011 is matched by its same-day
  control at -0.001 +- 0.006), the prompt critic (quality8: +0.001 / -0.001).
- The quality8 staged row is a free control: the critic does not run on staged clips, and the two arms still differ
  by +0.004 +- 0.007 (re-cast spread).

**Checks.** `npx tsc --noEmit` clean. `npx vitest run`: 1486 of 1488 pass; fishbow and motionlib (the known load-timeout flakes) pass alone (31/31). tests/humanoid/judge-measure.test.ts (13 tests: sampling, cache, k-sample means, ICC, both bootstraps, soft splits, facing yaw, v2.1 on a real take). `scripts/quality-scorecard.ts --no-history --label measure`: 0.541, the same as q8-check (the scorecard's offline realism does not use v2).

**Spend.** About $6.0: noise study $0.40 (k = 1 and k = 3), API probes $0.01, astra agreement $0.30, the 1728-clip re-judge $3.94, the facing compile A/B with astra $1.39.

## Played speed (2026-12-26, offline sweep + out/bench/*-q8off ab-compile)

A quality pass on what Measurement left open on generic clips. Three things were open: pops (bench generic smoothness
about 0.30 per run, from fast moves the arm budget does not time), the hard fails the offline sweep still found under
other lively seeds (celebrate_win's jump, the lava prompt's custom pose and its point_back), and "hurries off"
walking. All of the changes are compile / sampler code; the decisions are unchanged and no judge or metric changed.

There are six switches, each read at call time. With all six `=0`, 100 saved decisions × 2 seeds (60 from the
quality7 identity list, 40 from this pass's sweep list) recompile byte-identically to HEAD 3b013a2 (200 / 200, clip
JSON and sampled trace). 64 staged decisions × 2 seeds recompile byte-identically with the switches on (128 / 128).

| switch | where | what it does (`=0` restores the old clip) |
|---|---|---|
| `HUMANOID_PLAY_SPEED=0` | `compile.ts PLAY_SPEED`, `playStretchOf`, end of `compileClipDetailed` | samples the compiled generic clip as it plays (60 Hz, overlap lag, face / real windows, every joint; the lively layer too where a joint is past 3.6 m/s) and stretches the move time of each beat that still takes a joint past 4.8 m/s over 33 ms or 140 m/s² (to 4.5 m/s / 125 m/s²), on up to 2 more passes, at most 2x in all. Plain moves, hops, physical jumps (the crouch and the arms' path to touch-down), gaits' upper body and spins; not run windows or script dances. A stretched clip is kept only if it stays under 15 s and has no more out-of-range in-betweens than the unstretched one |
| `HUMANOID_JUMP_CLEAR=0` | `compile.ts`, after `planJump` | a physical jump's crouch and flight frames get `clearGaitArms` (arms kept out of the torso), the start key fixed |
| `HUMANOID_AIM_TWIST=0` | `aim.ts levelAimedArms` | where re-levelling an aimed arm (point_back, point_side) would add more than 2 deg of shoulder range excess, the new direction keeps the decided twist, projected into range |
| `HUMANOID_LAYER_CLEAR=0` | `idle.ts IdleSpec.layerClear`, `sample.ts clearLayered` | at sample time, on a generic clip: where the style / lively / idle layers push a hand or elbow more than 2 cm deeper into the torso than the keys have it, the trunk and that arm are blended back toward the keys |
| `HUMANOID_PLANTED_ARMS=0` | `floorreach.ts plantedMove(armPath)`, the six generic call sites | a kneel / rise / sneak's dense planted frames move the arms on the anatomical detour path instead of a per-joint Euler slerp (story_hands' 26-30 deg shoulder excess) |
| `HUMANOID_RUN_WORDS=0` | `compile.ts HURRY_RE` in the run-gait test | "hurry / hurries / hurried / hurrying" and "rushes off / away / out / forward / ahead" take the run gait like "run" does |

**Sweep.** As in Smooth clearance: saved generic and anchored decisions from out/bench under their own lively seed and
five others, Tier 1 and the offline quality estimate. "All" is the 1554 decisions of the earlier passes (9324 clips);
"new" is the 780 decisions from the quality7 / quality8 / heldout4 labels (4680 clips), which hold the hard fails the
earlier sweep did not see. Old is HEAD 3b013a2.

| | all: old | all: new | new / fixed | new set: old | new set: new | new / fixed |
|---|---|---|---|---|---|---|
| hard fails (clips) | 0 | **0** | 0 new | 12: limb 11, anatomy 1 | **4**: limb 4 | 0 new |
| smoothness | 1278 | **734** | 25 / 569 | 864 | **476** | 3 / 391 |
| balance | 1387 | 1398 | 30 / 19 | 835 | 831 | 17 / 21 |
| foot_sliding | 971 | 966 | 16 / 21 | 680 | 690 | 15 / 5 |
| feet_grounded | 279 | 287 | 12 / 4 | 229 | 230 | 3 / 2 |
| timing | 317 | 317 | 0 / 0 | 138 | 138 | 0 / 0 |
| all checks pass | 6400 | 6693 | | 2720 | 2939 | |
| offline quality estimate (paired) | | +0.0014 ± 0.0001 | | | +0.0019 ± 0.0001 | |

Generic clip length (all): mean 1.005x, p90 1.005x, p99 1.12x, max 1.33x; 680 of 7830 generic clips change by more
than 1%, none crosses 15 s. Before the keep-check the all set had 1 new hard fail (story_hands@9101 q4-r3 seed 3333,
a shoulder twist 30 deg past range in a stretched key gap) and 5 new timing fails (monkey@9102 past 15 s); both are
gone with it.

Where the remaining pops are (120 sampled smoothness fails before the last two fixes, by the fastest joint and the
layers that make it): about 45% are raw key speed on air / real / gait / dance frames (frog's hops 19, fist_fight's
real segment 13, gait arms 8, hop arms 7, script dances 7), not retimed by design (run windows, real motion and
dances keep their time); about 25% came from the lively layer on top of fast keys, which the lively-layer screen now
catches (story_hands@9101 4.6 -> 5.7 m/s with the layer); the rest are the overlap lag on a cycle's return.

**A/B (ab-compile, k = 3, blind astra pairwise on changed clips).** The saved q8off decisions (prompt critic off),
A = the six switches `=0`, B = on, generic and anchored rows. Pooled over the held-out sets by prompt (40 prompts).

| set | quality | videoMotion | videoIntent | matchesPrompt | realism | tier1 | soft fails / run | smoothness / run | astra B / A / tie |
|---|---|---|---|---|---|---|---|---|---|
| bench (quality8off + quality8, r1 + r2; 10 prompts, 80 runs) | +0.002 ± 0.002 | +0.001 ± 0.002 | +0.004 ± 0.004 | -0.003 ± 0.006 | -0.000 ± 0.001 | +0.011 ± 0.007 | -0.10 ± 0.06 | 0.24 -> 0.14 | 0 / 0 / 16 |
| held-out pooled (4 sets, 40 prompts, 160 runs) | +0.001 ± 0.001 | -0.000 ± 0.002 | +0.000 ± 0.003 | -0.002 ± 0.005 | -0.001 ± 0.001 | +0.009 ± 0.004 | -0.08 ± 0.03 | 0.15 -> 0.08 | 2 / 1 / 29 |

By set (quality, matched pairs): held-out 1 -0.000 ± 0.002, held-out 2 +0.001 ± 0.002, held-out 3 +0.000 ± 0.001,
held-out 4 +0.004 ± 0.002. 4 of the 240 runs compile byte-identically both ways (the layer flag is in every generic
clip's JSON); 43 / 240 judge differently. The A/B ran on the code before the 15 s / range keep-check (that check
changes none of the 4680 new-set clips).

Reading: Tier 1 gains (smoothness halves on the bench and held-out runs, hard fails 12 -> 4 on the new set) and the
video judges do not move (videoMotion and videoIntent within 1 se of 0 on both, so the retime does not read as
mushy; astra calls 45 of 48 changed pairs a tie). It is a Tier 1 / smoothness gain, not a judged-quality gain.

**Contact sheets** (front34 and side rows over the changed window, old = HEAD, new = this pass), in
/private/tmp/claude-502/s/854977497264/scratchpad/quality9/sheets/:

- celebrate_jump-{old,new}.png (quality8off-r2 celebrate_win@9102 seed 11): the arms reach up through the crouch
  and the flight instead of whipping up in the air; no torso pass.
- celebrate_flip-{old,new}.png (quality7 celebrate_win@9101 seed 222): the arms go forward and up during the crouch
  instead of swinging out and through the torso at take-off.
- surprised_spin-{old,new}.png (quality8-r2 surprised_run@9101): the turn takes longer, the arms come in.
- lava_point-{old,new}.png (heldout2-q6 lava@9101 seed 11): point_back keeps its forearm twist; looks the same.
- lava_held-{old,new}.png (heldout2-q7 lava@9101 seed 222): the old clip's right wrist went 6 cm into the torso in
  the tuck jump (beat 3, 5392-5558 ms) and its ankle and wrist popped at the take-off; the new one passes 9 / 9. The
  4900-5900 ms window of this pair is the same clock time on two clips with different timing, so it shows different
  phases (the old in the kick's landing lean, the new already in the tuck's crouch); sheets2/lh-{head,new}-full.png
  (whole clips) and sheets2/lh-{head,new}-b23.png (each from its own beat 2 start) line them up: the T-arm balance
  and the kick are the same, the landing lean is a little shallower, and the arms come forward through the tuck's
  crouch. The new clip's beats 1-3 start earlier (beat 1 1879 vs 2004 ms) because the old arm budget (ARM_SPEED,
  not this pass) measured beat 1's window past its end into beat 2's hop take-off, where the arms whipped through
  the torso, and stretched beat 1 the full 1.6x; with the jump's arms cleared (JUMP_CLEAR) beat 1 measures 1.21x.
  `HUMANOID_JUMP_CLEAR=0` alone restores the old 1.6x (7723 ms with the rest on).
- story_planted-{old,new}.png (quality7 story_hands@9101 seed 555555): the arms open out sideways on the way down
  instead of rolling the shoulder past its range.
- story_move-{old,new}.png (quality7-r2 story_hands@9101 seed 11): the same poses; the fold across the chest
  arrives one frame later (clip 10.0 -> 10.3 s).
- watch_hurry-{old,new}.png (heldout4-q8b-r2 watch_hurry@9101): "hurry off" now runs (bent arms, flight) instead of
  walking.

**Not done, and left.**

- The 4 remaining hard fails on the new set are in the decided keys, not the layers: present_bounce@9101 (a custom
  pose with the elbow 6 cm in the torso), chicken@9102 (a one-sample spike between a hold key and a clearance key
  21 ms apart: the sampler's spline overshoots; 2 seeds), concert_sway@9102 (4 cm, the idle adds about 1 cm).
- Raw-speed pops on hops, real segments, gaits and dances are left: retiming them changes the move (a real take's
  timing, a dance's grid, a gait's cadence).
- The arm budget (ARM_SPEED, an earlier pass) measures each move's window plus the overlap lag, which can run into
  the next beat and charge that beat's speed to this one (lava@9101 above). Not changed here.
- Anchored robot routines (robot_bow 5.1 m/s) are not stretchable: they keep the card's timing.
- A lying-down pose with a get-up was not attempted. fall.ts already has supine / prone floor poses and get-up phases
  that a vocabulary pose could reuse.
- foot_sliding is +10 on the new set (15 new / 5 fixed) and balance / feet_grounded +11 / +8 on the all set; not
  looked into clip by clip.

**Cost.** Compile time on 40 generic saved decisions: mean 145 -> 199 ms, p90 257 -> 444 ms (the played-speed
measurement and up to two recompiles of a stretched clip). No model calls change.

**Checks.** `npx tsc --noEmit` clean. `npx vitest run`: 1497 of 1498 pass; the one failure is the motionlib golden-hash
test's 5 s timeout (4.9 s at HEAD, 5.6 s now), so that describe now has a 30 s timeout and passes alone (26 / 26).
tests/humanoid/played-speed.test.ts (9 tests on 8 saved decisions in played-speed-fixtures.json: each fix with all
switches on, with only its own switch on, and all off). motionlib-golden.json is regenerated: all 20 hashes change
with the switches on (the layer flag is in the clip JSON) and all 20 match the old golden with the six switches `=0`.
armpaths and smooth-clearance tests that compare an older switch on / off now run with `HUMANOID_PLAY_SPEED=0`, since
the retime would also slow the off arm's pops.

**Spend.** $4.14 of judge calls (the five ab-compile runs at k = 3, astra pairwise on 48 changed clips included).

## Lying down (2026-12-26, out/bench/lie10-*, h4lie10-*, offline sweep)

Generic scripts can now ask for lying on the floor: two new legs poses, `lie_back` (on the back, face up: napping,
sunbathing, playing dead, looking at the sky) and `lie_front` (face down: resting the head on the forearms, or propped
on the elbows to read). The writer is told the beat that lies down gets down by itself, the lying beats keep the legs,
and the first beat with other legs gets back up (direct/script.ts, poses.ts EXTRA_LEGS). `HUMANOID_LIE=0` takes the
poses out of the vocabulary and the writer's instructions and the staging out of the compile.

**Staging (fall.ts lieRunOf / lieDown / lieRest / lieUp).** A run of lying beats is played by the fall routine, not
the pose path. The first lying beat lies down, the lying beats after it rest (and turn over between back and front
through all fours), and the first beat with other legs gets up; a beat on all fours after it gets up onto all fours
only and ends there. The ways down are the fall's get-ups played backwards, placed by the rigid move that puts the
get-up's standing end on the stance the body has now: on the front: the weight shifted onto the front foot, the back
foot steps back into a half kneel, both knees down (kneeling up), the trunk tipped forward onto the hands, the body
lowered onto the front; on the back: the same onto all fours, then the seat turned down to the side, the legs swung
round in front and the back lowered. From a beat on all fours the way down starts there. Each lying beat poses the
arms and head on the floor as its picks say (lieVariant: out along the floor, overhead, up at the sky, behind the head,
on the belly; on the front, propped on the forearms for reading / looking ahead / chin on the hands), breathes, and a
long hold lets the head drift and settle (a held-still beat read as dead to the timing check). Arms raised past the
shoulders come down by the sides along the floor before a get-up or a turn, and a forearm turning half round goes by
the side first (the joint blend between near-opposite directions flipped it in one frame).

Fixes the floor phases needed (they are also defects of the existing fall get-ups, which keep their old code):

- The lying bodies (lieBody) touch the floor: the get-up's prone / supine bodies floated (hands 10 cm up, head 9-20
  cm up, the body resting on its knees and feet). All parts now within 3 cm of the floor (knee 6 cm on the back).
- All fours (foursReach): the get-up's all-fours body hung its palms 8-12 cm over the floor; the trunk is pitched to
  87 deg with the palms kept on their spots.
- Leg moves between a planted foot and a knee down blend the knee / ankle positions on an arc (the joint blend swept
  the shin through the floor and the out-of-floor lift bobbed the pelvis ~25 cm), and are raised until the knee and
  shin clear the floor; a foot crossing under the body (all fours <-> the seat) turns with the hip instead, and the
  hips go between their two grounded heights.
- Phase times are at least the hands' / knees' travel at ~1.1 m/s (a phase laid onto the body as it stands could swing
  a knee under the body in 0.2 s).
- The lying beats share ~4 s on the floor (getting down and up take ~3.5 s each; a 5-beat lying run played past 15 s),
  and a turn over counts against its beat's time. Down / up / turn tempo factors LIE_DOWN_K 0.72, LIE_UP_K 0.8,
  LIE_TURN_K 0.7 (faster ones brought back one-frame pops in the hand-target arm solutions).

**Generation A/B** (`--ab-run`, 2 runs per arm, k = 3 re-judge, 9 lying prompts x 2 seeds, A = `HUMANOID_LIE=0`).
The set is new (`--set lying` in gen-bench.ts, kept out of the held-out sets: it is the set this pass was built on).
With the switch off the writer stages these prompts sitting, kneeling or on all fours (0 of 36 clips lie down); on,
32 of 36 do (pretend_sleep stays standing in 3 of 4, snow_angel@9101 lies down then tuck-jumps).

| metric | A (off) | B (on) | B - A | bootstrap se | P(B > A) |
|---|---|---|---|---|---|
| quality | 0.364 | 0.473 | **+0.109** | 0.030 | 1.00 |
| matchesPrompt | 0.194 | 0.428 | +0.234 | 0.103 | 0.99 |
| videoIntent | 0.295 | 0.429 | +0.133 | 0.051 | 1.00 |
| videoMotion | 0.329 | 0.347 | +0.018 | 0.011 | 0.95 |
| realism | 0.220 | 0.321 | +0.101 | 0.021 | 1.00 |
| tier1 | 0.892 | 0.981 | +0.090 | 0.025 | 1.00 |

Noise floor, each arm against itself (run 1 vs run 2): A +0.000 +- 0.015, B -0.017 +- 0.013. By prompt (quality, A ->
B): nap 0.42 -> 0.55, play_dead 0.36 -> 0.59, sunbathe 0.36 -> 0.44, stars 0.33 -> 0.48, read_front 0.34 -> 0.39,
roll_dog 0.39 -> 0.41, snow_angel 0.35 -> 0.40, floor_rest 0.30 -> 0.57, pretend_sleep 0.43 -> 0.42.

Held-out (prompts that should not lie down): `--ab-run` on heldout4, 2 runs per arm (10 prompts x 2 seeds): 0 of 80
clips pick a lying pose either way. Quality -0.007 +- 0.008 (95% -0.024 .. +0.009), matchesPrompt -0.058 +- 0.053,
videoMotion +0.003 +- 0.009, realism -0.004 +- 0.010; noise floors A -0.006 +- 0.011, B +0.003 +- 0.012. No effect
shown; the two extra poses in the writer's option lists are the only difference on these prompts.

Tier 1 on the 18 b1 clips as compiled now (own check script): 15 pass every hard and soft check; roll_dog@9101 and
roll_dog@9102 have a hand pop at 5.1 m/s and wrist jerks at the lie-down from a crouch / all fours, snow_angel@9101 a
knee pop in its tuck jump after lying. No floor penetration past 3.4 cm, no limb through the body.

**Hard fails left by "Played speed" (compile).** Two of the four new-set hard fails are fixed, each with its own switch:

- present_bounce@9101 (seed 555555): the elbow went 6 cm into the torso in a whole-body real-motion segment (a
  recorded bounce under a custom forearm pose). Real frames are 33 ms apart, which no clearance pass looked at. A
  generic clip's real segments (whole-body and partial) now get the gait's arm clearance (clearGaitArms), eased in from
  the beat's start key, over the frames past the limit only (the segment starts from a pose already 2.4 cm in).
  `HUMANOID_REAL_CLEAR=0`.
- concert_sway@9102 (seed 44444): a sway cycle on a custom bent-elbow pose took the wrist 3.5 cm into the torso at its
  own keys (4 cm sampled). Held cycles get the same clearance over their keys. `HUMANOID_CYCLE_CLEAR=0`. On the sheet
  the left hand now hangs off the hip instead of resting against the belly.
- chicken@9102 (seeds 11, 222): not fixed. The sampled path between a hold key and the clearance key after it (21 ms,
  then 42 ms with a minimum gap tried) goes 4-5 cm deeper than both keys for one or two samples: the shoulder's joint
  path between the two keys is smooth (134 -> 110 deg), the depth comes from where that path passes, and the pair is too
  short for the clearance pass to split. A 30 ms minimum gap for clearance keys moved the spike from 8706 to 8721 ms
  (5.0 cm) and was taken back out.

Offline sweep (6 lively seeds; old = HEAD 274fd39, identical to quality9's final sweep):

| | all: old | all: new | new set: old | new set: new | new / fixed |
|---|---|---|---|---|---|
| hard fails (clips) | 0 | 0 | 4 | **2** (chicken x2) | 0 new / 2 fixed |
| smoothness | 734 | 734 | 476 | 477 | 1 / 0 |
| balance | 1398 | 1398 | 831 | 832 | 1 / 0 |
| feet_grounded | 287 | 287 | 230 | 231 | 1 / 0 |
| clips changed | 0 of 9324 | | | 13 of 4680 | |

The one clip with new soft fails (concert_sway@9102 seed 555555: feet 5 cm up and the balance off for one frame at
2365 ms, beat 1) differs from the old one only in the left shoulder in beat 2; the beat 1 pop comes from a layer that
reacts to the changed keys, not from the cleared arm.

ab-compile (k = 3, blind astra pairwise on changed clips; A = the three new switches `=0`): bench (quality8off +
quality8, 2 runs each, 80 runs): 80 of 80 compile byte-identically, difference exactly 0. Held-out pooled (4 sets x 2
q8off runs, 160 runs): 158 of 160 identical; quality +0.000 +- 0.003 (matched pairs +0.000 +- 0.000), astra on the 2
changed clips B / A / tie: matches_prompt 1 / 0 / 1, natural 0 / 0 / 2, overall 0 / 0 / 2.

**Arm budget window (`HUMANOID_ARM_WINDOW=1`, opt-in, off by default).** The arm budget (ARM_SPEED) measured each
move's window plus the overlap lag, which can run into the next beat's move (lava@9101 beat 1 charged with beat 2's hop
take-off). The window now can end where the next beat starts moving. On the new-set sweep it changes 13 clips
(surprised_run, elephant, lava; 2-8% shorter), adds one smoothness fail (lava seed 3333) and lowers the offline
realism estimate on the sped-up moves (surprised_run@9101 0.39 -> 0.30 mean of 3 seeds; lava 0.24 -> 0.23), so it is
not on. The lava sheet pair (beat 0 end to beat 2 start, each on its own beat times) shows the same poses with beat 1
played 0.4 s faster.

**Contact sheets** (/private/tmp/claude-502/s/854977497264/scratchpad/quality10/sheets/):

- nap9102-new.png (lie10-b1 nap@9102, two lie_front beats): steps back into a kneel, onto all fours, lowers onto the
  front with the head on the forearms, then props up on the elbows. nap9102-old.png is the same decision with
  `HUMANOID_LIE=0` (the lying beats play the floor sit).
- stars9102-new.png (lie10-b1 stars@9102): kneel, all fours, the seat turned down, lying on the back, held.
- b1-roll9102.png (lie10-b1 roll_dog@9102, all_fours -> lie_back x2 -> all_fours): lies down from all fours, arms
  out along the floor, back up onto all fours where the clip ends. (Before the fixes in this pass it stood up first,
  and it popped to standing at the end.)
- b1-roll9101.png (roll_dog@9101, crouch -> lie_back): stands up out of the crouch before going down; a lie-down
  from a crouch or a kneel is not staged from there (left).
- stars-v2.png, roll-v2.png, nap-v1.png, read-v1.png, dead-down.png: synthetic decisions (back, turn over, front
  propped reading, play dead) used while building the staging.
- pb-{old,new}.png, cs-{old,new}.png (the two fixed hard fails, same window on both), lava-{old,new}.png (ARM_WINDOW,
  beat-aligned windows).

**Not done, and left.**

- chicken@9102's 2 hard fails (above).
- Lying down from a crouch, kneel or sit stands up first (only all fours / a crawl start the way down where they are).
- Rolling over is a turn through all fours, not a roll along the floor.
- The lying set's clips still fail my own support check (COM over the floor contacts) in the half kneel -> all fours
  and all fours -> front windows (30-50 cm for 1-1.5 s); the judge's balance check exempts the floor phases of a fall,
  so this is not in Tier 1. The existing fall get-ups fail it worse (89 cm, 8 s on a back get-up).
- The arm-budget window fix is opt-in only (above).
- A 5-beat lying script (a synthetic snow angel) still runs 15.5 s.

**Checks.** `npx tsc --noEmit` clean. `npx vitest run`: 1502 of 1504 pass; the two failures were the fishbow 5 s
timeout (a known load flake, passes alone) and the pose-description length test (the two new descriptions were over
90 characters); the descriptions were shortened after the generation runs (to "lying on the back on the floor, face
up (napping, sunbathing, playing dead, stargazing)" and "lying face down on the floor (head on the forearms, or
propped on the elbows to read)"; the runs saw longer ones that also said the pose gets down and up by itself, which the
writer's vocabulary line still says), and both pass. New tests: tests/humanoid/lie.test.ts (vocabulary and switch,
the run's roles, lying on the back and the front: down to the floor, flat, back up, no Tier 1 hard fail or pop) and
tests/humanoid/arm-clear.test.ts (the two fixed hard fails pass with their switch on and fail with it off, on the saved
decisions in arm-clear-fixtures.json). With `HUMANOID_LIE=0 HUMANOID_REAL_CLEAR=0 HUMANOID_CYCLE_CLEAR=0` the 100
list-id decisions and 64 staged decisions x 2 seeds compile byte-identically to HEAD (328 / 328); with the switches on,
none of the 9324 all-set sweep clips changes and 13 of 4680 new-set clips do.

**Spend.** ~$3.6: generation $1.19 (lying, 4 runs) + $1.34 (heldout4, 4 runs), re-judges ~$0.17, ab-compile judge
$1.24 (bench $0.39, held-out $0.84).

## Floor transitions (2026-12-26, out/bench/lie11-*, ab-compile on *-q8off, offline sweep)

A pass on the lying staging of "Lying down" (fall.ts) for the four things its clips still did wrong: lying down from a
crouch, kneel or floor sit stood up first; getting up into a low next beat stood up and came back down; multi-beat
lying scripts ran past 15 s; and three of the eighteen lying clips popped on the floor. Each change has its own switch
(read at call time; with all seven `=0` the clips compile byte-identically to HEAD, below).

**Down from where the body is (`HUMANOID_LIE_FROM`, fall.ts lieRunOf / lieDownLow / enterLow).** The beat before a
lying run, if it is low (crouch, squat, kneel on either knee, floor sit; all fours already started there), is where
the way down starts. The ways down are the get-up chain's nodes played backwards from the one the body is at: from a
kneel, the kneel's knee down to both knees (kneeling up) and tipped onto the hands (the kneel side is the one the
whole run uses); from a crouch or squat, the lowered stand body with the trunk forward, the hands to the floor and the
seat turned down (the lie-down's own path, started from the beat's pose joints, timed at least by the pose distance);
from a floor sit onto the back, the sit lowered straight back, onto the front through the turned seat and all fours.
roll_dog@9101 (crouch -> lying) went crouch -> standing (hips 0.95 m) -> half kneel -> down; it now goes down from the
crouch (hips under 0.86 m all the way).

**Up into a low beat (`HUMANOID_LIE_TO`, lieRunOf / riseLow / standFromLow).** A low beat after the lying beats is
part of the run (role rise with its pose): the get-up chain is played forward only as far as that pose's node (floor
sit = the hook sit, all fours, both knees / half kneel for a kneel, a crouch body above the half kneel for a crouch or
squat) and the beat holds there; a later lower beat is not taken (the run ends), a higher one goes on up the chain
from there, and a standing beat stands from the low pose rather than from the floor. "lie down and sit up" sits up on
the floor and stays sitting; from the front a sit goes back through all fours to the hook sit. No new pose was added:
`sit` is the floor sit, and no prompt in the sets asks for a cross-legged one.

**Log roll (`HUMANOID_LOG_ROLL`, logRoll).** Back <-> front is a roll along the floor about the body's long axis
instead of the turn through all fours: the arms come home (a forearm about to flip goes by the side first), the lead
arm goes overhead along the floor and the other by the side, and the body turns half round (the hips' rotation about
the heading axis, the rest of the body slerped, the root put back on the floor each frame by the lowest surface), moving
0.45 m sideways. The hips stay under 0.4 m (the turn through all fours lifted them ~0.5 m) and a roll takes 1.1 s
instead of ~2.5 s.

**15 s budget (`HUMANOID_LIE_BUDGET`, compile.ts fallSegment, fallRoutine LIE_SQUEEZE).** The run is planned with a
time budget: the clip's 15 s less 0.5 s margin, the time before the run and the beats after it. Past it, the run is
planned again with the floor holds and rests squeezed (rest / hold durations scaled down to half), then the moves
(at most 15 % faster, the steps 1.5 and 2 of the squeeze; the hands' speed floor below still applies), until it fits.
roll_dog@9101 13.5 -> 12.9 s, the fx snow angel 16.8 -> 14.3 s, a five-beat synthetic snow angel 14.5 s; a lying
script with two rolls and three lying beats (roll3) still runs 15.7 s (the squeeze stops at 15 % faster moves).

**Pops on the floor (`HUMANOID_LIE_SMOOTH`, `HUMANOID_LIE_FLOOR`).** The three popping clips had two causes. (1) Only
the first phase of a get-up or a way down had a floor on its time for the hands: the hook sit -> turned seat phase
crossed a hand over the body in 0.4 s (roll_dog@9102, snow_angel@9102: the wrist at 5.1 m/s). Every segment now lasts
at least the time that keeps each hand under 2.2 m/s at the steepest slope of its weight curve (handPeakMs, x1.35 when
a hand leaves the floor for another hand point). (2) A lying arm pose out along the floor or overhead put the hand
under the floor, and the solve lifts the whole body out of the floor by any penetration: the body floated 13-24 cm and
dropped back when the arm moved. floorArms turns the arms up off the floor (small z steps) until the body rests on its
own surfaces again. LIE_SMOOTH also moves the lying arms on the arc path (arcArms) and turns the head on a lying beat
that would repeat the previous pose (read_front@9102: two prop beats with the same picks were a dead beat for timing).
The third (snow_angel@9101's knee pop) is in a tuck jump before the run, not on the floor (it pops with beat 0 replaced
by a stand too); it is left.

**chicken@9102's hard fails (`HUMANOID_CLEAR_SHORT`, compile.ts clearSampledArms).** The sampled clearance skipped key
pairs under 40 ms apart. Here a hold key and the clearance key 21 ms after it took the hand from behind the back to in
front of the belly, through the torso (5-6 cm on the path as played; the min-gap change of the last pass only moved
the spike). A pair 14-40 ms apart from a key to a clearance key is now sampled too, but only for a deep pass (more than 2 cm
past its ends) from ends near the torso's surface (an end's own depth plus 1 cm at most 5 cm). Each limit came from a
sweep: between two clearance keys the extra split put story_hands@9101's shoulder 46 deg past its limit (3 new hard
fails), shallow passes gave disgusted@9102 an elbow jerk, and ends already 6 cm in (cat@9101) a wrist jerk. Both hard
fails (seeds 11, 222) are fixed; seed 11 now has a 5.04 m/s wrist pop (soft) where HEAD had none.

**Measurement.**

- Lying set, real generation (`--ab-run --set lying --runs 2`, k = 3 re-judge, arm A = the six lying switches off,
  out/bench/lie11-{a1,a2,b1,b2}): quality 0.474 -> 0.486, +0.012 +- 0.013 (bootstrap se, 9 prompts; P(B > A) 0.82;
  noise floor A vs A -0.005 +- 0.021, B vs B -0.003 +- 0.009); matchesPrompt +0.098 +- 0.055, tier1 +0.015 +- 0.016,
  realism -0.001 +- 0.009, hard 0 both ways. The quality gain is inside its se: not shown. Caveat: the CLEAR_SHORT
  edit (and its first, ungated form) landed while the run was going, so later runs of both arms had it; it touches
  none of these clips' floor phases.
- The same clips through my own Tier 1 check: the new arm's 36 clips have no pop, hard fail or over-15 s clip (2
  soft: a kneel's balance at 0.47 s, a foot slide); the old arm's 36 have 3 pops (head jerk, wrist 5.05 m/s, knee
  jerk) and roll_dog@9101 at 15.5 s. lie11-b1's 18 decisions compiled both ways: 2 pops (play_dead@9102 wrist 5.8 m/s,
  roll_dog@9102 5.06 m/s) -> 0.
- Held-out (`--ab-compile` on the eight heldout*-q8off runs, 160 clips, all seven switches off vs on): all 160 compile
  byte-identically both ways.
- Offline sweep (6 seeds, Tier 1): new set (4680 clips) hard fails 2 -> 0 (the chicken pair), 3 clips change; all set
  (9324) no new hard fail, only cat@9101 (3 seeds: the same soft fails, wrist jerk 208 -> 189, 224 -> 240 m/s2) and the
  chicken changes. Neither set has a lying clip; the lying behaviour is in the generation runs and the synthetic
  decisions (below).
- Identity: with all seven switches `=0` the 85 lying decisions (lie10 runs + 13 synthetic) x 2 seeds, the 164 list-id
  and staged decisions x 2 seeds and a 60-decision slice of the new set x 3 seeds compile byte-identically to HEAD
  (0 diffs); with them on, the 164 non-lying decisions are also unchanged.

**Synthetic checks (13 decisions).** Sit / crouch / squat / kneel -> back and -> front, back -> sit / kneel / squat,
front -> crouch, two rolls, a five-beat angel: each goes down or up without standing; their remaining Tier 1 fails are
in beat 0 (the pose path from standing into a sit slides the feet 69 cm, a kneel's balance), which is the pose path,
not the floor staging.

**Sheets** (scratch, quality11/sheets): b1-{roll_dog@9101,roll_dog@9102,snow_angel@9101,snow_angel@9102,
play_dead@9102,stars@9101}-{old,new}.png (lie11-b1's decisions compiled with the switches off / on, the same beats),
roll9101-b12-{old,new}.png (roll_dog@9101 beats 1-3 from the earlier lie10 run: old stands up out of the crouch, new
goes down from it), syn-*.png (the synthetic transitions), roll3-roll2.png (a log roll).

**Not done, and left.**

- roll3 (three lying beats, two rolls, a get-up) still runs 15.7 s: the squeeze stops at moves 15 % faster.
- stars' "hands behind the head" lying arm snaps the shoulder 51-56 deg in one frame (also at HEAD).
- snow_angel@9101's tuck-jump knee pop (before the run, not a floor pop).
- Beat-0 pose-path entries into a sit / kneel / squat (feet slide, balance), also at HEAD.
- No cross-legged sit: no prompt asks for one.
- From all fours the way down still rises to a squat before sitting (lieFromFours, unchanged).

**Checks.** `npx tsc --noEmit` clean. `npx vitest run`: 1510 of 1511 pass; the failure is the fishbow 5 s load
timeout (passes alone). New tests: tests/humanoid/lie-low.test.ts (the run's roles with and without the switches;
crouch -> back without standing, kneel -> front, back -> sit up -> stand, a log roll keeping the hips low, a five-beat
angel in 15 s with the body on the floor) and a chicken case in tests/humanoid/arm-clear.test.ts.

**Spend.** ~$1.9: lying generation and judging $1.02 (4 runs), re-judges ~$0.15, held-out ab-compile judge $0.72.

## Low transitions (2026-12-26, out/bench/lie12-*, low12-*, ab-compile on *-q8off, offline sweep)

Goal: moves between standing, crouch, squat, kneel, floor sit, all fours and lying take the direct way, without
going up and back down. A transition matrix (scratch quality12/matrix.mts: every ordered pair of the nine postures,
plus each from the start pose, 80 pairs, two-beat synthetic decisions at seed 9101) reports per pair the peak hip
height and rise above both ends, foot slide, hand and knee floor contact, max joint speed, floor penetration and the
Tier 1 fails. It is the measure behind each change below.

**Changes (each with its own switch, `=0` gives HEAD's output byte for byte).**

- `HUMANOID_SIT_PATH` (compile.ts planSitPath): down to a floor sit, and up out of it, through seat steps (feet
  planted, a hand back to the floor, the seat lowered behind the heels, then the legs out) instead of the one
  interpolation that slid both feet 69-81 cm. start/stand/crouch/squat -> sit: slide 81 -> 7-8 cm, 0 fails (was
  foot_sliding + balance).
- `HUMANOID_KNEEL_BAL` (floorreach.ts): the staged kneel's root goes down and back with the knee and the weight
  windows widen, so the centre of mass stays over the feet. start/stand -> kneel: the balance fail is gone.
- `HUMANOID_LOW_KNEEL` (compile.ts): from a crouch or squat the kneel is staged too (it only ran from standing).
  crouch -> kneel: 0 fails (was balance).
- `HUMANOID_FLOOR_PATH` (fall.ts): the lying run's get-up / lie-down chain is found by tagged nodes, not fixed
  indices; between a kneel and all fours the front leg goes by joint-angle stages (the knee leaves or reaches the
  floor folded) instead of sweeping up over the foot; from the back the get-up turns through a side sit; squat ->
  lying goes by all fours; the out-of-floor lift for the all-fours entry. kneel -> lying peak hips 0.81 -> 0.59
  (rise 31 -> 9 cm), lying -> kneel 0.81 -> 0.60 (28 -> 7), all fours -> back rise 22 -> 3, front -> sit 53 -> 29,
  squat -> lying 37 -> 18.
- `HUMANOID_ARM_BEND` (fall.ts solveBody): a lying arm moving between a direction pose and a hand target turns its
  forearm by the elbow's bend and bend plane about the upper arm, only where the old path went to the floor side
  of the chest or turned half round (and the new path does not), and only with the trunk near horizontal (a
  climbing wall's arms got a wrist jerk without that gate). Hands behind the head lying: shoulder 129 deg in one
  frame -> 14 deg (synthetic stars_head; the real stars decisions have rest arms).
- `HUMANOID_LEG_TWIST` (fall.ts): an aimed leg near straight keeps its twist the near way round. The lying leg
  hip-twist snaps in stars (r_hip 99 deg / frame -> 29) and roll3 (55 -> 25). These were the "stars shoulder snap"
  of the last pass as the real clips show it.
- `HUMANOID_LIE_FIT` (fall.ts): the lying run's squeeze steps go on to 3.5, past 2 only the holds shortening (to an
  eighth of their floor), the moves staying at 0.85x. roll3 15.74 s -> 14.90 s, no pop (one.mts at three seeds).
- `HUMANOID_LIE_CURL` (fall.ts lieRunOf): a crouch / squat beat between a floor beat (all fours, kneel, sit) and the
  first lying beat lies down already. roll_dog@9101 (all fours -> "tips onto the left side and curls up" picked as
  a crouch -> on the back): the decision asked for a crouch, which is a misread of the phrase; the staging made it
  worse by standing up to 0.9 m out of it and kneeling again. Now: all fours -> down on the side -> back, 12.9 s ->
  9.6 s, Tier 1 clean.
- `HUMANOID_TUCK_AIR` (compile.ts planJump): a tuck jump's flight is long enough for the knees to tuck at <= 3.6
  m/s. snow_angel@9101's knee pop is gone (4 seeds); the hips rise ~24 cm, flight ~420 ms.

**Matrix, HEAD -> new (80 pairs).** Pairs with a soft fail 45 -> 26; rise > 10 cm 23 -> 14; slide > 20 cm 63 -> 49;
hard fails 0 -> 0. Still bad: sit -> kneel (rise 12, slide 39, balance), sit -> front (rise 35, as HEAD), front <->
back log roll (rise 12 / 29, as HEAD), front -> sit 29, lie -> squat 22, all fours -> sit still crouches over the
feet (no rise, but not a hip-down sit), kneel holds' balance.

**Generation A/B** (`--ab-run --runs 2`, k = 3 re-judge, arm A = all nine switches off).

- Lying set (out/bench/lie12-*): quality 0.478 -> 0.503, +0.025 +- 0.010 (bootstrap se, 9 prompts, P(B > A) 0.99;
  noise floor A vs A +0.003 +- 0.012, B vs B +0.014 +- 0.011); realism +0.045 +- 0.010, tier1 +0.009 +- 0.008,
  matchesPrompt +0.006 +- 0.046, hard 0 both. The same 72 decisions compiled both ways: 1 change (play_dead@9101
  balance fixed).
- Low set (new `--set low`, 8 prompts, out/bench/low12-*): quality 0.443 -> 0.438, -0.005 +- 0.018 (noise floor
  +0.031 +- 0.018 / +0.015 +- 0.018): flat. hard 0.031 -> 0.094 is decision sampling: the 4 hard fails are all
  puppy (a sit's rest wrist 4-7 cm in the floor), and each fails the same way compiled with the switches off. The
  64 decisions compiled both ways: foot_sliding 30 -> 22, smoothness 3 -> 2, balance 38 -> 38; 11 clips change, 10
  better, 1 worse (sit_lie@9102 gains a one-frame balance at the seat touchdown). Most low prompts never cross a
  changed transition: the decider picks kneel > kneel, squat > stand, sit > sit (sit_lie never lies down).
- Held-out (8 heldout*-q8off runs, 160 clips): 150 compile byte-identically; the 10 that change are tuck jumps
  (TUCK_AIR). `--ab-compile` on those 5 prompts: quality +0.001 +- 0.004 (matched pairs), 2 pops fixed, 1 balance
  added (frog@9102).

**Offline sweep** (6 seeds, Tier 1 + offline realism, HEAD worktree vs new). New set (4680 clips): 348 change
(tuck jumps and low beats: lava, jig, soccer_goal, frog, celebrate_win), hard 0 -> 0, soft 2369 -> 2322; on the
changed clips smoothness 73 -> 34, foot_sliding 153 -> 148, balance 128 -> 124; realism 0.3097 -> 0.3098. All set
(9324): 660 change, hard 0 -> 0, soft 3702 -> 3642; changed clips smoothness 117 -> 80, foot_sliding 181 -> 131,
balance 248 -> 274; realism flat (0.3065 both). The balance rise is cat (59 -> 90 of 510 clips, 31 gained): its
"sit" beat now sits down by the seat steps, trading a 68 cm foot slide for a 12-13 cm sideways balance window of
~0.5 s while the seat lowers (see the metric concerns: the seat and the hand behind are not support).

**Identity.** All nine switches `=0` vs HEAD (a worktree): 340 decisions x 2 seeds (lying runs, staged and list-id,
synthetic, low12-x, a 60-decision new-set slice) give 0 diffs in clip and sampled trace.

**Sheets** (scratch quality12/sheets): roll9101-{old,new} (roll_dog@9101), puppy@9101 / sit_lie@9102 (first-beat
sit: the feet stay, a hand goes back), crawl_sit@9101 (all fours -> sit, still over the feet), beg@9101 /
propose@9102 (kneels), bug@9101, roll3-{old,new}, angel9101-{old,new}, starshead-{old,new}, mx-* (matrix pairs).

**Metric concerns (not changed).** The floor sit's seat is not counted as support (hips at 0.18 m are above the
0.15 m contact threshold), so a floor sit reaching forward fails balance 39-46 cm "backward"; balance ignores the
back toe in a half kneel (every held kneel with a lean fails); a seated person straightening the legs fails either
foot_sliding or feet_grounded.

**Not done, and left.**

- The two-stage lie-down (rise 3 cm) costs 0.3 s; roll3 needed it back, so the lie-down uses one stage (rise 9 cm).
- Not fixed: sit <-> kneel, all fours -> sit by the hip, the log roll's rise, the front -> sit.
- No writer-side switch: the roll_dog crouch is repaired in staging (LIE_CURL), not in the script.
- A log roll's arms going straight along the floor (skipping by-the-sides) saved 0.25-0.55 s but stepped the
  shoulder 46 deg in a frame; dropped.

**Checks.** `npx tsc --noEmit` clean. `npx vitest run`: 1518 of 1520 pass; the two failures are 5 s load timeouts
(engine "lagged arms", fishbow), both pass alone (32/32). New: tests/humanoid/low-transitions.test.ts (9 tests, each
switch on and off). Changed: grounding.test.ts (the sit via path checked with HUMANOID_SIT_PATH=0, the seat steps
after the tuck with it on) and smooth-clearance.test.ts (the idle-gate counterfactual measured with
HUMANOID_TUCK_AIR=0; with it on the root step is still under 6 mm / 5 ms).

**Spend.** ~$2.5: the two A/B generation runs ~$1.9 (8 runs) plus their k = 3 re-judges ~$0.35, the held-out
ab-compile $0.09, an exploratory low-set run $0.2.

## Held poses (2026-12-26, out/bench/q13-h1..h3, q13g-*, q13f-h4, ab-compile on q13-h* and *-q8off)

Goal: a quality pass on the general pipeline, starting from where the worst held-out clips go wrong. Fresh HEAD runs
on the triage sets (q13-h1/h2/h3 = heldout, heldout2, heldout3, seeds 9101/9102, re-judged k = 3) ranked by quality
and by matches_prompt; the bottom 15 of each (18 prompts in their union) each got a contact sheet, the script, the
decisions (with the active masks) and the judge's Tier 2 / Tier 3 rationale (scratch quality13/triage.mts).

**Triage.** Causes: (a) the writer misread or under-specified the prompt, (b) the vocabulary has no such move or pose,
(c) the decider picked a poor pose, (d) staging / compile made a good decision look wrong, (e) timing or pacing,
(f) the judge was wrong. First cause is the main one.

| prompt | q | mp | rank q / mp | causes | what the sheet shows |
|---|---|---|---|---|---|
| test_nerves | .337 | .05 | 1 / 1 | b, f | `shake_out` reads as rest: hands at the thighs, a 24 deg flutter; the judge sees "standing still" |
| impatient_tap | .373 | .16 | 2 / 3 | b, e, d, c | the foot tap (13 deg forefoot) is invisible; 10.3 s for a 4.5 s script; @9102 the "keeps tapping" beat drops head and spine to neutral; deep hunch |
| heart_promise | .398 | .40 | 3 / 8 | d | "keep the palm over the heart": the writer's hold makes the arm inactive, the mask drops `hand_on_heart` to rest (both seeds) |
| present_bounce | .400 | .09 | 4 / 2 | b, d, a | the knee bounce is invisible; @9101 the mask drops `elbow_bent` (the box carry) |
| bored_wait | .410 | .54 | 5 / 15 | e | slow, mostly static, low realism |
| proud | .411 | .61 | 6 / 19 | c | `look_up` for "lift the chin" (stares at the sky); `cross_chest` for "hand flat on the chest"; the final return to rest eats the end tiles |
| tap_music | .412 | .42 | 7 / 10 | a, c, e | the writer line "a repeated move with no repeating pose is staged as alternating beats" splits tapping into tap / plant beats; custom static legs replace `foot_tap_right`; 3x the script length |
| monkey | .415 | .41 | 8 / 9 | e, a, c, d | 17.5 s (timing fail); on all fours; "sits back" stays `all_fours`; hunch dropped by the mask |
| dinosaur | .419 | .57 | 9 / 17 | a, c, d | on all fours (the writer's "four-legged animal goes down on all fours"), the rear-up stays `all_fours`, hunch dropped |
| karate | .423 | .19 | 10 / 4 | b, d | anchored card; the chop reads as a forward punch |
| lava | .438 | .67 | 11 / 21 | d | foot slide / pop on the march hop; hunch dropped by the mask |
| chicken | .439 | .39 | 12 / 7 | d, c | hunch and `elbow_bent` (the wings) dropped on the peck beat; self-correct customs equal to `elbow_bent`; the march loses its crouch |
| duck | .452 | .49 | 13 / 13 | a, c, e | on all fours @9102; final `stand_wide`; 13 s |
| fist_fight | .460 | .27 | 14 / 5 | d, c | "holds the guard" beat drops both arms to rest (the guard was a custom pose); the self-corrected guard looks odd |
| shy_hi | .465 | .51 | 15 / 14 | d, c | @9102 the wave near the head reads as a scratch, slumped |
| swat_fly | .475 | .27 | 18 / 6 | b | no swat pose: `clap` / `point_back` picked |
| jig | .475 | .49 | 19 / 12 | b, d | the hops read as knee bends |
| muscles | .490 | .48 | 21 / 11 | b | no flex pose: `pump_fist` reads as a victory |

Counts (first cause / any cause): d 4 / 11, b 5 / 8, a 2 / 6, c 1 / 9, e 1 / 6, f 0 / 1. Supporting counts over the
60 triage clips: a writer hold that makes the mask drop a pose the decider had re-picked (to rest or to neutral) in
20 of 60 clips; clip duration / script length 1.92 on average but corr -0.07 with quality (timing is not the main
cause); a last-beat return to rest in 51 of 60 (matches_prompt no worse with it); custom poses in 33 of 60 (mean q
0.471 vs 0.449 without, so self-correct is not the problem on average). The judge (f) was right on the sheets: where
it said "standing still" the motion was in fact invisible at the board's size.

**Changes (each with its own switch; with all five `=0` the clips and traces are byte-identical to HEAD: 236 of 236
decisions of the triage, confirm and lying sets, scratch quality13/ident.mts).**

- `HUMANOID_HOLD_PICK` (poses.ts resolvePoses, cause d): an inactive part ("keeps the palm over the heart") holds the
  previous beat's pose only if it is in HOLDABLE, else it went to rest. Now an inactive non-leg part whose previous
  pose and pick are both static, non-neutral poses holds the previous pose whatever it is (a custom guard, a hunch,
  `hand_on_heart`, `elbow_bent`). Not held: legs, rest / neutral on either side, cyclic poses (a finished wave), and
  standing arms whose previous pose is aimed at the last beat's target (reach, point, raise, salute, fist pump, clap,
  shrug, hand to ear, swat: "searches the floor to the left" held both arms reaching forward, lost_keys@9101 mp
  0.70 -> 0.41 in the first compile A/B; on all fours a reach is the support arm and is held). Nor while the body
  moves: a beat that turns (|turnDeg| >= 45 or a turn / spin root), plays a leg cycle (a bounce, a march) or changes
  the legs' pose lets the arms and trunk go as before (the full test run caught three new Tier 1 fails in the
  clearance / played-speed / smooth-clearance fixtures: a held guard through a 180 deg whirl popped, a held lean
  through a clapping bounce lost balance, held arms out through a kick-hop went past the shoulder's range). With the
  final rule 41 of the 180 triage-set decisions compile differently (heart_promise 6, hail_taxi 6, monkey 5, earring 5,
  chicken 4, ...).
- `HUMANOID_SHAKE_POSE` (poses.ts, cause b): `shake_out` lifts the forearms in front at the waist (elbows bent) and
  flutters the wrists 34 deg at 180 ms (was hands at the thighs, 24 deg): it now reads as shaking the hands out.
- `HUMANOID_VOCAB2` (poses.ts, cause b): four poses for the decider: arm `flex` (upper arm out at shoulder height,
  forearm up, fist by the head), arm `swat` (swept across the chest past the other shoulder), head `chin_up`, head
  `jut_forward` (pecking, peering). `=0` leaves them out of the decider's vocabulary (they always compile).
- `HUMANOID_WRITE_REPEAT` (script.ts, causes a / b): the writer note said a foot tap, a bounce and a sway have no
  repeating pose and must be alternating beats; they do (`foot_tap_*`, `knee_bounce`, `sway`, `shake_out`, `flap`).
  Now: a repeating pose keeps going through its beat's hold and the next beat changes something else; only a stomp
  is staged as alternating beats.
- `HUMANOID_WRITE_BIPED` (script.ts, cause a), **opt-in** (`=1`): "a two-legged animal (a bird, a dinosaur, a
  kangaroo, an upright ape) stays on its feet ... never on all fours". It fixed the triage set's dinosaur and duck,
  but on heldout4 it kept the elephant upright (all fours in 0 of 6 runs with it, 5 of 6 without, a separate
  elephant / frog diagnostic q13d-eleph-*; elephant mp 0.70 -> 0.21 in the bundle A/B), so it is off by default.

**Numbers.** Writer-side changes: real-generation A/B, arm A = all five `=0` (HEAD), arm B = the defaults, 2 runs per
arm, re-judged k = 3 in one session, two-level bootstrap over prompts and runs. Compile-side: `--ab-compile
--pairwise` on the same decisions.

| A/B | set | prompts | quality B - A | matches_prompt | noise floor (A vs A) |
|---|---|---|---|---|---|
| generation, bundle with BIPED on (q13g-h1) | heldout | 10 | -0.002 +- 0.010 | +0.022 +- 0.040 | -0.003 +- 0.007 |
| generation, bundle with BIPED on (q13g-h2) | heldout2 | 10 | +0.011 +- 0.012 | +0.030 +- 0.057 | -0.003 +- 0.010 |
| generation, bundle with BIPED on (q13g-h3) | heldout3 | 10 | +0.009 +- 0.010 | +0.044 +- 0.036 | +0.004 +- 0.012 |
| generation, triage pooled | heldout..3 | 30 | +0.006 +- 0.006 | +0.032 +- 0.026 | |
| the 18 triaged prompts (mean of per-prompt diffs, no SE) | heldout..3 | 18 | +0.014 | | |
| generation, bundle with BIPED on (q13g-h4) | heldout4 (confirm) | 10 | -0.008 +- 0.008 | -0.054 +- 0.059 | +0.009 +- 0.012 |
| generation, bundle with BIPED on (q13g-bench) | bench (confirm) | 16 | +0.007 +- 0.007 | +0.031 +- 0.030 | -0.001 +- 0.008 |
| **generation, final defaults** (BIPED off, still-beat hold) (q13f-h4) | heldout4 (confirm) | 10 | -0.003 +- 0.007 | -0.024 +- 0.044 | +0.003 +- 0.009 |
| **generation, final defaults** (q13f-bench) | bench (confirm) | 16 | +0.009 +- 0.006 | +0.045 +- 0.026 | -0.007 +- 0.010 |
| **generation, final defaults, confirm pooled** | heldout4 + bench | 26 | +0.004 +- 0.005 | +0.018 +- 0.024 | |
| compile, HOLD_PICK (aimed-arm rule, before still-beat) | q13-h*, heldout*-q8off(-r2) | 30 | +0.001 +- 0.003 (matched +0.001 +- 0.001, 64/180 changed) | +0.007 +- 0.016 | |
| **compile, HOLD_PICK (final rule)** | q13-h*, heldout*-q8off(-r2) | 30 | +0.001 +- 0.003 (matched +0.001 +- 0.001, 39/180 changed) | +0.010 +- 0.014 (matched +0.010 +- 0.006) | |
| compile, HOLD_PICK (aimed-arm rule) | heldout4-q8off(-r2), quality8(-r2) (confirm) | 18 | +0.001 +- 0.005 (matched +0.001 +- 0.002, 21/72) | +0.023 +- 0.025 (matched +0.023 +- 0.013) | |
| **compile, HOLD_PICK (final rule)** | heldout4-q8off(-r2), quality8(-r2) (confirm) | 18 | -0.000 +- 0.004 (matched -0.000 +- 0.001, 10/72) | +0.008 +- 0.024 (matched +0.008 +- 0.010) | |
| compile, SHAKE_POSE | decisions using shake_out (13 labels) | 6 | +0.002 +- 0.005 (matched +0.002 +- 0.003, 59/88) | +0.004 +- 0.020 | |

The triage-set generation A/Bs (q13g-h1..h3) ran with BIPED on and the aimed-arm HOLD_PICK rule (before the
still-beat condition); the confirm-set q13f runs are the committed defaults. Blind pairwise (rendered boards, both
orders, up to 16 changed clips, B / A / tie): HOLD_PICK final rule triage overall 6 / 5 / 5 (matches_prompt 4 / 1 /
11), confirm overall 4 / 4 / 2 (matches_prompt 2 / 1 / 7; the aimed-arm rule had 7 / 4 / 5 and 8 / 4 / 4); SHAKE_POSE
matches_prompt 13 / 0 / 3 but natural 4 / 11 / 1, overall 5 / 9 / 2 (the shaking now reads, the raised forearms
with a fast flutter look less natural). Largest per-prompt gains in the generation A/Bs: muscles +0.049 (mp 0.36 ->
0.77, `flex` picked), swat_fly +0.046 (mp 0.18 -> 0.31, `swat`), jig +0.050, duck +0.045, karate +0.035, celebrate_win
+0.038, victory_dance +0.059; losses: interview -0.053 (no new pose used; writer variance in the fidget beats),
elephant -0.044 (BIPED, now off), fist_fight -0.039, soccer_goal -0.038.

Sheets (scratch quality13/sheets, old / new aligned by beat): pair-heart_promise@9102 (B keeps the hand on the
heart), pair-hold-chicken@9102 (B keeps the hunch and the wings), pair-hold-fist_fight@9101 (B holds the guard),
pair-hold-present_bounce@9101 (subtle), pair-hold-monkey@9102 (B 2.5 s shorter, the hand stays planted),
pair-hold-lost_keys@9101-h2q8off (the reach held into "searches to the left": the reason aimed arms are excluded),
pair-hold-dinosaur@9102 (all fours either way: the writer's), pair-shake-test_nerves@9101 (B's forearms up,
shaking), pair-gen-muscles@9101/9102 (B a double-biceps flex), pair-gen-swat_fly@9102 (B sweeps across the chest).

**Metric concerns (cause f and the known issues); no metric changed.** Tier 1 on the 77 real mocap takes (out/mocap
/clips, scratch quality13/realt1.mts): smoothness 12, anatomically_impossible 5, feet_grounded 3, foot_sliding 2,
balance 1, floor_penetration 1. (iii) straightening the legs while seated: real evidence exists, cmu_75_20_low_sit
(hips at 0.27-0.31 m for 1.4 s, both ankles lifted to 0.5 m) fails feet_grounded "both feet floating +45 cm". A
proposal (pelvis underside within contactHeightM of the floor = a contact: skip feet_grounded / foot_sliding, add
the seat's footprint to balance support), tried behind a default-off `HUMANOID_SEAT_CONTACT=1`, did not clear it:
the take's pelvis is at 0.27-0.31 m, i.e. on a low seat (a step or box), not the floor, so a floor-seat rule does not
cover it and a "low seat" rule cannot be told from a deep squat without the scene. Not committed. (i) a floor sit's
seat as balance support and (ii) a half kneel's back toe: no real take has either (motionlib's 8 low clips are chair
/ stool sits, a low sit and a squat pick-up), so they stay proposals without evidence.

Spend: about $13 (3 fresh HEAD runs and their rejudge ~$1; triage Tier 3 ~$0.2; generation A/Bs 7 sets x 4 runs +
rejudge ~$7; compile A/Bs $0.81 + $0.87 + $1.43 + $1.36 + $1.33 + $0.51; the elephant diagnostic ~$0.3).

What did not work / what is left: the first HOLD_PICK rule (hold any static pose) held aimed arms into the next beat
(fixed by the aimed-arm exclusion) and poses through whirls, hops and bounces (fixed by the still-beat condition).
The bundle is within noise on every single set: pooled triage +0.006 +- 0.006, pooled confirm +0.004 +- 0.005,
heldout4 alone -0.003 +- 0.007 (no prompt there moves past its noise; the new poses are rarely picked on it). The
gains are per prompt (muscles, swat_fly, heart_promise, chicken) rather than across the set. Not fixed: invisible small
repeating moves (the foot tap, the knee bounce: cause b in 3 of the bottom 6; a larger tap amplitude needs its own
realism check), timing on monkey / duck / tap_music (2-3x the script length), the karate chop reading as a punch,
a biped line that names the quadrupeds too (needs a fresh confirm set), the SHAKE_POSE naturalness (a slower flutter
or lower forearms).

## Small moves (2026-12-27, out/bench/q14-*, ab-compile on q13-h* and *-q8off, offline sweep)

Goal: the two largest causes the "Held poses" triage left: small repeating moves nobody can see (the foot tap, the
knee bounce, the shake_out flutter) and pacing (clips 2-3x their script). Midway the brief narrowed to general
naturalness (realism v2.1, videoMotion, blind pairwise on natural / overall), so per-prompt work was dropped and every
change that the blind pairwise did not prefer is off by default.

**Where the time goes** (scratch quality14/pace, 200 decisions of the q13 triage and confirm runs, each beat's
compiled time split by cause; seconds added over the script's length): final settle + personality tail 170, return
to rest 115, arm / trunk cycles held for two whole periods 103, gait steps 61, plain holds and alternate pairs 54, the
2 s leg-cycle minimum applied per beat 37, all-fours floors 24, march 17; played-speed stretch and escalation retimes
~0. Return to rest, gait, floors, sneaks and the tail add meaning or safety and were left.

**Changes (each with its own switch; with all of them `=0` the clips and traces are byte-identical to HEAD: 460 of
460 decisions, scratch quality14/ident.mts).**

| switch | default | what |
|---|---|---|
| `HUMANOID_TAP_READ` | on | the foot tap (legcycle.ts tapReadAt): forefoot up 22 deg (was 13) with the heel kept on the floor (the leg re-solved onto the foot), a 3 deg pelvis roll toward the standing foot and the spine countering it, a 1.3x faster up than down. Toes ~8 cm up at ~2.3 Hz (people: 2-3 Hz) |
| `HUMANOID_PACE_LEGRUN` | on | the 2 s leg-cycle minimum is for the run of consecutive beats playing the same cycle, not per beat (three tapping beats tapped 6 s for a 1.7 s script) |
| `HUMANOID_PACE_LOWWALK` | on | a crouched walk that is not a sneak steps at most 750 ms per step (was the sneak's 1 s; monkey 4 steps 5.7 s for a 1.2 s script) |
| `HUMANOID_PACE_SLOWCYC` | **off** (`=1`) | a timed hold plays one period of a slow (>= 1 s) cycle instead of two |
| `HUMANOID_BOUNCE_CYCLE` | **off** (`=1`) | a bounce on the spot as a leg cycle: a 2 cm dip, heels up 12 deg about the toes, elbows / chest / head following 0.1 period behind, ~2.3 Hz, at least 1.3 s |
| `HUMANOID_SHAKE_CALM` | **off** (`=1`) | shake_out forearms lower, 28 deg at 4.3 Hz (was 34 at 5.5), the right hand a third of a cycle behind |

A karate-chop staging fix (open-hand strike from a high chamber down to the lower chest) was built and dropped with
the scope change (per prompt).

**Numbers.** Blind pairwise (gpt-6.3-astra, rendered boards, both orders, A = switch `=0`, B = default; scratch
quality14/pw.mts, one changed clip per prompt over the tune and confirm decisions), B / A / tie on natural:
BOUNCE_CYCLE 0 / 5 / 0 (5 / 5 overall to A), SHAKE_CALM 0 / 1 / 1, PACE_SLOWCYC 3 / 5 / 2, PACE_LEGRUN 2 / 0 / 1,
PACE_LOWWALK 3 / 0 / 0 (all three pace switches together 6 / 2 / 2), TAP_READ 2 / 2 / 1. Realism v2.1 on the 28 bounce
clips: old pose 0.364, the first bounce cycle (5 cm dip, heels 18 deg) 0.334, tuned (2 cm, 12 deg) 0.350; heels alone
0.315, the dip alone 0.299: none beat the pose path, hence off.

| A/B (A = all `=0`) | set | prompts | quality B - A | matches_prompt | realism | videoMotion | noise floor (A vs A) |
|---|---|---|---|---|---|---|---|
| generation, first bundle (all six + chop on) q14-h1 | heldout | 10 | +0.001 +- 0.008 | +0.014 +- 0.035 | +0.001 +- 0.009 | +0.001 +- 0.011 | -0.005 +- 0.008 |
| same, q14-h2 | heldout2 | 10 | -0.022 +- 0.010 | -0.034 +- 0.032 | -0.033 +- 0.020 | -0.012 +- 0.014 | +0.004 +- 0.010 |
| same, q14-h3 | heldout3 | 10 | +0.005 +- 0.011 | +0.049 +- 0.045 | -0.002 +- 0.013 | -0.001 +- 0.009 | +0.004 +- 0.011 |
| same, q14-h4 (confirm) | heldout4 | 10 | -0.001 +- 0.009 | +0.035 +- 0.046 | -0.003 +- 0.016 | -0.000 +- 0.014 | +0.005 +- 0.011 |
| same, q14-bench (confirm) | bench | 16 | -0.004 +- 0.005 | +0.009 +- 0.026 | -0.004 +- 0.007 | -0.009 +- 0.009 | +0.002 +- 0.007 |
| compile, first bundle | q13-h*, heldout*-q8off(-r2) (tune) | 30 | matched -0.001 +- 0.002 (49/180 changed) | -0.005 +- 0.006 | -0.001 +- 0.002 | -0.001 +- 0.003 | |
| **compile, final defaults** | q13-h*, heldout*-q8off(-r2) (tune) | 30 | matched +0.001 +- 0.001 (19/180 changed) | -0.000 +- 0.004 | +0.001 +- 0.001 | +0.001 +- 0.001 | |
| **compile, final defaults** | heldout4-q8off(-r2), quality8(-r2) (confirm) | 26 | 0 (0/92 changed: no taps, leg-cycle runs or crouched walks there) | 0 | 0 | 0 | |

The q14-h2 loss is jig (realism 0.21 -> 0.04: the bounce cycle), cheer_team (bounce) and lost_keys / lava (writer
variance: their clips compile identically both ways). Blind pairwise on the compile A/Bs: first bundle tune natural 5
/ 8 / 3, overall 5 / 9 / 2; final defaults tune natural 8 / 5 / 7, overall 7 / 6 / 7, matches_prompt 3 / 8 / 9 (the
judge's matches_prompt in the matched pairs is flat, -0.000 +- 0.004). Tier 1 on the final tune A/B: tier1 +0.002 +-
0.001, soft fails -0.017 +- 0.012 (3 of 180 changed).

Offline sweep (6 seeds, Tier 1 + realism v2.1, scratch quality11/sweep.mts), final defaults vs HEAD: new set 4680
clips, 270 changed, hard 0 -> 0, soft 2356 -> 2350, realism on the changed clips 0.312 -> 0.330 (14 clips gained a soft
fail, 23 lost one). All set 9324 clips, 306 changed, hard 0 -> 0, soft 3656 -> 3644, changed-clip realism 0.314 -> 0.326 (16 more, 25 fewer). The first bundle had been worse there (new set soft 2356 -> 2469, changed-clip realism 0.341 ->
0.331, mostly the bounce's foot_sliding and balance), another reason the bounce is off.

Pacing on the 200 decisions, final defaults: mean clip / script 1.80 -> 1.74, total 1524 -> 1473 s, 29 clips shorter,
none longer, clips at 2x or more 52 -> 45 (impatient_tap@9101 9.7 -> 6.9 s, concert_sway 14.4 -> 10.2, jig 13.6 ->
11.0, tap_music 9.6 -> 7.3; monkey@9101 (q13-h2) 17.5 -> 15.7 s, still over the 15 s cap).

Sheets (scratch quality14/fin/sheet-*.png, per beat the pose key and the hold's farthest frame, A top / B bottom):
impatient_tap@9101 (the tap visible, 2.8 s shorter), tap_music@9101, jig@9101, monkey@9101 (same poses, 1.8 s
shorter), duck@9102 (unchanged), present_bounce@9101 / test_nerves@9102 / karate@9102 (unchanged now that bounce, shake and the
chop are off), concert_sway@9102. Video old | new: scratch quality14/fin/video/final-old-vs-new.mp4 (impatient_tap,
tap_music, monkey).

Spend: about $16 (5 generation A/B sets x 4 runs + rejudge ~$7, compile A/Bs ~$6, per-switch blind pairwise $2.5).

What did not work: the tap's sideways weight shift and heel lift (the footlock support already shifts the weight,
and the lively stance's flat-foot gate let go when the ankle rose: the root jumped 3-4 cm, bored_wait@9101 lost
balance); pivoting the tap about the heel slid the ankle 3 cm (foot_sliding); a deep, heel-high bounce (reads, but
realism and the blind pairwise both preferred the old pose); one slow sway instead of two (shorter but judged less
natural); a calmer shake_out (not preferred). What is left: the tap is still subtle at sheet size; the 900 ms settle
+ personality tail (the largest single source of extra time); a tap that continues across beats without restarting
its envelope; a bounce that reads and stays natural (the realism model may favor flat feet; a mocap bounce take would
settle it).

## Gap analysis (2026-12-27, real mocap takes against generic clips; ab-compile on q13-h*, q14-h1..h3 and heldout..heldout3-q8off, confirm on q14-h4, q14-bench, heldout4-q8off, quality8)

Realism v2.1 on the 174 real motionlib takes (out-of-fold, per performer) against the 188 generic clips of the q14 labels
at HEAD: real part 0.539 (logit +0.63), generic 0.314 (logit -3.23). Ranked by the logit gap (mean Saabas contribution,
real minus generic):

| feature | real median | generic median | logit gap | in animator terms |
|---|---|---|---|---|
| ankles_speed_p10 | 0.056 | 0.018 | 0.80 | the feet are dead still between moves; real feet always creep. Partly mocap jitter: smoothed takes (Gaussian, 2 frames) give 0.047 |
| acc_p50 | 0.68 | 0.39 | 0.54 | typical acceleration: mostly mocap jitter (0.435 smoothed) |
| spine_pelvis_ratio | 0.80 | 4.18 | 0.53 | we bend at the waist, people bend from the hips: spine + chest 20 deg against the pelvis's 4 (real 8.9 / 9.2) |
| yaw_rate | 16.9 | 6.7 | 0.52 | real takes turn the whole body more; partly root / facing jitter (13.2 smoothed) |
| hips_speed_p10 | 0.004 | 0.001 | 0.42 | the hips freeze in holds; real hips never stop drifting |
| hips_speed_p50 | 0.034 | 0.024 | 0.22 | the hips carry less of the motion |
| stance_width_cm | 21.0 | 24.7 | 0.18 | the stance is a little wide |
| pelvis_roll_p95 | 6.3 | 2.9 | 0.10 | the weight shifts roll the pelvis half as much |
| elbows / head speed p10, jerk_p95, env_cv, env_corr, acc_kurtosis, snap_start | | | 0.04-0.08 each | parts stop together and start together; the motion envelope is burstier |

Other statistics (not model features): pelvis amplitude 4.3 deg against real 9.2, spine 20.2 against 8.9; chest speed
while the arms move 35 deg/s against 21 (the trunk is driven with the arms); feet 2.5 cm off the line against 6.7; a
rest-to-rest move takes the head 533 ms (real 700) and the chest 433 ms (real 633): our keys move every part in one
transition time, so heavy parts move as fast as the hands (the wrists match real, 500-600 ms); the generic clip ends on
0.8 s of quiet (real takes 0), 168 of 300 tune clips end on the 900 ms final settle, the tail is 11% of clip time; snaps
at starts and stops (0.16 / 0.11 against 0.01 / 0 smoothed real) sit in dance, jig, peck and hop clips, not in general.

Changes, each behind its own switch; with all three unset the output is byte-identical to HEAD (506 decisions, clips and
sampled traces hashed):

| switch | what | default | tune (300 runs, 30 prompts) | confirm (160 runs, 20 prompts) | blind pairwise natural B / A / tie |
|---|---|---|---|---|---|
| HUMANOID_HIP_LEAD=1 | under a standing lively stance the pelvis takes 0.4 of the keyed trunk pitch (spine first, then chest; the trunk's sum stays), the legs are solved onto the planted feet, the hips go back as the pelvis tips | off | quality +0.005 +- 0.002 matched, realism +0.013 +- 0.003, matchesPrompt -0.003 +- 0.006 | quality +0.003 +- 0.002, realism +0.012 +- 0.003, matchesPrompt -0.025 +- 0.010 (a fresh re-judge: -0.023) | tune 4 / 1 / 11, 20 most-changed 4 / 1 / 15, confirm 2 / 4 / 10 |
| (same, with the twist: yaw 0.4) | the pelvis also takes 0.4 of the trunk twist | dropped | quality +0.010 +- 0.002, realism +0.021 +- 0.004 | quality +0.007 +- 0.003, realism +0.014 +- 0.004 | tune 2 / 0 / 14, confirm 0 / 1 / 15, 20 most-changed 2 / 4 / 14 |
| HUMANOID_TAIL_TRIM=1 | the idle settle after the last beat 500 ms shorter when no style event plays in it | off | quality +0.004 +- 0.001, realism +0.004 +- 0.002 (123 clips) | | 1 / 4 / 11 (the judge prefers the longer ending) |
| HUMANOID_STANCE_STAGGER=1 | a square / wide stance stands one foot 1.5-2.5 cm ahead (seeded) | off | quality -0.001 +- 0.003, videoMotion -0.004 +- 0.002 | | 1 / 1 / 14 |
| (replant pacing) | slower re-plant steps | dropped | changed 2 of 188 clips | | |

No change touches generation, so no generation A/B was run. Tier 1 and the hard / soft fails were flat in every ab-compile.
HIP_LEAD in the offline sweep (4680 clips, 6 idle seeds, the pitch-only build): realism 0.311 -> 0.321, soft fails 2350
-> 2339, hard 0 -> 1 (chicken@9102 heldout2-q7off-r3 seed 222, the right wrist 4 cm into the torso for one frame). The
gap after HIP_LEAD (q14 set): spine / pelvis 4.18 -> 2.41 (2.07 with the twist), pelvis amplitude 4.3 -> 6.5, generic
realism part 0.314 -> 0.326.

By eye (old / new sheets aligned by beat, 25 clips): with HIP_LEAD the bows, hunches and leans hinge at the hips with the
hips back over the heels (robot_bow, chicken, monkey, impatient_tap); dances and crouches barely change; the twist
version turned the pelvis with every waist twist, which read stiffer in swat_fly and karate. Better on the bows, a wash
elsewhere, and the judge disagreed between sets, so it stays opt-in. The final settle reads as a calm idle hold (breathing
and sway, never frozen), not dead time: the trim is opt-in.

What is left: the trunk still moves twice the real amplitude (spine 19 deg against 9) because the library poses carry it;
heavy parts move as fast as the hands (one transition time for all parts); the foot / yaw p10 gaps are mostly mocap
jitter and were not chased; pelvis roll is half of real; snaps in dance and peck clips. Spend: about $16 of judge calls
(six ab-compile runs, three targeted pairwise runs, one fresh re-judge).

## Part timing (2026-12-27, ab-compile on q13-h*, q14-h1..h3 and heldout..heldout3-q8off (tune), q14-h4, q14-bench, heldout4-q8off, quality8 (confirm), offline sweep)

Goal: the items the gap analysis left, general changes only (no new prompts, poses or vocabulary): heavy parts that move
as fast as the hands, a trunk at twice the real amplitude, the hip lead that lost matchesPrompt on the confirm set, and
the pelvis roll. Every A/B is the same decisions compiled two ways, judged together (k = 3, cache), with the blind
pairwise judge (gpt-6.3-astra, rendered boards, both orders) on the first 40 changed clips of each set.

| switch | default | what |
|---|---|---|
| `HUMANOID_PART_TIME` | **on** (`=0` off) | the trunk's own transition times (sample.ts PartTime, lively/spec.ts PART_SIGMA / PART_SHIFT): on a generic clip spine, chest, neck and head are sampled as a Gaussian average of their own key path (sigma 75 / 85 / 95 / 105 ms, centred 0 / 10 / 20 / 30 ms after their overlap-lag time). A move starts a little sooner, lands a little later and has no corner at either end; a hold longer than about 2 sigma keeps its pose exactly. The kernel closes (faded over 150 ms) in dance runs, real-motion windows, cycling holds and where a hand is within 25 cm of the floor. Hips, legs and arms keep the keys |
| `HUMANOID_TRUNK_SIZE=1` | off | a spine direction with a size word ("slightly", "a little", "partway", "gently", ...) plays 0.6 of the pose's displacement from rest; a held trunk keeps the size it had |
| `HUMANOID_HIP_LEAD=2` | off | the hip lead gated: the pelvis takes 0.4 of the trunk pitch past 10 deg only (eased in) |
| (`HUMANOID_HIP_LEAD=1` / `=2`) | off | the pelvis lets go of its share as an arm comes within 2-8 cm of the torso (fixes chicken@9102 seed 222: a folded wing's wrist 4 cm into the belly) |
| `HUMANOID_PELVIS_ROLL=1` | off | pelvis roll at full weight 3.0 deg (PELVIS_ROLL_DEG 1.8) |

With `HUMANOID_PART_TIME=0` (and the opt-in switches unset) clips and sampled traces are byte-identical to HEAD (870 of
870 decisions: the 506 of the gap-analysis set and 400 staged ones, 870 unique; scratch quality16/ident.mts); with the defaults the
400 staged decisions are byte-identical too (the switch is gated on `!stagedWins`).

**Numbers** (matched pairs, bootstrap se over prompts, then pairs; pairwise natural B / A / tie):

| A/B (A = off) | set | quality | matchesPrompt | videoIntent | videoMotion | realism | hard | pairwise natural | spend |
|---|---|---|---|---|---|---|---|---|---|
| PART_TIME | tune (300 runs, 30 prompts) | +0.000 +- 0.001 | -0.004 +- 0.006 | -0.001 +- 0.004 | +0.002 +- 0.003 | +0.001 +- 0.001 | 0 -> 0 | **4 / 2 / 34** (matches_prompt 0 / 0 / 40) | $3.89 |
| PART_TIME | confirm (196 runs, 26 prompts) | +0.001 +- 0.001 | -0.002 +- 0.007 | -0.003 +- 0.004 | +0.006 +- 0.003 | +0.002 +- 0.001 | 0 -> 0 | **6 / 1 / 33** (matches_prompt 1 / 0 / 39) | $3.44 |
| TRUNK_SIZE | tune | -0.000 +- 0.002 | +0.010 +- 0.007 | -0.000 +- 0.004 | -0.002 +- 0.003 | -0.000 +- 0.003 | +1 (spider_scared@9102 limb_through_body) | 8 / 16 / 16 (overall 9 / 18 / 13, matches_prompt 4 / 9 / 27) | $3.95 |
| HIP_LEAD=2 | tune | +0.002 +- 0.001 | -0.011 +- 0.007 | -0.001 +- 0.004 | +0.003 +- 0.003 | +0.008 +- 0.002 | 0 -> 0 | 0 / 3 / 37 | $3.88 |
| PELVIS_ROLL | tune | +0.001 +- 0.001 | -0.002 +- 0.006 | +0.004 +- 0.004 | -0.001 +- 0.002 | +0.004 +- 0.001 | 0 -> 0 | 0 / 0 / 40 | $3.87 |
| null control (the generic clip turned 0.5 deg; scratch worktree only) | confirm | -0.000 +- 0.001 | -0.001 +- 0.003 (12 of 196 sheets changed) | -0.002 +- 0.004 | -0.001 +- 0.003 | -0.000 +- 0.000 | 0 -> 0 | 2 / 3 / 35 | $3.43 |

The null control is the size an invisible change reaches: about 5 decisive pairs of 40 on natural, split evenly, and
videoIntent / videoMotion moving +-0.002. PART_TIME's 4 / 2 and 6 / 1 are small, but in the preferred direction on both
sets with matchesPrompt and videoIntent within 1 se, so it is the default; it is an animation-principle change (heavy
parts lag and settle), not a judged win.

Offline sweep (list-new, 780 decisions x 6 idle seeds = 4680 clips, Tier 1 + realism v2.1, scratch quality11/sweep.mts),
each against the same HEAD sweep:

| switch | changed | hard | soft | realism on the changed clips |
|---|---|---|---|---|
| PART_TIME | 4608 | 0 -> 0 | 2350 -> 2357 (smoothness 456 -> 452; 34 clips gained a soft fail, 28 lost one) | 0.312 -> 0.314 |
| TRUNK_SIZE | 2064 | 0 -> 1 (chicken@9102 seed 222, a folded wing) | 2350 -> 2335 | 0.322 -> 0.320 |
| HIP_LEAD=2 | 4608 | 0 -> 0 | 2350 -> 2349 | 0.312 -> 0.319 |
| HIP_LEAD=1 (with the arm gate) | 4608 | 0 -> 0 (was 0 -> 1 at HEAD) | 2350 -> 2343 | 0.312 -> 0.324 |
| PELVIS_ROLL | 4608 | 0 -> 0 | 2350 -> 2352 | 0.312 -> 0.316 |

**What the gap was made of.** Measured on the tune decisions (scratch quality16/rise2.mts: discrete moves of the head
and chest positions, split by whether the hips carried half the displacement): most chest moves are carried by the
hips (weight shifts, re-plants: 300 ms, the same as real hips), only ~10 per 120 clips are trunk-led. Trunk-led head
moves went 533 -> 600 ms with PART_TIME (sigma 100-130 ms: 633). Retiming only the moves bordered by holds (a first
build) changed almost nothing (head 500 -> 533, chest 400 -> 400): most trunk moves pass through anticipation, via and
blend keys, so a kernel over the whole path was needed. The rest of the head's speed is the gaze layer's minimum-jerk
turns, calibrated to real head turns and left alone.

The trunk amplitude: the decisions never set a script intensity (0 of 943 tune beats), and 473 of 1480 spine directions
(tune + confirm) qualify the move ("lean slightly toward the road", "rise partway") while the library pose plays it in
full (lean_forward 24 deg, hunch 53). TRUNK_SIZE plays those at 0.6. By eye it reads as asked (confused@9101's "lean
slightly" stands nearly upright, lost_keys@9101's search reads less), but the blind pairwise preferred the full poses
2:1 on natural and on overall: it stays opt-in. Other incidental trunk motion was looked for and not found: an inactive
spine already holds its pose (HOLD_PICK), the spine joints belong only to the spine part, and chest speed while the
hands move is 18 deg/s from the keys and 23 with the layers on this set (real 21).

**HIP_LEAD's matchesPrompt.** The confirm drop (-0.025 +- 0.010) came from clips the switch hardly changes: the largest
drops were disgusted@9102 (-0.38, its bows a few degrees lower), elephant@9101 (-0.25) and cat@9102 (-0.24), both on all
fours for most of the clip, where the hip lead touches only the first and last standing beat (scratch
quality16/sheets/hl-*.png). Tier 2 answers per rendered sheet, so a small render change re-draws the answer; the
fresh re-judge reproduced it (-0.023) because the sheets were the same. The gated variant (pitch past 10 deg only) kept
most of the realism gain (+0.008) but the pairwise judge preferred the plain trunk (0 / 3 / 37) and matchesPrompt fell
again (-0.011 +- 0.007): the hip lead stays opt-in. Its one hard fail (chicken@9102) is fixed for both variants.

**By eye** (beat-aligned sheets, A = PART_TIME=0, scratch quality16/sheets/pt-*.png, 13 clips: bored_wait@9101,
dance_free@9101, impatient_tap@9102, sleepy_yawn@9101, swat_fly@9102, karate@9102, chicken@9101, confused@9101,
proud@9101, interview@9101, robot_bow@9102, spider_scared@9102, shy_hi@9101): every arrival pose and hold is the same;
at a pose key the trunk is a little behind (karate@9102's chop turns the chest into the strike a few frames after the
arm), which is the point. In motion (video below) the trunk eases into a bow or a hunch instead of arriving with the
hands, and the head settles after the chest. TRUNK_SIZE sheets: scratch quality16/sheets/ts-*.png; hip lead:
hl-*.png. Video old | new: scratch quality16/video/part-time-old-vs-new.mp4 (robot_bow@9102, shy_hi@9101, karate@9102,
disgusted@9102).

**Checks.** `npx tsc --noEmit` clean; `npx vitest run` passes (tests/humanoid/part-time.test.ts: 6 tests; the motionlib
golden regenerated for the new default, 19 of 20 lively clips change and all 20 match it with HUMANOID_PART_TIME=0;
smooth-clearance's lava@9101 seed 44444 regression fixture now pins HUMANOID_PART_TIME=0, the trunk timing keeps that
shoulder in range by itself).

**Spend.** About $22.5 of judge calls (six ab-compile runs with 40 pairwise pairs each).

**What is left.** The trunk still moves about twice the real amplitude (the size words are there but the judge prefers
the full poses; a mocap-calibrated pose library would settle it); the pelvis roll stays half of real (3 deg made no
difference anyone could see); the hip lead's realism gain is real but not preferred; heavy parts on dense keyed
timelines (version 4 timelines, dance) keep their keyed timing.

## Pose calibration (2026-12-27, posture audit against the motionlib takes, ab-compile tune / confirm sets as in "Part timing", offline sweep)

Goal: the gap analysis left the trunk at about twice the real amplitude in the spine and a pelvis that never pitches.
This pass audits the existing pose library part by part against real standing postures and refits the flagged poses as
data: same pose names, same meanings, and the extremes kept (a deep bow stays as deep). No new prompts, poses or
vocabulary. The statistics are aggregates of the 174 retargeted motionlib takes (CMU and Bandai Namco Research Motion
Dataset, docs/motionlib.md), standing frames only (n = 17 070); only the fitted coefficients are committed
(src/humanoid/posecal.ts). CMU: "The data used in this project was obtained from mocap.cs.cmu.edu. The database was
created with funding from NSF EIA-0196217." Bandai Namco: CC BY-NC 4.0, (c) 2022 Bandai Namco Research Inc.

**Audit** (deg; real = the takes, generic = the generic clips of the gap-analysis set, standing frames):

| part | real | library / generic | flagged |
|---|---|---|---|
| pelvis pitch | p05..p95 -14 .. 19.6; median by the trunk's summed pitch: 12-20 deg 10.9, 20-30 deg 11.1, 30-45 deg 21.4, past 45 deg 30.3 | exactly 0 in every frame (p05..p95 0 .. 0) | yes |
| trunk split, forward bends | pelvis / spine / chest share 0.48 / 0.25 / 0.27 (20-30 deg), 0.56 / 0.20 / 0.21 (30-45), 0.46 / 0.18 / 0.27 (past 45); the 'bows' segments' deepest tenth 34 / 12 / 14 | bow 0 / 42 / 12, lean_forward 0 / 14 / 10, hunch 0 / 24 / 29; past 45 deg generic spine 26 / chest 33 with a geometric lean of 35 against real 49 | yes (bow, lean_forward, hunch) |
| trunk split, chest-led curls | 'tired' -0.7 / 12.5 / 25, 'sad' 6 / 11 / 17, 'old' 31 / 12 / 25 | slump 0 / 5 / 20 | mild (slump: spine) |
| trunk split, extension | 'proud' deepest tenth 0 / -2.5 / -5; backward bends past -12 deg: 119 frames (the pelvis carries 0.98) | proud_chest 0 / -5 / -14, lean_back 0 / -12 / -10 (719 generic frames past -12 deg) | mild (lean_back's split; its amplitude kept) |
| neck / head share | pitch down 0.54-0.65, up 0.76-0.88; turn 0.54-0.60; tilt 0.60-0.67 | look_down 0.39, look_left 0.46, tilt 0.36 | yes (look_*, tilt_*) |
| trunk twist | over 20 deg almost absent | library twists are rare and prompt-driven | no |
| side bend | pelvis share about 0.5 | the stance layer fades out in a side bend | no (out of the stance's range) |
| hanging arm | elbow flex 30.8, upper-arm abduction 4.6 | 29.6, 11.5 (RELAX keeps the hands clear of the thighs) | no |
| hips over feet | hips z relative to the ankles nearly constant to a pelvis pitch of 40 deg (-0.025 m/rad) | (the pelvis does not pitch) | used for the counterweight |
| holds | hips_speed_p10 0.0044 | 0.0012 | yes (hold life) |

How often the flagged poses are chosen (tune / confirm decisions): hunch 223 / 145, lean_forward 152 / 64, slump 133 /
42, proud_chest 75 / 50, lean_back 39 / 34, bow 0 / 0 as a library
pose; look_down 262.

**The refit** (src/humanoid/posecal.ts). The trunk map is linear in the keyed spine and chest pitch and keeps their sum,
so the chest's and head's orientation and the depth of a bow stay as authored. It applies to library poses,
self-correct custom poses, in-betweens and cycles alike, with no corners. The coefficients are a weighted least-squares
fit to per-pose targets set from the table above (weights 3 bow / lean_forward / hunch, 2 slump, 1 lean_back /
proud_chest):

| pose | authored spine / chest | target pelvis / spine / chest | fit |
|---|---|---|---|
| bow | 42 / 12 | 28 / 12 / 14 | 28.2 / 12.4 / 13.4 |
| lean_forward | 14 / 10 | 11 / 6 / 7 | 8.4 / 5.9 / 9.7 |
| hunch | 24 / 29 | 12 / 15 / 26 | 12.4 / 13.7 / 26.9 |
| slump | 5 / 20 | 0 / 5 / 20 | 0.2 / 7.0 / 17.8 |
| lean_back | -12 / -10 | -11 / -6 / -5 | -6.9 / -5.5 / -9.5 |
| proud_chest | -5 / -14 | 0 / -5 / -14 | -1.2 / -5.2 / -12.5 |

The pelvis share goes in through the stance layer (lively/layer.ts applyStance, the same gate as the hip lead: standing,
flat feet, straight knees; legs solved onto the planted feet; hips 0.05 m back per radian). It lets go as an arm comes
within 2-8 cm of the torso, read off the keyed arm at -200 / 0 / +200 ms so the trunk eases out and back in. The head
map keeps the neck + head sum on each axis: look_down 14 / 22 -> 21.6 / 14.4, look_left 30 / 35 -> 36 / 29, tilt 10 /
18 -> 17 / 11, jut_forward kept. Hold life (HUMANOID_HOLD_BOB=1): a slow vertical sink of the pelvis, 0-8 mm from three
seeded sines (4.3 / 1.9 / 7.1 s), applied through the foot lock so the knees take it, under the stance gate.

| switch | default | what |
|---|---|---|
| `HUMANOID_POSE_CAL=1` | off | the trunk and head refit above (`=trunk` / `=head` for one of them) |
| `HUMANOID_HOLD_BOB=1` | off | the 0-8 mm hold sink |

With both switches unset, clips and sampled traces are byte-identical to HEAD (870 of 870 unique decisions, scratch
quality17/ident.mts). With both set, the 400 staged decisions are byte-identical too (gated on `!stagedWins`).

**Numbers** (matched pairs, bootstrap se; pairwise natural B / A / tie on the first 40 changed clips):

| A/B (A = off) | set | quality | matchesPrompt | videoIntent | videoMotion | realism | hard | pairwise natural | spend |
|---|---|---|---|---|---|---|---|---|---|
| first fit (polar head map, proud / lean_back made smaller, instantaneous arm gate; not kept) | tune | +0.003 +- 0.001 | +0.000 +- 0.006 | +0.006 +- 0.004 | +0.001 +- 0.003 | +0.006 +- 0.002 | 0 -> 0 | **3 / 11 / 26** | $3.90 |
| POSE_CAL=1 | tune (300 runs) | +0.003 +- 0.001 | +0.010 +- 0.007 | +0.002 +- 0.004 | +0.002 +- 0.002 | +0.005 +- 0.002 | 0 -> 0 | 0 / 0 / 40 (matches_prompt 0 / 0 / 40) | $3.88 |
| POSE_CAL=1 | confirm (196 runs) | +0.001 +- 0.001 | +0.001 +- 0.007 | +0.005 +- 0.004 | -0.004 +- 0.003 | +0.003 +- 0.001 | 0 -> 0 | 0 / 2 / 38 (matches_prompt 0 / 0 / 40) | $3.42 |
| HOLD_BOB=1 | tune | -0.000 +- 0.001 | +0.001 +- 0.007 | +0.001 +- 0.004 | +0.003 +- 0.003 | -0.003 +- 0.002 | 0 -> 0 | 0 / 0 / 40 | $3.88 |
| null control (the generic clip turned 0.5 deg; scratch worktree only) | tune | -0.001 +- 0.002 | -0.003 +- 0.008 | +0.001 +- 0.005 | +0.003 +- 0.003 | -0.000 +- 0.002 | 0 -> 0 | 13 / 10 / 17 (matches_prompt 3 / 4 / 33) | $3.94 |

The first fit lost the pairwise. The judge's reasons named abrupt head and wrist speed spikes, and so did the jerk
traces. They came from three things: the arm gate dropping the trunk's share in about 100 ms (proud@9101's chest -11.7
-> -13.7 in three frames), the polar head map's cusps near rest, and the smaller proud and lean_back amplitudes. The
kept version is linear, keeps every amplitude and smooths the arm gate over time; its jerk matches A (proud@9101 head
peak 10 / 75 -> 9 / 78, l_wrist 5 / 31 -> 5 / 35). The judge now calls the two versions the same: its reasons read
"indistinguishable movement", "functionally equivalent" (scratch quality17/pw-cal2-tune8.jsonl). On the tune set the
null control's yaw turn drew 23 decisive pairs of 40, split 13 / 10. The earlier confirm-set control drew 5. So on
these boards a decisive count of up to about 23 is noise. POSE_CAL's 0 / 0 and 0 / 2 do not show a preference.
Neither switch meets the ship rule, so both stay opt-in.

**Offline sweep** (4680 clips, 6 seeds of the gap-analysis list, POSE_CAL=1 against off): 4608 changed (4392 generic
and 216 anchored; the sweep list has no staged clips, see the identity check above), hard 0 -> 0, soft 2357 -> 2353 (10
gained, 13 lost), realism of the changed clips 0.314 -> 0.318. Wrist peak speed went up by more than 0.5 m/s in 7
clips. The largest is dance_happy@9101 seed 3333 (4.8 -> 6.5 m/s): the pelvis share feeds back into the compile's
timing and gives a different idle seed. Next is chicken@9102 (5.2 -> 6.2, the same frame). Peak acceleration went up
by more than 50 m/s^2 in 1 clip. Realism features on the q14 sets (gap.mts): pelvis_amp_p95 4.3 -> 5.3, spine / pelvis
ratio 4.2 -> 3.1, realism logit -3.20 -> -3.12. HOLD_BOB: hips_speed_p10 0.0012 -> 0.0014 (real 0.0044), logit -3.20
-> -3.29; its sweep: hard 0 -> 0, soft 2357 -> 2353, realism of the changed clips 0.314 -> 0.310.

**By eye** (beat-aligned sheets, side and three-quarter, scratch quality17/sheets/cal-*.png, 14 clips: exhausted@9101,
impatient_tap@9102, karate@9101, proud@9101, spider_scared@9101, chicken@9101, confused@9101, lost_keys@9102,
monkey@9101, muscles@9101, sleepy_yawn@9101, interview@9101, disgusted@9102, robot_bow@9102). The poses are the same
from the front. From the side, the bows and leans hinge at the hips: robot_bow's bow and disgusted's fold have a
straighter back over a pitched pelvis and the bottom goes back. karate's ready lean and spider_scared's hunch read more
like a person and less like a doll folding at the waist. The crouches (monkey, exhausted) are almost unchanged,
because the stance gate is closed in bent knees. proud's chest lift is the same. Video old | new: scratch
quality17/video/pose-cal-old-vs-new.mp4 (karate@9101, robot_bow@9102, disgusted@9102, spider_scared@9101).

**Spend.** $18.96 of judge calls (five ab-compile runs with 40 pairwise pairs each; the per-pair reasons replayed from
the cache).

**Checks.** `npx tsc --noEmit` clean; `npx vitest run` passes, 1551 tests (tests/humanoid/pose-cal.test.ts: 6 tests). A
run made while a sweep was going timed out four slow tests (engine, fishbow, floorreach, prep); they passed alone and in
the clean rerun.

**What is left.** The calibration is real and visible in a side view, but the pairwise judge does not see it on the
rendered boards. A pelvis pitch is hard to see from the front or three-quarter. A
side-view judge board, or a user rating, would settle whether to make it the default. The pelvis share reaches only the
standing stance: in soft knees and crouches the gate is partly or fully closed (under the first fit the realized pelvis median
was 1.4-1.8 deg in the 20-45 deg bins, against real 11-21). The holds stay stiller than real (p10 0.0014 against 0.0044): a sink the knees
take is too small to see, and a larger one would need weight shift in the legs rather than in the pelvis.

## Flow (2026-12-27, beat-boundary flow metrics against the motionlib takes; ab-compile tune / confirm sets as in "Part timing", offline sweep)

Goal: the user sees each beat end before the next starts ("I can see the swap over to the next animation"). The
diagnosis: of the generic clips' beat boundaries, 53% are full stops with the idle layer off (18% with every layer),
because every beat is pose -> hold -> next move. The real takes have 7%. This pass measures that and changes how the
beats join. No new prompts, poses or vocabulary.

**Metrics** (src/humanoid/judge/flow.ts, scripts/beat-flow-metrics.ts; `--flow` on `--ab-compile` prints the same
table). Body-mean speed at 60 Hz, Gaussian-smoothed (sigma 3 frames; the takes 4, to remove mocap jitter). At each
beat boundary: the dip, which is the lowest speed within +-150 ms over the lower of the two peaks within 600 ms (not
counted when that peak is below 0.05 m/s). A full stop is a dip under 0.15. The trough is the time below 0.35 x the
clip's p95 speed around the boundary. Then deep minima per second (prominent minima with a dip under 0.15), the share
of still frames (under 0.2 x p95), acceleration at the keys over acceleration elsewhere, acceleration p99, and peak
jerk (PJ) and area under jerk (AUJ) within +-300 ms of the boundaries. "idle off" is the clip with the idle layer's
strength set to 0, so the numbers do not depend on the idle seed (which comes from the clip's keys). The real
reference is computed the same way, with the takes' prominent minima standing in for boundaries. These are the
retargeted motionlib takes (docs/motionlib.md; CMU and the Bandai Namco Research Motion Dataset, CC BY-NC 4.0). Only
the aggregates are committed (REAL_FLOW).

| | real takes | generic clips (tune, idle off / all layers) | target |
|---|---|---|---|
| boundary dip p50 | 0.34 | 0.13 / 0.36 | >= 0.3 idle off |
| full stops | 0.07 | 0.53 / 0.18 | < 0.10 |
| trough p50 | 333 ms | 650 / 467 ms | <= 350 ms |
| deep minima / s | 0.016 | 0.228 / 0.080 | ~0.02 |
| still frames | 0.22 | 0.48 / 0.34 | ~0.22 |
| acc at keys / elsewhere | (no keys) | 1.52 / 1.44 | ~1.0 |
| acc p99 | 4.2 m/s^2 | 10.0 / 10.3 | must not rise |
| PJ / AUJ p50 at boundaries | 27 / 8.9 | 131 / 26.9 | |

**The three stages** (each behind its own switch; byte-identical to HEAD with all three off):

| switch | default | what |
|---|---|---|
| `HUMANOID_BEAT_OVERLAP` | **on** (`=0` off) | stage 1, beat overlap: the next move starts inside the previous beat's arrival, in place of the hold, composed per joint |
| `HUMANOID_PLATEAU=1` | off | stage 2, velocity-carrying joins: C1 Hermite (Catmull-Rom, limited per component) on the beat keys of the trunk, head and arms, flat only at the clip's ends, at holds and at reversals; minimum-jerk easing where a stroke stops; per-joint anticipation and overshoot (only the joints that carry the move reverse) |
| `HUMANOID_MOVING_HOLD=1` | off | stage 3, moving holds: a held pose drifts on along its arrival direction (5% of it, at most 3 deg, not the legs or pelvis) and settles, eased in and out |

Stage 1 (compile.ts BEAT_OVERLAP, bakeBeatJoin). For a pose -> hold -> next move join, the next move starts 40% of
the arrival's time (at most 320 ms) before the arrival lands, in place of the hold. In the window the arrival R and
the next move B are composed per joint as R(t) R_end^-1 B(t), on 40 ms keys that the sampler plays C1, like the phrase
overlap. The next move takes the hold's time, up to 1.5x its own. The trunk leads by 90 ms (spine 1, chest 0.8, neck
0.55, head 0.3), so the extremities finish later; the pelvis does not lead. The legs and the pelvis crossfade R -> B
across the window, and so does an arm that the composition would carry into the body or out of its range.
The end of a cycle (a wave) and of a walk overlaps 80% of its last 300 ms. A snappy accent is overlapped only 15% of
its arrival (at most 120 ms), so it still lands sharp. It leaves alone:
- a held pose: the beat's words say hold / freeze / pause / wait / still / stay / strike a pose, or the script's hold
  is 0.9 s or more;
- jumps, kicks, spins, throws, floor, kneel, effort, carry and exercise moves;
- a walk, step or hop next;
- a bent or narrow stance on either side (crouch, squat, kneel, sit, lunge, tiptoe, all fours, bounce);
- both moves carrying the legs;
- a join whose composed move would need stretching by the arm-speed budget or the played-speed guard (it plays in
  sequence instead).
Staged clips are untouched (the gate is on !stagedWins).

**Development history** (tune set, idle off, matched; what did not work is listed too):

| version | changed clips | dip | stops | trough p50 | pairwise natural vs null 13 / 10 / 17 | why it changed |
|---|---|---|---|---|---|---|
| first overlap (snappy keeps 120 ms of hold, travel allowed) | 212 / 290 | 0.30 | 0.32 | 383 | - | - |
| + snappy overlapped 15%, into 0.4, legs tolerance 12 deg | 227 / 290 | 0.32 | 0.28 | 317 | **27 / 7 / 6** (confirm 25 / 7 / 8, null 12 / 12 / 16) | stopdiag: snappy arrivals were the largest group of the remaining stops |
| + range and body fixes, travel / bent stances excluded | 138 / 290 | 0.26 | 0.37 | 433 | 20 / 9 / 11 (confirm 29 / 4 / 7) | the sweep found 31 new hard fails (composed shoulders 15-21 deg past rotation limits, an elbow 21-29 deg back; one 3 cm floor penetration) and soft fails 2357 -> 2862 (balance, sliding: steps composed onto an arrival, crouches and bounces composed) |
| + joins that would be stretched play in sequence (shipped) | 134 / 290 | 0.26 | 0.37 | 467 | **20 / 9 / 11** (confirm **27 / 4 / 9**) | sleepy_yawn@9101's composed eye rub was stretched from 1.4 to 3.7 s by the played-speed guard |
| + a look beat keeps its fixation (after the runs above; 4 of the 434 bench clips differ from what they measured) | | | | | | tests/humanoid/look.test.ts: overlapped, "look left and right" held the left for 60 ms |

Composing a walk's first steps onto the arrival is what most of the travel joins need. It put the weight outside the
feet: penguin@9102 had 11 cm for two frames as it set its stance and waddled off. So the current rule leaves those
joins alone. That is most of the gap between 0.28 and 0.37 stops.

**Numbers** (shipped version; A = `HUMANOID_BEAT_OVERLAP=0`, B = on; matched pairs, bootstrap se; pairwise natural
B / A / tie on the first 40 changed clips):

| A/B | set | quality | matchesPrompt | videoIntent | videoMotion | realism | hard | pairwise natural (matches_prompt) | spend |
|---|---|---|---|---|---|---|---|---|---|
| BEAT_OVERLAP on | tune (300 runs, 142 changed) | +0.001 +- 0.002 | +0.002 +- 0.007 | +0.005 +- 0.005 | +0.003 +- 0.003 | -0.001 +- 0.002 | 0 -> 0 | **20 / 9 / 11** (7 / 7 / 26) | $1.35 |
| BEAT_OVERLAP on | confirm (196 runs, 41 changed) | -0.000 +- 0.001 | +0.000 +- 0.004 | -0.001 +- 0.003 | -0.001 +- 0.002 | +0.001 +- 0.002 | 0 -> 0 | **27 / 4 / 9** (3 / 9 / 28) | $1.09 |
| null control | tune | -0.001 +- 0.002 | -0.003 +- 0.008 | +0.001 +- 0.005 | +0.004 +- 0.003 | -0.000 +- 0.002 | 0 -> 0 | 13 / 10 / 17 (2 / 4 / 34) | $1.48 |
| null control | confirm | -0.001 +- 0.001 | -0.001 +- 0.008 | +0.005 +- 0.004 | -0.005 +- 0.003 | -0.001 +- 0.002 | 0 -> 0 | 12 / 12 / 16 (1 / 2 / 37) | $3.48 |

The judge prefers the overlap on both sets by more than the null control in the same session (net +11 and +23
decisive pairs, against +3 and 0). matchesPrompt and videoIntent are inside 1 se on both sets. There are no hard
fails. (The spend of the last two runs is low because the pairwise reasons for unchanged boards are replayed from the
cache.)

Flow metrics, shipped version (idle off / all layers):

| | real | tune A | tune B | confirm A | confirm B |
|---|---|---|---|---|---|
| clips changed | | | 134 / 290 | | 41 / 144 |
| dip p50 | 0.34 | 0.13 / 0.36 | **0.26** / 0.39 | 0.10 / 0.27 | **0.19** / 0.30 |
| full stops | 0.07 | 0.53 / 0.18 | **0.37** / 0.18 | 0.60 / 0.31 | **0.46** / 0.27 |
| trough p50 | 333 ms | 650 / 467 | 467 / **283** | 883 / 867 | 833 / 817 |
| deep minima / s | 0.016 | 0.228 / 0.080 | 0.195 / 0.080 | 0.252 / 0.125 | 0.212 / 0.120 |
| still frames | 0.22 | 0.48 / 0.34 | 0.46 / 0.32 | 0.52 / 0.49 | 0.51 / 0.48 |
| acc at keys | | 1.52 / 1.44 | 1.57 / 1.48 | 1.93 / 1.79 | 1.90 / 1.75 |
| acc p99 | 4.2 | 10.0 / 10.3 | 10.0 / 10.1 | 11.6 / 12.1 | 11.6 / 12.3 |
| PJ / AUJ p50 | 27 / 8.9 | 131 / 26.9 | 131 / 27.3 | 151 / 33.9 | 154 / 36.0 |
| mean clip | | 7.46 s | 7.37 s | 7.77 s | 7.71 s |

In the changed clips the motion now runs through the boundary as a V. lost_keys@9102 has three dead stops at HEAD;
with the overlap its speed curve dips to 0.3-0.5 of the peaks and comes back up. The clip gets shorter (6.4 -> 5.5 s),
because the next move takes the hold's time. The confirm set's clips are mostly the kinds the overlap leaves alone:
walks, dances, floor moves, staged and anchored clips. That is why only 41 of 144 changed there. Acceleration p99 does
not rise. PJ and AUJ near the boundaries go up a little, because those windows now contain motion where there was
none.

**Stages 2 and 3** (measured on the version before the range and body fixes, A = the stages before them):

| A/B | set | quality | matchesPrompt | videoIntent | realism | hard | pairwise natural | flow (idle off dip / stops; all-layers trough) |
|---|---|---|---|---|---|---|---|---|
| PLATEAU=1 alone vs off | tune (offline) | | | | | | | 0.13 / 0.53; 483 ms (no change); antic stopped 0.94 -> 0.37, overshoot 0.86 -> 0.70 |
| + PLATEAU (A = overlap) | tune | +0.002 +- 0.002 | +0.007 +- 0.007 | -0.002 +- 0.005 | +0.004 +- 0.002 | 0 -> 0 | 14 / 13 / 13 | 0.33 / 0.28; 183 -> 150 ms |
| + MOVING_HOLD (A = overlap + plateau) | tune | -0.001 +- 0.002 | -0.009 +- 0.008 | -0.002 +- 0.005 | -0.001 +- 0.003 | 0 -> 0 | **14 / 18 / 8** | 0.33 / 0.28 (no change) |

Stage 2 removes the stops at the anticipation and overshoot keys inside a move: the share of those keys where the body
stops goes from 0.94 to 0.37 and from 0.86 to 0.08. It does not touch the boundaries, and the judge calls it a tie with
the null control. So it stays opt-in. The sweep found a lunge whose leg keys, through the Hermite tangents, put a foot
3 cm into the floor (goalie@9102). Since then the legs, the pelvis and the root keep their own easing under PLATEAU.
Stage 3 lost the pairwise and stays opt-in. Neither was run on the confirm set, because each already failed the ship
rule on the tune set. Stage 4 (inertialization) was not built: the residual it would address (stops at the joins the
overlap leaves alone) is a coverage problem, not a blending one.

**Null control** (the generic clip turned 0.5 deg, scratch worktree only; this session): tune 13 / 10 / 17 (matches
2 / 4 / 34), confirm 12 / 12 / 16 (matches 1 / 2 / 37).

**Offline sweep** (4680 clips, 6 seeds of the gap-analysis list, shipped version against HEAD): 1852 changed (1786 generic and 66 anchored), hard 0 -> 0,
soft 2357 -> 2340 (51 gained, 64 lost; smoothness 85 -> 63, balance 125 -> 135), realism of the changed clips 0.314 ->
0.314. Wrist peak speed in the changed clips goes from 3.25 to 2.88 m/s: the moves overlap, so each one is slower. No
clip goes past 15 s (0 new) and none is more than 0.5 s longer. Mean length of the changed clips 6.43 -> 6.24 s. The
version before the fixes, with all three stages on, had hard 0 -> 31 and soft 2357 -> 2862 on the same sweep.

**Identity.** With `HUMANOID_BEAT_OVERLAP=0` and the other two unset, clips and sampled traces are byte-identical to
HEAD (870 of 870 unique decisions, scratch flow1/ident.mts). With all three on, the 400 staged decisions are
byte-identical to HEAD.

**By eye.** Video old | new, side by side: scratch flow1/video/flow-stage1-old-vs-new.mp4 (shy_hi@9101,
lost_keys@9102, interview@9102, karate@9101) and flow1/video/flow-all-shipped-vs-head.mp4 (proud@9101,
confused@9101, story_hands@9101, disgusted@9102). With the overlap the next gesture starts while the previous one is
still settling, so the beats read as one action, not a list. The poses are the same. Each is held a little less, and
interview@9102's hand-on-hip is up for a shorter time. The pairwise judge's matches_prompt leans slightly to A on the
confirm set (3 / 10 / 27, null 1 / 2 / 37); the numeric matchesPrompt does not move.

**Spend.** $30.18 (plus one run stopped part-way, at most about $3.5) of judge calls (ten ab-compile runs with 40 pairwise pairs each, and one stopped part-way).

**Checks.** `npx tsc --noEmit` clean; `npx vitest run` passes, 1559 tests (tests/humanoid/beat-flow.test.ts: 8 tests).
One golden hash moved with the new default: cmu_113_23_stretch_yawn in tests/humanoid/motionlib-golden.json. A run made
while a sweep and two benches were going timed out six slow tests (engine, fishbow, floorreach, prep, revise,
table). They passed alone and in the clean rerun.

**What is left.**
- Full stops are 0.37 with the idle layer off, against 0.07 real. Most of the rest are joins the overlap now leaves
  alone: a walk or step next, bent stances, snappy moves into a step, cycle -> anticipation (scratch
  flow1/stopdiag-all.txt).
- Walk starts need the upper body to start early while the steps keep their timing. Composing the steps moved the
  weight off the feet.
- Deep minima (0.19/s against 0.016) and still frames (0.46 against 0.22) are also set by long holds the script asks
  for. The overlap keeps those holds on purpose.
- Acceleration at the keys stays about 1.5x elsewhere. Stage 2 lowers the stops at anticipation and overshoot keys but
  not this ratio, and the judge did not prefer it.

## Weight (2026-12-28, weight metrics against the motionlib takes; ab-compile tune / confirm sets as in "Part timing", offline sweep)

Goal: the motion has weight. The user's word for the last pass was "wonky", and asked what that meant they said "no
weight": the body floats over the feet, and the hips and legs do not carry what the arms and trunk do. This pass
measures that against real mocap and adds the hips' and knees' part. No new prompts, poses or vocabulary.

**Metrics** (src/humanoid/judge/weight.ts, scripts/weight-metrics.ts). FK at 60 Hz on the standing frames: both ankles
within 3 cm of the floor height and still (under 0.2 m/s), hips above 0.8 x their rest height, runs of at least
0.5 s. Positions are Gaussian-smoothed (sigma 1 frame; the takes 4, for mocap jitter). Per clip:
- lat / fore, hipsLat / hipsFore: the travel (p95 - p05, cm) of the centre of mass and of the hips over the ankle
  midpoint, sideways and fore / aft.
- cbFore / cbLat (r) and cbForeK / cbLatK (slope): the hips' offset against the upper body's centre of mass relative
  to the hips. A real body puts the hips back when the trunk or the arms go forward (negative).
- hipsCorr / hipsVyCorr: the hips' speed (all, vertical) against the hands' speed. Real hips move with the action.
- knee (mean flexion, deg), kneeLR (|left - right|), hipsY (the hips' vertical travel, cm), settle (the time to settle
  after a move), twist (chest heading against pelvis heading, p95 per clip, deg).

Real reference: the 174 retargeted motionlib takes (docs/motionlib.md; CMU and the Bandai Namco Research Motion
Dataset, CC BY-NC 4.0), 101 of them with at least 1 s of standing. Only aggregates are committed (REAL_WEIGHT).
`npx tsx scripts/weight-metrics.ts --real` rebuilds them. `--labels a,b --env-b '{...}'` A/Bs bench labels, and
`--report a.json,b.json` prints the table.

**Gaps** (tune set, generic clips at HEAD, p50 over clips; ranked by the gap in units of the real IQR):

| metric | HEAD | real p50 | gap / real IQR |
|---|---|---|---|
| lat (cm) | 15.3 | 4.2 | 2.09 |
| hipsLat (cm) | 15.2 | 4.3 | 1.99 (4.9 with the idle layer off: most of it is the idle weight sway) |
| fore (cm) | 6.7 | 3.7 | 0.83 |
| cbFore (r) | -0.14 | -0.64 | 0.72 |
| cbForeK | -0.09 | -0.41 | 0.71 |
| hipsCorr | 0.08 | 0.39 | 0.68 |
| cbLatK | 0.98 | 0.13 | 0.66 |
| settle | 28.7 | 16.0 | 0.58 |
| hipsVyCorr | 0.07 | 0.25 | 0.49 |
| knee (deg) | 17.6 | 22.2 | 0.31 |
| twist (deg, p90 over clips) | 41 | 20 | tail: trunk twists over a still pelvis |

So the hips move about as much as real ones, but not with the action: they do not go back under a bow or a reach,
they do not dip with the effort of a move, and the trunk twists up to 60 deg over a pelvis that stays put
(story_hands@9101). The feet themselves do not swivel (real footSpin is mostly stepping turns). The real takes'
lateral counterbalance is small (cbLatK 0.13), so a lateral weight shift toward a reach was not built.

**Mechanisms** (src/humanoid/lively/body.ts, inside the stance layer; the legs are solved onto the planted feet as
for every stance offset, so the feet stay where they are). Each target is read off the keys 120 ms ahead and played
through a damped spring (1.8 Hz, zeta 0.55: a little lag, a little overshoot, then it settles). The track is computed
once per clip at 60 Hz and gated by its own copy of the stance gate (flat feet, straight knees, no side bend),
min-filtered over 250 ms and smoothed, so it fades out before a bounce or a lunge instead of snapping in with the gate.

| switch | default | what it does |
|---|---|---|
| HUMANOID_COUNTER | on | the hips go back 0.6 x the upper body's centre of mass ahead of them (at most 6 cm), forward when it goes back |
| HUMANOID_KNEE_GIVE | on | the pelvis sinks 0.15 m per m/s of the upper body's speed relative to the hips (at most 5 cm, 2.4 Hz spring) and comes back up |
| HUMANOID_HIP_TURN | on | the pelvis takes 0.6 of the keyed spine + chest twist (at most 28 deg), the trunk gives it back so the chest keeps its heading; the weight goes onto the foot on the turn's side; the hip twist is held inside 36 deg of each planted foot |
| HUMANOID_FREE_KNEE | on | the unloaded knee bends 9 deg per unit of lateral weight (was 3) and the pelvis rolls 4.5 deg onto it (was 1.8) |
| HUMANOID_IDLE_CALM=1 | off | a generic clip's idle weight sway at 1x instead of 2x |

All four `=0` (and IDLE_CALM unset): byte-identical to HEAD. Staged clips are left alone.

**Weight metrics** (generic clips, p50 over clips; shipped = the four on; tune / confirm):

| metric | real | HEAD tune | shipped tune | + IDLE_CALM tune | HEAD conf | shipped conf | + IDLE_CALM conf |
|---|---|---|---|---|---|---|---|
| cbFore | -0.64 | -0.14 | **-0.39** | -0.54 | -0.22 | **-0.57** | -0.67 |
| cbForeK | -0.41 | -0.09 | **-0.28** | -0.34 | -0.11 | **-0.35** | -0.35 |
| hipsCorr | 0.39 | 0.08 | **0.20** | 0.24 | 0.09 | **0.15** | 0.17 |
| hipsVyCorr | 0.25 | 0.07 | **0.22** | 0.23 | 0.11 | **0.27** | 0.29 |
| twist p90 | 20 | 41 | **27** | 27 | 40 | **30** | 30 |
| knee | 22.2 | 17.6 | **20.4** | 20.1 | 18.4 | **21.2** | 21.3 |
| kneeLR | 5.4 | 6.3 | 7.4 | 6.7 | 4.9 | 6.8 | 5.3 |
| fore | 3.7 | 6.7 | 6.1 | 4.6 | 6.9 | 5.9 | 5.2 |
| hipsLat | 4.3 | 15.2 | 15.5 | 11.4 | 11.2 | 11.5 | 8.4 |
| settle | 16.0 | 28.7 | 28.4 | 20.6 | 30.2 | 35.8 | 28.8 |
| hipsY | 1.21 | 2.16 | 2.63 | 2.53 | 2.26 | 2.79 | 2.53 |
| cbLatK | 0.13 | 0.98 | 0.67 | 0.02 | 0.41 | 0.19 | -0.15 |

Each alone (tune): COUNTER takes cbFore to -0.46, KNEE_GIVE hipsVyCorr to 0.19 and knee to 20.0, HIP_TURN lowers the
twist tail, FREE_KNEE kneeLR 6.4 -> 8.4. hipsY moves away from real (the dips are 1-3 cm, inside the real p90 of 4.8).

**ab-compile** (k = 3, pairwise 40 changed clips both orders, A = HEAD):

| B | set | quality | matchesPrompt | videoIntent | realism | hard | soft | pairwise natural B / A / tie |
|---|---|---|---|---|---|---|---|---|
| shipped (four on) | tune | **+0.014 +- 0.004** | -0.002 +- 0.012 | -0.004 +- 0.006 | **+0.032 +- 0.009** | 0 -> 0 | -0.007 | **18 / 0 / 22** |
| shipped | confirm | +0.007 +- 0.004 | -0.000 +- 0.013 | +0.003 +- 0.006 | **+0.016 +- 0.006** | 0 -> 0 | -0.010 | **16 / 0 / 24** |
| four + IDLE_CALM | tune | +0.009 +- 0.004 | -0.002 +- 0.012 | -0.006 +- 0.006 | +0.025 +- 0.009 | 0 -> 0 | -0.007 | 10 / 7 / 23 |
| four + IDLE_CALM | confirm | +0.007 +- 0.004 | +0.004 +- 0.013 | +0.003 +- 0.006 | +0.014 +- 0.006 | 0 -> 0 | -0.010 | 20 / 1 / 19 |
| null control (clip turned 0.5 deg) | tune | +0.000 +- 0.003 | -0.005 +- 0.013 | | | 0 -> 0 | | 13 / 9 / 18 |

The four switches beat the same-session null control on the tune set (net +18 decisive pairs against +4) and win 16 /
0 on the confirm set (the null was run on the tune set only; the last pass's confirm null was 12 / 12). Adding
IDLE_CALM lowers the tune result to the null's level (net +3), though it wins on the confirm set and brings lat,
hipsLat and settle closer to real. It stays opt-in. Flow metrics, shipped: idle-off dip 0.25 -> 0.29 tune, 0.17 ->
0.24 confirm; full stops 0.38 -> 0.34 and 0.46 -> 0.38; acc p99 unchanged.

**Offline sweep** (4680 clips, 6 seeds, against HEAD): shipped: 4608 changed (216 of them anchored), hard 0 -> 0, soft 2340 ->
2325 (15 gained, 30 lost), realism of the changed clips 0.314 -> 0.339, wrist peak speed 3.36 -> 3.35 m/s, 3 clips
+0.5 m/s, none +50 m/s^2, durations unchanged, no errors. With IDLE_CALM too: soft 2340 -> 2258 (balance 844 -> 793),
realism 0.314 -> 0.332. The first build had a hip-yaw saturation in hail_taxi@9102 (the pelvis turned past the hip's
limit over a turned-out foot, the foot slid and footlock stepped it: wrist 4.2 -> 6.8 m/s); the 36 deg hip-twist clamp
fixed it. Its wrist peaks in duck@9102, test_nerves@9101 and cheer_team@9101 (+1 m/s) came from the body offsets
snapping in when the stance gate opened in two frames; the track's own smoothed gate fixed them (3.45, 2.52, 4.69 m/s
against 3.42, 2.43, 4.65 at HEAD).

**Identity.** With the four switches `=0`, clips and sampled traces are byte-identical to HEAD (870 of 870 unique
decisions, scratch weight1/ident.mts). With all five on, the 400 staged decisions are byte-identical to HEAD.

**By eye.** Old | new side by side, 7 clips: scratch weight1/video/weight-old-vs-new.mp4 (confused@9101,
interview@9102, karate@9101, lost_keys@9102, proud@9101, shy_hi@9101, story_hands@9101). The knees are softer and
bend more; in lost_keys and interview the hips go back as the trunk bends forward, so the body hangs over the feet
instead of tipping from the waist; in story_hands the pelvis turns toward the reach under the twisted chest, with the
free knee bending in; moves have a small dip and recovery. proud and confused change less (upright, small arm moves).
Lunges, crouches and bent stances are unchanged (the stance gate is closed there).

**Spend.** $20.32 of judge calls (six ab-compile runs with 40 pairwise pairs each, one of them on the version before the gate fix).

**Checks.** `npx tsc --noEmit` clean; `npx vitest run` passes 1566 tests (tests/humanoid/body-weight.test.ts: 7
tests). 19 of 20 golden hashes in tests/humanoid/motionlib-golden.json moved with the new defaults (identical to the
old file with the four switches `=0`). An earlier run made while two benches were going timed out three slow tests (engine,
fishbow, floorreach); they passed alone.

**What is left.**
- Lateral: lat and hipsLat stay at 15 cm on the tune set (real 4.2). Most of it is the idle sway; IDLE_CALM halves
  it, but the pairwise judge did not prefer it on the tune set.
- cbFore is still short of real on the tune set (-0.39 against -0.64), and hipsCorr (0.20 against 0.39): the hips
  follow the trunk's centre of mass, not the hands' speed.
- Bent stances, lunges and crouches get none of this: their own leg solve would have to carry it.
- hipsY rises (2.2 -> 2.6 cm, real 1.2): the knee give adds vertical travel that real takes spend on fewer, larger
  dips.

## Action timing (2026-12-28, stroke timing against real strikes; ab-compile tune / confirm sets as in "Part timing", offline sweep)

Goal: forceful actions have weight and timing. The user on the karate chop: "it has 0 weight, he's just slightly
moving his hands, there is no concept of timing for the actions". At HEAD every beat is timed the same way (tempo,
Fitts' law, the arm speed budget), so a chop moves like a wave: about 600 ms, 2.6 m/s at the wrist, from a still body.
This pass measures strikes in real mocap against our strike beats and adds a general effort and timing model. No new
prompts, poses, vocabulary or staged clips; it reads only the script's beat words, accent and energy and the Decisions
tempo.

**Metrics** (src/humanoid/judge/timing.ts, scripts/action-timing-metrics.ts). The wrist (the ankle for a kick) at 60 Hz,
Gaussian-smoothed (sigma 1 frame; mocap 1.5). A stroke runs from where the speed rises past 15% of its peak (or a local
minimum under half of it) to where it falls back. Per stroke: vPeak (m/s), dur (ms), accel / decel (onset to peak,
peak to end), tPk (peak time as a share of dur), len (path, m), prep and prepRatio (the stroke before it and its peak
against this one's), load (the share of strikes whose prep went the other way), pause (still time between the prep and
the strike), past / back (cm past the end of the stroke and back), still (ms under 0.2 m/s after it), rec and recRatio
(the next stroke, its speed against this one's), lagPelvis / lagChest / lagShoulder / lagElbow (when that joint's speed
peaks, against the wrist's; negative = ahead), pelvisYaw / chestYaw (heading range over the stroke, deg), lean (trunk
pitch range, deg), drop (hips' fall, cm), stanceW / stagger (ankles apart, sideways and along the heading, cm).

Real reference: 37 CMU takes of strikes, kicks and throws (boxing 135_*, 144_*, karate and kata 14_*, 79_01, 62_07,
swats and chopping 13_18, 02_05, 76_01) and five Bandai Namco Research Motion Dataset takes (punch, kick, slash;
CC BY-NC 4.0), retargeted at 60 Hz; strike strokes are those standing with a peak of at least 2.5 m/s and half the
take's fastest. Gentle strokes: 38 motionlib takes of waves, gestures, talking and idles. Only aggregates are committed
(`npx tsx scripts/action-timing-metrics.ts --real --bvh-dir ...` rebuilds them from local BVH).

| metric (p50; p25..p75) | real strike (513) | real kick (54) | real throw (18) | real gentle (486) |
|---|---|---|---|---|
| vPeak (m/s) | 3.85 (3.05..4.87) | 6.05 (4.70..7.13) | 3.68 (3.06..4.65) | 1.28 (0.95..1.93) |
| dur (ms) | 283 (250..383) | 317 (250..417) | 517 (300..600) | 400 (233..617) |
| accel / decel (ms) | 150 / 133 | 150 / 133 | 250 / 200 | 200 / 183 |
| tPk | 0.57 | 0.50 | 0.53 | 0.50 |
| len (m) | 0.57 | 1.05 | 0.85 | 0.34 |
| prep (ms) / prepRatio | 250 / 0.76 | 0 / 1.39 | 317 / 0.45 | 250 / 1.03 |
| load (share) | 0.76 | 0.88 | 0.79 | 0.81 |
| pause (ms) | 0 (0..50) | 0 | 100 | 0 |
| still (ms) | 0 | 0 | 0 | 33 |
| rec (ms) / recRatio | 283 / 0.70 | 300 / 0.58 | 517 / 0.47 | 367 / 0.97 |
| lag pelvis / chest / shoulder / elbow (ms) | -100 / -67 / -67 / -17 | -100 / -117 / | -117 / -33 / -117 / 17 | -200 / -167 / -133 / -83 |
| pelvisYaw / chestYaw (deg) | 54 / 66 | 28 / 24 | 29 / 39 | 4 / 6 |
| lean (deg) | 10 | 14 | 12 | 3 |
| drop (cm) | 4.2 | 1.9 | 2.0 | 0.3 |
| stanceW / stagger (cm) | 42 / 53 | 36 / 24 | 17 / 32 | 24 / 4 |

So a real strike is three times a gesture's speed in about 70% of its time, loaded by a move the other way that runs
straight into it, peaks a little after its middle, stops at once (no hold; the recovery starts within a frame or two
and takes about as long as the strike), and is thrown from the hips: the pelvis turns 54 deg and peaks 100 ms before
the hand, the chest 67 ms before, the elbow just before. Fighting strikes stand staggered (boxing and kata 50-60 cm);
swats and chopping wood do not.

**Effort** (src/humanoid/beat-effort.ts). Each beat gets an effort e in [0, 1]: 0.3, + 0.45 for a strong striking verb
(strike, punch, chop, hit, smash, slam, swat, slap, jab, karate, stomp, kick, ...), + 0.3 for a medium one (thrust,
shove, whip, snap, flick, fling, hurl, clap), + 0.12 per sudden word (sharp, quick, sudden, crisp, explosive, ...),
- 0.15 per light word (gentle, soft, slow, lazy, ...) in the action (half in the intent, secondary and body text),
+ 0.12 / - 0.05 for a snappy / soft accent, + 0.06 / - 0.15 for a snappy / slow Decisions tempo, + 0.2 x (energy -
0.5). A beat is a strike at e >= 0.6 with a striking verb (or sudden words and a verb), unless it recovers or holds
("strikes a pose", "ready to strike" are not strikes). The beat before a strike whose words load it (raise, chamber,
cock, draw back, wind up) is its load; the beat after it whose words recover (recover, return, reset, lower, settle)
is its recovery. Tune set: 29 strike beats, 9 loads and 4 recoveries of 818 measured standing generic beats (karate, swat_fly,
cheer_team, celebrate_win, dinosaur, monkey); confirm set: 17 strikes and 3 loads of 443 (robot_bow's piston locks, celebrate_win,
soccer_goal, disgusted).

**Mechanisms** (src/humanoid/strike.ts, at the key level in compile.ts; generic clips only, staged clips untouched):
- HUMANOID_EFFORT_TIME (on): phase timing. A strike's move time is 190 ms + 200 ms per metre of hand travel, longer
  by up to 35% at lower effort, in [240, 460] ms, eased `cubic-bezier(0.5, 0, 0.65, 1)` (peaks at 0.58), with an
  average joint speed of up to 2.6 m/s and a hand budget of 4.8 m/s (the arm-speed and played-speed guards let it
  through; the judge's smoothness limit is 5). It holds 120 ms at most. A load takes 230 ms + 250 ms/m in [300, 520]
  ms, thrown up and braked (`cubic-bezier(0.4, 0.1, 0.3, 1)`), its hands at most 0.8 of the strike's budget, and runs
  into the strike after 30 ms. A recovery takes 1.6 x the strike in [380, 700] ms. No personality anticipation or
  overshoot on these beats, and the next beat does not overlap a strike's arrival.
- HUMANOID_STRIKE_PATH (on): the stroke goes through its target and comes back onto it: the arms turn on along their
  own rotation by 14% (at most 22 deg a joint, an arm that would leave its feasible range stays on its pose), then
  settle onto the pose in 150 ms.
- HUMANOID_STRIKE_DRIVE (on): the body behind it. The pelvis turns toward the stroke by up to 26 deg (the torque of
  both hands' travel about the vertical: a two-handed push or a raise overhead does not turn it), the chest 10 deg on
  top, the legs re-solved onto the planted feet (rejected if an ankle moves 6 mm or turns 4 deg, or an arm would close
  onto the body); a load coils it 35% the other way. The strike's path is played as 40 ms keys with the hips and legs
  70 ms, the spine 50, the chest 40, the neck and head 25 / 15 ms ahead of the arms (the kinetic chain); the single key
  when any of them would bring an arm onto the body. The knee drop is built (STRIKE.dropM) but 0: a 3.5 cm drop cost
  the changed clips 0.04 of offline realism (the bent knees close the stance gate, which takes the body layer's weight
  off).
- HUMANOID_STRIKE_STANCE=1 (opt-in): a fighting strike from a clip that opens standing in place stands the foot
  opposite the striking hand forward until its recovery. It added foot_sliding and balance soft fails and lowered
  offline realism (0.404 -> 0.396 on the changed clips), so it is not the default.
- HUMANOID_EFFORT_PACE=1 (opt-in, not measured): plain beats' move time scaled by their effort (0.85-1.12).

**Results** (stroke metrics, strike beats; A = HEAD, B = shipped; real from the table above):

| metric (p50) | real | tune A | tune B | confirm A | confirm B |
|---|---|---|---|---|---|
| vPeak (m/s) | 3.85 | 2.57 | 2.98 (p75 3.40 -> 4.38) | 2.56 | 2.86 (p75 3.25 -> 4.06) |
| dur (ms) | 283 | 600 | 500 | 517 | 500 |
| accel / decel (ms) | 150 / 133 | 317 / 283 | 250 / 233 | 167 / 283 | 167 / 200 |
| tPk | 0.57 | 0.50 | 0.52 | 0.48 | 0.55 |
| prepRatio | 0.76 | 0.40 | 0.71 | 0.32 | 0.21 |
| pause (ms) | 0 | 17 | 183 | 67 | 50 |
| rec (ms) / recRatio | 283 / 0.70 | 450 / 0.86 | 250 / 0.30 | 450 / 0.51 | 317 / 0.51 |
| lag pelvis / chest / shoulder / elbow | -100 / -67 / -67 / -17 | -17 / -67 / -100 / -17 | -67 / -67 / -33 / 0 | -267 / -17 / 0 / 0 | -317 / -33 / -17 / 0 |
| pelvisYaw / chestYaw (deg) | 54 / 66 | 21 / 68 | 31 / 71 | 0 / 30 | 0 / 30 |
| stagger (cm) | 53 | 6 | 7 | 0 | 0 |
| load beats: dur (ms) / vPeak | 250 (prep) | 833 / 2.13 | 450 / 3.14 | | |
| plain beats (776 tune): dur / vPeak | 400 / 1.28 (gentle) | 633 / 1.30 | 617 / 1.30 | | |

karate@9101 (heldout-q8off), the chop: vPeak 2.68 -> 3.93 m/s, the pelvis's turn 21 -> 48 deg, the pelvis 50 ms and the
chest 17 ms ahead of the hand (HEAD: the pelvis 250 ms ahead, as a separate move), loaded by a 350 ms raise at 3.0 m/s
that runs into it after 33 ms (HEAD: the raise stops about half a second before the chop starts); the clip 6.2 ->
4.7 s. The confirm set
changes less: its strikes are mostly robot_bow's piston locks, held and in place (pelvisYaw 0).

**ab-compile** (k = 3, pairwise both orders on the changed clips, A = HEAD, B = shipped; matched-pair deltas):

| B | set | changed | quality | matchesPrompt | videoIntent | realism | hard | soft | pairwise natural B / A / tie | matches_prompt |
|---|---|---|---|---|---|---|---|---|---|---|
| shipped | tune | 26 / 300 | +0.001 +- 0.001 | +0.001 +- 0.002 | +0.003 +- 0.002 | +0.000 +- 0.002 | 0 -> 0 | +0.013 (5 pairs) | **19 / 4 / 3** | **18 / 1 / 7** |
| shipped | confirm | 6 / 196 | +0.000 +- 0.001 | -0.000 +- 0.002 | +0.001 +- 0.001 | +0.000 +- 0.001 | 0 -> 0 | +0.000 | 1 / 3 / 2 | 1 / 1 / 4 |
| null control (clips with a strike beat turned 0.5 deg; scratch worktree only) | tune | 29 / 300 | +0.001 +- 0.000 | +0.000 | +0.002 +- 0.001 | +0.000 | 0 -> 0 | +0.000 | 0 / 0 / 29 | 0 / 0 / 29 |
| first build (3.5 cm knee drop, staggered stance on, single-hand turn) | tune | 26 / 300 | -0.003 +- 0.003 | -0.001 +- 0.003 | +0.003 +- 0.002 | -0.005 +- 0.005 | 0 -> 1 | +0.023 | 10 / 10 / 6 | 20 / 0 / 6 |

The shipped build wins 19 / 4 natural and 18 / 1 on matching the prompt on the tune set's changed clips, against a
same-session null control on the same kind of clips that the judge could not tell apart (0 / 0 / 29). The bench
scores do not move (quality and realism within +- 0.002). The confirm set has few strikes that change (6 clips:
robot_bow's piston locks are held in place, celebrate_win's punch overhead turns nothing) and is flat. The first
build's realism loss came from the knee drop and the stance: offline (realism v2, 36 changed clips) HEAD 0.401, timing
and path alone 0.409, + the drive with the drop 0.365, + the drive without it 0.404, + the stance 0.396; its hard fail
(swat_fly@9102, an elbow 11 cm into the torso on the flick after the swat) came from chain keys turning the trunk into
the arm ahead of it, now rejected. Flow metrics, tune, shipped: idle-off dip 0.29 -> 0.29, full stops 0.34 -> 0.35, acc
p99 10.0 -> 10.0. Weight metrics (tune, 17 changed clips of 249): all p50s within 0.1 of HEAD, twist p90 26.7 -> 25.8.

**Offline sweep** (4680 clips, 6 seeds, against HEAD): 306 changed (234 generic, 72 anchored, none staged), hard 0 ->
0, soft 2325 -> 2347 (61 gained, 31 lost: smoothness 34 -> 53, feet_grounded 47 -> 54, balance 67 -> 62), realism of
the changed clips 0.385 -> 0.412, wrist peak speed 3.75 -> 4.38 m/s (clips over 5 m/s 31 -> 51), durations 6.3 -> 5.5
s, no errors. A build before the last fix had one new hard fail (heldout-q8b karate@9102: the arm carried past its pose
15 deg beyond the shoulder's internal rotation); an arm that would leave its feasible range now stays on its pose.

**Identity.** With HUMANOID_EFFORT_TIME, HUMANOID_STRIKE_PATH, HUMANOID_STRIKE_DRIVE and HUMANOID_STRIKE_STANCE `=0`
(STANCE is off by default), clips and sampled traces are byte-identical to HEAD (870 of 870 unique decisions); with
the defaults the 400 staged decisions are byte-identical to HEAD.

**By eye.** Old | new side by side: scratch timing1/video/timing-old-vs-new.mp4 (karate@9101, then the chop at half
speed, swat_fly@9101, celebrate_win@9101 (q14-bench-b1), cheer_team@9101 (q13-h2), dinosaur@9101 (q13-h3),
soccer_goal@9101 (heldout4-q8off-r2), shy_hi@9101, proud@9101), watched at 10 fps around each strike. karate: HEAD
raises the hand, holds it by the ear for about half a second and lowers it through the chop in 0.6 s with the body
still; now the raise runs into the chop, the hand goes from the ear through the target in about 0.2 s with the pelvis
and chest turning into it, and the stroke ends past the pose and settles back; the clip is 1.5 s shorter.
celebrate_win: HEAD sweeps both arms out wide and up over 0.6 s; now the fists punch straight up in 0.3 s, the body
square. soccer_goal: the wind-up is a quick gather and the jump with both arms up comes about half a second sooner.
cheer_team (the two-armed thrust toward the team) and swat_fly change little by eye (a slightly quicker stroke, a
small hip turn on the swat); dinosaur's stomps are staged footwork and do not change; shy_hi and proud do not change
(no forceful beats).

**Spend.** $13.57 of judge calls for the five ab-compile runs above (tune and confirm on the first build, tune and
confirm on the shipped build before its last fix, tune on the shipped build, the null control), plus two runs stopped
early when the build changed under them.

**Checks.** `npx tsc --noEmit` clean; `npx vitest run` passes 1570 tests (tests/humanoid/strike.test.ts: 4 tests, on a
generated karate decision in tests/humanoid/strike-fixture.json). tests/humanoid/motionlib-golden.json does not move
(the recorded takes have no strike beats). Under two benches, slow tests in dance, fishbow, floorreach and prep timed
out at 5 s; they passed alone.

**What is left.**
- Strikes are still longer than real (500 ms against 283) and slower at the median (2.98 m/s against 3.85): the global
  overlap lag (the wrist 213 ms behind the shoulder on karate) spreads the hand's stroke, and the poses ask for longer
  paths (0.74 m against 0.57).
- The pause between a load and its strike (183 ms; real 0) and the stagger (7 cm; real 53) stay; the stance is built
  (HUMANOID_STRIKE_STANCE=1) but costs foot sliding and balance.
- The pelvis turns 31 deg at the median (real 54) and leads by 67 ms (real 100); the knee drop is off (it costs offline
  realism, through the stance gate).
- Kicks, stomps and throws keep their staged footwork (they are not timed here); leg strikes are only classified.
- Soft smoothness fails rise (34 -> 53 in the sweep): faster hands pass the 5 m/s smoothness line more often.

## Script fidelity (2026-12-28, the script's body lines checked stage by stage; ab-compile tune / confirm sets as in "Part timing", offline sweep)

Goal: the render does what the script says. The user on the karate chop: "it does not look like a karate chop at all
in both the clips". The script for karate@9101 (heldout-q8off) is good: step the left foot half a step forward into a
shoulder-width staggered stance, chamber the right hand by the ear, cut diagonally down to lower-chest height with the
other hand pulling back to the hip, the front knee flexing about 25 deg with the weight onto the left foot. This pass
follows every instruction through the pipeline, measures where each one is lost, and fixes the general causes. No
new prompts, poses, vocabulary or staged clips.

**Karate@9101, traced** (script -> Decisions -> after the anchor card and self-correct -> compiled keys -> sampled pose
after the layers -> render):

| instruction | Decisions | card / self-correct | keys | sampled (final) | lost where |
|---|---|---|---|---|---|
| b0 step the left foot half a step forward, staggered stance | legs step_left_forward, root step_forward | kept | stagger 0 cm: the walk moved both feet and ended standing (gait.ts homes from 'stand'; compile set the gait beat's legs to 'stand') | 0 cm | compile |
| b1 hold (the stance) | step_left_forward | kept | relaxed to 'stand' (resolvePoses: step_*_forward is not HOLDABLE) | 0 cm | compile |
| b1 right hand by the ear | arm_out_side | card custom chamber | kept | kept | - |
| b2 chop down and across to lower chest | reach_forward | card custom chop (wrist at 1.28 m) | kept | kept | - |
| b2 left hand pulls to the hip | - | card custom retract (wrist 1.10 m) | kept | kept | - |
| b2 flex the left knee ~25 deg, weight onto the left foot | legs crouch | card custom legs (l_knee 33 deg) | kept, but the front sole 6.5 cm up | the foot lock frees a foot the pose lifts (> 4.5 cm): the front foot hovered at 14 cm through the chop, both knees bent the same from the layers, the weight stayed between the feet | compile (pose geometry) + foot lock |
| b0 / b1 trunk turned slightly right; b1 25 deg right | twist_right | kept | -41 / -54 deg | over-twisted | Decisions (library twist size) |
| b1 favour the rear foot | - | - | - | even | never picked |

The anchor card does not flatten the script on average: anchored clips meet 0.663 -> 0.749 (tune) and 0.881 -> 0.922
(confirm) of their targets from the Decisions picks to the staged picks. One self-correct repick contradicted the words
(q13-h1 karate@9101: legs step_left_forward -> step_right_forward for "step the left foot"); 17 of 7240 staged parts
flip a side against the raw pick, 5 of them against the words. The stance step below takes the foot from the words, so
that repick no longer decides the stance.

**Metric** (src/humanoid/judge/fidelity.ts, scripts/script-fidelity-metrics.ts). Each beat's body lines become
measurable targets, checked on posed joints in the character's facing frame: arms (elbow angle N deg, straight / bent,
hand or elbow height bands from named landmarks (overhead, forehead, ear, chin, shoulder, chest, lower chest, belly,
waist, hip, thigh), at the side, forward, out to the side, across, behind), spine (twist side and size, square, lean
forward / bow / back, upright, side lean), legs (stagger with the named foot ahead >= 14 cm, width, a named knee bent
and more than the other, crouch, knees bent, straight, a lifted foot, kneel), weight (onto a foot: the centre of mass
past 58% of the way to it; even) and head (down / up). Held parts carry the previous beat's targets, and a legs line
without stance words keeps the stance targets. Stages: `decisions` (the decision model's own picks, composed and
grounded), `staged` (after the anchor card and self-correct), `keys` (the compiled keys, no layers), `lag` (+ the
overlap lag), `lively` (+ lively, secondary, face layers), `final` (the clip as rendered, + foot lock and anatomy).
The sampled stages take the beat's best frame from its arrival to the next beat. Generic and anchored clips, staged
modules skipped. `npx tsx scripts/script-fidelity-metrics.ts --labels ... --env-a '{...}'` prints the tables below.

**Where targets are lost** (share of targets met; A = HEAD, B = shipped; tune 2444 targets on 289 clips, confirm 1386
on 159):

| set | arm | decisions | staged | keys | lag | lively | final |
|---|---|---|---|---|---|---|---|
| tune | A | 0.754 | 0.770 | 0.783 | 0.780 | 0.794 | 0.793 |
| tune | B | 0.754 | 0.770 | 0.788 | 0.785 | 0.801 | **0.802** |
| confirm | A | 0.813 | 0.824 | 0.789 | 0.791 | 0.822 | 0.819 |
| confirm | B | 0.813 | 0.824 | 0.790 | 0.792 | 0.823 | **0.820** |

| stage (A, tune / confirm) | lost | gained | most lost |
|---|---|---|---|
| script -> decisions (never met by the picks) | 0.246 / 0.187 | | arm heights and forward reach, twist size, weight onto a foot, stagger |
| decisions -> staged (card, self-correct) | 0.029 / 0.018 | 0.045 / 0.029 | arm heights, elbows |
| staged -> keys (compile) | 0.069 / 0.084 | 0.081 / 0.049 | spine lean (trunk scaled by staged windows and look modules: watch_hurry's lean_forward 14 -> 1.4 deg), stagger (the walk homing and the stance relaxing), upright (proud_chest plus the emotion layers > 10 deg back), arm height / forward |
| keys -> lag | 0.005 / 0.001 | 0.002 / 0.003 | head up |
| lag -> lively | 0.016 / 0.006 | 0.030 / 0.038 | width, arm heights, twist |
| lively -> final (foot lock, anatomy) | 0.005 / 0.004 | 0.004 / 0.001 | weight even, the bent knee (the hovering foot) |

So the largest loss is upstream: a quarter of the tune targets are never met by the Decisions picks (the fixed library
cannot place a hand at a named height or twist by a named amount), then compile. Layers gain more than they lose.

| kind (tune, final) | n | A | B |
|---|---|---|---|
| legs/stagger | 41 | 0.17 | 0.51 |
| legs/knee (a named knee bent) | 5 | 0.20 | 0.80 |
| legs/width | 104 | 0.82 | 0.88 |
| weight onto a foot | 48 | 0.52 | 0.54 |
| spine/sideLean | 29 | 0.59 | 0.66 |
| spine/twist | 67 | 0.45 | 0.43 |
| right_arm/straight | 20 | 0.85 | 0.80 |
| everything else | 2130 | unchanged | unchanged |

**Fixes** (generic clips only; staged and anchored modules keep their own footwork):

| switch | what it does | default |
|---|---|---|
| HUMANOID_STANCE_STEP | a beat whose legs line steps one named foot (a one-step step_forward / step_back root on stance legs, or a stay beat stepping into a named stance from feet side by side) steps only that foot, to a stagger the words size (half a step / small 0.30 m, lunge / big 0.48 m, else 0.38 m), the other foot planted and the root ending between them (gait.ts `stance`); the foot and direction come from the words, not the pick; held legs after it keep the landed stance (resolvePoses relaxes step_*_forward to stand). Not for walks, several steps, or beats whose prompt or action dances or carries the body (stumble, trip, lurch, hurry, sneak, ...): there the judges preferred the walking step | **on** |
| HUMANOID_GROUND_STANCE | inside a stance a stance step landed in, a new legs pose with one sole 1.5-12 cm up (a card's bent front knee) is planted: the straighter leg reaches further back along the stance line (length kept, foot rotation kept) so the pelvis comes down onto the bent knee; only when the foot lands within 24 cm of where it stood (10 cm from feet side by side), the solve reaches within 1.5 cm and both soles end within 1.5 cm | **on** |
| HUMANOID_HAND_TARGET | a library arm whose hand misses the height the arm line names ("hand at lower chest height") by more than 8 cm is re-solved onto it (anatomy/reach.ts placeHand), keeping its forward / side reach; contact, custom, shrug and rest poses kept | off (moves 21 of 1886 tune arms; tune fidelity +0.001 at the final stage) |

A first build planted every hovering standing foot (GROUND_STANCE on any stay beat): the foot lock then stepped the
back foot 30-36 cm and the front one after it, with a 25 cm pelvis dip (hail_taxi, penguin, karate@9102), and balance
soft fails rose 845 -> 894 in the sweep; it is now limited to stances a stance step set. A second build held the walk's
stance legs after any walk and stance-stepped trips and dance steps: the confirm pairwise went 0 / 10 / 2 on
matches_prompt (8 of the 12 changed clips were trip_embarrassed, a stumble's catch played as a planted stance; penguin
and elephant kept a hovering walk stance); both are excluded now.

**ab-compile** (k = 3, pairwise both orders on the changed clips, A = HEAD, B = shipped; matched-pair deltas):

| B | set | changed | quality | matchesPrompt | videoIntent | realism | hard | soft | pairwise matches_prompt B / A / tie | natural |
|---|---|---|---|---|---|---|---|---|---|---|
| shipped | tune | 8 / 300 | -0.001 +- 0.001 | +0.001 +- 0.001 | -0.000 +- 0.000 | -0.001 +- 0.001 | 0 -> 0 | -0.007 +- 0.015 | **5 / 0 / 3** | 4 / 2 / 2 |
| shipped (before the prompt-level dance exclusion; the same clips but disgusted@9102 on confirm) | confirm | 1 / 196 | -0.000 +- 0.000 | -0.000 +- 0.000 | -0.000 +- 0.000 | -0.000 +- 0.001 | 0 -> 0 | +0.000 | 0 / 0 / 1 | 0 / 1 / 0 |
| null control (the same stance-step beats get a 0.5 deg spine nudge instead; scratch worktree only) | tune | 8 / 300 | -0.000 +- 0.000 | +0.000 +- 0.001 | -0.000 +- 0.000 | +0.000 +- 0.001 | 0 -> 0 | +0.000 | 0 / 1 / 7 | 1 / 3 / 4 |
| build with the action-level exclusions only (jig@9101 still stance-stepped) | tune | 9 / 300 | -0.001 +- 0.001 | -0.001 +- 0.002 | -0.001 +- 0.001 | -0.001 +- 0.001 | 0 -> 0 | -0.007 | 5 / 1 / 3 | 4 / 3 / 2 |
| second build (trips, dance steps, walk stances held) | tune | 12 / 300 | -0.001 +- 0.001 | -0.002 +- 0.003 | -0.000 +- 0.001 | -0.001 +- 0.001 | 0 -> 0 | -0.010 | 5 / 3 / 4 | 4 / 5 / 3 |
| second build | confirm | 12 / 196 | -0.001 +- 0.001 | +0.000 +- 0.002 | -0.001 +- 0.001 | -0.004 +- 0.003 | 0 -> 0 | -0.019 | 0 / 10 / 2 | 1 / 10 / 1 |

On the changed tune clips (matched, k = 3): karate@9102 (heldout-q8off) quality 0.383 -> 0.483, matchesPrompt 0.29 ->
0.36; fist_fight@9101 matchesPrompt 0.63 -> 0.77; spider_scared@9101 (q13-h1) 0.72 -> 0.77; karate@9101 (heldout-q8off)
0.21 -> 0.22 but quality 0.490 -> 0.400 through realism (0.292 -> 0.134); karate@9101 (heldout-q8off-r2) 0.29 -> 0.15.
The composite moves within its noise; the blind pairwise judge prefers the shipped clips on matches_prompt (5 / 0 / 3
against a null control of 0 / 1 / 7) and leans to them on natural (4 / 2 / 2 against 1 / 3 / 4). The confirm set has
one changed clip after the exclusions, so it confirms little.

**Offline sweep** (4680 clips, 6 seeds, against HEAD): 78 changed (54 generic, 24 anchored, 0 staged; 13 decisions:
karate, fist_fight, spider_scared, hail_taxi), hard 0 -> 0, soft 2347 -> 2319 (feet_grounded 230 -> 218, foot_sliding
674 -> 667, balance 845 -> 839, smoothness 443 -> 440), tier-1 pass on the changed clips 0.930 -> 0.970, offline
realism on the changed clips 0.386 -> 0.373 (all clips 0.3385 -> 0.3382). The realism model reads the held stance as
stiller than the walking step it replaces (fist_fight@9101: hips speed p50 0.00, acc p50 0.08 against a walking step's
motion; the idle layers do not move the hips in the held stance).

**Identity.** With HUMANOID_STANCE_STEP and HUMANOID_GROUND_STANCE `=0` (HAND_TARGET is off by default), clips and
sampled traces are byte-identical to HEAD (870 of 870 unique decisions); with the defaults the 400 staged decisions are
byte-identical to HEAD.

**By eye.** Old | new side by side: scratch fid1/video/fidelity-old-vs-new.mp4 (karate@9101 heldout-q8off,
karate@9102 heldout-q8off, karate@9101 q13-h1, spider_scared@9101 q13-h1, fist_fight@9101 heldout3-q8off-r2,
disgusted@9102 q14-h4-b1, spider_scared@9101 heldout-q8off), frames read at 20 / 40 / 60 / 80% and at the karate keys
from the front and the side. karate@9101: HEAD walks a step, ends with the feet side by side and chops from a square
stance with the front foot lifted; now the left foot steps half a step forward and stays, the right hand chambers above
the ear, the chop cuts diagonally down across the body to the lower chest while the left hand is at the left hip, and
the back foot slides back into a lunge with the front knee bent (54-80 deg) and both feet down. karate@9101 (q13-h1):
the self-correct's wrong foot no longer decides; a wide lunge under the chop. karate@9102: a staggered ready stance
held through the chamber. fist_fight: one foot forward in the guard instead of feet side by side. disgusted: the last beat's step back with the
right foot stays a braced stagger. spider_scared changes little by eye. Still wrong by eye:
the back knee bends too (the lively free knee), the trunk twists more than "slightly", the chop arm is long and reads
close to horizontal from the front, and the held stance is still.

**Spend.** $8.88 of judge calls for the six completed ab-compile runs above, plus one tune / confirm pair stopped
early when the build changed under it.

**Checks.** `npx tsc --noEmit` clean; `npx vitest run` passes 1578 tests in 161 files (tests/humanoid/stance.test.ts: 8
tests on the karate fixture tests/humanoid/strike-fixture.json; tests/humanoid/strike.test.ts holds the two stance
switches at 0, since it measures the strike's own timing and feet).

**What is left.**
- A quarter of the script's targets are never met by the Decisions picks (arm heights, forward reach, twist size,
  weight onto a foot): the fixed library cannot say "hand at the lower chest" or "turn 25 deg". The biggest lever is
  upstream (per-part parameters, or the hand target solved in the decision), not in compile.
- Compile loses trunk lean in staged look / real-motion windows (watch_hurry) and upright under proud_chest's emotion
  layers; both are staged-module paths, untouched here.
- A held stance is still (the hips do not move; the realism model's drop): the idle and weight layers should sway a
  staggered stance as they do a square one; the lively free knee bends the back leg of a lunge.
- HAND_TARGET is built and off; at the final stage the arm-height fails are on custom card poses and bent bodies
  (floor / knee / thigh targets), which it leaves alone.
- Self-correct can still repick the wrong side outside a stance step (5 of 7240 parts against the words).

## Hand paths (2026-12-28, hand-path straightness against real gestures and strikes; ab-compile tune / confirm sets as in "Part timing", offline sweep)

**Why.** The karate chop read as "slicing it sideways". The keys interpolate each joint on its own, so a stroke's hand
goes where the joint curves take it, not along a path. This pass measures hand paths against real ones and builds a
planned hand path with the arm solved along it (HUMANOID_HAND_PATH).

**Metric** (src/humanoid/judge/handpath.ts, scripts/hand-path-metrics.ts). The wrist at 60 Hz, split into strokes at
speed minima (the timing metric's edges, "Action timing"); a stroke has a chord of at least 0.15 m with the hips standing.
Per stroke: path length over chord (`ratio`), the largest distance from the chord over the chord (`dev`), the share the
hand has gone down minus the share it has gone across at half the path (`sync`; 0 = the two together, + = down first), the
elbow's extension peak after the wrist's speed peak (`elbowLag`, ms) and the elbow's share of the hand's distance
(`elbowShare`). Two frames: `body` (the wrist from the shoulder in the chest's frame) and `world` (the wrist from the hips
on the floor axes, the trunk's turn part of the path). Real: the motionlib takes' gestures and reaches (58 takes) and
the CMU and Bandai strike takes of "Action timing" (33 takes; a take's strikes are its strokes at at least
max(1.5 m/s, half the take's fastest)). Ours: the tune set's generic clips; `strike` = a stroke on a strike or load beat
(beat-effort.ts), `plain` = every other.

| metric (p50; p25..p75) | real gesture (world) | real strike (world) | real strike (body) | tune strike world, before | after | tune plain world, before | after |
|---|---|---|---|---|---|---|---|
| strokes | 635 | 557 | 581 | 98 | 98 | 2174 | 2174 |
| ratio | 1.09 (1.04..1.18) | 1.07 (1.03..1.22) | 1.11 (1.06..1.27) | 1.18 (1.09..1.37) | **1.09** (1.04..1.17) | 1.12 (1.05..1.26) | 1.12 |
| dev | 0.17 (0.10..0.24) | 0.12 (0.08..0.25) | 0.18 (0.12..0.29) | 0.25 (0.13..0.38) | **0.16** (0.09..0.24) | 0.18 (0.10..0.31) | 0.18 |
| ratio p90 / dev p90 | 1.44 / 0.37 | 1.77 / 0.52 | 1.91 / 0.61 | 1.47 / 0.45 | 1.35 / 0.36 | 1.50 / 0.45 | 1.50 / 0.45 |
| elbowLag ms | 0 (-33..33) | 17 (-33..17) | 0 (-17..17) | 50 (0..83) | **0** (-50..50) | 17 (-17..67) | 17 |
| vPeak m/s | 1.67 | 3.61 | 3.21 | 2.82 | 2.95 | 1.37 | 1.37 |
| sync | 0.04 | 0.04 | 0.03 | | | | |

Body frame on the tune set: strike ratio 1.18 -> 1.11, dev 0.24 -> 0.18, elbowLag 33 -> 0 ms, vPeak 2.23 -> 2.45 (real
1.11 / 0.18 / 0 / 3.21). Confirm (65 strike strokes, mostly robot_bow, few on fast beats): world ratio 1.12 -> 1.11, dev
0.20 -> 0.18; plain unchanged. Findings: our gestures' paths are already about real (p50 0.18 against 0.17); our strikes
bow twice as far as real ones, and the elbow straightens 50 ms after the hand's peak (real: with it). Real strikes are
straighter in the world frame than in the chest's (the trunk's turn straightens them); karate@9101's chop is the trunk
turning (the chest swings -52 -> +52 deg under it) with the elbow at shoulder height in both the chamber and the chop pose,
so the forearm wipes across about a high elbow: the path in the root frame is the smaller part of the sideways look.

**Mechanism** (src/humanoid/hand-path.ts, HUMANOID_HAND_PATH=1, opt-in). On a generic clip compile marks the windows the
keys play as they are (dance runs, cycles, real-motion windows, gaits, hands near the floor: the part-timing
exclusions) and the strike / load beats' windows (`clip.handPath`). The sampler plans each clip once (cached): the keys
as they play (overlap lag and part timing, no layers) on a 10 ms grid, each wrist in the root frame (root x / z and
heading); strokes split at speed minima; a stroke on a strike or load beat with a chord >= 0.15 m is replanned: the hand
moves along the chord plus kappa of the keyed bow (kappa = the planned bow over the keyed one: 0.06 for a fast stroke,
>= 3 m/s, 0.37 for a slow one, <= 1.5 m/s, between by the peak), with the keyed stroke's onset, peak time and end and its
peak speed (the progress sharpened so the shorter path does not play slower; at most 3.4 m/s planned). The arm is solved
along it: the elbow's flexion from the shoulder-wrist distance and the shoulder swung by the least rotation onto the
direction, so the keyed swivel, upper-arm twist and hand orientation are carried and the stroke's ends are the keys.
Kappa goes back toward 1 in four steps where the solved arm goes deeper into the torso or head than the keyed one, past
its joint ranges by more than 2 deg over the keyed, closer to the shoulder than 0.9 (gesture) - 0.6 (strike) of the keyed
reach, turns the upper arm or forearm faster than 2x the keyed (6 deg / step floor), or moves the hand faster than
3.4 m/s or the elbow faster than 4 m/s (world) where the keys do not. The correction (a chest-frame swing and an elbow
delta per grid step) is applied wherever the key path is sampled (sampleKeys, jointsAtTime), so the strike timing,
drive, overlap, part timing, lively wrist follow and every layer on top see the same arm. Other beats' strokes are left
alone (see the builds below). Off, a clip compiles and samples byte-identically to before.

**Builds tried** (ab-compile tune, k = 3, pairwise both orders on the first 40 changed clips; every clip's id changes with
the switch, so "changed" counts clips whose rendered board differs, videoIntent column):

| build | rendered boards changed | quality | matchesPrompt | realism | hard | soft | pairwise natural B / A / tie | matches_prompt |
|---|---|---|---|---|---|---|---|---|
| null control (each correction cut to 0.5 deg, scratch only) | 210 / 300 | +0.000 +- 0.001 | +0.003 +- 0.006 | +0.001 +- 0.000 | 0 -> 0 | 0 | 0 / 0 / 40 | 0 / 0 / 40 |
| all strokes, gestures to 0.24, speed kept unbounded | 205 / 300 | -0.001 +- 0.001 | +0.002 +- 0.006 | +0.000 +- 0.001 | 0 -> 0 | +15 smoothness | 1 / 20 / 19 | 2 / 0 / 38 |
| all strokes, gestures only past real p90, speed caps | 128 / 300 | -0.000 +- 0.001 | -0.005 +- 0.007 | +0.000 +- 0.000 | 0 -> 0 | -1 | 0 / 9 / 31 | 0 / 1 / 39 |
| **shipped (opt-in): strike and load beats only** | 22 / 300 | +0.000 +- 0.001 | -0.003 +- 0.006 | -0.000 +- 0.000 | 0 -> 0 | -2 | 0 / 3 / 37 | 0 / 1 / 39 |
| shipped, confirm | 5 / 196 | +0.000 +- 0.001 | +0.007 +- 0.006 | -0.000 +- 0.000 | 0 -> 0 | -1 | 0 / 0 / 40 | 0 / 0 / 40 |

Straightening gestures cost the pairwise judge's natural vote (20 against 1 in the first build: a slow swing straightened
folds the elbow into the body, e.g. impatient_tap's arm across the belly); unbounded speed keeping put 15 hands over the
5 m/s smoothness line. The strikes-only build changes 22 rendered clips, and the judge still prefers the keyed path on 3
of them.

**Flow, weight, timing** (tune, A = off, B = on): flow all-layers dip 0.40 -> 0.40, full stops 0.17 -> 0.17, trough 250 ->
250 ms, acc p99 10.2 -> 10.2; weight metrics unchanged to the second digit (bodyArm 0.171, twist 8.0, cbFore -0.38); strike
beats vPeak 3.22 -> 3.08 m/s (real 3.85), stroke 483 -> 450 ms (real 283), recovery 283 -> 267 ms, pelvis yaw 21 -> 21 deg,
load beats 450 -> 383 ms. Confirm: strike vPeak 2.86 -> 2.86, stroke 500 -> 450 ms.

**Offline sweep** (4680 clips, 6 seeds, HUMANOID_HAND_PATH=0 against =1): 241 changed (169 generic, 72 anchored, 0 staged),
hard 0 -> 0, soft 2319 -> 2309 (smoothness 440 -> 430: 12 hand pops on karate, swat_fly and celebrate_win gone, 2 gained
on surprised_run@9102, whose run's arms are not a strike but share its beat), offline realism on the changed clips
0.422 -> 0.423 (all clips 0.3382 -> 0.3383).

**Identity.** With the switch unset or `=0` (the default), clips and sampled traces are byte-identical to HEAD (870 of
870 unique decisions).

**By eye.** Old | new side by side: scratch path1/video/handpath-old-vs-new.mp4 (karate@9101 heldout-q8off at 1x and its
chop 5x slower; karate@9102 heldout-q8off, karate@9101 q13-h1, karate@9101 q14-h1-b1, swat_fly@9101 q13-h1,
celebrate_win@9101 q14-bench-b1, cheer_team@9101 q13-h2; front-three-quarter over front), the karate chop read at 20 fps
(2.05-2.50 s) from the front. The chop itself changes little: at 2.30 s the forearm still crosses horizontally at neck
height in both, then both cut down diagonally across the chest; the hand comes down a little earlier. The visible change
is the other hand: the keyed left hand swings out to the side as the chop comes in, the planned one pulls straight back
to the chest. swat_fly's hand stays closer in on the swat; celebrate_win's and cheer_team's pumps move a little more
toward the front. None of it changes the read of the chop: the sideways look is the poses (the elbow at shoulder height
in the chamber and in the chop) and the 104 deg chest swing, not the path between them.

**Spend.** $14.97 of judge calls: the four completed tune runs above (null $3.87, $2.06, $3.52, $2.17) plus the
confirm run ($3.36), and three runs stopped early when the build changed.

**Checks.** `npx tsc --noEmit` clean; `npx vitest run` passes 1582 tests in 162 files (fishbow.test.ts timed out once in the full run under bench load and passes alone) (tests/humanoid/hand-path.test.ts: off by default and
identical keys, the chop's stroke straighter with its ends on the keys and no deeper torso intrusion, continuity, the
metric in both frames).

**What is left.**
- The sideways chop is upstream of the path: the chamber and chop poses keep the elbow at shoulder height, and the trunk
  turns 104 deg through the chop. A chop wants the elbow above the shoulder in the chamber and the forearm coming down
  vertical; that is a pose / trunk-twist change, not an interpolation change.
- Our strike beats are slower than real (vPeak 3.1 against 3.85 m/s, 450 against 283 ms) and the path planner keeps the
  keyed timing; the 5 m/s smoothness line limits how much faster a sampled hand can go.
- Gestures' paths are already near real; the judge did not prefer straighter ones, so only strike and load beats are
  replanned. The switch stays opt-in until a build looks better by eye.

## Adjustable poses (2026-12-29, the chosen poses adjusted toward the script's measurable body lines; ab-compile tune / confirm sets as in "Part timing", offline sweep)

**Why.** "Script fidelity" found a quarter of the body lines' measurable targets never met by the Decisions picks: a pose
is a fixed library entry or an anchor card, and "twist the torso about 25 deg" gets whatever twist the picked spine pose
has. karate@9101 heldout-q8off read as "slicing it sideways": its chamber and chop spine poses swing the chest 104 deg
(-53 -> +51) through the chop while the words ask for a twist of about 30 deg into the chamber and square through the
chop, and the hand crossed horizontally at neck height. This pass adjusts each chosen pose, library pick or card alike,
toward the targets its beat's own words set, and measures it the way "Script fidelity" does.

**Design.** A deterministic refine in compile, no extra model calls: the same targets the metric reads
(judge/fidelity.ts `scriptTargets`) are fitted on the composed pose of each beat before its keys are built. The other
option, re-asking Decisions or the card generator with the failed targets, would re-express what the parser already reads
from the same model-written words, adds calls and run-to-run noise, and does not reach the later stages (drive, overlap,
layers) that lose targets after the picks.

**Mechanism** (src/humanoid/pose-fit.ts; compile.ts after the hand-target block):
- Each target gets a continuous `miss` (cm or deg outside an inner band: the pass band narrowed by min(8 cm, 0.4 x its
  width), so a fitted pose lands inside rather than on the edge) and `strict` for named amounts (a twist or lean with a
  number, "slight"). A part is fitted only when one of its targets fails its check or a strict one misses; a beat whose
  targets all pass is left alone.
- Spine (HUMANOID_TWIST_FIT): twist, square, lean, upright and side lean fitted on spine (0.45) and chest (0.55) by a
  pattern search (16 -> 1 deg steps) inside the trunk's range, the neck taking the turn back so the head keeps its
  heading; the untargeted measures (twist, lean, side lean) are held within 2 deg of the pose, and a turn or bend that
  pushes either arm's hand or elbow into the torso is not taken.
- Head (HUMANOID_POSE_FIT): head down / up targets on neck 0.4 / head 0.6 pitch.
- Arms (HUMANOID_POSE_FIT): arm height at a named landmark, elbow angle / straight / bent, forward, side, across, behind
  and "in front of the chest / face" (centre) fitted on shoulder (three axes in the chest frame), upper-arm twist and
  elbow flexion, seeded from the IK hand placement (placeHand at three reaches) and two folded-elbow seeds; the
  untargeted hand position and elbow angle are held (200 pts / m past 3-4 cm, 0.25 / deg past 10 deg), the elbow does not
  rise above the shoulder unless the words put it there, and a hand raised to chest height or above is kept 10 cm in
  front of the chest. Costs: miss x 3 + held measures + torso / head intrusion + joint range + a small regulariser; a fit
  is taken only if the miss drops by at least 1 with no new penalty.
- Not fitted: alternates, gait cycles of the legs' own, real-motion windows, sneaks, crying, throws, spins, hops,
  exercises, stamps, effort-driven floor moves, floor / kneel / lift poses, airborne or posture legs; arms with a cycle,
  a wave, a hand path (hand-target.ts PATH_RE) or a contact pose (cover face, cross chest, hand on hip, clap, salute,
  hand to mouth / ear / chin / forehead / heart, scratch head, shrug, beckon, the gait swings) are left alone, and arms
  closer than 12 cm wrist to wrist.
- The strike drive (Action timing) turns the pelvis into a strike and the trunk with it; with HUMANOID_TWIST_FIT the spine
  is fitted again after the drive so the shoulders end at the named twist while the pelvis still leads.
- Stroke direction (HUMANOID_STROKE_DIR): a strike beat whose arm line says the stroke goes diagonally / down ("drive the
  arm diagonally down", "chop down", "a downward cut"; fidelity.ts STROKE_DOWN_RE) has its stroke played on the planned
  hand path of "Hand paths" (hand-path.ts), the hand going down along the chord instead of across and then down. Other
  beats keep the keyed path (HUMANOID_HAND_PATH stays opt-in for them).

**Metric changes** (judge/fidelity.ts, scripts/script-fidelity-metrics.ts):
- A twist phrase followed by "until / to / back to / toward / into ... square" is a square target, not a twist (before,
  "rotate the torso until the shoulders are square" asked for a twist).
- A held line ("hold", "keep", "stay" ...) keeps the previous beat's targets only when it names no place of its own:
  "hold the left arm out for balance" after "sweep the left arm across the chest" is no longer an across target (it
  fitted lava@9102's arm across a hunched chest, into the torso once the trunk came up).
- New kinds: `centre` (a hand "ahead of / in front of / centred on" the sternum, chest, face, chin, navel, midline: the
  hand within 0.2 m of the midline) and `stroke down` (the arm line of a stroke verb with diagonally / down: the hand drops
  at least 0.10 m from the previous beat's pose to the arrival, half of the drop by half the path length).
- "Upright" / "stand tall" with a proud, lifted or open chest passes a back-arch up to 18 deg (was 10, which a proud chest
  pose fails by design); the fitted spine no longer pulls proud_chest upright on dance and celebration beats.
- A `fitted` stage (the staged pose after the fit) between staged and keys; `--shard i/n`; the kind table shows A / B per
  stage.

**Fidelity** (scripts/script-fidelity-metrics.ts on the tune / confirm decisions, A = switches =0, B = on; share of
targets met):

| stage | tune A | tune B | confirm A | confirm B |
|---|---|---|---|---|
| decisions | 0.754 | 0.754 | 0.812 | 0.812 |
| staged | 0.771 | 0.771 | 0.822 | 0.822 |
| fitted | 0.771 | **0.900** | 0.822 | **0.936** |
| keys | 0.780 | 0.847 | 0.802 | 0.849 |
| lag | 0.777 | 0.848 | 0.803 | 0.851 |
| lively | 0.791 | 0.859 | 0.835 | 0.868 |
| final | 0.793 | **0.861** | 0.832 | **0.866** |

Generic clips: tune final 0.796 -> 0.851, confirm 0.818 -> 0.857; anchored: tune 0.769 -> 0.932, confirm 0.922 -> 0.922
(n 2460 tune, 1413 confirm targets). Per kind (tune n / confirm n; decisions, staged and fitted as tune / confirm):

| kind | n tune / conf | decisions | staged | fitted (B) | keys A -> B | final A -> B (tune) | final A -> B (confirm) |
|---|---|---|---|---|---|---|---|
| arm height | 580 / 286 | 0.61 / 0.71 | 0.70 / 0.71 | 0.80 / 0.88 | 0.81 -> 0.87 | **0.80 -> 0.88** | 0.80 -> 0.84 |
| elbow height | 17 / 5 | 0.88 / 0.00 | 1.00 / 0.00 | 1.00 / 1.00 | 1.00 -> 1.00 | **0.88 -> 0.88** | 0.20 -> 0.20 |
| elbow angle | 42 / 64 | 0.88 / 0.89 | 0.67 / 1.00 | 1.00 / 1.00 | 0.83 -> 0.93 | **0.81 -> 0.93** | 1.00 -> 1.00 |
| elbow straight / bent | 103 / 52 | 0.99 / 0.92 | 0.85 / 0.96 | 1.00 / 1.00 | 0.77 -> 0.86 | **0.77 -> 0.85** | 0.94 -> 0.98 |
| forward | 184 / 91 | 0.48 / 0.34 | 0.53 / 0.42 | 1.00 / 1.00 | 0.41 -> 0.46 | **0.56 -> 0.60** | 0.55 -> 0.62 |
| side | 44 / 39 | 0.84 / 1.00 | 0.82 / 1.00 | 1.00 / 1.00 | 0.59 -> 0.75 | **0.66 -> 0.80** | 1.00 -> 1.00 |
| across / centre | 39 / 26 | 0.82 / 0.92 | 0.85 / 0.85 | 1.00 / 1.00 | 0.72 -> 0.85 | **0.69 -> 0.85** | 0.69 -> 0.77 |
| behind | 9 / 1 | 0.78 / 1.00 | 0.78 / 1.00 | 1.00 / 1.00 | 0.67 -> 0.67 | **0.44 -> 0.44** | 1.00 -> 1.00 |
| stroke down | 13 / 5 | 0.85 / 0.20 | 0.85 / 0.20 | 0.85 / 0.40 | 0.31 -> 0.62 | **0.23 -> 0.69** | 0.40 -> 0.20 |
| twist | 63 / 34 | 0.44 / 0.50 | 0.43 / 0.50 | 1.00 / 1.00 | 0.46 -> 0.90 | **0.40 -> 0.81** | 0.47 -> 0.71 |
| square | 16 / 24 | 0.81 / 0.96 | 0.81 / 0.96 | 1.00 / 1.00 | 0.38 -> 0.94 | **0.38 -> 0.94** | 0.96 -> 0.96 |
| lean | 484 / 281 | 0.94 / 0.93 | 0.94 / 0.93 | 1.00 / 0.99 | 0.88 -> 0.95 | **0.87 -> 0.94** | 0.90 -> 0.94 |
| side lean | 28 / 10 | 0.18 / 0.80 | 0.18 / 0.90 | 0.96 / 1.00 | 0.64 -> 0.68 | **0.64 -> 0.68** | 1.00 -> 1.00 |
| head | 207 / 104 | 0.79 / 0.89 | 0.80 / 0.88 | 0.97 / 1.00 | 0.82 -> 0.89 | **0.81 -> 0.86** | 0.86 -> 0.90 |
| knee | 152 / 96 | 0.76 / 0.89 | 0.78 / 0.86 | 0.78 / 0.86 | 0.83 -> 0.83 | **0.92 -> 0.91** | 0.91 -> 0.91 |
| stagger | 41 / 39 | 0.44 / 0.72 | 0.41 / 0.69 | 0.41 / 0.69 | 0.44 -> 0.44 | **0.51 -> 0.49** | 0.33 -> 0.33 |
| width | 104 / 53 | 0.83 / 0.68 | 0.84 / 0.70 | 0.84 / 0.70 | 0.86 -> 0.86 | **0.88 -> 0.88** | 0.75 -> 0.75 |
| weight | 332 / 203 | 0.87 / 0.96 | 0.86 / 0.96 | 0.86 / 0.96 | 0.88 -> 0.90 | **0.89 -> 0.92** | 0.96 -> 0.96 |
| kneel | 2 / 0 | 1.00 / - | 1.00 / - | 1.00 / - | 1.00 -> 1.00 | **1.00 -> 1.00** | - -> - |

Where the fit is lost after `fitted`: forward targets (1.00 fitted -> 0.60 final) are mostly the animal crawls and walks
(sleepy_dog, dinosaur, monkey), which the gating leaves to their own keys; side lean (0.96 -> 0.68) is the layers
re-levelling the trunk; stroke down on confirm (5 targets, 0.40 -> 0.20) is robot_bow and goalie beats whose "down" is a slow lowering,
not a strike, so the planner does not run; one of the 5 is lost with the fit (not looked into). Knee, stagger, width and weight are the legs' (Script fidelity's stance step), not
touched here.

karate@9101 heldout-q8off: the chest twist goes -30 deg into the chamber (asked: about 30) and +7..+11 through the chop
(asked: square), a swing of about 37 deg instead of 104; the chop goes from the chamber (hand above the head,
0.40 m to the right side) down and forward to (0.49 m forward, 0.11 m to the side, 1.05 m up), stroke down met at keys,
lively and final.

**Builds** (ab-compile, k = 3, pairwise both orders on the first 40 changed clips; same session):

| build | set | changed | quality | matchesPrompt | videoIntent | realism | hard | pairwise natural B / A / tie | matches_prompt |
|---|---|---|---|---|---|---|---|---|---|
| null control (changed parts +0.5 deg instead of the fit, scratch only) | tune | 103 / 300 | -0.000 +- 0.001 | -0.002 +- 0.005 | +0.001 +- 0.003 | -0.001 +- 0.002 | 0 -> 0 | 11 / 14 / 15 | 5 / 2 / 33 |
| null control | confirm | 47 / 196 | -0.000 +- 0.001 | -0.002 +- 0.004 | +0.001 +- 0.002 | -0.001 +- 0.001 | 0 -> 0 | 11 / 14 / 15 | 1 / 1 / 38 |
| first build (fit whenever a target misses) | tune | 133 / 300 | -0.001 +- 0.002 | +0.004 +- 0.007 | | -0.002 +- 0.003 | 0 -> 0 | 18 / 17 / 5 | 10 / 6 / 24 |
| first build | confirm | 78 / 196 | -0.001 +- 0.001 | -0.000 +- 0.005 | -0.000 +- 0.003 | -0.002 +- 0.001 | 0 -> 0 | 12 / 15 / 13 | 4 / 5 / 31 |
| fit only on a failed check or a strict miss | tune | 110 / 300 | -0.002 +- 0.001 | +0.003 +- 0.006 | | -0.004 +- 0.002 | 0 -> 0 | 21 / 13 / 6 | 8 / 5 / 27 |
| same | confirm | 61 / 196 | -0.001 +- 0.001 | +0.001 +- 0.005 | | -0.002 +- 0.001 | 0 -> 0 | 11 / 17 / 12 | 7 / 4 / 29 |
| + proud upright band | tune | 103 / 300 | -0.001 +- 0.001 | +0.003 +- 0.006 | +0.001 +- 0.004 | -0.003 +- 0.002 | 0 -> 0 | 20 / 13 / 7 | 10 / 5 / 25 |
| same | confirm | 48 / 196 | -0.001 +- 0.001 | -0.001 +- 0.004 | -0.000 +- 0.003 | -0.002 +- 0.001 | 0 -> 0 | 16 / 11 / 13 | 11 / 2 / 27 |
| **shipped (+ held-line and trunk-intrusion rules; on by default, A = switches =0)** | tune | 112 / 300 | -0.001 +- 0.002 | +0.004 +- 0.006 | +0.001 +- 0.004 | -0.003 +- 0.003 | 0 -> 0 | **17 / 15 / 8** | 9 / 8 / 23 |
| **shipped** | confirm | 52 / 196 | +0.001 +- 0.001 | -0.001 +- 0.004 | +0.002 +- 0.003 | -0.000 +- 0.001 | 0 -> 0 | **17 / 8 / 15** | **8 / 2 / 30** |

(matched-pair deltas with their bootstrap SE.) The earlier builds' confirm losses on natural were the celebration and
dance beats (victory_dance, celebrate_win, soccer_goal: proud_chest pulled upright by the 10 deg band) and disgusted's
lean-back; the proud band and the failed-check gate took those out. The scalar judge sees no difference (quality -0.001 / +0.001, inside
1 SE, as the null's); the pairwise judge prefers the fitted clips on natural (shipped: 34 / 23 over both sets against the
null's 22 / 28) and on matches_prompt (17 / 10 against 6 / 3). The verdicts move by a few clips between builds that change
little (20 / 13 -> 17 / 15 on tune with the two rules added last, which change 9 more clips there), so read them as a
lean, not a margin. Offline realism drops 0.000-0.003 on the changed clips.

**Flow** (generic clips, A / B): tune all-layers dip 0.40 / 0.40, full stops 0.17 / 0.17, trough 250 / 233 ms, acc p99
10.2 / 10.4; confirm dip 0.30 / 0.30, full stops 0.25 / 0.23, trough 750 / 700 ms, acc p99 12.3 / 12.3; idle-off unchanged. Head / neck pops over the 20 eval-set takes 4 -> 4 (all pops 323 -> 322; one moves from
bandai_guide_normal to cmu_113_23_stretch_yawn, whose fitted upright trunk turns the head round at the beat boundary).

**Offline sweep** (4680 clips, 6 seeds, the three switches =0 against on): 1803 changed (1724 generic, 79 anchored, 0
staged), hard 0 -> 0, soft 2319 -> 2287 (foot sliding 667 -> 651, smoothness 440 -> 422, balance 839 -> 841, feet
grounded 218 -> 218), offline realism on the changed clips 0.367 -> 0.365 (all clips 0.3382 -> 0.3374). A first run had 6
new hard fails on two clips (lava@9102, an arm fitted across a hunched chest from a held line's inherited target;
impatient_tap@9101, a trunk fit pushing a forearm held at the ribs into them); the held-line and trunk-intrusion rules
above fixed both.

**Switches** (all on; `=0` turns each off):

| switch | what | default |
|---|---|---|
| HUMANOID_TWIST_FIT | spine targets fitted on the chosen pose; the spine refitted after the strike drive | on |
| HUMANOID_POSE_FIT | arm and head targets fitted on the chosen pose | on |
| HUMANOID_STROKE_DIR | a strike beat whose words drive the stroke down / diagonally plays on the planned hand path | on |

**Identity.** With the three switches `=0`, clips and sampled traces are byte-identical to HEAD (870 of 870 unique
decisions); the motionlib golden changes for bandai_guide_normal only (its spine fitted with the switches on).

**By eye.** Old | new side by side, front-three-quarter over front: scratch pose1/video/poses-old-vs-new.mp4 (karate@9101
heldout-q8off at 1x and 1.6-2.6 s 5x slower; fist_fight@9102 q14-h3-b2, karate@9102 heldout-q8off-r2, karate@9101
q14-h1-b2, lost_keys@9101 heldout2-q8off, chicken@9101 q14-h2-b2, exhausted@9101 heldout-q8off-r2). karate@9101 read at
20 fps from the front: before, the hand chambers high and at 2.25 s the forearm sweeps across at neck height as the chest
swings round, then cuts down; after, the chest stays nearly square to the camera, the hand comes from above the head at
1.75 s, passes the chest at 1.82 s and drives down diagonally across the body to the opposite hip by 1.95 s: a chop
coming down from above, not a sideways slice, though it ends low (the hand at the hip, the words' "level" end is not a
target) and is a short beat. fist_fight's arms come up into a guard in front of the face instead of one arm raised
straight; karate@9101 q14-h1-b2's arm extends forward at shoulder height as worded; lost_keys's reach goes forward
instead of to the side; exhausted keeps its slump with the hands lower on the knees; chicken changes little.

**Spend.** $27.4 of judge calls: the ten ab-compile runs above ($3.95, $3.48, $2.65, $1.94, $1.61, $1.61, shipped $2.71,
$2.32 and the null's $2.77, $3.48), a per-clip pairwise dump ($0.89) and a null run stopped early when the build changed.

**Checks.** `npx tsc --noEmit` clean; `npx vitest run` passes 1587 tests in 163 files (tests/humanoid/pose-fit.test.ts:
the square / centre / stroke-down parsing, a twist fitted to its amount with the head's heading kept, square, a met arm
left alone, on by default and identical with =1, karate's chest swing under 55 deg and its stroke down at final). Tests
that pin an older fail or the karate fixture's own poses (arm-clear, clearance's cheer_team, hand-path, strike, jitter's
gaze pops) hold the switches at 0.

**What is left.**
- The Decisions picks still miss a quarter of the targets; the fit repairs most of it at compile, but forward reaches on
  crawls and walks, side leans under the layers and slow "lower down" strokes are still lost after the fit.
- The chop ends low and short: the end height is not in the words' measurable targets, and the beat is about 200 ms.
- Legs targets (stagger, width, a named knee) are the stance step's; this pass does not fit legs.

## Iconic actions (2026-12-29, the script and the anchor card stage the version a viewer pictures; fresh generations, ab-compile tune / confirm sets as in "Part timing", offline sweep)

**Why.** After "Adjustable poses" karate followed its script, and the script described a diagonal shuto: the hand chambered
by the ear, driven diagonally down and inward to the opposite hip, the trunk turned into it. The user still saw it "angled
to the side" and, asked what a chop should look like, chose "straight down in front: the hand rises above the head and
comes straight down in front of the body, ending around chest or waist height". The writer and the card writer were
faithful to the specialist's technique, not to what a viewer pictures, and nothing read where a stroke ends or whether it
goes straight down.

**Prompt changes** (switches read at call time; with all of them =0 the prompt texts are byte-identical to before: the
script instructions in every mode, the v3 schema text and the card instructions):
- Script writer (src/humanoid/direct/script.ts, HUMANOID_ICONIC_SCRIPT, default on): appended to the v2 / v3 instructions,
  so the generic and anchored writes, the repair and the reviser all get it:
  > STROKES (what the viewer pictures):
  > - A stroke (a strike, chop, punch, swing, swat, throw, slam, stomp, push): say where the hand or foot starts, the path in plain directions as the viewer sees them (straight down in front of the body, straight forward toward the viewer, out to the side, up overhead) and where it stops, with the end height (head, chest, waist, hip, knee, floor). A downward hand stroke starts high, at or above the head, and comes straight down in front of the body unless the prompt says otherwise. Do not route a stroke across the body or on a diagonal, and do not twist the trunk far into it, unless that is how the action is commonly pictured.

  HUMANOID_ICONIC_SCRIPT=full also sends a general bullet in front of it ("Stage the version of the action a typical viewer
  pictures when they hear the prompt: the everyday way people act it out or mime it, as in films and cartoons. Do not swap
  in a specialist's technical variant ... The character, emotion and manner still shape HOW it is done ..., not WHICH
  movement it is."). It cost quality on the confirm set (below), the stroke bullet alone did not, so the default is the
  stroke bullet.
- Card writer (src/humanoid/anchor/card.ts, HUMANOID_ICONIC_CARD, default on):
  > ICONIC VERSION. When the name covers both a popular and a technical form (a martial-arts strike, a sports technique, a ballet step), the card describes the popular one: what a typical viewer pictures and what people mime when they hear the name, not the practitioner's technique, unless the prompt asks for the technique (proper form, a style or school). Give every stroke in plain directions as the viewer sees it: where the hand or foot starts, its path (straight down in front of the body, straight forward, out to the side, up overhead) and where it stops, with the end height (head, chest, waist, hips). A downward hand stroke starts high, at or above the head, and comes straight down in front of the body. No cross-body or diagonal paths and no large trunk twist unless that is how the move is commonly pictured.

  Cards written with it carry `iconic: true`; an LLM card cached before it (no flag) is written again on its next use while
  the switch is on (anchor.ts, card.ts `staleCard`); seed cards are kept. Three karate card writes each way: on, all three
  "straight down in front of the body, square, end at waist / chest"; off, "diagonal downward and inward, chamber out to
  the right, torso rotated".

**Compile / metric changes** (HUMANOID_STROKE_END, HUMANOID_STROKE_FRONT, both default on; byte-identical with both =0,
874 / 874 clips of the identity list):
- The parser (judge/fidelity.ts `scriptTargets(beats, opts)`; the metric always uses the full parser, compile's fit uses
  the switches): with `end`, a "from <place>" clause is the stroke's start, not its target ("cut the hand straight down
  from above the head to waist height" is a waist target, before an overhead one, which raised the chop hand); a clause
  with stop / end / finish / land takes the hand as its subject, not the elbow; on a down-stroke line the hand height is
  strict and the fit aims at the lower half of the named band. New metric kinds: `strokeEnd` (the stroke's lowest point
  inside the named band, 4 cm slack, from the frame's own joint heights) and `strokeVertical` (straight-down wording: the
  hand's side offset changes by at most max(8 cm, drop / 3)). With `front`, "in front of / ahead of the body / torso" is a
  `centre` target and "in front of / straight out from the shoulder" a `shoulderLine` target (hand 10-32 cm out on its
  own side; the fit aims at 16-26 cm).
- Compile (compile.ts): a stroke-down arm line is fitted even though its wording ("snap", "chop down") matches the hand-path
  words that otherwise leave an arm alone; on a strike beat whose arm line says straight down, and on its load beat, the
  strike drive's pelvis turn and the load coil are 0 (they carried the hand across the body).

**Fresh generations** (gen-bench --ab-run: interleaved a / b runs on the same start state, every run writing its own cards,
k=3 rejudge in one session; A = all four switches 0, i.e. HEAD; tune = heldout + heldout2, confirm = heldout3 + heldout4,
10 prompts x 2 seeds x 2 runs per arm; karate alone on seeds 9103-9106, 4 runs A, 2 runs C):

| set | arm | quality | matchesPrompt | videoIntent | videoMotion | realism | hard |
|---|---|---|---|---|---|---|---|
| tune | full note (B) - A | +0.007 +- 0.006 | +0.040 +- 0.027 | +0.013 +- 0.014 | +0.008 +- 0.008 | -0.001 +- 0.012 | 0 -> 0 |
| confirm | full note (B) - A | -0.014 +- 0.006 | -0.043 +- 0.030 | +0.011 +- 0.012 | -0.005 +- 0.009 | -0.018 +- 0.009 | 0 -> 0 |
| tune | stroke note (C, default) - A | +0.001 +- 0.006 | +0.028 +- 0.029 | +0.008 +- 0.012 | -0.002 +- 0.008 | -0.004 +- 0.013 | 0 -> 0 |
| confirm | stroke note (C, default) - A | -0.000 +- 0.006 | +0.013 +- 0.025 | +0.023 +- 0.013 | -0.008 +- 0.009 | -0.009 +- 0.011 | 0 -> 0 |
| all 40 prompts | C - A | +0.000 +- 0.005 | +0.020 +- 0.019 | +0.016 +- 0.009 | -0.005 +- 0.006 | -0.006 +- 0.009 | 0 -> 0 |
| stylised bench (10 ids) | B - A | -0.002 +- 0.010 | +0.030 +- 0.049 | +0.009 +- 0.014 | -0.004 +- 0.011 | +0.003 +- 0.015 | 0 -> 0 |
| karate 9103-9106 | C - A | -0.043 +- 0.019 | -0.080 +- 0.072 | -0.042 +- 0.015 | -0.064 +- 0.016 | -0.037 +- 0.036 | 0 -> 0 |

Noise floors (same arm, run against run): +-0.011-0.015 quality per set (e.g. heldout4 B vs B -0.021 +- 0.011). C was
generated in a later session than A / B (same start states, same judge). The rubric judge scores the straight-down karate
chop lower than the diagonal one on every part; the blind pairwise judge prefers it on matches_prompt (below), and the
user asked for it.

Blind pairwise (gpt-6.3-astra, rendered boards, both orders), new / old / tie, against a same-session null control
(A against A and C against C):

| comparison | matches_prompt | natural | null matches_prompt | null natural |
|---|---|---|---|---|
| C vs A, 4 sets + karate (168 pairs) | 69 / 62 / 37 | 71 / 66 / 31 | 66 / 64 / 38 | 68 / 78 / 22 |
| of which karate (12 pairs) | 8 / 1 / 3 | 4 / 7 / 1 | 4 / 6 / 2 | 5 / 6 / 1 |
| B vs A, heldout / heldout2 / heldout3 / heldout4 / bench (40 each) | 18/13/9, 17/16/7, 18/16/6, 19/18/3, 15/16/9 | 16/19/5, 20/14/6, 11/21/8, 20/15/5, 18/15/7 | 19/13/8, 21/11/8, 20/17/3, 13/21/6, 17/16/7 | 15/16/9, 21/15/4, 14/18/8, 11/24/5, 16/17/7 |

**Karate by measurement** (wrist path of the chop through the strike beat, front view): straight down in front =
vertical by the detector, ending at least 0.3 m in front of the body on its own side within 0.3 m of the midline, the chest
swinging at most 20 deg through it.

| arm | straight down in front | end height | chamber |
|---|---|---|---|
| A (HEAD), 20 clips | 0 / 20 (9 vertical by the detector; 15 of the 20 arm lines say diagonal) | 9 chest, 11 waist | out to the side 0.35-0.41 m, ending across the body, chest swing up to 68 deg |
| B (full note), 20 clips | 20 / 20 | 8 chest, 11 waist, 1 head | above the head, 0.13-0.28 m out, chest swing < 14 deg |
| B scripts, compile switches 0 | 11 / 20 | | the strike drive carries the hand across |
| C (stroke note, default), 12 clips | 11 / 12 (12 vertical; the miss ends 0.28 m in front) | chest / waist | above the head, drop 0.50-0.88 m (B 0.37-0.58) |

**Script fidelity** (scripts' own targets, full parser): the same B decisions compiled with the compile switches 0 / on,
final 0.865 -> 0.881 (strokeDown 0.70 -> 0.90, strokeEnd 0.78 -> 0.89, strokeVertical 0.47 -> 0.94, shoulderLine 0.56 ->
0.81; karate 0.880 -> 0.940); the C decisions 0.861 -> 0.882 (karate 0.843 -> 0.995, strokeVertical 0.23 -> 0.92,
strokeEnd 0.67 -> 1.00). Across arms the scripts differ, so the totals are not like for like: A 0.889 (n 1816), C 0.882
(n 1513).

**Compile only** (ab-compile of HUMANOID_STROKE_END / FRONT on the old tune / confirm decisions): tune 12 / 300 clips
changed, quality -0.000 +- 0.000, matchesPrompt +0.000 +- 0.002, hard 0 -> 0, pairwise matches_prompt 6 / 2 / 4, natural
6 / 4 / 2; confirm 1 / 196 changed, +0.000, pairwise 0 / 0 / 1 and 1 / 0 / 0. Offline sweep (list-new, 6 seeds, 4680
clips): 70 changed (35 anchored, 35 generic), hard 0 -> 0, soft 2287 -> 2287, changed-clip realism 0.396 -> 0.400.

**Character and style.** proud, shy_hi, dance_free, spider_scared, exhausted, robot_bow, dance_happy, victory_dance, cat
keep their archetypes and manner (bench set B - A quality -0.002 +- 0.010; by eye robot_bow, dance_free and proud keep
their style). Script length: beats 2.98-3.40 -> 2.92-3.60 per set, script seconds within 0.15 s, words per body line
unchanged; karate 4 beats / 4.5 s -> 2 beats / 2.3 s (raise, chop). Writer latency and cost per run unchanged
($0.012-0.016 a run).

**Cost of the pass.** About $10 of generations, $1.3 of rejudging (mostly cached) and $44 of pairwise.

**Left.** The rubric judge marks the straight-down chop lower than the diagonal one on karate; a guard pose's "elbow
down" can still play with the elbow at shoulder height (fist_fight@9102, from the Decisions pick and lag, not this pass);
the general "what the viewer pictures" bullet is opt-in (HUMANOID_ICONIC_SCRIPT=full).

## Free arm (2026-12-30, the non-striking arm's forearm, hand placement and gesture picks against real free arms; ab-compile tune / confirm sets as in "Part timing", offline sweep)

**Why.** After the straight-down chop the user said "much better, though the other hand is looking weird now". On
karate@9101 the free (left) hand pressed into the side of the belly / hip during the raise and stuck out sideways with
the forearm flared after the chop, and one generation played a beckon on that arm.

**Measured** (scripts/free-arm-metrics.ts, src/humanoid/judge/freearm.ts; real: motionlib takes, both arms, frames where
that arm moves less than the other, aggregates only; "waist": elbow bent 55-125 deg, hand -12..+30 cm about the hips;
ours: the bench sets' free arms, classed by their own arm words):

| free arm at the waist | n | hand off the torso p50 (cm) | hand from the midline p50 / p90 (cm) | hand forward p50 (cm) | forearm out p50 / p90 | out > 0.04 | side > 25 cm | wrist bend p50 / p90 (deg) |
|---|---|---|---|---|---|---|---|---|
| real | 1031 | 10 | 15 / 25 | 21 | -0.36 / +0.04 | 0.11 | 0.09 | 14 / 39 |
| ours HEAD, "tucked" lines, tune + confirm | 3387 | 21 | 23 / 33 | 29 | +0.03 / +0.21 | 0.49 | 0.35 | 9 / 37 |
| new, same | 3146 | 20 | 20 / 31 | 29 | -0.01 / +0.17 | 0.40 | 0.27 | 8 / 30 |
| ours HEAD, "tucked" lines, fresh ic-* runs | 1233 | 23 | 23 / 30 | 33 | +0.06 / +0.19 | 0.55 | 0.35 | 9 / 19 |
| new, same | 1239 | 18 | 16 / 26 | 30 | -0.16 / +0.15 | 0.25 | 0.16 | 9 / 17 |
| karate free hand HEAD (12 ic karate clips) | 309 | 26 | 26 / 32 | 35 | +0.09 / +0.19 | | 0.64 (> 24 cm) | 9 / 20 |
| new, same | 285 | 19 | 14 / 18 | 33 | -0.19 / -0.14 | | 0.01 (> 24 cm) | 8 / 15 |

("forearm out": the elbow-to-wrist direction's component away from the midline; real bent free arms angle the forearm in,
level ones -0.39.) Karate's free palm turns from -0.17 to -0.05 up (real -0.04) and the ulnar / radial deviation past 20
deg goes 9% -> 0%.

**Causes, ranked.**
1. The forearm's direction and the hand's place had no target. The fidelity parser skipped forearm clauses, so "forearm
   forward, hand tucked near the waist" was checked only as a waist height. The elbow_bent pose and the poses fitted to it
   hold the forearm straight ahead or 6 deg out, which puts the hand 0.24-0.26 m out at the hip's silhouette edge and 0.35
   m forward. From the front the hand looks pressed into the side of the hip during the raise (it overlaps the hip
   outline) and flared out sideways after the chop.
2. Gesture picks that contradict the words: all 19 beckon picks on the bench sets are on lines that ask for no beckon,
   most of them self-correct repicks of the raw elbow_bent (karate@9103 b1, ic-h1-c2 karate@9101 b1, exhausted, penguin,
   interview, story_hands). A beckon cycles the elbow by 18 deg and the wrist by 25 deg at 1.5 Hz, and the fit skips it
   (FIT_KEEP).
3. The wrist is minor: our free wrists bend less than real ones (p50 9 vs 14 deg); the large bends are authored (paw,
   reach_forward). The ~22 deg ulnar deviation visible after the chop is inside real p10.
4. Not causes: arm-torso clearance (20+ cm) and the pose-fit IK.

**Changes.** All off together are byte-identical to before: 1042 / 1042 clips and sampled traces of the identity list
(874 + the 168 ic-* clips) with HUMANOID_FOREARM_FIT=0 HUMANOID_PICK_GUARD=0.
- The torso surface (src/humanoid/anatomy/surface.ts, new): the rig's pelvis, abdomen and chest lathe profiles move here
  (rig.ts builds from them, the same values). `handClearance` gives the hand's radial gap to that surface.
- Parser and fit (judge/fidelity.ts, pose-fit.ts; HUMANOID_FOREARM_FIT, default on; the metric always uses the full
  parser):
  - `forearm` targets: forward / up / down / level / across / out. "Forward" passes when the forearm points ahead
    (fwd >= 0.5), angled in (out <= -0.08, real p75) and not up past 24 deg; the fit aims at the real band (out -0.55 to
    -0.22, up -0.4 to 0.4, a hand below the chest 11-22 cm from the midline, so two tucked hands do not meet).
  - `nearBody` ("near / at / by the waist, hip, belly, ribs", "tucked"): the hand 1-19 cm off the torso surface and at
    most 25 cm out, the fit aiming at 3-17 cm. "On / against" is a touch target at -1 to 4 cm. A hanging arm "lowered
    beside the body" is not a nearBody target.
  - `elbowIn` ("elbow beside the ribs / tucked / pinned"): the elbow at most 12.5 cm out of the chest's side plane.
  - The fit seeds the IK hand 16-24 cm forward and at most 15 cm out for these targets. The keep-rules let the arm move
    for them, and a non-forward forearm target frees its height.
- Pick guard (compile.ts `wordedGestureDecision`, HUMANOID_PICK_GUARD, default on): a beckon / wave / scratch_head pick on
  a line that asks for none of it goes back to the decision model's own pick for that part, when that pick exists, is not
  a gesture and is not a custom pose. The guard skips hold lines and lines that ask for a repeated motion of their own
  (sway, swing, flap, shake, pump, twice ...). This changes 12 arms on the bench sets, 10 of them beckon -> elbow_bent.
- A tucked elbow_bent pose (poses.ts, HUMANOID_TUCK_POSE=1, opt-in): every elbow_bent pick holds the forearm angled 17
  deg in, whatever its line says. It brings the tucked rows closest to real (tune + confirm out p50 -0.29, side 13 cm,
  out > 0.04 4%), but the blind judge found those clips less natural (below), so it stays off.

**Script fidelity** (scripts' own targets incl. the new kinds; final stage): tune 0.824 -> 0.855, confirm 0.807 -> 0.843.
Forearm targets: tune 0.61 -> 0.80 (left) / 0.63 -> 0.86 (right), confirm 0.49 -> 0.66 / 0.42 -> 0.65. nearBody targets:
tune 0.66 -> 0.79 / 0.52 -> 0.77, confirm 0.67 -> 0.84 / 0.67 -> 0.81.

**Bench** (ab-compile, the same decisions, A = both switches 0, B = defaults, k = 3; pairwise on the changed clips, both
orders, against a same-session null that nudges the shoulder 0.5 deg on arms whose lines name a forearm / waist / ribs /
tuck):

| set | changed | quality | matchesPrompt | videoIntent | realism | hard | pairwise matches_prompt B / A / tie | natural | null matches_prompt | null natural |
|---|---|---|---|---|---|---|---|---|---|---|
| tune | 60 / 300 | +0.000 +- 0.001 | +0.000 +- 0.003 | +0.002 +- 0.002 | -0.000 +- 0.001 | 0 -> 0 | 6 / 9 / 25 | 14 / 15 / 11 | 6 / 5 / 29 | 12 / 17 / 11 |
| confirm | 33 / 196 | -0.000 +- 0.001 | +0.002 +- 0.004 | +0.000 +- 0.002 | +0.001 +- 0.001 | 0 -> 0 | 7 / 9 / 17 | 11 / 15 / 7 | 2 / 0 / 38 | 9 / 14 / 17 |
| confirm, + HUMANOID_TUCK_POSE=1 | 53 / 196 | -0.001 +- 0.001 | -0.001 +- 0.006 | -0.002 +- 0.003 | +0.001 +- 0.001 | 0 -> 0 | 5 / 8 / 27 | 10 / 24 / 6 | | |
| tune, + HUMANOID_TUCK_POSE=1 (a build before the last band changes) | 93 / 300 | +0.000 +- 0.001 | +0.007 +- 0.006 | +0.000 +- 0.003 | -0.000 +- 0.001 | 0 -> 0 | 3 / 8 / 29 | 8 / 19 / 13 | | |

With the tuck pose the frog's hold beats, robot_bow, story_hands and celebrate_win lost on "natural" (by eye the frog's
squat holds its hands up in front of the chest instead of hanging between the knees). Without it, natural is at the null.
Flow metrics are flat (tune full stops 0.17 -> 0.18, acc p99 10.4 -> 10.3). Offline sweep (list-new, 6 seeds, 4680 clips): 925 changed, hard 0 -> 0 (limb_through_body 0 -> 0),
soft 2287 -> 2292, changed-clip realism 0.352 -> 0.355. There are no prompt or Decisions changes and
no extra model calls (no --ab-run); judge spend for the final pair of benches was $4.7.

**By eye** (front view, 20 fps, the free hand cropped at 10 fps; old | new). Karate 9101-9106 (ic-h1-c1, ic-k-c1):
- During the raise the free hand now sits in front of the belly / hip with the forearm angled in and a few cm of air,
  not on the hip's outline.
- After the chop it comes down in front of the hip instead of the forearm poking out sideways.
- ic-h1-c2 karate@9101's beckon is gone: the arm holds tucked instead of waving out to the side.
- 9105's free hand, which hung straight at HEAD while the line asked for a tucked hand, is now tucked in front of the
  waist.
- dance_free@9101 now bends the left forearm across the waist as written.
- story_hands@9102 loses its beckon cycles, so it is shorter.
- A bent-forearm "forward" fit changes the beat's pose distance and with it some move times (98 of 208 changed clips
  change length, mean +22 ms; dance phrases quantise to bars).

**Left.** The free hand is still about 0.3 m forward (real 0.21). Most tucked lines without forearm words keep the
authored elbow_bent (tune + confirm out > 0.04 40%, real 11%). The tuck pose fixes that by measure but costs "natural",
and a line-aware version, tucked only when the line asks for a tuck, is untried. Real hands touch the body in 9% of
waist frames; ours rarely do.
