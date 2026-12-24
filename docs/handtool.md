# One-handed tool work: vacuuming and hammering (handtool.ts)

`src/humanoid/handtool.ts` stages these prompts for the whole clip:

- Vacuum: "vacuum the floor", "vacuum the carpet", "hoover" (and "hoover the rug / stairs", "vacuum the living room").
- Hammer: "hammer a nail", "hammer nails into a board", "nail two boards together with a hammer", "build a birdhouse".

"with your left hand" / "left-handed" mirrors it. These are left alone: "hammer it home", "hammer out a deal",
"hammered" (drunk), "nail it", "nail the interview", "MC Hammer" / "hammer time" / a hammer dance, "vacuum seal",
"in a vacuum", "hammer throw", "hammer curls", a jackhammer / sledgehammer, nail polish. Prompts that walk, run, jump,
dance or sit go to the router. The two-handed tools ("sweep", "mop", "rake", "dig", "paint with a roller", "row")
stay with tool.ts, byte-identical.

Kitchen prep and sawing ("chop vegetables", "knead dough", "saw a piece of wood") ride on this run: when none of
the vacuum / hammer words match, `handToolRunOf` asks prep.ts `prepOf`, and `handToolRoutine` hands those kinds to
`prepRoutine` (docs/prep.md; their own switches `HUMANOID_CHOP` / `HUMANOID_KNEAD` / `HUMANOID_SAW`).

Off switches: `HUMANOID_TOOL_V2=0` (both), `HUMANOID_VACUUM=0`, `HUMANOID_HAMMER=0`. With `HUMANOID_TOOL_V2=0` the 30
before-runs (`out/vachammer/before`) recompile byte-identical to HEAD. With it on, the 36 tool.ts after-runs
(`out/tool/after`) and the structural regression set are byte-identical too.

## Why it broke (audit 2026-12-23g; UI-path runs seeds 5501-5506, `out/vachammer/before`)

- **Vacuum: a lean with an arm out.** The router picked `look_down` + `lean_forward` with one or both arms
  `reach_forward`, held for a second or two. Nothing was held and nothing cycled. The feet stayed planted on 17 of 18 runs (net travel 0-0.26 m).
  The palm stayed 70-120 cm above the floor.
- **Hammer: an arm up.** The router picked `raise_overhead` for the hammer arm (or a shrug) and `reach_forward` for the
  other. There were no strikes, no hammer, no nail and nothing to strike on.
- tool.ts covers only two-handed shaft tools at a fixed heading. Nothing held a one-handed tool rigidly in the hand,
  turned round at the end of a lane, or landed a tool point on a target.

## What it does

The body is solved per frame on door.ts's standing model (`solveDoorFrame`: fall.ts `solveBody`, the feet planted or
stepping, the heading turning with the steps), as in chores.ts and phone.ts. The hands use table.ts's grip solve
(`solveGoal`, `bestGrip`). The held tool's pose is the hand's, and the goal is a point of the tool (the nozzle's
contact, the hammer's face) with the hand's full orientation. Arm goals are solved in the root-local frame, so the
heading can turn. When the tool point misses by more than 4 mm, the goal orientation is eased up to five times toward
what the arm reached and solved again.

compile.ts `handToolSegment` pushes 'real' keys for all joints. It adds `clip.held` (object `vacuum` / `hammer`, kind
`handtool`; the hammer's free hand pinches the nail with chores.ts's pinch) and `clip.handtool`
(`{ kind, side, t0, t1, air, dyn, pushes, steps, turn, strikes, fast }`). For the hammer it adds `clip.seats` (a
`workbench` with a `nail`: `{ x, z, path }`, the nail's height out of the board over time). It is placed in compile.ts's
precedence right after the phone staging. Self-correct keeps every part (`selfcorrect.ts handToolPart`). The judge
treats the vacuum's steps as a moving support (`checks.ts hopAt`, `clip.handtool dyn`), and a workbench is not sittable.

### Vacuum

- An upright vacuum, held by its handle bar: palm in, thumb up, the bar through the fist. The handle leaves the bar's
  bottom ahead and down (1.15 m to the floor). The red motor body and bin are on its lower part. The nozzle stays level
  on the floor and turns with the handle (props.ts `HANDTOOL_HAND.vacuum`, `handToolPropPose`).
- Five or six push / pull cycles along a lane (pushes 620-700 ms, pulls 560-640 ms). Each push is a lunge: the pelvis
  goes 20 cm forward over the bent front knee, the back heel comes up, the trunk leans 10-22 deg into it, and the hips dip
  5 cm. Each pull except the last carries a 32 cm step pair along the lane. The strokes fan out ±9 deg.
- At the lane's end there is a three-step 180 deg turn onto the next lane (50 cm over), and then two more strokes back.
- The eyes follow the nozzle. The free arm hangs.

### Hammer

- A workbench (88 cm top) in front, with a board on it and a nail. The nail is 6.5 cm long and starts 5 cm proud, in
  line with the hammer shoulder (props.ts `WORKBENCH`, `workbenchObject`, `nailPose`, `nailHeadAt`).
- The body leans in 33 deg while the free hand pinches the nail upright. Two small wrist taps set it (6 mm each).
- The free hand pulls back onto the board, and the trunk comes up to 22 deg and turns a little toward the hammer.
- Then 5-7 full blows (seeded) from the elbow (36-42 deg) and the wrist (30-36 deg). The wrist is cocked on a 320 ms
  backswing, holds for 70 ms, and uncocks late in a 200 ms downswing.
- At each contact the face lands on the nail's head and rebounds 6 deg, and the nail sinks by a share of what is left,
  until it is 2 mm proud.
- The strike plane is the hammer shoulder's vertical plane through the nail, tipped 4 deg. The eyes stay on the nail.

The strike speed is ordinary carpentry, not maximal: about 5 m/s at the face, at about 1.3 blows a second. Self-paced
nailing runs at about 1-2 Hz (Petrič, Simpson, Ude & Ijspeert 2017, "Hammering does not fit Fitts' law", Front.
Comput. Neurosci. 11:45; subjects chose their own impact speed). I did not find a measured head speed in m/s:
Buchanan et al. 2016 (Clin. Biomech. 38) measured impact velocity at 400 fps but report only relative kinetic energy
in the abstract. The judge's speed limits were not raised: the wrist stays under the 5 m/s joint limit, and smoothness
passes on every run. `clip.handtool fast` (each downswing +120 ms) is recorded for a future window but is not used.

## Measured (`scripts/handtool-metrics.ts`; ranges over seeds 5501-5506 and the five prompts)

| | before | after |
|---|---|---|
| vacuum: tool point (palm) to floor, median cm | 71-119 (the hand) | 0.3 (max 3.0-3.4) |
| vacuum: push strokes / median length cm | 1 / 46-123 (a reach) | 7 / 63.5-65.3 |
| vacuum: feet travel m / net / turn deg | 0-1.13 / 0-0.26 / 0-18 | 2.23-2.56 / 0.75-1.02 / 180 |
| hammer: strikes | 0 | 8-9 (2 taps + 6-7 blows) |
| hammer: face to nail head at contact cm, median / max | - | 0.1-0.2 / 0.2-0.3 |
| hammer: face speed at contact m/s, median / max | - | 4.9-5.4 / 5.1-5.6 |
| hammer: nail driven cm / visible sinks | - | 4.8 / 8-9 |
| tier-1 / smoothness | pass / pass | pass / pass |

The vacuum's strokes are counted from the nozzle's travel over the floor along the current heading (rises of at least
15 cm). Travel is the ankles' midpoint path, so the lunges do not count. The hammer's contacts are `clip.handtool
strikes`.

Sheets are in `out/vachammer/sheets`. Use `scripts/run-sheet.ts --hand` for close-up rows on the nail, or on the right
hand when there is no workbench.

## Notes

- Kneeling to hammer on the floor is not staged; it always stands at a workbench. "build a birdhouse" gets the same
  nail.
- One nail per clip, even for "nails". The free hand rests on the board after setting it.
- There is no cord on the vacuum, and the free hand doesn't hold one.
- The vacuum's lane runs straight ahead. In a small room the turn would need the stage's bounds.
