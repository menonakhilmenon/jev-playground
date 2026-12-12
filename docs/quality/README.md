# Humanoid quality scorecard

A repeatable measurement of how close the humanoid pipeline's motion is to real motion capture. It is meant to be
rerun after every engine change (timing, overlapping action, mocap-derived poses, prompt adherence, foot IK), so it
is deterministic, offline by default, and takes about 10 s.

- Code: `src/humanoid/quality/` (`series.ts` resampling, `metrics.ts` metrics and scoring, `scorecard.ts` aggregation and reports),
  `scripts/quality-scorecard.ts` (the runner), `tests/humanoid/quality.test.ts` (unit and sanity tests).
- Data: `data/quality/eval-set.json` (20 fixed prompts, each with its real mocap clip and an optional "sibling" take),
  `data/quality/decisions.json` (cached pipeline decisions; commit it).
- Results: `docs/quality/history.md` (one row per run). Full reports go to `out/quality/<label>.md|json`, with side-by-side
  sheets in `out/quality/<label>/<id>.png` (real clip on the top row, generated clip on the bottom row). `out/` is not committed.

## Commands

```sh
# once (≈ $0.04): LlmPlanner + HumanoidRouter (Decisions API, POSE_SLOTS confidence, LLM escalation, tau 0.5) per prompt
npx tsx scripts/quality-scorecard.ts --record-decisions

# after every engine change: offline, fixed decisions, about 10 s (about 2 s with --no-sheets)
npx tsx scripts/quality-scorecard.ts --label <name>

# with the paid judges: prints an estimate and stops; add --yes to spend (≈ $1.20, about 50 s; cached results are free)
npx tsx scripts/quality-scorecard.ts --label <name> --tier2 --pairwise --yes

# compare two runs (also writes out/quality/compare-<a>-vs-<b>.md)
npx tsx scripts/quality-scorecard.ts --compare baseline <name>

# re-run the decisions (prompt-adherence work) into data/quality/decisions-redecide.json, and score with them
npx tsx scripts/quality-scorecard.ts --redecide --label <name>
# score an existing decisions file
npx tsx scripts/quality-scorecard.ts --label <name> --decisions data/quality/decisions-redecide.json

# director's-script planner (ScriptWriter -> ScriptDirector with repair): records data/quality/decisions-script.json (≈ $0.12)
npx tsx scripts/quality-scorecard.ts --redecide --planner script --label <name>
# re-decide with System 1 only, reusing the scripts already in decisions-script.json (≈ $0.02)
npx tsx scripts/quality-scorecard.ts --redecide --planner script --reuse-plans --label <name>
# score the stored script decisions offline
npx tsx scripts/quality-scorecard.ts --label <name> --decisions data/quality/decisions-script.json
```

`--planner script|phrases` (default phrases) picks the System 2 planner when recording; `--script-mask derive|hybrid|ask`
sets how the script's per-part directions become the body-part mask (default derive: a part whose direction is
"hold" is not involved, no moves question). Script runs also log per-prompt planner/System 1/end-to-end latency,
tokens, question count, repairs and escalations. `scripts/humanoid-script-probe.ts` compares the planners on the 43
gold prompts (writes `out/humanoid-script-probe.{json,md}`, ≈ $0.40).

Other flags: `--no-sheets` (skip the 4 side-by-side renders), `--no-history` (do not append to history.md),
`--no-cache` (ignore `out/quality/paid-cache.json`, where Tier 2 and pairwise verdicts are cached by a hash of the
generated clip's keys, so unchanged clips are not paid for or re-rolled), `--only id,id` (debug subset; never written to history).

Decisions are fixed. A normal run calls `compileClip` on the cached `SequenceDecision`s and makes no API calls, so a
score change is caused by the engine alone. The router is run without the server's bandit override and with a fixed
tau of 0.5, so recording does not depend on learner state. If `out/mocap/clips/` is missing, the runner regenerates it
with `scripts/mocap-convert.ts --no-render` (this needs `out/mocap-raw/`).

## Method

Every clip (real or generated) is resampled at 30 fps through the engine's own sampler (`sampleClip` + `fk`). The
metrics never read keyframes directly, so mocap (dense 30 fps keys) and generated clips (sparse eased keys) are
measured the same way. "Body frame" means world positions with the root's x/z translation and yaw removed. Speeds use
positions smoothed with a 3-frame centered mean; jerk uses a 5-frame mean.

### Timing

| metric | definition |
|---|---|
| duration ratio | gen.durationMs / real.durationMs. The aggregate is the geometric mean. |
| frozen fraction | Fraction of 30 fps intervals in which every joint's world speed is below 0.1 m/s. Reported for gen and real. |
| mean speed ratio | Mean world speed of hips, head, l_wrist and r_wrist over all frames, gen/real (both floored at 0.02 m/s). |
| peak speed ratio | Max over the same joints of each joint's p95 world speed, gen/real. |

### Motion texture

| metric | definition |
|---|---|
| speed-distribution W1 | For each of the 17 joints, the Wasserstein-1 distance between the gen and real distributions of body-frame speed (m/s, exact quantile integral on a 200-point grid), averaged over joints. `W1 rel` divides it by the real clip's mean body speed (floor 0.05 m/s). It is 0 when the speed distributions match: it penalises motion that is all sprint-and-stop as well as motion that is too uniform. |
| jerk | Magnitude of the third finite difference of body-frame position (m/s³) for head, elbows, wrists, knees and ankles. Reported as p50 and p95; the score uses the p95 ratio gen/real. |
| lockstep: onset spread | Per joint, the local joint rotation's angular speed (deg/s, from quaternions). A burst is a run above 10 deg/s that peaks at ≥ 40 deg/s. Its onset is the first frame (interpolated) at ≥ 25% of that burst's own peak, so the onset does not depend on amplitude. Onsets are greedily clustered into movement events (onsets within 300 ms of the event's first onset; one onset per joint; events need ≥ 3 joints). The onset spread is the mean, over events, of the standard deviation of onset times (ms). Keyframed motion, where every joint starts on the same key with the same easing, gives about 0 ms. Real mocap gives 50 to 100 ms. |
| lockstep index | Mean fraction of an event's onsets that lie within ±50 ms of the event's median onset (1 = every joint starts together). Reported, but not scored. |
| envelope correlation | Mean pairwise Pearson correlation of the angular-speed envelopes of active joints. Reported, but not scored. |

### Pose realism

Pose descriptor: the unit direction of each of the 16 bones, in the yaw-removed root frame. Distance: the mean angle
(deg) between corresponding bones. The reference pool is all 77 catalog clips sampled at 10 fps (≈ 4,400 frames).
For each generated frame (at 10 fps), the distance to its nearest pool frame is taken; the scorecard reports the mean
and the 90th percentile. The pool includes the prompt's own real clip, so real-vs-itself scores 0°. For sibling
ceilings, the sibling's own frames are left out of the pool.

### Physics

`runHumanoidChecks` (Tier 1) runs on dense traces (`recommendedSampleCount`, ≥ 30/s). The generated clip runs with its
decision; the real clip runs without one, as a reference. The scorecard reports the pass rate (passing checks / 8)
and hard fails (`floor_penetration`, `limb_through_body`, `bone_length_stability`).

Root motion (since the `rootmotion` run): step/turn beats are staged as real stepping (`src/humanoid/gait.ts`), so
`foot_sliding` also checks travelling beats. There a low ankle only counts as planted while its horizontal speed is
below 0.8 m/s (real sad/old walks swing the foot within 2 cm of the floor) and the tolerance is 10 cm (real walking
mocap: the ankle moves 6-9 cm over a stance as the foot rolls heel to toe; all 11 real walking clips pass, 1 of the 77
catalog clips (`cmu_111_17_pick_up`) now fails). The gait itself keeps flat feet within 2 cm
(`tests/humanoid/rootmotion.test.ts`). World-space metrics (meanSpeed, peakSpeed, frozen) include root travel, so a
walk that really travels now matches real walking clips better; body-frame metrics (speedDist, jerk, pose) remove it.
The realism judge already has root features (`root_speed`, `yaw_rate`). Real vs generated walking (best 1 s window /
step length): real normal 1.42 m/s / 0.73 m, sad 0.68 / 0.54, happy 1.51 / 0.71; generated normal 1.18 / 0.66,
slow 0.61 / 0.50, snappy 1.47 / 0.72. Walk prompts need decisions recorded with the steps question
(`data/quality/decisions-rootmotion.json`); older decisions walk one legacy 0.35 m step.

### Semantics (paid, optional)

- `--tier2`: `runHumanoidTier2` on an untitled 3D contact sheet of the generated clip. The default sheet title prints the
  prompt and would leak `matches_prompt`. It reports `matches_prompt` P and per-beat adherence, which is the mean of
  `beat_i_shows` P. Cost ≈ $0.0002 per prompt.
- `--pairwise`: `compareClips(real, generated)` on untitled 3D sheets and dense traces, without decisions (they would
  reveal which clip is generated). The call judges both presentation orders, and inconsistent verdicts become a tie.
  It reports the "judge prefers real" rate, both as a share of consistent verdicts and per order. Cost ≈ $0.06 per prompt.

The semantic numbers are reported, but they are not part of the realism score.

## Realism score (headline)

Each sub-metric maps to a component in [0, 1], where 1 means it matches the real clip. The prompt's score is the
weighted mean of its available components. A component that cannot be computed is left out and the remaining
weights are renormalised; for example, lockstep needs a multi-joint event in both clips. The headline is the mean
over the 20 prompts.

| component | weight | formula |
|---|---|---|
| duration | 0.05 | exp(-\|ln ratio\| / ln 2) (a 2× error gives 0.37) |
| frozen | 0.10 | exp(-\|frozen_gen − frozen_real\| / 0.2) |
| meanSpeed | 0.075 | exp(-\|ln ratio\| / ln 2) |
| peakSpeed | 0.075 | exp(-\|ln ratio\| / ln 2) |
| speedDist | 0.15 | exp(-W1rel / 0.5) |
| jerk | 0.10 | exp(-\|ln p95 ratio\| / ln 4) |
| lockstep | 0.15 | exp(-\|ln((spread_gen + 15) / (spread_real + 15))\| / ln 2) |
| pose | 0.20 | exp(-mean nearest-real distance / 10°) |
| physics | 0.10 | min(1, pass_gen / pass_real) × 0.5^max(0, hard_gen − hard_real) |

Calibration:

- Real vs itself scores exactly 1. This is tested.
- A real clip compressed 3× in time scores < 0.75, with its duration component < 0.25. This is tested.
- A frozen statue scores < 0.75. This is tested.
- Score falls monotonically as compression increases. This is tested.
- **Sibling ceiling:** a different real take of the same action (e.g. `bandai_bye_normal` vs `bandai_bye_proud`), scored
  as if it were the generated clip, averages about 0.59 at baseline. Treat that as the practical ceiling. The score
  rewards matching this particular performance's style, and two real performances differ in it.

## Notes and caveats

- Real mocap clips include idle lead-in and lead-out, so a short generated clip is penalised on duration and frozen
  fraction. Duration therefore has a small weight. The frozen component compares fractions, not lengths.
- Since the `timing` run, generated clips carry an idle layer (`src/humanoid/idle.ts`: breathing, weight shift over
  planted feet, head drift, arm sway), applied by `sampleClip`, so it shows up in every metric. Its strength
  (`IDLE_STRENGTH`) is calibrated on real idle speeds (docs/quality/timing-study.md), not on the frozen component;
  it directly moves frozen, meanSpeed and speedDist, so keep it fixed when comparing other engine changes. Tier 1's
  dead-beat check (`timing`) ignores the idle layer, so idle motion never makes a dead beat look alive.
- Jerk does not separate generated from real at baseline (gen ≈ real p95). Keyframe-boundary acceleration jumps are
  similar in size to mocap noise after smoothing. Read the jerk ratio together with W1.
- The Tier 3 pairwise judge often prefers the generated clip, because its exaggerated, readable poses beat subtle real
  motion. Use it as a prompt-readability signal, not a realism oracle.
- To keep runs comparable, do not edit `eval-set.json`, the constants in `metrics.ts` (`Q`, `SCALES`, `WEIGHTS`) or the
  decisions file between runs. If you must change one, start a new baseline and note it in history.md.
