# The robot

`src/humanoid/robot.ts` (words, run, routine), wired in `compile.ts` (`robotSegment`); the robot_dance catalog entry
`excludes` walking prompts (`anchor/catalog.ts`, `detect.ts`). `HUMANOID_ROBOT=0` gives the old behaviour.
Metrics: `scripts/robot-metrics.ts`. Tests: `tests/humanoid/robot.test.ts` (fixture: a saved "dance like a robot"
decision).

## Root cause

- Every robot prompt ("dance like a robot", "do the robot", "robot dance", "move like a robot", and "walk like a
  robot") anchored the robot_dance card, and the script writer wrote the card's sequence nearly word for word on every
  seed: ready, left / right locks, forward piston, "powers down into a rigid freeze". So the seeds matched (30/30
  runs; 22 had exactly ready / left / center / freeze).
- The dance grid played each change as a hit over half a count (300 ms), and then the dance springs (secondary
  `dancer`, accentPop 2.5), the per-count chest pop and head bob and the footwork's knee dip (PULSE) ran under every
  hold. The body never stopped: 2-4 % of frames under 2 cm/s, and the fastest point moved at about 110 mm/s during holds.
- The card's `freeze` key pose drops the chin 25 deg and hinges the trunk 10 deg forward. Its custom legs bend the knees
  15 deg, and the router added lean_forward / proud_chest. The last ~30 % of the clip read as a slumped hold: the
  trunk was 12-27 deg forward and the head 37-52 deg down at the end.
- "walk like a robot" never walked. It got the dance card, so its beats were the on-the-spot dance (0/6 walked; root
  travel 0-5 cm).

## What it does

The robot run (a robot prompt's beats up to one that relaxes, bows or sits; else beats whose own words name a robot)
plays a routine instead of the dance grid or acting beats. The routine's keys are raw: a real-motion window covers
them, with no lag, idle, lively, style or coupling layer and no dance window. So there are no secondary springs and no
accents.

- **Grid.** 100-120 bpm per seed (the walk 96-108). Every change is a **hit** that lands on the count. It moves by
  minimum-jerk to a 5 % overshoot, then settles back over 90 ms. Its time is sized by the path so that hands stay under
  3.2 m/s and 100 m/s² and bones turn under 900 deg/s (90-400 ms; median 90 % time 160-200 ms). Hits never overlap.
  Between hits the keys are identical, so the body is dead still.
- **Poses.** Elbows at 90 deg and wrists flat (ready: forearms forward at the waist; up / down / piston / front_up /
  across). The trunk stays upright, the knees are a little bent (pelvis 2.8 cm low), and the feet are parallel at hip
  width.
- **Moves** (three 4-count moves, seeded, never one twice). Moves are arm ticks (one arm at a time), alternating
  locks, head ticks with the body frozen, a torso turn over locked hips (the head stays front, then clicks round),
  pistons, a weight shift, and a side step. Each routine includes at least one arm move and one leg move. Words that
  name the head, the torso, steps or a weight shift steer a slot. There are no 180 deg forearm flips: within the limits
  a flip takes ~370 ms, too slow to read as a snap.
- **End.** A hit into the neutral robot stance, held for 2 counts. No power-down slump.
- **Walk** ("walk like a robot", "march like a robot"; the card is no longer anchored, so the script writes a walk).
  One step per count: the pelvis comes over the stance foot, the foot goes straight up, across and down flat (3.5 cm
  lift, 27 cm steps), and the stance knee straightens. The arms swing rigidly from the shoulder (+34 / -24 deg) with
  the elbows locked at 90 deg. The head ticks to a side and back every 3-4 steps, and some seeds stop mid-way for head
  ticks. The walk takes the number of steps the words name and ends feet together in the neutral stance. Steps are
  labelled with the beats that travel.

## Measured (6 seeds 2601-2606 each, fresh UI runs on the final engine)

Medians per prompt, before (saved runs `out/robot/before`) -> after (`out/robot/after`), `scripts/robot-metrics.ts`:

| prompt | t90 ms | hold mm/s | still | moves | elb 70-110 | wrist deg | trunk / head at end deg | distinct routines |
|---|---|---|---|---|---|---|---|---|
| dance like a robot | 280 -> 170 | 111 -> 0 | 0.04 -> 0.47 | 5 -> 15 | 0.94 -> 0.96 | 1.0 -> 0 | 16 / 39 -> 0 / 0.5 | 2 -> 6 |
| do the robot | 280 -> 170 | 107 -> 0 | 0.04 -> 0.43 | 6 -> 14 | 0.94 -> 0.96 | 0.9 -> 0 | 16 / 39 -> 0 / -0.2 | 2 -> 6 |
| robot dance | 310 -> 200 | 109 -> 0 | 0.03 -> 0.35 | 6 -> 16 | 0.91 -> 0.96 | 0.9 -> 0 | 16 / 38 -> 0 / -0.2 | 3 -> 6 |
| move like a robot | 310 -> 160 | 106 -> 0 | 0.03 -> 0.47 | 5 -> 15 | 0.88 -> 0.96 | 0.9 -> 0 | 27 / 50 -> 0 / 0 | 2 -> 6 |
| walk like a robot | (no walk) -> 350 (a step) | 112 -> 0 | 0.02 -> 0.47 | 6 -> 10 | 0.91 -> 0.95 | 1.1 -> 0 | 16 / 40 -> 0 / -0.3 | travel 0.04 -> 1.6 m, 7 steps, swing knee 34 deg |

(t90 = time to 90 % of a pose change; still = share of frames under 2 cm/s; before, "distinct" counts the card phase
sequences, after the routines (bpm + moves). Before, 22 of 30 runs played ready / left / center / freeze.) The
fastest point stays under 5 m/s and every run passes every Tier 1 check (30/30). By eye (front + side, plus dense
windows): before, 0/30 read as a robot (soft blends, never still, a slumped end; the walk stood on the spot). After,
24/24 dances read as a robot: hits, dead holds, goal posts / pistons / one-arm ticks, upright neutral end. Walk 6/6:
a stiff, flat-footed march with rigid arm swings, ending feet together.

Saved-run diff: of 4425 unique saved decisions only 10 compile differently (6 "dance like a robot", 4 "do the robot
dance"); structural-regress changes only dances/robot/s1-s2 (longest leg pause 310 -> 5180 / 6630 ms: the legs hold
still between hits by design); scorecard 0.541 (unchanged).
