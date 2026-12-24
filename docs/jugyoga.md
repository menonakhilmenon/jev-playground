# Juggling, yoga balance poses and a jacket (jugyoga.ts)

`src/humanoid/jugyoga.ts` stages these prompts for the whole clip:

- Juggle: "juggle", "juggle three balls" (and "juggling", "juggles with three balls", "juggle some balls
  skillfully").
- Tree pose: "do the yoga tree pose", "tree pose", "stand on one leg yoga" (and "yoga tree", "vrksasana", "yoga
  balance on one leg", "hold a tree pose for a photo").
- Warrior II: "warrior two", "warrior pose" (and "warrior 2", "warrior ii", "yoga warrior", "virabhadrasana").
- Jacket: "put on a jacket", "put on your coat" (and "put your jacket on", "slip on a leather jacket", "don a
  blazer", ...); "take off your jacket" (and "take your coat off", "remove the jacket").

"on the left leg" / "left hand" mirror them. These are left alone: "juggle work and family", "juggling
responsibilities", "juggle two jobs" (a juggle followed by an object other than balls / beanbags), "juggling act",
"family tree", "warrior one" / "warrior three", "weekend warrior", "jacket potato", "dust jacket", "straitjacket",
"life jacket", "a coat of paint", "coat hanger", plain "stand on one leg" (hop.ts's balance keeps it), "climb a tree".
Prompts that walk, run, dance, sit, lie, drive, cycle, swim, fall or crawl go to the router. In compile.ts the run
comes straight after robot and swim, ahead of the other staged modules (hop.ts would otherwise take "stand on one leg
yoga" for its plain balance).

Off switches: `HUMANOID_JUGGLE=0`, `HUMANOID_YOGA=0`, `HUMANOID_JACKET=0`. With all three set, the 60 before runs
(`out/jugyoga/before`) recompile byte-identical to HEAD (dcff143). With them on, 340 other modules' runs (ball, hop,
groom, react, fisharch, board, chores, door, greet, gym, marchpray, exercise, phone) compile identical to the
switches off, and the structural regression set (`out/critic/eval/runs.json`, 19 files) is byte-identical to HEAD.

## Why it broke (UI-path runs seeds 5901-5906, `out/jugyoga/before`)

None of the staged modules caught these prompts, so the beats' pose picks acted them out:

- **Juggle:** `beckon` arms on a `lean_forward` / `look_down` spine: the hands idle at the waist, no balls, no
  throws.
- **Tree pose:** `raise_overhead` arms on standing legs, or a `kick_right` / custom "stand on the left leg" pose: the
  raised foot kicked back behind the body (60-78 cm from the inner thigh), the knee not turned out (-0.3 deg), the
  standing knee soft (164-168 deg). "stand on one leg yoga" went to hop.ts's balance: the knee up in front, arms out.
- **Warrior II:** `lunge_left` with `arm_out_side` (a forward lunge, the feet 0.81-0.95 m apart in line, the front
  knee 118-155 deg, the front foot not turned out, the arms 5-13 deg off level); "warrior pose" got `stand_wide`
  with `cross_chest` arms (the knee 168-173 deg, the feet 0.6 m apart).
- **Jacket:** `reach_forward` then `arm_out_side` (a reach and a T-pose), or `cross_chest` then `swing_back`: no
  jacket, no sleeves. One of six "put on a jacket" runs failed the hard checks and smoothness.

## What it does

Each clip is solved per frame (30 Hz) on door.ts's standing body model (`solveDoorFrame`: the feet planted, lifted or
stepping; the pelvis shifted, dropped, leaned, rolled, twisted, yawed), the head aimed first (handlook.aimHead, with
offsets on top), then both hands through table.ts's grip solve (per-hold goals in the chest / hips / head frames of
the posed body, or a per-frame goal; names starting `!` skip the grip search so the hand doesn't jump between grips).
Arm-solution flips away from the fast windows are eased afterwards; the first 300 ms blend from the previous pose.

### Juggle (11-13 s)

A three-ball cascade (ball.ts's held `ball` record, `ballAt` / `ballObject`; three beanbag colours with seams). The
balls start 2 + 1 in the hands (the 2-ball hand holds one on the palm and one on the heel of the hand). Throws
alternate hands every b = 11 or 12 frames (367 / 400 ms) with a dwell of 8 / 10 frames, so each flight is 3b - D =
833 / 867 ms (Shannon's (F + D) H = (V + D) B for 3 balls, 2 hands). That is 2.5-2.7 throws per second in all,
1.25-1.37 per hand: the brief asked for 2.5-3 throws/s per hand, which with 3 balls means flights of 0.33-0.6 s and
apexes 13-45 cm over the release point, i.e. under the chin; peaking 20-30 cm over the head needs ~0.85 s flights, so
the rate is read as the total. The hands scoop in small loops in the pelvis frame (caught 23.5 cm out, carried down
9 cm and in, thrown from 10.5 cm out, back out over the top), palms up, elbows bent by the body at waist-chest height.
A ball sits on its palm from catch to throw (its centre set from the solved palm per frame: no miss); its flight is
the exact parabola between the solved hand points of its throw and its catch frame. The eyes go up to the apex while
juggling. At the end the last three are caught (2 + 1) and the hands lowered.

### Tree pose (12-12.6 s)

The weight onto the standing leg (the pelvis 10.5 cm over its foot, the standing leg straightened to 175 deg by
raising the pelvis and re-solving it with gait.solveLeg), the raised foot slid up the inside of the standing leg
(ankle, calf, knee, thigh) to the inner thigh 35-50% of the way to the knee, the knee placed on the circle the thigh
and the shin leave (chair.aimLeg) toward the turned-out direction. The turnout is searched once for the deepest
anatomically feasible pair (turn, drop) and the frame projected onto the feasible set (anatomy/feasible.ts); the
pelvis opens 12 deg toward the raised side with the chest counter-twisted. The hands go to prayer at the chest
(1.6-2 s), up overhead (2.6-3.4 s), back to prayer, then the foot comes down. A slow ankle sway rides on top.

### Warrior II (10.6-11.1 s)

The front foot steps out to its side (1.12-1.18 m stance) and turns out on its heel, the back foot turns in 12 deg,
the pelvis opens 45 deg toward the front leg with the chest counter-twisted to face ahead, the arms rise level to a
T (palms down, the front arm over the front leg), the pelvis drops and moves over the front foot so the front shin is
vertical and the knee ~104 deg (the depth is the one at which the back leg still reaches its foot), the gaze goes over
the front hand. Both legs are re-solved onto their planted feet each frame (door.ts's soft model let the front ankle
drift 8 cm under the hip's abduction limit). Held with two breaths, then back up, the arms down, the feet turned
back and stepped together.

### Jacket (12.2-12.4 s)

A coat stand (props.ts `coatStandObject`, seat kind `coatstand`, not sittable) beside the second hand, the jacket on
its hook. The second hand reaches over (the body turning to it), takes the jacket by the collar and brings it round in
front; the first hand finds the dropped armhole and slides down the sleeve (fingers leading) until the hand comes out
of the cuff; the second hand passes the collar over the back of the neck and lets go, drops down its side and reaches
back into the hanging second armhole and down its sleeve; a shrug of both shoulders settles it, both hands tug the
lapels twice, then one hand pulls the zip from the hem up to the chest while the other holds the hem. "take off"
plays the same backward (the jacket ends on the hook).

The jacket is a cloth prop of 27 points per sample (carry.ts / props.ts held `jacket`): a body panel of 3 rows (the
collar line and the chest's widest in the chest frame, the hem in the hips frame) x 7 columns (lapel, front, side
seam, the back of the neck, mirrored), and two sleeve centre lines (shoulder, elbow, cuff). Each point is scheduled
from the hook, to the hand, to the dropped position behind the shoulders, to the worn position as its sleeve goes on;
a sleeve's points slide onto the arm bones cuff first. props.ts `jacketObject` / `jacketPose` draw it as a
subdivided surface with a raised collar and two tapered tubes (radius 7 / 5.9 / 5 cm), the fronts closing behind the
zip pull as it passes.

## Judge

Only warrior II moves over its support on purpose (the step out to 1.15 m, the turn on the heels, the step back): its
clip.jugyoga window has `dyn` and checks.ts `hopAt` treats it as a moving-support window (no balance check inside,
like react.ts / phone.ts). The tree's one-leg hold, the juggle and the jacket are balance-checked as usual and pass.
The coat stand is listed in `NOT_SITTABLE`.

## Metrics (`scripts/jugyoga-metrics.ts`)

`npx tsx scripts/jugyoga-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]`

- juggle: `miss` (cm, max: the ball centre against its palm seat at every throw and catch), `rate` / `perHand`
  (throws/s, first to last throw), `apex` (cm over the head's top, median), `drops` (balls that go under 0.5 m or end
  off a hand), `gaze` (deg, the head's pitch up against the chest at the flights' peaks);
- tree: over frames with one ankle ≥ 25 cm off the floor: `thigh` (cm, the raised sole's centre to the standing
  thigh's surface), `turnout` (deg, the raised thigh's direction against the chest's forward), `stand` (deg, the
  standing knee), `upMs`, `overheadMs` (both wrists over the head);
- warrior: over the frames within 3 cm of the lowest pelvis with the feet ≥ 0.9 m apart: `knee` (deg, front),
  `overAnkle` (cm, the knee off the vertical over the ankle), `armTilt` (deg, the worse arm line off level),
  `armLine` (deg, the two arms off one line), `stance` (m), `turn` (deg, the front toe's yaw from forward);
- jacket: inside the `on` phase, `sleeveCm` / `sleeveDeg` (the max distance / angle of the sleeves' points to the
  arm bones), `phases`.

| prompt (6 seeds) | before | after |
| --- | --- | --- |
| juggle / juggle three balls | no balls; beckon arms | 3 balls, miss 0.1 cm, 2.5-2.73 throws/s (1.25-1.37 per hand), apex +19.8-26.5 cm, 0 drops, gaze 30-36 deg |
| do the yoga tree pose / tree pose | thigh 60-78 cm, turnout -0.3 deg, stand 165-168 deg | thigh -0.1-0.2 cm, turnout 69-75 deg, stand 174.9 deg, up 7.9-8.5 s, overhead 3.3-4 s |
| stand on one leg yoga | hop balance: thigh 24 cm, turnout -0.7 deg, stand 163 deg | as the tree |
| warrior two | knee 118-155, stance 0.81-0.95 m, turn 3.5 deg, arms 5-13 deg off level | knee 104-105, over the ankle 2.5 cm, stance 1.12-1.18 m, turn 44 deg, arms 0.6 deg off level, 1.6 deg off line |
| warrior pose | knee 168-173, stance 0.6 m | as warrior two |
| put on a jacket / your coat | no jacket; 1 of 6 failed hard + smooth | jacket on in 8 phases, sleeves 0.1 cm / 0.2 deg off the arms |
| take off your jacket | no jacket | jacket off and hung up, sleeves 0.1 cm / 0.2 deg |

All 60 after runs pass the hard checks, smoothness and every other judge check.

## Rough edges

- The tree's turnout is ~70-75 deg against the chest (65 against the pelvis): the rig's hip external rotation limit
  (anatomy twistRange) stops it short of a dancer's 85-90.
- The warrior's front foot reaches ~44 deg against the start's facing, not 90: the hip twist (±40) on top of the
  pelvis opening (45) with the knee tracking the foot. It reads as turned out but not square to the side.
- The juggling rate is 2.5-2.7 throws/s in all (see above), deterministic per beat length (two variants).
- The jacket is a scheduled point cloud, not simulated cloth: it doesn't swing with momentum, the hanging sleeves are
  straight tubes, and a small patch of the shoulder ball can show through at the seam in close-ups.
- "take off" is the putting-on played backward, so it ends with an unzip / lapel touch at the start rather than a
  separate unzip gesture, and the hanging-up reach is the pick-up reversed.

## Sheets

`out/jugyoga/sheets/{juggle,do_the_yoga_tree_pose,warrior_two,put_on_a_jacket,take_off_your_jacket}_{before,after}.png`
(front34 and side; the jacket with `--closeup`).
