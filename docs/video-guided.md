# Video-guided motion (opt-in): does the decision model help when a 2D video comes in?

Status: experimental and **opt-in**. Nothing in the default pipeline calls it. Dances and acting compile to the same clips
(`structural-regress.ts`, 19/19 files byte-identical to HEAD before this change).

## The theory being tested

When a reference video of the wanted motion is available, code does most of the work:
- per-frame pose (MediaPipe);
- retarget;
- smoothing and the front/back fix;
- root motion and foot contacts;
- holds and peaks;
- keyframe reduction;
- optional beat alignment.

The decision model (DM) only fills in what MediaPipe reads badly (head, trunk lean, knee bend, low-visibility joints).
The LLM critic compares the result with the video.

- **Prediction 1:** a DM fill-in beats code-only on trunk, head and legs.
- **Prediction 2:** a DM that *chooses the keys and their timing* does **not** beat code.

## Variants

| | what |
|---|---|
| **A** | Code only: keys at holds, motion peaks and greedy worst-fit frames (3 keys/s max, 250 ms min gap), ease_in_out, engine overlap lag and anatomy. |
| **B** | A plus the DM fill-in on every key (`fillPose` policy `theory`: head, trunk lean, knee bend, low-visibility limbs from one 19-question bins reading of the key frame). |
| Bhd | B restricted to the head (the only part that helped on ground truth); same readings as B. |
| Bh / Bv | Ablations: the imagekeys hybrid merge / B gated by per-part DM verification predicates. |
| **C** | B plus the DM choosing the keys (predicate per candidate frame on a numbered strip) and their timing (tempo/hold choices → engine Fitts timing). |
| Cs | C's keys at the video's own times (separates key choice from timing). |
| **D** | Direct playback of the cleaned per-frame pose (`recorded`). |
| **E** | Today's text-prompt pipeline (`HumanoidService.run` with the web UI options), given the same move description. |

Code: `src/humanoid/videoguide/`:
- `track.ts`: Viterbi front/back fix, gap bridging, visibility-weighted smoothing;
- `motion.ts`: root from planted feet, flight lift from the 2D floor line, shot-cut guard;
- `keys.ts`;
- `fill.ts`;
- `choose.ts`;
- `pipeline.ts` (Node only).

MediaPipe gained a VIDEO mode (`createPoseLandmarker({ mode: 'VIDEO' })`); IMAGE stays the default.

## Ground truth: CMU takes rendered with our mannequin

Setup:
- 7 CMU takes (jumping jacks, walk, waving, bow, sit/get-up, chicken dance, shrug);
- each rendered front and three-quarter at 24 fps, 480×640;
- run through the same pipeline;
- 3 DM repeats.

Error is the per-bone angle in the pelvis-yaw-removed frame (`poseError`), averaged per frame and time-aligned.

**Caveat:** the input is our own mannequin, not a person. MediaPipe and the DM both read it worse than real people (for example, it has no visible face direction). Also, several defaults below (80 ms smoothing, facing prior, no idle layer, key rate, min key gap) were tuned on this same set.

Per-frame error (deg), mean over 14 sequences × 3 reps:

| variant | mean | trunk | head | upper arm | forearm | thigh | shin |
|---|---|---|---|---|---|---|---|
| D | 19.7 | 6.3 | 33.6 | 18.6 | 28.9 | 12.2 | 18.9 |
| A | 19.6 | 6.7 | 32.5 | 18.8 | 29.5 | 12.3 | 17.7 |
| B | 19.1 | 6.8 | 17.7 | 21.4 | 29.3 | 12.4 | 19.9 |
| Bhd (B:head) | 18.2 | 6.7 | 18.5 | 18.8 | 29.5 | 12.3 | 17.7 |
| Bh | 18.8 | 8.4 | 17.9 | 18.6 | 29.5 | 14.9 | 17.8 |
| Bv | 20.9 | 6.8 | 27.7 | 25.5 | 30.3 | 12.4 | 19.2 |
| Cs | 22.3 | 9.7 | 19.7 | 24.1 | 38.4 | 14.1 | 20.2 |
| C | 24.4 | 9.8 | 21.1 | 26.2 | 44.8 | 15.0 | 20.7 |

Paired differences vs A (per sequence × rep, 95% bootstrap CI; negative = better):

| variant | mean [CI] | trunk | head | upper arm | thigh | shin |
|---|---|---|---|---|---|---|
| B − A | −0.5 [−1.0, −0.1] | +0.1 | **−14.8** | +2.7 | +0.1 | +2.2 |
| head fill only | **−1.4 [−1.6, −1.2]** | 0 | −14.1 | 0 | 0 | 0 |
| trunk fill only | +0.4 [0.2, 0.5] | +0.1 | +3.2 | 0 | 0 | 0 |
| knee fill only | +0.4 [0.2, 0.7] | 0 | 0 | 0 | 0 | +2.1 |
| low-visibility fill only | +0.4 [0.1, 0.7] | 0 | 0 | +2.3 | +0.1 | 0 |
| head + trunk | −1.4 [−1.6, −1.3] | +0.1 | −14.8 | 0 | 0 | 0 |
| C − A | +4.9 [3.3, 6.4] | +3.1 | −11.4 | +7.4 | +2.6 | +3.0 |
| Cs − A | +2.7 [1.8, 3.7] | +3.0 | −12.9 | +5.4 | +1.7 | +2.5 |

Timing, as key times vs the true motion peaks (speed minima) of the mocap:

| variant | peak → nearest key | peaks hit within 100 ms | keys / clip | clip duration / truth |
|---|---|---|---|---|
| A (B the same) | **74 ms** [65, 84] | 67% | 18.0 | 1.03 |
| Cs | 704 ms [582, 833] | 7% | 5.8 | 1.05 |
| C | 1043 ms [792, 1319] | 15% | 5.8 | 0.73 |

Two fill-in bugs were found and fixed on the way. Both are covered by tests.
- The trunk lean was merged relative to the pelvis instead of from vertical. A deep bow came out as a backward bend: 77° error on that key.
- After a trunk fill, the arms swung with the chest. Arms now keep the video's world direction.

## Public videos, end to end (A–E)

Eight single-person clips from Wikimedia Commons (credits below), 1.5–20 s, 3 repeats each.

The judges:
- **Matches the video:** a blind astra VLM side-by-side. The grid holds a video row plus two mannequin rows, shown in both orders; disagreement counts as a tie.
- **Astra pairwise motion judge** on evidence boards, both orders.
- The frozen realism judges v1 and v2.
- Tier 1 physics.

All video variants (A–D) are scored as one beat, as D always was. With one beat per key, A failed timing, foot and balance checks that D was spared only by its beat layout.

| variant | realism v1 | realism v2 | Tier 1 pass | hard fails / clip | matches-video win share | $ / clip | latency / clip |
|---|---|---|---|---|---|---|---|
| A | 0.351 [0.30, 0.40] | 0.323 [0.24, 0.41] | 0.72 | 1.25 | 0.72 [0.65, 0.78] | 0 | 38.1 s |
| B | 0.384 [0.33, 0.44] | 0.244 [0.19, 0.29] | 0.64 | 1.79 | 0.61 [0.55, 0.69] | $0.013 | 40.5 s |
| Bhd | 0.341 [0.30, 0.39] | 0.307 [0.23, 0.39] | 0.72 | 1.25 | 0.59 [0.53, 0.65] | $0.013 | 40.5 s |
| C | 0.334 [0.24, 0.44] | 0.219 [0.15, 0.31] | 0.76 | 1.13 | 0.13 [0.08, 0.18] | $0.004 | 41.0 s |
| D | 0.374 [0.32, 0.43] | 0.305 [0.28, 0.34] | 0.71 | 1.50 | **0.84** [0.79, 0.88] | 0 | 38.1 s |
| E | **0.544** [0.45, 0.64] | 0.073 [0.03, 0.12] | **0.83** | **0.04** | 0.10 [0.06, 0.13] | $0.034 | 16.5 s |

The latency of A–D is mostly MediaPipe at about 140 ms per frame in headless Chrome. The DM calls run 6 in parallel.

Matches-the-video, overall (wins–losses, ties in brackets, 24 per pair):

| | A vs B | A vs Bhd | A vs C | A vs D | B vs D | C vs E | D vs E |
|---|---|---|---|---|---|---|---|
| overall | 15–6 (3) | 5–4 (15) | 24–0 | 0–6 (18) | 3–20 (1) | 12–11 (1) | 24–0 |

Astra motion judge, overall:

| A vs B | A vs Bhd | A vs C | A vs D | A vs E | Bhd vs D | C vs E |
|---|---|---|---|---|---|---|
| 18–5 (1) | 4–13 (7) | 9–10 (5) | 12–9 (3) | 7–17 (0) | 13–6 (5) | 4–19 (1) |

Judge spend for the final clip set was $28.44 (624 pair judgements, each 2 calls). It was $50.24 in all, counting the earlier clip versions.

## Verdict

- **Prediction 1 (the DM fill-in beats code on trunk/head/legs): only the head.**
  - On ground truth the DM's head reading roughly halves head error: 32.5° → 17.7°.
  - The trunk, knee and low-visibility fills each make things slightly worse: +0.4° each, CIs excluding 0.
  - The full fill-in B is a small net win on ground truth (−0.5°), but it loses on the public videos:
    - the VLM says A matches the video better 15–6;
    - the astra judge prefers A 18–5;
    - B adds hard Tier 1 fails (1.79 vs 1.25 per clip).
  - The head-only fill is the useful part: −1.4° on ground truth, and preferred 13–4 by the astra judge. It is neutral on matching the video (5–4, 15 ties).
- **Prediction 2 (a DM choosing the keys and timing does not beat code): confirmed, strongly.**
  - C misses the true peaks by about 1 s, against 74 ms for code.
  - It is +4.9° worse on ground truth and loses 24–0 to A on matching the video.
  - Cs shows that both the key choice and the engine re-timing cost accuracy.
- **Code alone is the right default for video-guided motion.**
  - Direct playback D matches the video best (0.84).
  - A is close behind (0.72; 0–6 with 18 ties against D). A keeps an editable key structure and gives equal Tier 1 and realism.
  - The text pipeline E looks the most "natural" to the judges (realism v1 0.54, Tier 1 0.83), but it barely follows the video (0.10). Without a video it cannot know the motion, so the two answer different questions.
- **Recommendation:**
  - Ship the video-guided path as code (A or D).
  - Use the DM only for the head, and possibly as a critic.
  - Don't use the DM to pick keys or timing.

## Viewed

These images were viewed while building and checking:
- **Contact sheets of each candidate video** (`out/video-guided/peek/`).
- **GT sheets** (`out/video-guided/gt/sheets/`). In the bow, D and A fling the arms up and back at the deepest point. MediaPipe reads the hanging arms badly when the trunk is horizontal.
- **E2E strips** (`out/video-guided/e2e/strips/`):
  - Jumping jacks/burpee: A, B and D follow the jacks and the floor phase. C repeats a single raised-arm pose. E invents its own sequence.
  - Farmer walk: A, B and D show the walk away and back, and a wrong crouch where the subject is occluded by a bush. C leans over and freezes. E stands.
  - Lunge: A, D and Bhd track the lunges in time. C puts the lunge early, then stands. E stands still.
  - Parasol turn: A and D turn and raise an arm. B raises both arms, which is wrong. C ends in a T-pose-like spread. E barely moves.

## Reproduce

```
npx tsx scripts/videoguide-gt.ts render && npx tsx scripts/videoguide-gt.ts detect
npx tsx scripts/videoguide-gt.ts run --yes --reps 1,2,3 && npx tsx scripts/videoguide-gt.ts report
npx tsx scripts/videoguide-e2e.ts frames && npx tsx scripts/videoguide-e2e.ts detect
npx tsx scripts/videoguide-e2e.ts run --yes --reps 1,2,3
npx tsx scripts/videoguide-e2e.ts judge --yes --reps 1,2,3 && npx tsx scripts/videoguide-e2e.ts report
npx tsx scripts/videoguide-e2e.ts strips
```

The videos are downloaded by hand into `out/video-guided/raw/<name>/` (git-ignored), one directory each. The URLs are below.

## Sources and credits

Public videos, all from Wikimedia Commons. Licences were read from each file page's licence template and the API metadata on 2026-12-20.

| name | file page | author | licence | segment |
|---|---|---|---|---|
| jjburpee | [Jumping_jacks_and_burpees.webm](https://commons.wikimedia.org/wiki/File:Jumping_jacks_and_burpees.webm) | Taco Fleur (Cavemantraining) | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | 0–12 s |
| armysquat | [Conditioning_Drill_3-_Alternate_Staggered_Squat_Jump.webm](https://commons.wikimedia.org/wiki/File:Conditioning_Drill_3-_Alternate_Staggered_Squat_Jump.webm) | U.S. Army | [Public domain (PD-USGov-Military-Army)](https://commons.wikimedia.org/wiki/Template:PD-USGov-Military-Army) | 36.5–48.5 s |
| armylunge | [Strength_Training_Circuit-_Forward_Lunge.webm](https://commons.wikimedia.org/wiki/File:Strength_Training_Circuit-_Forward_Lunge.webm) | U.S. Army | [Public domain (PD-USGov-Military-Army)](https://commons.wikimedia.org/wiki/Template:PD-USGov-Military-Army) | 26–40 s |
| farmerwalk | [Kettlebell_Farmer_Walks.webm](https://commons.wikimedia.org/wiki/File:Kettlebell_Farmer_Walks.webm) | Taco Fleur (Cavemantraining) | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | 0–20 s |
| sandwalk | [Walking_in_the_sands.webm](https://commons.wikimedia.org/wiki/File:Walking_in_the_sands.webm) | sgu18ify | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0) | 0–17.8 s |
| squat | [Squat_-_exercise_demonstration_video.webm](https://commons.wikimedia.org/wiki/File:Squat_-_exercise_demonstration_video.webm) | FitnessScape | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0) | 0–7.1 s |
| parasolturn | [Draped_woman_opening_a_parasol_and_turning_around_1.gif](https://commons.wikimedia.org/wiki/File:Draped_woman_opening_a_parasol_and_turning_around_1.gif) | Eadweard Muybridge, 1887 | [Public domain (PD-old-100)](https://commons.wikimedia.org/wiki/Template:PD-old-100-expired) | all 12 frames |
| dressdance | [Woman_in_dress_dancing_(1887).gif](https://commons.wikimedia.org/wiki/File:Woman_in_dress_dancing_(1887).gif) | Eadweard Muybridge, 1887 | [Public domain](https://commons.wikimedia.org/wiki/Template:PD-old) | all 12 frames |

No video, frame or derived image is committed. Only aggregate numbers are.

Ground-truth motion: CMU Graphics Lab Motion Capture Database (http://mocap.cs.cmu.edu), takes 13_29, 113_25, 143_25, 113_02, 143_18, 143_34 and 113_16. The database was created with funding from NSF EIA-0196217.

Pose estimation: MediaPipe Pose Landmarker (Apache 2.0).

## Known issues

- The defaults were tuned on the same GT set. The public set is small: 8 clips, 3 of them under 3 s or from 12-frame Muybridge plates.
- No single-person wave, bow or sit video with a verified licence was found on Commons. The gestures are covered only by the mannequin GT.
- MediaPipe fails in some cases:
  - occlusion (the bush in farmerwalk) gives a false crouch;
  - camera cuts in the army videos are only partly guarded by the scale-jump detector;
  - small subjects (sandwalk) are hard to read.
- The Tier 1 comparison across A–D and E is not like-for-like:
  - A–D are judged as one beat;
  - E has authored beats, and its checks know which beats are airborne or travelling.
- The judges disagree on E: realism v1 is best, v2 is worst, and the VLM says it ignores the video. Read E's column as "a different task".
- Full aggregate tables: [ground truth](video-guided-results/gt.md), [public videos](video-guided-results/e2e.md).
