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
3. Arm swing is 30-47° p2p on every walk, slow ones included: "walk sadly" (0.44 m/s) swings 22-47°, where the
   110-walk real fit (1.4 + 36.8 × speed) gives ~18°.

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
