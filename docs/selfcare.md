# Putting on makeup, shivering from the cold, blowing a kiss (selfcare.ts makeupProg / shiverProg / kissProg)

`src/humanoid/selfcare.ts` stages these prompts for the whole clip. They run on mlb.ts's frame loop, the same as
perform.ts: each frame the body is solved on door.ts's standing body model, the head is aimed, and then the hands are
placed by table.ts's goal solve. The plumbing is also shared: compile.ts `mlbSegment`, `clip.mlb`, checks.ts `hopAt`
and selfcorrect.ts `mlbPart`. The props are drawn by `src/humanoid/selfcareprops.ts`, which props.ts hands the new
objects to.

- **Makeup:** "put on makeup", "apply lipstick", "put on mascara", "do your makeup in the mirror". Also any makeup verb
  with a product: put on / apply / wear / do / touch up / fix / dab / brush / swipe, with makeup, lipstick, lip gloss /
  balm / liner, mascara, eyeliner, eyeshadow, blush, rouge, foundation, powder, concealer, bronzer or highlighter.
  Also "<product> in the mirror", "paint / line / gloss her lips / lashes", or a bare "lipstick" or "mascara". Kind
  `makeup`. The words choose the applicator (`clip.mlb[].variant`):
  - lips / lipstick / lip gloss / balm / liner → `lipstick`;
  - mascara / lashes / eyeliner → `mascara`;
  - anything else → `brush` (with a powder pot).
- **Shiver:** "shiver from the cold", "shiver", "freezing cold", "shiver and rub your arms". Also "shudder / tremble /
  shake from the cold", "freezing", "so / very / bitterly cold" and "feel / look / be cold". Also "teeth chattering",
  "rub your arms to keep warm" and "blow into your hands". Kind `shiver`.
- **Kiss:** "blow a kiss", "blow a kiss to someone", "air kiss". Also "blow kisses", "throw / send / toss a kiss", "a
  flying kiss", "mwah", "kiss on both cheeks", "cheek to cheek" and "kiss your fingers and blow". Kind `kiss`. The
  variant (`clip.mlb[].variant`):
  - "air kiss", cheeks, "mwah" → `air`;
  - "with both hands", "two-handed" → `two`;
  - anything else → `blow`.

"with the left hand" / "left-handed" makes the left hand the working hand. This means the applicator for makeup and
the first kiss's hand for a kiss.

These are left alone (a decision; tested in tests/humanoid/selfcare.test.ts):

- **Makeup look-alikes:**
  - "make up a story / an excuse / your mind / for lost time"; "make up with a friend";
  - "kiss and make up", "made up";
  - a makeup exam / test / class / day / game / work / session;
  - removing / taking off / washing off makeup;
  - "apply for a job", "apply to";
  - laying a foundation, a foundation of / for something;
  - makeup on someone else (a doll, a client, a bride, a daughter...): this rig stages makeup on its own face only;
  - powder snow, baby powder, gunpowder.
- **Shiver look-alikes:**
  - "send shivers down my spine", "give someone the shivers", "shiver me timbers";
  - shivering with fear / excitement / anticipation / disgust (no cold);
  - freezing rain / point / fog / temperatures; "freezing in place", "freezing up"; a freezer;
  - a cold drink / water / coffee, cold feet, "the cold shoulder", a cold case / call / war / stare / truth.
- **Kiss look-alikes:**
  - "kiss the ground", "kiss goodbye to the money": no blow, no throw, no cheeks;
  - "blow out the candles", "blow your nose", "blow up a balloon", "blow a bubble";
  - "the kiss of death / life".
- **Moving prompts:** anything that also walks, runs, jogs, dances, sits, lies down, drives, swims, skates or skis
  goes to the router as before. Examples: "walk in the freezing cold", "blow a kiss while walking".

`HUMANOID_MAKEUP=0`, `HUMANOID_SHIVER=0` and `HUMANOID_KISS=0` (or the `MAKEUP_STAGING` / `SHIVER_STAGING` /
`KISS_STAGING` `.on` flags) turn each family off. With all three off, every clip compiles byte-identical to the commit
before this one.

## Why it broke (UI-path runs, seeds 8001-8006, `out/selfcare/before`)

All three prompts went down the generic pose-to-pose path and came out as 4-6 s clips of two or three library poses.

- **"put on makeup":** the left hand sat on the hip. The right hand went to the forehead (`hand_to_forehead`, "dabs
  imaginary makeup onto the forehead") or to the side of the head. It read as scratching or a headache. There was no
  mirror, no applicator, and nothing ever moved along the face.
- **"shiver from the cold":** the figure slumped with the arms crossed (`cross_chest`) and then stood still.
  - No hug on the upper arms (0 % of frames).
  - No tremor: the chest's sway was 0-0.4 mm rms.
  - No rubbing, no stamping, no hands at the mouth.
- **"blow a kiss":** a lean forward and `hand_to_mouth`, then back. The fingertips never came nearer the lips than
  5.1-5.5 cm, so there was no hold at the lips (0 ms). There was no release toward anyone and the palm never opened.

## What is staged

### Makeup (lipstick ~10.7-11.3 s, mascara ~11.1-11.7 s, brush ~12.1-12.7 s)

1. **The setup:** a small vanity table (0.9 m high) stands 0.4 m in front. The hand mirror lies on it on the free
   hand's side, and the applicator is in its holder on the working side:
   - a lipstick, tip down in its gold cap;
   - a mascara wand, in its black tube;
   - a brush, in its pale sleeve, with a powder pot beside it.
2. **The reach:** the trunk leans and both hands reach down. The free hand lifts the mirror. The other hand pulls the
   applicator up out of its holder.
3. **The dab (brush only):** two small circles in the pot, then three taps.
4. **Mirror up:** the mirror comes up in front of the face. It is held in the chest frame, so it moves with the body.
   The head aims at the mirror's live position (`lookW`, posted per frame) and tilts toward it. Mascara tips the chin
   up 7°. Lipstick tips it up 3°.
5. **The strokes:** the strokes are placed in the head's frame (`faceSurface` on the face ellipsoid). The applicator's
   tip stays a few mm off the surface (`MAKEUP.tools[].off`: 3 / 7 / 4 mm).
   - **Lipstick:** the upper lip from the middle out to each corner, then the lower lip across.
   - **Mascara:** up through the near eye's lashes with a side wiggle, then the far eye.
   - **Brush:** twice up the near cheekbone, then twice up the far one.

   The head turns a little toward the side being made up. Each side gets its own grip on the applicator (a roll about
   its axis, a tilt within a cone, an elbow swivel). Both grips come from table.ts `bestGrip` on the rest body. That
   way the wrist does not flip when the hand crosses the face.
6. **The press (lipstick only):** the lips are pressed together, shown as two small chin nods.
7. **The check:** the applicator is held out in front of the chest. The head turns 28-34° each way (18-24° measured in
   the chest frame, because the look at the mirror takes some back), and the mirror turns a little with it.
8. **Put away:** the applicator goes back into its holder, the mirror is laid down, and the hands go to rest.

The mirror is recorded from its grab to its set-down, and the applicator from its pull to its return. Outside those
windows they lie in place on the table.

The face rig has no jaw or lip shapes (the mouth is a capsule) and no eyelids. So the lips cannot part for the
lipstick and the eyes cannot look up past the head's pitch. The chin-up and the chin nods stand in for them.

### Shiver (~11.2-11.7 s)

- **The hunch:** the shoulders lift 3.8 cm through the render-only shrug channel (`Prog.shoulders` → the key's
  `shoulders`). The trunk curls 9°, the head drops 12° and the knees soften.
- **The hug:** each hand is on the other upper arm. The pose is found at plan time by six passes on the rest body, so
  the two elbows agree. The hands rub up and down the arm in opposition at 2.2-2.6 Hz, with a small bounce in the
  knees.
- **The tremor:** a two-tone tremor (9.6 / 11.8 Hz, about 8.5 Hz as the chest's sway crosses) runs through the whole
  clip:
  - trunk roll 0.7° and lean 0.55°;
  - head pitch 1.4°, a jaw chatter;
  - shoulder lift 4 mm.

  It is small, so its acceleration (a few m/s²) is far under the smoothness limit and no judge tremor window was
  needed. The 30 fps keys carry it, close to their Nyquist rate.
- **Four stamps:** in-place `FStep`s. Each stamp shifts the pelvis 2.2 cm over the standing foot and lifts the other
  foot 5.5 cm. `clip.mlb[].dyn` marks the window so the balance check reads it as moving support.
- **Warming the hands:** both hands come up to the mouth, cupped, and are blown into twice. The head leans in and is
  marked with `focus`. Then the palms are rubbed together (3.6 Hz).
- **Back to the hug:** the hands return to the hug and rub again until the end.

### Kiss (~7.1-7.3 s)

- **blow:**
  1. The hand comes up by a via point out to the side, so it never cuts through the chest. The fingertips go to the
     lips, 2.1 cm off the mouth point.
  2. The hold lasts 380-480 ms, with a "mwah": the head pushes forward 4°.
  3. The hand sweeps forward and up: 0.44 m out, 0.16 m up, and 0.11 m to the side. The palm opens upward toward the
     viewer, with the trunk leaning 6° and the eyes on the target. It is held for 0.7-0.85 s with a pleased head tilt.
     This tilt stands in for a wink, since the rig has no eyelids.
  4. A second kiss follows. Either the other hand blows one to a target 28-36° off to the side (with a little twist
     toward it), or it is a two-handed kiss.

  The kiss keys get their elbow swivels from table.ts `bestGrip` per key.
- **two:** the same, but the first kiss is two-handed.
- **air:** the hands go out in front at chest height, as if on a friend's shoulders. Then come 2-3 lean-ins, to
  alternating sides:
  - the pelvis shifts 5 cm;
  - the trunk rolls 8°;
  - the head turns 28° and rolls the other way, cheek forward;
  - a "mwah" nod.

  The hands then come back with a smile tilt.

### Smoothness

The hand goals are evaluated per frame on the posed body, so where an arm's IK branch flips between two frames, the
wrist can jump. mlb.ts's `easeFlips` already eases such flips, but only when the wrist moves less than 7 cm, over
±4 frames. selfcare's progs set the new `Prog.flips` to `{ move: 0.5, half: 7 }`, which eases any flip over about
0.45 s. None of these moves is fast, so nothing real gets smoothed away. Other mlb progs keep the old reach (the
default), so their clips are unchanged.

## Measuring

```
npx tsx scripts/structural-runs.ts out/selfcare/after --prompt "put on makeup" --seeds 8001-8006 --pool 3
npx tsx scripts/selfcare-metrics.ts out/selfcare/after/*.json [--recompile <dir>] [--json m.json]
npx tsx scripts/run-sheet.ts out/selfcare/sheets/put_on_makeup_after.png out/selfcare/after/put_on_makeup_s8001_off.json --closeup
```

The metrics are defined in the script header. Ranges are over seeds 8001-8006, 6 runs per prompt. "all pass" means
the hard checks plus smoothness, balance, feet_grounded, foot_sliding and timing all pass.

| prompt | metric | before | after |
|---|---|---|---|
| put on makeup | duration (s) | 4.1-6.2 | 12.1-12.6 |
| | mirror held and facing the eyes over the strokes | — (no mirror) | 100 % |
| | strokes | 0 | 4 |
| | applicator tip off the face (min / median of on-face frames, mm) | — | 3.1-4.0 / 7.2-9.1 |
| | head turn each way at the check (chest frame) | — | 18-24° |
| | all pass | 6/6 | 6/6 |
| shiver from the cold | duration (s) | 3.5-5.9 | 11.2-11.7 |
| | hug (frames with both hands on the other upper arm) | 0 % | 58-60 % |
| | tremor rate / rms | 0.2-1.4 Hz / 0-0.4 mm | 8.4-9.0 Hz / 0.9-1.0 mm |
| | shoulder lift (cm) | 0-2.9 | 4.1-4.2 |
| | rub strokes / stamps / blows | 0 / 0-1 / 0 | 12-14 / 4 / 2 |
| | both hands at the mouth (s) | 0 | 1.5 |
| | all pass | 6/6 | 6/6 |
| blow a kiss | duration (s) | 3.7-4.5 | 7.1-7.3 |
| | fingertips' least distance from the lips (cm) | 5.1-5.5 | 1.9 |
| | hold at the lips (ms) | 0 | 360-420 |
| | reach forward of the chest / palm normal up | — | 40.6-40.7 cm / 0.65 |
| | kisses | 1 (no release) | 2 |
| | all pass | 6/6 | 6/6 |

The variants were measured on the before decisions with the prompt swapped, seeds 8001-8003, all pass:

- **"apply lipstick":** 10.7-11.3 s, tip 2.5 mm min.
- **"put on mascara":** 11.1-11.7 s.
- **"air kiss":** the head moves 9.1 cm to each side.
- **"blow a kiss with both hands":** `two`.
- **"freezing cold", "shiver and rub your arms":** shiver.

## Rough edges

- **Makeup runs long.** The brush is 12.1-12.7 s, over the 6-11 s aim but under the 15 s cap. The reach, the dab and
  the put-away cost about 4 s of it. Lipstick and mascara are about 11 s.
- **No lip, jaw or eyelid rig.** The lips do not part, the press is shown as chin nods, there is no wink and the eyes
  cannot roll up. selfcare.ts would drive these if face.ts grew them.
- **The air kiss has no partner.** It reads as leaning in to an empty space with the hands out. No second figure is
  drawn.
- **The tremor is near the key rate's limit.** At 30 fps keys, the 9.6 / 11.8 Hz tones come close to Nyquist. Played
  back at 60 fps, the in-between frames interpolate, so the tremor looks a little softer than solved.
- **The mirror's glass is not a real reflection.** It is a plain reflective-tinted disc.
