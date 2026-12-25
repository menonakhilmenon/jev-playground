# Mounts: a car, a horse, a lasso (mount.ts)

`src/humanoid/mount.ts` stages these prompts for the whole clip:

- Car: "drive a car", "drive", "steer a car", "go for a drive", "drive to work / home", "driving down the highway",
  "take the car for a drive", "test drive a car", "behind the wheel", "turn the steering wheel", "drive a race car /
  convertible", "go on a road trip".
- Horse: "ride a horse", "horseback riding", "gallop on a horse", "ride a pony", "go horse riding", "mount a horse",
  "trot on a horse", "ride a horse like a cowboy", "equestrian".
- Lasso: "swing a lasso like a cowboy", "swing a lasso", "lasso a cow", "twirl a lasso", "throw a lasso", "rope a
  calf", "spin a lariat", "calf roping", "swing a rope like a cowboy". If the prompt has a lasso and a horse ("swing a
  lasso on a horse"), the lasso wins and the roper stands on the ground.

These are left alone, and the tests cover each one:

- Drive look-alikes: "drive a hard bargain", "drive a nail", "hard / flash / four-wheel drive", "drive me crazy", "a
  golf drive", "drive the ball down the fairway", "drive sales", "drive the point home", "a charity drive",
  "screwdriver", "drive-thru", "drive cattle", "steer clear", "steer the conversation".
- Other vehicles and the car as an object: "drive a bus / truck / boat" (a bus and a truck have a different cab, so
  they are left for later), "steer a boat", "ride in a car" (a passenger), "wash / fix / push the car".
- Test drives: "test drive a car" and a bare "test drive" are staged. "test drive the new software" is left alone,
  because the car word is missing and a software context word is there.
- Horse look-alikes: "horse around", "hold your horses", "a dark horse", "horse stance", "pommel horse", "horsepower",
  "sea horse", "do the horse riding dance" and Gangnam Style (a dance, which dance.ts / the cards keep).
- Horses that are not ridden: "feed / brush / lead a horse", "bet on a horse", "draw a horse", "fall off a horse".
- Other riding: "rocking horse" and "ride a rocking horse" (a toy with a different motion), "ride a bull / camel /
  donkey", and a bare "gallop".
- Lasso look-alikes: "lasso tool" and "use the lasso tool in photoshop", "lasso regression", "watch ted lasso", the
  lasso dances (YMCA, Gangnam, Macarena, "... style": the cards keep cycles.ts's overhead circle there), "swing a rope"
  without a cowboy / rodeo / cattle word, "jump / skip / climb a rope", and "pretend to / mime swinging a lasso" (a
  mime has no rope).

Off switches: `HUMANOID_CAR=0`, `HUMANOID_HORSE=0`, `HUMANOID_LASSO=0`. With all three set, the 18 before decisions
recompile byte-identical to HEAD. The structural regression set (`out/critic/eval/runs.json`, including the YMCA
dances) is byte-identical to HEAD with the switches both off and on.

## Why it broke (audit 1225, batch 2; UI-path runs seeds 8301-8306, `out/mount/before`)

- **Nothing carried the body.** No module claimed a car, a horse or a lasso, so the router stitched poses.
  - "drive a car" stood with both arms straight out ahead and a small twist. There was no seat, no wheel and no pedal,
    and 0.2 m of travel in 4.2-7.0 s.
  - "ride a horse" was a stand or a half squat (hips 0.75-0.95 m) with the hands forward. There was no horse and no
    straddle, and the judge failed `foot_sliding` on 5 of 6 seeds and `balance` on 2.
- **The lasso never circled.** The decision model picks a static pose for the arm: `raise_overhead`, or a custom
  "circle the raised right arm" pose. cycles.ts's overhead circle (`overheadCircleArm`, the Gangnam lasso) is reached
  only through a beat's `alternate.circle`. Only a move card (anchor/stage.ts) or a structural edit sets that, and none
  of the 6 decisions had one. So the wrist turned round the head 0-0.19 times on 5 seeds and 0.79 times the wrong way
  (clockwise) on one, in 4.6-6.3 s. The judge failed `smoothness` on 4 of 6 seeds.

## What it does

The body is solved per frame on ride.ts's frame loop (`rideFrames`, which this change splits out of `rideRoutine`
unchanged). That loop runs on door.ts's standing body model, fall.ts `solveBody` in 'lift' mode.

- compile.ts asks `boardRunOf ?? rideRunOf ?? mountRunOf`, and boardSegment calls `mountRoutine`.
- The prop is a board seat (`clip.seats[].board`, kinds `car` / `horse` / `lasso`, seat kinds `car` / `horse` /
  `roping`). Each one carries a per-frame row that mountprops.ts poses: `MOUNT_ROW`, [t, x, z, yaw, y, pitch, roll,
  scalars, points, dirs].
- ride.ts's frame (`RF`) gains `headYaw` / `headRoll`, used for the shoulder check, and the prog gains `post`, a
  per-frame joint override used for the lasso arm. Both are optional, so rides and boards compile as before.

### Car (`MOUNT_CAR`; row [..., wheel, steer, spin, gas tilt, brake tilt])

The car is an open right-hand-drive roadster. The fixed cameras look from the character's right, so the driver's side
faces the camera, and that door is lower (0.78 m) so the driver can be seen.

- **Seat and grip.** The driver sits on the cushion with the trunk reclined against the seat back. Both fists are on
  the rim at 10 and 2 (clock angles -60 / 60).
- **Pull-out.** A glance at the rear-view mirror, then a shoulder check over the right shoulder: the head turns 82 deg
  from the heading and the trunk 16 deg. The right ball presses the gas pedal down and the car pulls out with a small
  wheel turn.
- **The bend, taken push-pull.** One hand pulls the rim down its side while the other slides up its own side, then
  the other pushes up, so the hands never cross. The wheel turns 120-132 deg, holds, and unwinds the same way.
- **Stop.** A glance at the door mirror, then the right foot lifts over to the brake and the car stops.
- **Path.** The path is integrated from the speed and the steering: yaw rate = v tan(wheel / 15) / 2.7 m. The car
  covers about 50 m at up to 8.5-9 m/s on a road ribbon with a dashed centre line and trees.

### Horse (`MOUNT_HORSE`; row [..., walk / trot / canter weights, stride phase, speed, period, rein fists, balls])

- **The prop.** A bay with a saddle and saddle pad, stirrups on leathers, a bridle and reins.
- **The rider.** The rider sits astride: each leg is solved with the knee out round the barrel (the knees stay at
  least 28 cm from the centre line) and the ball of each foot on its stirrup tread. Each fist holds a rein, drawn from
  the bit to the fist.
- **The gaits.** Halt, then walk (4-beat, 1.6 m/s), trot (3.4 m/s), canter (3-beat, 5.4 m/s), back down to a walk,
  halt.
  - At the trot the rider posts: the pelvis rises 8.4 cm out of the saddle and sits once a stride.
  - At the canter the seat rocks with the horse.
- **The horse's legs.** mountprops.ts `horseLegs` poses them per frame from the stride phase. Each hoof is planted
  through its stance, and the body bobs, pitches and nods with the gait. The rider's pelvis follows the saddle.
- **Pat and path.** On the walk back down, the left hand pats the neck. The seed moves the trot's end and the canter's,
  by -250..250 ms and -150..200 ms. The horse travels about 30 m along a fenced track with a gentle bend.

### Lasso (`MOUNT_LASSO`; row [..., state, loop radius, honda spin, slack, the fists, loop centre, dummy, loop axes])

- **Ready.** The roper stands with the loop hanging at the right side and the coils in the left fist.
- **The swing.** The right hand rises past the face into cycles.ts's overhead circle: `circleTarget` for
  `{size: 'big', carrier: 'mixed'}` with `CIRCLE_POLE`, the same hand path as the Gangnam lasso card's
  `overheadCircleArm`. Here the path is solved per frame by anatomy/reach.ts `reachArm`, carrying the swivel over from
  frame to frame, so the raise, the circle, the throw and the pull back are one continuous hand path. An earlier
  version blended into a separately solved throw arm and popped the wrist 30 cm.
- **Rate and direction.** The phase is integrated: the rate ramps up to 1.15-1.3 rev/s and the throw lands on a whole
  loop plus 0.35. The loop opens from 0.32 m to 0.78 m, trails the hand by 28 deg, and turns counterclockwise seen from
  above (a right-handed roper).
- **The throw and the pull.** The throw comes forward over the right shoulder. The loop flies out ballistically to
  the roping dummy (a bale with a steer head and horns, 3.6 m ahead), spinning a half turn, and drops over the horns.
  The pull back draws it tight, with the rope taut from the fist, and the pose holds.
- **The judge's dyn window.** The throw and the step into it sit in a dyn window.

## The judge (judge/checks.ts)

- **Support.** The car's floor (0.28 m) and the horse's stirrup treads are each mount's deck (`deckAt`, BOARD_PROPS
  `top`), so the feet resting there are grounded and do not slide. The seat (the car's cushion, the saddle) counts as
  balance support through `rideSupport`: corners ±0.2 m across, -0.24..0.2 m along. The roper stands on the floor.
- **NOT_SITTABLE.** `car` / `horse` / `roping` are added to NOT_SITTABLE, because the seat support comes through the
  board window instead.
- **Smoothness.** `mountShift`: inside a car or horse board window, smoothness judges the joints relative to the
  vehicle, taking the vehicle's travel off the joint pops and the accelerations. A canter at 5.4 m/s or town driving
  at 9 m/s is not a joint moving at 5 m/s. Every other clip is judged as before.

## Before -> after (seeds 8301-8306; `scripts/mount-metrics.ts`)

| | before | after |
| --- | --- | --- |
| car: prop / clip | none; 4.2-7.0 s | roadster, seated on the cushion (0 cm); 11.8-12.1 s |
| car: travel | 0.2 m | 48.8-51.5 m, top 8.5-9.0 m/s |
| car: wheel / hands | no wheel | 10 and 2 at rest; turned -8..120-132 deg push-pull; fists 0.2-0.3 cm off the rim (max 3.0) |
| car: looks / pedal | - | mirror, shoulder check 82 deg, door mirror; the right ball on the gas / brake (0 cm) |
| horse: prop / clip | none; 4.9-8.7 s | bay with saddle, stirrups, reins; 11.6-12.3 s |
| horse: seat | standing / half squat (hips 0.75-0.95 m) | astride (hips 1.56 m), knees 28 cm out, feet on the treads (0.1-0.2 cm), fists on the reins (0.1 cm) |
| horse: gaits | - | walk 4.1 s, trot 3.0-3.4 s, canter 2.3-2.6 s; posting 8.4 cm, about 1 rise a second |
| horse: travel | 0.1-0.2 m | 29.4-32.0 m, top 5.4 m/s |
| lasso: wrist turns overhead | 0-0.19 (one seed 0.79, clockwise) | 6.07-7.07, counterclockwise, 1.06-1.17 rev/s over 5.3-6.7 s |
| lasso: loop / throw | no rope | loop opens to 0.78 m; thrown 3.8 m, caught on the horns 6/6 |
| lasso: clip | 4.6-6.3 s | 10.5-11.9 s |
| judge fails (hard + smoothness, balance, feet_grounded, foot_sliding, timing) | car 0/6; horse foot_sliding 5/6, balance 2/6; lasso smoothness 4/6, foot_sliding + balance 1/6 | 0/18 |

The variants pass on the before decisions with the prompt swapped: "drive", "steer a car", "go for a drive",
"horseback riding", "gallop on a horse", "ride a pony", "swing a lasso", "lasso a cow", "twirl a lasso".

## Rough edges

- **Framing.** The render cameras are fixed round the clip's bounds, and stage.ts widens them per mount: car 1.3 m,
  horse 2.5 m, lasso 3.0 m.
  - The car (stage.ts `CAR_VIEW`, off with `HUMANOID_CAR_VIEW=0` for the old 1.9 m fixed view):
    - The frame is 1.3 m wide round the driver and aims at the chest.
    - The views turn with the car's heading (`mountViewYaw`, the mean over +-400 ms), on both the render page and
      the dashboard viewport.
    - The front-3/4 view is raised (0.3 x the distance) to look into the cabin.
    - Before this, after the bend the fixed front view saw the grille head-on and the car filled the frame. Now the
      driver's upper body and the wheel stay in view through the whole clip (`out/mount/sheets/drive_a_car_after.png`).
    - The windscreen's frame still crosses the driver's arm in the front-3/4 view.
  - The lasso's dummy is at the frame's edge: the rope is seen running out to it, but the catch on the horns is
    mostly off-frame. Framing the whole 3.6 m throw made the roper too small to read.
- **No lasso on horseback.** A horseback lasso stands on the ground, and the car is always the same roadster.
- **Posting rate.** The metric counts about 1 rise a second over the trot window, ramps included. The planned rate is
  one rise a stride (about 1.4 a second at the full trot).
- **Gait timing.** The horse's footfalls are planned, not simulated. The canter has no lead change and the walk-trot
  transitions are blended.

## Files

- `src/humanoid/mount.ts`: words, timings, the car / horse / lasso programmes, `mountRoutine`.
- `src/humanoid/mountprops.ts`: the meshes, scenery, per-frame posing, the row layout, and the horse's gait.
- `src/humanoid/ride.ts`: `rideFrames` split out; `RF.headYaw` / `headRoll`; `RProg.post`.
- `src/humanoid/board.ts`, `src/humanoid/compile.ts`, `src/humanoid/props.ts`, `src/humanoid/direct/selfcorrect.ts`,
  `src/humanoid/judge/checks.ts`, `src/humanoid/stage.ts`.
- `tests/humanoid/mount.test.ts`, `scripts/mount-metrics.ts`.
