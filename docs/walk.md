# Walk quality (2026-12-22)

A pass on how walks look: stride, arm swing, weight shift, foot contact, pelvis and spine. One change at a time, each
measured on the same decisions before and after.

## Method

- **Runs.** UI-path runs (`scripts/structural-runs.ts`, OpenAI Decisions, the dashboard defaults) for 5 prompts ×
  6 seeds (801-806): "walk forward", "walk forward confidently", "walk sadly", "walk then wave", "stroll across the
  room". Saved under `out/walk/before/`.
- **A/B on fixed decisions.** `scripts/walk-metrics.ts <run.json>... --recompile <dir>` compiles each saved decision
  with the checkout's engine (`compileWithEdits`, as the server does). The baseline recompile is byte-identical to the
  saved clips, so before/after differ only by the engine.
- **Metrics** (`scripts/walk-metrics.ts`), over walking frames (root speed > 0.15 m/s): planted-foot slide (horizontal
  speed of the heel or toe point while it is on the floor, < 8 mm), summed drift per metre walked, penetration, upper-arm
  swing p2p, wrist fore-aft p2p, pelvis bob / sway, pelvis yaw / roll, chest counter-yaw, stance-knee flexion, knee at
  touchdown, p99 knee angular speed, step length, cadence, pelvis jerk, head bob.
- **Sheets** (`scripts/run-sheet.ts`, front34 + side): `out/walk/sheet-before-<prompt>.png`,
  `out/walk/sheet-after*-<prompt>.png`.

## Baseline (what was wrong)

By eye on the sheets every walk was "fine" in still frames: stride, knee bend, heel strike, pelvis bob and trunk read as
walking, slow walks slump and shorten their stride. The faults are in motion:

1. **Feet slid at every walk start and stop.** The lively stance layer (`lively/layer.ts`) places the feet of a
   standing character (toe-out up to 14°, a foot 2-5 cm forward or out). Its gate fades out over the first 400 ms of a
   walk and back in over the last 400 ms, and the placement faded with it, while both feet were on the floor. The
   planted feet slid 5-8 cm (toe points up to 2 m/s for ~80 ms) at the start, and again at the stop. It was the
   largest slide in every one of the 30 clips: the worst 250 ms window held 8-27 cm of summed heel + toe drift
   (mean 18), against 1-6 cm in the walk's steady state. The stance knee bending past 14° in the first step also
   collapsed the placement (the gate's knee factor), so even the hand-off moment was abrupt.
2. Steady state: ~1-3 cm/s planted drift between the 40 ms gait keys (linear joint interpolation between keys whose
   ankles coincide), and a heel that lands still moving (the swing ease ends at 0.35 × mean speed).
3. **The pelvis dropped into every heel strike.** The trailing heel only started to rise at the other foot's heel
   strike (real gait: ~0.3 of a step earlier), so the trailing leg stayed straight and flat while the pelvis passed
   over it. The leg-reach limit then pulled the pelvis down 6 cm (twice the planned 3 cm bob), accelerating, and the
   strike stopped it in one key: a V-shaped jolt, p99 pelvis vertical acceleration 19 m/s² (up to 70 at a strike;
   real walking is ~5-10). The trailing knee straightened to ~5° at toe-off and then snapped to 45° in 80 ms (p99 knee
   speed 470°/s, 600 on brisk walks), instead of flexing to ~40° through push-off. Visible in the side view as a
   stiff, flat-footed back leg at every double support.
4. Arm swing (checked, not changed): measured as oscillation about a one-cycle mean, the swing is 25-33° on normal
   walks and 15° on "walk sadly" (0.44 m/s), within a few degrees of the 110-walk real fit (1.4 + 36.8 × speed:
   33° / 18°). The earlier p2p measure (35-47°) included pose transitions. The opt-in speed-matched swing
   (`WALK_ARMS_SPEED`) moves these by only 1-3° (sad 15.7 → 14.8, below the fit), so it stays opt-in. Styled walk v2
   (`gaitStyle: 'gait'`) was not re-evaluated here; it stays opt-in.

## Change 1: foot hand-off inside walks (default)

The stance placement of each foot now changes only while that foot is in the air: it keeps the placement until its
first swing, loses it during that swing, and gets it back during its last swing (a foot with one swing goes straight
from the start value to the end value). The hips' weight shift still fades with the gate.

- `planGait` returns `swings` (toe-off → landing per move); `compileClip` passes the absolute swing windows to
  `scheduleLively`; the spec gets `stance.handoff` (per-gait-window, per-foot tracks, `footHandoff` in
  `lively/spec.ts`); `applyStance` scales each foot's placement by its track inside those windows, and the IK keeps
  that leg while its track is on.
- Off switch for A/B: `HUMANOID_FOOT_HANDOFF=0` (`LIVELY_FOOT_HANDOFF` in `compile.ts`). A clip without
  `stance.handoff` samples exactly as before.
- Test: `tests/humanoid/walk-handoff.test.ts` (track shape; planted drift over a 4-step walk 27 cm with the hand-off
  vs 55 cm without).

| prompt (6 seeds) | drift cm per m walked | slide p95 cm/s | slide mean cm/s | worst 250 ms window cm | stance knee ° | p99 knee speed °/s |
|---|---|---|---|---|---|---|
| walk forward | 12.3 → 8.7 | 19.5 → 13.7 | 4.9 → 3.6 | 13.5 → 5.0 | 17.3 → 18.5 | 514 → 502 |
| walk forward confidently | 13.0 → 9.5 | 25.0 → 16.9 | 5.8 → 4.2 | 16.5 → 6.3 | 17.2 → 18.3 | 601 → 596 |
| walk sadly | 12.1 → 11.8 | 8.2 → 7.6 | 2.4 → 2.3 | 18.5 → 6.4 | 17.5 → 18.2 | 259 → 271 |
| walk then wave | 12.3 → 9.5 | 17.3 → 12.8 | 4.4 → 3.4 | 17.9 → 7.1 | 17.3 → 18.2 | 505 → 497 |
| stroll across the room | 12.5 → 9.3 | 14.9 → 12.7 | 4.5 → 3.3 | 22.7 → 12.1 | 17.4 → 18.0 | 479 → 476 |

Guards: Tier 1 on the 30 walk clips 0 hard fails, 0 foot-sliding fails before and after; the planted-ankle max drift
(`structural-metrics`) 6.0 → 3.2 cm mean. `structural-regress.ts`: all 12 dance, 8 Gangnam and 6 acting clips
byte-identical; in eval20 only `bandai_walk_normal` and `bandai_walk_sad` change (walk_sad max drift 6.6 → 3.2 cm).
Quality scorecard identical (realism 0.533). The motionlib golden hashes of those two walks were updated.

## Change 2: push-off and pelvis height (default)

Forward walks only (`kind === 'walk'`; back / side steps and turns unchanged), in `planGait`:

- `GAIT_HEEL_RISE` = 0.2: the trailing heel starts to rise 0.2 of a step before the other foot's heel strike (was 0).
  0.35 looked slightly better but lifts both ankles more than 3 cm off the floor in single support, which fails the Tier 1
  `feet_grounded` check (`tests/humanoid/rootmotion.test.ts`); 0.2 passes.
- `GAIT_TOE_OFF` = 1.5: toe-off foot pitch 33° per 0.62 m stride, capped at 42° (was 22° / 28°; real feet leave the
  floor at ~50°).
- `GAIT_PELVIS_ACC` = 8 m/s²: the pelvis height is the lower envelope of parabolas under the raw (bob + leg-reach)
  height, so a reach limit that engages at heel strike lowers the pelvis smoothly ahead of it. Never higher than the raw
  height, so the legs always reach.
- `GAIT_BOB` = 1.5: the planned bob × 1.5. With the V-shaped drop gone the bob had fallen to 3.4 cm; × 1.5 gives
  4.4 cm, inside the real range (100STYLE Neutral 4.6 cm; real walking 4-5 cm).
- Env overrides for A/B: `HUMANOID_HEEL_RISE=0 HUMANOID_TOE_OFF=1 HUMANOID_PELVIS_ACC=0 HUMANOID_GAIT_BOB=1` is the
  old gait.
- Test: `tests/humanoid/walk-pushoff.test.ts`: the trailing ankle is up more than 2.5 cm and its knee bent more than 25°
  at every steady heel strike, and the vertical acceleration of the pelvis keys stays under 10 m/s². All three fail on
  the old gait (heel −0.7 cm, accel 17 m/s²).

Trailing knee over one double support (walk forward s801, 40 ms keys), from 120 ms before the other foot's strike to
the swing peak: before `14 12 11 10 10 10 10 10 10 5 26 44 56`, after `14 14 15 12 20 30 38 41 39 35 46 56 65`.

Same 30 decisions, before (saved clips) → after (both changes):

| prompt (6 seeds) | pelvis bob cm | head bob cm | p99 knee °/s | p95 pelvis jerk m/s³ | knee at contact ° | arm swing ° | slide p95 cm/s | drift cm/m |
|---|---|---|---|---|---|---|---|---|
| walk forward | 6.7 → 4.7 | 6.7 → 4.6 | 514 → 415 | 1998 → 1462 | 31.2 → 18.6 | 29.9 → 26.9 | 19.5 → 17.4 | 12.3 → 10.9 |
| walk forward confidently | 6.7 → 4.6 | 6.7 → 4.6 | 601 → 520 | 2133 → 1880 | 28.3 → 16.7 | 32.4 → 32.4 | 25.0 → 21.0 | 13.0 → 11.3 |
| walk sadly | 3.3 → 3.7 | 3.5 → 4.0 | 259 → 209 | 459 → 469 | 23.5 → 23.2 | 14.8 → 16.1 | 8.2 → 6.3 | 12.1 → 10.6 |
| walk then wave | 6.3 → 4.5 | 6.2 → 4.5 | 505 → 383 | 1738 → 1298 | 29.2 → 19.5 | 24.5 → 24.9 | 17.3 → 15.7 | 12.3 → 10.3 |
| stroll across the room | 6.5 → 4.5 | 6.4 → 4.5 | 479 → 386 | 1782 → 1269 | 28.9 → 18.3 | 25.5 → 24.1 | 14.9 → 14.7 | 12.5 → 10.7 |

p99 pelvis vertical acceleration (20 ms differences, walking frames): mean 19.0 → 9.2 m/s², worst clip 27.9 → 16.1.
Compared with change 1 alone, planted-foot slide p95 rises 12.7 → 15.0 cm/s: the toe now spends longer as the only
contact (heel-off) and its lift-off frames below 8 mm count as slide. The ankle-based max drift is 3.2 → 3.4 cm.

Guards: 0 hard fails and 0 foot-sliding fails on the 30 walk clips; full `vitest` passes (881), `tsc` clean.
`structural-regress.ts` (dances, Gangnam, acting, eval20): only `bandai_walk_normal` and `bandai_walk_sad` change.
Scorecard: realism 0.533 → 0.534, speed mean/peak ratio 0.76/0.90 → 0.77/0.93, onset spread 71 → 67 ms, Tier 1 and hard
fails unchanged. Golden hashes updated for the step_forward decisions only (motionlib: walk normal / sad; personality:
walk normal / sad in both sets, and `bandai_kick_normal`, which steps forward).

## By eye

Sheets: before `out/walk/sheet-before-<prompt>.png`, after `out/walk/sheet-after-<prompt>.png` (same decisions,
recompiled), close pairs `out/walk/cmp-old.png` / `out/walk/cmp-new.png`. In still frames all 30 clips read as fine both
before and after (0 off, 0 broken); the faults above are in motion and in the side view's double-support frames,
where the trailing foot was flat with a straight leg and now is on its toe with the knee bent.

## Not done

- Planted-foot micro-drift between the 40 ms gait keys (1-3 cm/s, joint angles interpolated between keys whose ankles
  coincide). A sample-time foot lock would remove it.
- Swing-foot landing speed (the ease ends at 0.35 × mean speed).
