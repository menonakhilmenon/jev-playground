# Basic acrobatics (acro.ts)

"do a cartwheel", "do a handstand", "do a forward roll" / "somersault", "do a backward roll", "do a backflip" /
"back tuck", "do a front flip" and "do the splits" / "drop into a split" are staged as one solved whole-body move
(`src/humanoid/acro.ts`). Look-alike words keep their old path: "roll your eyes", "flip a coin", "flip through a
book", "split the bill", "a split decision", "rock and roll", "a banana split". Robot / chair / instrument routines
and anchor-card plans take precedence. `HUMANOID_ACRO=0` gives the old behaviour.

## Why it broke (audit 2026-12-23, seeds 3801-3806, `out/acro/before`)

The pose library has no inverted, rolling, airborne-rotating or split pose. The compiler also grounds the lowest
foot / knee / seat on the floor with the pelvis upright. So the router built each move out of lunge / crouch /
squat / kick / jump_tuck legs with raise_overhead / reach arms, and the scripts softened the words to "a
cartwheel-like sweep". 0/30 runs went upside down:

| prompt | before (6 runs) |
| --- | --- |
| cartwheel | a side lunge and back: trunk tilt at most 20-28 deg, root travel 0.03-0.41 m, no hand on the floor |
| handstand | a crouch and a kick_right: trunk at most 15-51 deg, no hand contact |
| forward roll | a squat / crouch: trunk at most 23-58 deg, travel <= 0.37 m |
| backflip | an upright jump_tuck hop: 390-400 ms in the air, trunk at most 30-39 deg, no rotation |
| splits | a wide lunge / stand_wide: the legs at most 12-73 deg apart |

## The staging

`acroRunOf` picks the move beat (the first beat naming the move), the set-up beats before it ("winds up", "crouches",
"squats") and the finish beats after it ("lands", "holds", "stands", "comes up"). It also reads a repeat count
("two cartwheels", "in a row", up to 3), a side ("to the left", "right leg forward"; otherwise from the seed), a hold
time (handstand / splits), whether the splits come back up, and a side split ("side / middle / straddle splits").
The whole run is solved per frame at 30 fps with the fall pass's body model (`fall.ts solveBody`). That model covers
the pelvis position and orientation, the trunk and head angles, each leg planted or aimed, each arm on a hand target
or a direction, the anatomy projection, and the body's surface spheres kept out of the floor. Here the pelvis may
turn through a full rotation. The keys play raw in a real-motion window, and self-correct keeps every part of the
run's beats.

- **Cartwheel** (about 1.4 s of rotation, in the frontal plane, facing the front throughout): arms up; a side lunge
  onto the lead leg; the lead hand, then the other hand, about 0.36 m on, in line; the pelvis rolls through 348 deg
  over the hands with the legs straddled (136 deg) and the toes pointed; the trail foot lands, then the lead foot;
  the body comes up with the arms up, the weight goes over the lead foot, and the trail foot steps in. Loaded hands
  stay reachable: the pelvis is lowered along y until each loaded shoulder is within 0.55 m of its palm. A hand going
  to or from the floor moves on a straight path from where the free arm would hold it, and never through the floor.
- **Handstand**: arms up; a lunge with the hands about 0.6 m ahead of the front foot; the back leg kicks up first
  (hip extension 40 deg), then the push leg, and the legs meet over the hands. The hold lasts 1.4-3.2 s (the words'
  time) with a small wobble in pitch and in the legs. Then the way back down (the push leg lands first), up out of
  the lunge, and the back foot steps in.
- **Forward / backward roll**: a squat with the hands down; the chin tucked and the back rounded. The body's lowest
  surface stays on the floor while the pelvis pitches through a full turn, and it travels by a 0.2 m rolling radius
  (1.2-1.3 m). The feet come back under where their soles first reach the floor, the hips come up and over them
  into a squat, and the body stands up.
- **Backflip / front flip**: the arms swing back as the knees bend, then swing up as the legs drive. The pelvis
  leaves the floor at 1.0 m going 2.95 m/s up on a ballistic arc (about 0.61 s in the air, the hips peaking at 1.44 m;
  CMU 87_03 / 88_01 peak at 1.47-1.49). The body tucks (knees to chest, hands at the shins) and turns 338 deg back
  (slightly under-rotated, so it lands with the trunk forward) or 372 deg forward. It travels 0.55 m back / 0.6 m
  forward, lands on both feet with the knees bent about 80 deg, and stands.
- **Splits**: the hands go down beside the front leg while the legs slide apart. Front split: pelvis tipped 35 deg
  forward, front hip flexed 110 deg, back hip extended 40 deg, so the legs end about 150 deg apart, each about 75 deg
  from vertical. Side split: the legs out to the sides. The pelvis sinks to the floor. During the hold the body
  breathes and stretches forward over the front leg and back up. The run ends on the floor unless a beat stands
  back up.

The judge (`clip.acro`) skips the feet's grounding / sliding checks inside the move. It skips the balance check in the
dynamic parts: the cartwheel rotation, the handstand kick-up and step-down, the roll, the flight and landing, and
the slide into the split. The handstand hold and the split hold are still balance-checked, with the hands (and a
foot lying on its top) as support. In those dynamic parts the joint speed limit is 16 m/s (CMU: cartwheels 10-11,
backflips 24), the acceleration limit 400 m/s² (CMU backflips p95 450-500), and the bone turn rate limit 2400 deg/s
(CMU backflips p99 2465-3738, world frame).

## Reference

Timing and geometry come from CMU mocap: aggregate statistics only, normalised to a 1.62 m head height. Cartwheels
49_06, 49_07, 90_02, 90_03, 88_07: trunk past 45 deg for 0.8-1.8 s (typically 1.33-1.6); straddle 90-144 deg; pelvis
travel in that window 2.1-3.1 m; pelvis 1.13-1.2 m when inverted. Backflips 87_03, 88_01: trunk past 45 deg for
0.47-0.6 s; hips apex 1.47-1.49 m; crouch 0.72-0.79 m; legs together. Handstands 88_02, 89_05.

The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF
EIA-0196217.

## Measured (`scripts/acro-metrics.ts`)

`npx tsx scripts/acro-metrics.ts <run.json>... [--recompile <outDir>]` reports these per run:

- inv: max trunk tilt in deg.
- invMs: time with the trunk past 135 deg.
- pAbove: max pelvis height above the head.
- rotMs: time with the trunk past 45 deg.
- hands: hand contacts while the trunk is past 45 deg.
- hSlide: palm slide while loaded, in cm.
- strad: the legs' angle when inverted (splits: at any time).
- travel: root travel.
- air: time with no contact.
- land: the feet's contact order and the knee bend.
- pen: penetration, in cm.
- stand: ends standing and balanced.

Fresh UI-path runs (`out/acro/after`, seeds 3801-3806, 6 per prompt; all 30 pass every judge check):

| prompt | after |
| --- | --- |
| cartwheel | 6/6 inverted (trunk 179-180 deg, pelvis 0.60 m above the head, 290-330 ms past 135 deg); trunk past 45 deg for 1.01-1.12 s; 2 hand contacts (lead hand, then trail hand), palm slide 8-10 cm; straddle 136 deg; travel 2.38-2.52 m; trail foot lands first, knee 66-70 deg; penetration <= 1.5 cm |
| handstand | 6/6 inverted 1.99-2.83 s (trunk 177-178 deg); both hands down, slide 1.2 cm; legs together over the top; step-down push leg first; penetration <= 2.8 cm |
| forward roll | 6/6 over the back (trunk 179-180 deg, pelvis low); travel 1.24-1.29 m; up to a squat (knees ~120 deg) then standing; 6/6 end standing |
| backflip | 6/6 a full rotation in the air (trunk 177-179 deg inverted); 750-770 ms without contact incl. take-off; travel 0.54-0.58 m back; lands on both feet together, knees 82 deg; 6/6 end standing |
| splits | 6/6 front split, legs 151 deg apart, hands down beside the front leg (palm slide <= 0.4 cm), a stretch over the front leg in the hold, ends down |

By eye (front and side sheets): 30/30 read as the move.
