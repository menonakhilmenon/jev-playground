# Floor reach (pick something up, a coin, touch your toes, tie a shoe, pet a small dog, put a box down)

## Why the hands stopped at the knees (UI runs, seeds 2001-2006, 6 prompts, 36 runs)

- **The library has no low reach.** The router built every reach from `lean_forward` (spine 14 + chest 10 deg) or
  `bow` (54 deg), `reach_forward` (an arm pointing forward and a little down from the chest), and `crouch`
  (hipsDrop 0.2) or `stand`. With the trunk 25-55 deg forward and the knees half bent, the fingertips stopped
  41-79 cm above the floor (median 58.8 cm). None of the 36 runs got within 12 cm.
- **Fixed arm angles.** The arm was posed relative to the chest, not aimed at the floor, so a deeper bend only
  swung the hand forward.
- **The legs slid.** Interpolating from stand to crouch pose by pose moved the feet 2-10 cm, because the root
  stayed put while the legs folded. A kneel slid the back foot about 42 cm. The kneel slide is still there (below).
- **Self-correct was not the cause.** Its re-picks were the same kind of pose (custom "reach down" arms), and they
  stopped at the knees too.

## What changed (`src/humanoid/floorreach.ts`, compile.ts)

- **Words** (`floorBeatsOf`). A beat's words can name a reach down: reaches down / toward the floor, bends to
  pick / touch / tie / pet / set, touches the toes, ties / works at a shoe, pets / strokes a dog, picks up something
  low, sets / lowers / puts something down on the floor. Such a beat is a **reach**. The beat after a run of
  reaches is its **rise**.
  - Not a reach: looking down, sitting or lying down, lowering yourself, putting your hands down, things on a table,
    a throw's "scoops up the ball".
  - Kind: `floor`, `coin`, `toes`, `shoe`, `dog` or `box`. It decides the target and the hands. A pick-up
    (pick / grab / lift / retrieve in the beat or the prompt) carries the object up on the rise.
- **Body solve** (`solveLowPose`). Grid over trunk pitch (10-140 deg) and pelvis drop (0-0.55 m), coarse first, then
  fine around the 3 best cells with the arms solved. For each candidate:
  - The pelvis tips over the thighs (up to 70 deg), and the spine and chest flex the rest (within the 80 deg
    trunk limit).
  - The pelvis slides back until the CoM is over mid-foot.
  - Both legs are IK-solved onto the planted feet, which stay flat. A candidate whose legs can't reach is dropped.
  - The arm(s) use two-bone IK, the wrist turned to the grip, and an elbow swivel search (`wristToward` from
    handface).
  - The free arm hangs down, or rests on the thigh when the knee is bent. The head looks at the target.
  - Cost: trunk and knee effort, weighted per kind. Toes keep the legs straighter. A box is set down with a flatter
    back and bent knees. The beat's words shift the weights ("deep squat", "from the hips", "knees straight").
    Penalties: head far below the hips (except toes), a straight or cramped arm, the arm through a leg, the chest
    into the thighs.
- **Targets** (in front of the planted feet):

  | Kind | Hand point | Height | Where |
  |---|---|---|---|
  | floor | fingertips | 2.5 cm | 15 cm past the toes |
  | coin | fingertips | 1 cm | 13 cm past the toes |
  | toes | both hands' fingertips | 5 cm | on the toes |
  | shoe | both hands | 10 cm | the laces of the front foot |
  | dog | palm | 36 cm | 26 cm past the toes |
  | box | both hands, on its sides | 12 cm | 36 cm apart |

- **Staging** (compile.ts). The beat plays as dense 30 fps frames with the feet IK-planted on every frame:
  1. The descent (at least 750 ms). Setting a box down starts with the hands holding it in front.
  2. The grasp hold (350-2400 ms). A dog gets a stroke cycle and a shoe a lacing cycle.
  3. The rise: the pelvis comes back over the feet. On a pick-up the hand ends in front at the waist; for a coin
     it ends at the chest, with the head looking at it. The rise plays in the next beat, or in the same beat when
     no beat follows.

  The frames play raw (a real-motion window over all joints). Self-correct keeps the parts a reach drives
  (`floorPart`).
- **Kneel / sit.** A kneel the words name, or one held from the beat before, keeps the pose path for the legs.
  `solveKneelUpper` solves the pelvis tilt, trunk and arms onto the front foot's shoe.
- `HUMANOID_FLOOR=0` turns it off (the before numbers).
- `scripts/floorreach-metrics.ts <run.json>... [--recompile dir]` reports per clip:
  - `tip`: the lowest fingertip height.
  - `fwd`: how far in front of the toe line that point is.
  - `low`: the hold within 6 cm of that height.
  - `com`: the CoM margin to the support hull at that moment and its worst value over ±750 ms.
  - `slide`: drift of the planted feet.
  - `gaze`: the angle between the head and the target.
  - `carry`: the highest the hand gets in front afterwards.

## Results

Fresh UI runs `out/floorreach/v2` (final engine except the last shoe word fix: `tie_your_shoe` recompiled in
`out/floorreach/v2rc`) vs `out/floorreach/base`, seeds 2001-2006, medians:

| Prompt | Fingertip height | Within 12 cm | Gaze error | Foot slide (max) | Carry | By eye after: fine / off / broken |
|---|---|---|---|---|---|---|
| pick something up from the floor | 58.1 -> 2.5 cm | 0 -> 6/6 | 33 -> 4 deg | 9.9 -> 0.1 cm | 103 -> 115 cm | 6/0/0 |
| pick up a coin | 57.9 -> 1.2 | 0 -> 6/6 | 80 -> 4 | 3.3 -> 0.1 | 60 -> 131 (chest) | 6/0/0 |
| touch your toes | 67.7 -> 5.0 | 0 -> 6/6 | 27 -> 16 | 0.1 -> 0.1 | - | 6/0/0, knees soft-bent (~65 deg) |
| tie your shoe | 42.8 -> 10.1 | 0 -> 5/6 (s2001 13.4 cm, kneeling) | 38 -> 9 | 44 -> 43 (kneels, unchanged) | - | 6/0/0 (hands at the shoe) |
| pet a small dog | 78.3 -> 32.7 (palm on the dog) | - | 83 -> 7 | 0 -> 0.1 | - | 6/0/0 |
| put a box down on the floor | 59.7 -> 12.3 (hands on the box sides) | - | 39 -> 20 | 5.1 -> 0.1 | - | 5/1/0 (1: the box hold before lowering is brief) |

- The CoM stays inside the feet's hull through every standing reach (worst margin +5 cm).
- The kneeling tie-shoe runs (3 of 6 in v2) keep the pre-existing kneel transition: the back foot slides about
  42 cm and the CoM is 3-4 cm out while the knee goes down. This is the pose-path kneel, not the reach; it is left for
  a kneel-transition pass.
- Each kind solves to the same pose on every seed: the solve ignores the stance variation, so the clips differ
  only in timing.
- The rig's arms are short (the fingertip hangs at 0.78 m when standing; a person's is at about 0.65 m), so floor
  reaches bend deeply (trunk 110-120 deg, knees about 80 deg). The figure reads as hunched more than a flat-back
  hinge.
- Dog: the palm reaches the dog's back, but the wrist range leaves the fingers pointing down rather than flat.

Before, by eye (the audit sheet and the s2001 sheets): every clip stopped with the hands at the knees.

### Side effects

- Over 1500 saved UI runs (other prompts), the only clips that change are 3 "pick something up from the floor" runs.
- `structural-regress` changes one item, acting/box ("picks up a box"): the foot slide check goes from FAIL
  (5.1 cm) to ok.
- Quality scorecard realism 0.541 -> 0.541.
- No golden hashes changed. Bow, sit, squat, crouch and kneel compile byte-identically with the reach on or off
  (test).
