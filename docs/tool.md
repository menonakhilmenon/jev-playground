# Two-handed tool work (tool.ts)

"sweep the floor", "mop the floor", "rake the leaves", "dig with a shovel", "paint a wall with a roller" and "row a
boat" are staged by `src/humanoid/tool.ts`. `HUMANOID_TOOL=0` gives the old behaviour.

## Why it broke (audit; UI-path runs seeds 4001-4006, `out/tool/before`)

- **No grip on a shaft and no stroke cycle in the library.** The router built each tool from what there was:
  - sweep: a bow (`lean_forward` + `look_down`) with one arm `reach_forward` and the other `hand_on_hip`, sometimes
    with `crouch` legs;
  - mop / rake: the same bow with both arms `reach_forward`;
  - dig: a bend with the arms hanging or reaching, then a static `stand_wide` / `squat`;
  - roller: `lean_forward` with one custom arm reaching forward or held overhead;
  - row a boat: standing, `reach_forward` then `swing_back` / `lean_back`.
  Nothing was held, the hands were never on one line, and nothing cycled.
- **The scripts are one or two beats** ("looks down and prepares to sweep", "sweeps the floor with repeated low
  strokes"), so a pose per beat can never make a stroke.
- **Rowing was done standing.** The prompt doesn't say "sit", so no seat was ever staged.

## What it does

- **Words.** `toolOf` reads the prompt:
  - broom: sweep / broom;
  - mop: mop the floor;
  - rake: rake the leaves / lawn / yard;
  - shovel: dig / shovel;
  - roller: paint a wall / ceiling, or a paint roller;
  - oars: row a boat / the oars.
  The idioms are stripped before matching, so these are left alone: "sweep someone off their feet", "a sweeping
  gesture", "dig into the details", "dig in your pocket", "rake in the money", "mop your brow", "a heated row",
  "rowing an argument", "paint a picture" and "paint your nails". A canoe or kayak paddle is left alone too.
- **Run.**
  - On foot, the run starts at the first beat that stays on the spot (a small step, or a step back, counts: the
    staging steps on its own). It takes in the following beats. A beat that puts the tool down ends it as a `drop`
    beat.
  - Rowing must start at the first beat, and it takes every beat until one stands up or gets out.
  - The run is played raw: a real-motion window, so the lively and idle layers can't pull the hands off the tool.
- **The tool is a line through both hands.**
  - `props.ts` defines `TOOL`: each tool's length, plus the distance of the top grip and the lower grip from its head.
    The renderer draws the shaft through both palms' grip axes, with the head `top` below the top hand's grip.
  - The solve plans where the head goes (on the floor, in the ground, on the wall) and the shaft's direction. It then
    puts both palms on the shaft with `floorreach.solveArm`, per frame:
    - the palm faces the shaft and wraps it;
    - its roll about the shaft and the elbow swivel carry on from the previous frame;
    - the elbows are kept down;
    - a jump of the elbow or the wrist is costed;
    - the arm stays within the joints' ranges (`anatomy/feasible.ts`).
  - When a hand falls short, the trunk leans further in, by at most 1.5 deg a frame.
  - The pelvis keeps the centre of mass over the loaded feet. The weight comes off a foot before it steps and goes
    back on after it lands.
- **broom** (left hand on top):
  - The top hand is at the chest and the lower hand by the hip, 35 cm down the handle.
  - The head sweeps right to left on the floor, 0.85-0.9 m ahead. A stroke takes 0.9-1.06 s: 58% in contact, then a
    lifted return.
  - The trunk is bent ~30 deg and turns with the stroke; the weight shifts. There is a step forward every three
    strokes.
- **mop**:
  - The same grip.
  - The mop makes side-to-side passes ±0.3 m, 0.78 m ahead, in a figure of eight, always on the floor. Each pass
    takes 1.25-1.45 s.
  - The mopper steps back every two passes.
- **rake**:
  - The rake is reached out lifted (32% of the cycle), set down 1.26 m ahead, then pulled back to 0.86 m.
  - The trunk bends from 18 to 40 deg into the reach.
  - It works in lanes: right, centre, then left.
  - There is a step back every three strokes. While a foot is unloaded, the reach is shorter.
- **shovel** (2.8-3.3 s a cycle):
  1. The blade is set in front of the right foot.
  2. The right foot goes up onto the blade's step and stomps it in.
  3. The handle levers back 22 deg.
  4. A squat (0.22 m), with the lower hand slid down the shaft.
  5. The lift with the legs.
  6. A turn to the right, then the toss: the blade rolls over 110 deg and the dirt goes onto a pile 0.7 m to the
     right.
  7. Back to the spot.
- **roller** (right hand on the handle, left hand on the frame):
  - A wall stands 0.6 m ahead.
  - The roller makes strokes between 0.55 and 1.95 m. At the top the right heel lifts 16 deg (the left 8). At the
    bottom the knees and the trunk bend.
  - Every four strokes there is a 30 cm side-step to the next column: the right foot first, then the left once the
    weight is over the right.
  - The painted strips appear on the wall as each column is painted.
- **oars**:
  - The figure sits on the thwart of a rowboat from the clip's start, with the feet on the stretcher. Each hand holds
    an oar through its oarlock.
  - The stroke (23-27 strokes/min):
    - the catch: leaning forward 30 deg, the arms out, the blades in at +32 deg;
    - the drive: 38% of the stroke. The back swings to -20 deg and the hands pull to the lower ribs with the blades
      in the water;
    - the finish: the hands press down and the blades come out;
    - the recovery: the hands go away first, then the body rocks forward.
  - Water lies around the hull, so the blades don't show below the floor.
- **Timing.** The working time is the run's beat budgets x1.3, clamped:
  - broom / mop / rake: 6.5-9 s;
  - shovel: 8.4-10.5 s;
  - roller: 8.8-10.5 s;
  - oars: 8-10.5 s.
  The tool comes up over 700 ms and goes down over 650 ms. Rowing ends seated in the boat.
- **Precedence.**
  - The tool run comes after the robot and instrument runs.
  - It takes the place of the chair, acro, fall, stair, hand-look, clap and box runs, and of a dance that contains it.
  - It is never staged on a move card.
- **Self-correct.** `toolPart` protects every part of a run beat. The other staged parts (chair, fall, acro,
  hand-look, clap, box, stairs) stand aside when a tool run is staged.
- **Props** (`props.ts`):
  - held (`clip.held`, `heldLayer`): `broom`, `mop`, `rake`, `shovel` (blade, step and D-handle), `roller`, two `oar`s,
    and a `dirt` load in the blade during the lift and toss;
  - seats (`clip.seats`, `seatLayer`): `boat` (a hull, a thwart, a stretcher, the oarlocks and the water), `wall`,
    `paint` (a strip per column, appearing as it's painted), and `pile` (the dirt).
- **Judge** (`judge/checks.ts`):
  - The wall, paint and pile seats don't bear the pelvis.
  - At a wall, a foot up on its ball bears weight on its toe.

## Measured (`scripts/tool-metrics.ts`, 10 ms samples over the working window; ranges over the 6 seeds)

What each column means:
- `grip`: cm. How far the spacing of the two hands is from the tool's grip spacing. Rowing: the handle's distance
  from the oarlock minus the inboard length. The implied tool is measured from the hands alone, so a clip with no
  prop is measured the same way.
- `wrap`: the palms' angle off square to the shaft, in deg.
- `head`: cm. The implied head's distance from the floor (roller: the wall; shovel: above the ground; oars: the blade
  from the water).
- `on`: the share of the window with the head within 5 cm (oars: the share of the drive with the blades 0-15 cm in
  the water).
- `rate`: strokes per second.
- `trunk`: the forward pitch in deg.
- `squat`: the pelvis' travel in cm. `twist`: the chest's yaw range in deg.
- `stomp`: the right foot up on the blade. `seat`: the share of frames with the pelvis below 0.6 m.

| prompt | | grip | wrap | head | on | rate | trunk | squat / twist | other | prop |
|---|---|---|---|---|---|---|---|---|---|---|
| sweep the floor | before | 7-34 | 28-71 | 47-111 | 0.00 | 0-0.23 | 2-26 | 0-20 / 6-42 | – | – |
| | after | 2.9-3.0 | 21-23 | 1.7-2.0 | 1.00 | 0.64-0.82 | 30-31 | 3 / 24-25 | – | broom |
| mop the floor | before | 8-18 | 25-72 | 74-141 | 0.00 | 0 | 13-30 | 0-2 / 5-24 | – | – |
| | after | 2.1-2.2 | 23-24 | 1.0-1.2 | 1.00 | 0.97-0.98 | 25 | 3 / 35 | – | mop |
| rake the leaves | before | 10-57 | 31-71 | 54-110 | 0.00-0.04 | 0-0.29 | 13-17 | 0-53 / 3-24 | – | – |
| | after | 3.4-3.9 | 15-17 | 3.2-3.5 | 0.83-0.85 | 0.48-0.49 | 32-34 | 5 / 17-18 | – | rake |
| dig with a shovel | before | 12-48 | 37-76 | 60-103 | 0.00 | 0-0.13 | 13-40 | 1-23 / 6-18 | stomp 0 | – |
| | after | 3.1-3.2 | 15-17 | 0.9-1.4 | 0.68-0.69 | 0.26 | 27 | 15 / 47-48 | stomp 3 | shovel, dirt, pile |
| paint a wall with a roller | before | 38-88 | 12-36 | 6-36 | 0.00-0.44 | 0 | 13-17 | 0-2 / 5-41 | – | – |
| | after | 0.6-0.7 | 17-18 | 1.9-2.0 | 0.93-0.97 | 0.73-0.74 | 14-15 | 17 / 4 | – | roller, wall, paint |
| row a boat | before | 11-50 | 15-33 | 27-41 | 0.00 | 0 | -14 to 15 | 0-1 / 7-8 | seat 0.00 | – |
| | after | 0.0-0.5 | 0-10 | 1.4-3.4 | 0.00-0.73* | 0.31 | 0 (±25 lean) | – | seat 1.00 | boat, 2 oars |

\* Rowing `on` is 0.65-0.73 on five seeds. On seed 4002 the drive's blades sit just past the 15 cm band, so `on` reads
0 and `head` 3.4 cm; by eye the blades are in the water. The rowing trunk's median is ~0 because the lean is
symmetric: +30 at the catch, -20 at the finish.

Tier-1 judge: after, 36/36 clips pass. Before, 14/36 failed (foot sliding, floating feet, balance).

By eye (front / side sheets, `out/tool/sheets`): before, 0/36 read as tool work. After, 36/36 read as the action:
sweep 6/6, mop 6/6, rake 6/6, dig 6/6, roller 6/6, row 6/6. Before / after pairs:
- `out/tool/sheets/pair-sweep-{before,after}.png`
- `out/tool/sheets/pair-dig-{before,after}.png`

Structural regress (`out/structural/eval/runs.json`): 19/19 clips byte-identical to HEAD, with the staging on and with
`HUMANOID_TOOL=0`. The `acting/tired_walk` slide FAIL predates this. The quality scorecard is unchanged (0.541).

## Notes

- One-handed tools (a vacuum, a hammer) are staged by handtool.ts, not here (docs/handtool.md). `HUMANOID_TOOL_V2=0`
  turns that off; this file's prompts are unaffected by it.
- From the front-right camera, the broom's and mop's top hand overlaps the chin. The side view shows it at the
  chest, ~15 cm in front of and 10 cm below the shoulder, with the elbow down.
- The shovel's lower hand falls 7-15 cm short in the toss (the blade turned over to the right). The shaft is drawn
  through both palms, so the blade lands a little nearer than the plan.
- The rake's lower hand falls up to 10 cm short at the far point of a stroke. The rake is drawn through both palms,
  so its head then sits a few cm off the leaves (`head` 3.2-3.5 cm).
- Each tool clip costs ~0.5-0.65 s of compile time: two solve passes a frame, with 9 arm candidates per hand.
- Canoe and kayak paddling are not staged.
