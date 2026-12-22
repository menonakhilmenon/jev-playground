# Pointing

This page covers how Motion Arbiter shows "point at …", what was wrong with it, and what changed.

## Method

The test set is five prompts run through the UI path (`scripts/structural-runs.ts`, seeds 701–706, `--pool 3`):

- "point at something"
- "point to the left"
- "point to the right"
- "point up at the sky"
- "point at the door behind you"

Each run was judged by eye on the front-3/4 and side contact sheets (`scripts/run-sheet.ts`). The arm and head directions were also measured: azimuth from forward, with + meaning the character's left, and elevation.

A good point has these qualities:

- the arm is extended at shoulder height, or toward the named direction;
- the direction matches the prompt (left means the character's left);
- the head follows the arm;
- there is a brief hold.

Camera note: the sheet's `front34` view looks from the character's **right**-front (-35°). The UI's `three_quarter` view looks from the **left**-front. In `front34`, a right-arm forward point foreshortens into what looks like a "hand across the chest". The side view shows the true direction.

## Before / after (fine / off / broken, 6 seeds each)

| prompt | before (b9e8d1c) | after |
|---|---|---|
| point at something | 5 / 1 / 0 | 6 / 0 / 0 |
| point to the left | 5 / 1 / 0 | 6 / 0 / 0 |
| point to the right | 3 / 3 / 0 | 5 / 1 / 0 |
| point up at the sky | 6 / 0 / 0 | 6 / 0 / 0 |
| point at the door behind you | 2 / 2 / 2 | 4 / 2 / 0 |
| **total** | **21 / 7 / 2** | **27 / 3 / 0** |

Measured after the change:

- Side points: arm 77–100° out, head turned 46–65° the same way.
- Back points: arm 150–158°, head turned toward the arm's side.
- Forward points: within ±15° (only one is turned ~40° by a twist), at 7–16° elevation.

Before the change, the right-side points measured about -123°, which is behind the shoulder line. Two of the "door" runs were a cross-chest pose.

## Root causes

1. **No side-point pose.** The router could only pick `arm_out_side`. That pose sits at about 90° in the chest frame, and the router pairs it with a twist toward the target. The twist adds about 35°, so the arm ended up behind the shoulders ("reaching back").
2. **No behind-you pose.** For "the door behind you" the router fell back to `point_forward` or `cross_chest`.
3. **Gaze looked at the hand, not along the arm.** `action_direction` aimed the head at the wrist, with pitch clamped to [-12, 15] and down-weighted. The character looked down at its own hand, and for "point up" the aimed gaze fought `look_up`.
4. **Lean tipped the arm.** Arm poses are authored in the chest frame. A `lean_forward` (about 24°) or a bow pointed a shoulder-height point at the floor.
5. **Incoherent picks and self-correct.** Sometimes the router twisted one way and pointed with the other arm. Self-correct could also replace a point with a custom pose, which drops all of the above fixes.
6. **`point_forward` aimed about 3° across the midline.** This was investigated and then left unchanged, because changing it moves every macarena-style "arms out front" clip. Leveling (fix 4) removed most of the across-the-chest look.

## What changed

- **`src/humanoid/aim.ts` (new)**
  - `levelAimedArms` runs at compile time, after lively. For the aimed poses, it cancels the torso's pitch and roll on the arm:
    - `point_forward` keeps the torso's yaw, because a twist is what aims an unnamed point.
    - `point_side` and `point_back` are anchored to the body (root frame), so a twist toward the target no longer stacks on top.
  - `coherentAim` runs at the start of compile:
    - A single `arm_out_side` with a twisted torso and the other arm resting becomes `point_side`.
    - A side or back point on the far side from the turn (spine plus head) switches to the near arm. `active`, `intensity` and `hand` move with it.
- **`poses.ts`**
  - New `point_side`, about 82° out and 7° up, described as "… pointing left / right".
  - New `point_back`, about 151° out, described as "arm swung behind the body … pointing backward (behind you)".
  - Both poses are feasible under `projectFeasible`. They were added to the lists in `ease.ts`, `judge/degrade.ts`, `direct/tree-assoc.ts` and `direct/canonical-poses.ts`, and to the UI mock.
- **`lively/spec.ts`**
  - For an extended arm, `action_direction` and `object` gaze now aim at a point 4 m along the arm.
  - The pitch range becomes [-30, 15] and pitch gets the full weight.
  - Yaw fades out for steep aims, so "point up" looks up rather than sideways.
  - Non-extended gestures (beckon, `active_hand`) are unchanged.
- **`engine-bound.ts`**: aimed arm picks get the `'aimed'` binding, so self-correct customs can no longer replace them. Cycles are still allowed.

## Checks

- `tsc --noEmit` is clean.
- `vitest`: 875 of 875 tests pass, including the new `tests/humanoid/point.test.ts`. Two tests were updated, and both updates are intended:
  - `engine-bound.test` now expects the new `'aimed'` binding.
  - The `selfcorrect.test` custom-escalation case now uses `reach_forward` as its free pose.
- The goldens change only for `bandai_guide_normal`, the one pointing clip.
- `structural-regress`: no clip differs and the guard log is identical.
- Offline scorecard: realism 0.533 before and after.
- Regression sheet (wave, clap, salute and shrug at seeds 701–702) looks unchanged.

## Still open

- **Router variance.** Sometimes the router answers a direction with the wrong pose:
  - "door behind you" → `arm_out_side` + `look_left`, which becomes a side point, not a back point;
  - "point to the right" → `point_forward` + twist, which gives a 40° diagonal.
- **Back points turn the head only about 60°.** The head clamp is ±40° on top of the twist, so the eyes don't reach the target.
- **"Point up" uses `raise_overhead`.** There is no dedicated upward point with an index finger, though it reads fine.
- **Wave self-correct repicks.** In an 8-seed wave check, self-correct repicked 2 runs to `salute` and `point_side`. The repicks were driven by a bad "arm pointing out to the side" target in the wave reference. The baseline makes the same repick attempts (base s703 and s705) and happened to reject them. The fix belongs in the self-correct target, not in pointing.
