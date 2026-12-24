# A camera at the eye, a game controller on the sofa, a baby in the arms

Three prompts held in both hands are staged for the whole clip, each solved per frame:

- **"take a photo with a camera"** (and "take a picture", "photograph something", "snap a photo", "take pictures of
  the sunset", "use a camera"): `mlb.ts` `cameraProg`, kind `camera`. Switch: `HUMANOID_CAMERA=0`.
- **"play video games with a controller"** (and "play video games", "game on the console", "play the xbox", "play
  video games on the couch"): `table.ts` `gameProgram`, kind `game`, seated on `chair.ts`. Switch: `HUMANOID_GAMEPAD=0`.
- **"rock a baby in your arms"** (and "hold a baby", "cradle a baby", "rock a baby to sleep", "soothe a crying
  baby"): `mlb.ts` `babyProg`, kind `baby`. Switch: `HUMANOID_BABY=0`.

With a switch off the old clip comes back byte-identical.

These look-alikes are left alone: "camera shy", "photographic memory", "smile for / look at the camera", "pose for a photo",
"paint a picture", "get the picture", "game over", "play the game of life", board and card games, "baby steps",
"cry / sleep like a baby", "hold me baby", "babysit", "rock out", "rock and roll", "rock climb". Prompts about phone
photos ("take a selfie", "take a photo with your phone") are still handled by `phone.ts`.

## Why it broke (audit 1224 batch 2; before runs `out/hold2/before`, seeds 7201-7206)

- **Camera.** Card poses reached forward and down for 4.2-5.0 s. There was no prop, the hands never came within
  22 cm of the eyes, and there were no shots. One seed also failed the smoothness check.
- **Video games.** The character stood for 4.7-6.3 s with no seat, no controller and no TV. The hands came
  together for 0-1.4 s at most.
- **Baby.** The arms crossed for 4.2-4.8 s with no baby. The sway ran at 0-0.19 Hz, and the head was down only 10-19 deg.

## What is staged

**Camera** (`cameraProg`, props.ts `cameraObject`). The DSLR has a body, a hump, a grip, a lens with a zoom ring and
mark, a shutter, an eyecup, a lit back screen and a neck strap. It starts hanging on the chest from the strap.
1. Both hands reach the camera and raise it to the right eye: the eyecup sits on the right eye, the right palm on
   the grip with the index finger on the shutter, the left palm cradling the lens from underneath. The elbows are
   tucked by a swivel search that penalises elbows out or high and any elbow inside the torso capsule. The head
   rolls toward the viewfinder.
2. Shot 1: a small aim drift, a zoom twist of the lens ring by the left hand, a 300 ms freeze, then a shutter dip.
3. Shot 2: a 22-30 deg two-step turn, the zoom back, and a burst of 2 shots.
4. Shot 3 (75 % of seeds): a step back and a 16-20 cm crouch, aiming up. Otherwise just a step back.
5. Review: the camera comes down to chest height and the head drops to the back screen.
6. The camera is lowered onto the strap.

`clip.mlb` records `shots` and `zooms`. Its `dyn` windows (the steps and the crouch) count as moving support for the judge.

**Video games** (`gameProgram`, props.ts `gamepadObject` / `gamingObject`). The seat kind is `gaming`: a sofa
with a back and no arms, facing a TV on a stand 1.75 m ahead with a lit screen. The character is seated for the whole clip.
- The controller is held at the belly in both hands: the palms are on the grips and the thumbs on the sticks, and the sticks tilt.
- Bursts of presses at 5.5-7 Hz alternate with pauses. Mashes run at 8-9.5 Hz.
- Turns: the controller tilts 18-26 deg and the trunk rolls with it (0.38 of the tilt).
- An excited lean forward (22 deg, the controller raised).
- The ending: a fist pump (the right hand up twice, 55 % of seeds, `end: 'win'`) or a frustrated finish (the
  controller to the lap, the head down 36 deg, a head shake, `end: 'lose'`).

`clip.table` records `taps`, `tilts`, `excite` and `end`.

**Baby** (`babyProg`, props.ts `babyObject`). The baby is a swaddle ellipsoid with a fold, a hood behind the head,
and a skin-coloured head with closed eyes. It is in the arms from frame 0 (`startsHeld`: no blend-in from rest).
- The head is in the crook of the left elbow, the left palm under the back, the right hand under the bottom.
- The arms are close to the chest; the elbows are placed by a swivel search.
- The rock is side to side at 0.62-0.72 Hz, slowing to 0.48-0.54 Hz. It fades in and out, and is driven by an integrated phase.
- With the rock: a weight shift of 3.2 cm, a trunk twist of 7 deg and a roll of 2.5 deg, a 0.9 cm knee bounce at twice the rock rate, and a small swing of the bundle.
- The head is tilted down at the baby's face.
- 4 pats of the right hand on the bottom, then a slower "asleep" rock, then stillness.

`clip.mlb` records `rocks` and `pats`.

## Results (UI-path runs, seeds 7201-7206, `out/hold2/{before,after}`; `scripts/twohand-metrics.ts`)

| | before | after |
|---|---|---|
| camera: time at the eye | 0 s | 6.2-8.8 s |
| camera: eyecup / grip / lens | no prop | 0.1 / 0 / 0.2-0.4 cm |
| camera: shots / zooms | 0 / 0 | 3-4 / 2 |
| camera: elbows out of the shoulder line | - | -5.7 to -6.2 cm (tucked) |
| camera: low-angle crouch | 0-0.4 cm | 17-18 cm on 3 of 6 seeds |
| camera: review at the back screen | 0 s | 1.8-2.0 s |
| camera: duration | 4.2-5.0 s | 11.6-14.6 s |
| game: seated | 0 s | the whole clip (12.9 s) |
| game: both hands on the controller | 0-1.4 s | 10.6-12.9 s (0.1 cm) |
| game: thumb motion rate | 0-2.1 Hz | 4.2-5.4 Hz |
| game: torso sway / lean | 0-2.2 / 0-7.3 deg | 12-18 / 13-14 deg |
| game: TV | no | yes |
| baby: in the arms | 4.2-4.8 s (no baby) | the whole clip (12.8-13.3 s) |
| baby: elbow to the head / palms on the baby | - | 8.7-8.8 / 1.5 cm |
| baby: rock | 0-0.19 Hz, 1.2-2.9 cm | 0.55-0.65 Hz, 3.8-3.9 cm |
| baby: head down | 10-19 deg | 47 deg |
| baby: pats | 0 | 4-5 |
| judge hard checks / smoothness | pass; 1 camera seed fails smoothness | all 18 pass |

## Tests and tools

- `tests/humanoid/twohand.test.ts`: the words, the look-alikes, the switches, the compile records and the metrics.
- `npx tsx scripts/twohand-metrics.ts <runs...> [--recompile <outDir>] [--json <file>]`.
- The sheets are in `out/hold2/sheets/`.

## Rough edges

- Camera: the shot count and the turns come from the seed. The prompt ("take three photos") is not read.
- Video games: the TV is a prop on the sofa's seat object, so it shows only when the seat does. The thumbs
  are not separate fingers: the "thumb motion" is small, fast palm motion on the grips.
- Baby: the cradle is always on the left arm. "Walk with a baby", "carry a baby" and seated holds are left to
  carry.ts and the other modules.
