# Style-conditioned gait and idle from 100STYLE (idle part default since 2026-12-20; gait opt-in)

> **2026-12-20: the idle part is the default.** With `gaitStyle` unset, style words in the prompt set the idle
> layer's strength, weight shift and sway period (`STYLE100_DEFAULT = { gait: false }`, the old `k:s100i`). The gait
> and posture parts stay opt-in. Off: request `gaitStyle: 'off'` (or `false`), or "Style idle: off" in the dashboard.
> See [Default: idle only](#default-idle-only-2026-12-20) below.
>
> **2026-12-20: styled walk v2, opt-in** (`gaitStyle: 'gait'`, `STYLE100_GAIT`). The gait part rebuilt after an
> ablation: astra 13-2 on the styled prompts with naturalness won (12-2), nothing lost on the 32 prompts, realism
> unchanged. Not a default: the combined judge moves +0.0015 with no rep's CI above 0. See
> [Styled walk v2](#styled-walk-v2-2026-12-20-opt-in). The rest of this page above that section is the 2026-12-19
> evaluation, when all of it was opt-in.

Recommendation #3 of the source survey. Style words in the prompt ("tiredly", "sneaks", "proudly", "old", "angrily",
"happily", …) pick the nearest 100STYLE style or styles. That style's measured walk and idle statistics, taken as
ratios to the 100STYLE Neutral style, set the engine's **own** gait and idle-layer parameters. No 100STYLE clip is
played back: real walk segments lost to poses on astra before (docs/motionlib.md).

**Result: not a default.** On the 32-prompt set it wins the held-out judge on the prompts it changes (astra 21-8
pooled over 5 reps), and combined (+0.004) and realism (+0.001 to +0.005) both go up. But no rep beats the ±5 astra
floor, because only 7 of 32 prompts carry a style word. The combined gain is below 0.006 in 4 of 5 reps. The frozen
fraction of the changed clips falls from 0.12 to 0.03, against 0.10-0.15 for real clips. On the styled prompts the
judges split. The measured **gait** improves prompt match (astra 17-3) but loses naturalness (5-17). The measured
**idle** wins naturalness (21-16) and combined (+0.011). It ships as an opt-in request field, `gaitStyle`, with eval
knobs.

## Data and licence

- **100STYLE**, Zenodo record 8127870, file `100STYLE.zip` (1.47 GB, MD5 `3cf627852fd8192024c04a8d0ef49583`,
  verified). The licence on the record is **Creative Commons Attribution 4.0 International** (checked on the official
  page). Credit: **"The 100STYLE Dataset - Ian Mason"**, CC BY 4.0. Mason, Starke, Komura, *Real-Time Style
  Modelling of Human Locomotion via Feature-Wise Transformations and Local Motion Phases*, 2022
  (doi 10.1145/3522618).
- The download needs no account.
  - The record page's own download link returned a 403 "unusual traffic" page to curl.
  - The record's public files API (`/api/records/8127870/files/100STYLE.zip/content`) served the same file, with a
    matching MD5.
- It lives in its own directory, `out/mocap-raw/100style/`, which is gitignored (`git check-ignore`: `.gitignore:6
  out/`). The BVH files are parsed as text by `src/humanoid/mocap/bvh.ts`; nothing in the download is executed.
- **Committed:** only aggregate per-style statistics. These are `data/style100/stats.json` (every measure per style
  and kind, plus the engine measured the same way) and the runtime table `src/humanoid/style100/data.ts` (11 numbers
  per style). No frames, tracks or poses are committed.
- The archive holds 100 styles × 8 takes: forward, backward and sideways walk and run, idle, and transitions. It has
  1 performer, 60 fps, an Xsens 23-joint hierarchy in cm, and trim points in `Frame_Cuts.csv`.

## Skeleton map

`STYLE100_MAP` (`src/humanoid/mocap/retarget.ts`) maps the hierarchy onto our 17 joints:

- Points: Hips; Chest..Chest4; Neck; Head and its end site; Left/RightShoulder, Elbow and Wrist (the wrist end site
  is the hand); Hip, Knee, Ankle and Toe on each side.
- Torso segments, matched to our bone lengths: hips = Hips→Chest, spine = Chest→Chest3, chest = Chest3→Neck,
  neck = Neck→Head, head = Head→end site.
- `detectSkeletonMap` picks the new map only for files that have these joint names. The CMU and Bandai maps are
  unchanged.

## Measurement

`scripts/style100-measure.ts` retargets the FW (forward walk) and ID (idle) takes of every style, trimmed with
`Frame_Cuts.csv`, at 30 fps. It measures them in our skeleton's body frame. The engine's walk (an 8-step
`walk_normal`) and its idle (`standing`, at strength 1 and 1.5) are measured with the same code.

**Walk.** The script keeps straight-ish walking runs: speed above half the p90, turn rate under 90°/s (the walks curve
around the capture room), and at least 1.5 s long. On those runs it measures:

- **cycle**: the first autocorrelation peak of the ankles' fore-aft separation. It agrees with a zero-crossing count
  within 3 % on every style except the hops and TogetherStep.
- **step length**: the length of the pelvis path smoothed over one cycle, × cycle / 2.
- **bounce**: the pelvis's vertical peak-to-peak (2√2 × RMS after a half-cycle high-pass).
- **arm swing**: the upper arm's sagittal angle, peak-to-peak.
- **trunk lean**: the hips→neck vector against vertical.
- **head pitch**: the head's forward axis. It carries a retarget bias of about 25°, so only differences between
  styles are used.

**Idle.** Over the whole ID take the script measures:

- the median joint speed of the hips, chest, head and wrists;
- the pelvis-over-feet lateral sway (peak-to-peak, 10 s detrended) and its zero-crossing rate;
- `hold_rms_mm` and `still_frac_10` (the frozen fraction), using the realism judge's own feature code on 6 s
  windows;
- the standing posture.

| style | cycle s | step m | speed m/s | bounce cm | arm swing ° p2p | lean ° | head ° | idle speed hips / chest / head / wrists cm/s | idle sway cm / Hz | hold_rms_mm | frozen |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Neutral | 1.39 | 0.48 | 0.69 | 4.6 | 11 | 3.0 | 30 | 0.4 / 0.4 / 0.9 / 0.9 | 0.5 / 0.23 | 0.33 | 1.00 |
| Proud | 1.28 | 0.55 | 0.86 | 6.2 | 13 | 1.6 | 27 | 0.7 / 1.0 / 1.8 / 1.4 | 0.7 / 0.14 | 0.62 | 0.99 |
| Strutting | 1.30 | 0.38 | 0.59 | 1.8 | 18 | −1.6 | 22 | 1.3 / 1.5 / 1.9 / 4.5 | 1.7 / 0.47 | 1.08 | 0.81 |
| Elated | 1.18 | 0.65 | 1.10 | 11.1 | 74 | 5.0 | 26 | 2.8 / 2.6 / 3.8 / 93.8 | 1.6 / 0.50 | 29.57 | 0.01 |
| Skip | 1.33 | 0.62 | 0.93 | 12.0 | 20 | 3.0 | 20 | 0.4 / 0.4 / 1.0 / 0.9 | 0.3 / 0.37 | 0.47 | 1.00 |
| Depressed | 1.48 | 0.41 | 0.55 | 2.1 | 20 | 11.9 | 57 | 1.1 / 2.2 / 4.8 / 6.4 | 1.1 / 0.37 | 2.43 | 0.96 |
| Old | 1.76 | 0.18 | 0.20 | 0.8 | 2 | 27.4 | 67 | 0.6 / 0.6 / 1.3 / 1.1 | 0.4 / 0.25 | 0.44 | 1.00 |
| Angry | 0.88 | 0.60 | 1.37 | 4.0 | 13 | 11.4 | 37 | 0.7 / 0.6 / 1.1 / 1.6 | 0.6 / 0.23 | 0.65 | 1.00 |
| Rushed | 0.79 | 0.59 | 1.49 | 3.4 | 33 | 10.1 | 34 | 1.6 / 1.3 / 1.3 / 2.4 | 0.8 / 0.24 | 0.89 | 1.00 |
| Tiptoe | 1.20 | 0.37 | 0.62 | 2.3 | 10 | 3.1 | 29 | 1.5 / 1.5 / 2.9 / 2.6 | 1.6 / 0.20 | 1.36 | 1.00 |
| OnToesCrouched | 1.24 | 0.34 | 0.54 | 2.2 | 4 | 26.2 | 51 | 2.3 / 2.4 / 3.3 / 3.3 | 1.4 / 0.37 | 1.39 | 0.99 |
| Followed (nervous) | 1.00 | 0.50 | 1.00 | 4.8 | 14 | 4.0 | 48 | 4.0 / 5.5 / 5.8 / 21.8 | 12.8 / 0.37 | 3.08 | 0.27 |
| InTheDark (cautious) | 1.16 | 0.28 | 0.48 | 1.6 | 11 | −0.3 | 27 | 1.6 / 1.7 / 3.3 / 31.3 | 2.6 / 0.09 | 6.68 | 0.00 |
| Drunk | 1.35 | 0.49 | 0.73 | 3.5 | 23 | 6.4 | 39 | 14.2 / 19.1 / 28.2 / 24.6 | 25.8 / 0.33 | 5.25 | 0.07 |
| Monk (calm) | 1.62 | 0.40 | 0.49 | 3.4 | 3 | 5.2 | 47 | 0.4 / 0.4 / 0.9 / 0.7 | 0.3 / 0.20 | 0.30 | 1.00 |
| Robot | 1.00 | 0.14 | 0.28 | 0.9 | 4 | 5.6 | 33 | 0.3 / 0.4 / 0.9 / 0.9 | 0.2 / 0.24 | 0.35 | 1.00 |
| Stiff | 1.17 | 0.32 | 0.54 | 1.5 | 24 | 2.4 | 27 | 0.4 / 0.5 / 0.9 / 1.1 | 0.3 / 0.27 | 0.38 | 1.00 |
| March | 1.06 | 0.36 | 0.67 | 2.0 | 14 | 0.4 | 21 | 0.7 / 0.7 / 1.0 / 0.9 | 0.3 / 0.25 | 0.35 | 1.00 |
| HandsInPockets | 1.39 | 0.51 | 0.73 | 2.0 | 4 | 8.4 | 37 | 0.6 / 0.6 / 1.6 / 1.2 | 0.7 / 0.13 | 0.50 | 1.00 |
| Heavyset | 1.27 | 0.52 | 0.81 | 5.2 | 12 | 5.0 | 33 | 0.4 / 0.5 / 0.9 / 1.2 | 0.8 / 0.12 | 0.50 | 1.00 |
| Zombie | 1.45 | 0.36 | 0.49 | 1.5 | 11 | 10.4 | 37 | 2.1 / 2.5 / 4.0 / 4.3 | 3.7 / 0.37 | 1.46 | 0.98 |
| **engine** walk_normal / standing (idle 1) | 1.23 | 0.58 | 0.95 | 5.8 | 35 | −1.2 | 0 | 3.0 / 4.3 / 6.7 / 8.7 | 5.8 / 0.19 | 1.34 | 0.51 |

All 100 styles are in `data/style100/stats.json`. Every style has an idle measure; every style but SpinAntiClock has a
walk measure (it has no straight run).

What the numbers say:

- **100STYLE walks are slow.** Neutral's cycle is 1.39 s at 0.69 m/s, against the engine's 1.23 s at 0.95 m/s. The
  engine's own walk follows the CMU/Bandai timing study. So only ratios to Neutral are used.
- **The engine swings its arms about 3× as far as 100STYLE Neutral does** (35° against 11° peak-to-peak). Only Elated,
  Morris, the punching styles and the arm styles swing as much.
- **100STYLE idle takes are very still.** Neutral: joint speeds 0.4-0.9 cm/s, hold_rms 0.33 mm, frozen 1.00. Most
  "calm" styles look the same. The engine's standing idle at strength 1 is 5-10× livelier (3-9 cm/s, frozen 0.51).
  It was calibrated to the CMU/Bandai idle windows (docs/quality/timing-study.md), and the realism judge's real
  windows sit at hold_rms p05/p25/p50 = 1.5 / 4.0 / 19.8 mm. Absolute 100STYLE idle levels would freeze the engine,
  which is the setting astra punishes hardest (idle 0: 0-26), so only ratios are used.
- **Neutral is the stillest idle of all 100 styles**, so almost every style idles livelier than it. Depressed and
  Tiptoe idle 3-7× faster, Proud about 2×, Old about 1.4×.

## Mapping and parameters

`src/humanoid/style100/style.ts`:

- **Words.** Each of 21 whole-word regexes maps to one or more styles with weights; any weight left over stays
  Neutral. Several matching words are averaged.

  | words | style(s) |
  |---|---|
  | sad, devastated, gloomy, … | Depressed |
  | tired, exhausted, weary, … | Depressed 0.7 + Old 0.3 |
  | old, elderly, frail, … | Old |
  | ecstatic, elated, thrilled | Elated |
  | excited, excitement | Elated 0.7 |
  | happy, happily, cheerful, … | Elated 0.5 |
  | proud, confident, dignified | Proud |
  | swagger, strut, cocky | Strutting |
  | angry, furious, stomps, storms off | Angry |
  | hurry, rush, hastily, brisk, late | Rushed |
  | sneak, stealthy, tiptoe, creep | Tiptoe 0.6 + OnToesCrouched 0.4 |
  | nervous, anxious, scared, wary | Followed |
  | cautious, careful, timid, shy | InTheDark 0.6 |
  | drunk, staggers, stumbles | Drunk |
  | calm, serene, solemn | Monk |
  | stiff, rigid, robotic | Robot 0.5 + Stiff 0.5 |
  | zombie | Zombie |
  | march, soldier | March |
  | skip, playful, carefree | Skip |
  | casual, nonchalant, bored | HandsInPockets 0.5 |
  | heavy, tough, burly | Heavyset |

- **Where words are read.**
  - **`prompt` mode** (the default): the prompt only.
  - **`script` mode**: also the script's character emotion and adjectives and the beats' emotions, when the prompt has
    no style word.
  - **Never**: dances (dance runs) or anchored named moves. The beat grid and the card own those.
- **Blending.** Statistics blend in log space (ratios) or linearly (angles).
- **Ratios to Neutral, clamped:**
  - **Gait:** step time ×[0.7, 1.4] and step length ×[0.45, 1.5]. Both multiply the tempo's values, so the writer's
    "slow" still counts. Pelvis bounce ×[0.3, 2] and arm swing ×[0.3, 2.2].
  - **Posture** (off by default; the personality posture already bends the trunk): trunk lean and head pitch deltas
    at half size, clamped to [−10, 12]° and [−10, 15]°.
  - **Idle:** strength ×[0.8, 1.6], weight-shift amplitude ×[0.7, 2], sway period ×[0.6, 1.6]. Idle ratios are
    square-rooted first, because the Neutral take is an outlier-still reference.
- **Example parameters:**

  | prompt | step time | step length | bounce | arms | idle |
  |---|---|---|---|---|---|
  | "walks sadly" | ×1.06 | ×0.85 | ×0.46 | ×1.9 | ×1.6 |
  | "walks tiredly" | ×1.12 | ×0.66 | ×0.34 | ×1.0 | ×1.6 |
  | "an old man walks" | ×1.27 | ×0.45 | ×0.3 | ×0.3 | ×1.2 |
  | "proudly" | ×0.92 | ×1.14 | ×1.37 | ×1.26 | ×1.37 |
  | "storms off angrily" | ×0.7 | ×1.26 | ×0.87 | ×1.22 | ×1.25 |
  | "sneaks" | ×0.87 | ×0.75 | ×0.49 | ×0.67 | ×1.6 |

  Most styled prompts reach the idle clamp of 1.6.
- **Engine hooks.**
  - `gait.ts`: `GaitInput.bobScale`, `leanDeg` and `headDeg`; arm swing goes through the existing `armScale`.
  - `idle.ts`: `IdleSpec.period` and `posture`.
  - `compile.ts` and `timeline/compile.ts`: `CompileOptions.style100` and `SequenceDecision.gaitStyle`.
- **Pairing.** The clip id changes, but the idle seed is the one the same decision gets without style100, like
  coupling. So an A/B differs only by the style.
- **Off switch.** With `gaitStyle: false` (request `'off'`), or no style word matched, every compile is
  byte-identical to the engine before style100 (tests). Absent = the default, idle only (since 2026-12-20; before, absent
  meant off). Request `gaitStyle: 'off' | 'idle' | 'style100' | 'style100-script' | { mode, gait, idle, posture }`.
  Revisions keep it. Eval knobs in
  `pipeline-eval.ts`:
  - `k:s100`: prompt mode, gait + idle;
  - `k:s100s`: script mode;
  - `k:s100w`: gait only;
  - `k:s100i`: idle only;
  - `k:s100p`: + posture (not judged).

## Results (judges frozen; `k:<knob>/now@r` vs `k:cur/now@r`, today's engine on the same decisions)

**The 32-prompt set** (eval20 + extras + Gangnam, 5 reps):

| variant | prompts changed / rep | combined W-L pooled | combined diff per rep | astra overall pooled (per rep) | natural | prompt match | eval20 realism diff per rep | pops/s |
|---|---|---|---|---|---|---|---|---|
| s100 (prompt words) | 7 | 23-4 | +0.004 [0.000, 0.009], +0.002, +0.001, +0.005 [0.001, 0.012], +0.006 [0.002, 0.012] | **21-8** (5-1, 3-2, 4-3, 5-0, 4-2) | 19-11 | 18-7 | +0.003, +0.005, +0.003, +0.002, +0.001 | +0.05 |
| s100s (+ script emotions) | 10-15 | 28-10 | +0.004, +0.001, +0.001, +0.003, +0.003 | 33-19 (7-2, 7-5, 6-5, 7-2, 6-5) | 31-22 | 19-10 | +0.001, 0.000, −0.004, −0.001, +0.002 | +0.13 |
| s100i (idle only) | 7 | 20-2 | +0.005, +0.002, +0.001, +0.006, +0.006 | 20-4 (4-1, 3-1, 4-1, 6-0, 3-1) | 19-3 | 14-6 | – | +0.05 |
| s100w (gait only) | 2-3 (walks) | 14-9 | +0.001, −0.001, 0.000, +0.001, +0.001 | 2-5 | 0-6 | 5-1 | – | 0.00 |

**Styled prompts** (10 new prompts × 5 reps, `styled` set: "Walks forward tiredly", "Sneaks across the room", "Stands
proudly", "An old man walks slowly across the room", "Storms off angrily", "Walks forward happily", "Hurries forward
to catch the bus", "Stands there, exhausted", "Walks forward nervously, glancing around", "Stands alone, sad"). Every
clip changes.

| variant | combined W-L | combined diff per rep | astra overall (per rep) | natural | prompt match | pops/s |
|---|---|---|---|---|---|---|
| s100 | 21-19 | +0.007, +0.013, −0.006, +0.002, +0.002 | 18-22 (3-4, 2-5, 5-5, 3-5, 5-3) | **12-25** | 15-14 | +0.61 |
| s100i (idle only) | **28-11** | +0.009, +0.020, +0.013, +0.010, +0.005 | 21-16 (3-4, 3-4, 6-3, 4-4, 5-1) | 21-16 | 7-11 | +0.05 |
| s100w (gait only) | 8-15 | 0.000, 0.000, −0.015, −0.003, −0.005 | 11-11 | **5-17** | **17-3** | +0.56 |

**eval20 realism on `decisions-defaults-final`** (scorecard, `HUMANOID_COMPILE`): 0.574 → **0.579** (s100; the
`style100` history row). Script mode also gives 0.579.

- Per prompt: bow_tired +0.18, bye_tired +0.05, walk_sad −0.005, bye_happy −0.13. One seed, so per-prompt numbers
  are noisy.
- Frozen g/r 0.12 → 0.10 (real 0.15); mean speed ratio 0.77 → 0.83.

**Guards.**

- **Frozen fraction and micro-motion** (`out/style100/guards.ts`). These are the realism features on 3 s windows, over
  the 85 clips s100 changes (32-prompt and styled sets, 5 reps):
  - hold_rms_mm, median: 4.8 → 7.3. This is still inside the real range (p25 4.0, p50 19.8).
  - frozen fraction: 0.116 → **0.029**, against a real mean of 0.10 (0.15 on the eval20 references). This **fails**:
    styled idle at ×1.6 moves between movements more than real people do. It is the same trade as lively idle ×1.5.
- **Tier 1:**
  - soft pass per rep 0.972 / 0.956 / 0.961 / 0.967 / 0.961 (control 0.972 / 0.956 / 0.961 / 0.967 / 0.956);
  - defaults-final 0.98 → 0.98;
  - hard fails 0 everywhere, the styled set included.
- **Prompt match:** not lost. Astra prompt match is 18-7 on the 32 set and 15-14 on the styled set.
- **Dances** (`structural-regress.ts` on `out/structural/eval/runs.json`, env knob on):
  - all 12 dance decisions compile to byte-identical clips;
  - 4 of 6 acting clips are identical. The 2 that change are the 2 with style words, `tired_walk` and `nervous`.
    Neither has a hard fail or an impossible frame; tired_walk's pre-existing slide fail is unchanged.
- **Gangnam guards:** identical on every rep.
- **Tests:** 773 pass, the 766 before plus 7 in `tests/humanoid/style100.test.ts`.

**Visual check** (`out/style100/vis/*_{front,side}.png`, 12 frames; top = style100, bottom = off):

| prompt | style100 (top) against off (bottom) |
|---|---|
| "Walks forward tiredly" | short shuffling steps, feet barely ahead of each other, 8.2 s instead of 7.6 s. The off version takes long strides with the same slumped posture. Reads as tired. |
| "An old man walks slowly" (rep 2) | very short steps (×0.45), almost no bounce, arms nearly still, 8.7 s instead of 7.3 s. Reads as elderly. In rep 1 the writer gave the legs a self-correct custom pose, which turns the gait off on both sides (a pre-existing issue): no walk at all. |
| "Walks forward happily" | much larger arm swing (hands near chest height at the front of the swing), longer steps and more bounce. Energetic, but the arms are close to a march. |
| "Sneaks across the room" | shorter, quicker steps and a smaller arm swing. With posture off there is no crouch and no tiptoe, so it reads as a careful walk, not a sneak. |
| "Stands proudly" | indistinguishable in stills (idle ×1.37, slower sway). |
| "Storms off angrily" (front) | quicker, longer steps; no visible lean (posture off). |

## Decision

**2026-12-19: not a default; opt-in only** (request `gaitStyle`, knobs `k:s100*`). Superseded for the idle part on
2026-12-20 (the user's call, accepting the frozen-fraction trade-off; see above). The win rule needs all of: astra margin
above 5, combined above +0.006 with a CI above 0, realism not down, and the guards held.

- The 32 set's astra margin never passes 5 in a rep. Only about 7 prompts change.
- Combined reaches +0.006 with a CI above 0 in 1 rep of 5.
- The frozen guard fails on the clips it changes.
- On the styled prompts the full setting loses astra 18-22 (natural 12-25).

The parts pull in opposite directions:

- **Idle**: this is what the judges reward. Combined goes up on both sets, and astra wins 20-4 and 21-16. That is
  the lively-idle effect, applied only to styled prompts and scaled by measured style liveliness, and it costs the
  frozen fraction the same way.
- **Gait**: this is what makes a styled walk *match the prompt*. Prompt match goes 17-3 on the styled set, and the
  tired and old walks read correctly by eye. But astra finds it less natural (5-17) and pops rise (+0.56 /s).
  Clamped ratios on a single performer give shuffles (old, tired) and big arm swings (happy, sad) that the
  stick-figure boards read as stiff or exaggerated.

## Default: idle only (2026-12-20)

The idle part (`k:s100i`) became the default; the frozen-fraction guard failure above is the accepted trade-off (the
character rarely holds perfectly still on styled prompts: frozen fraction of the changed clips about 0.12 → 0.03).

- **Where.** `STYLE100_DEFAULT = { gait: false }` (`src/humanoid/style100/style.ts`) applies when neither
  `CompileOptions.style100` nor `SequenceDecision.gaitStyle` is set. Prompt words only, gait and posture off.
- **Off.** `gaitStyle: false` on the decision (request `gaitStyle: 'off'` or `false`), `CompileOptions.style100: false`,
  the eval knob `k:s100off`, or the dashboard's "Style idle: off" (persisted in localStorage
  `motion-arbiter.humanoid.styleIdle`; off sends `gaitStyle: 'off'`, on sends nothing). Explicit settings (`'style100'`,
  `'style100-script'`, options) work as before.
- **With "Idle: Lively" (×1.5).** The two multiply, but the product is capped (`styledIdleStrength`): strength =
  min(base × style, max(base, IDLE_STRENGTH × 1.6)). So Lively + a styled prompt reaches ×1.6, the style100 clamp, not
  ×2.4; a style below ×1 (calm styles, ×0.8 at least) still lowers it; an explicit strength above 1.6 is never lowered.
  Unstyled prompts keep Lively's ×1.5. The weight-shift and sway-period multipliers are not touched by Lively and stay
  as measured. Lively + style idle was not judged.
- **What changes.** Only prompts with a style word, outside dances and anchored named moves. On the four eval20 decision
  files 4 of 20 entries change (walk_sad, bow_tired, bye_tired, bye_happy); every unstyled entry compiles byte-identically
  (golden-hash tests now check both). `structural-regress.ts` on `out/structural/eval/runs.json`: all 12 dance clips
  identical, 4 of 6 acting clips identical; the 2 that change are `nervous` ("nervously waiting") and `tired_walk`
  ("a tired walk"), no new hard fail or slide fail. Keys and timing never change (idle is a sampling-time layer).
- **Check (new default `k:cur` vs old `k:s100off`, today's engine on the same decisions, reps 1-3):**

  | set | changed / rep | combined W-L | combined diff per rep | astra overall (per rep) | astra natural | astra prompt |
  |---|---|---|---|---|---|---|
  | 32 prompts | 7 | 9-2 | +0.005 [0.001, 0.010], +0.002, +0.001 | **11-3** (4-1, 3-1, 4-1) | 10-3 | 7-5 |
  | styled (10) | 10 | 17-7 | +0.009, +0.020 [0.003, 0.038], +0.013 | 12-11 (3-4, 3-4, 6-3) | 12-11 | 6-8 |

  Same as the 2026-12-19 `k:s100i` runs on these reps (the clips are identical, so the judge caches answered).
  eval20 realism on `decisions-defaults-final` (scorecard): **0.574 → 0.580**, frozen g/r 0.12 → 0.10, speed mean
  ratio 0.77 → 0.83 (history rows `style100-off`, `style100-default`). Hard-fail clips 0/0; Gangnam guards identical.
- **Tests.** 775 pass. The golden-hash tests (personality, rootmotion, motionlib) hash the engine with `gaitStyle: false`
  and check that every unstyled entry is identical under the default; `style100.test.ts` adds the default, off and
  Lively-cap cases.

## Remaining issues

- One performer and one take per style. The 100STYLE idles are 5-10× stiller than the CMU/Bandai idles the engine is
  calibrated to, so idle can only use ratios to Neutral, compressed by a square root and clamped. Most styled
  prompts sit at the clamp, ×1.6.
- The posture layer (`k:s100p`: trunk lean and head pitch while walking and standing) was built and tested but not
  judged. A sneak without a crouch does not read as sneaking.
- Arm-swing ratios multiply an engine swing that is already about 3× 100STYLE Neutral's. Taking the absolute
  100STYLE arm amplitudes, or capping the swing below ×2.2, could fix the over-swing on happy and sad walks.
- The vocabulary is hand-written (21 rules). Script mode adds coverage, often from words the writer invents
  ("cheerful", "relaxed"), and is weaker per changed prompt (33-19 on about 12 changes against 21-8 on 7).
- Not used yet: 100STYLE's other takes (back, side, run, transitions) and windows as realism positives (survey item 4).

## Styled walk v2 (2026-12-20, opt-in)

The 2026-12-19 gait (`k:s100w`) won prompt match on styled walks (17-3) but lost naturalness (5-17). This pass
ablated it part by part on top of today's default (idle on), found what loses naturalness, and rebuilt it. Judges
frozen. Every comparison is `k:<knob>/now@r` against `k:cur/now@r` (today's default engine on the same decisions),
reps 1-5. Astra counts below are wins-losses over the clips that differ (ties and disagreements between the two orders
left out). Outputs are in `out/style100-gait/` (PROGRESS.txt, per-prompt verdicts, strips).

### Ablation (styled set; only the 7 walking prompts change, 35 pairs per variant)

Gait + idle against idle only. Arm swing, step time, step length and bounce were each switched off in turn, and arm
swing was also tried in two other modes:

| variant | astra overall | natural | prompt match | combined W-L | pops/s |
|---|---|---|---|---|---|
| all parts (= `k:s100`) | 6-11 | 3-17 | 14-4 | 4-18 | +0.56 |
| no arm part | 9-12 | 5-15 | 14-3 | 10-15 | +0.40 |
| no step time / length | 3-11 | 2-12 | 6-0 | 5-9 | +0.44 |
| no bounce part | 11-11 | 4-16 | 16-2 | 6-16 | +0.60 |
| arm ratio square-rooted, [0.5, 1.4] | 7-13 | 5-15 | 12-6 | 7-18 | +0.47 |
| arm absolute (style deg / engine 35 deg) | 7-12 | 2-15 | 14-5 | 7-16 | +0.38 |
| + posture (half deltas, no crouch) | 17-15 | 4-21 | **29-2** | 13-20 | +0.57 |

What loses naturalness:

- **No single part.** Every variant loses natural by 10 or more.
- **The losers are the shrinking styles**: walk_tired, walk_old and sneak lose in most reps; walk_happy and nervous
  win.
  - With only bounce and arms changed, walk_tired loses natural in all 5 reps.
  - The evidence board shows why. With bounce ×0.34 the head and hip trails go flat, and the boards read a flat
    head path as gliding.
  - Shorter steps (×0.45-0.75) read as shuffling.
- **The bounce multiplier also raised the pelvis.** It scaled the whole drop, not just the oscillation, so the stance
  knees ran near full extension. Leg-joint pops on the tired walk went from 26 to 38. Fix: `bobMean: 'keep'` scales
  only the oscillation, about the engine's mean drop.
- **Arms ×2.2 on happy walks** look close to a march (strip). Dropping the arm part alone does not rescue
  naturalness.
- **Posture is the prompt-match lever (29-2) but adds to the writer's own slump.** The writer's tired and old poses
  already pitch the trunk 34-39° (hips + spine + chest) and the head 12-37°. Half-size deltas of up to 12° / 15° on
  top look broken (walk_tired natural lost in all 5 reps). Posture also changes the standing idle, which cost
  bye_happy and bow_tired on eval20 in a later round (0-7).

### New measures and options

- **Crouch (100STYLE).**
  - `scripts/style100-measure.ts` now also records `hip_h_m` (walk pelvis height over the lower ankle) and
    `knee_deg` (mean knee flexion). Both are in `data/style100/stats.json` and `src/humanoid/style100/data.ts`. All
    other numbers are unchanged; the re-run is deterministic.
  - Faster walks lower the pelvis, so crouch is the residual of a least-squares fit of pelvis height on walking speed
    (2 × step / cycle) over the 99 walks, relative to Neutral.
  - Some residuals: sneak (Tiptoe 0.6 + OnToesCrouched 0.4) 3.1 cm, Old 1.4 cm, Rushed 1.0 cm, Angry and Followed 0.
  - A first fit on step length read Rushed as crouched (3.9 cm). It lost "Hurries" in 4 of 5 reps.
  - In the gait the crouch is an extra pelvis drop faded in with the walk (`GaitInput.crouchM`); the leg IK bends
    the knees. It applies only with posture on, clamped to [0, 6] cm. The strips show a visible knee bend while
    sneaking. With posture and crouch alone, sneak wins 4-0.
- **`Style100Options`** (all opt-in; absent = the 2026-12-19 behaviour, byte-identical):
  - `parts`: switch step time, step length, bounce or arm swing off.
  - `armMode`: `'ratio' | 'sqrt' | 'abs' | 'over'`. `'over'` = the absolute ratio floored at ×1: the swing grows only
    for styles that swing more than the engine's 35°, which among mapped words is only Elated at full weight.
  - `gaitExp`: an exponent on the gait ratios.
  - `gaitDeadband`: ratios within this of ×1 become ×1.
  - `gaitUpOnly`: step length, bounce and arm swing are floored at ×1.
  - `slowOnly`: step time is floored at ×1.
  - `bobMean: 'keep'`.
  - `speedCap`: the styled walk is never faster than the larger of the unstyled walk and the snappy tempo
    (0.72 m / 500 ms). The step-length ratio shrinks and the step-time ratio grows by the same factor. In
    `compile.ts` this is `styledGait`.
  - `posture: 'walk'`: walking posture only, so the standing idle keeps the writer's posture.
  - `postureMode: 'fill'`: the full lean and head-pitch deltas become a target, and only what the pose's own pitch
    lacks is added (`postureFillDeg`, in the gait and the idle layer).
  - `crouch: false`.
- **Eval knobs**:
  - `g_*`: the ablation;
  - `c_*` and `p_fill`: the rounds below;
  - `s100g2`: the shipped preset.

### Rounds (styled set, 50 pairs per variant incl. the 3 standing prompts; 32 set where judged)

| round | variant | styled astra overall | natural | prompt | 32 set astra | eval20 realism |
|---|---|---|---|---|---|---|
| 2 | ratios square-rooted + `bobMean: 'keep'` | 10-12 | 6-14 | 12-3 | – | – |
| 2 | … + posture (half, + crouch) | 16-14 | 7-20 | 30-2 | – | – |
| 2 | ratios cube-rooted + keep + posture | 17-14 | 5-15 | 30-1 | – | – |
| 2 | posture + crouch only | 17-8 | 6-10 | 23-0 | – | – |
| 3 | posture fill + crouch only | 10-8 | 9-8 | 6-0 | – | – |
| 3 | square-rooted, enlarge-only (`gaitUpOnly`), keep | 16-5 | 11-9 | 11-3 | – | – |
| 3 | … + posture fill | 19-8 | 11-9 | 14-2 | – | – |
| 4 | same, crouch fitted on speed | 19-8 | 11-10 | 13-2 | **0-7** (standing posture) | 0.5795 (walk_sad −0.015) |
| 4 | … + `slowOnly` | 16-6 | 9-8 | 15-0 | 0-7 | 0.5795 |
| 5 | arm `'abs'`, posture walk-only | 15-2 | 11-4 | 14-3 | 4-5 (walk_sad 4-0, **proud_walk 0-5**: arms ×0.37) | 0.5801 |
| 5 | … + `slowOnly` | 9-6 | 8-6 | 9-1 | 4-5 | 0.5801 |
| 6 | arm `'over'` (never shrinks) | 15-3 | 12-4 | 11-1 | 0-0 | 0.5798 (walk_sad −0.0096: step time ×1.03) |
| 7 | … + 5 % deadband | 14-3 | 12-4 | 9-2 | 0-0 | 0.58025 (= cur) |
| 8 | … + `speedCap` = **`STYLE100_GAIT`** | **13-2** | **12-2** | 7-2 | 0-0 | **0.58025** (= cur) |

Two findings were consistent across rounds:

- **Slowing the cadence of tired and old walks wins.** With step length, bounce and arms left alone, walk_tired wins
  in 4 of 5 reps and walk_old in 3 (the other reps tie).
- **Quickening the cadence without longer steps loses for "nervously"** (2 of 5 reps). Floored step time
  (`slowOnly`) fixes nervous but loses hurry and storm_angry, so the step time goes both ways.

Round 8 re-judged clips whose motion was identical to round 7's; only the clip id changed with the `speedCap` flag.
Six of those verdicts flipped between a win or loss and a tie, so ±1-2 per set is judge noise.

### The shipped setting (`STYLE100_GAIT`, request `gaitStyle: 'gait'`, knob `k:s100g2`)

`{ gaitExp: 0.5, gaitDeadband: 0.05, gaitUpOnly: true, bobMean: 'keep', armMode: 'over', speedCap: true, posture: 'walk', postureMode: 'fill' }`, plus the default idle:

| prompt | step time | step length | bounce | arms | crouch | walk posture |
|---|---|---|---|---|---|---|
| "Walks forward tiredly" | ×1.06 | 1 | 1 | 1 | 0.4 cm | fill to 12° / 15° (the writer's slump already exceeds both) |
| "An old man walks slowly" | ×1.13 | 1 | 1 | 1 | 1.4 cm | fill to 12° / 15° |
| "Sneaks across the room" | ×0.93 | 1 | 1 | 1 | 3.1 cm | fill to 9° / 8° |
| "Walks forward happily" | 1 | ×1.08 | ×1.25 | 1 | 0.7 cm | – |
| "Storms off angrily" | ×0.80 | ×1.12 | 1 | 1 | – | fill to 8° / 7° |
| "Walks forward sadly" | 1 | 1 | 1 | 1 | – | fill to 9° / 15° |

The speed cap then shrinks step length and lengthens step time on walks the writer already made snappy. Those clips
come out almost unchanged.

**Results** (`k:s100g2` = `k:c_hds` against `k:cur`, reps 1-5):

| set | changed / rep | astra overall (per rep) | natural | prompt | combined W-L | combined diff per rep [CI] | pops/s | hard-fail clips |
|---|---|---|---|---|---|---|---|---|
| styled (10) | 10 ids, 7 walks | **13-2** (3-0, 1-1, 6-0, 2-1, 1-0) | **12-2** | 7-2 | 10-8 | +0.002 [−0.006, 0.012], +0.003, +0.005 [−0.000, 0.010], −0.005 [−0.011, −0.001], +0.003 | −0.14 | 0 / 0 |
| 32 prompts | 7 ids | 0-0 (all ties) | 0-0 | 0-0 | 2-5 | +0.001, +0.000, 0.000, −0.001, −0.001 | +0.01 | 0 / 0 |

The combined judge's intent part goes 24-11 on the styled set; its motion part goes 7-8.

- The 32 set's 7 changed ids are walk_sad, bye_happy, bye_tired, bow_tired, emotional, jump and proud_walk.
  - Only walk_sad and proud_walk walk. The others change only in the clip-id hash (no walk, posture is walk-only).
  - Astra ties them all.
- **eval20 realism** (`decisions-defaults-final`, scorecard): 0.58025 → 0.58025 (history row `style100-gait-v2`).
  Without the deadband, walk_sad's step time ×1.03 cost 0.0096 on that one prompt.

**Guards.**

- **Tier 1** (`out/style100-gait/guards.ts`, all 42 decisions per rep), soft pass per rep:
  - `k:cur`: 0.966 / 0.958 / 0.955 / 0.952 / 0.944;
  - `s100g2`: 0.963 / 0.958 / 0.960 / 0.952 / 0.947.
  - Rep 1: storm_angry's knee peaks at 5.12 m/s against the 5 m/s limit, even at the unstyled speed. Before
    `speedCap`, its swing ankle reached 6.9 m/s.
  - Reps 3 and 5: hurry and storm_angry now pass smoothness where `k:cur` fails.
  - Rep 5 is below 0.95 for `k:cur` too.
  - Hard fails 0 / 0.
  - Foot sliding unchanged: the same clips fail with the same worst drift in every rep.
- **Dances** (`structural-regress.ts` on `out/structural/eval/runs.json`): all 12 dance clips are byte-identical. 4 of
  6 acting clips are identical; the 2 that differ are `tired_walk` and `nervous`. Their metrics are identical (hard
  none, tired_walk's slide fail of 0.460 pre-existing).
- **Tests:** 779 pass, the 775 before plus 4 styled-walk-v2 cases in `tests/humanoid/style100.test.ts`.
- **Byte-identity:**
  - The default (idle only) is unchanged; the golden-hash tests pass unmodified.
  - Every new option is absent by default, so `k:s100`, `k:s100w` and the other earlier knobs compile as before.

**Visual check** (`out/style100-gait/vis/<prompt>_r<rep>_<tag>_{front,side}.png`; top = variant, bottom = `k:cur`).
`gall` is the 2026-12-19 gait, `v2` the shipped setting.

| prompt | 2026-12-19 gait (`gall`) | styled walk v2 (`v2`) |
|---|---|---|
| "Walks forward tiredly" (r1) | short shuffling steps, 8.2 s instead of 7.6 s | the same strides, slower: 7.9 s instead of 7.6 s. Reads as tired, not shuffling. |
| "An old man walks slowly" (r2) | ×0.45 steps, almost no bounce, arms still | slower steps (8.0 s instead of 7.3 s), the normal stride and bounce. The writer's stoop carries the age. (r1: the writer's custom leg pose turns the gait off, as before.) |
| "Walks forward happily" (r1) | arms swing to chest height, close to a march | the normal arm swing, a slightly longer step and more bounce. Differs little from the default. |
| "Sneaks across the room" (r1) | shorter, quicker steps, no crouch | bent knees through the walk (3.1 cm crouch). Reads as creeping. |
| "Storms off angrily" (r1) | quicker, longer steps; one lunge-like stride | almost the default: the writer's snappy tempo is already at the speed cap. |
| proud walk (extra, r1) | – | almost the default (a slightly longer stride). With arm `'abs'` (`cg` strips) the arms barely swung, which is why it lost 0-5. |

**Decision: opt-in, not a default.** It passes these parts of the default rule:

- styled astra margin +11 (above 5), with naturalness won 12-2;
- no loss on the 32 set;
- realism not down;
- dances identical;
- foot sliding unchanged.

It fails "combined up with a CI above 0 in most reps": combined is up in 4 of 5 reps but no CI clears 0. It ships as
`STYLE100_GAIT`, request `gaitStyle: 'gait'` (`parseGaitStyleRequest`), knob `k:s100g2`. The 2026-12-19 setting stays
available as `'style100'`.

### Remaining issues

- **The effect is small by design.** Most of what made the old gait match the prompt is gone: shorter steps, flatter
  bounce and bigger arms. Prompt match is 7-2 here, against 14-4 for the old gait.
  - The judges reward the engine's own walk shape over the one 100STYLE performer's extremes.
- **Posture fill rarely adds anything.** The writer's styled poses already exceed the measured lean. It mainly
  matters for the crouch and for head pitch on upright poses.
  - Standing posture (`posture: true`) won "Stands alone, sad" (WtW in every rep) but cost bye_happy and bow_tired.
    It is left out of the shipped setting.
- **The engine's arm swing is still about 3× 100STYLE Neutral's.** Bringing it toward the measured Neutral would
  change every walk and was not tested.
- **Leg IK pops dominate the pop counter on walks.** An engine walk has about 10 pops/s at heel strike, so pops/s is
  a poor proxy for naturalness here.
- **Judge noise.** Re-judging identical motion flipped about 6 of 50 astra verdicts between a win or loss and a tie.
  The combined judge moves ±0.001 on clips that differ only in their id.

## Arm swing (2026-12-20, opt-in)

The engine's walk swings the upper arm about 35° peak-to-peak; 100STYLE Neutral swings 10.6°. This pass measured
more real walks, tried smaller swings on every walk, then a swing that follows walking speed. Judges frozen; every
comparison is `k:<knob>/now@r` against `k:cur/now@r`, reps 1-5. Outputs: `out/armswing/` (PROGRESS.txt, per-prompt
verdicts, strips).

### References (same code: `scripts/style100-measure.ts --lib`, upper-arm sagittal swing p2p)

| source | n | arm swing median [p25, p75] | speed median |
|---|---|---|---|
| 100STYLE Neutral (one performer) | 1 | 10.6° | 0.69 m/s |
| CMU, normal walks | 14 | 17.3° [13.5, 20.0] | 0.88 m/s |
| all normal walks, median of 13 performers | 17 | 18.2° | 1.00 m/s |
| Bandai, normal walks (bandai-1, bandai-2) | 3 | 46.7° [45.2, 49.5] | 1.15 m/s |
| all real walks at 0.8-1.15 m/s | 25 | 28.5° [20.0, 45.2] | 0.92 m/s |
| all 110 real walks, least-squares fit on speed | 110 | 1.4 + 36.8 × speed (36° at 0.95 m/s, 16° at 0.4 m/s) | – |
| engine, normal / proud / happy walks | – | 33° / 34° / 36° | 0.8-0.9 m/s |
| engine, tired / sad / old / nervous / sneak | – | 23° / 28° / 28° / 27° / 29° | 0.40 m/s |

The references disagree because arm swing grows with speed. The 100STYLE performer walks slowly, and the Bandai
performers (the eval20 walk's own reference) swing a lot. **At its own speed the engine's normal walk is in the real
range. Its slow walks are not:** the swing scaled with step length only, so a tired walk swung almost like a normal
one.

### Options (`CompileOptions.walkArms`; absent = today's walk, byte-identical)

- `swing`, `elbow`, `counter`: multipliers on the shoulder swing, the forward-swing elbow bend (the 12° part) and the
  chest counter-rotation.
- `speedRef`, `speedExp`: walks slower than `speedRef` (step length / step time) swing (speed / speedRef)^speedExp
  less, never more. `withSpeed` also shrinks the elbow bend and counter-rotation by that factor.
- `WALK_ARMS_SPEED` = `{ speedRef: 1.15, speedExp: 0.5 }` (knob `k:spd5`). The slow tempo (0.59 m/s) gets ×0.72;
  together with its shorter step that matches the real speed fit. The normal tempo (1.148 m/s) gets ×0.999, and
  snappy walks are unchanged.

### Results (astra W-L over the clips that differ; combined = the combined judge)

| knob | engine swing (normal / slow walks) | styled astra overall (natural) | 32 set astra overall (natural) | combined W-L, styled / 32 | combined over 42 per rep, CI > 0 |
|---|---|---|---|---|---|
| `arm50` swing ×0.5 (≈ CMU normal) | 19° / 14-23° | 6-11 (6-11) | **0-10** (0-9) | 5-6 / 6-5 | – |
| `arm75` swing ×0.75 (halfway) | 25° / 18-21° | 9-5 (9-5) | 2-8 (2-8) | 5-8 / 5-9 | – |
| `spd5` speed-matched, p = 0.5 | 33° / 18-21° | **7-2 (8-2)** | **8-3 (8-3)** | 7-3 / 8-3 | up in 5/5 reps, CI > 0 in 1/5 |
| `spd10` speed-matched, p = 1 | 33° / 10-21° | 6-2 (6-2) | 10-2 (10-2) | 4-4 / 4-1 | up in 3/5, CI > 0 in 0/5 |
| `spd5ec` spd5 + elbow and counter-rotation with it | – | 7-3 (7-3) | 6-3 (6-3) | 4-4 / 8-5 | – |

- **A uniform smaller swing loses.** proud_walk loses in 4 of 5 reps at ×0.5 (strips: the arms stay by the hips, so
  the walk looks stiff), as does walk_happy. The only winner is walk_tired.
- **The speed-matched swing wins where the walk is slow.** walk_tired wins in 3 reps, walk_nervous in 4, walk_sad
  and walk_wave in 2-3. walk_old loses 1, sneak splits.
- **Shrinking the elbow bend and counter-rotation with the swing adds nothing.** `spd5ec` is 13-6 against spd5's 15-5.
- **Realism judge (direct probe, 55 walk clips, `out/armswing/realism-probe.json`).** The tree score rises with
  swing: ×0.33 0.711, ×0.5 0.722, ×0.75 0.730, ×1 0.736, ×1.25 0.748. v2 is flat (0.020-0.023). The judge does not
  penalise big swing; it mildly rewards it, likely because its real walks include the large-swing Bandai takes.
- **eval20 realism** (`decisions-defaults-final`): cur 0.58025. spd5 0.58016 (history row `armswing-speed`), spd10
  0.58181. Uniform levels 0.579-0.581.
- **Guards** (spd5):
  - Tier 1 soft pass per rep cur / spd5: 0.966 / 0.968, 0.958 / 0.958, 0.955 / 0.955, 0.952 / 0.955,
    0.944 / 0.944. Rep 5 is below 0.95 for cur as well.
  - Hard fails 0 / 0. Foot sliding: the same fails and the same worst drift.
  - `structural-regress.ts`: all 12 dance clips and 6 acting clips are byte-identical.
  - Tests: 782 pass (779 + 3 in `tests/humanoid/armswing.test.ts`).

**Decision: opt-in, not a default.** `WALK_ARMS_SPEED` passes these parts of the rule: astra margin +10 with
natural 16-5, no loss on the 32 set, realism within 0.015, guards, dances identical. It fails "combined CI above 0 in
most reps": combined is up in all 5 reps, but the CI clears 0 only in rep 2. Only 2-4 of the 42 clips per rep change.

### Remaining issues

- **The win is on slow walks only.** The 100STYLE-sized swing (≈11°) is not a target for normal-speed walks: the
  judges, the realism tree and the Bandai references all prefer the engine's ~33°.
- **`speedRef` 1.15 sits just above the normal tempo** (1.148 m/s), so normal-tempo walks get ×0.999. That changes
  their clip ids and adds a few noise verdicts. A personality tempo above 1 slows a normal walk enough to shrink it
  for real.
- **The reference spread is wide.** Two Bandai performers swing 2-3× the CMU median. The speed fit pools both.

## Reproduce

```
npx tsx scripts/style100-measure.ts                       # needs out/mocap-raw/100style/100STYLE (unzipped)
npx tsx scripts/pipeline-eval.ts record --variants now --reps 1,2,3,4,5 --sets styled --pool 8
npx tsx scripts/pipeline-eval.ts judge --specs k:cur/now@1,k:s100/now@1 --pairs k:s100/now@1:k:cur/now@1 --sets eval20,extra,gangnam,styled
npx tsx scripts/pipeline-eval.ts realism --specs k:cur/now@1,k:s100/now@1 --fresh
npx tsx scripts/pipeline-eval.ts report --compare k:s100/now@1:k:cur/now@1 --sets styled --out style100-styled
HUMANOID_COMPILE='{"style100":{}}' npx tsx scripts/quality-scorecard.ts --decisions data/quality/decisions-defaults-final.json --label style100 --no-sheets
```

Styled walk v2 (2026-12-20):

```
npx tsx scripts/style100-measure.ts                       # adds hip_h_m / knee_deg (crouch) to the stats
npx tsx scripts/pipeline-eval.ts judge --specs k:cur/now@1,k:s100g2/now@1 --pairs k:s100g2/now@1:k:cur/now@1 --sets eval20,extra,gangnam,styled
npx tsx scripts/pipeline-eval.ts report --compare k:s100g2/now@1:k:cur/now@1 --sets styled --out style100-gait-styled
HUMANOID_COMPILE='{"style100":{"gaitExp":0.5,"gaitDeadband":0.05,"gaitUpOnly":true,"bobMean":"keep","armMode":"over","speedCap":true,"posture":"walk","postureMode":"fill"}}' npx tsx scripts/quality-scorecard.ts --decisions data/quality/decisions-defaults-final.json --label style100-gait-v2 --no-sheets
```

`pipeline-eval.ts` memoises virtual `k:` specs per process (the report asked for each recompiled clip many times).
It now accepts `k:` specs on both sides of a pair, and `--sets` filters the keys of
judge/realism/report as well as record.

Arm swing (2026-12-20):

```
npx tsx scripts/style100-measure.ts --lib data/motionlib,out/sources2/lib-v2 --engine <runs.json,...> [--compile '{"walkArms":{...}}'] --out out/armswing/walks.json
npx tsx scripts/pipeline-eval.ts judge --specs k:cur/now@1,k:spd5/now@1 --pairs k:spd5/now@1:k:cur/now@1 --sets eval20,extra,gangnam,styled
npx tsx scripts/pipeline-eval.ts report --compare k:spd5/now@1:k:cur/now@1 --sets styled --out armswing2-styled   # rows carry perKey verdicts
HUMANOID_COMPILE='{"walkArms":{"speedRef":1.15,"speedExp":0.5}}' npx tsx scripts/quality-scorecard.ts --decisions data/quality/decisions-defaults-final.json --label armswing-speed --no-sheets
```
