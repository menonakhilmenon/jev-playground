# Swimming (swim.ts)

"swim freestyle" / "front crawl" / "swim", "swim laps" / "swim across the pool", "swim breaststroke", "swim
backstroke", "doggy paddle" and "tread water" are staged by `src/humanoid/swim.ts` in a pool. `HUMANOID_SWIM=0` gives
the old behaviour.

## Why it broke (audit; UI-path runs seeds 4101-4106, `out/swim/before`)

- **No water, no lying pose, no stroke cycle.** The library is all standing poses and the compiler grounds the feet,
  so the router built each stroke from what there was:
  - freestyle: standing, one arm `raise_overhead` and the other `swing_back`, sometimes on `march` legs, or bent
    forward (`lean_forward`) with the arms out;
  - breaststroke: `lean_forward` with `arm_out_side` (a T-pose bow);
  - backstroke: `lean_back` with both arms overhead;
  - doggy paddle: a generated card's custom poses, standing;
  - tread water: a march in place with swinging arms.
- The trunk was 55-89 deg from horizontal (upright), 0-44 arm cycles a minute (usually 0), no travel (<= 7 cm), no
  kick (<= 0.5 reversals/s). 0/30 read as swimming.

## What it does

- **Words.** `swimOf` reads the prompt: freestyle / front crawl / plain "swim" (free), breaststroke / frog kick,
  backstroke / "swim on your back", doggy / dog paddle, tread water. "laps", "lengths", "across the pool" make a longer,
  faster swim. Left alone: "my head is swimming", "the room is swimming", "swimming in paperwork / debt", "sink or
  swim", "swimmingly", "walk to the swimming pool", and "crawl" alone (fall.ts's crawl on all fours).
- **Run.** Every beat of the clip. The swimmer is in the water from the start (the opening rest keys are replaced,
  like the rowboat). The run takes the place of every other staging, a move card's too (a card can't put the body in
  the water). It is played raw in a real-motion window. Self-correct keeps every part (`swimPart`).
- **The body.** Per frame (30 fps): the pelvis' position and orientation (prone / supine / inclined / upright, rolled
  about its long axis), the trunk's twist, the neck and head, each arm by its wrist's path in the chest frame (a closed
  Catmull-Rom path through key points, a two-bone solve with an elbow pole; the elbow swivel is searched within 6 deg a
  frame of the last one for the pose inside the joints' ranges), each leg by knee / ankle targets in the pelvis frame
  (`chair.aimLeg`), then `projectFeasible`. Doggy paddle and treading water float the head joint at the waterline.
- **freestyle:** prone, 6 deg off horizontal, the hips 14 cm under. Arm cycle 1.05-1.2 s, the arms half a cycle apart:
  entry ahead of the shoulder, extension, catch with a high elbow, pull under the chest, push past the waist, exit by
  the thigh, recovery over the water with the elbow out first. Body roll 40 deg toward the pulling side (a quarter of it
  in the shoulders' twist). A breath every 2 strokes on one side or every 3 alternating (by seed): the head turns 92
  deg with 14 deg more roll at the recovering arm's side. A six-beat flutter kick. ~1 m/s.
- **breaststroke:** 1.7-1.95 s a stroke: glide, out-sweep, in-sweep under the chin with the head and shoulders up 18
  deg to breathe, the hands shot forward, the frog kick (heels to the seat with the knees apart, a whip out and
  together), the glide. The speed surges after the kick (mean 0.72 m/s).
- **backstroke:** supine, the face out. Arm cycle 1.25-1.4 s: entry overhead little finger first, a bent-arm pull at
  the side, the push to the thigh, a straight-arm recovery through the vertical. Roll 35 deg, flutter kick, 0.85 m/s.
- **doggy paddle:** inclined 32 deg with the head up and forward, short alternating paddles under the chin (0.7-0.82 s),
  a bent-knee flutter at 1.5-1.8 Hz, 0.35 m/s.
- **tread water:** upright with an 8 deg lean, the head at the waterline (the mouth out), the hands sculling out and in
  (palms down, a flat figure of eight) in front of the waist, an eggbeater kick (the thighs forward and 45 deg out, the
  shins circling alternately, ~1 s), a small bob and a slow look around. No travel.
- The cycle numbers are typical values from the swimming-biomechanics literature (stroke rates, roll, kick counts).
  No mocap is used.

## The pool (props.ts `POOL`, `poolOf`)

- A seat `pool` (centre, waterline `h` = 1.7 m, width `w` = 3 m, length `len`) is drawn round the swim, from 1.8 m
  behind the start to 2.6 m past the finish.
- It stands on the floor, deep enough to tread water. The water is a translucent volume with a denser surface. The far
  side and the near end are tiled, and the near side and the far end are glass, so the front34 / side cameras see the
  body under the surface. A lane rope runs along the far side and a lane line along the floor.
- **Camera** (stage.ts `clipBounds`): with a pool, the frame spans the body's lowest to highest point (not the floor up),
  and it is as wide as the body is long. The render page, its top view (it looks down at the water) and the dashboard
  viewport (`setFrame(top, bottom, width)`) use it. Clips without a pool frame as before.

## The judge (judge/checks.ts, `clip.swim`)

- Inside the swim window there is no floor grounding, foot-sliding or balance check.
- `feet_grounded` checks instead that the body stays at the surface: the trunk's middle (hips -> neck) within
  `SWIM_SURFACE` (0.6 m under to 0.15 m over the waterline). A sunk or flying body fails.
- The pool never counts as a seat. Floor penetration, smoothness, anatomy and limb-through-body apply as usual.

## Results (`scripts/swim-metrics.ts`, `out/swim/{before,after}`, seeds 4101-4106)

Medians / ranges over 6 runs a prompt; trunk = angle to horizontal (deg), rate = arm cycles / min, phase = arms' phase
difference (deg), above = share of the time a hand is over the water, hi / lo = wrist max over / under the water (cm),
kick = reversals / s per leg.

| prompt | before | after |
|---|---|---|
| swim freestyle | trunk 55-88, rate 0-24, no water, travel <= 0.06 m | trunk 7.1, rate 45-50, phase 155-164, above 0.31-0.32 (hi 39 / lo -51..-54), 4 breaths, out 0.15, kick 2.3-2.7, 0.99 m/s |
| swim breaststroke | trunk 72-88, rate 0-14, travel <= 0.05 m | trunk 5, rate 25-31, phase 0, hands under (hi -9), 4 breaths, kick 0.52-0.55, 0.65-0.72 m/s |
| swim backstroke | trunk 76-88, rate 0-44, travel <= 0.07 m | trunk 5.8, rate 37-41, phase 153-166, above 0.42-0.43 (hi 50), face out 1.0, kick 2.1-2.3, 0.84 m/s |
| doggy paddle | trunk 74-86, rate 0-17, travel <= 0.04 m | trunk 39, rate 62-74, phase 148-163, hi 5, face out 1.0, kick 1.4-1.7, 0.34 m/s |
| tread water | trunk 87-89 (a march), rate 0 | trunk 79, scull 50-66, head out 1.0, hands under, kick 0.83, travel 0.02 m |

- All 30 after runs pass every Tier-1 check, with the surface share 1.0. 30/30 read as the stroke by eye (front34,
  side and top sheets, `out/swim/after-*.png`; before `out/swim/before-*.png`).
- Structural regress (`out/structural/eval/runs.json`): 19/19 clips byte-identical to HEAD, with the staging on and
  with `HUMANOID_SWIM=0`. The `acting/tired_walk` slide FAIL predates this.
- The quality scorecard is unchanged (0.541).

## Rough edges

- The whole clip swims: "dives in and swims", "climbs out of the pool" and a walk to the pool aren't staged.
- No butterfly stroke ("swim butterfly" swims freestyle). No flip turns at the wall: laps are one long length.
- The breaststroke breath pitches the trunk up ~25 deg, a little more than a racing swimmer does.
- The eggbeater reads from the front like a wide sitting squat; the shins' circling is small on the sheets.
- The palms aren't turned to face backward in the pull: the rig has no forearm twist, and the wrist does only a
  little of it.
- No splash or ripples.
