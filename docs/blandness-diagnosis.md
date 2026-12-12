# Why the generated humanoid still looks "a bit bland" (diagnosis after the personality and root-motion passes)

Read-only diagnosis: evidence and a ranked plan for the next implementation pass. No engine code was changed.
Every number below comes from scripts in `out/blandness/scripts/` (run with `npx tsx`), which compile recorded
decisions with `compileClip` and resample real and generated clips at 30 fps through the engine's own sampler
(`clipSeries`). Real = the 77 catalog mocap clips retargeted to our skeleton (`out/mocap/clips/`). Both are rendered
by the same mannequin and renderer.

| set | what |
|---|---|
| real-eval / gen-rootmotion | eval20 prompts; `data/quality/decisions-rootmotion.json` (the current pipeline: writer + director + personality + root motion) |
| gen-script-easing, gen-personality-v2 | the same 20 prompts, with the decisions from before the personality pass and from the personality pass |
| real-broad / gen-broad | the other 57 catalog prompts, freshly recorded with the current pipeline into `out/blandness/decisions-broad.json` ($0.48), plus 3 re-runs each of "Waves hello" and "Waves goodbye" |
| gen-grid | the 70 persona-grid clips (`decisions-personality-grid.json`) |

Caveat: another agent was changing the script writer and engine while this ran. The broad decisions and every
compile reflect the working tree at that time (about 2026-12-12).

## TL;DR

On the same mannequin, the same renderer and the same prompts, real mocap looks alive and ours looks bland, so the
renderer is not the main cause. The motion is. The biggest gaps:

1. **The lower body is a statue.** Pelvis rotation is 1.0° vs 5.3° (p95), the hip joint 0.7° vs 9.5°, knee 0.0° vs
   4.1°, L/R knee difference 0° vs 4.7°, toe-out 0° vs 10°, foot stagger 0 vs 4.9 cm, and there are 0 foot
   adjustments vs 4 per clip. There is no contrapposto and no weight shift during gestures.
2. **Gaze is inert.** There are 0 head "gaze shifts" per clip vs 1–3 in real clips. Head roll is 1.9° vs 5.0°, and
   the head moves at 17.6 vs 24.5 deg/s while a hand moves. The script writer already writes a `gaze` and a
   `weightShift` for every beat, and the engine ignores both (127 of 190 beats ask for a weight shift).
3. **Each clip has one moment.** 84% of scripts have 1 beat (162 of 193 decisions). An in-place real gesture has 2
   movement segments; ours has 1. Hold-length CV is 0.17 vs 0.44, so every hold is the same length.
4. **Arms and hands are mannequin-straight.** Generated wrists are never more than 15° from neutral (real: 28% of
   frames). A hanging elbow is bent 10° vs 22.5°. The hand-to-forearm angle p90 is 10° vs 27°. There are no hand
   shapes. The wave is a metronome forearm wiper (the elbow does 60–83% of the oscillation; in real waves the
   shoulder does 40–79%) at one of two fixed heights.
5. **Emotion is one stock pose, and re-runs are identical.** 15 of 18 sad/tired/old/exhausted prompts become
   `look_down` + `slump`, so head pitch range is 2.1x the real one. Re-running the same prompt gives clips 4.5–6.3°
   apart; two real takes of the same action are 19° apart.

Prototype proof (no engine change; a per-frame post-process on baked clips, judged by the VLM in both presentation
orders on the eval20):

| variant vs current | alive | natural | overall |
|---|---|---|---|
| P1: stance + relaxed hands + head roll | **7–1** (12 ties) | 1–3 | 2–3 |
| P2: P1 + gaze leads each arm move + glances in holds + idle weight shift x2.5 | **10–1** (9 ties) | **8–3** | **9–1** |

Multi-beat acting (hand-authored with the existing pose library) on top of P2, on 5 prompts: vs P2 alive 4–0, acting
3–0, overall 3–1; vs current alive 2–0, overall 2–1. The one loss is "Stands still", where the extra business breaks
the prompt.

## 1. Measured gaps

### 1a. Eval20, all sets (median over clips)

From `out/blandness/metrics.md` (full table, more rows):

| metric | real-eval | gen-rootmotion | gen-script-easing | gen-pers.-v2 | real-broad | gen-broad | gen-grid |
|---|---|---|---|---|---|---|---|
| beats per clip (decisions) | – | 1 | 1 | 1 | – | 1 | 1 |
| movement segments | 2 | 2 | 2 | 2 | 1 | 1 | 1 |
| hold duration CV | 0.44 | 0.14 | 0.17 | 0.32 | 0.64 | 0.17 | 0.36 |
| wrist speed peaks / active s | 3.13 | 1.95 | 1.69 | 1.70 | 3.54 | 1.94 | 1.63 |
| submovements per movement | 5.0 | 3.5 | 2.0 | 2.0 | 11.0 | 4.0 | 3.0 |
| amp pelvis p95° | 5.3 | 1.2 | 1.1 | 1.0 | 8.9 | 1.4 | 1.3 |
| amp spine+chest p95° | 6.3 | 12.2 | 11.3 | 11.4 | 10.2 | 16.0 | 16.5 |
| amp neck+head p95° | 13.6 | 9.8 | 7.9 | 11.9 | 16.3 | 14.9 | 15.2 |
| amp shoulder p95° | 48.2 | 35.4 | 44.4 | 39.9 | 35.8 | 25.5 | 10.4 |
| amp hip p95° | 17.0 | 0.8 | 0.7 | 0.7 | 20.5 | 14.7 | 0.9 |
| amp knee p95° | 5.1 | 0.0 | 0.0 | 0.0 | 17.6 | 4.1 | 1.5 |
| pelvis roll p95° | 3.7 | 1.2 | 1.2 | 1.1 | 5.4 | 1.2 | 1.2 |
| head deg/s while a wrist > 0.5 m/s | 27.6 | 12.6 | 10.5 | 11.7 | 40.2 | 10.6 | 13.4 |
| wrist frames > 15° from neutral | 0.28 | 0.00 | 0.00 | 0.00 | 0.25 | 0.00 | 0.00 |
| foot adjustments (5 cm) | 4 | 0 | 0 | 0 | 12 | 1 | 0 |
| gaze shifts (head bursts) / clip | 3 | 0 | 0 | 0 | 3 | 0 | 0 |
| wave cycles | 7 | 4 | 4 | 4 | 5 | 4 | 4 |

The personality pass barely moved any of these (compare the three gen eval columns). Its knobs scale upper-body
amplitude, posture and timing, and leave the lower body, gaze, hands and acting structure as they were.

### 1b. In-place gesture clips only (45 real clips and the same prompts generated)

Locomotion, jumps, kicks, sits and dances excluded, so walking cannot inflate the lower-body numbers.

| metric | real | gen | gen/real |
|---|---|---|---|
| movement segments per clip | 2.0 | 1.0 | 0.50 |
| hold duration CV | 0.44 | 0.17 | 0.38 |
| amp pelvis p95° | 5.3 | 1.0 | **0.20** |
| amp hip (thigh vs pelvis) p95° | 9.5 | 0.7 | **0.08** |
| amp knee p95° | 4.1 | 0.0 | **0.00** |
| hips vertical travel cm | 1.0 | 0.2 | 0.22 |
| hips fore/aft over the feet cm | 5.4 | 1.8 | 0.33 |
| pelvis roll p95° | 3.3 | 1.1 | 0.34 |
| pelvis lateral cm/s while a hand moves | 2.5 | 1.0 | 0.40 |
| amp spine+chest p95° | 6.7 | 14.5 | 2.17 (we bend at the spine, real bodies at the hips) |
| head pitch range° | 12.5 | 26.7 | 2.14 (stock look_down) |
| head deg/s while a hand moves | 24.5 | 17.6 | 0.72 |
| gaze shifts / s | 0.29 | 0.00 | 0 |
| wrist frames > 15° from neutral | 0.28 | 0.00 | 0 |
| foot adjustments | 4 | 0 | 0 |
| arm gesture frames within 8° of a library key pose | 0.00 | 0.23 | "parked on a key pose" |
| wave cycles | 7 | 4 | 0.57 |
| wave amplitude CV | 0.11 | 0.28 | the ramp-in/out is the only variation; periods are fixed |
| amp shoulder / elbow / wrist p95° | 36 / 29 / 10 | 37 / 28 / 11 | ~1 (arm amplitude is fine) |
| wrist speed peaks / active s | 1.94 | 1.94 | 1.0 (velocity texture is fine for gestures) |

Arm amplitude and velocity texture for gestures already match real. The gap is in everything around the arm.

### 1c. Stance, symmetry, hands (all 77 prompts; `out/blandness/stance.md`)

| metric | real | gen | real (gestures) | gen (gestures) |
|---|---|---|---|---|
| knee flex \|L−R\|° (standing frames) | 4.7 | 0.0 | 3.2 | 0.0 |
| hips lateral offset over the feet cm | 2.2 | 0.8 | 2.1 | 0.9 |
| foot toe-out° | 9.6 | 0.0 | 10.6 | 0.0 |
| foot toe-out \|L−R\|° | 10.0 | 0.0 | 8.9 | 0.0 |
| foot stagger (fore/aft) cm | 4.9 | 0.0 | 2.7 | 0.0 |
| stance width cm | 20.6 | 24.7 | 21.7 | 24.7 |
| whole-pose mirror asymmetry° | 11.5 | 11.1 | 11.1 | **6.2** |
| head roll \|°\| | 4.9 | 2.4 | 5.0 | 1.9 |
| elbow flex of a hanging arm° | 27.1 | 11.0 | 22.5 | 10.1 |
| hand vs forearm angle° median / p90 (`metrics.md`) | 6.4 / 26.7 | 4.7 / 10.4 | | |

Wave mechanics (17 real wave/bye clips vs the same prompts generated): the real elbow flex while waving ranges from
12° to 134° depending on style. Ours is one of two values, about 65° (normal) or about 135° (tired/exhausted). The
real oscillation is driven by the shoulder (40–79% of the angular speed in 12 of 17 clips); by the wrist in 2. Ours
is driven by the elbow in every clip (58–83%).

### 1d. Pose diversity and coverage

| real frames vs | median° | p90° | > 15° | > 25° | > 35° |
|---|---|---|---|---|---|
| arm (gesture frames, 5177), nearest of the 17 library key poses | 25.1 | 35.0 | 87% | 51% | 10% |
| arm, library key poses + pairwise blends (what transitions pass through) | 9.8 | 17.3 | 17% | 2% | 0% |
| arm, everything the engine produced (all gen clips) | 10.5 | 18.9 | 23% | 2% | 0% |
| head vs chest, library (9) | 9.9 | 20.2 | 27% | 5% | 2% |
| spine vs hips, library (10) | 7.1 | 11.8 | 2% | 0% | 0% |
| full body, all generated frames | 10.7 | 17.4 | 19% | 3% | 1% |

Taken together, the library's span (key poses plus blends) covers real arm configurations well. Only 2% of real
gesture frames are more than 25° from it. What differs is how the time is spent: real arms are almost never at a
library key (half are more than 25° away), while ours sit within 8° of a key for 23% of gesture frames. Distinct
poses per clip are about equal (3 full-body clusters, 5–6 arm clusters).

Decision-level recurrence (193 decisions): 1 beat median (1.22 mean). 50 of 68 library poses are used. 110
whole-body combos over 236 beats. Never chosen: head `tilt_left/right`, `nod`, `shake`, `look_left`; arms
`fist_pump`, `salute`, `hand_to_ear`, `clap`, left `beckon`; legs `kneel_*`, `lunge_*`. Most of the head's
expressive vocabulary goes unused because the head is usually marked inactive (`hold`), so it stays neutral or
takes the stock `look_down`.

### 1e. Variability

| pair (mean frame-wise pose distance, time-normalised) | n | median° | range° |
|---|---|---|---|
| generated, same prompt re-run ("Waves hello") | 3 | 5.8 | 4.5–6.3 |
| generated, same prompt re-run ("Waves goodbye") | 3 | 4.5 | 4.0–4.8 |
| generated grid, same persona and action, r0 vs r1 | 35 | 4.2 | 0–30.5 |
| generated, same action label, different style prompt | 168 | 14.8 | 3.2–28.2 |
| real, same action label, different take or style | 168 | 19.3 | 6.7–35.8 |

All 6 re-runs of both wave prompts picked `neutral/upright/rest/wave/stand`. Waves have a fixed period (period CV
0.10 vs 0.19 on eval, a measurement floor) and 4 cycles vs 7. Twinning is largely fixed (L/R lag 33 ms, twin diff
0.10 vs 0.09 m), but two-handed generated arms still correlate at 0.97–0.99 vs 0.88–0.90 for real.

### 1f. Acting structure

- Scripts: 128 of 153 have 1 beat. Anticipation is "small" in 153 of 190 beats. `gaze` is "at the viewer" in 99
  and "down at the floor" in 48. `weightShift` is not "none" in 127 of 190 beats. `src/humanoid/compile.ts` never
  reads `gaze`, `weightShift` or `secondary` (grep: only `types.ts` and `direct/script.ts` mention them).
- Generated clips have anticipation keys in 56 of 77 clips, but the measured wind-up and overshoot of the dominant
  effector is 0 (median) on eval. At this amplitude (0.05–0.1 of the move) it is not visible.
- Real clips contain the business people do around an action: the hand goes to the belly before a bow (real bow,
  `out/blandness/sheets/bandai_bow_normal.png`); the caller leans in to call and then waves (`bandai_call_normal`);
  the stretcher opens the arms wide after the overhead stretch (`cmu_113_23_stretch_yawn`). Ours goes rest → one
  pose → rest.

### 1g. What the frames show (read side by side; `out/blandness/sheets/*.png`, real top, generated bottom)

- **Waves goodbye happily**: real hand is near the shoulder, elbow sharply bent, wrist broken, hips out to one side,
  knees soft, feet turned out. Ours: a straight high arm, square stance, feet parallel, locked knees.
- **Shrugs**: real shrug is a head tilt and small palm-up forearms in contrapposto. Ours: one forearm forward, the
  other sideways, square hips.
- **Bows**: real bows hinge at the hips with a hand on the belly and soft knees. Ours bend at the spine with arms
  dangling.
- **Gestures to show the way**: real involves the whole body (knee bend, weight onto one leg, chest turn, open
  palm). Ours: an arm out from a rigid trunk, then a beckon.
- **Waves goodbye sadly / walks sadly**: the real sad wave is small and upright, the hand at chest height. Ours is
  a deep slump plus look_down with the hand in front of the face, which reads more like a bow or grief than a sad
  goodbye. The same stock pose appears for every sad/tired prompt.
- **Stands still**: real looks around and stands on one leg with the other knee bent. Ours is a symmetrical
  statue with breathing.
- **Jumping jacks / jumps / chicken dance** (broad): ours is a single held pose (arms up, wide legs) with no cycle.
  A repeated two-pose action cannot be expressed: cycles exist only inside a pose, not across beats.
- Artifact: on the return to rest, a far arm swings out sideways (`bandai_wave-both-hands_normal` 4.6 s,
  `bandai_call_normal` 0.8 s). The arm path goes around the body, which reads as a flail.

### 1h. Rendering and presentation (same for real and generated)

The real mocap on the same mannequin reads as a person, so rendering is a multiplier, not the cause. Concrete
factors that still push everything toward "bland":

| factor | now | effect |
|---|---|---|
| figure/ground contrast | wood `#d9b38c` on backdrop `#e8e4dd` and floor `#dcd5ca`: luminance contrast about 1.5:1 | the silhouette (the main carrier of pose) is weak, especially at contact-sheet size |
| face | fixed dot eyes, cone nose and dash mouth on a sphere (`rig.ts`) | gaze can only be read from the nose; no eye direction, no brows; head turns under about 15° are invisible |
| hands | 3 x 10 x 7.5 cm box plus a thumb capsule; no fingers | no open palm, point, fist or cup; the wrist is the only hand cue, and it is always 0 in generated clips |
| shoulders | no clavicle/scapula joints (shoulder is fixed on the chest) | shrugs and shoulder rolls cannot be shown (the VLM flagged "little visible shoulder elevation" on both shrug variants); retargeted mocap loses them too |
| camera | fixed 3/4 at −35°, elevation 0.12, distance fits the whole clip, so the figure is about 55% of the frame height; walks shown in place on sheets | the action is small in frame, there are no reaction or close-up angles, and there is no motion parallax |
| floor | plain beige plane, faint grid, blob plus soft key shadow | fine; contact shadows exist (not a cause) |

## 2. Causes ranked by expected visual impact per effort

| # | cause | evidence | impact | effort |
|---|---|---|---|---|
| 1 | **No stance and no weight: dead pelvis, legs and feet** (no contrapposto, parallel feet, locked knees, no weight shift into gestures, no foot adjustments) | pelvis 0.20x, hip 0.08x, knee 0x, toe-out 0 vs 10°, stagger 0 vs 4.9 cm, foot adjusts 0 vs 4; P1 alive 7–1 | high: every frame of every standing clip | low–medium |
| 2 | **Inert gaze and head**: no gaze shifts, no head lead, little head roll; script `gaze`/`weightShift` ignored | 0 vs 0.29 shifts/s; head roll 1.9 vs 5.0°; P2 (adds gaze and weight shift) 10–1 alive, 8–3 natural, 9–1 overall | high: the face is what people watch | low (fields already written by the LLM) |
| 3 | **One moment per clip** (no prepare / look → act → react / settle; uniform holds) | 84% of scripts 1 beat; 1 vs 2 segments; hold CV 0.17 vs 0.44; M2 vs P2 4–0 alive, 3–1 overall | high on "acting" and readability | medium (writer prompt, director, beat budget) |
| 4 | **Mannequin arms and hands**: straight hanging elbows, wrists always 0, no hand shapes, elbow-wiper waves at 2 fixed heights | wrist active 0 vs 28%, hanging elbow 10 vs 22.5°, wave driver elbow vs shoulder | medium–high (hands read at every size) | low for wrist/elbow defaults; medium for wave rework; high for finger rig |
| 5 | **Emotion as a stock pose; identical re-runs** | 15 of 18 sad/tired prompts get look_down+slump, head pitch 2.1x real; re-runs 4.5–6° apart vs 19° | medium (sameness across a session) | low–medium |
| 6 | **Parked on library keys** (poses snap to 17 arm keys, 9 head keys) | 23% vs 0% of gesture frames within 8° of a key; real arms median 25° from the nearest key | medium | medium–high |
| 7 | **Presentation**: low contrast, featureless face, mitten hands, small fixed framing, no clavicle | 1.5:1 contrast; real mocap looks alive on the same renderer | medium as a multiplier | low (contrast, framing, pupils); high (fingers, clavicle) |
| 8 | Cross-beat cycles missing (jumping jacks, chicken dance, punches = one held pose) | broad sheets | low overall, high for those prompts | medium |
| 9 | Return-to-rest arm flail (an arm sweeps out sideways on the way down) | 2 of 16 sheets | low–medium (looks wrong when it happens) | low |

Not causes (already at real level for gestures): arm joint amplitude (shoulder 37 vs 36°, elbow 28 vs 29°), velocity
texture (wrist speed peaks per second 1.94 vs 1.94), distinct poses per clip (3 vs 3), lockstep onsets (68 vs 58 ms,
history.md), contact shadows and lighting setup.

## 3. Implementation plan for the next pass

The principle: the decision model picks discrete intent (which leg, where to look, which hand shape, how many
moments). System 0 turns it into continuous, real-calibrated motion, varied per run. Every new layer is off without
its decision fields, so the golden hashes in `tests/humanoid/personality-golden.json` stay byte-identical, as in the
personality pass.

### Step 1: Stance and weight layer (System 0, new `src/humanoid/stance.ts`, applied in `sampleClip` beside idle)

- A clip-level stance: `square | relaxed | hip_out_left | hip_out_right | wide`. Relaxed or hip-out: free knee
  10–15°, weight knee 3–5°, pelvis roll 3° (weight hip up), hips 2–3 cm over the weight foot, toe-out 8–12° per foot
  with 5–10° L/R difference, free foot 3–5 cm forward. Calibrate on `stance.md`: knee \|L−R\| ~4–5°, offset ~2 cm,
  toe-out ~10°, stagger 3–5 cm.
- Feet stay planted. Reuse idle's leg re-aim (each planted leg re-aimed from the hip at its unshifted ankle) instead
  of the prototype's joint offsets. Gait start and end take on the stance (the gait already ends in a stance).
- Weight shifts are events. For each beat, honour the script's `weightShift` ("onto the left foot", "forward over
  both feet") as a hips translation plus a stance switch during the beat's move, with the hips leading
  (`overlapChain('hips')`). Add 1 foot re-plant (a 3–6 cm shuffle step via `gait.ts`) per about 4 s of long hold,
  and idle weight-shift amplitude x2 when the stance is relaxed.
- Decisions: 1 clip question `stance`, plus 1 per-beat question `weight` (none / left / right / forward / back),
  written into the same Decisions request as the personality knobs. Map ordinal probabilities to expectations as
  personality does.
- Guardrails: Tier 1 `foot_sliding` and `balance` must still pass, with 0 hard fails on the 372-clip audit.

### Step 2: Gaze system (System 0 `src/humanoid/gaze.ts`, plus a director question)

- Per beat, a gaze target: `viewer | active_hand | action_direction | down | away_left | away_right | up | object`,
  from the script's `gaze` text. The director asks it as a per-beat choice; the writer's free text is the context.
- Head and neck (and 20% chest) aim at the target. Head moves are fast (150–250 ms, a saccade-like
  minimum-jerk), start 100–200 ms before the beat's arm move (gaze leads), then hold. A glance-away-and-back in
  holds over about 1.8 s. Head-roll bias 3–5° per character (seeded, side from personality).
- The head part pose stays as an attitude layer (tilt, nod, shake) added on top. `look_*` picks become gaze targets.
- Rendering: add pupils/irises on the eye spheres that aim up to ±15° toward the same target. This is cheap, and
  head turns under 15° become readable.
- Calibrate: gaze shifts 0.2–0.5/s; head deg/s during arm moves 20–30; head pitch range 10–15° unless the gaze is
  "down".

### Step 3: Multi-moment acting structure (System 2 and System 1)

- Writer (`direct/script.ts`): for single-action prompts, require 2–4 beats following "look / prepare → action →
  reaction / settle" with varied hold lengths. The system prompt already describes this, but 84% of outputs ignore
  it. Make it a schema-level minimum (beats ≥ 2 unless the prompt is a pure idle) and give a short worked example
  for a single gesture ("waves goodbye": glance and lean in → wave → hand to the chest with a tilt). Prompts like
  "stands still" are exempt; the probe shows the extra business hurts them.
- Director: repair a 1-beat script by asking for a `reaction` beat choice (none / settle_hand_to_chest / head_tilt
  / look_away / weight_shift / nod) instead of re-writing.
- Engine: let a beat repeat a pose pair (`repeat: n` across 2 beats) so jumping jacks, punches and claps cycle
  across beats, not only inside a pose.
- Hold lengths: draw from the timing study (p25–p75 330–1130 ms), jittered per beat. Target hold CV ≥ 0.35.

### Step 4: Arms and hands (System 0 plus library)

- Library rest: hanging elbow 20–25°, wrist flexed about 10° and deviated about 8°. Gesture poses carry a natural
  wrist break (a quick win; it changes golden hashes, so put it behind the personality profile or re-baseline).
- Wave rework: parameterise the wave by height (chest / shoulder / head / overhead), elbow flex (20–130°) and driver
  (shoulder sweep / forearm wiper / wrist flap), with ±10–15% period and amplitude jitter per cycle and a decaying
  last cycle. Add a `wave_style` decision. Target the real spread in `stance.md`.
- Follow-through: the wrist lags the elbow by 60–100 ms with a 5–10° overshoot after every arm move. The overlap
  chain exists; give the wrist a damped-spring tail.
- Hand shapes (bigger bet): finger meshes in `rig.ts` (4 two-segment mitten fingers and a thumb) with 5 shapes
  (relaxed, open/flat, point, fist, cup) chosen per arm by a decision (default from the pose: point_forward → point,
  fist_pump → fist, cover_face/call → cup, shrug/beckon → open). Shapes are render-only, so physics is unaffected.
- Fix the return-to-rest flail: limit the lateral excursion of the rest-return path (`clearArmPaths`) when the arm
  starts in front of the body.

### Step 5: Emotion through dynamics, and per-run variation

- Cap the stock emotional posture. For sad/tired/old, let the decision model pick intensity (`subtle | clear |
  strong`) and map it to slump 5–20° and head pitch 8–25°, moving the rest of the emotion into tempo, gesture size
  and wave height (already personality knobs). Target head pitch range 10–15° for non-bow prompts.
- Per-run variation: sample non-critical knobs and poses from the Decisions probabilities (temperature ~0.7, a
  per-run seed) instead of taking the argmax, and seed stance side, gaze timing and cycle jitter per run. Target
  same-prompt re-run distance ≥ 10° (now 4–6°; real takes 19°) with no drop in prompt adherence (Tier 2).

### Step 6: Presentation quick wins (render page; same settings for real and generated in every comparison)

- Contrast: a cooler or darker backdrop (for example `#cfd6dc` or a soft vignette) or a more saturated wood, giving
  at least 3:1 figure/ground luminance. Add ambient occlusion or a darker joint colour so limbs separate.
- Framing: fit the figure to about 75–80% of the frame height. Add a gentle tracking camera for walks (instead of
  in-place or a fogged long shot) and an optional slow 5–10° orbit in play mode, never in the judge sheets.
- Pupils (Step 2) and hand shapes (Step 4) are the presentation items with the most impact per effort.
- Bigger bet: clavicle joints (`l_clavicle` / `r_clavicle` under the chest) for shrugs and shoulder rolls. This
  needs retarget support so the real mocap gets them too.

### Bigger bet: real-motion texture

Arm configurations are covered (2% of real gesture frames are more than 25° from library blends), but real arms are
rarely at a key. A mocap-derived pose bank (`realism/posepool.ts`) could snap each beat's target to its nearest real
pose within 10–15°, or short real gesture segments could be retrieved (motion matching over the 77 clips) as
"variants" of a library pose. This is the largest realism gain and the largest scope; do it after steps 1–5.

## 4. How to measure success

Run all of these against the current pipeline (`decisions-rootmotion.json` on eval20 and
`out/blandness/decisions-broad.json` on the broad 57), offline where possible:

1. **Pairwise VLM preference vs current** (primary): `out/blandness/scripts/probe-lively.ts --judge` is the
   template. Both orders; an inconsistent verdict counts as a tie. Questions: alive, natural, overall, plus acting
   for multi-beat. Targets: alive ≥ 60% of decisive verdicts on eval20 and broad57; natural not worse (losses ≤
   wins); overall ≥ the P2 prototype (9–1). Render with identical settings. The judge sees stills only, so use dense
   4x4 sheets or 2 strips for timing-heavy prompts.
2. **Gap metrics** (`out/blandness/scripts/analyze.ts` and `stance.ts`). Each should land in 0.5–1.5x real:
   pelvis amp, hip amp, knee amp, knee \|L−R\|, toe-out, stagger, foot adjustments, head roll, gaze shifts/s, head
   deg/s during arm moves, wrist frames > 15°, hanging elbow, movement segments per clip, hold CV, beats per prompt
   (target median ≥ 2 for gesture prompts), wave elbow-flex spread and driver share, same-prompt re-run distance
   (≥ 10°).
3. **Realism must not regress**: `npx tsx scripts/quality-scorecard.ts --label <name>` headline ≥ 0.549
   (rootmotion), pose mean ≤ 8.5°, Tier 1 hard fails 0 (and the 372-clip audit), seed-averaged
   `scripts/scorecard-seeds.ts`, and a realism-judge logit no lower than the personality pass (−0.179).
4. **Distinctness must not regress**: the persona grid's VLM match rate (0.68) and style-feature distances
   (`scripts/personality-eval.ts distinct|match`). The new layers vary per character, so it should rise.
5. **Prompt adherence**: Tier 2 `matches_prompt` and beat adherence on eval20 not lower (0.67). Watch "stands
   still" and other idle prompts, which must not grow business.

## 5. Quick wins vs bigger bets

| quick wins (≤ 1 day each, low risk) | expected |
|---|---|
| contrapposto stance layer with leg re-aim (step 1, static part) | P1-like: alive 7–1 |
| gaze leads arm moves + glances + head roll (step 2, engine part) | with the above, P2-like: alive 10–1, natural 8–3, overall 9–1 |
| honour script `weightShift` and `gaze` (fields already produced, unused) | no new LLM cost |
| relaxed hanging elbow and wrist break defaults | wrist-active 0 → about 25% of frames |
| idle weight shift x2 under the relaxed stance; occasional foot re-plant | foot adjustments 0 → 2–4 per clip |
| render contrast ≥ 3:1, framing 75–80%, pupils | readability multiplier for everything above |
| return-to-rest flail fix | removes a visible artifact |

| bigger bets | why |
|---|---|
| multi-moment writer/director (step 3) | the acting gap; probe: alive 4–0 and acting 3–0 over P2 (n = 5, hand-authored) |
| wave rework and per-cycle jitter (step 4) | the most common prompt family; 2-state elbow-wiper today |
| emotion via dynamics + per-run sampling (step 5) | breaks "every sad clip is the same slump"; re-runs stop being clones |
| finger rig + hand-shape decisions | hands are the second face |
| clavicle joints (rig + retarget) | shrugs and shoulder rolls become possible |
| mocap pose bank / gesture-segment retrieval | real-motion texture; closes the "parked on keys" gap |

## Artefacts

- Scripts: `out/blandness/scripts/` (`record-broad.ts`, `analyze.ts`, `stance.ts`, `sheets.ts`, `lively-lib.ts`,
  `probe-lively.ts`, `probe-moments.ts`).
- Metrics: `out/blandness/metrics.md|json` and `out/blandness/stance.md|json`.
- Broad decisions: `out/blandness/decisions-broad.json` (63 entries, $0.48).
- Real vs generated sheets (7 frames each, real on top): `out/blandness/sheets/<id>.png` for 16 prompts, plus large
  single frames `big-bandai_bye_happy.png` and `big-cmu_113_16_shrug.png`.
- Prototype strips (current / P1 / P2): `out/blandness/probe/strips/<id>.png`; VLM verdicts in
  `out/blandness/probe/pairwise.md`.
- Multi-moment probe (real / current / P2 / M2): `out/blandness/probe-moments/strip-<id>.png`; verdicts in
  `out/blandness/probe-moments/pairwise.md`.
