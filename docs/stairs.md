# Stairs and ladders

"walk up the stairs", "walk down the stairs", "run up the stairs", "climb a ladder" (and "go upstairs", "climb
the stairs", "descend the staircase", ...) are staged by `src/humanoid/stairs.ts`, like chair / fall / box.
`HUMANOID_STAIRS=0` gives the old behaviour (a flat walk on the floor).

## The terrain

One height field is shared by everything (`props.ts`):

- `STAIRS` — 8 steps (prompt count if given), rise 17 cm, tread 28 cm, width 1.0 m, a 1.2 m landing, one
  handrail 0.9 m above the nosing line on the far side of the camera.
- `LADDER` — rungs every 30 cm, 46 cm wide, leaning 15 deg.
- `terrainAt(seats, x, z, y?)` — the ground under a world point: the step height on a staircase; on a ladder the
  top of the highest rung under the point (only when y is given).

The prop is a clip seat (`kind: 'stairs' | 'ladder'`, `n`, `rail`), drawn by `seatObject` in the render page,
the viewport and the sheets. The routine plans its foot holds on the same field, and the Tier-1 checks
(`judge/checks.ts`) measure penetration, grounding, sliding and balance against it (ground 0 when a clip has no
terrain, so flat clips are byte-identical). The camera follows the ground height under the feet (`stage.ts`
`groundUnder`).

## The routine

- Ascent: one tread per step, the ankle 7 cm past the riser; the swing foot lifts first and goes forward late,
  then clears the nosing by at least 2.5 cm (sole points checked against the field); the stance heel rises at
  push-off; the pelvis follows the feet up, capped by the reach of the stance leg; trunk lean 8 deg, step 680 ms
  (a plain walk is ~575 ms), a step onto the landing and a settle.
- Descent: starts at the top, looks down the flight; the leading foot reaches down toe first and rolls onto the
  heel; the stance knee bends to lower the body; the trunk stays upright (2 deg); step 700 ms.
- Run up: step 400 ms, lean 17 deg, bigger arm swing with bent elbows.
- Ladder: both hands up to rungs about 1.25 m, then a foot up one rung and the opposite hand up one rung per cycle;
  the knees are kept out of the ladder plane, the head looks up at the next rung.
- A get-ready beat ("looks at the stairs") stands at the foot of the flight; later beats that don't climb play
  at the top on the landing.

Self-correct keeps the staged parts (`stairPart`).
