# Emotional reactions (react.ts)

`src/humanoid/react.ts` stages these prompts for the whole clip:

- Startle: "get scared and jump back", "get startled", "jump in fright", "flinch" (and "startle", "jump out of your
  skin", "get a fright", "become terrified").
- Tantrum: "throw a tantrum", "have a meltdown", "stomp your feet in anger" (and "throw a fit", "have a hissy fit",
  "stomp angrily").
- Laugh: "point and laugh", "laugh hysterically", "laugh out loud", "burst out laughing" (and "crack up", "in
  stitches", "belly laugh", "guffaw", "laugh at a joke"). Hysterical / burst / crack up / so hard / doubled over make
  it the big laugh (deeper, longer, one more slap). "point" adds the point.

"with your left hand" mirrors it. These are left alone: "laughing stock", "no laughing matter", "laugh track",
"laughable", "scared of commitment" (and "scared of X" / "afraid of X" with no jump or flinch after it), "look scared"
(a held expression, not a startle), "jump back" / "jump backward" with no fright, "jump back in time", "jump-start",
"nuclear meltdown" / "market meltdown", "stomp off / away / out", "stomp your foot". "giggle" is not matched. Panic, crying
and sneezing are staged here too: docs/emote.md. Prompts that walk, run, dance, sit, lie, drive, swim, fall, crawl or hide go to the router, as does any
prompt that an earlier staged module (door, hop, ball, greet, gym, table, chores, phone, board, ...) already took.

Off switch: `HUMANOID_REACT=0`. With it set, the 24 before runs and 24 after runs (`out/react/{before,after}`) and 198
other modules' before runs (stomp, phone, fisharch, board, vachammer, chores, hop, greet, handlook, clap2, fall, sit,
throw, door, swing, marchpray, groom, table) recompile byte-identical to HEAD (a4ebb24). The structural regression
set (`out/critic/eval/runs.json`) is byte-identical with it on (19 files).

## Why it broke (UI-path runs seeds 5801-5806, `out/react/before`)

None of the staged modules caught these prompts, so the beats' pose picks acted them out:

- **Startle:** `lean_back` with `cross_chest` / `hand_to_mouth` / `cover_face` arms and a step or a `jump_tuck`. The
  arms crossed or went out in a T. The hands took 220-560 ms to come up (or never did), the head never went back
  (0-1.3 deg), the shoulders never rose, and nothing went to the chest. Smoothness failed in 4 of 6 runs (wrist pops
  of 6-12 m/s on the jump).
- **Tantrum:** `cross_chest`, then `raise_overhead` / `fist_pump` on `march` legs, then a `slump`. It looked like a
  cheer and then a sigh: 1-3 fist drops, 0-7 foot lifts and no head shake. Smoothness failed in 5 of 6 runs (the march
  cycle's knees and ankles).
- **Point and laugh:** `point_forward` with a lean, held. The laugh was a pose: the trunk moved at 1-1.6 Hz (the beat
  transitions), not in laughing bounces.
- **Laugh hysterically:** a crouch with a forward lean, held doubled over (the older "mostly fine"). Nothing bounced
  (1.4-1.9 Hz), and there were no slaps and no tear.

stomp.ts (beat-level stomping) was matching "tantrum" through its toddler words, but the result was a march cycle with
stomps. Tantrum prompts are now staged by react.ts before stomp.ts sees them. Other stomp prompts ("stomp your foot",
"stomp around", "stomp off") still go to stomp.ts.

## What it does

The body is solved per frame on door.ts's standing model (`solveDoorFrame`: feet planted, lifted or stepping, the
pelvis lowered if a leg would over-stretch). The head is aimed first (handlook.aimHead, with door.addHead offsets on
top), and then the hands go through table.ts's grip solve (`solveGoal`, `bestGrip`, `HandLine` holds and moves) on goals
in the chest / hips / head frames of the posed body. Holds named `!...` (the pounds, the flail) use their own per-frame
swivel. The shoulders' lift is the render-only elevation channel (`PoseKey.shoulders`). The first 300 ms blends in
from the previous pose. After the solve, an arm whose solution flips between frames (a bone turning ≥ 26 deg while the
wrist moves < 7 cm) is eased across the flip.

compile.ts `reactSegment` pushes 'real' keys for all joints and adds:

- `clip.react`: `{ kind, side, t0, t1, air, dyn: true, point?, big?, ... }` with the events (startle: `stim`,
  `flinch`, `steps`, `chest`, `breaths`, `looks`; tantrum: `pounds`, `stamps`, `shakes`, `flail`, `turn`, `huffs`;
  laugh: `points`, `bouts`, `hz`, `slaps`, `tear`).
- `clip.held`: for the point, a `point` record (kind `point`). props.ts draws the extended index finger
  (`POINT_HAND`), placed like the peace sign.

It sits in compile.ts's precedence right after the board staging. Self-correct keeps every part (`selfcorrect.ts
reactPart`).

### Startle (8.9-9.7 s)

- 0.4-0.55 s of calm, then the stimulus (ahead).
- The flinch (120 ms): the shoulders up 4.5 cm, the head pulled back 10 deg, the trunk back 6 deg, the knees giving
  4 cm. Both hands snap up to the chest within 170 ms, then on up in front of the face (palms out) in 230 ms more.
- The hop back: a crouch, a 0.24 s flight 7 cm up, 0.36-0.48 m back, the feet pitched in the air, the landing absorbed
  8 cm. On half the seeds a quick step pair follows, 0.2-0.26 m more back.
- The wide-eyed hold (0.9-1.2 s): the chin up, the eyes on the stimulus, one palm on the sternum, the other hand
  lowered in front of the belly.
- Three recovery breaths (0.85-1.05 s each, smaller each time): the shoulders, the chest and the head rise and fall.
  The lowered hand goes to rest at the second breath.
- A nervous look round: 45 deg one way, 40 deg the other, then back (yaw with a little twist). The chest hand drops.

There are no eyelids or brows, so "wide-eyed" is the head pose only.

### Tantrum (10.8-11.4 s)

- The wind-up (0.52 s): fists low by the hips, the shoulders up, the trunk forward 12 deg, the head down.
- Pound and stamp, 6-7 beats of 400-440 ms: each beat one fist comes up to the shoulder (in front of it, the elbow
  down) and is driven down past the hip (an accelerating stroke, then a small rebound), while the same-side foot
  lifts 15 cm and is driven into the floor. Each impact dips the body and nods the head. The sides alternate, and the
  head shakes at 2.7 Hz throughout.
- The flail (1.1-1.3 s): both arms windmill overhead at 2.4 Hz, ramped in and out, the stamps going on and the head
  shaking harder.
- A last double slam (both fists and a stamp).
- The turn away: 105-125 deg to the right in four shuffle steps, the arms crossed (one forearm on top), the head turned
  further and tipped up.
- Two huffs 0.9-1 s apart: the shoulders up and the chest back, then a drop. Then a small final head shake.

The flop-to-sit option was not done.

### Laugh (8.1-9.5 s)

- Point and laugh: the eyes find the target (ahead, a little to the pointing side, at head height). The arm goes
  straight to it in 420 ms with the index out and the palm down, and holds 0.8-1.1 s with a snicker (small bounces).
- The bounces: 4.3-5.5 Hz on the trunk (lean ±3.5 deg), the shoulders (1.8 cm) and the head, under an envelope that
  decays bout by bout (×1.25 when big).
- Bout 1, the burst (1.15 s, 1.35 big): the head tips back 18 deg and the trunk back 8 deg. Both hands go to the belly,
  or for the point the arm drops to a half point (35 deg down, bent, the finger still on the target) and the other
  hand goes to the belly.
- Bout 2, doubled over (1.8 s, 2.3 big): the trunk forward 28 deg (40 big), the knees bending, the head down. The free
  hand slaps the front of the thigh every 440 ms (2 slaps, 3 big). For the point the arm keeps half-pointing.
- Bout 3, rising (1.2 s): the bounces die away. The point jabs out once more, then drops.
- A tear wiped: one hand comes up via the chest, and the index runs under the eye (a two-stroke wipe).
- An exhale with a small head shake, then rest.

## Judge

`checks.ts hopAt` treats `clip.react` windows as moving-support windows (`air` from the hop, `dyn` for the whole
clip), as for the other whole-clip staged modules: feet that leave the floor or step are not flagged as sliding or
ungrounded there. There is no speed allowance: the flinch, the pounds and the slaps were reshaped to stay under 5 m/s
and 150 m/s² (all 24 after runs pass smoothness).

## Metrics (`scripts/react-metrics.ts`)

`npx tsx scripts/react-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]`. The metrics measure
the pose, so the before runs are measured the same way.

| UI-path runs, seeds 5801-5806         | before            | after           |
|---------------------------------------|-------------------|-----------------|
| startle: flinch latency (ms, hands 15 cm up) | 220-560 (one never) | 90-120   |
| hand rise (cm)                        | 32-99             | 52              |
| head pulled back (deg)                | 0-1.3             | 10.8-11.1       |
| shoulder lift (cm)                    | 0                 | 4.5             |
| backward travel (m)                   | 0.34-0.67         | 0.38-0.70       |
| airborne (ms)                         | 0 (3 of 6) / 310-320 | 270-300      |
| hand on the chest (ms)                | 0-100             | 5740-5930       |
| startle smoothness                    | 2 of 6 pass       | 6 of 6          |
| tantrum: foot stamps                  | 0-7 (march lifts) | 10-11           |
| fist pounds (incl. flail drops)       | 1-3               | 7-8             |
| head-shake reversals                  | 0                 | 22-26           |
| tantrum smoothness                    | 1 of 6 pass       | 6 of 6          |
| point and laugh: bounce (Hz)          | 1.0-1.6           | 4.1-4.7         |
| bounce amplitude (deg, chest pitch)   | 0.8-1.3           | 1.9-2.5         |
| decay (last third / loudest third)    | 0.41-1.0          | 0.32-0.55       |
| head tipped back (deg)                | 3.5-42            | 15.8-16         |
| point held (ms)                       | 1410-2470         | 1540-1800       |
| laugh hysterically: bounce (Hz)       | 1.4-1.9           | 3.9-4.8         |
| bounce amplitude (deg)                | 1.5-2.7           | 2.9-3.6         |
| decay                                 | 0.38-0.86         | 0.30-0.46       |
| doubled forward (deg)                 | 13-38             | 35              |
| head tipped back (deg)                | 3.4-17            | 21.2-21.4       |
| thigh slaps                           | 0                 | 2-3             |
| hard checks                           | pass              | pass            |

Definitions: flinch latency is the time from the start of the wrists' rise until they are 15 cm up. A stamp is an
ankle ≥ 7 cm up, then contact at ≥ 0.6 m/s. A pound is a wrist drop of ≥ 25 cm within 400 ms at ≥ 1.5 m/s. A shake is a
head-yaw reversal of ≥ 8 deg. The bounce is the chest's pitch minus its 300 ms moving average. A slap is the palm
within 6 cm of the thigh's front at ≥ 0.8 m/s. A point is an elbow under 30 deg of bend, the wrist ≥ 0.45 m out and no
more than 25 cm below the shoulder. The before point numbers are long because the router held `point_forward` for the
whole beat.

## Rough edges

- Startle ~9.5 s and tantrum ~11 s are long next to the router's 4-10 s clips. The beats' budgets are not stretched
  to fit, and the clip length is the routine's.
- The pound count includes the flail's downward swings (the first 6-7 are the real pounds).
- No flop to sit at the end of the tantrum.
- No eyelids or brows: "wide-eyed" is the chin up and the eyes on the stimulus, not wider eyes.
- The bounces are small (2-3.6 deg) and fast. They read in playback, but a still contact sheet shows only the posture
  (back, doubled, upright).
- "laugh hysterically" (previously mostly fine) is now staged. By eye, the doubled-over posture is kept, and it adds
  the head-back burst, the bounce, the slaps and the tear.
- "stomp your feet in anger" goes to the tantrum, not to stomp.ts.
- The startle's stimulus is always straight ahead, and the turn away is always to the right (so the front-three-quarter
  camera sees the crossed arms).

## Sheets

`out/react/sheets/<prompt>_{before,after}.png` (front34, side, and close-ups; seeds 5801 / 5803 / 5805 after), plus
`get_scared_and_jump_back_after_hop.png` (0.3-2.3 s: the flinch and the hop) and `throw_a_tantrum_after_pounds.png`
(0.9-3.6 s: the pounds and the stamps).
