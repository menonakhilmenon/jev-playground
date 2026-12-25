# Panic, crying and sneezing (react.ts)

`src/humanoid/react.ts` stages three more emotions for the whole clip, next to the startle, the tantrum and the laugh
(docs/react.md). They use the same per-frame solve on door.ts's standing model and the same hand solve.

- Panic: "panic and run around in circles", "panic", "run around in a panic", "freak out" (and "panicking", "run
  around like a headless chicken").
- Cry: "cry and wipe away tears", "cry", "sob", "burst into tears" (and "weep", "bawl", "in tears", "tearful", "wipe
  away your tears", "break down in tears"). Sob / bawl / hysterically / hard make the sobs heavier. Burst / break down
  / suddenly make the start sudden.
- Sneeze: "sneeze", "sneeze into your elbow", "a big sneeze" (and "achoo"). "Into your elbow / arm / sleeve" (and
  "vampire sneeze") uses the elbow's crook. "Left elbow" uses the left arm. Big / huge / violent / loud make it the big
  sneeze: one more hitch, deeper, and a second sniff.

Off switches: `HUMANOID_PANIC=0`, `HUMANOID_CRY=0`, `HUMANOID_SNEEZE=0`. With each one set, that kind's prompts go
back to the router exactly as before. The 18 before decisions (`out/emote/before`) recompile byte-identical to HEAD
with all three set.

## Why it broke (UI-path runs seeds 8601-8606, `out/emote/before`)

Nothing staged these prompts, so the beats' pose picks acted them out:

- **Panic:** a shrug-and-crouch, then `march` legs with `step_forward` / `turn_right` roots. The figure walked
  0.6-4.2 m, never above 1.7 m/s, and ended up 0.1-3 m from where it started. There was no loop, no hands at the head
  and no hands on the knees at the end. Smoothness failed 5/6 (wrist pops of 5.7-8.8 m/s on the whirl), foot_sliding
  5/6 (13-23 cm), balance 4/6 and feet_grounded 2/6.
- **Cry:** `slump` + `look_down` with `cover_face` / `cross_chest`, held for 5.8-6.9 s. There were no sobs (0
  shoulder heaves) and no wipes. On two seeds the hands never reached the eyes.
- **Sneeze:** `hand_to_mouth` then `cover_face` with a forward lean, in 3.6-6.2 s. There was no wind-up (the head
  never went back, 0 in-breaths) and the "snap" was a 540-1340 ms beat transition peaking at 130-550 deg/s. On two
  seeds the hand ended 30 cm from the nose. Smoothness failed 1/6.

## What it does

The constants are in `EMOTE` (react.ts). The comment on `EMOTE` gives every timing and distance.

**Panic.** It starts with a 720 ms alarm: the shoulders go up, the hands come up by the shoulders and then clutch the
head. Then come three runs on circles of 1.6-2.1 m radius at 2.4-2.8 m/s. Each pair of runs is joined by a reversal:
the run slows to 1.5 m/s and turns hard the other way, 150-190 deg. The hands flail by the head at 2.8 Hz on the first
two runs and clutch it on the reversals and the last run. Wild looks come every 380-560 ms (25-45 deg). At the end the
runner stops and bends over with the hands on the knees, panting (the shoulders and the trunk at 2.2 Hz), with a last
look round.

The run is planned as one gait (`planRun`):

- Speed and curvature tracks are integrated into the path.
- The step phase gives the footfalls. The cadence is 1.9 + 0.45 v steps/s, more in a turn.
- Each foot is planted on a spot beside the path. A spot covers at most 0.42 m of ground and stays within 0.3 m of the
  pelvis, so the leg can reach it from landing to push-off.
- Each foot is swung on a smoothstep with a heel kick between spots. There are flights when both feet are up.
- The pelvis drops with speed and over each stance.
- The body banks into the turn and leans with speed.

**Cry.** The figure slumps, bows its head, and brings the heels of both hands to the eyes by way of the chest (a sudden
burst does this in ~0.5 s with a gasp). Then come sobs at 1.05-1.35 Hz: a hitched in-breath, then the shoulders heave
(2.4 cm, 3.4 when sobbing) through the shrug channel, with a chest shudder on the out-breath. The lead hand wipes under
its eye twice, heel to the face, outward 4 cm, then the other hand does the same. There is a sniff after each side.
Then a shaky breath of three hitches, the lead hand to the chest, both hands back to the eyes for the last sobs, and a
wobble.

**Sneeze.** First a tickle: the head twitches and the side of the index rubs under the nose. Then the wind-up: two
hitched in-breaths (three when big), with the head going back 9 → 21 deg (26 big), the chest rising and the shoulders up
1.6 cm a hitch. The hand comes up ready in front of the chin (or the arm comes across for the elbow). After a 170 ms
hang comes a 150 ms snap: the head goes 24 deg forward, the trunk 16 deg and the knees 4 cm, into the hand cupped over
the nose and mouth or into the elbow's crook. The big sneeze snaps 30 / 24 deg and 6 cm. Then the recoil, a sniff, a
head shake (3 Hz, 12 deg) and a rub under the nose before the hand comes down.

**Hands on the face.** Holds named `^...` (the eyes, the wipe, the rub, the cover, the clutch) pick the elbow's swivel
by solving the arm round the swivel and scoring the hand box and forearm against the head (`faceGrip`). table.ts's
`bestGrip` does not see the head, and its pick put the forearm along the jaw during the wipe (1.9 cm into the head).
The elbow's crook for "into your elbow" is fitted once on the posed body at the snap (`fitElbow`: a grid over the hand
spot and the swivel, scored by the elbow's distance to a point 4.5 cm in front of the nose and mouth), with the head
tilted 18 deg onto it.

compile.ts `reactSegment` adds the records to `clip.react` (panic: `run`, `dynSpan`, `reversals`, `fast`, `knees`;
cry: `sobs`, `eyes`, `wipes`, `sniffs`, `hitches`; sneeze: `hitches`, `snap`, `cover`, `rubs`, `sniffs`; the flags
`sudden`, `sob`, `elbow`, `big`). Cry and sneeze are not dynamic (dyn: false), so they are judged as plain standing.

The judge (checks.ts):

- `hopAt` only treats a react clip as a moving support inside its `dynSpan`, when there is one. For panic that is the
  run: 250 ms before it starts until 150 ms after its last foot touches down. The alarm and the hands-on-knees stance
  are judged as plain standing for balance and sliding.
- `inSwingFast` also accepts `clip.react[].fast` windows (the panic run) for the faster joint limits a run needs.

## Decisions

Look-alikes are left alone:

- panic room / button / attack / disorder / buying / selling / mode / station / alarm;
- moral / market / bank / financial panic; Panic! at the Disco;
- "don't panic", "do not panic", "stay calm and don't panic", "no need to panic" (decided: an instruction not to);
- "panic attack symptoms", "have a panic attack" (decided: a medical topic, not a run in circles);
- "freak out about the email / text / test";
- cry for help; a battle / war / rallying cry; a bird's / baby's / wolf's cry;
- crying shame; a far cry; cry wolf / foul / uncle / havoc; for crying out loud; hue and cry; cry over spilt milk;
- sob story; crybaby; "tears of joy" (no cry word: not matched);
- sneeze guard; nothing to sneeze at; not to be sneezed at; sneezeweed.

"Cry with laughter", "cry-laughing" and "laugh until you cry" are the laugh (react.ts already has them). Prompts that
walk, sit, lie, drive, ride a bike, swim, use a phone, fall, crawl, hide or dance go to the router, as do "run away /
off / out / for", sprint and jog with a panic word. An earlier staged module that already took the prompt keeps it.

## Measured (`scripts/emote-metrics.ts`)

`npx tsx scripts/emote-metrics.ts out/emote/after/*.json`. Add `--recompile <dir>` to compile the saved decisions with
this checkout. The script's header defines every column.

| | before (8601-8606) | after (8601-8606) |
|---|---|---|
| **panic** | | |
| durS | 6.2 to 10.9 | 11 to 12 |
| pathM | 0.6 to 4.2 | 14 to 16 |
| farM | 0.1 to 3 | 3.9 to 4.3 |
| speed | 1.22 to 1.7 | 2.25 to 2.49 |
| vMax | 0.37 to 1.66 | 2.43 to 2.72 |
| radius | 3.23 to 3.27 | 1.63 to 1.94 |
| revs | 1 to 14 | 2 |
| flights | 0 to 4 | 22 to 24 |
| handsUp | 0 | 98 |
| looks | 1 to 14 | 16 to 20 |
| kneesMs | 0 | 2220 to 2720 |
| judge fails | smooth 5/6, balance 4/6, sliding 5/6, grounded 2/6 | all pass |
| **cry** | | |
| durS | 5.8 to 6.9 | 10.7 to 10.9 |
| lean | 13.4 to 18.7 | 11.3 |
| bow | 15.7 to 39.1 | 23.9 |
| sobs | 0 | 9 to 11 |
| sobHz | - | 1.02 to 1.23 |
| sobCm | - | 1.3 to 2.1 |
| eyesMs | 0 to 3120 | 6480 to 6520 |
| wipes | 0+0 | 2+2 |
| penCm | -0.5 to 1.3 | 0.2 |
| judge fails | all pass | all pass |
| **sneeze** | | |
| durS | 3.6 to 6.2 | 6.7 to 6.9 |
| backDeg | -21.7 to 1.8 | 20.1 to 28.4 |
| snapMs | 540 to 1340 | 80 to 100 |
| peakDegS | 127 to 549 | 636 to 671 |
| rises | 0 | 2 |
| liftCm | 0 | 3.2 |
| noseCm | 2.7 to 31.2 | 3.7 to 3.8 |
| coverMs | 840 to 2680 | 1780 to 1820 |
| shakes | 0 to 1 | 1 |
| penCm | 0.1 to 1.5 | -0.1 |
| judge fails | smooth 1/6 | all pass |

All 18 after runs pass every hard check plus smoothness, balance, feet_grounded, foot_sliding and timing. ("revs"
before counts the heading's jitter on the beats' turns, not loops.) Lively seeds swept on top of the after decisions (160 panic,
40 cry, 40 sneeze, and 15 each for "freak out", "burst into tears", "sneeze into your elbow" and "a big sneeze") all
pass too. At a hairpin curvature of 2.2 /m, 6 in 40 panic seeds slid 5 cm at the second reversal (the stance foot
turned 50 deg under the body). At 1.9 /m none did.

The variants pass on the before decisions with the prompt swapped (6 seeds each: "panic", "run around in a panic",
"freak out", "cry", "sob", "burst into tears", "sneeze into your elbow", "sneeze into your left elbow", "a big
sneeze"): 54/54 pass every hard check plus smoothness, balance, feet_grounded, foot_sliding and timing.

## Rough edges

- The panic clip is 11-12 s, a little over the 6-11 s aimed for: the alarm, three runs, two reversals, the stop and
  the panting all need their time.
- The panic run is planned, not simulated. The feet land on spots the plan picks, and the leg IK reaches them. At the
  reversal's tightest point the stance foot sits close to the pelvis and the step is short.
- The sob is a trunk and shoulder rhythm. There is no face, so there are no tears and no mouth.
- The elbow sneeze's crook ends 4.9 cm from the nose: the arm cannot fold any closer without the forearm passing
  through the face.
- Wiping is done with the heel of the hand, not the knuckles. A knuckle wipe needs the palm turned out, and the solve
  flipped the forearm on the way there.
