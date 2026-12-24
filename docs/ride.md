# Rides: a bicycle, a kayak / canoe, ice skates (ride.ts)

`src/humanoid/ride.ts` stages these prompts for the whole clip:

- Bicycle: "ride a bicycle", "ride a bike", "go cycling", "pedal a bike", "go for a bike ride", "cycle down the road",
  "biking". "stand on the pedals" / "out of the saddle" always stands for a spell; otherwise 60% of the seeds do.
- Kayak: "paddle a kayak", "kayak", "go kayaking", "kayak across the lake".
- Canoe: "paddle a canoe", "row a canoe", "go canoeing".
- Ice skates: "ice skate", "go ice skating", "skate on the ice", "skate around the rink", "figure / speed skating".

These are left alone: "ride a horse" (mount.ts takes it, docs/mount.md) and any other ride that is not a bike, "bicycle kick", "bicycle crunches",
exercise / stationary / spin / indoor / gym bikes, motorcycles, motorbikes, unicycles, tricycles, bike shops / locks /
racks / lanes, "life / rinse / spin cycle", "skate by / past / over the issue", "skating on thin ice", roller / inline
skates, rollerblades, skateboards (board.ts), "hockey", "kayak through life", "kayak.com".

Off switches: `HUMANOID_BIKE=0`, `HUMANOID_KAYAK=0` (the canoe too), `HUMANOID_SKATE=0`. With all three set, every
clip recompiles byte-identical to HEAD (the 18 before-runs and the structural regression set,
`out/critic/eval/runs.json`).

## Why it broke (audit 1224, batch 3; UI-path runs seeds 7301-7306, `out/ride/before`)

- **Nothing to ride.** No bicycle, boat, paddle, skates or rink was drawn, and no module knew what riding one is. The
  router stitched poses: a `march` / `lean_forward` stand with the arms reaching ahead for the bike, a stand or floor
  sit with `twist_left/right` and swinging arms for the kayak, and lunges with arm poses for the skates. The clips ran
  5-9 s.
- **No travel.** The root moved 0.1-0.3 m (bike, kayak) and 0.7-1.1 m (skates) over the whole clip.
- **No action.** The bike's "pedalling" was a knee lifted 13-30 times a minute, with no circle and nothing under the
  feet. The kayak took 0 strokes (the trunk's twist stayed under 10 deg on 5 of 6 seeds, with no paddle and no side
  alternation). The skater made 0-15 "strides" a minute, all shuffles.
- The judge failed `balance` on all 6 bikes, `foot_sliding` on 5 of 6 skaters and 1 kayak, and `smoothness` on 1
  kayak.

## What it does

The body is solved per frame on door.ts's standing model (`solveDoorFrame`, fall.ts `solveBody` in its 'lift' mode),
as board.ts does. The vehicle's path is integrated from a speed and a heading-rate profile (`RidePath`), and the body
rides on it. ride.ts plugs into board.ts's run: compile.ts asks `boardRunOf(decision) ?? rideRunOf(decision)`, and
`boardSegment` calls `rideRoutine` for a ride sport. So every module after the board run skips a ride, the clip carries
a `clip.board` window, and selfcorrect.ts `boardPart` keeps every part. Times run at 30 fps keys. A one-frame spike in
an arm's solution (a branch flip and back) is replaced by its neighbours' blend (fencebowl.ts's despike).

### Bicycle (props.ts `RIDE_BIKE`; row [t, x, z, yaw, 0, 0, roll, crank, steer, wheel])

A step-through bike: 0.34 m wheels, 1.06 m wheelbase, 0.17 m cranks, saddle 0.87 m, bars 1.02 m. The wheels spin
with the distance travelled (`wheel` = distance / r). The cranks turn with the rear wheel through a 1.1 gear ratio, so
cadence follows speed: about 75 rpm at 2.8-3.1 m/s. The pedals stay level as the cranks turn. The bars turn about the
head-tube axis.

1. **The mount** (0-3.5 s). The bike stands at the rider's right, tipped 11 deg toward them. The hands go to the grips
   (150-800 ms). The right leg swings over the low frame (1000-1750 ms, a Bezier over the top tube). The right foot
   finds its pedal at the 2 o'clock spot (2050-2450 ms). The rider pushes off (2600 ms): the pedal goes down and the
   bike rolls and comes upright. The rider sits back onto the saddle (2750-3450 ms) as the left foot finds its pedal.
2. **Riding.** Seated, the balls of the feet stay on the pedals through the crank circle, with a little ankling (toes
   down over the top and back, flattest at the bottom). The knees rise and fall, the hands stay on the grips, and the
   trunk leans 33 deg. The ride has a gentle turn of 30-40 deg and back. The bars steer by atan(2 x axle x
   heading-rate / speed). The bike and rider lean by atan(v x heading-rate / g), into the turn.
3. **Standing** (60% of seeds, or when asked; 1.4 s). Off the saddle on the pedals, the trunk at 30 deg, the bike
   rocking 5 deg side to side under the rider.
4. **The stop.** The cranks ease to level (right foot forward) and the bike coasts for 500 ms. It brakes at 1.9 m/s²,
   the left foot comes off its pedal to the ground beside the bike (650 ms), the bike tips 6 deg onto that side, and the
   rider holds for 800 ms. Travel is 19.6-26.9 m. The clip is 12.5-14.7 s.

### Kayak and canoe (`RIDE_BOAT`; row [t, x, z, yaw, 0, 0, roll, cx, cy, cz, qx, qy, qz, qw])

- **Kayak** (3.8 m, red, a cockpit rim, a 2.1 m double paddle with its blades feathered). The paddler sits 8 cm over
  the hull floor with the legs forward: the heels on the floor 0.8 m ahead, the knees up. The right hand's keys over a
  two-stroke cycle give the stroke; the left hand plays them mirrored half a cycle later. The catch is near the feet
  (the lower arm long, the trunk wound 34 deg toward it, the top hand at eye height). The pull goes back to the hip as
  the trunk unwinds and the top hand pushes across. Then comes the exit, and the paddle swings over to the other side.
  There are 9-11 strokes at 52-58 a minute. The hull surges with each pull (+-14%), yaws about 1.8 deg away from the
  stroke's side and rolls 2 deg. It drifts by up to 10 deg over the clip. The shaft is drawn through the solved fists,
  so the hands never float off it.
- **Canoe** (4.6 m open canoe, green, with seats and thwarts; a 1.45 m single blade with a T grip). The paddler sits on
  the stern seat (28 cm) with the feet flat on the floor and the top hand on the T grip. J strokes go on the right at
  40-46 a minute: the catch ahead, the pull past the hip, the thumb turned down so the blade pries out at the end (the
  blade's turn about the shaft goes 0 -> 90 deg), and the blade feathered back low over the water.
- The scenery is water (a transparent sheet), a far shore of sand, and pines.

### Ice skates (`RIDE_SKATE`; one row per foot: the ankle's spot and the foot's turn)

White boots with steel blades, on a rink: an ice sheet, red / blue lines across it, and the boards along one side.

1. **Ready** (700 ms): into a crouch, the trunk leaning forward.
2. **Strides.** There are 8-10 strokes, the early ones quicker (640 ms -> 960 ms). Each push runs for 0.6 of the stroke,
   the blade going out to the side and back (0.42 m out, 0.3 m back) and turned out 42 deg. A glide follows on the other
   bent knee, with the pelvis shifting 13 cm over the support blade and sitting a little behind it as the trunk leans
   32 deg. The free blade lifts 7.5 cm, recovers under the body and lands at 1.25 of the stroke. The arms swing side
   to side across the body (the arm on the pushing side swings back). The heading curves gently 12-22 deg one way, then
   eases back.
3. **The stop**: a 1 s two-foot glide, then a hockey stop. The body and both blades turn 80 deg across the travel over
   520 ms and skid for 900 ms with the knees deep and the arms out. A hold follows.
4. Travel is 18.3-22 m at 2.3-2.5 m/s. The clip is 11.1-12.5 s.

## The judge (judge/checks.ts)

A ride's support only counts inside its `clip.board` window, the same window board.ts uses (`boardAt`). Inside it:

- **Bicycle.** A sole over a pedal's top, within its footprint (|lx| <= 7 cm, |lz| <= pedal length / 2 + 3 cm, no more
  than 2 cm under its top), is on that pedal (`pedalAt`; groundAt gives the pedal's top). It is judged for sliding in
  the pedal's own frame (`slideFrame` key `pedal_<side>`), so a foot going round with the crank is not a slide. The
  bike's two wheel contacts join the balance support (`rideSupport`), because a rolling bike is balanced by its
  steering.
- **Kayak / canoe.** The hull is a deck (the heels on its floor). The seat's corners (+-0.2 m about the boat's centre)
  join the balance support, since the seat carries the pelvis.
- **Ice skates.** No deck. The ground under every foot is the ice plus the blade's height (7 cm). A blade sliding on
  the ice on purpose is not judged as a planted foot, but only that ankle and only inside its glide window
  (`clip.board[].glides`: [side, t0, t1], made where the blade is on or within 3 cm of the ice while the skater moves
  or pushes; `bladeGlide`). Every other foot (a still foot at the start or in the hold, the other foot) is judged as
  usual.
- `dyn` windows (`hopAt`, moving support): the bike's mount to the stop (850 ms -> the stop + 450 ms), and the skater's
  first two pushes and the stop.
- bicycle / kayak / canoe / iceskates are not sittable seats (`NOT_SITTABLE`).

## Before -> after (seeds 7301-7306; `scripts/ride-metrics.ts`)

| | before | after |
|---|---|---|
| bike: prop / travel / speed | none / 0.1-0.3 m / 0.3-1.1 m/s | bicycle / 19.6-26.9 m / 2.74-2.94 m/s |
| bike: cadence | 13-30 knee lifts / min | 72-77 rpm (crank) |
| bike: foot to pedal / hand to grip | - | 0-0.1 cm median (max 6.3 cm as the left foot arrives at the mount) / 0.1 cm |
| bike: judge | balance fails 6/6 | all pass |
| kayak: prop / travel | none / 0.2-0.3 m | kayak + paddle / 12.4-16.9 m (1.2-1.4 m/s) |
| kayak: stroke rate / trunk twist p95 / side alternation | 0 / 5-36 deg / - | 52-58 / 26.6 deg / 1.0 |
| kayak: hands to the shaft | - | 0.1 cm |
| kayak: judge | smoothness 1/6, foot_sliding 1/6 | all pass |
| skates: prop / travel | none / 0.7-1.1 m | skates + rink / 18.3-22 m (2.3-2.5 m/s) |
| skates: strides / glide share / push angle | 0-15 / min / - / - | 73-76 / min / 0.6 / 59 deg |
| skates: judge | foot_sliding 5/6, feet_grounded 1/6 | all pass |

All 18 after runs pass every judge check (hard checks, smoothness, balance, foot_sliding, feet_grounded, timing).

## Rough edges

- The bike's rider is a fixed size for a fixed bike: no frame size, no gears, no shifting.
- Standing on the pedals keeps the balls of the feet within 2-3 cm of the pedal tops, not exactly on them.
- The kayak's top hand crosses the face in the front view at the end of each pull, and the shaft is steep (a
  high-angle stroke). The hands sit 2-6 cm from their planned spots on the shaft (the shaft is drawn through them).
- The canoe always strokes on the right.
- The skater's blades tip 2-4 cm off flat at the far end of a push (the ankle at its range). The push goes more
  sideways (59 deg off straight back) than the 45 deg of a recreational skater, because the leg's reach limits how far
  back it can go at this crouch. There are no crossovers.
- No collision with the scenery. The water is a flat sheet with no wake or splash.

## Files

`src/humanoid/ride.ts` (words, numbers, programs, the frame loop), `src/humanoid/props.ts` (`RIDE_BIKE` / `RIDE_BOAT`
/ `RIDE_SKATE`, `rideMesh`, `rideScenery`, `rideSeatPose`), `src/humanoid/board.ts` (the ride sports in its types),
`src/humanoid/compile.ts` (`boardRunOf ?? rideRunOf`, `boardSegment`), `src/humanoid/direct/selfcorrect.ts`
(`boardPart`), `src/humanoid/judge/checks.ts` (`pedalAt`, `rideSupport`, `bladeGlide`), `scripts/ride-metrics.ts`,
`tests/humanoid/ride.test.ts`.
