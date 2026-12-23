# Marching, attention and praying (march.ts, pray.ts)

These prompts are staged for the whole clip, solved per frame on the fall pass's body model (`fall.solveBody`):

- `src/humanoid/march.ts`: "march like a soldier", "march in place" / "mark time", "salute and march", "stand at
  attention", and a goose step when one is named.
- `src/humanoid/pray.ts`: "pray", "pray with hands together", "bow your head in prayer" and "kneel and pray".

`HUMANOID_MARCH=0` and `HUMANOID_PRAY=0` give the old behaviour. With both set, the 48 before-runs recompile
byte-identical to HEAD. No mocap is used. The poses come from geometry and the timings from drill and ordinary prayer.

## Why it broke (UI-path runs seeds 5101-5106, `out/marchpray/before`)

- "march like a soldier": the library's `march` legs (a left-knee-up still with the in-place knee alternation,
  legcycle.ts) under `swing_forward` / `swing_back` arm stills and a `proud_chest` spine.
  - It never travelled: 6/6 beats were 'stay' (travel -0.02 to 0.03 m).
  - The arms only came up 16-19 deg in front (the personality walk swing on top of the stills).
  - The trunk was loose (pitch std 2.7-5.6 deg).
  - There was no attention, no halt, and the feet ended 25 cm apart.
- "salute and march": a salute pick, then a march that travelled on 1/6 seeds. The arms were out of phase with the legs
  (r 0.18-0.39).
- "stand at attention": self-correct custom poses. The feet stayed at 19-25 cm.
- "pray" / "pray with hands together" / "bow your head in prayer": `cross_chest` on both arms under `look_down` / `bow`.
  - The forearms crossed low over the belly.
  - The palms were 4-60 cm apart and 6-54 cm from the sternum, and the fingers pointed sideways or down (86-172 deg from
    vertical).
- "kneel and pray": a half kneel on one knee, or standing (0/6 runs on both knees), with the same crossed arms.

## What it does

### Words

`marchOf` (on the prompt):

- What stages it:
  - march words: `march`, `quick march`, `mark time`, `goose step`;
  - attention: "stand / snap / come to attention", "at attention".
- Options:
  - "in place", "on the spot" and "mark time" mean no travel;
  - "salute" adds a salute;
  - "goose step" (only when named) gives the straight-legged step;
  - "march ten paces" sets the number of paces.
- Left alone:
  - the month and figures of speech: "in March", "March 3rd", "march madness", "the march of time", "marching orders",
    a wedding / funeral march, a marching band;
  - "pay attention";
  - things other staging owns: stairs and ladders, instruments, a robot, a ball, a door, dancing, water, carrying, a
    flag or rifle, kneeling and praying.

`prayOf` (on the prompt):

- What stages it: `pray` / `prayer`.
- Options:
  - "kneel", "on your knees" or "get down on your knees" kneels first;
  - "bow your head", "head bowed" or "head down" bows deeper.
- Left alone:
  - "prey";
  - figurative prayers: "pray it works", "pray that ...", "pray for luck";
  - "praying mantis";
  - prayer flags, mats, beads and rugs;
  - "a prayer's chance";
  - prompts with a table / meal, a dance, water, a fall, a hug or a handshake, or with marching or a salute.

### The drill (march.ts; run frame: +z forward, +x the character's left)

- **Attention.** The left foot comes in to the right with a knee lift and a stamp. Heels end together (ankles 14 cm
  apart), toes out about 12 deg each. The arms hang straight at the sides, the chest comes out 3 deg, the chin goes up
  5 deg, and the eyes look front (clip.gaze at a point 40 m ahead). It is held with a slow breath (0.5 deg of chest).
- **Salute.** The right hand goes to the brow through `face-reach.touchFace('salute')`: fingertips at the outer brow,
  elbow out. It rises in 320 ms, is held about 1.3-1.55 s, and is cut away to the side. "salute and march" salutes at
  the halt, then steps off.
- **The paces.**
  - Cadence and stride: the left foot steps off at 500-520 ms a pace (116-120 paces / min). A pace is about 0.52 m
    (0.50-0.54 by seed).
  - Number of paces: 8-12 by seed, more when the beats ask for a longer clip (up to 20), or the number named.
  - The swing foot: the knee drives it up to 23 cm off the floor and forward. It lands flat to heel-first.
  - The pelvis: carried level straight ahead (1.2 deg of lean while travelling, no twist), over the stance foot with
    about 1 cm of side sway. It is never higher than the flat foot can reach. A trailing foot rises onto its toe.
  - The arms: straight (elbows 10 deg) and opposite to the legs. The front hand comes to shoulder height (82 ± 2 deg)
    and the back one goes 35 deg behind. Each end is held for 70 ms, which makes the swing crisp. Travelling, the arms
    peak at the opposite foot's strike; in place, at the opposite knee's peak.
- **In place.** The same cadence, with the foot lifted 32 cm and 13 cm forward of its spot, so the thigh comes to
  about 63 deg.
- **Goose step.** The swing leg stays straight on a circle about the hip, kicked to about 55 deg, toes pointed.
- **The halt.** On the last pace the trailing foot comes in beside the leading one with a knee lift and a stamp. The
  arms cut to the sides, and attention is held for 0.9-1.15 s.

### The prayer (pray.ts)

- **The hands.** They come up from the sides and meet 10 cm in front of the mid-sternum (chest frame (0, 0.10, 0.105)).
  - The palms are pressed flat: each centre is 1.2 cm off the midline with the normals facing.
  - The fingers point up and 15 deg forward. The elbows hang relaxed by the sides (swivel -32).
  - The goals are in the chest's frame, so the hands ride the breath.
  - The hands are solved per frame through `ball.solveHand`.
- **The head.** It bows 27 deg (36 for "bow your head", 25 kneeling), ± 2 by seed. The eyes go to a point on the floor
  in front (clip.gaze).
- **The breath.** A 4 s cycle: 0.6 deg of chest pitch, 2 mm of pelvis rise, and a 0.25 deg roll sway over 8 s.
- **Kneeling.**
  1. One foot (the right; the left on about 30% of seeds) steps back onto its toes into a lunge.
  2. That knee goes down into the half kneel (the thigh vertical, the front foot where it stood).
  3. The other knee comes down beside it. The thighs end 6 deg forward of vertical, and the pelvis sits at the height
     that puts both knee spheres on the floor.
  4. The toes untuck, so the shins and the tops of the feet lie on the floor. Then the hands come together and the
     head bows.

## Hooks

- compile.ts:
  - precedence: `marchRun` and then `prayRun` come after the table run and before the instrument run. Every later
    staging (instrument, tool, chair, acro, fall, stairs, groom, hand-look, clap, box, style100) and the dance grid
    skip their beats.
  - `marchSegment` / `praySegment` push the keys raw (a real-motion window) and the gaze window.
  - The clip records `clip.march` (window, paces, pace ms, stamps, strikes, salute and halt times) and `clip.pray`
    (window, `floor` = on both knees, `dyn` = the step down, the press window).
- direct/selfcorrect.ts: `marchPart` / `prayPart` keep every part of a staged beat.
- judge/checks.ts, with no limit loosened:
  - `hopAt` treats the march window as a moving support, like the ball / greet / swing / door runs.
  - `gymAt` reads `clip.pray` like a gym run: on the knees is a floor support, and the step down is dynamic.
- handlook.ts: `ClipGaze.kind` adds `'march'` and `'pray'`. Both use a fixed world point.

## Results (UI-path runs, seeds 5101-5106; `scripts/marchpray-metrics.ts`)

Ranges are across the 6 seeds.

Marching:

| prompt | | arm swing p95-p5 (deg) | front arm p95 (deg) | arm/leg phase r | travel (m) | trunk pitch std (deg) | knee lift (deg) | feet at end (cm) |
|---|---|---|---|---|---|---|---|---|
| march like a soldier | before | 45-51 | 16-19 | 0.80-0.97 | -0.02-0.03 | 2.7-5.6 | 62 (in place) | 24.7 |
| | after | 116-118 | 81-83 | 0.83-0.85 | 4.0-6.3 | 0.7-1.2 | 52 | 14 |
| march in place | before | 40-47 | 12-22 | 0.67-0.79 | 0 | 0.7-2.7 | 62 | 25-27 |
| | after | 115-117 | 80-82 | 0.91-0.93 | 0 | 0.3-0.9 | 63 | 14 |
| salute and march | before | 26-46 | -3-20 | 0.18-0.39 | 0-2.9 | 2.8-4.7 | 46-62 | 24.7 |
| | after | 113-117 | 79-82 | 0.65-0.70 | 4.1-5.3 | 0.5-1.0 | 52 | 14 |
| stand at attention | before | - | - | - | 0 | 0.3-3.5 | - | 19-25 |
| | after | - | - | - | 0 | 0.5-1.4 | (the stamp) 42 | 14 |

Praying:

| prompt | | palm to palm (cm) | palms to sternum (cm) | fingers from vertical (deg) | head pitch (deg) | both knees / shins down (%) |
|---|---|---|---|---|---|---|
| pray | before | 16-57 | 17-54 | 90-161 | 6-46 | - |
| | after | 2.4 | 10 | 16 | 25-29 | - |
| pray with hands together | before | 4-34 | 6-37 | 86-106 | 23-42 | - |
| | after | 2.4 | 10 | 16 | 25-29 | - |
| bow your head in prayer | before | 53-60 | 46-53 | 155-172 | 26-52 | - |
| | after | 2.4 | 10 | 16 | 34-38 | - |
| kneel and pray | before | 13-17 | 18-37 | 90-119 | 28-55 | 0 / 0 |
| | after | 2.4 | 10 | 16.5 | 23-27 | 100 / 100 |

All 48 before-runs and all 48 after-runs pass every Tier-1 hard check.

About the metrics:

- Palm to palm is 2.4 cm when the palms touch, because the distance is measured between the palm centres. The
  sternum distance is to the mid-sternum surface point.
- The travelling knee lift (52 deg at the swing's peak) is lower than the old in-place leg cycle's 62. That cycle never
  left the spot. In place it is now 63.
- "salute and march" has a lower phase r because the salute's raised arm is counted in it.

Sheets (front + side, 6 seeds each) are in `out/marchpray/sheets/<prompt>_{before,after}.png`.

## Rough edges

- The prayer has almost no variation by seed: the bow ± 2 deg, the hand timing and the kneeling side vary. The palms
  are always pressed flat, never with interlaced fingers.
- The rig has no eyelids or finger joints. The eyes look down rather than closing, and the drill's hands are not
  fists.
- The salute is held at the halt. The march-past salute (saluting while marching) is not staged.
- A kneeling prayer ends on the knees. There is no rise.
- The front view makes the forward arm look as if it crosses the chest. It does not: the wrist stays outside the
  shoulder line.
