# Stepping turns and kneels

Measured with `scripts/turnkneel-metrics.ts` on UI-path runs, seeds 2201-2206 (`out/turnkneel/`, gitignored). Each
prompt was measured on the saved decisions, recompiled with each engine. Sheets are in `out/turnkneel/*.png`.

## Stepping turns (step-pivot)

### Root cause

- **Too many steps.** `gait.ts` turned at most 45 deg per stepping move (`TURN_DEG_PER_STEP`). A 180 was therefore 4 moves plus a
  closing step, at about 70 deg/s. Each swing foot moved and turned from the moment it left the floor, with a 6 cm
  lift, so it skimmed the floor for the first and last part of every step.
- **The lively stance moved planted feet.** The lively stance offsets each planted foot (dx, dz, turn-out yaw) in the
  frame of the *root*. The root rotates during a turn, so a planted foot carrying an offset was circled round the
  floor: up to 7 cm for a `stand_wide` / `hip_out` stance.
- **Look and twist picks were held.** The router often picks `look_left` + `twist_left` (or a custom "lead the
  turn" / "rotate the torso" pose) for "turns left". These were held after the turn, so the figure ended twisted and
  looking over its shoulder.
- **Half a turn read as a spin.** "turns all the way around to face away" matched the spin words. It was staged as
  half a spin on one toe, at about 440 deg/s.

### What changed

`HUMANOID_TURN=0` gives the old behaviour.

**In `gait.ts`:**
- A stepping move turns up to 90 deg. A 180 is 2 moves plus the closing step, and a 90 is 1 plus the closing step.
- The inside foot opens toward the new heading first.
- While a foot is in the air, the stance foot pivots on its toe toward the new heading: heel up 9 deg, at most 35 deg
  and at most half the swing foot's turn. This keeps the hips inside their +-40 deg rotation range.
- The weight goes over the stance forefoot, at most 9.5 cm.
- The swing foot lifts first (8 cm). It only moves and turns while it is clear of the floor, and it sets down
  vertically.
- The pelvis heading follows the feet's mean heading, a little toward the foot that just landed. It holds while the
  next foot clears the floor.
- The chest leads the pelvis by 70 ms and the head by 170 ms.
- Steps take 1.15x the old turn step.

**In the lively stance (`lively/spec.ts`, `layer.ts`):**
- Inside a turn window, a foot's placement is offset in the frame of the heading it is planted under.
- A foot that pivots before its first swing loses its placement during the pivot.
- In `compile.ts`, `holdTurnPivots` moves the root against the drift of the visible pivot toe. Only that foot is on
  the floor at that moment.

**Picks and spin detection (`compile.ts`, `spin.ts`):**
- On a turn beat, a look or twist toward the turn, or a custom lead / rotate pose, plays as neutral / upright. It is
  kept when the words ask for a look or a twist.
- A half turn without a spin verb (spin, twirl, pirouette, whirl) is a stepping turn.

### Results

Medians over 6 runs (walk-and-turn: 5; one run's plan has no turn). The decisions are the same before and after.

| prompt | steps | 5-95 % ms | peak deg/s | planted slide cm, med (max) | head lead ms | by eye |
| --- | --- | --- | --- | --- | --- | --- |
| turn around | 4 -> 3 | 2800 -> 1900 | 69 -> 194 | 7.8 (10.1) -> 0.5 (0.7) | 760 -> 520 | fine 6/6 |
| turn to your left | 3 -> 2 | 1120 -> 860 | 103 -> 218 | 4.5 (5.7) -> 0.7 (0.7) | 520 -> 200 | fine 6/6 |
| turn and walk away | 4 -> 3 | 2820 -> 1900 | 68 -> 189 | 7.5 (8.6) -> 0.5 (1.0) | 880 -> 540 | fine 6/6 |
| look behind you then turn around | 4 -> 3 (2 were 1-step half spins at 385-443 deg/s) | 1940 -> 1920 | 99 -> 274 | 7.0 (10.1) -> 0.6 (0.8) | 900 -> 1380 | fine 6/6 |
| walk forward, turn around, walk back | 5 -> 3 | 1820 -> 1220 | 105 -> 291 | 7.0 (7.7) -> 0.5 (0.7) | 380 -> 340 | fine 5/5 |

- **Slide** is the largest drift of a heel or toe while it stays within 3 cm of the floor, from 300 ms before the turn
  to 300 ms after it.
- **Head lead** is how much earlier the head passes half the turn than the pelvis does.
  - The lively gaze turns the head toward the action about 35 deg before the feet move. That is most of the lead
    beyond the 170 ms the gait adds.
  - In "look behind you" the head is already turned from the look beat, so the lead there is long.
- **End stance:** the feet end 19-21 deg apart in yaw, which is the lively stance's turn-out, the same as before. The
  stagger is 2-6 cm.
- **Sheet pair:** `out/turnkneel/base_turn_s2203.png` -> `out/turnkneel/v1_turn_s2203.png` (front / side / top / feet).

### Side effects

- I recompiled 1500 saved UI runs (797 prompts) with the old and the new engine. 58 clips change, and every one
  contains a turn beat:
  - hear a noise and turn to look
  - turn around
  - salute then turn around
  - turn to your left
  - turn around and face me again
  - point at the door behind you
  - point at something (turn_right 45)
  - kick then walk away (turn 180)
- Walks, dances, spins, reaches and sits are byte-identical.
- `structural-regress` output is identical.
- No golden hashes changed.

## Kneels (half-kneel step)

### Root cause

- A kneel the router picks as `legs: kneel_left` / `kneel_right` was a joint-space blend: from stand, through
  `crouch`, into the kneel pose. It ran with a fixed root and no leg IK.
- The kneel pose's back foot is about 60 cm behind the front one. The blend slid that foot back along the floor,
  70-75 cm in all 24 runs, and slid it forward again on the rise.
- Through the descent the CoM sat 4-6 cm outside the feet and knee.
- Floor reaches (commit 2d0be5a) already staged their kneel properly, but only for reach words.

### What changed

`HUMANOID_KNEEL=0` gives the old behaviour.

**The pose (`floorreach.ts` `solveKneelStance`):**
- Solves the half-kneel on planted feet: the kneeling foot steps back onto its tucked toes, its knee rests on the floor
  (7 cm), and the front shin is near vertical.
- The pelvis is searched over the step length, the CoM aim and the drop.
- The beat's own upper-body picks are kept.

**The descent (`compile.ts`, a `stay` beat into kneel legs from standing legs):**
- It is staged with `plantedMove` (at least 1250 ms).
- The pelvis moves over the front foot (90 % of the way sideways) before the back foot leaves the floor.
- The back foot lifts its toe first (7 cm arc) and only travels while clear of the floor. It comes down onto its spot
  from above.
- With both feet down and the knee not yet on the floor, the pelvis stays over the front heel / back toes diagonal
  until the knee lands.

**Holding and rising:**
- A following beat with the same kneel legs holds the kneel.
- A rise to standing legs:
  - comes up over the front foot first;
  - steps the back foot forward (lifted) to where it stood;
  - recentres the pelvis.
- A retrieved stand-up take is not used for that rise; it slid the kneeling foot about 60 cm.

### Results

Same decisions, recompiled; medians over 6 runs.

| prompt | back-foot slide cm, descent (max) | rise | CoM margin cm, descent (worst) | rise | pelvis-down to knee-down ms | knee-up to standing ms | by eye |
| --- | --- | --- | --- | --- | --- | --- | --- |
| kneel down | 73.3 (75.1) -> 0.6 (0.7) | - | -4.8 (-29.7) -> +3.0 (+2.9) | - | 1000 -> 620 | - | fine 6/6 |
| kneel on one knee | 70.5 (74.5) -> 0.6 (0.7) | - | -4.9 (-29.7) -> +3.0 (+2.9) | - | 1000 -> 600 | - | fine 6/6 |
| propose on one knee | 73.0 (74.4) -> 0.5 (0.6) | - | -4.4 (-34.5) -> +2.9 (+2.3) | - | 1080 -> 600 | - | fine 6/6 |
| kneel then stand up | 70.7 (74.4) -> 0.5 (0.6) | 75.3 -> 0.2 | -5.0 (-30.1) -> +2.9 (+1.9) | -4.8 -> +2.5 | 880 -> 620 | 760 -> 420 | fine 6/6 |

- The CoM margin counts 8 cm wide footprints and a knee on the floor.
- "pelvis-down to knee-down" starts when the pelvis is 3 cm below standing. The whole move, step back included, is
  about 1250 ms.
- **Before, by eye:** the back foot visibly skated about 70 cm in every run.
- **Sheet pair:** `out/turnkneel/base_kneelup_s2203.png` -> `out/turnkneel/k1_kneelup_s2203.png` (front / side / feet).

### Side effects

- Of the 1500 saved UI runs, only 7 have a kneel pick: floor reaches and throws, which keep their own staging. None of
  the 1500 clips changes.
- `structural-regress` output is identical.
- No golden hashes changed.

## Fresh UI batch, final engine (`out/turnkneel/fresh`, seeds 2201-2206)

| prompt | steps | peak deg/s | planted slide cm, med (max) | by eye |
| --- | --- | --- | --- | --- |
| turn around | 3 | 193 | 0.4 (0.6) | fine 6/6 |
| turn to your left | 2 | 220 | 0.7 (0.7) | fine 6/6 |
| turn and walk away | 3 | 275 | 0.7 (0.8) | fine 5/6 (s2203: the plan has no turn) |
| look behind you then turn around | 3 | 188 | 0.7 (0.8) | fine 5/6 -> 6/6 (s2206: see below) |
| walk forward, turn around, walk back | 3 | 289 | 0.7 (0.9) | fine 5/6 (s2206: the plan has no turn) |

| prompt | back-foot slide cm (max) | CoM margin cm, worst | knee-up to standing ms | by eye |
| --- | --- | --- | --- | --- |
| kneel down | 0.5 (0.6) | +1.8 | - | fine 6/6 |
| kneel on one knee | 0.5 (0.6) | +1.8 | - | fine 6/6 |
| propose on one knee | 0.3 (0.4) | +1.8 | - | fine 6/6 |
| kneel then stand up | 0.3 (0.5), rise 0.2 | +1.2 | 420 | fine 6/6 |

### Fix from this batch: "face behind"

In "look behind you then turn around" s2206, the plan worded the turn as "turns all the way around to face behind".
That was not read as half a turn, so the beat became a full 360 spin on one toe that ended facing the front.

- `HALF_RE` in `spin.ts` now also reads these as half a turn:
  - face / facing behind
  - backward(s)
  - the other way
  - the opposite way / direction
- Recompiled, the run steps round 180 in 3 steps, with 0.4 cm of slide.
- No change to the 1500 saved UI runs.
