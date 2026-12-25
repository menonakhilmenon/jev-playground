# Judges: meta-benchmark, motion-aware judges, combined default (improvement #10)

Before this work no judge had been tested against cases where the right answer is known. Several conclusions in
earlier docs ("poses beat real mocap 15-2", "lively wins 28-12") came from the sheet VLM pairwise judge. On the
benchmark below, that judge picks our generated clip over real mocap 63-65% of the time. This doc covers:

- the benchmark;
- the new judges;
- the default reward judge it led to;
- the past decisions, re-judged.

Reproduce:

```
npx tsx scripts/judge-bench.ts build                      # data/judgebench/{bench.json, clips.json.gz, decisions.json.gz}
npx tsx scripts/judge-bench.ts render                     # out/judgebench/img: contact sheet, evidence board (rendered + stick)
npx tsx scripts/judge-bench.ts run tier1,realism1,realism2,scorecard           # free judges
npx tsx scripts/judge-bench.ts run tier2,tier3,moveref,vdec,vdec_stick,sheetpair,vpair,vpair_astra --yes   # paid (~$60 total)
npx tsx scripts/judge-bench.ts report                     # data/judgebench/report.{md,json}
npx tsx scripts/judge-bench.ts history-build && ... render --set history && ... run <judges> --set history --yes
npx tsx scripts/judge-bench.ts history-report             # data/judgebench/history-report.{md,json}
```

Caches live in `out/judgebench/cache/<judge>.json`. Each entry is keyed by clip and content hash, plus the prompt
when a clip is judged against a prompt other than its own.

## 1. The benchmark: 288 known-answer pairs over 346 clips

Every clip is baked to 30 fps linear keys (`judge/degrade.ts bakeClip`), so real and generated clips go through
the same sampler and renderer. Pair order (A/B) is a stable coin flip per pair. No label, title or id reaches the
judge.

| cat | what | n | known answer |
|---|---|---|---|
| (a) | real mocap vs our generated clip, same prompt (eval20 20 + broad 30; generated from the recorded decisions) | 50 | real is more natural |
| (b) | real vs a degraded copy of itself: frozen, lockstep, jitter, foot sliding, slowed x2, sped x2, posed-only keyframes (7 kinds x 14 non-catalog CMU takes = 98); mirrored and wrong-limb (arm swap) on a handed prompt (7 + 7) | 112 | the original |
| (c) | our clip vs a broken copy: frozen holds, teleporting root, wrong pose (one active beat swapped), wrong hand (mirrored, handed prompts), missing beat | 77 | ours |
| (d) | gangnam: the versions the user rejected ("nothing like the original") vs the anchored / anchored + self-corrected / re-anchored versions | 7 | anchored |
| (e) | prompt match: the clip made for the prompt vs a clip made for another prompt (generated 30, real 12) | 42 | the matching clip |

Each pair has an axis: natural (188 pairs) or prompt (100 pairs). Scoring is right = 1, tie = 0.5, wrong = 0, so
chance is 0.50. "Macro" is the mean over the five categories.

## 2. The new judges

- **Evidence board** (`videojudge/evidence.ts`). One 1200-px image that makes motion visible in a still:
  - 12 front frames and 6 side frames;
  - motion trails for the wrists, ankles and head, front and side, with a dot every 100 ms and start/end marks;
  - body-frame speed curves plus root travel.

  It comes in two versions: rendered (needs the Playwright capturer) or browser-free stick figures (~0.3 s). Neither
  version carries beat labels.
- **Video Decisions judge** (`videojudge/judge.ts videoAbsolute`). One Decisions API call (~$0.0004) on the board.
  - It asks 1-5 score questions: natural, weight, overlap, ease, timing, foot contact, alive, prompt.
  - It also asks two predicates: "is this mocap" and "matches the request".
  - Output: motion 0..1 and intent 0..1.
- **Video pairwise judge** (`videoPairOnce` and `combineOrders`). Two boards are compared on motion-quality
  questions and natural / matches_prompt / overall.
  - It runs in both orders. If the two orders disagree, the result is a tie.
  - It runs on the Responses API with gpt-5.5 or gpt-6.3-astra (astra: ~5.5 s and ~$0.032 per order).
- **Realism model v2** (`realism/v2.ts`, `scripts/realism-v2-train.ts`).
  - Training data: 171 takes plus every generated version, with the blandness features added.
  - Validation: group CV by performer (real) and by prompt (generated). CV AUC is 0.959, against 0.958 with the v1
    features only.
  - Out-of-fold scoring by group key is used on the benchmark.
- **Combined judge** (`judge/combined.ts`). The intent part is Tier 2 matches_prompt, video intent and the move
  reference. The motion part is realism v2 (logit / 4, squashed), video motion and the Tier 1 pass fraction.
  - Each component's weight is its accuracy margin over chance on its own axis.
  - The score is 0.2 · intent + 0.8 · motion.
  - It is capped at 0.4 when intent is below 0.2, and at 0.5 on a Tier 1 hard fail.
  - Missing inputs drop out and the weights renormalise.

## 3. Accuracy (data/judgebench/report.md)

| judge | (a) real vs gen | (b) real vs degraded | (c) ours vs broken | (d) gangnam | (e) prompt | natural axis | prompt axis | macro |
|---|---|---|---|---|---|---|---|---|
| **old** sheet VLM pairwise gpt-5.5 (axis question) | 0.37 | 0.57 | 0.74 | 1.00 | 0.94 | 0.53 | 0.85 | **0.72** |
| old Tier 1 pass fraction | 0.50 | 0.63 | 0.60 | 0.50 | 0.52 | 0.63 | 0.49 | 0.55 |
| old Tier 2 matches_prompt | 0.18 | 0.48 | 0.62 | 1.00 | 0.98 | 0.38 | 0.88 | 0.65 |
| old Tier 2 goodness | 0.36 | 0.54 | 0.62 | 1.00 | 0.98 | 0.49 | 0.82 | 0.70 |
| old Tier 3 rubric mean | 0.16 | 0.46 | 0.64 | 0.57 | 0.92 | 0.38 | 0.80 | 0.55 |
| old Tier 3 axis score | 0.47 | 0.48 | 0.66 | 0.79 | 0.95 | 0.48 | 0.84 | 0.67 |
| old realism tree v1 | 0.98* | 0.79 | 0.54 | 1.00 | 0.55 | 0.80 | 0.59 | 0.77 |
| old mocap scorecard | 0.51 | 0.78 | 0.86 | – | – | 0.68 | 1.00 | 0.72 |
| old move reference (named moves only) | – | – | – | 1.00 | – | – | 1.00 | (7 pairs) |
| **old reward (the default until now)** | 0.28 | 0.50 | 0.69 | 1.00 | 0.80 | 0.48 | 0.74 | **0.65** |
| new realism v2 (out-of-fold) | 1.00 | 0.76 | 0.54 | 1.00 | 0.45 | 0.80 | 0.53 | 0.75 |
| new video Decisions (rendered board) | 0.46 | 0.71 | 0.84 | 0.71 | 0.95 | 0.64 | 0.91 | 0.74 |
| new video Decisions (stick board, browser-free) | 0.48 | 0.67 | 0.74 | 0.86 | 0.93 | 0.60 | 0.88 | 0.74 |
| new video pairwise gpt-5.5 (axis) | 0.39 | 0.82 | 0.95 | 0.93 | 0.93 | 0.72 | 0.94 | 0.80 |
| new video pairwise gpt-6.3-astra (axis) | 0.49 | 0.92 | 0.98 | 1.00 | 0.96 | 0.82 | 0.97 | 0.87 |
| **new combined (per clip) = the new default** | 0.88 | 0.80 | 0.92 | 1.00 | 0.95 | 0.85 | 0.92 | **0.91** |
| combined, leave-one-category-out component weights | 0.66 | 0.80 | 0.86 | 1.00 | 0.95 | 0.77 | 0.91 | 0.85 |
| combined, free parts only (Tier 1 + realism v2 + Tier 2) | 0.70 | 0.69 | 0.84 | 1.00 | 0.96 | 0.75 | 0.84 | 0.84 |
| combined + astra pairwise as tiebreak (within 0.03) | 0.81 | 0.92 | 0.95 | 1.00 | 0.96 | 0.89 | 0.96 | 0.93 |

\* realism v1 was trained on the catalog takes used in (a), so its 0.98 there is in-sample. v2 is scored
out-of-fold.

What the table says:

- **No VLM can tell real mocap from our clips (category a).** All of them score 0.16-0.53, and the old sheet
  pairwise scores 0.37. Every earlier VLM verdict of the form "ours looks more natural than X" is unreliable when X
  is more mocap-like. Only the motion-feature models (realism v1/v2) see the difference.
- **VLMs are good at gross breakage and at prompt match.** The video pairwise judges score 0.82-0.98 on (b), (c)
  and (e), against 0.57 for the sheet. The evidence board (trails, side view, speeds) is what makes the difference:
  - on lockstep, foot sliding, mirror and wrong-limb, astra on boards scores 0.89-1.00 and gpt-5.5 on sheets
    0.46-0.64;
  - on wrong hand, the board scores 0.93-1.00 and the sheet 0.29.
- **Realism trees miss what is not in their features.** They score 0.29 on slowed motion, 0.10-0.35 on teleport,
  and around 0.5 on mirror, wrong hand and prompt match.
- **The old reward was at or below chance** on (a) and (b) (0.28 and 0.50). Its Tier 3 rubric prefers our clip
  over real mocap 84% of the time.
- **Position bias:** P(image 1) is 0.45 for the sheet pairwise, 0.52 for gpt-5.5 boards and 0.51 for astra boards.
  The two orders agree 78%, 80% and 92% of the time. Running both orders and counting a disagreement as a tie is
  necessary, especially for the sheet judge.
- **Weakest spot for everyone:** slowed x2 real motion. Combined scores 0.32 there and astra 0.64. Slow-motion mocap
  still reads as "smooth, weighted".

## 4. Chosen default

`judgeHumanoid` (and so the server's `judgeAndLearn`, the bandit and the tau learner) now uses **the combined
judge** as `reward`. Macro accuracy is 0.91, against 0.65 for the old reward; with leave-one-category-out weights
it is 0.85.

- The legacy reward is still computed and reported as `rewardLegacy`. Set `JUDGE_REWARD=legacy` (or pass
  `rewardMode: 'legacy'`) to switch back.
- Per-beat credit keeps the legacy per-beat contrast, rescaled to the combined level.
- Whenever Tier 2 runs, the video Decisions judge runs too, on the browser-free stick board: one extra Decisions
  call, ~$0.0004 and a few seconds in parallel. Set `JUDGE_VIDEO=0` to turn it off.
- Realism v2 (~60 ms, free) always runs.
- The astra pairwise judge (best single judge, 0.87, and best as a tiebreak, 0.93) is too slow and expensive for
  every generation (~11 s and ~$0.065 per pair). It is the recommended judge for offline A/B evaluations.
  - Use `videoPairOnce` in both orders with `combineOrders`, or `scripts/judge-bench.ts run vpair_astra` on a set.
  - Use it instead of the old sheet pairwise, which should no longer settle naturalness questions.

Kept available, unchanged: Tier 1/2/3, realism v1, scorecard, move reference, `combineHumanoidReward`.

The server's Tier 3 (2026-12-25, `HUMANOID_TIER3`, docs/gen-bench.md). Tier 3 is not in the combined reward. It was
~64% of a request's cost (gpt-5.5, ~5.8 s). It now runs on gpt-6-luna by default (`luna`): the same rubric, schema
and sheet, for the UI's rubric and critique. Its beat verdicts stay out of the per-beat credit, which comes from
Tier 1 and the Tier 2 beat predicates. `HUMANOID_TIER3=full` is the old gpt-5.5 Tier 3 with its verdicts in the
credit; `off` skips it. On this benchmark (`scripts/tier3-eval.ts`, 375 clip / prompt jobs, the prompt now has its
static sections first):

| Tier 3 | rubric mean macro | axis score macro | per-beat ok fraction macro | (c) per-beat | p50 s | $ / clip |
|---|---|---|---|---|---|---|
| gpt-5.5, cached Dec 13 (old prompt order) | 0.55 | 0.67 | – | – | – | 0.027 |
| gpt-5.5, rerun | 0.65 | 0.68 | 0.60 | 0.66 | 5.0 | 0.027 |
| gpt-6-luna | 0.60 | 0.60 | **0.48** | 0.58 | 2.6 | 0.0004 |
| Tier 2 beat predicates (mean) | – | – | 0.63 | 0.64 | – | (already paid) |

Luna's rubric is about as (in)accurate as gpt-5.5's and its critique reads alike: 2.7 bullets per clip against 3.0,
naming the same issues on the examples checked. Its beat verdicts are at chance, though: it marks 149 of 467 beats
ok against gpt-5.5's 282, and the two agree on 64% of beats. That is why luna gives no per-beat credit. On (c) and
(d), where a beat-level verdict is meaningful, the Tier 2 beat predicates already in the credit match gpt-5.5's
verdicts (0.64 / 0.71 against 0.66 / 0.64). (e) does not test per-beat signal: the beat list is the clip's own.

Caveats:

- The intent/motion split (0.2/0.8), the 0.2 gate and the logit scale were picked by a small grid on this same
  benchmark. The component weights were fitted on it too, which is why the leave-one-category-out row is shown.
- Realism v2's top features are yaw rate and the noise floor, so it carries a shortcut risk. Its weight in the
  reward is 0.29 out of ~0.56 of the motion part. The generator can push toward "mocap-like" statistics. Watch for
  added jitter or yaw wobble.
- Benchmark clips are baked and recompiled with the engine as of 2026-12-13, which the timeline agent is still
  changing.
- (d) has only 7 pairs, and the move reference was run on those only.

## 5. Past decisions, re-judged

`scripts/judge-bench-history.ts` rebuilds both sides of every past comparison it can find. The result is 410 pairs
over 692 clips (`data/judgebench/history/`).

- Each side is recompiled from the recorded decisions with today's engine and baked like the benchmark.
- Every pair is judged with the free judges, Tier 2, the video Decisions judge, the move reference (anchor runs) and
  astra pairwise in both orders.

Full tables, per-pair flips and a per-prompt list: `data/judgebench/history-report.md`. Cells are
new-side wins - old-side wins (ties).

| past comparison | old verdict (sheet VLM) | combined (new default) | astra pairwise overall | astra prompt | conclusion |
|---|---|---|---|---|---|
| liveliness pass vs without (83) | lively 28-12 -> kept | lively 48-35 | 34-37 (12 ties) | 15-18 (50 ties) | **weakened**: combined still favours lively (via realism v2 55-28), astra calls it even. Keep, but the evidence is small. |
| fast script writer r10 vs r0 (35) | expressive 16-4, natural 11-7 -> fast default | 17-18 | 20-11 | 11-12 | **natural holds** on astra; even on combined and on prompt. |
| quality writer r9 vs r0 (35) | expressive 24-3, prompt 18-9 | 17-18 | 21-11 | 19-4 | **holds** on astra (prompt clearly better); even on combined. |
| personality v1 vs script-easing (20) | script-easing 11-3 -> fixed to v2 | 9-11 | **10-5 personality** | 5-3 | **flips** on astra: v1 was not worse. |
| personality v2 (shipped) vs script-easing (20) | not run | 8-12 | 12-5 personality | 4-3 | astra prefers the shipped personality, combined slightly the opposite: inconclusive. |
| real-motion segments vs poses (62) | poses 41-7 -> off by default | **real 46-16** | poses 45-12 | poses 45-15 | **split**: motion judges flip it to real motion, VLM intent judges keep poses. See below. |
| CONTROL: the actual mocap vs our posed clip (20) | poses 15-2 | **mocap 18-2** | poses 13-7 | poses 12-5 | **flips** on the combined judge. The VLM preference for our clip over the real performance is the bias benchmark (a) measures (VLMs at 0.16-0.53 there). |
| anchoring: anchored vs not (60) | anchored 39-14 | 25-35 not anchored | **anchored 38-17** | anchored 42-14 | **holds** on astra (39 agree, 10 flip). Combined disagrees through its motion part: anchored clips are stiffer per realism v2 / video motion. |
| anchored + self-correct vs anchored (59) | +sc 23-8 | +sc 26-10 | +sc 21-13 | +sc 20-12 | **holds** on every judge. |
| visual self-correct after vs before (16) | after 6-3 / natural 4-2 | after 8-3 | 5-5 | 4-3 | **weakened**: astra calls it even. Small n. |

### Real motion: recommendation per category

Real motion vs poses by segment category (strict-leakage real-motion runs):

| category | n | combined | realism v2 | video Decisions motion | astra natural | astra prompt | old sheet VLM |
|---|---|---|---|---|---|---|---|
| whole-body acts (bow, curtsey, shrug, ...) | 21 | real 18-3 | real 20-1 | poses 7-14 | real 10-7 | real 12-8 | poses 3-16 |
| locomotion (walks) | 13 | real 11-2 | real 13-0 | real 9-4 | poses 1-10 | poses 1-11 | poses 3-6 |
| arm gestures (waves, directing) | 27 | real 17-10 | real 26-1 | poses 11-15 | poses 4-21 | poses 2-25 | poses 1-18 |
| idle (stretch) | 1 | poses | real | poses | poses | poses | poses |

How to read it:

- Only the motion-feature models can see real vs generated naturalness (benchmark a), and they favour real motion in
  every category.
- The VLMs reliably judge prompt match and gross breakage. But they also prefer our posed clip over the actual mocap
  of the prompt (the control, Tier 2 1-19), so their "poses match better" partly rewards big readable poses.

Recommendations:

- **Whole-body acts: turn Real motion ON by default.** It wins on motion. Astra does not penalise it on prompt match
  (12-8 for real) or overall (10-10).
- **Locomotion: ON by default, with a check.** Both motion measures (realism v2 13-0, video motion 9-4) prefer
  it. Astra prefers poses 1-12 on readability (e.g. "sadly"). Turn it on when the walk is plain; keep poses when
  the prompt asks for a style the segment does not carry.
- **Arm gestures: keep OFF.** Astra (the best judge on prompt match, 0.97) prefers poses 22-1 overall and 25-2 on
  prompt. The gain on motion does not survive the loss of the gesture reading.
- **Idles: no evidence** (one pair, which poses won). Keep off until there are more idle prompts.

This needs a per-category default in the engine (segment category is in `motionlib` segment labels). The UI toggle
is global today, so these are recommendations; they were not implemented here because compile and the toggle belong
to the timeline agent and the coordinator.

### Which conclusions flipped

- **Personality v1 vs script-easing.** Astra now prefers personality (10-5) where the sheet VLM said script-easing
  11-3.
- **Real mocap vs our poses (control).** The combined judge reverses it (18-2 mocap). The old verdict was the VLM
  realism blind spot.
- **Real motion vs poses.** It reverses on the motion part for whole-body acts and walks (above), and holds for arm
  gestures.
- **Liveliness pass and visual self-correct.** Both weaken to even on astra (they still favour the change on
  combined).
- **Anchoring and self-correct after anchoring.** Both hold.
