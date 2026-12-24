# A crawl, a climbing wall and a breakdance windmill (floorwall.ts)

`src/humanoid/floorwall.ts` stages these prompts for the whole clip:

- Crawl: "crawl under a laser beam", "army crawl" (and "commando crawl", "belly crawl", "crawl on your belly"), "crawl
  on hands and knees", "crawl under a fence", "crawl like a baby".
- Climbing wall: "rock climb up a wall", "climb a climbing wall", "go bouldering", "rock climbing".
- Windmill: "breakdance windmill", "do a windmill", "breakdance", "do the windmill dance move". "break dancing in the
  rain" is staged as well.

These are left alone: "pub crawl", "traffic crawl", "skin crawl", "crawl into bed", "climb the corporate ladder",
"climb down from an argument", "climb a rope" (fencebowl.ts), "climb a ladder" / "the stairs" (stairs.ts), "a
windmill on a farm", "tilting at windmills" and "arm windmills".

In compile.ts, floorwall.ts rides on fencebowl.ts's run: `fwRunOf(decision) ?? flwRunOf(decision)`, and `fwSegment`
hands a `FlwRun` to `flwSegment`. selfcorrect.ts keeps every part on its beats (`flwPart`).

Off switches: `HUMANOID_CRAWL=0`, `HUMANOID_CLIMBWALL=0`, `HUMANOID_WINDMILL=0`. With all three set, the structural
regression set compiles byte-identical to HEAD (see Checks).

## Why it broke (UI-path runs seeds 7601-7606, `out/floorwall/before`)

No staged module caught these prompts, so the beats' pose picks acted them out:

- **Crawl:** `lean_forward` / `crouch` picks gave a crouch walk. The hips were under 0.6 m for 0-2.4 s, and the body
  travelled 0-0.34 m with no hands on the floor. There was no prop.
- **Climb:** the router picked raised arms over standing legs, so it was a reach with both feet on the floor. The hips
  rose 0-9 cm. There was no wall and no holds.
- **Windmill:** the anchor-card poses (`windmill`, `breakdance_windmill`) were standing arm swings and crouches.
  Nothing went down on the floor and nothing rotated.

## How it works

Each staging is a program of timed pieces solved per frame (30 fps keys). It uses acro.ts's `solveSpec` on fall.ts's
body model (`stand`, `blendBodies`, the legs planted or aimed, the arms as hand targets or directions). The shared
pieces are:

- `downToFours`: squat with the hands down, the knees lowered over tucked toes, the hands walking out under the
  shoulders, the feet laid on their tops.
- `upFromFours`: toes tucked, the hips back over the feet, the hands walking back (`back`), a squat, then stand.

### Crawl (`foursProg`, `armyProg`)

- **Hands and knees:**
  - The gait is diagonal: phase offsets are lh 0, rk 0.05, rh 0.5, lk 0.55. Each limb swings 42% of a 1 s cycle.
  - Strides are 0.40-0.44 m, for 2.3-2.6 m of travel.
  - The pelvis rides over the four limbs' mean, with a small roll, a shoulder counter-twist and a head bob. The head is
    up (neck -34°).
  - "under a fence" / "under a bar" puts a `crawl_bar` prop (0.95 m bar, with a mesh panel for a fence) over the
    middle of the path.
- **Army / laser crawl:**
  - The body goes down to fours and then onto the belly.
  - Each half-cycle (700 ms) one forearm reaches 0.38 m ahead and is then held fixed in the world while the body
    drags past it. The opposite knee draws up at the same time.
  - The drags are 0.28-0.32 m, for 2.0-2.3 m of travel. Then the body presses up to fours and stands.
  - "laser" puts three red `laser_beams` at 0.56-0.62 m, tilted up to ±4°. They span from ahead of the head at the
    start to well behind where the body gets up again, so it stands on the far side.

### Climbing wall (`climbProg`)

- **Setup:**
  - The wall is laid out ahead and then turned 180°, so the front camera sees the climber's back and the holds.
  - The climber turns round in two quarter turns. Each step is weight-first and the foot clears the floor.
- **Moves:**
  - Each move changes one limb, so three stay on holds: two hands onto the first holds, the trailing foot, then the
    lead foot (the pull-on).
  - Three cycles follow. Each is: trailing foot up 0.55 m, lead foot up (the hips sit back from the wall), then a
    stand-up as the lead hand reaches, then the trailing hand.
  - The head looks at each next hold.
- **Holds:**
  - Hands grip palm-to-wall with the fingers over the hold. The toes sit on holds with the feet turned out 32°.
  - The route's holds are one colour, with other holds scattered around them.
- **Top and drop:**
  - The lead hand arcs over the edge and turns palm-down onto the top (the top-out touch). The climber then looks
    down over the shoulder.
  - The feet come off the wall into a hang under the hands. The hands release into a gravity fall onto a thin pad.
  - The landing follows a velocity-matched Hermite curve down to a 0.6 m crouch, with the arms coming forward. Then
    the climber stands.
- The hips rise 2.0 m.

### Windmill (`windmillProg`, `wmBody`)

- **Toprock:** two cross-steps forward and back (weight first, then the foot), arms bent in front.
- **Way down and kick-in:** down to fours, then a kick into the chest-down windmill pose.
- **Body pose in the rotation:**
  - The chest point C stays on the floor. The hips are raised 32° along the azimuth ψ.
  - The body rolls ρ about its own line, with ψ = ψ0 + (ρ − 180°), so the shoulders roll round over the floor:
    3.9 turns in about 0.88 s each, with a quick build-up and a slow-down.
  - The legs are a V of 46° each. The floor-side leg closes in and the upper leg opens, so the V scissors.
  - The neck bends toward world up so the head stays off the floor.
- **Arms in the rotation:**
  - Each hand pushes on the floor square beside the chest on the chest-down half (left ρ 140-175°, right ρ
    185-220°), held fixed while down. Otherwise it is held out to its side.
  - The arms use one wrist target. A two-bone solve places it with the elbow toward world up, and the result is set as
    chest-frame directions. The hand-target solve's elbow swivel flipped as the body turned over.
- **Freeze and get-up:** a baby freeze rolled onto the side, the knees tucked and both hands down under the body, held
  1 s. Then back to fours (the hands stepping under the shoulders) and up.

## The judge (checks.ts)

The windows are recorded in `clip.floorwall` (`ClipFlw`).

- **floor** (crawl down→up, windmill down→up): the body is on its hands, knees, forearms, back or shoulders.
  - `feet_grounded` and `foot_sliding` skip these windows.
  - `balance` counts as support every part within `contactHeightM` of the floor (`flwFloorSupport`: the shoulders,
    spine, chest, neck, head and ankles, on top of the low joints it already counts). It also counts a tucked toe.
- **hang** (climb: first foot off the floor → landing): the climber hangs on the wall's holds by hands and feet.
  `feet_grounded`, `foot_sliding` and `balance` skip these windows, like the rope's hang window.
- **dyn** (windmill kick-in → freeze; climb landing impact): acro limits apply (`acroJointSpeed`, `acroAccel`, bone
  rate), and `balance` is skipped.
- **drop** (climb: release → landing): `fallJointSpeed` applies.

The new props (`laser_beams`, `crawl_bar`, `climb_wall`, `break_mat`) are not sittable.

## Metrics (`scripts/floorwall-metrics.ts`, UI-path runs seeds 7601-7606, min / median / max)

| | before | after |
|---|---|---|
| crawl travel (m) | 0 / 0.02 / 0.34 | 2.82 / 2.87 / 2.93 |
| crawl time low (ms) | 0 / 360 / 2440 | 11000 |
| crawl contralateral share | 0 / 0 / 1 | 0.94 / 1.0 / 1.0 |
| beam clearance (cm) | n/a | 4 / 5.5 / 9 |
| climb hip rise (m) | 0 / 0.01 / 0.09 | 2.0 |
| limbs on holds (mean, hips > 1.3 m) | 0 | 3.0 |
| limb-to-hold distance (cm, median) | n/a | 4 |
| windmill turns | 0 | 4.0 (3 full turns + the kick-in and the roll into the freeze) |
| windmill leg spread (deg) | 0 | 92 |
| windmill support height (cm, median lowest of shoulders / chest / spine / wrists) | n/a | 11 |
| duration (s) | 4.5-8.7 | 13.0-14.5 |

All 18 after runs pass every hard check, smoothness, balance, feet_grounded, foot_sliding and timing. So do the
variant prompts in `out/floorwall/var` (2 seeds each).

## Rough edges

- The windmill is a kinematic approximation. The chest point is fixed, so the body circles round it instead of
  travelling. The free arms are held out to the side and do not swing round. The rotation is 3 full turns plus the
  kick-in.
- The climb's crash pad is 2.5 cm thick, so the landed feet stay within `groundedTolM`. A real pad is thicker. The
  route is a fixed ladder of holds (0.55 m apart) and there are no traverse moves.
- The crawl is a straight line. The laser beams sit at 0.56-0.62 m to clear a head held up. Real laser-maze beams can
  be lower, which needs a flatter head.
- Clips run 13-14.9 s. A long lead-in from the router's first beat ("go bouldering": 14.9 s) is close to the 15 s
  limit.
