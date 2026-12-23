# Sitting on a chair (chair.ts)

A prompt that sits down on a seat — "sit down", "take a seat", "sit down on a chair and cross your legs", "sit on a
bench and wait", "sit down then stand up", "lean back in the chair", "sit at a desk and type", "plop down on the
couch" — is staged on an implied seat 44 cm high (`src/humanoid/chair.ts`), and a plain seat prop (a chair, bench,
stool, or a chair and desk) is drawn under it (`src/humanoid/props.ts`, `clip.seats`; the render page and the
dashboard viewport both draw it). Floor sits ("on the floor / ground", "cross-legged", sit-ups) keep the library
`sit` pose path. `HUMANOID_CHAIR=0` gives the old behaviour.

## Why it broke (audit 2026-12-23, seeds 2801-2803 and 2901-2906)

- The library's only sitting legs pose is `sit` = "sitting on the floor, legs stretched out in front". The script
  writer gets that vocabulary, so it wrote "sits down on the floor" for 23 of the 24 "sit down" / "take a seat" /
  "sit down then stand up" / "sit and cross your legs" runs. For a chair the router picked `squat`, `crouch` or
  `kneel_left` legs (s2801 held a deep unsupported squat, s2803 knelt).
- Grounding puts the lowest contact on the floor. There is no seat, so no legs pick can hold the pelvis at seat
  height with the thighs level and the shins vertical. It shows as a squat (pelvis 0.5 m, centre of mass far behind
  the heels with nothing under it) or a floor sit (pelvis 0.2 m).
- s2802 stood back up because beat 1 ("crosses the legs while seated") got `stand` legs. Nothing else could stage
  a crossed leg, and no pose has one, so the legs were never crossed (0/54).
- "lean back in the chair" s2901-2904 were a standing `lean_back`.

## The staging

The run goes from the beat that sits down to the beat that gets up. The sit-down beat is found by its words, then
by a low legs pick, then as the first beat. The run is solved per frame on a parameter model: the feet's flat
contacts, the pelvis position and height, the trunk pitch and pelvis yaw, the crossing leg's progress, and the
arm and gaze targets. Planted legs use `gait.solveLeg`, the crossing leg aims its thigh and shin at knee and ankle
targets and is kept off the other leg's capsules, the arms use `floorreach.solveArm` with one fixed swivel, and the
head uses `lookAt`. The keys play raw in a real window, so the layers' stance and weight shift cannot lift the
pelvis off the seat. A seated hold breathes (the chest rises about 1°).

- **Sit-down** (about 1.35 s, then a 0.55 s landing): a glance back over the shoulder. The legs follow a path from
  standing to seated: the thighs swing from vertical to level while the shins tip forward up to 32° and come back
  to vertical, so the hips drop before they go back. The trunk leans just enough to keep the centre of mass ahead
  of the ankles, capped at a 52° pitch parameter (about 40° hips→neck; the CMU 143_18 real sit leans 49°). The hands
  come onto the thighs. The landing gives about 1 cm, the trunk returns to -3° (slightly back) and the hands rest in
  the lap.
- **Seated**: the pelvis is 0.575 m up (its underside 0.44 m), the thighs are 6° below level and the shins vertical.
  - *Cross*: the top leg (right unless the words name the left) lifts and crosses knee over knee and its shin hangs.
    The pelvis turns up to 24° and the bottom foot draws back up to 10 cm, whichever small amount `crossFit` needs
    to get the top knee past the bottom one. The hands rest on the top knee. "ankle on knee" / "figure four" is the
    ankle-on-thigh variant.
  - *Lean back*: the trunk goes to -20° and the pelvis slides forward 5 cm.
  - *Type*: the figure scoots in 20 cm (pelvis and feet), leans in 14°, the hands go to a keyboard on the desk and
    the fingers tap.
  - *A seated beat's own gesture*: any arm pick that is not a lowering body's reach or swing (a wave, a point),
    plus the beat's head pick, plays over the seated legs.
- **Stand-up**: an uncross, scoot-back or upright first if needed. The feet draw back 10 cm one at a time, the hands
  go onto the thighs, and the trunk leans forward on the seat. Then the hips lift off and extend on the reverse
  path (shins up to 22°), the trunk comes upright and the arms hang. The run ends on the rest legs.

Self-correct keeps the staged parts (`chairPart`: the legs and trunk of every run beat, plus the head and arms of
sit, cross, type and rise beats). The verifier's still frames cannot see a seat that is not in the library, and a
re-picked squat would not be used anyway.

## Measured

`scripts/sit-metrics.ts` takes a run file. Its columns:

- seated hold (s)
- pelvis height and its underside
- thigh angle below level and shin angle from vertical
- seated trunk and the peak lean on the way down
- how far the centre of mass gets behind the heels while the pelvis is still more than 8 cm above the seat
- whether the legs cross
- foot slide
- floor penetration
- the longest low hold that is not a seat

Fresh runs through the UI path (`scripts/structural-runs.ts`, seeds 2901-2906, 48 runs). Medians per prompt, after:

| prompt | seated >= 1 s | crossed | seated hold (s) | pelvis (m) | thigh (deg below level) | shin (deg) | trunk seated (deg) | descent lean (deg) | CoM behind heels (cm) | slide (cm) |
|---|---|---|---|---|---|---|---|---|---|---|
| sit down | 6/6 | – | 2.4 | 0.57 | 6.2 | 2.0 | -2.2 | 42 | 0.1 | 0.2 |
| take a seat | 6/6 | – | 2.4 | 0.58 | 6.2 | 2.7 | -2.2 | 42 | 0.1 | 0.2 |
| sit down on a chair and cross your legs | 6/6 | 6/6 | 4.2 | 0.57 | 6.2 | 2.8 | -2.7 | 42 | 0.1 | 2.1 |
| sit and cross your legs | 6/6 | 6/6 | 4.1 | 0.57 | 6.2 | 4.3 | -2.8 | 42 | 0.1 | 2.2 |
| sit on a bench and wait | 6/6 | – | 2.5 | 0.58 | 6.2 | 2.2 | -2.2 | 42 | 0.2 | 0.1 |
| sit down then stand up | 6/6 (6/6 stand) | – | 3.0 | 0.57 | 6.2 | 2.0 | -2.2 | 42 | 0.0 | 0.5 |
| lean back in the chair | 6/6 | – | 3.3 | 0.56 | 5.0 | 9.2 | -15.7 | 42 | 3.7 | 0.4 |
| sit at a desk and type | 6/6 | – | 5.3 | 0.58 | 6.3 | 2.2 | +11.5 | 42 | -0.2 | 0.9 |

Before: 0/48 held a seat. 2.2-5.6 s low holds were a squat or a floor sit, the legs crossed 0/48, and "lean back"
was a standing lean. The pelvis on the seat (0.575 m) matches the CMU 143_18 "Sits down, then gets up" chair take
(pelvis 0.57 m, underside 0.43, seated trunk 1°, descent lean 49°, CoM never behind the heels). The 2 cm slide of a
crossed sit is the bottom foot pivoting as the pelvis turns.

A chair run after another beat (the dashboard demo "waves hello then sits down") measured a 0.1 cm slide.

Known limits:
- The landing frame has the head well down: the gaze drops to the seat on top of the ~42° trunk lean.
- The typing arms reach well forward to the desk.
