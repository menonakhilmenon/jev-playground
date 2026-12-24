# Fencing, bowling and a rope climb (fencebowl.ts)

`src/humanoid/fencebowl.ts` stages these prompts for the whole clip:

- Fencing: "fence with a sword", "sword fight", "fencing" (and "have a sword fight", "fence with a foil" / "épée",
  "do some fencing").
- Bowling: "go bowling", "bowl a strike" (and "bowling", "roll a bowling ball", "ten pin bowling").
- Rope climb: "climb a rope" (and "climb up the rope", "rope climb", "climb the gym rope").

"left hand" / "left-handed" mirrors fencing and bowling. These are left alone: "sword swallowing", "swords" (the card
game), "bowl me over", "a bowl of soup", "Super Bowl party", "bowl in cricket", "lawn bowls", "walk to the bowling
alley", "fence in the yard", "sit on the fence", "paint the fence", "jump over the fence", "on the ropes", "learn the
ropes", "jump rope" / "skip rope", "walk a tightrope", "climb a ladder". Prompts that walk, run, dance, sit, lie,
swim, fall or watch go to the router. swing.ts has no sword handling, so there is no overlap with it. In compile.ts
the run comes after robot, swim and jugyoga, ahead of the other staged modules.

Off switches: `HUMANOID_FENCE=0`, `HUMANOID_BOWL=0`, `HUMANOID_ROPE=0`. With all three set, the 18 before runs
(`out/fencebowl/before`) and 755 other recompiled runs (swing, ball, stairs, jugyoga, react, fisharch, box, throw)
compile byte-identical to HEAD (bfddb94). With them on, those other modules' runs are still identical, and the
structural regression set (`out/critic/eval/runs.json`) is byte-identical to HEAD.

## Why it broke (UI-path runs seeds 6001-6006, `out/fencebowl/before`)

None of the staged modules caught these prompts, so the beats' pose picks acted them out:

- **Fencing:** `point_forward` / `swing_back` arms on `stand_wide` then `lunge_right` legs. There was no sword. The
  back arm swung down behind the body (its hand 26-46 cm *under* the shoulder). Five of six runs had no lunge at all
  (0-0.07 m; one got 0.44 m), and in three runs the feet crossed. It read as a punch.
- **Bowling:** `twist_left` and then a `lunge_right` with `reach_forward` / `swing_back` arms. There was no ball, no
  approach (0-3 steps), no pendulum swing, and the "release" came at hip-to-chest height (0.49-0.81 m).
- **Rope climb:** `raise_overhead` and then a `crouch`. There was no rope, and the feet never left the floor (0-9 cm).

## What is staged

The body is solved per frame on door.ts's standing model (`solveDoorFrame`: the feet planted, stepping, sliding or
lifted onto the rope, both legs re-solved onto their plants). The head is aimed first (`handlook.aimHead`). The hands
then go through table.ts's grip solve (`solveGoal` / `bestGrip`).

- **Fencing** (props.ts `FENCE_HAND`, `foilObject`): a foil in the sword hand.
  - En garde: side-on (the pelvis open 45 deg, the chest a further 22 deg), the front foot pointing down the line and
    the back foot at 75 deg to it (at 90 deg its ankle runs out of roll in the lunge and the planted foot slides), 0.56-0.62 m apart, the knees bent. The sword arm is forward with the elbow a little
    bent. The back arm is up with its hand behind the head.
  - The sequence:
    1. Advance, advance (the front foot first; the feet never cross).
    2. A lunge: the arm extends first, then the front foot kicks out 0.55-0.63 m further (the feet ~1.15 m apart), the back leg straightens and
       the back arm flings down along the back leg. Then the recovery.
    3. A retreat.
    4. A parry: a 150 ms wrist / forearm deflection 8 cm to the inside.
    5. A riposte with a half lunge.
    6. En garde again, then the sword lowered.
  - The back arm moves between up, out to the side and flung, always with its elbow swivelled down / behind. With the
    elbow up, the shoulder's rotation runs out mid-move and the hand jumps.
- **Bowling** (props.ts `BOWL_PROPS`, ball `bowling` with finger holes, `bowlingLaneObject`):
  - The ball starts at the chest in both hands. The approach is 4 steps, ball-side foot first.
  - The pushaway comes on step 1. The pendulum is a straight arm: down on step 2, up behind to about shoulder height
    on step 3, down on step 4.
  - The slide on step 4: the slide foot slides 0.36-0.44 m, the pelvis drops 33-37 cm, the trunk leans 45 deg and the
    back leg sweeps behind and across.
  - The release is low past the slide foot. The follow-through goes up to the head.
  - The ball rolls down the lane (ball.ts `flight`) into ten pins that scatter (props.ts `pinScatter`). Then a fist
    pump.
- **Rope climb** (props.ts `ROPE_PROPS`, `ropeObject`): a rope hangs from above the frame.
  - The hands go up onto it, then a hop and a J-hook lock: the rope runs down the hook shin and under its foot, and the
    other foot on top pinches it.
  - Four cycles follow. In each, the legs stand up on the lock (0.37-0.41 m) while the lower hand goes over the top
    one, one rise above it, so the hands keep their place on the body. Then the knees come up with the hands holding,
    and the feet lock again.
  - At the top there is a look down.
  - The descent is hand under hand. The lock loosens (the feet go down the rope while the hips stay). The body slides
    down until the top hand is at full reach (0.62 m over the shoulder), and the top hand regrips under the lower one.
    This repeats until the feet reach the floor, then the hands come off.
  - While a hand holds, it is on a fixed point of the rope (pinned, 0.4 cm median). On a regrip it leaves the rope to
    the side and comes back.
  - stage.ts frames the clip by its head and hand heights, so the climb stays in shot.

Arm-solution flips outside the fast windows are eased after the solve (react.ts), and one-frame spikes are blended
out. Both are projected back into joint range.

## The judge (checks.ts)

- `hopAt` takes `clip.fencebowl` windows with `dyn` (fencing and bowling: stepping support), so balance is not judged
  there. Bowling's slide is an `air` window: the foot slides by design, so grounding and foot-slide are skipped.
- `inSwingFast` reads `clip.fencebowl` `fast` too (the lunges, and bowling's downswing to the follow-through). These
  get swing.ts's speed / acceleration allowance.
- **Hanging support (the rope):** `onRope(ctx, t)` is true inside `clip.fencebowl[].hang`, which runs from the hop
  onto the rope until the feet are back on the floor. In that window the hands carry the body, so the checks skip:
  - `feet_grounded` (the feet are up the rope);
  - `foot_sliding` (the feet slide on the rope, not the floor);
  - `balance` (there is no floor support polygon).

  The window is narrow: standing at the rope before and after is judged as normal. The hard checks (floor
  penetration, limb through body, bone lengths, anatomy) and smoothness apply throughout.
- `NOT_SITTABLE` has `bowling_lane` and `rope`.

## Measured (`scripts/fencebowl-metrics.ts`)

`npx tsx scripts/fencebowl-metrics.ts out/fencebowl/after/*.json` (add `--recompile <dir>` to recompile first, or
`--json`).

Before (`out/fencebowl/before`) → after (`out/fencebowl/after`), seeds 6001-6006:

| prompt | metric | before | after |
|---|---|---|---|
| fence with a sword | foil in hand | 0/6 | 6/6 |
| | en garde stance (feet apart, m) | 0.55-0.95 (a wide stand) | 0.59-0.61 |
| | back hand over the shoulder (cm) | -26 to -46 (swung down) | +29 |
| | lunge (front foot travel, m) | 0-0.07 (one seed 0.44) | 0.54-0.60 |
| | front knee at the lunge (deg) | 110-118 | 104-107 |
| | recovery back to the stance (ms) | 0-770 | 260-600 |
| | feet crossing (frames) | 56-184 on 3/6 | 0 |
| go bowling | ball | 0/6 | 6/6, rolls into the pins (strike 6/6) |
| | approach steps | 0-3 | 4 |
| | slide (m) | 0.02-0.67 (lunge drift) | 0.39-0.43 |
| | backswing top vs shoulder (cm) | -32 to -50, or none | -5 |
| | release height (m) | 0.49-0.81 | 0.38-0.42 |
| climb a rope | rope | 0/6 | 6/6 |
| | climb (feet off the floor, m) | 0-0.09 | 1.99-2.12 |
| | hand to rope while holding (cm, median / max) | – | 0.4 / 6 |
| | cycles; duration | –; 4.6-9.6 s | 4; 13.5-13.8 s |

All 18 after runs pass every judge check (hard checks, smoothness, grounding, sliding, balance, timing). The
18 before runs passed the hard checks too, and one fencing run failed smoothness, but they did not show the action.

Sheets: `out/fencebowl/sheets/<prompt>_before.png` / `_after.png` (front and side).

## Rough edges

- Fencing is a fixed sequence (advance, advance, lunge, recover, retreat, parry, riposte) with no opponent. Seeds
  vary the stance and lunge lengths a little, not the order. The back foot is turned out 75 deg rather than the
  classical 90.
- The bowling lane is drawn ahead of the bowler, toward the camera in the front view. The back knee comes close to
  the floor in the slide (it does not touch). The backswing top is at shoulder height; there is no hook or spin on
  the ball.
- The rope climb always does 4 cycles (about 2 m up), so the clip stays under the 15 s timing limit. Each regrip
  takes its hand off the rope for about 0.3 s, which is where the 6 cm max hand-to-rope figure comes from. The rope's
  swing and sway are not simulated.
- The hanging-support skip in the judge applies only inside `clip.fencebowl[].hang`. Any other module that hangs
  (monkey bars, pull-ups) would need its own window.
