# Retargeting: before (old retarget) vs after (VIDEO_RETARGET), aggregate tables

Produced by `scripts/videoguide-retarget.ts compare --a bvh --b default` and `realism`, 2026-12-20.

## GT per-frame error (deg; 14 sequences; paired diff, 95% bootstrap CI)

| variant | before | after | Δ mean [CI] | Δ trunk | Δ head | Δ upper_arm | Δ forearm | Δ thigh | Δ shin |
|---|---|---|---|---|---|---|---|---|---|
| A | 19.6 | 18.0 | -1.6 [-2.2, -0.9] | 1.3 [0.0, 2.6] | -7.3 [-10.4, -4.3] | 1.7 [0.5, 3.1] | -1.4 [-3.3, 0.8] | -1.2 [-1.9, -0.4] | -4.0 [-5.0, -3.1] |
| A+L | 19.7 | 17.7 | -2.1 [-2.8, -1.3] | 1.0 [-0.3, 2.2] | -7.2 [-9.7, -5.0] | 0.3 [-1.2, 2.0] | -2.2 [-4.2, -0.3] | -1.3 [-2.1, -0.5] | -4.0 [-5.0, -3.0] |
| D | 19.7 | 17.9 | -1.8 [-2.6, -1.0] | 1.5 [0.2, 2.8] | -7.7 [-10.6, -5.2] | 1.5 [-0.0, 3.5] | -2.2 [-3.8, -0.3] | -1.1 [-1.9, -0.4] | -4.2 [-5.3, -3.2] |

## Reprojection error (cm on the mannequin; one camera pitch fitted per clip)

| clip | D before | D after | A+L before | A+L after |
|---|---|---|---|---|
| jjburpee | 4.2 | 3.2 | 5.3 | 4.8 |
| armysquat | 5.1 | 4.3 | 5.6 | 5.3 |
| armylunge | 3.8 | 3.4 | 4.1 | 4.3 |
| farmerwalk | 4.1 | 2.9 | 5.4 | 4.1 |
| sandwalk | 2.9 | 2.5 | 3.4 | 3.0 |
| squat | 6.3 | 5.1 | 6.7 | 5.3 |
| parasolturn | 8.9 | 8.4 | 9.7 | 9.0 |
| dressdance | 11.9 | 10.4 | 13.9 | 13.1 |
| **Commons mean** | 5.9 | 5.0 (−0.9 [−1.1, −0.6]) | 6.8 | 6.1 (−0.7 [−1.0, −0.3]) |
| MediaPipe world (floor) | 3.6 | | | |
| GT mean (D) | 12.3 | 11.9 | | |

Knee flexion on legs that are straight in the image (Commons, D): 21.7° before, 15.8° after.

## Realism of A+L on the Commons clips (free judges)

| clip | v1 before | v1 after | v2 before | v2 after | Tier 1 before | Tier 1 after | hard fails before | after |
|---|---|---|---|---|---|---|---|---|
| jjburpee | 0.824 | 0.804 | 0.607 | 0.682 | 0.67 | 0.78 | 0 | 0 |
| armysquat | 0.793 | 0.858 | 0.678 | 0.719 | 0.78 | 1.00 | 1 | 0 |
| armylunge | 0.640 | 0.657 | 0.230 | 0.281 | 0.78 | 0.78 | 0 | 0 |
| farmerwalk | 0.705 | 0.537 | 0.441 | 0.451 | 0.44 | 0.56 | 3 | 2 |
| sandwalk | 0.583 | 0.702 | 0.541 | 0.627 | 0.89 | 0.89 | 0 | 0 |
| squat | 0.902 | 0.857 | 0.532 | 0.665 | 1.00 | 1.00 | 0 | 0 |
| parasolturn | 0.407 | 0.794 | 0.121 | 0.597 | 0.78 | 0.89 | 1 | 1 |
| dressdance | 0.622 | 0.791 | 0.628 | 0.695 | 0.89 | 0.78 | 0 | 1 |
| **mean** | 0.684 | 0.750 | 0.472 | 0.590 | 0.78 | 0.83 | 0.62 | 0.50 |
