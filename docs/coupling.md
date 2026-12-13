# Joint-angle coupling (experiment, opt-in)

Code: `src/humanoid/coupling/` (`model.ts` signals, groups and the ridge fit; `layer.ts` the sample-time layer;
`spec.ts` the compile-time spec, the pinned DOFs and the mocap overlap timing; `params.ts` settings; `learned.ts`
the generated runtime model). Data: `data/coupling/model.json` (regression coefficients, R², timing statistics, no
frames), mined by `scripts/coupling-mine.ts [--runtime]`. Eval: `scripts/coupling-eval.ts`, videos:
`scripts/coupling-video.ts`. Tests: `tests/humanoid/coupling.test.ts`.
Switch: request field `coupling: 'on' | 'off'` (absent = off), `decision.coupling`, `CompileOptions.coupling`
(`null` = off), env `HUMANOID_COUPLING` (A/B: `on`, `off`, or tokens such as `a`, `a=high`, `trunk=mocap`, `b`,
`mode=nudge`), dashboard toggle **Coupling: off / On** (default off).

## Why

The decision-tree experiment (docs/tree.md) tried to coordinate the body by re-picking named poses down the
kinematic chain, and lost: named poses are too coarse to carry how joints move together. This experiment works one
level lower: continuous relationships between joint angles, learned from the 174 mocap takes, applied to the keys
and in-betweens at compile/sample time. Decisions keep governing: the layer only moves the degrees of freedom (DOFs)
that no decision set.

## What mocap says (174 takes and their mirrors, 30 fps; 11.9k gait frames, 22.8k other)

All on the **dynamic** part of each angle (the angle minus its centred 1 s moving average), so held postures are never
modelled or moved. Ridge regression per target DOF on its predictor DOFs at offsets −133…+133 ms, separately for
locomotion (smoothed root speed > 0.25 m/s) and the rest; confidence = R² on held-out takes (5 folds by take).

| relationship | finding |
|---|---|
| trunk yaw vs pelvis yaw (counter-rotation) | the one strong coupling. Spine and chest yaw each ≈ −0.8 × pelvis yaw (sum over lags), R² 0.85 walking / 0.82 otherwise; pooled corr −0.94. Peak at 0 ms lag. |
| arm swing vs the contralateral hip | weak: shoulder flexion R² 0.16 in gait (corr with the opposite hip's flexion +0.34, same side −0.05); it follows the trunk's yaw more than the legs. ~0 when not walking. |
| elbow vs shoulder | weak: elbow flexion R² 0.10 (mostly from shoulder rotation). Wrists ≤ 0.06. |
| shoulder elevation vs trunk lateral bend | none usable: trunk roll R² 0.11–0.13 (from the pelvis, not the arms); corr(shoulder abduction, chest bend) 0.04. (The rig has no clavicle.) |
| head vs chest | none: neck/head R² ≤ 0.04 in every axis. The head moves on its own (gaze), not as a lagged follower of the chest. |
| trunk pitch vs pelvis / hips | weak: R² 0.06–0.11. |
| knee vs hip flexion (standing) | corr −0.27 (they flex together); legs are not layer targets (they carry the planted feet). |

**Timing** (movement onsets: bursts of local angular speed, child onset − nearest parent onset within 300 ms;
cross-correlation peaks are all within ±6 ms):

| edge | median onset lag | | edge | median onset lag |
|---|---|---|---|---|
| pelvis → spine | +28 ms (child trails 62%) | | shoulder → elbow | +9 ms (53%) |
| spine → chest | 0 | | elbow → wrist | 0 (46–47%) |
| chest → neck | **−32 ms** (the neck leads) | | chest → wrist | +7 / +9 ms |
| chest → shoulder | −33 / −4 ms | | hip → knee | +20 ms (59%) |
| chest → head | **−33 ms** (the head leads) | | knee → ankle | 0 |

There is no proximal-to-distal "successive breaking" in this data: the hands start with the chest (±10 ms) and the head
leads the trunk. The engine's overlap chain (sample.ts) delays the wrist by 0.4 × the typical transition (120–280 ms)
and the head by 0.3 of it: several times what mocap shows.

## The approaches

**(a) Conditional coupling layer** (`layer.ts`). Per clip, on a 30 fps grid, the layer reads the clip's own parent
DOFs (keys + overlap + style + lively + idle), predicts each free upper-body DOF from the mocap model and changes it by

    delta = gain(group) × confidence(R²) × free(t) × (pred_mocap − pred_clip)       ('recouple', the default mode)

where `pred_clip` is the clip's own regression of that DOF on the same features. This replaces the part of the motion
the parents already explain with the mocap relationship and keeps the clip's independent motion. It is why the layer
does not double-count the engine's existing couplings: the gait already counter-rotates the trunk and swings the arms,
lively counters the chest on weight shifts, and the secondary-motion springs (docs/secondary.md, dancer preset on
dance runs only, off on acting beats) are gated out with the dance runs. Ablation modes: `nudge` (toward the mocap
conditional mean, damps independent motion), `add` (prediction on top, double-counts).

- Groups (application order): trunk (spine/chest yaw from pelvis yaw and the stride; roll; pitch), head, arms
  (shoulders from both hips and the trunk yaw), forearms (elbow from the shoulder, wrist from both). Targets under
  R² 0.05 are not applied; confidence saturates at R² 0.25. The head group has nothing to apply.
- **Never overrides decisions**: a DOF is pinned for a beat when that beat's effective pose (or its alternate) sets it
  more than 3° away from rest, or a pose cycle drives it; timeline clips pin every DOF any action pose sets. Off inside
  dance runs and whole-body real-motion windows, on the owned joints of partial segments, and on arms following a
  cycle path (lasso); 150 ms ramps. Legs and pelvis are never moved (planted feet); the root is never moved.
- The change is kept dynamic (its own 1 s mean removed), capped at 10°, Catmull-Rom interpolated (C1).
- The idle layer is seeded by the clip id; with coupling on, the clip keeps the seed of the uncoupled compile, so
  an A/B differs by the coupling only.

**(b) Mocap timing** (`spec.ts mocapOverlapDelays`): the overlap delays come from the mocap onset lags (floored at 0,
same tree, the decision's lead part still moves first) instead of the share chain: wrist ~37 ms, head ~28 ms.

**(c) Decision-chosen strength** was not run: every strength level of (a) measured the same (below), so there was
nothing for a per-group choice to exploit, and it would add a question to the flat Decisions request.

## Results (A/B, 2026-12-13, git 7941734 + this change)

Setup: `scripts/coupling-eval.ts`. Coupling is compile-time, so every variant recompiles the **recorded** decisions of
the tree A/B (`out/tree/runs`: 32 prompts = eval20 + 8 extras + 4 Gangnam seeds, UI defaults, memoised scripts):
the comparison is exactly paired and free of decision noise. `flat_b` (a second flat run) is the noise floor of
regenerating; it turned out to repeat flat on 25/32 prompts. The A/B uses a held-out model (mined without the eval20
reference takes, `out/coupling/model-heldout.json`; R² within 0.01 of the full model). Reports:
`out/coupling/metrics.md`, `judge.md` (not committed).

| mean (32 prompts) | flat | flat_b | (a) on | (a) nudge | (b) timing | a+b | mocap (all / walks) |
|---|---|---|---|---|---|---|---|
| parent-child corr | 0.243 | 0.241 | 0.244 | 0.240 | 0.253 | 0.253 | 0.256 / 0.276 |
| counter-rotation | −0.765 | −0.778 | −0.777 | −0.780 | −0.768 | −0.779 | −0.889 / −0.945 |
| arm-leg opposition | 0.827 | 0.687 | 0.849 | 0.851 | 0.871 | 0.881 | 0.460 / 1.115 |
| knee vs pelvis | 0.708 | 0.647 | 0.708 | 0.708 | 0.708 | 0.708 | 0.386 |
| linkCorr | 0.718 | 0.718 | 0.718 | 0.719 | 0.719 | 0.719 | 0.699 |
| pops / s (60 fps) | 4.86 | 4.86 | 4.87 | 4.86 | **5.30** | 5.30 | |
| hard-fail clips | 1 | 1 | 1 | 1 | 1 | 1 | |
| largest change (mean per clip) | | | 1.9° | 2.1° | | | |

Paired (a) − flat: counter-rotation −0.011 [−0.021, −0.004] (toward mocap), arm-leg opposition +0.023 [0.008, 0.037],
pops +0.009 [0.000, 0.028] (one clip), everything else ±0.003. (b) − flat: pops **+0.45 [0.11, 0.82]**, hfFrac +0.013,
parent-child corr +0.010.

| eval20 realism (scorecard) | flat | flat_b | (a) | (a) on flat_b | (a) low | (a) high | (a) trunk | (a) arms | (a) nudge | trunk nudge | (a) add | (b) | (b) on flat_b | a+b |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| mean | 0.570 | 0.583 | 0.572 | 0.585 | 0.571 | 0.571 | 0.571 | 0.570 | 0.569 | 0.570 | 0.570 | 0.566 | 0.579 | 0.567 |

Paired per prompt: (a) +0.002 ± 0.003 (7-4 prompts; identical on flat_b), (b) −0.004 ± 0.010 (6-9). The flat_b
"noise floor" is one prompt that changed (+0.27), i.e. regeneration noise is far larger than either effect. (b) moved
the onset spread from 80 to 69 ms (real 58) but lost on the lockstep component per prompt.

Judges (combined reward, win margin 0.01; astra pairwise, both orders, disagreement = tie):

| pair (n = 32) | combined W-L (T) | combined diff [95% CI] | motion W-L | intent W-L | astra overall W-L (T) |
|---|---|---|---|---|---|
| (a) on vs flat | 7-6 (19) | −0.000 [−0.006, 0.005] | 3-2 | 15-9 | 2-2 (28) |
| (a) nudge vs flat | 8-9 (15) | −0.003 [−0.010, 0.004] | 3-4 | 12-11 | 4-1 (27) |
| (b) timing vs flat | 8-11 (13) | −0.003 [−0.008, 0.003] | 4-11 | 17-12 | **0-15 (17)** |
| null: flat_b vs flat | 2-0 (30) | +0.006 [0.000, 0.015] | 2-1 | 4-1 | 0-2 (30) |

Gangnam guards are identical in every variant (the layer is off in dance runs; (b) does not touch the dance windows'
raw keys): reins front 0.241, lasso 0.185 at 1.007 loops, bounce 0.092, knee lift 0.140, off-hand 0.270, 0 impossible
frames.

Latency: with coupling on, compile p50 25 → 50 ms (the clip is compiled a second time without coupling for the idle
seed) and the first sample builds the coupling table, p50 31 ms (also in the browser). No Decisions calls are added.

Viewed (`out/coupling/video/<prompt>.mp4`, three panels: flat | on | b, and `_strip.png`): walk_normal, proud_walk,
walk_wave, wave-right-hand, emotional, sit_getup, ymca. At the dashboard's size the three panels are indistinguishable
in stills; the coupled walks counter-rotate the chest a degree or two more. The timing variant's hands and head move
visibly more with the trunk (less drag), which is what astra rejected.

### Decision

Default stays **off**. (a) is safe (no regressions: guards identical, Tier 1 unchanged, pops +0.009/s on one clip) and
moves counter-rotation toward mocap, but realism (+0.002) and every judge are inside the noise, at every strength and
mode. (b) is worse: astra prefers the engine's long overlap drag 15-0, and pops rise. "Coupling: On" = (a) with the
trunk, arm and forearm groups at the mocap level, `recouple` mode, no timing change (`COUPLING_ON`). No partial
default: on walks alone (walk_normal −0.006, walk_sad +0.017 realism) the data does not support one.

### Why it does little

- The engine already has the couplings mocap shows strongly: the gait counter-rotates the trunk against the pelvis
  and swings the arms against the stride, lively counters the chest on weight shifts, and the overlap chain gives
  drag. The learned model re-scales these by a degree or two.
- Outside trunk counter-rotation, real joint-angle coupling is weak (R² ≤ 0.16) or absent (head vs chest): real
  people move their arms and head independently of the trunk; a conditional mean of that is small.
- Real timing is tighter than the engine's, but the judges prefer the animated drag: "realistic" timing reads as stiff.

### Still open

- The scorecard and judges may be too coarse for 1–3° effects; a human A/B on walks could still find a difference.
- The model is linear and context-split only by walking vs not; a reach-specific or emotion-specific model was not tried.
- `pred_clip` is fitted on short clips (a few hundred frames): with few free frames it can absorb some independent motion.
