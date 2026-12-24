# Board sports: skateboarding, skiing, surfing, snowboarding (board.ts)

`src/humanoid/board.ts` stages these prompts for the whole clip:

- Skateboard: "ride a skateboard", "skateboard down the street", "go skateboarding", "longboard", "do an ollie" (always
  with an ollie; otherwise half the seeds pop one), "kickflip on a skateboard". "goofy" mirrors the stance (right
  foot forward).
- Ski: "ski down a slope", "go skiing", "ski down the mountain", "downhill skiing", "slalom".
- Surf: "surf a wave", "go surfing", "ride a wave on a surfboard", "catch a wave", "hang ten".
- Snowboard: "snowboard down the mountain", "go snowboarding".

These are left alone: "board a plane / the train", "board meeting", "boardroom", "on board with", "aboard",
"onboarding", "ski jump" (and any ski-jump figure of speech), "jet ski", "water ski", "cross-country / nordic ski",
"ski mask / lift / resort / trip", "après-ski", "surf the web / internet / channels", "channel surf", "couch surfing",
"crowd surf", "wind / kite / body surf", "surf a wave of nostalgia", "ice skate", "roller skate". Sitting, lying,
swimming, dancing, robot, carrying, waxing, buying, painting and fixing prompts go to the router.

Off switch: `HUMANOID_BOARD=0`. With it set, the 18 before-runs (`out/board/before`) recompile byte-identical to HEAD.
With it on, the structural regression set (`out/critic/eval/runs.json`) is byte-identical too.

## Why it broke (audit 2026-12-23g; UI-path runs seeds 5601-5606, `out/board/before`)

- **Nothing to ride.** No board, skis, poles or water was drawn, and no module knew what riding is. The router stitched
  stance poses together: `step_left_forward` or `crouch` plus `lean_forward`, `twist_left/right`, and `arm_out_side` /
  `point_back` / `swing_back` arms. The clip was 4-9 s of a person standing in place.
- **No travel.** The root moved 0-0.9 m over the whole clip (ski: 0-0.1 m). Nobody pushes and nothing glides, so
  skateboarding was BROKEN.
- **The wrong stance.** The hips stayed square to the camera with the feet hip-width apart (the before runs have no board
  axis: stance '-'). On 11 of 18 runs the knees stayed straight (median 8-80 deg, often `legs: stand`). Turns showed up
  only as a twist pose, with no lean into them (ski: 1-8 deg of tilt).
- Every before run fails `foot_sliding` (the stance poses shuffle the planted feet). One fails `balance`, one fails
  `feet_grounded`.

## What it does

The body is solved per frame on door.ts's standing model (`solveDoorFrame`, which runs fall.ts `solveBody` in its
'lift' mode), as in chores.ts, phone.ts and handtool.ts. Unlike those modules, here the feet are planted on a moving
board, not on the floor.

`BoardPath` integrates a speed and a heading-rate profile at 5 ms and gives the board's pose at any time: x, z, yaw, the
lift y (the ollie), pitch, roll (its tilt onto an edge in a turn), speed and turn rate. Each foot is a list of holds.

- A **board** hold (lx, lz, relative yaw) rides along in the deck's frame.
- A **ground** hold (world x, z, yaw) stays put.
- Swings between holds interpolate in the deck frame when either end is on the deck, with an arc. Off the floor, the
  foot lifts before it travels. Onto the floor, it stops travelling as it lands.

The pelvis follows the feet's midpoint with a lean (the centripetal tilt in a turn, the turn's lean plus the toe/heel
edge) and a heading relative to the board. The arms are directions mixed over time, except for ski poles, which use
table.ts's grip solve. Everything is solved in the root-local frame. Each sport's numbers are in `BOARD`.

### Skateboard

1. The board lies just ahead and to the side, pointing +X (regular stance; goofy is mirrored).
2. The back foot pivots beside the board, and the front foot steps onto it over the front truck, toes forward for
   the push (12 deg).
3. Two or three pushes with the back foot (contacts of 480 / 250 / 195 ms, reaching 1.2 / 1.75 / 2.15 m/s). The pelvis
   drops and leans into each contact and shifts forward over the front foot in the swing.
4. The back foot goes to the tail (86 deg across the deck). The front foot swivels to 70 deg. The body turns
   side-on (78 deg from the board's heading).
5. A glide with bent knees and loose arms, then 2-3 carves (toe-side 34-42 deg, heel-side 28-36 deg of heading
   change). The board yaws and rolls, and the body leans into each carve (1.3 x the edge's tilt).
6. Optionally an ollie: a crouch, a pop (the board lifts 0.2 m with its nose up and the feet with it), and a landing
   that absorbs the impact.
7. The board slows to a stop.

The board travels 11-16 m.

### Ski

Skis (1.65 m) and poles are drawn. The skier stands in a flexed parallel stance with the boots ±0.105 m apart, then
gives a double-pole push off. After that come 4-5 linked turns: the heading swings ±27-34 deg as a sine whose amplitude
eases in. The skis tilt onto their edges. The upper body faces down the hill: the pelvis yaw is the heading less
0.64 x itself, clamped to ±24 deg, and the chest counter-twists. The hips angulate inward. The run ends with a
hockey stop across the hill.

The poles trail in the hands. A plant swings the pole forward over 320 ms and pins its tip in the snow on the downhill
side, 0.62 m ahead and 0.78 m out. The pole pivots as the skier passes the tip (130 ms), then lifts out (330 ms). There
is one plant at each turn transition. The tip is never pushed under the snow (the hand lifts instead).

### Surf

A 1.95 m board travels on the water, with a wave band to the side. The rider starts standing on the board and shuffles
to a wide, low, side-on stance: the back foot at 84 deg, the front at 62 deg, the body 76-90 deg from the heading,
the arms out. Then comes a drop, then a bottom turn (26-34 deg, heel-side up the face), then a cutback (30-40 deg,
toe-side), with weight shifts and a pump between them. There is no prone paddle or pop-up (see Notes).

### Snowboard

This is the surf rider's machinery on a 1.55 m board, on snow, going downhill. The bindings are at 75 / 96 deg.
There are linked turns of 24-30 deg with the body leaning into each edge.

## Wiring

- **compile.ts:** `boardRun` comes after `handRun`, and every staged run before it excludes it. `boardSegment` replaces
  the pre-roll keys (it starts the clip at t 0), pushes the routine's keys and a seat of kind `skateboard` / `skis` /
  `surfboard` / `snowboard`. The seat's `board` holds the per-frame board paths, a scenery area and, for surf, the
  wave side. It also pushes `held` poles (kind 'handtool', object 'pole') and a `clip.board` window
  `{ kind, t0, t1, air, dyn, pushes, turns, plants }`, as 'real' raw-motion windows.
- **props.ts:**
  - `BOARD_PROPS` (the dimensions; a skateboard has a deck with kicks, two trucks and four wheels);
  - `boardPoseAt` / `boardToWorld` / `worldToBoard`;
  - `boardSeatObject` / `boardSeatPose` (the boards follow their paths, rotation order YXZ);
  - the scenery: snow with pines on the far side of the run; water with a wave and its lip;
  - `HANDTOOL_HAND.pole`: the grip, shaft and basket.
- **selfcorrect.ts:** `boardPart` keeps every part of a board run's beats (nothing to re-pick).
- **carry.ts:** 'pole' joins the held-object union.

## Judge: the board top is the support, only inside `clip.board` windows

Outside a `clip.board` window (and in every clip without one) the judge's behaviour is unchanged. Inside one
(judge/checks.ts `boardAt`, `deckAt`, `groundAt`, `slideFrame`):

- **The deck is the ground.** `groundAt(ctx, t)` gives the higher of the floor and the deck top under a point. A point
  counts as over the deck when it is within the deck's footprint plus 3 cm to the side and 5 cm at the ends, and its
  sole is no more than 2 cm under the deck top. So a foot on the floor beside the board (a push) is judged against the
  floor, and a foot on the board is judged against the deck. `feet_grounded`, the planted test in `foot_sliding`, and
  `balance`'s support points all use this ground.
- **Slides are measured in the deck's frame.** A foot over a deck is tracked in that deck's local coordinates, so riding
  along is not a slide, but shuffling on the deck is. When a foot changes frame (floor ↔ deck), its anchor is reset.
- **Airborne.** The ollie's `air` windows count as airborne for `feet_grounded` and `foot_sliding`.
- **Balance.** `balance` skips the `dyn` windows: the push phase, the carves, the ollie and the ski turns. A rider leans
  their centre of mass outside the feet on purpose. In the rest of the window it is checked over the feet on the deck.
- **Standing ankle height.** When the clip's first sample is inside a window, the reference standing ankle height is
  measured over the deck.
- **Not a seat.** `NOT_SITTABLE` includes skateboard / skis / surfboard / snowboard, so the seat checks don't treat
  a board as something to sit on.

## Measured (`scripts/board-metrics.ts`; ranges over seeds 5601-5606, `out/board/before` → `out/board/after`)

| | skateboard before | skateboard after | ski before | ski after | surf before | surf after |
|---|---|---|---|---|---|---|
| board drawn | no | yes | no | yes (+2 poles) | no | yes |
| feet to deck, median / max (cm) | - | 0 / 1.5 | - | 0 / 0.1 | - | 0 / 0.1 |
| travel (m) | 0.1-0.9 | 11.1-15.6 | 0-0.1 | 9.8-14.4 | 0-0.3 | 17.6-19.8 |
| ground pushes | 0-2 | 2-3 | 0 | 0 | 0 | 0 |
| hip line to board axis (deg) | - | 13.6 (side-on) | - | 70-74 (facing down) | - | 16.7 (side-on) |
| front foot to deck (deg) | - | 70 | - | - | - | 62 |
| knee flex, median (deg) | 8-80 | 53-55 | 80 (stand) | 57-60 | 9-80 | 55-57 |
| lean in turns, max (deg) | 8-14 (no turns) | 12-14 | 1-8 (no turns) | 10-11 | 8-16 (no turns) | 20-23 |
| side-to-side sways | 0-2 | 3 | 0-1 | 3-4 | 0-1 | 2-4 |
| pole plants | - | - | 0 | 6-7 | - | - |
| judge fails | foot_sliding ×6, +balance, +feet_grounded | none | foot_sliding ×6 | none | foot_sliding ×6 | none |

Before the change, "lean" is measured over the whole clip, because those runs have no turns. Before-run knee medians of
80 come from the metric reading a straight leg in stance poses.

## Notes

- Surf has no prone paddle or pop-up. Lying prone on a moving board would need the floor-contact machinery on a deck,
  and that would risk the hard checks. The rider starts standing on the board and shuffles into the stance.
- The board's travel is real: the clip's root moves 10-20 m. The camera follows the root, and the scenery (snow with
  pines, water with a wave) spans the path's bounding box.
- The skate ollie lifts the board with the feet, as in a mime ollie. There is no kick-and-scoop.
- Ski poles are rigid, and there is no pole flex. On a hockey stop the poles go quiet.
- A slope is not drawn as an incline: the run is flat snow, and the downhill direction reads from the skier's travel
  and counter-rotation.
