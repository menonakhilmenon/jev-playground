# Effortful pushes and pulls

`src/humanoid/effort.ts`, staged from `compile.ts` (`effB` branch). `HUMANOID_EFFORT=0` gives the old behaviour.
Metrics: `scripts/effort-metrics.ts` (`--recompile <dir>` recompiles saved decisions). Tests: `tests/humanoid/effort.test.ts`.

## Root cause

There is no push / pull primitive. The router composes `lean_forward` (a trunk bend over upright legs) with
`point_forward` / `reach_forward` (straight static arms) and whatever legs it likes (`stand_wide`, `crouch`, a 90 cm
`lunge_left`). For pulls it picks `cross_chest`, `beckon`, `swing_back`, `hand_on_hip`. Nothing touches anything
and nothing changes over time: no stagger, no body line, no elbow work, no progress.

## What it does

A prompt-level kind from the words (`push` door / wall, `car` (lower, further lean), `rope`, `tug`, `drawer`), then
the run of beats from the brace to the last push / pull (a beat that lets go / steps back ends it). Per frame a small
parameter model is solved: feet (two-bone IK, back heel may lift), pelvis, trunk pitch split hips / spine / chest,
palms on a vertical plane (push) or on a rope / handle (pull), head looking at the hands.

- set: the back foot steps back (stagger ~50 cm push, 45 rope), the hands come up onto the door at chest / shoulder
  height (door 1.3 m, car 1.0, rope 1.0, drawer 0.74), elbows bent.
- drive: the pelvis is slid so the back-ankle -> head line leans 17 -> 24 deg (car 24 -> 31), the elbows extend, the
  back heel lifts, the door gives a little (the feet shuffle forward after each pulse, back foot first).
  Pulls lean back -10 -> -24 deg on bent knees, weight on the heels, the hands pulled in from the reach; tug of war
  steps back; a drawer bends at the hips to the handle and pulls it out toward the body.
- last beat: hold, then the back foot steps in and the arms come down.

Self-correct keeps the staged parts (`effortPart`, `direct/selfcorrect.ts`). A floor reach no longer takes
"reaches down to the drawer".

## Measured (6 seeds 2501-2506, fresh UI runs, medians)

| prompt | handY cm | lean deg | stagger cm | elbow pulse | slide cm |
|---|---|---|---|---|---|
| push a heavy door, before | 110 (100-146) | 11 (8-34, deep lunges) | 0-90 | none (0-1, <10 deg) | 39-105 |
| push a heavy door, after | 127 | 22 (p10 17, p90 24) | 47-52 | 1 pulse 49 -> 16 (33 deg) | 21-48 |
| push a stalled car, before | 108 (75-129) | 34 (90 cm lunges) | 90 | 0-1 | 98-324 |
| push a stalled car, after | 101 | 29 | 55 | 44 -> 16 (28 deg) | 27-31 |
| pull a rope, before | 106 | 0 (-14..+5) | 0 | static | 55-100 |
| pull a rope, after | 101 | -15 (p10 -21) | 45 | bend in 19 -> 35..55 | 12 |
| tug of war, before | 128 | -6 | 0 | static | 34-62 |
| tug of war, after | 101 | -15..-17 | 45 | 20 -> 55 | 11-27 |
| open a heavy drawer, before | 70-122 | -4..+12 | 0 | 0-1 | 2-58 |
| open a heavy drawer, after | 78 | ~0 (hips bent, knees bent) | 22 | elbows to 58-64 | 13-26 |

(lean = rear ankle -> head for a push, front ankle -> head for a pull; bend = how far the hips leave that line, ~6 cm.)

By eye (front + side sheets): before, door 0/6 fine (upright or a static deep lunge, arms low in 2); after door 6/6,
car 6/6, rope 6/6, tug 5/6 fine (s2506 lets go and folds the arms on a late beat), drawer 4/6 fine, 2/6 off (the
crouch to a low handle reads more like a squat than a pull).

Saved-run diff: of 1500 saved UI runs only 3 change (all "push a heavy door"); structural-regress identical.
