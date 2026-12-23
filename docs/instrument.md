# Playing an instrument (instrument.ts)

"play the guitar", "play air guitar", "play the drums", "play the violin", "play the piano" and "play the trumpet" are
staged by `src/humanoid/instrument.ts`. `HUMANOID_INSTRUMENT=0` gives the old behaviour.

## Why it broke (audit 1223d; UI-path runs seeds 3601-3606, `out/instrument/before`)

- **No instrument hold in the library.** The router built each instrument from what there was:
  - guitar: `cross_chest` / `reach_forward` / `point_forward` arms. One arm pointed out, then the forearms folded or a
    hand went to the hip;
  - violin: `cross_chest` with `tilt_left`;
  - trumpet: `reach_forward`, `hand_to_mouth` or `clap`;
  - drums and piano: standing, bent forward, with both arms `reach_forward` / `swing_forward`.
  Self-correct added custom arm poses ("plays an imagined guitar", "reach both forearms..."). Nothing was held and
  nothing cycled at the instrument's rate.
- **The scripts are one or two beats** ("sets up an imaginary guitar", "plays it with repeated strums"), so a pose per
  beat can never strum, bow or strike.
- **The drums and the piano were played standing.** The prompt doesn't say "sit", so the chair staging never ran.
- **Air guitar is a move card** (`data/anchor/cards/air_guitar.json`). Its card poses put the hands at the chest with
  the head thrown back, and there was no strum cycle.

## What it does

- **Run.** It starts at the first beat on the spot that does nothing else (walk, jump, kick, kneel, a bow to the
  audience, ...). It takes in the following beats. A beat that lowers the instrument, rests or lets the arms fall
  ends it as a `drop` beat. For the violin, "bows the violin" counts as playing.
- **The instrument is a frame.** `props.ts` defines `guitarFrame` (the spine), `violinFrame` (the chest),
  `trumpetFrame` (the head), and `KIT` / `PIANO` in front of the seat. The hands are solved onto it per frame
  (`floorreach.solveArm`, one elbow swivel per arm per run), and the renderer draws the prop on the same frame. The
  run is played raw: a real-motion window, so the lively and idle layers can't pull the hands off.
- **guitar** (right-handed):
  - The body sits across the belly over the right hip. The neck rises to the left at 26 deg.
  - Fretting hand: under the neck, 0.39-0.55 m out from the body's centre, elbow ~85-100 deg. It moves to a new
    place each bar (a 140 ms slide) with a small press on each beat.
  - Strumming hand: over the sound hole, forearm across the upper bout. It strums down-up once a beat (112-132 bpm),
    with 16th-note bars now and then. The wrist turns with the stroke.
  - Body: the head dips to the neck every ~2-3 s, there is a nod on the beat, a sway every two beats, a knee bob, and
    a toe tap on the beat (heel down).
- **air guitar**: the same hold with no prop.
  - A wide rock stance, stepped into.
  - 16th-note strums, and a windmill (the arm circles back, over the top and down across the strings) a bar into each
    riff.
  - Head banging on the beat.
  - A solo (the beat's words say solo / high note / leans back; otherwise the middle of the run): the trunk leans back
    12 deg, the neck goes up to 50 deg, the fretting hand moves high up the neck with vibrato, a fast tremolo, and
    the face turns up.
- **violin**:
  - Held under the chin on the left collarbone, pointing 46 deg to the left. The head is tilted onto it.
  - Left hand: under the neck, with 6 Hz vibrato and a position shift every other stroke.
  - Bow: it runs across the strings over the bridge, perpendicular to them, travelling 0.12 to 0.50 m from the
    contact. Long strokes take 0.8-1.15 s, and there are short détaché passages. The bow prop runs from the hand
    through the contact.
  - A slow sway.
- **trumpet**:
  - The mouthpiece is at the lips and the bell points forward, 7 deg down.
  - Right hand: behind the valves, fingers on the buttons, pressing in 8ths / 16ths.
  - Left hand: round the valve casing.
  - The bell lifts on the long notes. Between phrases there is a breath (the shoulders rise 1.8 cm). A sway and a
    knee bob.
  - The prop travels with the left hand on the way up and down.
- **drums** (seated): the chair staging (`chair.ts` chairRoutine) on a stool, with the play laid over its seated
  window (`seatedPlay`).
  - A run that opens the clip starts seated, so there is no stepping through the kit.
  - Groove (104-118 bpm): the right stick on the ride in 8ths, the left on the snare on 2 and 4. The kick (the right
    toe on the pedal, heel down) is on 1 and 3, the hi-hat foot on 2 and 4.
  - Every other bar there is a fill down the toms (R rack, L rack, R floor tom, L snare), then a crash.
  - The sticks cock up between strokes (a 7 cm hover, 17 cm before an accent) and strike down onto the piece. The
    stick props are drawn along the hands.
  - The trunk leans in 6 deg, and the head is down to the snare with a nod on the beat.
- **piano** (seated): on a bench at a low (digital-style) piano. The keys' top is at 73 cm. The case is 83 cm tall so
  the front view isn't blocked.
  - Right hand: a melody at 4-6 notes/s, each a 1.4 cm press with steps along the keys.
  - Left hand: chords on the beat.
  - The hands move to new places each 1.5-2.6 s phrase.
  - The trunk leans in 8 deg and sways with the hands. The head is down to the keys.
- **Timing.** Playing time is the play beats' budgets x1.2, clamped (guitar / violin 5.2-8 s, trumpet 5-7.6 s, air
  guitar 6.5-10 s, drums / piano 5.6-8 s). The seated window is stretched to it. Partial last bars still play up to
  the window's end.
- **Precedence.** The instrument run takes the place of a chair run ("sit at the piano and play"), and of the fall,
  hand-look, clap and box runs. It is never staged on another move card, but the `air_guitar` card is staged here.
- **Self-correct.** `instrumentPart` protects every part of a run beat.
- **Props** (`props.ts`):
  - held (`clip.held`, `heldLayer`): `guitar`, `violin`, `bow`, `trumpet`, and two `stick`s;
  - seats (`clip.seats`, `seatLayer`): `drums` (a stool and the kit), `piano` (a bench and the piano).

## Measured (`scripts/instrument-metrics.ts`, 10 ms samples over the playing window; ranges over the 6 seeds)

What each column means:
- `eL` / `eR`: the palms' distance (cm) from their place on the implied instrument. The instrument is the frame the
  staging and the renderer use, put on the sampled body. For the before runs (no seat), the kit and keyboard sit where
  a seat would be.
- `hold`: the share of frames with both hands within 6 cm (drums: strokes within 8 cm).
- `rate`: strokes per second. Guitar: down-strokes. Violin: bow changes. Trumpet: valve presses. Drums / piano: hits
  or presses from both hands.
- `amp`: cm. Strum or bow travel, the stick lift, or the press depth.
- `head`: the face's pitch down in degrees (trumpet: the bell's pitch).
- `look`: the share of frames with the face within 25 deg of the fretting hand.
- `seated`: the share of frames with the pelvis below 0.7 m.

| prompt | | eL | eR | hold | rate | amp | head | look | seated | prop |
|---|---|---|---|---|---|---|---|---|---|---|
| play the guitar | before | 20-28 | 19-27 | 0.00 | 0.0-0.7 | 15-29 | 18-42 | 0-0.17 | – | – |
| | after | 0 | 1 | 0.99-1.00 | 1.8-2.5 | 12-13 | 14-15 | 0.20-0.22 | – | guitar |
| play air guitar | before | 29-38 | 11-25 | 0.00 | 0.8-1.2 | 13-21 | -60 to -25 | 0-0.15 | – | – |
| | after | 0-6 | 1 | 0.37-0.49* | 5.1-6.0 | 53-57 | -26 to 22 (solo face up) | – | – | (none: air) |
| play the violin | before | 53-66 | 27-32 | 0.00 | 0.0-0.7 | 32-44 | 12-22 | 0-0.05 | – | – |
| | after | 0 | 2 | 0.90-0.98 | 0.8-1.6 | 29-31 | 25-27 | – | – | violin + bow |
| play the trumpet | before | 21-69 | 16-74 | 0.00 | 0.0-0.8 | – | – | – | – | – |
| | after | 0 | 0 | 0.95-1.00 | 1.9-3.4 | 1 | bell +2-3 | – | – | trumpet |
| play the drums | before | 46-67 | 21-90 | 0.00 | 0.4-2.1 | 45-105 | 30-51 | – | 0.00 | – |
| | after | 3-5 | 2-5 | 0.95-1.00 | 4.0-4.4 | 30-34 | 29-30 | – | 1.00 | stool, kit, 2 sticks |
| play the piano | before | 11-81 | 8-78 | 0.00 | 0.5-1.4 | 3-47 | 25-39 | – | 0.00 | – |
| | after | 0 | 0-1 | 1.00 | 4.2-5.6 | 1.6 | 30 | – | 1.00 | bench, piano |

\* The air-guitar hold is measured against the riff's neck: the solo raises the neck and the windmill takes the hand
off the strings on purpose.

By eye (front / side / close-up sheets; the final fresh UI batch is `out/instrument/final`, seeds 3601-3606): before 0/36 read as playing. After: guitar 6/6,
violin 6/6, trumpet 6/6, drums 6/6, piano 6/6, air guitar 6/6 (a rock stance and strum; no prop, by design).
Structural regress (`out/structural/eval/runs.json`): 19/19 clips identical. The quality scorecard is unchanged
(0.541; every prompt +0.000).

## Notes

- From a front-right camera, the trumpet's right forearm crosses below the face (the hand on the valves is 16 cm in
  front of the lips). From the side it reads cleanly.
- A seated run with a beat after it stands up on that beat (the chair rise) inside the kit, and the knees pass
  through the snare. The scripts seen end seated or with a `drop` beat.
- From the front-right, the piano case hides the hands below the forearms; the side view reads cleanly.
- The drum sticks' tips land 3-6 cm from the nearest piece's strike point. The wrist can't always point the stick
  exactly.
