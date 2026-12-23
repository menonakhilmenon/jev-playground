# Sneaking

`src/humanoid/sneak.ts` (kind, beats, posture), the `sneak` option of `planGait` (`gait.ts`), wired in `compile.ts`
(`snk`, `snkMove`); `HUMANOID_SNEAK=0` gives the old behaviour. Metrics: `scripts/effort-metrics.ts` (sneak rows).
Tests: `tests/humanoid/sneak.test.ts`.

## Root cause

The styled walk is opt-in: the router picks `cross_chest` / swing / shrug / `point_side` arms and a plain heel-strike
gait with 0.45-0.9 m of ankle travel per step; set-up beats stand upright (pelvis drop 1-2 cm). Per prompt:
- sneak quietly: a hunched normal walk (toe-first 0/6, hands up 0/6).
- tiptoe across the room: `tiptoe` legs are not gait legs, so a `step_forward` beat glided the root with no steps
  (5/6 no steps, slide 48-88 cm).
- creep up on someone: a `crouch` / custom pick on a stepping beat glides (crouch legs not gait legs), the script
  puts "creeps forward" on a stay beat and its steps on "pauses and listens"; a custom turn before the walk blocks it.
- sneak past a sleeping dog: as sneak quietly; s2506 has no walking beat.

## What it does

Every beat of a sneak prompt until one that straightens up / walks away normally (or beats whose own words sneak):
- posture: trunk forward 14 deg (tiptoe 8), head forward and down a little, knees bent so the pelvis is ~12 cm lower
  (tiptoe ~6 cm, on the balls of the feet), elbows bent with the hands up in front of the chest, palms down (a hand
  action like "finger to the lips" keeps its arms); the lively gaze scans.
- steps: slow (1000 ms per step, tiptoe 760) and short (0.4 m stride), the toe / ball touches down first (strike pitch
  14 / 30 deg, slow roll-in), a high soft lift (14 cm), no arm swing, small bob; the crouch is held through the walk.
- a stepping-word beat steps, a stopping-word beat stays; a crouch / custom pick on a stepping beat walks in the crouch;
  going into / out of the crouch on the spot is staged on planted feet.

## Measured (6 seeds 2501-2506 each, fresh UI runs on the final engine)

| prompt | pelvis drop cm | toe-first | hands up cm | lift cm | cad /min | beats ok |
|---|---|---|---|---|---|---|
| sneak quietly, before | 1-2 | 0 | -2..17 | 15 | 50-65 | 0/6 |
| sneak quietly, after | 12.5-13.6 | 0.83 | 20-26 | 17 | 41-45 | 6/6 |
| tiptoe, before | -9..2 (5/6 no steps) | - | -3 | 0-2 | 0 | 0/6 |
| tiptoe, after | 6.1-6.3 | 0.83-1 | 23-27 | 16 | 61-67 | 6/6 |
| creep up, before | -2..2 | 0-1 | -4..5 | 0-15 | 0-87 | 0/6 |
| creep up, after | 12.5-13.5 | 0.56-1 | 20-24 | 15-17 | 42-51 | 6/6 |
| sleeping dog, before | 0.2-2.5 | 0-0.8 | -3..20 | 1-14 | 32-67 | 0/6 |
| sleeping dog, after | 11.8-13.4 | 0-1 | 19-23 | 8-17 | 33-59 | 6/6 (2 with 1 of 2 beats) |

(drop = standing pelvis height minus the walk's; toe-first = share of landings where the toe touches before the heel;
hands up = wrists above the standing wrist height.)

By eye (front + side): before, all 24 are an upright or hunched normal walk or a glide. After: sneak quietly 6/6
fine, tiptoe 6/6, creep 5/6 (s2504: the decision turns round first, then creeps; fine but reads as a turn and a
creep), sleeping dog 4/6 fine, 2/6 off (s2501 / s2506: the decision side-steps / turns past the dog, so it creeps
sideways). creep s2502 (a custom turn before the walk) was standing still after the first fix; recompiled now walks.

Saved-run diff: of 1500 saved UI runs only 6 change (all "sneak quietly"); structural-regress identical.
