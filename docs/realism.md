# Realism judge (motion texture, decision models)

`docs/mocap-eval.md` showed that our VLM judges do not measure realism. Tier 2 predicates and the Tier 3 rubric rate generated clips as natural as real mocap: Tier 3 naturalness is 3/5 for every clip, and pairwise comparison prefers generated 6 to real 5. Those judges see still frames, so they reward legible key poses.

The realism judge looks at **motion** instead: a dense 30 Hz joint trace, reduced to 48 interpretable statistics. It has two parts:

- **Model A (default):** a gradient-boosted tree model. It is free and takes a few milliseconds per clip.
- **Model B (optional):** a Decisions API judge over a numeric motion summary.

It is meant to be used as a learner reward and as a scorecard metric.

```
npx tsx scripts/realism-dataset.ts        # ~17 s: data/realism/pose-pool.json + dataset.json
npx tsx scripts/realism-train.ts          # ~15 s: group 5-fold CV, ablations, data/realism/model.json,
                                          #        out/realism/cv.json + train-report.md
npx tsx scripts/realism-eval.ts robust    # offline robustness + "does it reward fixes" -> out/realism/robust.json
npx tsx scripts/realism-eval.ts examples  # example explanations
npx tsx scripts/realism-eval.ts decisions [--yes]   # Model B on 60 held-out windows (~$0.08 per run)
npx vitest run tests/humanoid/realism.test.ts
```

Prerequisite: `out/mocap/clips/*.json` (77 real clips). Regenerate them with `npx tsx scripts/mocap-convert.ts`.

## API

```ts
import { judgeRealism, realismPerBeat } from './src/humanoid/realism/index.js';

const r = judgeRealism(clip, trace);         // sync, tree model only
// r.score 0..1 (1 = moves like mocap), r.logit, r.flags, r.explanations, r.windows, r.latencyMs, r.costUsd = 0
const e = await judgeRealism(clip, trace, { decisions: true });   // + Model B, model: 'ensemble'
const beats = realismPerBeat(clip, trace);   // [{beatIndex, startMs, endMs, score, logit, explanations}]

// opt-in hook in the main judge (default unchanged; does not alter `reward`):
await judgeHumanoid({ clip, trace }, { realism: true });   // -> result.realism
```

**Trace handling.** The given trace is used when it is dense (median step 20–45 ms). Otherwise the clip is resampled at 30 Hz.

**Clip score.** Clips up to 4 s are scored as one window. Longer clips use 3 s windows with a 1 s stride, and the clip score is the mean window probability. Explanations come from the least realistic window. Flags are the union over windows.

**Per-beat score.** Each beat is scored on the window `[start − 250 ms, end + 250 ms]`, widened to at least 1.5 s.

**Files:**

| file | role |
|---|---|
| `src/humanoid/realism/features.ts` | features (pure) + window helpers |
| `src/humanoid/realism/posepool.ts` | real-pose pool + nearest-pose distance |
| `src/humanoid/realism/augment.ts` | hard-negative transforms, random decision sampler, "fix" transforms (seeded) |
| `src/humanoid/realism/model.ts` | GBDT, logistic regression, AUC/reliability, group k-fold, JSON I/O, contributions |
| `src/humanoid/realism/train.ts` | weighting, CV, final fit |
| `src/humanoid/realism/explain.ts` | plain-language explanations + flags |
| `src/humanoid/realism/decisions-judge.ts` | Model B |
| `src/humanoid/realism/corpus.ts` | node-only corpus builder (real clips, recorded decisions, sampler) |
| `src/humanoid/realism/index.ts` | `judgeRealism`, `realismPerBeat` |
| `data/realism/model.json` (84 KB), `pose-pool.json` (0.5 MB), `dataset.json` (1.4 MB) | artifacts |

## Features

All features are computed per window from body-frame positions: root x/z is subtracted, yaw is removed and y is kept. Speeds are central differences on the actual sample times. A value of −1 means "not measurable" (for example, no movements in the window).

| group | features | what it captures |
|---|---|---|
| stillness | `still_frac_05/10/20` | fraction of frames where *every* joint is below 0.05/0.1/0.2 m/s |
| | `longest_still_s` | longest whole-body freeze, in seconds |
| | `longest_group_freeze_s` | longest freeze of one group (wrists, elbows, head, hips or ankles) below 0.05 m/s |
| speed | `{wrists,elbows,head,hips,ankles}_speed_p{10,50,90}` | per-group speed percentiles. p10 is the "never fully stops" signal. |
| envelope | `env_cv` | variation of the whole-body speed envelope (mean joint speed). Stop-go motion scores high. |
| | `env_peaks_per_s` | prominent peaks of the envelope per second |
| accel | `acc_p50`, `acc_p95` | tangential acceleration |
| | `jerk_p95` | jerk |
| | `acc_kurtosis` | spiky envelope acceleration, i.e. velocity jumps at keys |
| | `const_vel_frac` | share of moving frames at constant speed (linear interpolation) |
| lockstep | `peak_sync_frac` | share of single-joint movements whose onset *and* peak coincide (within 1 frame) with at least 3 other joints |
| | `onset_sync_max` | most joints starting within the same 40 ms |
| | `onset_spread_ms` | std of onset times within multi-joint movements |
| | `env_corr` | mean pairwise correlation of the speed curves of head, wrists, hips and ankles |
| micro-motion | `hold_rms_mm` | RMS around a 0.5 s moving average, in the quietest 25% of frames |
| | `env_p10` | 10th percentile of the envelope |
| velocity profile | `seg_peak_mean` | peak/mean speed ratio of single-joint movements. Bell-shaped is about 1.6–2; linear or trapezoid is about 1.0–1.3. |
| | `seg_plateau` | share of the movement spent near peak speed |
| | `snap_start_frac`, `snap_stop_frac` | 0 → 80% of peak, or 80% → 20%, within 2 frames |
| | `moves_per_s` | single-joint movements per second |
| symmetry | `lr_wrist_asym`, `lr_ankle_asym` | left/right asymmetry |
| | `lr_wrist_corr` | left/right wrist speed correlation. 1 means a mirrored lockstep. |
| hips | `hips_bob_cm` | detrended hips-height std |
| | `hips_vy_p90` | vertical hips speed |
| | `weight_shift_cm` | std of the hips relative to the midpoint of the ankles |
| root | `root_speed` | travel in m/s |
| | `yaw_rate` | turning in deg/s |
| pose | `pose_dist_med`, `pose_dist_p90` | mean bone-direction angle to the nearest real mocap pose (5 Hz queries). The pool is 1940 poses from 77 clips plus their mirrors, deduped at 5°. **Leave-one-clip-out:** windows derived from real clip X (positives, mirror, hard negatives) exclude X's poses from the pool. |
| (bookkeeping) | `window_s` | not a model input; used for the duration check |

`computeFeatures` takes about 1–3 ms for a 2–4 s window; most of that time is the pose search. Tree inference takes 2.5 µs per window. `judgeRealism` on the 24 recorded generated clips (mean 1.9 s) takes **2.1–2.5 ms per clip** end to end, including the trace.

## Dataset

Built by `scripts/realism-dataset.ts`: 1176 source clips and 3899 windows. Each window has a uniformly random length of 1.5–4 s.

- **Stride:** 0.5 s for real and generated clips; 1 s for hard negatives.
- **Groups:** 164.
  - Real groups (`real:<clipId>`) contain the clip, its mirror and all its hard negatives, so a clip never leaks across folds.
  - Generated groups are one per generator config or recorded prompt.

| class | kind | windows | source |
|---|---|---|---|
| positive | real | 487 | 77 retargeted mocap clips (Bandai Namco CC BY-NC 4.0, CMU) |
| positive | mirror | 501 | the same clips mirrored left/right |
| easy negative | gen | 1908 | compiled SequenceDecisions, each with overlap off and with the compiler's default overlap: recorded mocap-eval decisions (24), `data/quality/decisions.json` (20), `out/humanoid-probe.json` slot picks (deduped per prompt), the 4 demo decisions, and 300 from a random sampler (10 configs × 30 over poses, tempos, easings, holds and root moves; no API calls) |
| easy negative | gen_legacy | 25 | the 24 generated clips exactly as evaluated in mocap-eval |
| hard negative | keyframe | 349 | a real clip reduced to its 4–8 extreme poses (greedy Douglas–Peucker, one key per ~0.9 s for clips > 6 s), re-interpolated with our easings, with random holds at half of the keys |
| hard negative | compress | 90 | real clip played 2× faster |
| hard negative | freeze | 263 | real clip with 1–3 exact frozen holds of 0.4–1.2 s inserted (only windows overlapping a hold by ≥ 0.3 s) |
| hard negative | sync | 276 | all-joints-synchronised retiming: between extreme keys every joint keeps its real path but follows one shared, travel-weighted progress curve. No stagger, no overlap; real poses and paths are kept. |

**Balancing.** Done with weights, not subsampling:

- positives sum to 1;
- easy negatives sum to 0.5;
- hard negatives sum to 0.5, split equally per kind (0.125 each).

Within each of those buckets, windows are also re-weighted so their **window-length distribution matches the positives'**. Generated clips are shorter.

## Model A: gradient-boosted trees

The implementation is in plain TypeScript (`model.ts`):

- logistic loss;
- 120 rounds, depth 3, learning rate 0.1, λ = 1;
- 0.8 row and column subsampling;
- 32 quantile bins.

Explanations use Saabas path attribution: the margin equals the bias plus one contribution per feature, exactly.

**Group 5-fold CV** (out-of-fold, folds stratified real vs generated, no group split across folds). AUC "easy" = real vs generated windows; "hard" = real vs hard negatives:

| variant | AUC all | AUC (length-balanced weights) | AUC easy | AUC hard | keyframe | compress | freeze | sync | acc | acc real | acc easy | acc hard | ECE |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **GBDT (shipped)** | **0.969** | 0.939 | **1.000** | **0.908** | 0.978 | 0.759 | 0.999 | 0.782 | 0.907 | 0.840 | 1.000 | 0.791 | 0.016 |
| logistic regression | 0.925 | 0.890 | 0.977 | 0.821 | 0.914 | 0.719 | 0.958 | 0.606 | 0.868 | 0.829 | 0.983 | 0.681 | 0.055 |
| GBDT − pose-distance features | 0.969 | 0.940 | 1.000 | 0.909 | 0.978 | 0.761 | 0.999 | 0.784 | 0.909 | 0.838 | 1.000 | 0.803 | 0.017 |
| GBDT − duration-like features | 0.968 | 0.938 | 1.000 | 0.906 | 0.978 | 0.768 | 0.999 | 0.772 | 0.904 | 0.822 | 1.000 | 0.796 | 0.020 |
| GBDT − pose − duration-like | 0.968 | 0.938 | 1.000 | 0.904 | 0.972 | 0.762 | 0.998 | 0.776 | 0.903 | 0.820 | 1.000 | 0.797 | 0.020 |
| GBDT − micro-motion (p10 speeds, env_p10, hold_rms, stillness) | 0.949 | 0.913 | 0.999 | 0.851 | 0.956 | 0.742 | 0.893 | 0.714 | 0.883 | 0.765 | 0.999 | 0.771 | 0.020 |
| GBDT − root (yaw, travel) | 0.969 | 0.941 | 1.000 | 0.909 | 0.978 | 0.772 | 0.999 | 0.780 | 0.907 | 0.828 | 1.000 | 0.802 | 0.015 |
| pose distance only | 0.679 | 0.640 | 0.762 | 0.516 | 0.502 | 0.490 | 0.524 | 0.536 | 0.661 | 0.602 | 0.805 | 0.436 | 0.182 |
| window length only | 0.502 | 0.488 | 0.514 | 0.478 | | | | | 0.506 | | | | |
| stillness + speed only | 0.944 | 0.903 | 0.998 | 0.838 | 0.925 | 0.681 | 0.999 | 0.625 | 0.878 | 0.809 | 0.997 | 0.714 | 0.041 |

**Reading the ablations:**

- **Not pose vocabulary.** Dropping the pose-distance features changes nothing. Pose distance alone is 0.68 and is at chance on the hard negatives, which use real poses.
- **Not duration.** Window length alone is at chance (0.50). An earlier dataset version with fixed 1.5/2/3/4 s windows let length alone reach 0.77, because generated clips are shorter and have non-round lengths. Continuous window lengths plus length-balanced weights removed that.
- **Not root-motion artifacts.** Real yaw jitter from the facing estimate could have been a shortcut, but dropping the root features costs nothing.
- **Micro-motion is the main signal.** It carries the most weight. Without it, the model still reaches 0.95 overall and 0.85 on hard negatives from lockstep, profile and accel features.
- **Hardest negatives.** These are `compress` (0.76: real texture at 2× speed) and `sync` (0.78: real paths with joint stagger removed).

**Reliability** (GBDT, out-of-fold, 10 bins; ECE 0.016, Brier 0.062). The model is well calibrated above 0.5. Between 0.1 and 0.5 it is slightly under-confident: 30–53% of those windows are real.

| predicted | 0.0–0.1 | 0.1–0.2 | 0.2–0.3 | 0.3–0.4 | 0.4–0.5 | 0.5–0.6 | 0.6–0.7 | 0.7–0.8 | 0.8–0.9 | 0.9–1.0 |
|---|---|---|---|---|---|---|---|---|---|---|
| n | 2532 | 104 | 69 | 71 | 89 | 117 | 135 | 190 | 277 | 315 |
| fraction real | 0.008 | 0.298 | 0.391 | 0.479 | 0.528 | 0.521 | 0.652 | 0.784 | 0.838 | 0.952 |

**Top features** (final model, mean |logit contribution|):

| feature | importance | real p50 | generated p50 |
|---|---|---|---|
| wrists_speed_p10 | 1.22 | 0.106 m/s | 0.000 |
| ankles_speed_p10 | 1.13 | 0.027 | 0.000 |
| head_speed_p10 | 1.04 | 0.044 | 0.000 |
| hips_speed_p10 | 0.36 | 0.004 | 0.000 |
| jerk_p95 | 0.29 | 201 m/s³ | 180 |
| acc_kurtosis | 0.27 | 3.4 | 6.4 |
| peak_sync_frac | 0.27 | 0.24 | 0.67 |
| elbows_speed_p10 | 0.23 | 0.071 | 0.000 |
| env_cv | 0.19 | 0.49 | 1.36 |
| snap_start_frac | 0.15 | 0.05 | 0.22 |
| hips_vy_p90 | 0.15 | 0.11 m/s | 0.002 |
| longest_still_s | 0.12 | 0.00 s | 0.56 |

## Model B: Decisions API (System 1)

`decisions-judge.ts` sends one `input_text` part plus one `input_json` part. The JSON holds every feature, with its meaning and (optionally) the real-mocap p10/p50/p90, and a 10 Hz speed sketch for 9 joints.

It asks for:

- `realism`: a score with 5 anchored levels, from `robotic_keyframed_puppet` to `indistinguishable_from_mocap`;
- the predicates `frozen_holds`, `robotic_lockstep`, `linear_snaps`, `unnatural_speed` and `lacks_weight_shift`.

The image variant also attaches the stick-figure contact sheet of the window.

**Evaluation:** 60 held-out windows, one per group, seeded: 20 real, 20 generated, 20 hard (5 per kind). Model A numbers are out-of-fold. The ensemble is the mean of the two probabilities.

| judge | AUC all | AUC easy | AUC hard | mean latency | cost per call | tokens per call |
|---|---|---|---|---|---|---|
| **Model A tree (OOF)** | **0.965** | 1.000 | **0.930** | ~2 ms per clip | $0 | – |
| B, json without reference ranges | 0.899 | 1.000 | 0.799 | 522 ms | $0.00036 | 3610 |
| B, json + real reference ranges | 0.907 | 1.000 | 0.814 | 451 ms | $0.00046 | 4551 |
| B, json + refs + contact sheet | 0.897 | 0.980 | 0.815 | 1364 ms | $0.00052 | 5148 |
| ensemble A + B (json) | 0.943 | 1.000 | 0.885 | | | |
| ensemble A + B (json + image) | 0.944 | 1.000 | 0.887 | | | |

**Findings:**

- Model B separates real from generated perfectly from numbers alone.
- Model B is weaker than the tree on hard negatives.
- The contact sheet adds nothing: still frames do not carry realism, which is consistent with the original finding.
- Averaging with B *lowers* the tree's AUC.

So the default is the tree alone. Use `{decisions: true}` for a second opinion and predicate wording on a sample of clips, not for ranking.

Total spend for two evaluation runs: $0.16.

## Robustness checks (`realism-eval.ts robust`)

**12 mocap-matched prompts.** The model was retrained without those 12 real clips and without their generated decisions:

| clip | real | generated LLM (as evaluated in mocap-eval) | generated rules | same LLM decisions, current working-tree compiler |
|---|---|---|---|---|
| bandai_bye_happy | 0.743 | 0.001 | 0.001 | 0.200 |
| bandai_bow_tired | 0.712 | 0.003 | 0.003 | 0.373 |
| bandai_wave-both-hands_normal | 0.194 | 0.001 | 0.001 | 0.265 |
| bandai_raise-up-right-hand_normal | 0.931 | 0.002 | 0.002 | 0.338 |
| bandai_walk_sad | 0.800 | 0.001 | 0.001 | 0.393 |
| cmu_113_16_shrug | 0.796 | 0.002 | 0.002 | 0.255 |
| cmu_113_23_stretch_yawn | 0.453 | 0.001 | 0.002 | 0.416 |
| cmu_143_18_sit_getup | 0.641 | 0.001 | 0.001 | 0.062 |
| cmu_143_06_jump | 0.099 | 0.000 | 0.000 | 0.002 |
| cmu_111_17_pick_up | 0.902 | 0.003 | 0.002 | 0.147 |
| cmu_143_23_punch | 0.869 | 0.000 | 0.008 | 0.262 |
| cmu_143_33_peekaboo | 0.732 | 0.000 | 0.001 | 0.217 |
| **mean** | **0.656** | **0.001** | **0.002** | **0.244** |

All 12 pairs are ordered correctly, with a huge gap for the clips as evaluated in mocap-eval.

The last column re-compiles the same decisions with the compiler in the working tree at the time of writing. That compiler includes the uncommitted overlapping-action lag (`OVERLAP_LAG`) and the idle layer (`src/humanoid/idle.ts`, being added concurrently). The judge rewards those changes: the mean rises from 0.002 to 0.244. Real clips still win 11 of 12 pairs. The exception is wave-both-hands, where the real clip itself scores low (0.194 real vs 0.265 generated). With overlap alone, earlier in the same session, the score stayed at 0.002.

**All 77 real clips.** Each clip was scored by the fold model that never saw it:

- mean 0.71, median 0.80; 62/77 ≥ 0.5.
- Lowest:
  - 143_06 jump, 0.10;
  - 143_32 walk, 0.12;
  - bandai bow angry, 0.22;
  - 75_20 low sit, 0.23 (has a source foot-flip artifact);
  - bandai bye childish, 0.23.
- Jumps and some walks have stop-and-go, high-acceleration phases that the generated clips share. A threshold of 0.5 therefore labels about 20% of real clips "not real". Treat the score as a ranking signal, not a verdict.

**Does it reward fixing the known problems?** The demo applies programmatic fixes to the 12 LLM-generated clips and scores them with the held-out model:

| clip variant | mean score | range | mean logit |
|---|---|---|---|
| original | 0.001 | 0.000–0.003 | −7.00 |
| + bell easing (linear → ease-in-out) | 0.001 | 0.000–0.003 | −7.10 |
| + staggered onsets (proximal → distal delays 30–200 ms) | 0.002 | 0.000–0.008 | −6.84 |
| + idle micro-motion (0.15–0.7 Hz sway of a few degrees, hip weight shift) | 0.285 | 0.012–0.904 | −1.47 |
| + bell + stagger | 0.002 | 0.000–0.008 | −6.91 |
| **+ bell + stagger + micro-motion** | **0.326** | 0.041–0.827 | **−1.01** |
| + micro-motion at 0.3× amplitude | 0.067 | 0.002–0.306 | −3.56 |

The score rises **monotonically with micro-motion amplitude**. Stagger and bell easing add on top of micro-motion: −1.47 → −1.01 logit.

On their own, stagger and bell easing barely register, for two reasons:

1. Frozen holds dominate.
2. Bell easing is close to what `ease_in_out` keys already do. Most generated beats already use it, and the `linear` ones are short.

Flags move as expected. For example, `lacks_weight_shift` goes from 7/12 to 0/12 and `robotic_lockstep` from 7 to 4.

The tests check the monotonic direction (`tests/humanoid/realism.test.ts`): a frozen-hold variant of a real clip scores below the original.

## Example explanations

Explanations come from the final model. Each gives the joint group, the time span, and the real-mocap median.

```
bandai_bye_happy (generated, LLM)  score 0.001  flags frozen_holds, lacks_weight_shift
  - wrists frozen for 0.23 s at 1.4-1.6 s; head frozen for 1.6 s at 0.0-1.6 s; ankles frozen for 1.6 s at 0.0-1.6 s;
    elbows frozen for 1.3 s at 0.3-1.6 s: no idle drift (real mocap keeps moving slightly)
  - acceleration is spiky (kurtosis 6.4 (real mocap median 3.4)): velocity jumps at keyframes
  - wrists move too fast: 90th-percentile speed 3.8 m/s (real mocap median 1.1)

bandai_bow_tired (generated, LLM)  score 0.002  flags frozen_holds, robotic_lockstep, lacks_weight_shift
  - wrists frozen for 1.1 s at 0.9-1.9 s; head frozen for 1.1 s at 0.9-1.9 s; ankles frozen for 2.0 s at 0.0-1.9 s: no idle drift
  - onsets synchronized within 40 ms across 6 joints at 0.1 s (head, chest, l shoulder, l wrist, r shoulder, r wrist);
    100% of movements start and peak in lockstep (real median 24%)
  - the body comes to a complete stop (10th-percentile whole-body speed 0.00 m/s (real mocap median 0.06))
  - stop-go rhythm: whole-body speed varies 1.4x its mean (real mocap median 0.49)

bandai_bye_happy (real)  score 0.899   (what holds it back)
  - all joints frozen for 0.20 s at 0.2-0.3 s
  - wrist left/right speed asymmetry 0.68 (real mocap median 0.10)
  - linear snaps: 24% of movements jump from rest to full speed within 2 frames, e.g. r elbow at 1.4-1.5 s
```

**Flags.** These are rules over the features, with thresholds tied to the real-mocap reference distribution stored in `model.json` (`flagsFor` in `explain.ts`):

| flag | fires when |
|---|---|
| `frozen_holds` | longest whole-body freeze ≥ max(0.5 s, real p90), or still fraction (< 0.05 m/s) ≥ max(15%, real p90) |
| `robotic_lockstep` | `peak_sync_frac` ≥ max(0.5, real p90), or ≥ 6 joints starting together with an onset spread < 20 ms |
| `linear_snaps` | snap start + snap stop fraction ≥ max(0.3, real p90 sum) |
| `unnatural_speed` | wrist p90 speed > 1.2× real p95, or acceleration p95 > 1.5× real p95, or a completely still and slow body |
| `lacks_weight_shift` | weight shift < 1 cm and hips bob < 0.3 cm |

## Using it as a reward

- **Shaping signal.** Use `logit` (or `score`) from `judgeRealism`. The probability saturates near 0 for today's clips, so a learner should use the **logit**, which keeps improving as individual problems are fixed. One option is `sigmoid(logit / 3)`.
- **Credit assignment.** Use `realismPerBeat` to credit individual beats.
- **Cost.** Running it on every candidate is free: about 2 ms per clip.
- **Combining with the existing reward.** Use something like `reward × (0.5 + 0.5 · realism)`, or a separate term. Realism must not replace Tier 1 or Tier 2: a clip can be realistic and still not match the prompt.
- **Integration.** `judgeHumanoid(..., { realism: true })` attaches the result without changing `reward`, so integration is opt-in.

## Limits

- **The discriminator can be gamed.** The strongest signal is "never completely still". A generator that adds idle sway gets most of the gain (see the fix table), and so would one that adds noise; real retargeted mocap also has some jitter. The features use body-frame positions and 0.5 s smoothing for micro-motion, but high-frequency noise would still raise the p10 speeds. Before trusting gains, check them against the hard negatives, against `hold_rms_mm` in a plausible range, and visually.
- **Retrain as the generator improves.** Add the new generator's clips as negatives (`corpus.ts`) and rerun the three scripts. Expect easy-negative AUC to drop from 1.0 once clips stop freezing. The hard-negative AUC (0.91) is the better guide to the ceiling.
- **Real-data coverage is narrow.** There are 77 clips (gestures, walks, bows, a few jumps and sits), all from two sources, retargeted with no clavicles or fingers. Real jumps and stop-go actions score low, which is a false-negative risk for energetic prompts.
- **Some hard negatives can be near-real.** For example, a `sync` window over an idle stretch is almost identical to the original. This puts label noise into the hard-negative metrics.
- **Model B setup.** Model B received the real reference ranges, which are computed from training positives that include the evaluated windows' clips. They are coarse population percentiles, but this is a small leak.
- **Bandai data license.** The Bandai data is CC BY-NC 4.0, so `pose-pool.json` and `dataset.json` derived from it are non-commercial. A commercial build needs a pool rebuilt from CMU only.
