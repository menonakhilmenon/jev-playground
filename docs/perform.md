# Writing on a whiteboard, conducting, a magic trick (perform.ts whiteboardProg / conductProg / magicProg)

`src/humanoid/perform.ts` stages these prompts for the whole clip. They run on mlb.ts's frame loop, solved per frame
on door.ts's standing body model, with the hands placed by table.ts's goal solve. The plumbing is the same as the
macarena, the waltz and the party dances: compile.ts `mlbSegment`, `clip.mlb`, checks.ts `hopAt` and selfcorrect.ts
`mlbPart`. The props are drawn by `src/humanoid/performprops.ts`, which props.ts hands the new objects to.

- **Whiteboard:** "write on a whiteboard", "draw on a whiteboard", "write on the chalkboard", "teach at the
  blackboard". Also "a teacher writes on the board", "write on the board", "solve equations on the whiteboard" and
  "lecture at the chalkboard". Kind `whiteboard`.
- **Conducting:** "conduct an orchestra", "conduct a symphony", "be a conductor". Also "conduct the band / choir",
  "orchestra conductor", "like a maestro" and "wave a baton". Kind `conduct`.
- **A magic trick:** "do a magic trick", "perform a card trick", "pull a rabbit out of a hat", "make a coin
  disappear". Also "do magic", "a magician", "sleight of hand", "pick a card", "abracadabra", "vanish a coin" and "pull
  a coin from behind the ear". Kind `magic`. The words choose the trick (`clip.mlb[].trick`):
  - rabbit / bunny / top hat / "out of a hat" / wand → `rabbit`;
  - coin / quarter / "behind the ear" → `coin`;
  - anything else → `card`.

These are left alone (a decision; tested):

- **Board look-alikes:** "whiteboard interview question" (and a board app, session or challenge, whiteboard markers or
  paint); "erase / wipe / clean / buy / hang / move the whiteboard"; "nails on a chalkboard"; an online or virtual
  board; "board a plane".
- **Conduct look-alikes:** "conduct an interview / research / an experiment / a survey / a meeting / business";
  "conduct electricity / heat" and "copper conducts heat"; a train / bus / ticket / lightning / heat conductor;
  "conductor of electricity"; a relay, "pass the baton", baton twirling, a police baton, a majorette.
- **Magic look-alikes:** "the magic of friendship"; a magic carpet / number / word / mushroom / spell; "a trick
  question", a trick shot, trick or treat; "hat trick in hockey"; black magic; skateboard / ski / dog / bike / pen /
  yo-yo tricks; "watch a magic show", "see a magician"; "conjure up an idea".

The bare word "trick" stays with whatever else claims the prompt. "teach a dog a trick" is not magic.

None of the batch's eval-set prompts (out/critic/eval/runs.json, 33 prompts) is claimed.

Off switches: `HUMANOID_WHITEBOARD=0`, `HUMANOID_CONDUCT=0`, `HUMANOID_MAGIC=0`. With all three set, the before
decisions and the structural regression set compile byte-identical to HEAD.

## Why it broke (UI-path runs, seeds 7901-7906, `out/perform/before`)

Audit 1224 batch 9 rated the whiteboard BROKEN and the other two WEAK. Nothing staged any of them, so the planner's
beats were picked from the generic poses (`reach_up`, `reach_forward`, `raise_side`, `point_side`, `arm_out_side`,
`cross_chest`):

- **Whiteboard:** one arm held straight out at shoulder height or across the chest for 4.8-6.1 s. There was no board,
  marker, stroke or travel. The body turned 0-8 deg (one seed 48 deg, which failed balance).
- **Conduct:** big arm spreads and points in held poses for 5.3-8.5 s. There was no beat pattern and no baton, and the
  left hand never cued. The right wrist's low points came at no tempo: 4-11 of them, 33-130 BPM apart. One seed
  failed smoothness (a 20 cm wrist pop).
- **Magic:** a "ta-da" with the arms spread for 5.4-7.6 s and no trick in the hands. One seed failed smoothness.

## What is staged

### Whiteboard (~12.7-13.6 s)

**The board.** A 1.7 × 0.92 m board stands on a stand with legs, feet and wheels. It is 43 cm in front of the body at
125 deg to the left, so the board faces the sheets' cameras. It has an aluminium frame, a tray with a spare marker and
an eraser. The ink is recorded with the board record: per-10 ms rows of the pen plan while a stroke is down, drawn as
a ribbon revealed by time.

**The marker.** The marker is in the right hand, its tip in the pinch. The cap is a record of its own.

**The timeline:**

1. **Uncap.** The marker comes up to the chest. The left hand takes the cap, pulls it 6.5 cm off along the marker's
   axis and holds it at the left hip. The cap follows the left wrist.
2. **Turn.** Three steps turn the body 125 deg to face the board.
3. **Words 1 and 2.** Cursive words come from a small glyph table (e, l, h, t, n, m, o, a, c, u), smoothed with
   Catmull-Rom, for example "one to ten" or "the cat nut". The pen plan is trapezoidal in speed (0.42-0.45 m/s on the
   stroke). Between the two words the tip lifts 3 cm off the board.
4. **Glance.** A glance back at the audience over the shoulder (0.6-0.7 s) twists the torso.
5. **Sidestep.** Two steps move 40 cm to the right along the board while the pen hovers across.
6. **Word 3 and the underline.** The third word goes on the second line with a quick underline, and the pen comes off
   the board.
7. **Turn back and recap.** Three steps turn the body back to 10 deg off the start (facing the audience). The marker
   returns to the chest and the left hand pushes the cap back on.
8. **Present and rest.** The left hand presents the board, palm up and out to the left, then both hands go to rest.

**The body.** The pelvis shifts toward the pen (a third of its offset from the stance, up to ±3.5 cm) and leans 5 deg
in while writing. The look blends the pen, the audience and the board.

**Events:**

- `counts`: the stroke starts;
- `pulls`: the stroke windows;
- `focus`: the glance;
- `dyn`: the step windows (moving support for the judge).

### Conducting (~12.5 s)

**The props.** A 38 cm baton is in the right hand. A music stand stands to the front left, 1.02 m high, its desk
tilted 30 deg.

**The tempo.** 116-120 BPM (`clip.mlb[].bpm`).

**Prep and upbeat.** Both hands come up to the ready, and an upbeat leads in.

**The bars.** Three bars of 4/4:

- **The pattern.** The right hand runs down-left-right-up. Each ictus is a key where the baton stops, followed by a
  flowing rebound. The ictus points are in the chest frame: beat 1 low centre, beat 2 in across the body, beat 3 out
  to the right, beat 4 up. The pattern is scaled by an amplitude track: 0.95 for bar 1 (mf), 0.5 for the hush, rising
  to 1.3 through the crescendo.
- **Body accents.** A small knee dip and a head nod mark each ictus.
- **The left hand:**
  - bar 1: it mirrors on beats 1-2, then cues a section on beat 3, with the gaze turning 28 deg to it;
  - bar 2: it hushes palm down, pressing three times;
  - bar 3: it rises palm up through the crescendo.

**The end.** Both hands rise into a fermata, then a looped cut-off and a 0.5 s hold. The arms come down and the
conductor bows.

**Events:**

- `counts`: the ictus times;
- `bars`: the downbeats;
- phases `prep` / `mf` / `hush` / `cresc` / `cue` / `fermata` / `cutoff` / `bow`.

### Magic (card ~12.3-13 s, rabbit ~9.8-10.5 s, coin ~10.5-11.1 s)

- **Card** (the default): a jumbo deck of 15 cards (8.5 × 12 cm), red backs and white faces with a pip.
  1. **Fan.** The left hand holds the deck up to the audience, backs out. The right hand sweeps it open into a fan
     (120 deg spread) round its edge.
  2. **Pick.** The right hand opens toward the fan ("pick a card"), fingertips over the middle card. The card is
     pulled up, then turned to the audience about the upright and shown high with the head turned away.
  3. **Return.** The card goes back into the fan, and the fan sweeps closed.
  4. **Reveal.** A wave circles in front of the deck. The front card is drawn up, turned out and shown high (ta-da)
     with the deck out to the side. Then a bow.

  The record holds the deck's frame, its spread and the pick's state, plus the frame of the card in the right hand.
- **Rabbit:** a round side table with an upturned top hat.
  1. **Show and flourish.** Both open hands show the hat empty. The wand flourishes: the hand stays still while the
     tip circles twice over the hat (a turn of the wrist).
  2. **Taps.** The wand taps the brim three times (`pats`).
  3. **Reach and lift.** The left hand reaches into the hat and lifts the rabbit out by the ears.
  4. **Ta-da.** The rabbit is held high with the wand raised, then the magician bows with the rabbit at the chest.

  The records are the table / hat, the wand (per frame) and the rabbit (from the grab, kept above the hat's floor).
- **Coin:** a 4 cm coin.
  1. **Show.** The coin is pinched at the right fingertips and turned front and back.
  2. **Fake transfer.** The coin seems to pass to the left hand but stays palmed in the right (the record's state
     goes 1 → 2, hidden).
  3. **Vanish.** The left fist is shaken and opened empty.
  4. **Produce.** The right fingertips reach behind the right ear and produce the coin (state 3), shown high. Ta-da,
     then a bow.

### Hand swivels (magic and conducting)

`tuneKeys` picks each held key's elbow swivel on the rest body where it stands. The cost weighs:

- the solve error;
- the miss of the asked fingers and palm (the wrist's range is small, so the swivel decides how much of the asked turn
  the hand gets);
- a clash, or an elbow or wrist inside the trunk;
- a swing from the previous key's swivel. A swing between two keys is an elbow flip, and that is what failed
  smoothness in the first cut of the coin's ear reach and the card's reveal.

The second hand's keys are tuned with the first hand on its goal, because the card trick's right hand works on the
deck in the left. The whiteboard keeps its own grip search (`searchGrip`) and is not tuned.

## Measuring

Run `npx tsx scripts/perform-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]`. The script header
defines each metric. In short:

- **Whiteboard:**
  - the ink's strokes and length;
  - `penOnMm`, the posed marker tip's distance from the board's face while inking (95th percentile);
  - `liftMm`, the tip's lift between strokes;
  - the sidestep's travel along the board;
  - the turn, the end heading and the glances;
  - the cap off and back on.
- **Conduct:**
  - the ictus staged and the BPM;
  - the posed baton tip's low points and their tempo;
  - the pattern's width;
  - the bars whose beats go down-in-out-up;
  - the hush with the left palm down;
  - the left hand's rise through the crescendo;
  - the cut-off.
- **Magic:**
  - the trick and its phases;
  - card: the fan's spread and the shown / revealed card over the head;
  - rabbit: the taps and the rabbit over the crown;
  - coin: the coin hidden while the hand is open, the fingertips at the ear, the coin produced over the head.
- **All three:** the judge's hard checks plus smoothness, balance, feet_grounded, foot_sliding and timing.

`tests/humanoid/perform.test.ts` runs the words, the look-alikes, the switches, `mlbPart` and each kind's metrics on
the planner's beats.

## Rough edges

- The whiteboard is 12.7-13.6 s, a little over the 8-12 s aim. The uncap, two turns and the recap are what make it
  read, so they stay.
- The ink is the pen plan's path on the board. The posed tip sits within ~4 mm of the board's face while inking
  (95th percentile), but it can trail the ink sideways by up to ~1 cm at a stroke's start.
- The card trick's shown card is about head height rather than well above it, because the arm's reach with the hand
  turned palm-out is limited.
- The rabbit's ears and the cards' pips are simple meshes.
- There is no audience and no orchestra. The music stand is the only scenery for conducting.
