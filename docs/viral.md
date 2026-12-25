# The thriller dance, the Carlton, the sprinkler (viral.ts thrillerProg / carltonProg / sprinklerProg)

`src/humanoid/viral.ts` stages these prompts for the whole clip. Like selfcare.ts and perform.ts, it runs on
mlb.ts's frame loop. Each frame, door.ts's standing body model solves the body. The feet come from the loop's steps
and table.ts's goal solve places the hands. The shoulders' lift rides on the shrug channel (`Prog.shoulders`). The
plumbing is also shared: compile.ts `mlbSegment`, `clip.mlb` (the judge's dyn windows for the steps) and
selfcorrect.ts `mlbPart`. These are original approximations of the moves, built from generic steps on an 8-count.
They are not a recreation of any video.

- **Thriller:** "do the thriller dance", "thriller dance", "dance like a zombie in thriller", "do the thriller",
  "dance to thriller", or "thriller" on its own. Kind `thriller`.
- **Carlton:** "do the carlton", "carlton dance", "the carlton", "dance like carlton". Kind `carlton`.
- **Sprinkler:** "do the sprinkler dance", "the sprinkler", "do the sprinkler", "sprinkler dance". Kind `sprinkler`.
  "with the left arm" puts the left arm out. Otherwise the right arm is out and the left hand is behind the head.

Look-alikes are left alone. The decisions:

- A thriller as a story: "thriller movie", "a psychological thriller", "watch / read a thriller".
- "lawn sprinkler", "fix / turn on / move the sprinkler", "run through the sprinkler", "a sprinkler system".
- "Carlton hotel", "the Ritz-Carlton", "Carlton the doorman" (any doorman), "stay at the Carlton".
- Any prompt that walks, runs, jogs, sits, lies, drives, swims or shambles. "walk like a zombie" (also "... in
  thriller") stays with walkstyle.ts's zombie walk. "dance like a zombie in thriller" is not a walk, so walkstyle
  never claims it.

Each kind has its own off switch: `HUMANOID_THRILLER=0`, `HUMANOID_CARLTON=0`, `HUMANOID_SPRINKLER=0`.

## Why it broke (UI-path runs, seeds 8501-8506, `out/viral/before`)

- **"do the thriller dance"** matched no catalog keyword. The detection call's move choice answered `gangnam_style`,
  the first entry and the preamble's own example, and the plan carried the Gangnam card. All 6 seeds played reins
  and a lasso. There were no head jerks or shrugs (0 jerks, shoulders 0 cm), the hands were up and apart in front for
  only 21-28% of the clip, and there was no claw-hand shuffle (33 cm sideways, a 30 cm horse-riding squat). The
  general fix is in anchor/detect.ts `ANCHOR_MATCH` (docs/anchor.md). A catalog pick that no keyword backs and that
  shares no content word with the prompt becomes `other`, so the move gets a card of its own. The after runs carry
  `thriller` / `thriller_dance` cards.
- **"do the carlton"** got a written `the_carlton` card. On 5 seeds it was 3.9-4.3 s of one leaned-back pose with
  both bent arms up: smoothness failed 5/6 (the wrists popped 6.2-6.5 m/s), balance 3/6, foot sliding 1/6. Seed 8503
  was a 2 s clip of 95-109 ms beats (timing). There was no step-touch and no arm-up snap, and the hips did not sway
  against the arms (opposition +0.03 to +0.38).
- **"do the sprinkler dance"** had the right silhouette (`the_sprinkler` card) but one slow sweep in 5-6 s on 3-4
  keys: 2-5 bursts of turning, no ratchet and no knee bounce per tick.

## What is staged

### Thriller (117-121 BPM, 20 counts, ~12.3 s)

The hands come up as claws in front of the shoulders, the wrists bent down and the trunk hunched 8 deg.

- **Phrase 1 (counts 1-8).** On 1, 3, 5 and 7 the head snaps to a side: 16 deg of roll and 8 of turn in 130 ms,
  then held, alternating. The shoulders shrug 4.5 cm on 2, 4, 6 and 8. The soft knees (2.5 cm) bounce 1.2 cm on every
  count.
- **Phrase 2 (9-16).** The claw-hand side shuffle: four step-drags to the left and four back to the right, 22 cm
  each, with the trailing foot dragged in low. Both claws swing together left and right across the chest on every
  count, and the chest turns 12 deg with them.
- **Phrase 3 (17-20, a half phrase).** The right foot lunges forward 45 cm, the knees go down 13 cm and the trunk
  leans 14 deg over it. The claws thrust low, then the hands clap at the bottom of the lunge (the wrists 3.7 cm
  apart) and the foot comes back. Four hip pumps follow on the half counts: the pelvis thrusts 5 cm with the trunk
  back. The finish is claws up and a head tilt.

### Carlton (110-118 BPM, 16 counts, ~11 s)

- **Counts 1-12.** A step-touch side to side. The lead foot steps 10 cm out past the stance, and the other foot
  touches in beside it on its toe (pitched 18 deg) with no weight. The hips sit 4 cm over the lead foot. Both arms
  swing together across the body the other way, 27 cm each side of the middle. The swing is a pendulum, lower in the
  middle. The shoulder on the swing side lifts 3 cm and the chest turns 12 deg with the arms. The knees bounce on
  every count.
- **Counts 13-16.** A bigger side step to the right with the right arm thrown up and out, palm forward, and the other
  arm swung across low. The snap comes on the next count as a 90 ms flick of that hand. Then the same to the left,
  the right arm coming down through the side (a via key, so the arm does not flip). The left arm finishes up.

### Sprinkler (116-124 BPM, 3 rounds of 5 counts, ~10.7 s)

- **Set-up.** A wide stance (the free side's foot out 14 cm, toe out 8 deg) on 3.5 cm soft knees. The free hand goes
  up through the front of the chest and the ear to the back of the head, with the elbow out. Via keys keep the
  fingers from half-turning through nothing. The other arm goes straight out at shoulder height.
- **Each round.** 8 staccato ticks on the eighth notes, 11.25 deg each, from 30 deg across the body to 60 deg out to
  the arm's own side (90 deg in all). Each tick is a 120 ms snap and a hold, with a 1.2 cm knee bounce. Then a fast
  sweep back (450 ms, the hand under 4 m/s) and the next round starts on the next count.
- **The turn's split.** The heading takes 0.2 of the turn (the feet stay planted), the trunk's twist 0.45 (door.ts
  splits it pelvis 0.2 / spine 0.4 / chest 0.4) and the arm in the chest's frame 0.35.
- **End.** The arms come down through the ear and the chest, and the foot comes back.

### Smoothness

Arm moves to and from overhead go through via keys: the Carlton's side, and the sprinkler's chest and ear. Both progs
ease arm flips over a 7-frame window (`Prog.flips`, as selfcare.ts does). The ticks are 11 deg per 120 ms. The
fastest joint is the sweep's hand, under 4 m/s. Accelerations stay under 150 m/s² without a judge window.

## Measuring

`npx tsx scripts/viral-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]` prints these metrics, plus
the hard checks and smoothness, balance, feet_grounded, foot_sliding and timing.

- Every clip: the card the plan carries.
- Thriller: head jerks, clawPct, shuffleCm, lungeCm, clapCm, shrugCm.
- Carlton: swingCm, swings, opp (the hands against the hips), steps, upS, snaps.
- Sprinkler: headPct, outPct, sweepDeg, ticks, bounces.

UI-path runs, `npx tsx scripts/structural-runs.ts out/viral/{before,after} --prompt p --seeds 8501-8506 --pool 3`.
Sheets are in `out/viral/sheets/`.

| | before | after |
|---|---|---|
| thriller card | gangnam_style 6/6 | thriller / thriller_dance (own cards) |
| thriller | 9.1-9.6 s; 0 jerks, claws 21-28%, shuffle 33 cm, shrug 0; passes smoothness 3/6, balance 3/6 | 12.2-12.3 s; 4 jerks, claws 86-87%, shuffle 85-91 cm, lunge 11 cm, clap 3.7 cm, shrug 4.5 cm; all pass 6/6 |
| carlton | 2.0-4.3 s; 1-7 swings, opp +0.03..+0.38, 0 s arm up; passes smoothness 1/6, balance 3/6, sliding 5/6, timing 5/6 | 11.0-11.1 s; 12 swings over 69 cm, opp -0.08, 15 steps, 3.5 s arm up, 2 snaps; all pass 6/6 |
| sprinkler | 5-6 s; hand behind head 0%, 125-147 deg in 2-5 bursts, 9-11 dips | 10.6-11.2 s; hand behind head 73-76%, arm out 70-74%, 90 deg in 25 ticks, 24 bounces; all pass 6/6 |

All 18 after runs pass every hard check plus smoothness, balance, feet_grounded, foot_sliding and timing. The after
clips are the after decisions recompiled with this checkout, after a final fix to the sprinkler's raise. Recompiled
with the prompt swapped, the before decisions pass the same way for the variants: "thriller dance", "dance like a
zombie in thriller", "do the thriller", "carlton dance", "the carlton", "the sprinkler", "do the sprinkler" and "do
the sprinkler with the left arm".

## Rough edges

- The fingers are not posed, so the claws and the snap are read from the wrists only: bent down, and a flick.
- The sprinkler always keeps the same arm out. It does not switch arms between rounds.
- The Carlton's opposition between the hands and the hips is weak in the numbers (-0.08). The hips' sway (4 cm plus
  the step's shift) is small next to the arms' 27 cm.
- A model-written card for an uncatalogued move is still written and carried on the plan, but these stagings ignore
  it.
