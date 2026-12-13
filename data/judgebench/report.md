# Judge meta-benchmark: accuracy

Generated 2026-12-13T01:07:51.152Z by `npx tsx scripts/judge-bench.ts report`. 288 known-answer pairs over 346 clips. Accuracy: right = 1, tie = 0.5, wrong = 0 (chance = 0.50). Cell = accuracy (pairs judged). "macro" = mean over the five categories.

| category | pairs | axis |
|---|---|---|
| (a) real mocap vs our generated clip (same prompt) | 50 | natural |
| (b) real mocap vs a degraded copy of itself | 112 | natural, prompt |
| (c) our clip vs a deliberately broken copy | 77 | natural, prompt |
| (d) gangnam: the user-rejected (unanchored) versions vs anchored ones | 7 | prompt |
| (e) prompt match: the clip for the prompt vs a clip for another prompt | 42 | prompt |

| judge | family | (a) real vs gen | (b) real vs degraded | (c) ours vs broken | (d) gangnam | (e) prompt match | natural axis | prompt axis | all | macro |
|---|---|---|---|---|---|---|---|---|---|---|
| sheet VLM pairwise (axis question) | old | 0.37 (50) | 0.57 (112) | 0.74 (77) | 1.00 (7) | 0.94 (42) | 0.53 (188) | 0.85 (100) | 0.64 (288) | **0.72** |
| sheet VLM pairwise (overall) | old | 0.35 (50) | 0.57 (112) | 0.74 (77) | 1.00 (7) | 0.94 (42) | 0.53 (188) | 0.85 (100) | 0.64 (288) | **0.72** |
| Tier 1 pass fraction | old | 0.50 (50) | 0.63 (112) | 0.60 (77) | 0.50 (7) | 0.52 (42) | 0.63 (188) | 0.49 (100) | 0.58 (288) | **0.55** |
| Tier 2 matches_prompt | old | 0.18 (50) | 0.48 (112) | 0.62 (77) | 1.00 (7) | 0.98 (42) | 0.38 (188) | 0.88 (100) | 0.55 (288) | **0.65** |
| Tier 2 goodness | old | 0.36 (50) | 0.54 (112) | 0.62 (77) | 1.00 (7) | 0.98 (42) | 0.49 (188) | 0.82 (100) | 0.60 (288) | **0.70** |
| Tier 3 rubric mean | old | 0.16 (50) | 0.46 (112) | 0.64 (77) | 0.57 (7) | 0.92 (42) | 0.38 (188) | 0.80 (100) | 0.52 (288) | **0.55** |
| Tier 3 axis score | old | 0.47 (50) | 0.48 (112) | 0.66 (77) | 0.79 (7) | 0.95 (42) | 0.48 (188) | 0.84 (100) | 0.60 (288) | **0.67** |
| realism tree v1 | old | 0.98 (50) | 0.79 (112) | 0.54 (77) | 1.00 (7) | 0.55 (42) | 0.80 (188) | 0.59 (100) | 0.72 (288) | **0.77** |
| mocap scorecard | old | 0.51 (47) | 0.78 (78) | 0.86 (50) | – | – | 0.68 (149) | 1.00 (26) | 0.73 (175) | **0.72** |
| move reference | old | – | – | – | 1.00 (7) | – | – | 1.00 (7) | 1.00 (7) | **1.00** |
| old reward (default) | old | 0.28 (50) | 0.50 (112) | 0.69 (77) | 1.00 (7) | 0.80 (42) | 0.48 (188) | 0.74 (100) | 0.57 (288) | **0.65** |
| realism v2 | new | 1.00 (50) | 0.76 (112) | 0.54 (77) | 1.00 (7) | 0.45 (42) | 0.80 (188) | 0.53 (100) | 0.70 (288) | **0.75** |
| video Decisions (rendered board) | new | 0.46 (50) | 0.71 (112) | 0.84 (77) | 0.71 (7) | 0.95 (42) | 0.64 (188) | 0.91 (100) | 0.74 (288) | **0.74** |
| video Decisions (stick board) | new | 0.48 (50) | 0.67 (112) | 0.74 (77) | 0.86 (7) | 0.93 (42) | 0.60 (188) | 0.88 (100) | 0.70 (288) | **0.74** |
| video VLM pairwise gpt-5.5 (axis) | new | 0.39 (50) | 0.82 (112) | 0.95 (77) | 0.93 (7) | 0.93 (42) | 0.72 (188) | 0.94 (100) | 0.80 (288) | **0.80** |
| video VLM pairwise gpt-5.5 (overall) | new | 0.35 (50) | 0.83 (112) | 0.93 (77) | 0.93 (7) | 0.93 (42) | 0.72 (188) | 0.92 (100) | 0.79 (288) | **0.79** |
| video VLM pairwise astra (axis) | new | 0.49 (50) | 0.92 (112) | 0.98 (77) | 1.00 (7) | 0.96 (42) | 0.82 (188) | 0.97 (100) | 0.87 (288) | **0.87** |
| video VLM pairwise astra (overall) | new | 0.43 (50) | 0.92 (112) | 0.97 (77) | 1.00 (7) | 0.96 (42) | 0.80 (188) | 0.96 (100) | 0.86 (288) | **0.86** |
| combined (per clip) | new | 0.88 (50) | 0.80 (112) | 0.92 (77) | 1.00 (7) | 0.95 (42) | 0.85 (188) | 0.92 (100) | 0.87 (288) | **0.91** |
| combined (per clip, leave-one-category-out weights) | new | 0.66 (50) | 0.80 (112) | 0.86 (77) | 1.00 (7) | 0.95 (42) | 0.77 (188) | 0.91 (100) | 0.82 (288) | **0.85** |
| combined, free parts only | new | 0.70 (50) | 0.69 (112) | 0.84 (77) | 1.00 (7) | 0.96 (42) | 0.75 (188) | 0.84 (100) | 0.78 (288) | **0.84** |
| combined + astra pairwise tiebreak | new | 0.81 (50) | 0.92 (112) | 0.95 (77) | 1.00 (7) | 0.96 (42) | 0.89 (188) | 0.96 (100) | 0.92 (288) | **0.93** |

## By sub-kind

| sub | n | sheet VLM pairwise (axis question) | Tier 2 matches_prompt | Tier 3 axis score | realism tree v1 | old reward (default) | realism v2 | video Decisions (rendered board) | video VLM pairwise gpt-5.5 (axis) | video VLM pairwise astra (axis) | combined (per clip) | combined + astra pairwise tiebreak |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| a:eval20 | 20 | 0.23 (20) | 0.17 (20) | 0.53 (20) | 1.00 (20) | 0.25 (20) | 1.00 (20) | 0.40 (20) | 0.35 (20) | 0.42 (20) | 0.90 (20) | 0.85 (20) |
| a:broad | 30 | 0.47 (30) | 0.18 (30) | 0.43 (30) | 0.97 (30) | 0.30 (30) | 1.00 (30) | 0.50 (30) | 0.42 (30) | 0.53 (30) | 0.87 (30) | 0.78 (30) |
| b:frozen | 14 | 0.75 (14) | 0.57 (14) | 0.43 (14) | 1.00 (14) | 0.54 (14) | 1.00 (14) | 0.93 (14) | 1.00 (14) | 1.00 (14) | 1.00 (14) | 1.00 (14) |
| b:lockstep | 14 | 0.64 (14) | 0.36 (14) | 0.43 (14) | 0.86 (14) | 0.46 (14) | 0.93 (14) | 0.79 (14) | 0.68 (14) | 0.89 (14) | 0.86 (14) | 0.93 (14) |
| b:jitter | 14 | 0.50 (14) | 0.50 (14) | 0.54 (14) | 1.00 (14) | 0.50 (14) | 0.86 (14) | 0.93 (14) | 1.00 (14) | 1.00 (14) | 0.89 (14) | 1.00 (14) |
| b:footslide | 14 | 0.46 (14) | 0.39 (14) | 0.46 (14) | 0.61 (14) | 0.61 (14) | 0.61 (14) | 0.57 (14) | 0.79 (14) | 0.93 (14) | 0.75 (14) | 0.93 (14) |
| b:slow | 14 | 0.79 (14) | 0.57 (14) | 0.50 (14) | 0.29 (14) | 0.43 (14) | 0.29 (14) | 0.29 (14) | 0.64 (14) | 0.64 (14) | 0.32 (14) | 0.46 (14) |
| b:fast | 14 | 0.36 (14) | 0.43 (14) | 0.50 (14) | 0.93 (14) | 0.50 (14) | 0.93 (14) | 0.64 (14) | 0.79 (14) | 0.93 (14) | 0.89 (14) | 1.00 (14) |
| b:posed | 14 | 0.50 (14) | 0.50 (14) | 0.50 (14) | 1.00 (14) | 0.54 (14) | 0.93 (14) | 0.71 (14) | 0.71 (14) | 0.96 (14) | 1.00 (14) | 1.00 (14) |
| b:mirror | 7 | 0.57 (7) | 0.71 (7) | 0.43 (7) | 0.50 (7) | 0.50 (7) | 0.50 (7) | 0.86 (7) | 0.93 (7) | 1.00 (7) | 0.64 (7) | 1.00 (7) |
| b:wrong_limb | 7 | 0.50 (7) | 0.36 (7) | 0.50 (7) | 0.71 (7) | 0.43 (7) | 0.64 (7) | 0.71 (7) | 1.00 (7) | 1.00 (7) | 0.71 (7) | 1.00 (7) |
| c:frozen | 20 | 0.78 (20) | 0.40 (20) | 0.50 (20) | 0.95 (20) | 0.50 (20) | 0.80 (20) | 0.85 (20) | 0.95 (20) | 1.00 (20) | 0.80 (20) | 0.95 (20) |
| c:teleport | 20 | 0.50 (20) | 0.40 (20) | 0.45 (20) | 0.10 (20) | 0.80 (20) | 0.35 (20) | 0.65 (20) | 0.95 (20) | 1.00 (20) | 1.00 (20) | 1.00 (20) |
| c:wrong_pose | 19 | 1.00 (19) | 1.00 (19) | 0.97 (19) | 0.63 (19) | 0.84 (19) | 0.47 (19) | 1.00 (19) | 1.00 (19) | 1.00 (19) | 1.00 (19) | 1.00 (19) |
| c:wrong_hand | 7 | 0.29 (7) | 0.29 (7) | 0.50 (7) | 0.50 (7) | 0.43 (7) | 0.50 (7) | 0.86 (7) | 0.93 (7) | 1.00 (7) | 0.71 (7) | 0.71 (7) |
| c:missing_beat | 11 | 0.95 (11) | 1.00 (11) | 0.91 (11) | 0.45 (11) | 0.73 (11) | 0.55 (11) | 0.91 (11) | 0.86 (11) | 0.86 (11) | 1.00 (11) | 0.95 (11) |
| d:anchored | 3 | 1.00 (3) | 1.00 (3) | 0.83 (3) | 1.00 (3) | 1.00 (3) | 1.00 (3) | 0.67 (3) | 0.83 (3) | 1.00 (3) | 1.00 (3) | 1.00 (3) |
| d:anchored_sc | 3 | 1.00 (3) | 1.00 (3) | 0.83 (3) | 1.00 (3) | 1.00 (3) | 1.00 (3) | 0.67 (3) | 1.00 (3) | 1.00 (3) | 1.00 (3) | 1.00 (3) |
| d:reanchored | 1 | 1.00 (1) | 1.00 (1) | 0.50 (1) | 1.00 (1) | 1.00 (1) | 1.00 (1) | 1.00 (1) | 1.00 (1) | 1.00 (1) | 1.00 (1) | 1.00 (1) |
| e:gen | 30 | 0.98 (30) | 1.00 (30) | 1.00 (30) | 0.57 (30) | 0.85 (30) | 0.37 (30) | 0.97 (30) | 0.95 (30) | 1.00 (30) | 0.97 (30) | 1.00 (30) |
| e:real | 12 | 0.83 (12) | 0.92 (12) | 0.83 (12) | 0.50 (12) | 0.67 (12) | 0.67 (12) | 0.92 (12) | 0.88 (12) | 0.88 (12) | 0.92 (12) | 0.88 (12) |

## Position bias of the pairwise judges

Share of decisive single-order answers that picked image 1 (0.50 = no bias); order-consistency = share of (pair, question) where both orders agree.

| judge | P(image 1) | answers | order-consistent |
|---|---|---|---|
| sheetpair | 0.45 | 2051 | 0.78 |
| vpair | 0.52 | 4619 | 0.80 |
| vpair_astra | 0.51 | 4684 | 0.92 |

## Combined judge weights (fitted on the whole benchmark)

```
{
 "intent": 0.2,
 "motion": 0.8,
 "matchesPrompt": 0.3441924066924067,
 "videoIntent": 0.34958172458172454,
 "moveReference": 0.3,
 "realism": 0.2886054421768707,
 "videoMotion": 0.13462585034013608,
 "tier1": 0.13435374149659862
}
```

## Judges

- **sheet VLM pairwise (axis question)** (old): gpt-5.5, two untitled 3x3 contact sheets, both orders; natural / matches_prompt question per axis
- **sheet VLM pairwise (overall)** (old): same, "which would a director rather ship"
- **Tier 1 pass fraction** (old): physics checks
- **Tier 2 matches_prompt** (old): Decisions API predicate on the 3x3 sheet
- **Tier 2 goodness** (old): mean of all Tier 2 predicates (as in the reward)
- **Tier 3 rubric mean** (old): gpt-5.5 1-5 rubric on the sheet + numeric summary
- **Tier 3 axis score** (old): naturalness for natural pairs, prompt_adherence for prompt pairs
- **realism tree v1** (old): learned motion-feature model (logit), pose pool excludes the take
- **mocap scorecard** (old): headline vs a real take of the same action (not in the pair)
- **move reference** (old): reference-aware move check (prompts naming a known move only)
- **old reward (default)** (old): Tier1 0.4 / Tier2 0.2 / Tier3 0.4 + intent and move gates
- **realism v2** (new): retrained on 171 takes + all generated versions, blandness features, out-of-fold by performer / prompt
- **video Decisions (rendered board)** (new): evidence board, Decisions API scores; motion for natural pairs, intent for prompt pairs
- **video Decisions (stick board)** (new): same on the browser-free stick-figure board
- **video VLM pairwise gpt-5.5 (axis)** (new): two evidence boards, both orders, natural / matches_prompt per axis
- **video VLM pairwise gpt-5.5 (overall)** (new): same, overall
- **video VLM pairwise astra (axis)** (new): gpt-6.3-astra, two evidence boards, both orders
- **video VLM pairwise astra (overall)** (new): same, overall
- **combined (per clip)** (new): intent-gated intent + motion, weights from benchmark accuracy (single scalar for both axes)
- **combined (per clip, leave-one-category-out weights)** (new): weights fitted without the scored category
- **combined, free parts only** (new): realism v2 + Tier 1 + Tier 2 matches_prompt (no evidence board call)
- **combined + astra pairwise tiebreak** (new): per-clip combined; within 0.03 the astra pairwise axis verdict decides
