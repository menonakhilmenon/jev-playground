# Falls and getting up (fall.ts)

A prompt that falls or gets up off the floor is staged as one solved motion (`src/humanoid/fall.ts`). That covers
"fall down and get back up", "trip and fall", "faint", "pass out", "slip on a banana peel", "fall backward onto the
floor", "collapse to the ground", "get knocked down", "get up off the floor" and "get up from lying on your back".
Words that only look like falls keep their old path: "fall asleep", "fall in love", "fall to your knees", "fall /
collapse into a chair", "a faint smile", "stumble", "trip over something and recover". Chair sits and the robot
routine take precedence. `HUMANOID_FALL=0` gives the old behaviour.

## Why it broke (audit 2026-12-23, seeds 3001-3006, `out/fall/before`)

- The pose library has no lying, all-fours or falling pose. The router built every fall from `squat` / `crouch` /
  `kneel_left` / floor `sit` legs plus a lean and arm picks, blended at transition speed. Nothing stumbled, the
  body never tipped off its feet, the hands never went out to catch it, and nothing hit the floor.
- "fall down and get back up": only 1/6 runs reached the floor (s3002 sat down). The others squatted (s3001) or
  crouched (s3003, s3005), and the get-up was a blend back to standing.
- "trip and fall": the script writer's only floor word is `sit`, so 6/6 runs landed sitting. s3001, s3003 and
  s3004 slid the feet 44-45 cm into the sit.
- "faint": kneel_left (3/6) or a seated slump (3/6). The body never lay down.
- "slip on a banana peel": 4/6 sat down, no hands reached (0/6), and s3003 and s3006 scripted a recovery and
  stayed standing.
- "fall backward onto the floor": a seated blend in 6/6 runs, no hands behind (0/6), feet sliding up to 13 cm.
- "get up off the floor": a clip always opens at rest, so 5/6 runs just stood there (pelvis 0.95 m throughout) and
  s3006 knelt and stood up.

## The staging

`fallRunOf` reads the prompt and the beats. It finds up to 2 lead beats, the fall beat, the floor beats and the
rise beat, and works out the kind of fall (forward / backward / faint), whether it is a slip, and the settle pose
(prone / supine / sit / fours). The settle comes from the words, with these defaults: forward → prone, faint →
supine, a backward slip → supine, any other backward fall → sit. If the prompt asks to get up but no beat rises,
the last floor beat becomes the rise. A get-up prompt with no fall word starts on the floor (`startsDown`).

The run is solved frame by frame (30 fps) on a body parameter model, which `solveBody` turns into joints:

- the pelvis position, height and heading, and the trunk / neck / head Eulers;
- each leg either planted (a foot position, pitch and lift, through `gait.solveLeg`) or aimed (knee and ankle
  targets, through `chair.aimLeg`);
- each arm either a hand target (a palm point with finger and palm directions, through `floorreach.solveArm`) or a
  limb-direction pose (through `poses.leftArm`).

The body is grounded on its own surface spheres (`surfaceClearance`, built from the rig's shapes), not on the
compiler's foot / knee contacts. Those contacts cannot hold a lying body. The keys play raw in a real-motion window,
so the balance and grounding guards cannot "fix" the deliberate loss of balance.

The motion is built from parts that run on separate channels (trunk pitch, body orientation, pelvis height, legs,
arms, head). The trunk pitches before the body drops, and the pelvis falls on a gravity curve (u²):

- **forward** (trip): the step foot catches, the back heel lifts, the trunk pitches 40° and the arms fly forward.
  Then the body drops onto the knees with the hands on the floor (knees first, hands about 0.1 s later), absorbs
  the impact, and lowers to prone (or stays on all fours).
- **backward** (slip / teeter): the slip foot shoots forward and up and the arms go up. The body drops onto the
  seat with the hands behind it, absorbs, and lies back (supine) or stays sitting.
- **faint**: a sway, then the knees buckle, the body drops onto the seat with the arms limp, and it topples to
  supine without a pause.
- **floor beats**: a dazed hold. The head lifts and turns, the body shifts a little, then it settles.
- **get up from prone**: the arms press up, the body goes to hands and knees (the hands stay put), then a half
  kneel with one hand on the thigh, a lunge and a stand.
- **get up from the back or a sit**: the body sits up with the knees hooked, turns to put both hands on the floor
  on one side, goes to hands and knees, then half kneel → stand. It ends turned about 70°.

The phase times are in `FALL_MS`. The last key is the rest pose exactly, so the clip goes on into its next beat.

Self-correct keeps every part of a staged beat (`fallPart`). The judge (`judge/checks.ts`) skips its balance,
grounded-feet and foot-slide checks inside a staged fall (`clip.falls`: the balance loss, then the time down /
getting up while the pelvis is below 0.9 m). Inside the balance loss it allows joint speeds up to 8 m/s, because
the hands fly out. Bone snaps, jerk and every hard check still apply everywhere.

## Reference timing (CMU mocap, aggregate statistics only)

- Backward fall from a rug pull (90_18): about 0.5 s from loss of balance to the pelvis on the floor, with the
  pelvis falling at up to 3-4 m/s.
- Hand speed in fast falls: 4 m/s (90_18) up to 9-12 m/s (90_16, 85_15).
- Getting up face down (140_01): 3.3 s (push up 1.0-1.9 s, all fours / kneel 2.1-3.2 s, half kneel 3.2-3.7 s,
  standing by 4.3 s).
- Getting up from the back: 3.5-4.8 s (139_18, 140_08). The body sits up first, then goes through the hands and
  hips.

Motion data from the CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu), created with funding from NSF
EIA-0196217. Only timing and speed statistics were taken. No CMU motion is played or shipped.

## Measured (`scripts/fall-metrics.ts`, seeds 3001-3006)

Columns: `floor` = runs that reached the floor (pelvis < 0.35 m or on all fours). `vDown` = peak pelvis descent
before the first contact. `tOut` = ms the centre of mass is outside the feet before contact. `reach` = hands out
before contact. `order` = first contacts (K knee, H hand, P pelvis). `phases` after the lowest point: L lying,
S sitting, F all fours, K kneeling, U up. `stand` = ends standing on flat feet with the centre of mass over them.
`slide` = the largest drift of a flat foot.

Engine A/B on the same decisions (`out/fall/before` decisions recompiled):

| prompt | floor | vDown m/s | tOut ms | reach | order | phases | stand | slide cm |
|---|---|---|---|---|---|---|---|---|
| fall down and get back up, before | 1/6 | 0.6-3.0 | 0-400 | 1/6 | K / - | U, KU | 6/6 | 5-11 |
| fall down and get back up, after | 6/6 | 1.3-1.9 | 500-710 | 6/6 | KH | LSFKU | 6/6 | 2.5 |
| trip and fall, before | 6/6 (sitting) | 1.9-3.6 | 0 (5/6) | 1/6 | - | S | - | 8-45 |
| trip and fall, after | 6/6 (prone) | 1.8-1.9 | 530-540 | 6/6 | KH | L | - | 0.9-2.2 |
| faint, before | 3/6 | 0.8-2.8 | 0-450 | 2/6 | K / H / - | K, S | - | 0.6-5.5 |
| faint, after | 6/6 (lying) | 1.6 | 280 | 6/6 | H(P) | L | - | 0.1-2.0 |
| slip on a banana peel, before | 4/6 | 0.3-2.3 | 0 | 0/6 | - | S, U | - | 0.5-6.4 |
| slip on a banana peel, after | 6/6 | 2.5-3.0 | 710-790 | 6/6 | HP | S / L | - | 0.4-0.7 |
| fall backward onto the floor, before | 6/6 | 1.8-3.5 | 0 | 0/6 | - | S | - | 1.4-13 |
| fall backward onto the floor, after | 6/6 | 3.1-3.2 | 390-400 | 6/6 | HP | S | - | 0.5-0.6 |
| get up off the floor, before | 1/6 | - | - | - | - | U | 5/6 | 0-4.8 |
| get up off the floor, after | 6/6 (opens lying) | - | - | - | HK | LSKU | 6/6 | 2.6-6.1 |

Floor penetration (body surface below the floor) is at most 0.6 cm after the change. Every one of the 36 recompiled
runs passes all the judge checks, hard and soft.

Fresh UI-path batch on the final engine (`out/fall/after`, new scripts for 34/36 runs): all six prompts reach the
floor in 6/6 runs with reach 6/6. "fall down and get back up" goes KH → LSFKU → stand in 5/6 runs. s3005's script
fell backward, so that run goes HP → SKU → stand. Trip KH prone 6/6, faint H(P) lying 6/6, slip HP 6/6 (3 lying,
3 sitting), fall backward HP sitting 6/6, get up LSKU → stand 6/6. Foot slide is at most 2.7 cm and penetration at
most 1.1 cm. By eye 36/36 read as the prompt. One soft check fails on one sample: slip s3006 has a wrist jerk of
160 m/s² against a 150 limit.

## Known limits

- A get-up from the back ends turned about 70° from where the body lay: it turns onto its hands on one side.
- A floor hold is a dazed head lift and a settle, not a full idle.
- The prone lying pose rests on the forearms. The trip catch lands on the fingertips more than on a flat palm.
- When a beat after the fall asks to stand without a get-up word, the fall run's last floor beat gets up. A
  scripted recovery ("slips but catches himself") is a fall only if the prompt names one.
