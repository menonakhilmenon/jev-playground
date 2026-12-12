# Personality pass (improvement 5)

Goal: generated clips read as a specific character with attitude (appeal, exaggeration, mannerisms) while staying
physically plausible, with the decision model (OpenAI Decisions API) making the style choices.

Code: `src/humanoid/personality/` (profile.ts knobs -> numbers, apply.ts compile-time styling, events.ts sample-time
events, features.ts style metrics), `src/humanoid/direct/personality-decide.ts` (System 1 questions/mapping),
`src/humanoid/compile.ts` / `sample.ts` / `idle.ts` (hooks), dashboard `src/app/humanoid/*`. Tests:
`tests/humanoid/personality.test.ts`. Evaluation: `scripts/personality-diagnose.ts`, `scripts/personality-eval.ts`,
`scripts/scorecard-seeds.ts`.

## Diagnosis (why it looked bland)

`npx tsx scripts/personality-diagnose.ts data/quality/decisions-script.json` (eval20, `script-easing` decisions vs the
real mocap; style features from `src/humanoid/personality/features.ts`):

| symptom | generated (script-easing) | real mocap |
|---|---|---|
| every character starts from the same rest pose, same posture | posture/rest identical for all 20 prompts | varies per performer/style |
| twinning: beats with both arms posed use the identical mirrored pose | 8 of 8 | – |
| L/R wrist difference when both arms are up (m) | 0.15 | 0.25 |
| neck tilt, mean abs (deg) / spread across prompts | 2.4 / 0.7 | 8.8 / 8.1 |
| wrist path bow (max deviation / chord) | 0.22 | 0.51 |
| overshoot easing chosen | 0 of 23 beats (22 ease_in_out) | – |
| wave: wrist above shoulder (m), 6 wave prompts | 0.33-0.35 for every wave (normal, happy, tired alike) | -0.10..+0.48, depends on style |
| mean speed head+wrists (m/s) | 0.29 | 0.42 |

Contact sheets (`out/quality/script-easing/*.png`) agree: the wave is always the same high, wide wave; the bow and the
walk are the same stiff upright mannequin whatever the prompt's mood; the walk holds frozen swing poses on the arms.

## Design

### System 2: cast a character
The script writer now fills `character.archetype` (short noun phrase with attitude) and 2-4 `adjectives`. A user
personality (dashboard text box or preset chip, server field `personality`) is passed to the writer ("Personality (from
the user): ...") and kept on the plan as `userPersonality`. Without a cue the writer casts an ordinary adult with a
mild, specific attitude. Old scripts (no archetype) normalise exactly as before.

### System 1: the Decisions API decides the style
In the same single sequence request (no extra call): 9 knob choices + 1 flourish choice per beat. Each knob has a fixed
option order (`PERSONALITY_KNOBS`, ordinal knobs low -> high) and option descriptions with example characters:

| knob | options | System 0 mapping (probability-weighted) |
|---|---|---|
| energy | low / medium / high | idle strength x0.9 / 1 / 1.12; mannerism rate; anticipation scale |
| exaggeration | subtle / natural / broad | head/spine delta from rest x0.85 / 1 / 1.15; anticipation; wrist-break size |
| tempo | slower / neutral / quicker | move (and non-script hold) time x1.08 / 1 / 0.92 (still clamped to the timing-study ranges) |
| posture | neutral / slumped / hunched / proud / loose | Euler offsets layered under every pose, rest included (blended by probability) |
| symmetry | twinned / asymmetric | in two-handed beats the secondary arm does a 15 % smaller version and trails by 80 ms; head-cock bias |
| arcs | straight / arced | per key segment a shoulder offset x sin(pi x eased progress) that bows the wrist path; neck dip on big head turns |
| settle | soft / crisp / springy | overshoot 0 / 3 % / 8 % of the move on plain moves, then settle (move time stretched to keep peak speed real) |
| gesture_size | small / medium / large | arm delta from rest x0.85 / 1 / 1.08; wave height: hand at the shoulder / a little above / today's high wave |
| mannerism | none / fidget / head_tilt / weight_shift / hand_on_hip / shrug | idle events in hold windows (top pick if p >= 0.3, runner-up if close) |
| b{i}__flourish | none / head_tilt / shrug / hand_flick / bounce / lean_in | event at the beat's arrival, amplitude = its probability (skipped below 0.35) |

System 0 never takes the argmax of an ordinal knob: the applied value is the expectation over the option values, so a
55/45 "natural vs broad" lands in between.

### System 0: deterministic, clamped styling
- Pose (apply.ts `stylePose`): wave variant by size -> amplitude scaling from rest (slerp, legs never scaled) ->
  asymmetry -> per-character variation (seeded: wrist breaks and softened elbows on gesture arms, head-cock bias) ->
  posture offsets; every joint clamped to JOINT_LIMITS; `guardArms` falls back to the unstyled arm if it would intrude
  into the torso/head.
- Timing: tempo multiplier, overshoot/settle and script-driven anticipation magnitudes (plain moves only, never steps,
  hops, jumps or level changes), arcs, secondary-arm lag (the existing lag guard backs it off if an arm would clip).
- Walk: while the legs march, rest/swing arm poses become a counter-swing cycle in phase with the march (size x energy).
- Idle: energy scales the idle layer; a weight-shift habit or loose posture scales the idle weight shift.
- Events (events.ts, applied at sampling time): small additive offsets with smooth envelopes and per-joint onset delays
  (initiator first, like the overlap chain), re-grounded after; arm events only play on an arm near rest.
- Off by default: no `SequenceDecision.personality` = no code path runs; golden hashes of all 40 recorded decisions
  (clip JSON + samples) are byte-identical (`tests/humanoid/personality-golden.json`).

## Measurement (eval20 unless noted; out/personality/*, out/quality/*)

Seed-averaged scorecard (8 idle seeds, common random numbers: `scripts/scorecard-seeds.ts`): script-easing 0.5464,
personality profile stripped 0.5458, personality 0.5447 (after tuning; 0.5409 before: posture/idle-energy/overshoot
stretch were the costs, found by per-layer ablation with `--layers-off`), rewrite (writer casts archetypes) 0.5458.
Single-seed history rows: personality 0.545, personality-rewrite 0.546 (script-easing 0.549).
Tier 1: 0 hard-fail clips of 372 (rules + recorded + all personality decisions incl. the 70-clip persona grid).
Realism judge (mean logit over 8 seeds): script-easing -0.232, personality -0.179, rewrite -0.007.
Tier 3 (gpt-5.5, mean of 5 rubric scores): script-easing 3.26, personality 3.26, stripped 3.23, rewrite 3.28.
Distinctness (70-clip grid, 5 actions x 7 characters x 2 runs): style-feature distance between characters 1.2-3.1 vs
0.5-1.6 between re-runs of the same character; VLM matching clip -> character 41/60 = 0.68 (chance 0.17); bow is weakest.
Pairwise (gpt-5.5, both orders, eval20, before the gesture-size default fix): the judge preferred script-easing on
"personality" 11-3 (6 ties) because on unmarked prompts the decision model picked small/low/slower and shrank the
gestures. Fix: medium gesture = full raised wave, small shrinks arms x0.92 (was 0.85), option descriptions mark the
ordinary option as the default -> decisions-personality-v2.json (pairwise not re-run).
Cost: +10 questions per 1-beat prompt (13 -> 23) in the same Decisions request, ~+$0.001/prompt; grid prompts with the
writer cost $0.0064 mean, p50 3.2 s end to end (writer 2.7 s, director 0.54 s).
