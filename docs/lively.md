# Liveliness pass (improvement 7)

Goal: clips that read as a person standing and acting, not a mannequin moving between key poses. The pass
builds the fixes ranked in `docs/blandness-diagnosis.md` into the engine:

- stance and weight
- gaze
- relaxed arms and a parametric wave
- an emotion cap
- per-run variation
- the stage (contrast and framing)

The decision model makes every choice.

## Code

**System 1:** `src/humanoid/direct/lively-decide.ts` holds the questions, the mapping, seeded sampling, the rules fallback and `reseedLively`. The questions are wired into `decisions.ts` (same single request), `router.ts` and `script-decide.ts` (repair keeps the seed).

**System 0, compile time:** `src/humanoid/lively/spec.ts` builds the schedule: stance gate, weight events, re-plants, gaze segments, glances, tilt and per-run carriage. `src/humanoid/lively/pose.ts` holds the emotion cap and per-run pose variation. `src/humanoid/lively/wave.ts` holds the parametric wave. `compile.ts` hooks them into the beat loop.

**System 0, sample time:** `src/humanoid/lively/layer.ts` applies them in this order:
1. arm relax and wrist follow-through
2. stance with two-bone leg IK
3. gaze (head, neck and eyes)

`sample.ts` calls it after the personality style events and before the idle layer, and returns `sample.eyes`.

**Stage:** `src/humanoid/stage.ts` holds the shared palette and the clip-bounds framing, used by `src/app/render.ts` (the judge's renderer) and `src/app/humanoid/viewport.ts` (the dashboard). `rig.ts` has eyeballs with pupils (`applyPose(rig, joints, root, eyes?)`).

**Dashboard:** `main.ts` adds a lively chip row: stance, head tilt, emotion, wave (🎲 marks sampled picks), the per-beat gaze and weight, and the seed. `api.ts` and `server/humanoid.ts` accept an optional `seed` in the run request. When it is absent, every run draws a fresh one.

**Tests:** `tests/humanoid/lively.test.ts`.

**Off switch:** every layer is off when `decision.lively` is absent, and `compileClipDetailed(d, { noLively: true })` also turns it off. A beat's gaze and weight alone change nothing. Old decisions and the golden tests are byte-identical. `HumanoidDecisionsProvider({ lively: false })` drops the questions.

## Decision questions (System 1)

All questions go in the same Decisions request as the script, personality and pose questions:

| question | options | how it is used |
|---|---|---|
| `l__stance` | square / hip_out_left / hip_out_right / staggered / wide | **sampled**. The hip-out side is a seeded coin flip: the model put 80-90% on "left" whenever it chose hip-out. |
| `l__head_tilt` | level / slight / marked | **sampled**: head roll 2.6 / 4.6 / 7 deg, side seeded |
| `l__intensity` | subtle / clear / strong | argmax. Caps the stock slump / look_down at 45/80/100% of the library pose (no cap when the user named a character). |
| `l__wave_height` | chest / shoulder / head / overhead | **sampled** at temperature 0.5. Only asked when a beat waves. |
| `l__wave_style` | shoulder / elbow / wrist (driver) | **sampled**, only when waving |
| `l__wave_elbow` | open / bent / sharp | **sampled**, only when waving |
| `b{i}__gaze` | viewer / active_hand / action_direction / down / away_left / away_right / up | argmax. The instruction quotes the script's gaze note. |
| `b{i}__weight` | none / left / right / forward / back | argmax. The instruction quotes the script's weightShift note. |

"Sampled" means a temperature-0.7 draw from the returned distribution with the run's seed. Semantic picks (gaze, weight, intensity) stay at the most probable option.

**Cost:** on average 6.3 extra questions and about 1.4k input tokens per clip, which is about $0.00014 per run at gpt-6-luna's $0.1/MTok. An end-to-end 3-beat run with everything in one request cost 18.9k tokens, $0.0019.

## What System 0 does

**Stance.** It plants the feet with toe-out and stagger: the hip-out free foot sits 4.5 cm forward and turned out 14 deg against 5 deg on the weight foot, and the feet are never mirror images.

- The pelvis shifts over the weight foot by 2.6 cm × w.
- The pelvis rolls 1.8 deg (weight hip up) and yaws 4 deg; the spine counters.
- Two-bone IK keeps the ankles on their planted targets.
- The weight knee stays soft at 5 deg; the free knee follows from the IK.
- The stance is gated:
  - on only while the legs stand
  - faded inside walks
  - faded during deep knee bends, lifts and side bends

**Weight.** Each beat's weight shift starts 60-120 ms before the beat, so the hips lead. In standing holds of 2.2 s or more there are re-plants: the weight moves fully onto one foot, then the other foot steps (4.5 cm lift) to a new placement. The idle layer's weight shift runs at ×2.

**Gaze.** The gaze leads each beat by 100-200 ms, with a fast saccade of 180-330 ms.

- **Yaw:** steered at weight 0.85.
- **Pitch:** steered at only 0.4 unless the target is down or up. A down or up gaze only pushes further that way, so a shy, proud or tired head keeps its carriage.
- **Eyes:** they move first and finish ×0.3 faster, limited to ±18/±15 deg.
- **Glances:** in long holds the eyes look away and the head follows 40% of the way. There are no glances in hand-watching beats or "still" beats.

**Arms.**
- Hanging elbows bend +12 deg.
- The upper arm hangs slightly back and out.
- A wrist break is added.
- Wrist follow-through is a damped spring (3.4 Hz, ζ 0.32) on the forearm's angular velocity.

**Wave.** The parametric wave is set by height, elbow angle and driver, each with its own period (wrist 360, elbow 440, shoulder 560 ms). Per-cycle period varies ±8% and amplitude ±7%, and the last cycle is smaller. A two-handed wave trails on the second arm. The arm path is forward first, which fixes the sideways swing on the return.

**Per run.** Everything above that is jittered comes from the seed:
- stance magnitudes
- weight and glance timing
- a run tempo of ±12%
- a 0-250 ms pre-roll
- holds varied by ±30%
- a carriage offset for the arms, trunk lean and head set
- pose variation of ±9-10 deg on the moving parts; mirrored on two-handed gestures, ×0.25 on contact poses

**Still beats.** A beat whose action says still, motionless or frozen gets no glances, no re-plants and no weight events. Only the quiet idle remains.

## Stage (presentation; the judge's sheets are re-baselined)

- **Backdrop:** slate `#434d58` with floor `#4a5460`.
- **Contrast:** measured on rendered pixels (`out/lively/scripts/contrast.ts`, 20 eval clips × 4 frames), figure vs backdrop is at least 3.06:1, median 3.67:1. The old warm-grey backdrop gave about 1.8:1 against the same lit figure.
- **Framing:** the camera frames the clip's sampled bounding height, raised arms included. Standing figures fill a median 79% of the frame height (73-80% across frames).
  - Walks fill only 43-47%, because the fixed camera keeps the whole path in view.
  - The dashboard uses the same palette and fill rule. Its viewport height depends on the page layout.
- **Re-baselining:** every judge sheet (scorecard, Tier 2/3, persona match) now renders on the new stage. The HEAD baseline below was re-measured on the same stage (`rootmotion-stage`).

## Results (eval20 + 57 broad prompts; same scripts and pose picks, the lively side adds only the new answers)

**VLM pairwise.** Both orders; an order-inconsistent verdict counts as a tie (`out/lively/pairwise.md`).

| set | alive (HEAD / lively / tie) | natural | overall |
|---|---|---|---|
| eval20 | 2 / 7 / 11 (78%) | 1 / 5 / 14 (83%) | 1 / 5 / 14 (83%) |
| broad57 | 12 / 25 / 20 (68%) | 11 / 23 / 23 (68%) | 11 / 23 / 23 (68%) |
| all 77 | 14 / 32 / 31 (70%) | 12 / 28 / 37 (70%) | 12 / 28 / 37 (70%) |

**Gap metrics.** In-place gestures, lively against real; `out/lively/metrics.md` and `out/lively/stance.md`.

Inside the 0.5-1.5× band:

| metric | lively/real |
|---|---|
| knee \|L-R\| | 1.28 |
| hips over feet | 1.28 |
| toe-out | 0.83 |
| toe-out \|L-R\| | 0.79 |
| stagger | 1.39 |
| mirror asymmetry | 0.81 |
| head roll | 0.71 |
| hanging elbow | 1.22 (27.5 vs 22.5 deg) |
| pelvis roll p95 | 0.89 |
| pelvis lateral speed while gesturing | 0.96 |
| wrist frames > 15 deg | 1.05 |
| foot adjustments | 0.50 |

Still outside the band:

| metric | lively/real | why |
|---|---|---|
| amp pelvis | 0.41 | |
| amp hip | 0.15 | |
| amp knee | 0 | real people keep changing the stance; ours holds it, apart from re-plants |
| hips lateral travel | 1.65 | |
| gaze shifts per clip | 2.0 vs 1.0 | |
| head pitch range | 1.82 | from the stock poses |
| wave cycles | 0.43 | the script's cycle count |
| wave amplitude CV | 2.3 | the cycle ramp envelope |

**Re-run distance.** Same answers, new seeds: median 5.9 deg (HEAD 0). Real re-runs with new scripts plus new seeds: wave 6.5, bye 6.3, against HEAD's 5.8 / 4.5. The ≥10 deg target was missed. Doubling every variation source only reached 8.0 deg and looked unnatural. Real takes differ in content, not in noise.

**Regressions.** Measured with the HEAD decisions on the same stage.

| check | HEAD (`rootmotion-stage`) | lively |
|---|---|---|
| scorecard headline | 0.549 | 0.554 (2 more seeds: 0.562, 0.558) |
| seed-averaged headline (6 idle seeds) | 0.550 ± 0.005 | 0.558 ± 0.002 |
| Tier 1 hard fails | 0 | 0 |
| Tier 1 soft checks, eval20 | foot_sliding 3, balance 1, timing 1 | identical |
| Tier 1 soft checks, broad | smoothness 7, balance 4 | smoothness 6, balance 4 |
| Tier 2 matches_prompt | 0.62 | 0.68 / 0.71 / 0.63 (3 seeds) |
| Tier 2 beat adherence | 0.77 | 0.85 / 0.83 / 0.81 |
| realism judge (model A), eval20 | 0.565 | 0.565 / 0.580 / 0.520 |
| realism judge (model A), broad | 0.486 | 0.484 |
| persona match (VLM, chance 0.17) | 0.67 / 0.58 / 0.50 / 0.50, mean 0.56 | final engine 0.47 / 0.58 / 0.53, mean 0.53 |

- **Tier 1 soft checks, persona grid:** 3 new balance fails and 2 new small foot slides (5-6 cm) on exaggerated stretch side-bends.
- **Persona match:** the same clips scored anywhere from 0.50 to 0.67 across runs. The 0.68 target sits inside that noise, and neither side reliably reaches it now.
- **"Stands still":** quiet idle only. No glances, re-plants or weight events; pose distance between seeds is about 4-5 deg (stance and carriage).

## Re-measuring

```
npx tsx out/lively/scripts/record.ts <decisions.json> <out.json>            # add the lively answers (paid, ~$0.0002/clip)
npx tsx out/lively/scripts/tier1.ts <head.json> <lively.json>
LIVELY=1 npx tsx out/blandness/scripts/analyze.ts                           # -> out/lively/metrics.md
LIVELY=1 npx tsx out/blandness/scripts/stance.ts                            # -> out/lively/stance.md
npx tsx out/lively/scripts/rerun.ts                                         # re-run distance over seeds
npx tsx out/lively/scripts/pairwise.ts                                      # VLM pairwise (paid)
npx tsx out/lively/scripts/contrast.ts                                      # stage contrast / fill on rendered pixels
npx tsx scripts/quality-scorecard.ts --label lively --decisions data/quality/decisions-lively.json --tier2 --yes
GRID_FILE=out/lively/decisions-grid-lively.json MATCH_TAG=x npx tsx scripts/personality-eval.ts match --yes
```

## Follow-ups

- **Persona match:** it needs repeated runs to be readable. Run it 3 or more times per variant and average, or fix the VLM sampling.
- **Re-run distance:** content-level variation is what moves it. Examples: sample a second, alternative pose pick for non-semantic parts; vary the number of beats or cycles; vary the gesture hand when the script does not name one.
- **Stance changes:** re-plants are the only change of stance, so pelvis, hip and knee amplitudes stay at 0.15-0.4× real. Slow stance drift between beats (shifting weight over 1-3 s) is the next lever.
- **Wave cycles:** they follow the script's cycle count (usually 3, while real waves have about 7). Ask for or default to more cycles on lively waves.
- **Walk framing:** walks fill less than 50% of the render frame. A following camera on the render page would fix that, at the cost of the judge seeing travel against the grid.
