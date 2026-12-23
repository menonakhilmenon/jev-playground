# Spins (src/humanoid/spin.ts)

"spin around", "spin around twice", "twirl happily" and "do a pirouette" now turn the full amount the words ask for
(360 deg per revolution). The turn happens on the toe of one foot, with the arms pulled in and the head spotting.
HUMANOID_SPIN=0 gives the old behaviour.

## Root cause

- A turn was a `turn_left` / `turn_right` root with a 45 / 90 / 180 deg answer. Nothing could ask for 360, so plans
  split one spin over 2-4 beats ("spins halfway around", "completes the spin", "completes the first full turn"), each
  with its own amount and direction. A turn right followed by a turn left undid itself. "Spin around twice" came out
  anywhere from 180 to 720.
- A turn on legs the gait does not step (tiptoe, the pirouette card's poses) went through `applyRootMove`, which
  turns a fixed 90 deg whatever the answer. The audit's s1702 picked tiptoe and turned 180 -> 90.
- The pirouette is a dance card, so it was compiled on the dance grid, which never changes the root yaw: it turned 0.
- The ±180 wrap was not a problem: root yaw is never wrapped, and the sampler interpolates it linearly.

## Detection (spinBeatsOf)

- A prompt or beat names a spin: spin, twirl, pirouette, whirl, full turn, 360, all the way around, in a circle.
  "Twirls her hair" and "spins the wheel" do not count.
- A run of turning beats is a chain. Its first beat that actually turns is the spin beat. "Winds up for a spin" and
  "gets ready to twirl" only prepare, so they are not. The spin beat does the whole turn. The chain's other beats
  keep their poses but drop their turn roots.
- Revolutions: the prompt's count ("twice", "three times"), else the chain's, else 1.
- Direction: the words (right, clockwise), else the spin beat's root, else left.
- Pivot foot: the words ("on the left forefoot", including the beat just before the chain), else the foot already
  standing, else the foot on the turn side.
- A turn card (pirouette) does not go on the dance grid.
- Self-correct keeps the parts the spin drives (`spinPart`).
- Plain turns ("turn around", "turn to your left", "turn back to face me") are not spins and are unchanged: they are
  stepping turns (gait.ts).

## Staging (planSpin)

1. Prep, about 300 ms: the weight goes 60% of the way onto the pivot foot, with a 3.5 cm plié. The trunk
   counter-twists away from the turn (spine and chest 7 + 10 deg), and the arms open a little for a casual spin.
2. Push-off, 170 ms: the pivot heel rises (24 deg; 34 for a pirouette) and the pelvis moves over the pivot toe. The
   free foot leaves the floor: a small tuck behind for a spin or twirl, retiré beside the knee for a pirouette.
3. The turn, 0.72 s per revolution for a pirouette, 0.85 for a spin and 0.95 for a twirl. Snappy x0.82, slow x1.3;
   later revolutions take x0.9.
   - The body accelerates over the first 18% and slows over the last 25%.
   - It turns about the pivot toe: the base is placed so the toe never moves.
   - The arms come in to the chest: first position for a pirouette, partly in for a twirl.
   - The head spots. It holds the front while the body turns (up to 75-85 deg of neck and head yaw), then whips
     round ahead of the shoulders: 360 deg while the body turns 360 - 2 x lag, so its peak speed is about 2.5x the
     body's. It is back on the front at each whole turn.
4. Landing, about 360 ms: the free foot goes over its spot, then down, and touches with no horizontal speed. The
   pivot heel lowers about the toe, and the knees absorb 2.5 cm into the beat's own stance and upper body. A beat
   whose own legs stand on one foot (the card's retiré) ends on the toe instead, and the next beat lands.

How compile fits it in:
- Spin frames are dense `gait` keys.
- The upper body plays raw: no overlap lag on the spotting head.
- The legs and root keep the layers. The lively stance hands the free foot's placement off during its swing.
- `holdSpinPivot` corrects for the lively stance. That layer places each foot at an offset in the body frame (a
  staggered or turned-out foot, up to 8 cm), and the offset turns with the body. Without a fix it would circle the
  visible toe around the floor. The fix moves each turning key's root by the opposite of the offset's change, so
  the shown toe stays put.
- The hold after landing is capped at 500 ms.

## Results

UI-path runs, seeds 2101-2106, 6 runs per prompt. Before: the committed engine (out/spin/v0). After: the same
decisions recompiled (out/spin/r2), and a fresh batch on the final engine (out/spin/fresh). Turn = pelvis yaw,
unwrapped. Slide = the most a planted heel or toe (under 1 cm off the floor) travels while the root turns, summed per
foot. Lag = how far the head trails the pelvis, at most.

| prompt | turn before | turn after | facing front at the end | peak rate deg/s | slide cm, median (max) | head lag deg |
| --- | --- | --- | --- | --- | --- | --- |
| spin around | 180,180,360,-2,356,180 | 360 x6 (one to the right) | 2/6 -> 6/6 | 134 -> 720 | 16.4 (29) -> 1.4 (1.8) | 6 -> 84 |
| spin around twice | 540,450,540,180,718,360 | 720 x6 | 1/6 -> 6/6 | 134 -> 754 | 24.7 (56) -> 1.2 (1.5) | 0 -> 85 |
| do a pirouette | 0 x6 | -360 x6 | (no turn) -> 6/6 | 56 -> 804 | 0 -> 0.9 | 0 -> 87 |
| twirl happily | 182,359,0,361,358,-180 | 360 x6 | 3/6 -> 6/6 | 134 -> 642 | 13.5 (39) -> 1.5 (1.9) | 14 -> 62 |
| turn around | 180 x6 | unchanged | facing away 6/6 | 71 | 6.8 | 0 |
| turn around and face me again | 0,0,0,360,-360,0 | unchanged | 6/6 | 69 | 11.7 | 42 (gaze on the viewer) |
| turn to your left | 90 x6 | unchanged | 90 deg 6/6 | 104 | 3.1 | 0 |

Fresh batch on the final engine (out/spin/fresh, new decisions):
- **Turns:** spin around 360 x6 (one to the right); twice 720 x6; pirouette -360 x6; twirl 360 x6. All face the
  front at the end (within 4 deg).
- **Speed and contact:** peak rate medians 721 / 755 / 786 / 524 deg/s; planted slide medians 1.4 / 1.3 / 0.9 /
  1.0 cm; head lag 84-87 (twirl 60).
- **Plain turns:**
  - turn around: 6/6 end facing away. 5 are stepping turns; s2102's "turns all the way around to face away" reads
    as a half spin and pivots at 447 deg/s.
  - turn to your left: 90 x6.
  - turn around and face me again: 6/6 end facing the front.
- **By eye** (sheets of spin around s2102 / s2104, twice s2105, twirl s2103, pirouette s2101, turn around s2102):
  - fine: all of them.
  - Spin beats: the free foot is up, the arms come in, and the body faces front again.
  - The chain's later beats play their own arm poses after the spin; the arms flung out read as a flourish.

## Side effects

- Over 1500 saved UI runs of other prompts, the only clips that change are the 3 audit "spin around" runs.
- Walks, dances, point and look prompts compile byte-identically.
- `structural-regress` is unchanged with the spin on or off.
- No golden hashes changed.

## Limits

- Plain stepping turns are untouched: "turn around" still shuffles round in 4 steps at about 70 deg/s, with about
  7 cm of planted-foot slide.
- The foot is rigid, so the pivot is the toe tip, not the ball. The pelvis moves about 15 cm forward onto it in the
  prep.
- A spin split over beats is staged on its first turning beat. A "face away" moment the plan puts in the middle is
  not held.

## Update: stepping turns (docs/turnkneel.md)

- Plain stepping turns now step-pivot. "turn around" takes 3 steps (2 + closing), peaks at about 190 deg/s and has
  0.5 cm of planted slide. It used to take 4 steps at 70 deg/s with 7 cm of slide.
- "turns all the way around to face away" (half a turn, no spin verb) is now a stepping turn, not half a spin.
