# Video-guided motion through the realism layers

## Ground truth (CMU renders, 14 sequences; A, A+L, Bhd, Bhd+L x 3 reps, ablations rep 1)

| variant | n | mean | trunk | head | upper_arm | forearm | thigh | shin | 95% CI (mean) |
|---|---|---|---|---|---|---|---|---|---|
| A | 42 | 19.6 | 6.7 | 32.5 | 18.8 | 29.5 | 12.3 | 17.7 | [18.2, 21.0] |
| A+L | 42 | 19.7 | 6.6 | 31.4 | 20.1 | 29.7 | 12.4 | 17.6 | [18.5, 21.0] |
| A+L-anatomy | 14 | 20.0 | 6.5 | 33.6 | 19.7 | 30.0 | 12.3 | 17.9 | [17.7, 22.5] |
| A+L-ground | 14 | 19.8 | 7.1 | 32.2 | 20.0 | 29.5 | 12.2 | 17.4 | [17.4, 22.1] |
| A+L-c1 | 14 | 19.6 | 6.6 | 31.2 | 20.0 | 29.6 | 12.2 | 17.4 | [17.4, 21.9] |
| A+L-idle | 14 | 19.4 | 6.3 | 31.6 | 19.3 | 28.8 | 12.4 | 17.6 | [17.2, 21.7] |
| A+L-lively | 14 | 19.7 | 6.4 | 31.7 | 19.6 | 30.0 | 12.4 | 17.6 | [17.4, 22.0] |
| A+L+secondary | 14 | 19.8 | 6.7 | 31.7 | 20.1 | 29.8 | 12.4 | 17.5 | [17.6, 22.1] |
| A+L+coupling | 14 | 19.8 | 6.6 | 31.4 | 20.4 | 29.6 | 12.4 | 17.6 | [17.5, 22.1] |
| A+anatomy | 14 | 19.4 | 6.5 | 32.2 | 19.0 | 29.2 | 12.1 | 17.1 | [17.0, 21.7] |
| A+ground | 14 | 19.6 | 6.6 | 32.7 | 18.7 | 29.5 | 12.2 | 17.7 | [17.2, 22.0] |
| A+c1 | 14 | 19.7 | 6.6 | 32.9 | 18.8 | 29.6 | 12.4 | 17.9 | [17.2, 22.4] |
| A+idle | 14 | 19.8 | 6.9 | 32.4 | 19.2 | 30.2 | 12.3 | 17.7 | [17.5, 22.3] |
| A+lively | 14 | 19.5 | 6.8 | 32.5 | 18.9 | 29.1 | 12.3 | 17.7 | [17.1, 22.1] |
| Bhd | 42 | 18.2 | 6.7 | 18.5 | 18.8 | 29.5 | 12.3 | 17.7 | [16.8, 19.6] |
| Bhd+L | 42 | 18.4 | 6.6 | 18.9 | 19.9 | 29.5 | 12.4 | 17.6 | [17.2, 19.7] |

### Paired differences (per sequence x rep; negative = better)

| pair | n | mean | trunk | head | upper_arm | forearm | thigh | shin | CI (mean) |
|---|---|---|---|---|---|---|---|---|---|
| A+L − A | 42 | 0.2 | -0.1 | -1.2 | 1.3 | 0.2 | 0.0 | -0.1 | [-0.1, 0.4] |
| Bhd+L − A | 42 | -1.1 | -0.1 | -13.6 | 1.2 | 0.0 | 0.0 | -0.1 | [-1.4, -0.9] |
| Bhd+L − Bhd | 42 | 0.3 | -0.1 | 0.4 | 1.2 | 0.0 | 0.0 | -0.1 | [0.0, 0.5] |
| Bhd+L − A+L | 42 | -1.3 | 0.0 | -12.5 | -0.2 | -0.2 | 0.0 | 0.0 | [-1.5, -1.1] |
| A+L-anatomy − A+L | 14 | 0.2 | -0.1 | 2.2 | -0.3 | 0.3 | -0.1 | 0.3 | [-0.2, 0.8] |
| A+L-ground − A+L | 14 | 0.0 | 0.5 | 0.8 | -0.0 | -0.2 | -0.1 | -0.2 | [-0.2, 0.3] |
| A+L-c1 − A+L | 14 | -0.1 | 0.0 | -0.2 | -0.1 | -0.1 | -0.1 | -0.2 | [-0.2, -0.0] |
| A+L-idle − A+L | 14 | -0.3 | -0.3 | 0.2 | -0.8 | -0.9 | 0.0 | -0.0 | [-0.5, -0.2] |
| A+L-lively − A+L | 14 | -0.0 | -0.2 | 0.3 | -0.5 | 0.3 | 0.0 | 0.0 | [-0.1, 0.1] |
| A+L+secondary − A+L | 14 | 0.1 | 0.1 | 0.3 | 0.1 | 0.1 | 0.1 | -0.1 | [0.0, 0.1] |
| A+L+coupling − A+L | 14 | 0.0 | 0.0 | -0.0 | 0.3 | -0.1 | 0.0 | 0.0 | [-0.1, 0.1] |
| A+anatomy − A | 14 | -0.2 | -0.2 | -0.4 | 0.2 | -0.3 | -0.2 | -0.5 | [-0.7, 0.1] |
| A+ground − A | 14 | -0.0 | -0.1 | 0.2 | -0.0 | -0.1 | -0.1 | 0.0 | [-0.2, 0.1] |
| A+c1 − A | 14 | 0.1 | -0.1 | 0.4 | 0.1 | 0.1 | 0.1 | 0.2 | [0.0, 0.3] |
| A+idle − A | 14 | 0.2 | 0.2 | -0.2 | 0.5 | 0.7 | 0.0 | 0.0 | [0.1, 0.4] |
| A+lively − A | 14 | -0.0 | 0.1 | -0.0 | 0.2 | -0.4 | 0.0 | 0.0 | [-0.1, 0.0] |

### Timing

| variant | peak→nearest key ms [CI] | peaks hit ≤100 ms (keys) | clip speed-minimum → truth peak ms [CI] | peaks hit ≤100 ms (clip) | keys / clip | dur / GT |
|---|---|---|---|---|---|---|
| A | 74 [65, 84] | 67% | 187 [142, 238] | 49% | 18.0 | 1.03 |
| A+L | 82 [69, 96] | 71% | 277 [222, 335] | 38% | 17.8 | 1.03 |
| A+L-anatomy | 76 [59, 92] | 67% | 512 [199, 1019] | 42% | 18.0 | 1.03 |
| A+L-ground | 83 [60, 107] | 67% | 275 [193, 373] | 44% | 17.8 | 1.03 |
| A+L-c1 | 82 [60, 106] | 71% | 208 [139, 290] | 41% | 17.8 | 1.03 |
| A+L-idle | 82 [60, 106] | 71% | 274 [181, 377] | 41% | 17.8 | 1.03 |
| A+L-lively | 82 [60, 106] | 71% | 502 [211, 981] | 37% | 17.8 | 1.03 |
| A+L+secondary | 82 [60, 106] | 71% | 278 [188, 382] | 38% | 17.8 | 1.03 |
| A+L+coupling | 82 [60, 106] | 71% | 322 [208, 458] | 33% | 17.8 | 1.03 |
| A+anatomy | 83 [60, 107] | 67% | 178 [128, 236] | 44% | 17.8 | 1.03 |
| A+ground | 76 [59, 92] | 67% | 187 [116, 280] | 51% | 18.0 | 1.03 |
| A+c1 | 74 [58, 90] | 67% | 513 [198, 1019] | 43% | 18.0 | 1.03 |
| A+idle | 74 [58, 90] | 67% | 217 [147, 306] | 44% | 18.0 | 1.03 |
| A+lively | 74 [58, 90] | 67% | 187 [117, 279] | 50% | 18.0 | 1.03 |
| Bhd | 74 [65, 84] | 67% | 192 [146, 242] | 48% | 18.0 | 1.03 |
| Bhd+L | 82 [69, 96] | 71% | 431 [310, 604] | 32% | 17.8 | 1.03 |

## Public videos (8 clips x 3 reps): free judges [95% CI]

| variant | n | realism v1 | realism v2 | Tier 1 pass | hard fails / clip | clips with a hard fail | $ / clip |
|---|---|---|---|---|---|---|---|
| A | 24 | 0.351 [0.303, 0.404] | 0.323 [0.244, 0.410] | 0.72 [0.67, 0.77] | 1.25 | 21/24 | 0.0000 |
| D | 24 | 0.374 [0.321, 0.430] | 0.305 [0.277, 0.336] | 0.71 [0.66, 0.75] | 1.50 | 21/24 | 0.0000 |
| E | 24 | 0.544 [0.445, 0.637] | 0.073 [0.030, 0.122] | 0.83 [0.78, 0.88] | 0.04 | 1/24 | 0.0000 |
| Bhd | 24 | 0.341 [0.295, 0.390] | 0.307 [0.232, 0.387] | 0.72 [0.67, 0.77] | 1.25 | 21/24 | 0.0000 |
| A+L | 24 | 0.684 [0.625, 0.743] | 0.472 [0.395, 0.542] | 0.78 [0.71, 0.84] | 0.63 | 9/24 | 0.0000 |
| Bhd+L | 24 | 0.668 [0.596, 0.736] | 0.452 [0.369, 0.526] | 0.80 [0.75, 0.85] | 0.46 | 8/24 | 0.0125 |
| A+L-anatomy | 24 | 0.573 [0.484, 0.663] | 0.467 [0.381, 0.550] | 0.68 [0.62, 0.74] | 1.50 | 21/24 | 0.0000 |
| A+L-ground | 24 | 0.733 [0.686, 0.780] | 0.491 [0.419, 0.556] | 0.82 [0.75, 0.88] | 0.63 | 9/24 | 0.0000 |
| A+L-c1 | 24 | 0.412 [0.366, 0.462] | 0.333 [0.277, 0.385] | 0.79 [0.73, 0.85] | 0.50 | 6/24 | 0.0000 |
| A+L-idle | 24 | 0.596 [0.490, 0.693] | 0.434 [0.359, 0.502] | 0.79 [0.73, 0.85] | 0.63 | 9/24 | 0.0000 |
| A+L-lively | 24 | 0.700 [0.642, 0.754] | 0.468 [0.386, 0.542] | 0.76 [0.70, 0.82] | 0.75 | 12/24 | 0.0000 |
| A+L+secondary | 24 | 0.761 [0.717, 0.807] | 0.470 [0.404, 0.534] | 0.76 [0.70, 0.82] | 0.75 | 12/24 | 0.0000 |
| A+L+coupling | 24 | 0.701 [0.626, 0.771] | 0.452 [0.375, 0.525] | 0.76 [0.70, 0.82] | 0.75 | 12/24 | 0.0000 |
| A+anatomy | 24 | 0.366 [0.309, 0.429] | 0.296 [0.237, 0.349] | 0.82 [0.75, 0.88] | 0.50 | 6/24 | 0.0000 |
| A+ground | 24 | 0.295 [0.226, 0.367] | 0.336 [0.249, 0.428] | 0.71 [0.65, 0.76] | 1.25 | 21/24 | 0.0000 |
| A+c1 | 24 | 0.635 [0.567, 0.704] | 0.424 [0.346, 0.501] | 0.72 [0.67, 0.77] | 1.38 | 21/24 | 0.0000 |
| A+idle | 24 | 0.457 [0.408, 0.509] | 0.349 [0.278, 0.427] | 0.72 [0.67, 0.77] | 1.25 | 21/24 | 0.0000 |
| A+lively | 24 | 0.355 [0.309, 0.405] | 0.332 [0.247, 0.427] | 0.71 [0.65, 0.76] | 1.38 | 21/24 | 0.0000 |

### Tier 1 failures (clips failing each check)

| variant | failures |
|---|---|
| A | anatomically_impossible 21, smoothness 18, limb_through_body 6, timing 6, feet_grounded 3, foot_sliding 3, floor_penetration 3 |
| D | anatomically_impossible 21, smoothness 15, limb_through_body 12, timing 6, feet_grounded 3, foot_sliding 3, floor_penetration 3 |
| E | foot_sliding 16, feet_grounded 7, smoothness 6, balance 4, timing 2, limb_through_body 1 |
| Bhd | anatomically_impossible 21, smoothness 18, limb_through_body 6, timing 6, feet_grounded 3, foot_sliding 3, floor_penetration 3 |
| A+L | smoothness 15, limb_through_body 9, feet_grounded 6, foot_sliding 6, timing 6, floor_penetration 3, anatomically_impossible 3 |
| Bhd+L | smoothness 15, limb_through_body 8, feet_grounded 6, foot_sliding 6, timing 6, floor_penetration 3 |
| A+L-anatomy | anatomically_impossible 21, smoothness 15, limb_through_body 9, floor_penetration 6, feet_grounded 6, foot_sliding 6, timing 6 |
| A+L-ground | smoothness 12, limb_through_body 9, timing 6, feet_grounded 3, foot_sliding 3, floor_penetration 3, anatomically_impossible 3 |
| A+L-c1 | smoothness 15, feet_grounded 6, foot_sliding 6, limb_through_body 6, timing 6, floor_penetration 3, anatomically_impossible 3 |
| A+L-idle | smoothness 12, limb_through_body 9, feet_grounded 6, foot_sliding 6, timing 6, floor_penetration 3, anatomically_impossible 3 |
| A+L-lively | smoothness 15, limb_through_body 12, feet_grounded 6, foot_sliding 6, timing 6, floor_penetration 3, anatomically_impossible 3 |
| A+L+secondary | smoothness 15, limb_through_body 12, feet_grounded 6, foot_sliding 6, timing 6, floor_penetration 3, anatomically_impossible 3 |
| A+L+coupling | smoothness 15, limb_through_body 12, feet_grounded 6, foot_sliding 6, timing 6, floor_penetration 3, anatomically_impossible 3 |
| A+anatomy | smoothness 15, limb_through_body 6, timing 6, feet_grounded 3, foot_sliding 3, floor_penetration 3, anatomically_impossible 3 |
| A+ground | anatomically_impossible 21, smoothness 15, feet_grounded 6, foot_sliding 6, limb_through_body 6, timing 6, floor_penetration 3 |
| A+c1 | anatomically_impossible 21, smoothness 15, limb_through_body 9, timing 6, feet_grounded 3, foot_sliding 3, floor_penetration 3 |
| A+idle | anatomically_impossible 21, smoothness 18, limb_through_body 6, timing 6, feet_grounded 3, foot_sliding 3, floor_penetration 3 |
| A+lively | anatomically_impossible 21, smoothness 18, limb_through_body 9, timing 6, feet_grounded 3, foot_sliding 3, floor_penetration 3 |

### Paired realism differences (per clip x rep)

| pair | Δ realism v1 [CI] | Δ realism v2 [CI] | Δ hard fails |
|---|---|---|---|
| A+L − A | 0.334 [0.269, 0.391] | 0.149 [0.088, 0.205] | -0.63 |
| Bhd+L − Bhd | 0.328 [0.260, 0.387] | 0.145 [0.074, 0.210] | -0.79 |
| Bhd+L − A+L | -0.016 [-0.041, 0.010] | -0.020 [-0.047, 0.005] | -0.17 |
| A+L − E | 0.141 [0.016, 0.266] | 0.400 [0.308, 0.483] | 0.58 |
| A+L − D | 0.310 [0.265, 0.360] | 0.168 [0.093, 0.239] | -0.88 |
| A+L-anatomy − A+L | -0.111 [-0.155, -0.069] | -0.005 [-0.032, 0.026] | 0.88 |
| A+L-ground − A+L | 0.048 [-0.004, 0.108] | 0.018 [-0.002, 0.040] | 0.00 |
| A+L-c1 − A+L | -0.272 [-0.319, -0.231] | -0.139 [-0.175, -0.101] | -0.13 |
| A+L-idle − A+L | -0.088 [-0.146, -0.037] | -0.038 [-0.065, -0.014] | 0.00 |
| A+L-lively − A+L | 0.015 [0.001, 0.031] | -0.005 [-0.011, 0.002] | 0.13 |
| A+L+secondary − A+L | 0.077 [0.022, 0.140] | -0.002 [-0.057, 0.043] | 0.13 |
| A+L+coupling − A+L | 0.017 [-0.006, 0.038] | -0.021 [-0.065, 0.018] | 0.13 |
| A+anatomy − A | 0.015 [-0.006, 0.036] | -0.027 [-0.080, 0.015] | -0.75 |
| A+ground − A | -0.056 [-0.095, -0.021] | 0.013 [-0.010, 0.038] | 0.00 |
| A+c1 − A | 0.284 [0.202, 0.359] | 0.101 [0.028, 0.171] | 0.13 |
| A+idle − A | 0.106 [0.061, 0.158] | 0.026 [0.015, 0.037] | 0.00 |
| A+lively − A | 0.004 [-0.002, 0.011] | 0.009 [0.001, 0.019] | 0.13 |

## Matches the video (blind VLM, both orders; disagreement = tie): first-wins – second-wins (ties)

| pair | n | overall_match | pose_match | timing_match |
|---|---|---|---|---|
| A+L vs A | 24 | 7–4 (13) | 7–4 (13) | 4–0 (20) |
| A+L vs D | 24 | 8–9 (7) | 8–9 (7) | 2–6 (16) |
| Bhd+L vs A+L | 24 | 6–10 (8) | 6–10 (8) | 0–0 (24) |
| A+L vs A+L-ground | 24 | 9–0 (15) | 9–0 (15) | 3–0 (21) |

## Astra pairwise motion judge (evidence boards, both orders)

| pair | n | natural | weight | timing | overall | matches_prompt |
|---|---|---|---|---|---|---|
| A+L vs A | 24 | 24–0 (0) | 21–0 (3) | 24–0 (0) | 24–0 (0) | 9–0 (15) |
| A+L vs D | 24 | 24–0 (0) | 24–0 (0) | 24–0 (0) | 24–0 (0) | 6–0 (18) |
| Bhd+L vs A+L | 24 | 13–3 (8) | 1–0 (23) | 0–0 (24) | 14–3 (7) | 4–0 (20) |
| A+L vs E | 24 | 11–9 (4) | 11–9 (4) | 12–11 (1) | 9–14 (1) | 9–15 (0) |
| A+L vs A+L-ground | 24 | 8–2 (14) | 7–0 (17) | 7–0 (17) | 8–2 (14) | 4–1 (19) |

Judge spend: $10.19 (216 pair judgements, 2 calls each).
Decision-model readings, new in this pass (gt-spend.json): $0.0896.
Decision-model readings, new in this pass (run-spend.json): $0.0000.
