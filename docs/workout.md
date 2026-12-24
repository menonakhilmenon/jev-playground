# Pull-ups, the trampoline and lunges (workout.ts)

`src/humanoid/workout.ts` stages these prompts for the whole clip:

- Pull-ups: "do pull-ups on a bar", "do pull-ups", "pull-ups" (and "pullups", "do 5 pull ups", "pull yourself up on a
  bar"); chin-ups: "do chin-ups", "chin-ups", "do a chin up". Pull-ups are done overhand and chin-ups underhand. If the
  words say "underhand" / "palms facing you", or "overhand", that grip is used instead. A count ("do three chin-ups")
  sets the reps (3-6, default 4).
- Trampoline: "jump on a trampoline", "bounce on a trampoline", "trampoline" (and "trampolining", "on the trampoline at
  the trampoline park"). "tuck" makes one of the top rebounds a tuck jump; without it the seed decides. Asking for 7 or
  more jumps gives a seventh rebound.
- Lunges: "do lunges", "walking lunges", "lunge exercise" (and "forward / reverse / alternating lunges", "do 8 lunges",
  "do walking lunges across the room"). "walking" travels forward one stride per rep, and "reverse / back" steps back.
  "arms at your sides" keeps the arms down; otherwise the hands go on the hips. A count sets the reps (4-8, default 6).
  "left leg" leads with the left.

These are left alone (tested in `tests/humanoid/workout.test.ts`):

- pull-up look-alikes: "pull up a chair", "pull up the car", "pull up your socks", "pull up a website", "pull up the
  map on your phone", "pull up next to the curb", Pull-Ups the diaper brand ("buy pull-ups diapers for the toddler",
  potty / training pants), "a pull-up resistor" (and banner / menu), "install a pull-up bar" (and buy / mount / fit),
  "keep your chin up", "chin up, buddy", and anything someone watches.
- trampoline look-alikes: "the trampoline effect" (a golf driver), "set up / buy / fold / move the trampoline", "fall
  off the trampoline", a slam dunk off one, and "watch the kids on the trampoline".
- **A flip, somersault or backflip on a trampoline is left to acro.ts (decided).** This module bounces upright and has
  no rotation.
- **"Trampoline park" is staged (decided).** People at a trampoline park bounce on a trampoline, so it is the same
  clip.
- lunge look-alikes: **"lunge at someone" is left alone (decided).** It is an attack: a lunge at / toward / for / after
  something, "lunge forward and grab", "lunges to tackle", a goalkeeper's lunge. Also left alone: **"a fencing lunge"**
  (fencebowl.ts owns fencing: its FENCE_W matches "fencing", and in compile.ts `fwRunOf` runs before `flwRunOf`), side /
  lateral / curtsy / jump lunges (a different exercise, not built), a yoga / runner's / low lunge stretch (flow.ts's),
  and lunging a horse (a lunge line).
- Anything that also runs / jogs / swims / skates / skis / sits / lies down ("run and do lunges", "do pull-ups while
  walking"). Walking stops only pull-ups and the trampoline; lunges have their own walk.

In compile.ts, workout.ts rides on floorwall.ts's run and routine, as celebrate.ts does. `flwOf` asks `workoutHits`
and hands the kind to `workoutSpec`, `flwRoutine` hands the kind to `workoutProg`, and `flwSegment` carries the
windows. selfcorrect.ts keeps every part on its beats (`flwPart`).

Off switches: `HUMANOID_PULLUP=0`, `HUMANOID_TRAMPOLINE=0`, `HUMANOID_LUNGE=0`. With all three set, the 18 before
decisions compile byte-identical to HEAD (see Checks).

## Why it broke (UI-path runs seeds 8401-8406, `out/gym2/before`)

No staged module caught these prompts, so the beats' pose picks acted them out:

- **Pull-ups:** both arms went overhead "gripping an imaginary bar" and came down again. There was no bar, the figure
  never left the floor (0 s hanging, 0 reps with the chin over anything), and the clips ran 5.9-8.8 s. feet_grounded
  failed 4/6 (the feet floated 9 cm while standing) and foot_sliding 1/6.
- **Trampoline:** there was no trampoline: one or two hops of 0.11-0.41 m on the floor in 3.1-5.5 s, with no arm swing.
  smoothness failed 3/6 (the arms snapped up at 200-400 m/s²) and foot_sliding 2/6.
- **Lunges:** the clip blended from a `lunge_left` pose to a `lunge_right` pose in 3.7-7.7 s. The feet slid 36-92 cm
  across the floor while planted (foot_sliding failed 6/6), the back knee reached the floor in only one seed, there was
  no stand-up between sides, and feet_grounded failed 1/6.

## What it does

### Pull-ups (`pullupProg`)

A free-standing rig (props.ts `pullup_bar`, drawn by workoutprops.ts): two uprights on splayed feet with braces, and a
chrome bar 2.30 m up with knurled grips. The bar is 3 cm in front of the figure's start.

1. The figure looks up and raises its arms toward the grips, then dips 10 cm. The push onto the toes leaves from the
   dip's bottom at the take-off speed (a Hermite), and a ballistic flight carries the palms onto the bar.
   - Overhand: the palms are behind the bar, facing forward, 0.38 m out (wider than the shoulders).
   - Underhand: the palms are in front of it, facing back, 0.24 m out.
2. The figure settles into a dead hang with a small swing that dies away. The arms are nearly straight (shoulder to
   palm 0.585 m). The hang height and spot are solved at plan time so the shoulders sit under the grips. The knees bend
   and the ankles cross (left behind right).
3. Reps (4 by default): up 700-780 ms, the top held 120-160 ms, down 820-900 ms under control, the dead hang 150-200 ms.
   - At the top the chin is 2 cm over the bar's top, the chest is up and the head a little back. The knees tuck a bit
     more.
   - The top spot is searched at plan time. It is the most forward spot where the trunk, neck and head clear the bar
     all the way up (7.9 cm overhand, 4.1 cm underhand), and where the palms still reach their grips (to within 1 cm).
   - The elbows' swivel goes from the hang to the top. Overhand the elbows go out and down-back; underhand they go
     forward and down.
4. The figure lets go: the legs uncross, the body drops (about 0.24 s), and it lands into a 17 cm bend and stands up.

Judge windows: the whole time off the floor is a hang window (no feet_grounded, foot_sliding or balance check). The
flight up to the bar and the drop are air windows, the drop is also a drop window, and the take-off and landing are
dyn windows.

### The trampoline (`trampolineProg`)

A 6 ft round trampoline (props.ts `trampoline`, drawn by workoutprops.ts): a frame ring 0.98 m in radius at the bed's height,
six W legs, 44 springs, a blue rim pad, and a polar-grid bed 0.82 m in radius at 0.38 m. Its centre is 1.25 m ahead of
the figure.

1. The figure steps up onto the frame (lead foot, then trail foot, each swinging clear of the ring) and steps in to the
   middle of the bed.
2. It rebounds 6 times to 0.2, 0.38, 0.55, 0.7, 0.8 m (scaled 0.95-1.04 by the seed), then a 0.4 m check bounce.
   - Each contact is a spring-mass bounce. The compression is a quarter period of omega 9.8 rad/s. The bed takes 70%
     of the depression past its standing sag of 5 cm, and the knees take the rest. The extension is timed so the figure
     leaves at the next take-off speed.
   - The arms swing down and back on landing and up overhead at take-off.
   - On half the seeds, or when asked, the fifth rebound is a tuck jump: knees to the chest, hands to the shins.
3. The check landing is split 50/50 between the bed and the knees, and recovered over 650 ms. Then the figure steps
   out over the frame and down to the floor.

The bed's dip is a record on the prop: rows of [t, cx, cz, depth] at 30 Hz, on the clip's clock (compile.ts flwSegment
shifts them by t0). The dip is deepest under the feet: a flat patch, a smooth fall-off to the rim, and 0 at the rim
(workoutprops.ts `bedDepth`). The bed mesh is re-posed every frame from it (props.ts seatLayer.update calls
workoutPose). In the judge, checks.ts `flwBedGround` makes the ground under a point over the bed the bed's top at that
time, for feet_grounded, foot_sliding and balance (the support polygon). Flights are air windows, and the steps and
the bounce span are dyn windows. stage.ts widens the frame to 2.4 m for the ring.

### Lunges (`lungeProg`)

For each front side, the bottom pose is solved at plan time (pelvis height and fore-aft position): the front shin is
vertical and the back knee's surface is 5 cm off the floor.

Each rep:

1. Step out: the moving foot swings to its spot. The pelvis goes along at once but drops late, as the foot lands.
2. Down to the bottom, with the trunk upright (a 4° lean at most) and the back heel 52° up on its toes.
3. A hold, then back up to the contact pose with both feet down.
4. The lifting foot swings: forward lunges bring the front foot back, reverse lunges bring the back foot forward, and
   walking lunges bring the back foot through. The pelvis rises early.

Every rep stands up fully before the other side. The arms go to the hips over 520 ms (unless asked to stay at the
sides) and come back down at the end. The pelvis is never put higher than the planted legs reach (`reachHy`), so a
foot never lifts off its spot. The swings are dyn windows. While the back heel is up, a toe window makes the foot
standing on its toes count as standing.

## Results (UI-path runs seeds 8401-8406, `out/gym2/after`; scripts/workout-metrics.ts)

| | before | after |
|---|---|---|
| pull-ups | 5.9-8.8 s, no bar, 0 s hanging, 0 reps; feet_grounded 4/6 fail, foot_sliding 1/6 | 12.4-12.7 s, 4 reps with the chin 2 cm over the bar, 9.2-9.3 s hanging, the palms 3 cm off the bar's axis (on it) throughout, the trunk 7.9 cm clear, the ankles crossed, lands standing |
| trampoline | 3.1-5.5 s, 1-2 hops of 0.11-0.41 m on the floor; smoothness 3/6, foot_sliding 2/6 | 12.4-12.8 s, 6 rebounds growing to 0.76-0.83 m, the bed dipping 29-30 cm, the arms up on every take-off, every flight over the bed, a tuck jump on 3/6, steps off onto the floor |
| lunges | 3.7-7.7 s, 0-1 reps, the feet sliding 36-92 cm; foot_sliding 6/6, feet_grounded 1/6 | 12.0-12.2 s, 6 alternating reps, the back knee 5 cm off the floor, the front shin 2° from vertical, the trunk 2° from upright, 1-4 cm drift, ends standing |

All 18 after runs pass every hard check plus smoothness, balance, feet_grounded, foot_sliding and timing. The variants
pass on the before decisions with the prompt swapped:

- "do pull-ups", "pull-ups": 4 reps.
- "do chin-ups": underhand, palms 4.6-4.7 cm off the bar's axis, the trunk 4.1 cm clear.
- "do 6 pull-ups": 6 reps, 13.7 s.
- "do three chin-ups": 3 reps, 10.6 s.
- "bounce on a trampoline", "trampoline", "do a tuck jump on the trampoline" (tuck 1), "... at the trampoline park".
- "walking lunges": 5.9-6.0 m travelled.
- "lunge exercise", "do reverse lunges".
- "do 8 lunges with your arms at your sides": 8 reps, 13.6 s.
- "do walking lunges across the room".

## Checks

- With the three switches off, the 18 before decisions recompile byte-identical to HEAD (a `git archive` of HEAD in a
  scratch dir).
- With the switches on, 56 earlier exercise clips recompile byte-identical to HEAD: out/gym/after (push-ups, burpees,
  plank, curls, deadlift, lift weights), out/audit-1223f sit-ups, and out/exercise/fresh2 squats.
- structural-regress on out/critic/eval/runs.json is byte-identical to HEAD with the switches off and on.
- The quality scorecard is 0.541.

## Rough edges

- No seat drop on the trampoline: the variety is a tuck jump.
- The bed has one dip, centred between the feet. Stepping on and off, it sags as the weight comes onto the bed (5 cm),
  not under each foot on its own.
- Kipping pull-ups, muscle-ups, side / curtsy / jump lunges and weighted lunges are not built.
- The pull-up rig is a free-standing frame. A doorframe bar is read as the same bar.
