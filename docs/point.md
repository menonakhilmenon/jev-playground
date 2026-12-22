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

## Routing pass: self-correct re-picks aimed points

UI-path runs (`structural-runs.ts`, seeds 1601–1618, `--pool 4–5`), judged by eye on the middle of the extended-arm
hold (front + side), with the arm azimuth measured from the sampled clip (+ = character's left).

### Root cause

The router was not the problem: over 72 baseline runs it picked `point_back` for every "behind" prompt and
`point_side` (or `arm_out_side`, which `coherentAim` turns into `point_side`) for every side prompt. The bad points
came from **self-correct**. The still-frame verifier misreads aimed points (it described a `point_back` as "arm
hanging down at the side"). The `'aimed'` binding only kept customs out; self-correct could still re-pick within the
aimed kind:

- `point_back` → `point_side`: "point behind you" s1611 pointed sideways (az −87°). This is the "door behind you
  points sideways" case; on seeds 701–706 it went to `arm_out_side` with the older binding.
- `point_side` → `point_forward`: on top of the twist this gives the ~25–47° diagonal. Seen on "point to the right"
  s1605 (accepted, then re-picked back) and s1615, and "point to your left" s1613, s1615, s1617.

Out of 18 runs per prompt, 0–4 were accepted per prompt, plus attempts on 6 more runs that the score happened to
reject.

### Changes

- `direct/rules.ts`: the point rule names the direction. "behind" / "backward" / "point back" / "over … shoulder"
  give `point_back`; "to the left / right / side" (including "to the character's left"), "leftward", "sideways" or
  "points left" give `point_side`; anything else gives `point_forward`.
- `direct/selfcorrect.ts` `namedPick` (generalises the shrug commit's `namedShrug`): a library `shrug` /
  `point_forward` / `point_side` / `point_back` that the rules pick from the beat's phrase and script action is
  treated like a card-staged part, so self-correct offers only script or keep. A point counts on either arm, because
  `coherentAim` moves a side or back point to the arm on the turn side. A point the words do not name (a
  `point_forward` for "to the right") can still be re-picked.

### Before / after (fine / off / broken, 18 seeds each, fresh runs)

| prompt | before (HEAD f16cf33) | after |
|---|---|---|
| point at the door behind you | 18 / 0 / 0 | 18 / 0 / 0 |
| point behind you | 17 / 1 / 0 (s1611 sideways) | 18 / 0 / 0 |
| point to the right | 17 / 1 / 0 (s1615 diagonal) | 18 / 0 / 0 |
| point to your left | 15 / 3 / 0 (s1613, s1615, s1617 diagonal) | 18 / 0 / 0 |

On seeds 1601–1606 alone, both sets were 6/6 fine for each prompt. That is why this pass used 18 seeds.

Measured after the change: back points at −138 to −159° (or +150 to +153° on the left arm), side points at 68–95°.
Aimed re-picks accepted: 6 before, 0 after.

The sheets are in `out/routing/`. `point-pair-before.png` / `point-pair-after.png` show the same seeds (behind
s1611, right s1615, left s1613 / s1615 / s1617). `baseext-*-peak.png` and `final2-*-peak.png` show all 18 seeds of
each prompt.

### Checks

- `tsc` is clean, and `vitest` passes 922 of 922. New tests in `tests/humanoid/point.test.ts` fail on the old code.
- No golden changes. `structural-regress` is identical to the shrug commit.
- Side effects: "wave hello", "salute" and "facepalm" were run at seeds 1601–1606 with both fixes and show the same
  picks and repick patterns as the baseline. In one wave run (s1602), self-correct re-picked `wave` → `scratch_head`.
  Both are oscillation-bound, so the re-pick is allowed. The baseline tried the same re-pick (s1605). This was not
  caused by this change.

### Still open

- `arm_out_side` on an **untwisted** torso ("point to your left" s1607: upright + `arm_out_side`) is still customised
  by self-correct. It measures fine (94°), but the arm is no longer an aimed pose.
