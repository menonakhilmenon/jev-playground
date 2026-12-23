# Clapping (clap.ts)

"clap excitedly", "applaud enthusiastically", "a slow sarcastic clap", "polite golf clap", "clap your hands above
your head" and "clap three times" are staged by `src/humanoid/clap.ts`. `HUMANOID_CLAP=0` gives the old behaviour.

## Why it broke (audit 1223c, seeds 3301-3306, `out/clap2/before`)

- **No clapping engine.** The library's `clap` arm pose is one static pose: the hands in front of the chest, close
  together. It has no cycle and no contact solve. The only earlier clap work is the YMCA / chicken-dance card
  interlude (`p.open`, docs/dance.md). An acting beat brought the hands near each other and held them there. The 36
  runs had 0-2 palm contacts each, with the palms 4-15 cm apart and drifting under the lively layers.
- **Height and trunk came from the router's other picks.** "clap excitedly" got `lean_forward` + `look_down`
  (s3301/s3302: the hands at the belly, -15 to -26 cm from the chest joint, the trunk 12-22 deg forward, the head
  18-44 deg down). Or it got `proud_chest` + `nod`, with the hands at the face (+20-28 cm).
- **Every style was the same pose.** "above your head" held the hands 40-50 cm apart over the head. A golf clap and a
  slow clap looked just like an excited one. "clap three times" did not clap three times.

## What it does

- **Run.** The decision's clapping beats on the spot are staged per frame and played raw, as a real-motion window
  like handlook.ts. The run starts at the first standing beat whose words clap or whose arms pick `clap`. It goes on
  through the following clap beats and takes in a beat that lowers the hands. A beat that steps, jumps, stomps, waves
  and so on ends it. Dances and move cards (YMCA, chicken dance) are never staged here.
- **Style from the prompt** (`CLAP` table). Contact heights are measured from the chest joint (1.25 m); the chin is
  at about +27.

  | style | words | rate | contact | open | body |
  |---|---|---|---|---|---|
  | excited | excitedly, enthusiastically, applaud, cheer, ... | 3.6 Hz | +12 cm, 40 cm forward | 22 cm | chest lifted (-6), head up, knee dip every 2nd clap, up on the toes between |
  | normal | clap, "clap three times" | 2.6 Hz | +8 | 26 cm | small knee give |
  | slow | slow, sarcastic, mock, unimpressed, ... | 1.0 Hz | +6 | 50 cm (a wide arc) | deadpan: still trunk and legs, head level, 5 deg tilt |
  | golf | golf, polite, gentle, soft, ... | 2.4 Hz | -8 (low) | 8 cm | the right fingertips tap the left palm (palm up and in) |
  | overhead | above / over the head, overhead | 2.8 Hz | +64 (above the head top) | 30 cm | chest lifted, face up, bounce |

- **Count.** The prompt's count wins ("three times": exactly 3). Otherwise the script's count is used, raised to fill
  the beats' time for excited and overhead claps (four quick claps is not a burst of applause). Otherwise the count
  comes from the beats' time at the rate.
- **Contact.** Both palms are solved onto the contact point with `floorreach.solveArm`, one swivel per arm for the
  run, so the elbows stay down and forward and never flip. A cycle goes like this:
  - the palms strike (they are still closing fast at contact) and rest together for ~7% of the cycle;
  - they rebound open, hinging a little about the heels of the hands, and are widest at 48%;
  - the joined hands give ~1 cm at each contact.
  There is a key at each contact's start and end, so the palms meet on a key.
- **Self-correct.** `clapPart` protects every part of a run beat. A re-picked `lean_forward` / `look_down` or a
  custom arm is not tried.

## Measured (`scripts/clap-metrics.ts`, 10 ms samples; medians per run)

A contact is the hand gap closing under 4 cm after opening over 8 cm. The gap is palm centre to palm centre, or a
fingertip to the other palm for golf. The columns:

- `gap`: the gap at contact;
- `open`: the widest gap between contacts;
- `hand`: the contact height above the chest joint;
- `trunk`: hips→neck from vertical (+ = hunched forward);
- `bounce`: pelvis range;
- `head`: head pitch (+ = looking down).

Fresh UI-path runs on the final engine are in `out/clap2/fresh`, seeds 3301-3306. Ranges are over the 6 seeds:

| prompt | claps | rate | gap cm | open cm | hand cm | trunk deg | bounce cm | head deg | by eye |
|---|---|---|---|---|---|---|---|---|---|
| clap excitedly | 8-9 | 3.6 | 0.3-0.4 | 22 | 17-19 | -3.6 to -5.2 | 3.0 | -5 to -9 | 6/6 fine |
| applaud enthusiastically | 8-13 | 3.6 | 0.3-0.4 | 22 | 18-20 | -4.3 to -6.2 | 3.0 | -6 to -11 | 6/6 fine |
| a slow sarcastic clap | 3-4 | 1.0 | 0.3-0.5 | 50 | 3-5 | 0 to 2 | 0 | 0 to 5 | 6/6 fine |
| polite golf clap | 3-6 | 2.4 | 1.0 | 8.6 | -8.5 | 0.3-0.8 | 0 | 4 | 6/6 fine |
| clap your hands above your head | 6 | 2.8 | 0.6-0.7 | 29 | 65 | -3.6 to -4.4 | 2.4 | -23 | 6/6 fine |
| clap three times | 3 (6/6) | 2.6 | 0.4 | 26 | 9 | -0.6 to -1.0 | 0.1 | -1 | 6/6 fine |

- **Before** (`out/clap2/before`, same seeds). Every run had 0-2 contacts. No run had a clap rhythm: the rate was
  0-0.9/s where measurable.
  - Excited runs had the trunk up to +22 deg forward and the head up to 44 deg down.
  - The overhead hands never met (37-50 cm).
  - By eye 0/36 read as clapping.
- **Sheets.** `out/clap2/sheet-before-*.png` and `out/clap2/sheet-fresh-*.png`. The before/after pair is
  `out/clap2/pair-clap_excitedly_s3302.png`.
- **What the sheets don't show.** The golf clap's fingertip tap is small at sheet scale; the metric shows it opens
  8.6 cm and closes to 1.0 cm. "a little hop" is not staged.
