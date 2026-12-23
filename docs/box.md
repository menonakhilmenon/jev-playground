# Boxing (box.ts)

"box like a boxer", "throw a punch", "jab jab cross", "shadowbox", "punch the air angrily" and "an uppercut" are staged
by `src/humanoid/box.ts`. `HUMANOID_BOX=0` gives the old behaviour.

## Why it broke (audit 1223d; UI-path runs seeds 3501-3506, `out/box/before`)

- **No guard or punch in the library.** The router built boxing from what there was:
  - the "guard" was `cross_chest` (the forearms folded across the chest) or `cover_face`;
  - the punches were `point_forward` (a straight arm pointing), `fist_pump` (uppercuts), with `swing_back` wind-ups;
  - the legs were `stand_wide`, `crouch` or a squat (s3401's deep squat), never a staggered stance;
  - the spine alternated `twist_left` / `twist_right` regardless of the hand.
- **The beat's move time set the punch speed.** A point took 300-600 ms (`ext` below), with no snap and no return.
  "throw a punch" swung a straight arm from `swing_back` to `point_forward`: no reach change at all (0 excursions).
- **Real-motion arm takes and self-correct customs.** Retrieved "punch" mocap played on the arms of some beats (s3403's
  arm thrown overhead), and self-correct added custom "thrust the bent arm" poses.
- The LLM script often names the wrong hand ("throws a quick right jab").

## What it does

- **Run.** It starts at the first on-feet beat whose words box (a stance, a guard, a punch, a wind-up). It takes in the
  following beats. A beat that drops the fists or relaxes ends it (`drop`), and so does one that kicks, walks, jumps,
  dances or sits. A box you carry, kickboxing, "punch in" and "punch the air in triumph" (a fist pump) are not staged.
  Dances and move cards are never staged here.
- **Stance** (orthodox; `southpaw` mirrors it). The left foot is ~40 cm forward of the right and the feet are ~25 cm
  apart. The rear heel is up and the knees are soft (22 deg). The trunk is bladed ~30 deg, the chin is tucked and the
  head faces the target. Both fists are up by the cheeks with the elbows in. A light bounce on the balls of the feet
  runs at ~2 Hz, quieter during power punches. The character steps into the stance (the lead foot, then the rear foot)
  and steps back out if the run doesn't end the clip.
- **Punches** (`MOVE`, minimum-jerk out and back).
  - jab: 130 ms out, 140 back;
  - cross: 150 / 170, the hips and trunk turn ~45 deg and the rear foot pivots on its ball;
  - hook: an 80 ms load, then the bent arm (elbow ~90 deg, up at shoulder height) swings across at chin height with the
    trunk, and the lead foot pivots;
  - uppercut: a 150 ms dip (knees down 9 cm, fist to the belly), then the fist drives up in front of the chin, palm to
    the face.
  - Straights run in a line to the target's chin and turn palm-down at full extension. The punching shoulder lifts
    3 cm to the chin. The other fist stays at the guard, and every punch returns to the guard.
- **Program.**
  - The prompt's punches play exactly: "jab jab cross"; "an uppercut" (the rear hand); "throw a punch" (one cross);
    "three punches" (jab, cross, jab).
  - Otherwise ("box like a boxer", "shadowbox") combos fill 5.8-7.2 s: a jab or a double jab, then jab-cross or
    jab-jab-cross, then a hook combo, an uppercut combo, and more. There is sometimes a slip or a duck between combos.
  - Angry: flurries of hard alternating straights. The stance is squarer and hunched (the shoulders up 3 cm), the
    punches are aimed a little up, the trunk turn is 1.25x, and there is no bounce.
- **Self-correct.** `boxPart` protects every part of a run beat. Real-motion takes don't play inside the run.

## Measured (`scripts/box-metrics.ts`, 10 ms samples; ranges over the 6 seeds)

What each column means:
- `punches`: fist excursions, meaning the shoulder→fist distance rises ≥ 12 cm and the fist moves ≥ 1.5 m/s. A hook
  changes this distance by < 12 cm, so hooks are not counted.
- `ext`: the 10→90% rise time. The full extension is 130-150 ms.
- `vPk`: the peak fist speed.
- `reach`: the shoulder→fist distance at the peak divided by arm length.
- `guardY`: fist height above the head joint between punches. The head joint is ~5 cm above the chin.
- `stag`: the feet's fore-aft stagger.
- `rot`: the range of the shoulder line's yaw.
- `bHz`: bounces per second.
- `back`: the share of punches back at the guard within 450 ms.

| prompt | punches | ext ms | vPk m/s | reach | guardY cm | stag cm | rot deg | bHz | back | by eye |
|---|---|---|---|---|---|---|---|---|---|---|
| box like a boxer | 5-10 (+ hooks) | 70-90 | 6.2-6.3 | 0.95 | -11 to -9 | 39 | 75-79 | 1.5-1.9 | 1.0 | 6/6 fine |
| throw a punch | 1 (6/6) | 80-90 | 5.3-5.4 | 0.95 | -10 to -9 | 39 | 45 | 1.0 | 1.0 | 6/6 fine |
| jab jab cross | 3 (6/6) | 70-80 | 6.2-6.3 | 0.95 | -10 to -9 | 39 | 60 | 0.8-1.4 | 1.0 | 6/6 fine |
| shadowbox | 6-9 (+ hooks) | 70-90 | 6.0-6.3 | 0.95 | -11 to -8 | 39 | 75-78 | 1.5-1.9 | 0.83-1.0 | 6/6 fine |
| punch the air angrily | 5-7 | 80 | 6.2-6.4 | 0.95 | -18 to -16 | 39 | 76 | 0 | 1.0 | 6/6 fine |
| an uppercut | 1 (6/6) | 170-180 | 6.9 | 0.71 | -11 to -8 | 39 | 40 | 1.2 | 1.0 | 6/6 fine |

Fresh UI-path runs on the final engine are in `out/box/fresh`.

- **Before** (`out/box/before`, same seeds).
  - Counts: 0-3 fast excursions per run. "throw a punch" had 0/6 (a straight-arm swing). "jab jab cross" had 0-2,
    not 3. "an uppercut" had 0-1.
  - Extensions took 200-550 ms.
  - The fists were 30-68 cm below the head joint between punches.
  - Stagger 0-17 cm, except one `step_left_forward` pick at 52.
  - No bounce rhythm.
  - Trunk twists of 40-120 deg came from alternating twist picks, not from the punches.
  - By eye 0/36 read as boxing.
- **Sheets.** `out/box/sheet-before-*.png` and `out/box/sheet-fresh-*.png`. The before/after pair is
  `out/box/pair-box_like_a_boxer_s3501.png`.
- **Not done.**
  - No footwork travel: the shuffle is in place, and a step root in a boxing beat is staged on the spot.
  - No parries or blocks.
  - No fingers in the rig: the fist is the hand block.
  - The hook is not in the `punches` count.
