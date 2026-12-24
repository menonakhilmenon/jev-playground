# Kitchen prep and sawing (prep.ts)

`src/humanoid/prep.ts` stages these prompts for the whole clip:

- Chop: "chop vegetables", "chop an onion", "dice carrots", "cut vegetables on a cutting board", "slice a cucumber",
  "mince garlic" (a food word after chop / dice / slice / mince / cut, or "on a cutting board"). The food drawn follows
  the words: an onion / garlic is an onion half, "vegetables" is a carrot, and there are also a cucumber, zucchini,
  celery, potato, pepper and tomato.
- Knead: "knead dough", "knead bread dough", "knead the pizza dough", "make bread", "bake bread".
- Saw: "saw a piece of wood", "saw wood", "saw the plank in half", "saw a log / a board", "saw off a branch",
  "sawing a piece of wood", "cut a plank with a handsaw", "cut wood with a saw".

"with your left hand" / "left-handed" mirrors chopping and sawing. These are left alone: "chop chop", "karate chop",
chopsticks, a pork / lamb chop, "chop wood" / "chop down a tree" (an axe), "cut the cake / your hair", "roll the dice",
"knead a muscle", "knead my shoulders", "knead the knots in your back" (massage), a cat kneading, "saw the movie",
"i saw a bird", "he saw a ghost and ran", "she saw a piece of wood and picked it up", a seesaw, a chainsaw / table saw.
Prompts that walk, run, jump, dance or sit go to the router.

Off switches: `HUMANOID_CHOP=0`, `HUMANOID_KNEAD=0`, `HUMANOID_SAW=0`. The saw switch also turns off the script
writer's note (below). With all three off, the 48 kitchen runs (`out/kitchen/before`, `out/kitchen/after`) and the
structural regression set (`out/critic/eval/runs.json`, 18 clips) recompile byte-identical to HEAD. With them on, the
regression set and the hammer / vacuum runs (`out/vachammer/after`, 30 clips) are byte-identical too: only the target
prompts change.

## Why it broke (audit 2026-12-24, `out/audit-1224/notes.md`; UI-path runs seeds 7101-7106, `out/kitchen/before`)

- **No module staged the work.** The router picked a forward bend (`look_down` + `lean_forward`) with one or both arms
  reaching low and held still: no counter, no board, no knife, no dough, no bench, no plank, no saw. Strokes (the tool
  hand rising and falling >= 2 cm, or travelling along the blade line >= 8 cm) were 0-4 a clip at 0.25-0.76 Hz.
- **"saw a piece of wood" was misparsed.** The ScriptWriter LLM (`direct/script.ts`, planner `script`) got the bare
  prompt with no subject and read "saw" as the past tense of "see". All 6 before-runs got
  "notices a piece of wood on the floor" (or "spots ...") and were staged as a 3-4.6 s glance down. Nothing in the
  engine rewrote the prompt, so the misreading came straight from the LLM's plan.

## The parse fix

`prep.ts sawVerbOf(prompt)` is true for the cutting verb:

- "saw" at the start (optionally after please / now / carefully / slowly / go / just), followed by wood, a plank, a
  board, a log, a branch, a beam, lumber, timber, a 2x4, a post, a pipe, a dowel, a stick, "a piece of wood", "in
  half" or "in two" (or "through" / "off" / "up" / "down" / "into" before them);
- "sawing" / "sawed" before the same words;
- a handsaw named, "with / using a saw", a sawhorse, or "cut ... wood / a plank / a board ... saw".

It is false when a subject comes before "saw" (i / he / she / they / we / you / it / who / someone / people / that /
which / just / never / then / and ...), and for a seesaw, "sawing logs" for sleep, and power saws.

`script.ts promptNote(prompt)` adds one line after the prompt in the writer's `write`, `writeAnchored` and `repair`
calls: `Note: "saw" here is the verb: cutting wood with a handsaw (push-pull strokes), not the past tense of "see".`
For every other prompt, and with `HUMANOID_SAW=0`, the note is empty, so those calls are unchanged. After the fix all
6 "saw a piece of wood" runs plan "sets up to saw the wood" / "saws the wood with ... push-pull strokes". The staging
works from the prompt's words (`prepOf`), not from the plan, so it would stage the saw even from a misread plan. The
note is there so the plan, the character and the beat budget match the prompt.

## What it does

prep.ts rides on handtool.ts's run. `handToolRunOf` asks `prepOf` when none of its own vacuum / hammer words match,
and `handToolRoutine` hands a chop / knead / saw run to `prepRoutine`. So compile.ts's precedence slot (right after the
phone staging), `handToolSegment`, `clip.handtool`, the self-correct guard (`selfcorrect.ts handToolPart`) and the
judge's hooks are the same ones the hammer uses. compile.ts copies the seat's `prep` record with its times shifted.
`clip.handtool` gets `chops` / `runs` / `sweep` (chop), `kneads` (knead) or `pushes` / `saws` / `drop` (saw). Nothing
steps, so `dyn` is false and the judge's support checks apply in full.

The body is door.ts's standing model (`solveDoorFrame`) with the feet planted, the trunk leaning and turning, and the
head aimed at the work. The hands use table.ts's grip solve (`solveGoal`, `bestGrip`). The tool's pose is the hand's.
The goal is a point of the tool (the knife's tip, a saw tooth) with the hand's full orientation, and the miss is fed
back. When the tool point misses by more than 4 mm, the orientation is eased toward what the arm reached and solved
again. Keyed programs (cubic Hermite, Catmull-Rom tangents, zero at stops) drive the tools and the hands.

### Props (props.ts)

- `KITCHEN`: a kitchen counter (90 cm top), a cutting board, the foods (radius, skin / flesh colours, dome = a half
  lying flat), the dough (r 7.5 cm, squashed to 62 %), and the saw's plank (3.8 x 9 cm, on handtool.ts's 88 cm
  workbench at z 0.47, the cut line 19 cm out to the tool side, 12 cm past the bench's edge).
- `PREP_HAND.knife`: a chef's knife held in the fist. Its axis is tipped 68 deg from the thumb toward the fingers
  (the blade in line with the hand), its edge is on the fingers' side, and `heel` / `tip` are the edge's ends.
- `PREP_HAND.saw`: a 50 cm handsaw by its pistol grip. The blade is along the fingers' line, and the teeth are 10 cm
  under the grip (`sawTooth(a)`).
- `prepSeatObject` / `prepSeatPose` draw the work and animate it: the uncut part of the food shrinking to the cut
  line, the slices appearing at each cut and being pushed along by the sweep, the dough's flatten / stretch / fold /
  turn, the kerf's slots on the plank's faces, and the offcut tipping off and lying on the floor.
  `prepFocusAt` frames the close-up (`run-sheet.ts --hand`).
- Seat kinds: `kitchen` (not sittable: `checks.ts NOT_SITTABLE`) and `workbench` with `prep`.

### Chop

- The knife's tip stays on the board 13.5 cm beyond the food's axis, and the blade rocks on it. The edge's angle to
  the board goes from 2.5 deg at the bottom of a stroke (the blade through the food) to 15.5-18 deg at the top (the
  heel up 4.5-5 cm). The tip slides 8 mm forward on the way down.
- Three runs of 9-11 strokes at 3.3-3.8 Hz, with a 480 ms pause between runs. The cut line moves a slice (about 4 mm)
  toward the free side during each upstroke. Over the clip it travels 11 cm along an 18 cm carrot.
- The guide hand's fingertips stay on the food's top 1.8 cm behind the blade, the fingers bent toward it and the palm
  down. The hand creeps back with the cut (9.7 cm) and shuffles a little in the pauses.
- At the end the guide hand comes off and rests on the counter. The blade, held low, sweeps the slices about 10 cm
  toward the tool side, then lifts.

### Knead

- The dough is on a floured patch, 47 cm out. Each cycle takes about 1.1 s:
  - push (380 ms): both heels of the hands press the dough down and push it 7.5 cm away, the dough flattening and
    stretching. The trunk rocks 7 deg further in, the pelvis goes 3 cm forward and the hips dip 2.5 cm.
  - reach and fold (350 ms): the fingertips take the far edge and fold it back over the top.
  - quarter turn (280 ms): the hands go to the dough's sides, palms in, and turn round it 48 deg while the dough
    turns 90 deg.
  - back onto the top (110 ms).
- 5-7 cycles. After the last one the hands come to rest flat on the counter beside the dough. The base lean is 27 deg.

### Saw

- The free hand pins the plank flat on the bench. The saw's teeth go into the kerf at 47 deg (forward-down in the
  plane of the cut line).
- The strokes are three short starting strokes near the heel (10 cm), then 11-13 full push / pull strokes of
  28-32 cm along the blade (push 300-330 ms, pull 250-280 ms; ~1.7 Hz). The last stroke is lighter.
- The body rocks with the saw: the pelvis goes 6 cm forward and the trunk 4 deg further over as the hand pushes out,
  so the shoulder adds to the arm's stroke.
- Shoulder, elbow and wrist stay in line. The tool elbow's swivel is searched every frame (within ±6 deg of the last
  frame's) so that the elbow stays in the stroke plane and below the shoulder (`planeGrip`).
- The kerf deepens from the plank's far top corner (a 45 deg saw first meets the plank there) to its near bottom
  corner. The tooth in the kerf is the middle of the teeth line's chord through what is left. The offcut drops off at
  the last stroke, and the saw comes up just out of the cut and is held.

## Measured (`scripts/prep-metrics.ts`, UI-path runs seeds 7101-7106; before = HEAD 19ef5f9, after = this change)

| prompt | | strokes | rate | stroke | tool / prop | judge hard + smooth |
|---|---|---|---|---|---|---|
| chop vegetables | before | 2-4 | 0.25-0.76 Hz | palm rise 3.4-41 cm | no knife, no board | 6/6 pass |
| | after | 29-32 | 3.3-3.5 Hz | heel lift 4.5-5.0 cm | tip 0.1 cm on the board; guide fingertips 0.3 cm on the food, creep 9.7 cm; 27-30 slices | 6/6 pass |
| knead dough | before | 1-2 pushes | - | heels' drop 0-2.7 cm | no dough | 6/6 pass |
| | after | 5-6 pushes | 0.88-0.91 Hz | heels' drop 8.1-8.4 cm, forward 13 cm | heels 0.2-0.3 cm on the dough's top; lean 27 deg; 450-540 deg of turns | 6/6 pass |
| saw a piece of wood | before | 0-1 | - | - | a glance down ("notices a piece of wood") | 6/6 pass |
| | after | 14-15 | 1.69-1.75 Hz | 30-31 cm | blade 47 deg; teeth 0.1 cm off the kerf; elbow 0.4 cm off the stroke plane; free palm 0.2 cm on the plank; offcut drops | 6/6 pass |
| cut a plank with a handsaw | before | 1-3 | 0.26-0.30 Hz | 26-71 cm (arm swings) | no saw, no plank | 6/6 pass |
| | after | 14-15 | 1.69-1.75 Hz | 30-31 cm | as above | 6/6 pass |

Sheets: `out/kitchen/sheets/<prompt>_{before,after}.png` (seeds 7101 and 7104, `--hand`).

## Limits

- The three routines vary little across seeds: the counts, timings and angles jitter, but the layout is fixed (the same
  food length, board, plank and cut line).
- The knife hand holds the knife from the start (there is no pick-up), and the saw comes to the work during the
  450 ms blend-in. The claw grip is the mannequin's straight fingers angled down onto the food, because the fingers
  cannot curl.
- Kneading's quarter turn turns the hands 48 deg about the dough while it turns 90 deg, so the dough slides a little
  under the palms.
- The kerf is drawn as dark slots on the plank's faces. The blade passes through the plank without being clipped.
