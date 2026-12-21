# Video-guided motion (opt-in): does the decision model help when a 2D video comes in?

Status: experimental and **opt-in**. Nothing in the default pipeline calls it. The web UI has an optional video input
that runs A+L (or Bhd+L); see [Using it in the UI](#using-it-in-the-ui). Dances and acting compile to the same clips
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
- `layers.ts`: the optional realism layers (A+L, Bhd+L; see [Realism layers](#realism-layers-opt-in-2026-12-20));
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

## Realism layers (opt-in, 2026-12-20)

**Question:** the video modes follow the video but look much less real than the text pipeline (realism v1 A 0.351 vs
E 0.544, hard fails 1.25 vs 0.04 per clip). Does running the video motion through the text pipeline's realism layers
close that gap without losing fidelity?

### What variant A bypassed

A's clip went through the sampler's overlap lag and its sample-time anatomy projection, and nothing else:

- **Anatomy at compile:** text clips have their keys projected into the joint ranges, with clearance via keys on the
  key-to-key paths (`finalizeKeys`). A's keys were raw retargets: a hip rotated 134° past its limit, or a neck bent 292°.
  Tier 1 checks the sample before the sampler's projection, so 21 of 24 A clips failed `anatomically_impossible`.
  Those 21 fails were most of A's 1.25 hard fails per clip.
- **Easing:** every key was an `ease_in_out` stop. Every joint started and stopped together at every key. This is the
  realism judge's top flags on A: `robotic_lockstep` (85–96% of movements start in lockstep; real mocap 24%) and
  stop-go.
- **Idle:** off. It was set to 0 when the video defaults were tuned on the GT set. `frozen_holds` fired on the still
  stretches.
- **Lively, personality, secondary, coupling:** none. Personality and gait need a decision, so they do not apply to a
  video. Secondary and coupling are off by default for acting in the text pipeline too.
- **Grounding:** the jump lift from the 2D floor line had no plausibility check. In the burpee, the close-up shot of
  the floor phase read as a 48 cm "jump", so the figure hovered bent over in mid-air. Parasolturn floated on its toes.

### The layers (`src/humanoid/videoguide/layers.ts`, `variantAL` / `variantBL` in `pipeline.ts`)

| layer | level | what |
|---|---|---|
| `anatomy` | motion + keys | every video frame projected into the joint ranges (`projectFeasible`) and re-grounded before the keys are chosen, then `finalizeKeys` (clearance via keys on paths) |
| `ground` | motion | ballistic flight: an airborne run is kept only if it lasts ≤ 700 ms and the body is not folded (knees ≤ 70°, trunk ≤ 45°), and its lift is capped at the arc g T²/8 for its length; other runs are put back on the floor |
| `c1` | keys | keys where the video does not stop (its speed is above 0.4 × the local top speed, the key selector's own peak rule) are passed through with the sampler's C1 Hermite (`role: 'clear'`); keys at the video's stops, holds and the ends still stop |
| `idle` | sampling | the engine idle layer at its default strength, with the 100STYLE style idle from the prompt's style words (the text default); weight shift and posture muted between non-hold keys |
| `lively` | sampling | the lively layer's relaxed free arms, wrist follow-through and per-run posture; stance and gaze off (the video owns the feet and the head) |
| `secondary`, `coupling` | sampling | opt-in extras (preset `subtle` / coupling `on`); not in +L |

"+L" = `anatomy, ground, c1, idle, lively` (`VIDEO_LAYERS_DEFAULT`; `parseLayers('default,-idle')` etc. for
ablations). Without layers, `variantAL(v, m, [])` returns A's clip unchanged.

One engine change was needed, and the text default is unchanged by it. The idle and lively layers end with a
`clampEuler` on every joint. On a video bow (pelvis pitched 122°) that snapped the whole body upright: the bow front34
GT sequence went from 20° to 30° of error. Both specs now take an optional `keepRange: true`, set only by the video
layers. With it, `clampEulerFrom` limits the layer's own push and keeps a joint that was already out of range.
`structural-regress.ts` gives 19/19 files byte-identical to HEAD, and the eval20 scorecard is 0.580, also unchanged.

### Ground truth (14 CMU sequences × 3 reps; single-layer ablations on rep 1)

Per-frame error (deg) and paired differences (95% bootstrap CI; negative = better):

| variant | mean | trunk | head | upper arm | forearm | thigh | shin |
|---|---|---|---|---|---|---|---|
| A | 19.6 | 6.7 | 32.5 | 18.8 | 29.5 | 12.3 | 17.7 |
| **A+L** | 19.7 | 6.6 | 31.4 | 20.1 | 29.7 | 12.4 | 17.6 |
| Bhd | 18.2 | 6.7 | 18.5 | 18.8 | 29.5 | 12.3 | 17.7 |
| **Bhd+L** | 18.4 | 6.6 | 18.9 | 19.9 | 29.5 | 12.4 | 17.6 |

| pair | Δ mean [CI] | notes |
|---|---|---|
| A+L − A | **+0.2 [−0.1, 0.4]** | within the 1° budget. The upper arm costs +1.3 (idle +0.8, lively +0.5); the head improves −1.2 (anatomy) |
| Bhd+L − Bhd | +0.3 [0.0, 0.5] | |
| Bhd+L − A+L | −1.3 [−1.5, −1.1] | the head fill keeps its −12.5° head gain under the layers |
| leave-one-out vs A+L | anatomy +0.2, ground 0.0, c1 −0.1, idle −0.3 [−0.5, −0.2], lively 0.0 | n = 14 |

Timing:

- **Keys:** a true peak is 82 ms from the nearest key for A+L, against 74 ms for A, with overlapping CIs. 71% of
  peaks have a key within 100 ms, against 67%. Anatomy and ground only nudge the key choice.
- **The clip's own speed minima:** these move. The mean distance from a truth peak to the nearest clip stop is
  277 ms [222, 335] for A+L and 187 ms [142, 238] for A. Within 100 ms: 38% against 49%.
  - That is the price of `c1`: A+L without it gives 208 ms.
  - This metric is fragile. Clips with almost no qualifying stops give the 500 ms rows with CIs out to 1 s in the
    full table.

### Public videos (8 Commons clips × 3 reps)

| variant | realism v1 | realism v2 | Tier 1 | hard fails / clip (clips) | $ / clip |
|---|---|---|---|---|---|
| A | 0.351 [0.30, 0.40] | 0.323 [0.24, 0.41] | 0.72 | 1.25 (21/24) | 0 |
| D | 0.374 [0.32, 0.43] | 0.305 [0.28, 0.34] | 0.71 | 1.50 (21/24) | 0 |
| E (text pipeline) | 0.544 [0.45, 0.64] | 0.073 [0.03, 0.12] | 0.83 | 0.04 (1/24) | $0.034 |
| **A+L** | **0.684** [0.63, 0.74] | **0.472** [0.40, 0.54] | 0.78 | 0.63 (9/24) | 0 |
| **Bhd+L** | 0.668 [0.60, 0.74] | 0.452 [0.37, 0.53] | 0.80 | 0.46 (8/24) | $0.0125 |

Paired: A+L − A is +0.334 [0.27, 0.39] on v1 and +0.149 [0.09, 0.21] on v2, with −0.63 hard fails per clip. A+L − E is
+0.141 [0.02, 0.27] on v1 and +0.400 on v2.

Which layer buys what (leave-one-out from A+L; single layers on A in brackets):

| layer | Δ realism v1 when removed | Δ v2 | Δ hard fails | GT cost (deg) | verdict |
|---|---|---|---|---|---|
| c1 | **−0.272** [−0.32, −0.23] (alone on A: +0.284) | −0.139 | −0.13 | 0.1 | the main realism layer (lockstep, stop-go) |
| anatomy | −0.111 [−0.16, −0.07] (alone: +0.015) | −0.005 | **+0.88** | −0.2 (helps) | removes the `anatomically_impossible` fails (21 → 3 clips) |
| idle | −0.088 [−0.15, −0.04] (alone: +0.106) | −0.038 | 0 | 0.3 | frozen holds |
| ground | +0.048 [−0.00, 0.11] (alone: −0.056) | +0.018 | 0 | 0.0 | costs a little v1, but wins matching the video 9–0 and astra 8–2 (below) |
| lively | +0.015 [0.00, 0.03] | −0.005 | +0.13 | 0.0 | neutral: fewer limb-through-body fails, nothing else |
| + secondary | +0.077 [0.02, 0.14] | −0.002 | +0.13 | +0.1 | not in +L: v1 only, no v2 gain, more limb fails |
| + coupling | +0.017 [−0.01, 0.04] | −0.021 | +0.13 | 0.0 | not in +L |

Pairwise judges (both orders; disagreement = tie; first-named wins – second wins (ties); n = 24):

| pair | matches the video (overall) | astra overall | astra natural |
|---|---|---|---|
| A+L vs A | 7–4 (13) | **24–0** | **24–0** |
| A+L vs D | 8–9 (7) | **24–0** | **24–0** |
| Bhd+L vs A+L | 6–10 (8) | **14–3** (7) | **13–3** (8) |
| A+L vs E | – | 9–14 (1) | 11–9 (4) |
| A+L vs A+L without ground | **9–0** (15) | 8–2 (14) | 8–2 (14) |

Against the noise floor (realism per-prompt sd 0.039; astra margin ±5; about 6 of 50 astra verdicts flip on
re-judging):

- **A+L beats A and D on every realism judge.** Realism v1 +0.33 and v2 +0.15; astra 24–0.
- **A+L does not lose fidelity.**
  - It matches the video as well as A (7–4, 13 ties) and as well as direct playback D (8–9).
  - A itself lost to D 0–6 (18 ties) on matching the video, so A+L closes A's fidelity gap to D.
- **The ground layer is a fidelity win.** Matches-the-video is 9–0; it puts the burpee floor phase and the parasol
  turn back on the floor.
- **Against the text pipeline E:**
  - A+L is ahead on realism v1 (+0.14, CI above 0) and on v2 (+0.40).
  - It has more hard fails (0.63 vs 0.04).
  - Astra is a tie: overall 9–14 sits on the ±5 edge, natural is 11–9.
  - E still barely follows the video (0.10 on matching the video in the first study).
- **Bhd+L vs A+L:**
  - Bhd+L wins astra 14–3 (the head reading).
  - It is −1.3° on ground truth.
  - It ties on matching the video: 6–10 is a margin of 4, inside the noise.

### Verdict

- **The realism gap closes.**
  - A+L scores realism v1 0.684 against E's 0.544, and v2 0.472 against 0.073.
  - It costs +0.2° [−0.1, 0.4] on ground truth and nothing on matching the video.
  - Per-key timing is unchanged. The clip's own stops move by about 90 ms because of `c1`.
- **Layers that help:**
  - `c1`: realism.
  - `anatomy`: hard fails, and realism with the other layers on.
  - `idle`: realism, at 0.3° of GT cost.
  - `ground`: fidelity and astra.
- **Neutral:** `lively`.
- **Not worth it here:** `secondary` and `coupling`.
- **Recommendation:**
  - Make A+L the video-mode default. It is free.
  - Offer Bhd+L ($0.0125 per clip) when a better head is worth a decision-model call per key frame.
  - Both stay opt-in in code (`variantAL`) until that switch is made; nothing in the text pipeline changes.

### Still open

- **Hard fails are not at E's level (0.63 vs 0.04 per clip).**
  - The rest is `limb_through_body` in 9 clips: arms that MediaPipe puts through the torso, sometimes made worse by
    the pass-through interpolation.
  - The other 3 fails are in farmerwalk: `floor_penetration`, the hands below the floor in the bush-occlusion false
    crouch, and one `anatomically_impossible` neck frame.
  - Running the compile's `clearArmPaths` on the video keys made it worse: hard fails 0.63 → 0.75 and v1 0.684 →
    0.669 on rep 1, so it was left out.
- **Hands-to-floor contact is not modelled.**
  - The burpee plank and kick-back now stand on the floor (the `ground` layer).
  - But the bent-over phase still has the hands hanging a little above it.
  - Grounding on the wrists would lift the feet off the floor instead, so it is not done.
- **The false crouch behind the bush in farmerwalk is a tracking error.** No layer fixes it.
- **Timing cost of `c1`.** A future pass could stop on more keys, those near GT-style peaks, if the clip-stop metric
  matters.

Full tables: [layers results](video-guided-results/layers.md). Strips: `out/video-guided/layers/strips/<clip>.png`
(video | A | A side | A+L | A+L side | Bhd+L | D | E; not committed).

## Retargeting (2026-12-20)

The skeleton fitted to the video looked wrong in the comparison videos:
- arms reaching toward the camera;
- knees bent when the legs were straight;
- the head looking up under a neck bent forward;
- the body leaning.

The tool is `scripts/videoguide-retarget.ts`. It has these subcommands: `diag`, `gt`, `reproj`, `compare`, `overlay` and `realism`.

### Diagnosis

- **The retarget step itself loses nothing.** On the GT takes, the retargeted bone directions are exactly as wrong as
  MediaPipe's 3D landmarks. The smoothing adds no lag.
- **Most of the error is depth, not the image.** Per bone on GT (deg):

  | bone | image-plane error | depth error | depth sign wrong |
  |---|---|---|---|
  | forearm | 13 | 19 | 35% of frames |
  | shin | 5.5 | 17.6 | 36% |
  | head | 25 | 26 | 63% |

  About a third of the error is a constant bias: forearms toward the camera, shins backward, trunk toward the camera.
- **A GT-free check on real footage.** Reprojection fits a weak-perspective camera, plus one pitch per clip, to the
  posed mannequin. It measures how far the joints land from MediaPipe's 2D points, in cm on the mannequin.
  - MediaPipe's own 3D scores 3.6 cm on the 8 Commons clips.
  - The old retarget scored 5.9 (per-frame) and 6.8 (A+L).
- **What the Commons clips showed** (MediaPipe world, standing frames):
  - knees bent 15–47° on legs that are straight in the image;
  - the nose 13–27° above the ear line, which the retarget read as the head pitched back;
  - the ear centre 11–15 cm in front of the shoulders, so the neck sat at its limit;
  - neck or head out of range in 37–39% of frames;
  - the trunk tilted 5–14° toward the camera.

### What changed: `VIDEO_RETARGET` in `pipeline.ts`

This is the video path's default, used by the server too. The wire format is unchanged, and the text pipeline is
untouched. The new code is in `refine.ts` and `pipeline.ts`.

The tables in the sections above were measured with the old retarget. `retarget: RETARGET_LEGACY` reproduces them.

1. **Depth capped by the image** (`refineDetections`):
   - Each limb keeps its 2D direction (scaled per frame from MediaPipe's world-to-image fit).
   - It keeps MediaPipe's depth sign.
   - Its depth is limited to what the foreshortening allows (|dz| ≤ √(L² − r²)), with the bone length L taken from the
     clip's in-plane frames.
   - The front/back flip choice still runs on the raw detections.
2. **Head calibration from the clip.** The clip's median nose elevation above the ear line (0–25°) is taken as
   "looking straight ahead".
3. **Level for camera pitch.** The median lean of the upright, 2D-straight frames is removed (at most 25°). The low
   cameras in jj, armysquat and sandwalk fit about −12.5°.
4. **Stand the neck up.** The face's median forward offset is removed. The head keeps its orientation.

Tried and dropped:
- **Flipping leg depth signs for backward knees.** No GT gain (−0.1 [−0.3, 0.1]), no reprojection gain, and more hard fails.
- **Flipping the trunk sign when it leans back more than 35°**, aimed at the farmer walk seen from behind. GT got worse
  (+0.9 [0.1, 1.9]): the sit-getup trunk error went from 7.9 to 26.6.

### Before → after

Full tables: [video-guided-results/retarget.md](video-guided-results/retarget.md).

| | old | new |
|---|---|---|
| GT error, A (deg) | 19.6 | 18.0 (−1.6 [−2.2, −0.9]) |
| GT error, A+L (deg) | 19.7 | 17.7 (−2.1 [−2.8, −1.3]) |
| GT head (deg) | | −7.3 |
| GT shin (deg) | | −4.0 |
| GT trunk (deg) | | +1.3 |
| GT upper arm (deg) | | +1.7 |
| Commons reprojection, per-frame (cm) | 5.9 | 5.0 (−0.9 [−1.1, −0.6]) |
| Commons reprojection, A+L (cm) | 6.8 | 6.1 (−0.7 [−1.0, −0.3]) |
| knee flexion on 2D-straight legs | 21.7° | 15.8° |
| neck out of range | 37% of frames | ~5% |
| realism v1 / v2, A+L | 0.684 / 0.472 | 0.750 / 0.590 |
| Tier 1 pass rate | 0.78 | 0.83 |
| hard fails per clip | 0.62 | 0.50 |

- farmerwalk's v1 fell from 0.705 to 0.537. v2 and Tier 1 rose.
- armylunge A+L got 0.2 cm worse. The keys and layers turn the arms out; the per-frame retarget still improves.

Side-by-side videos (old | new, front and side) are made with
`npx tsx scripts/videoguide-compare-video.ts --retarget jjburpee armylunge farmerwalk --reel`. They are written to
`out/video-guided/compare/*-retarget.mp4` and `retarget-reel.mp4`, which are git-ignored.

### Still wrong

- **Depth signs.** An oracle sign would take the limb error from 18.8 to 14.2°, so this is the largest error left.
- **Hip twist** over 60° in about a quarter of the frames.
- **Back views.** farmerwalk bending down from behind still rises through a backward lean.
- **A+L loses extremes.** It is about 1 cm above the per-frame retarget, mostly from the keys (D → A +0.8 cm).
- **Overfitting risk.** The GT is our own mannequin. Every kept step was also checked on the Commons reprojection.

## ML 3D pose bake-off (Stage 0, 2026-12-20; evaluation only)

Image-based 3D pose models were run offline on the GT renders and the Commons clips, converted to MediaPipe-format
detections and scored with the metrics above (`scripts/videoguide-bakeoff.ts`; full write-up
[video-guided-results/bakeoff.md](video-guided-results/bakeoff.md)). No default changed.

- **Apple Vision 3D** (`VNDetectHumanBodyPose3DRequest`, Swift CLI `scripts/bakeoff/vision3d.swift`) beats MediaPipe on
  GT: direct 15.1 vs 21.0° (Δ −5.9 [−8.5, −3.2]), depth sign wrong 14% vs 40%, A+L 14.8 vs 17.7° (Δ −2.9 [−4.6, −0.8]);
  head, forearm and shin gain most. It is worse on the Commons reprojection guard (D 7.1 vs 5.0 cm), partly because that
  target is MediaPipe's own 2D and Vision's joints are skeletal centres, and partly because it finds no pose when the
  person walks away (farmerwalk: 41% of frames). ~96 ms/frame, Apple-only.
- **RTMW3D-x** (rtmlib, ONNX): worse than MediaPipe everywhere (direct 30.8°, head ~100° on the mannequin), 373 ms/frame.
- **SAM 3D Body**: not run; its Hugging Face checkpoints are gated (access must be requested by the user).
- The GT frames show our mannequin, so image models are out of domain there; no real-human 3D set was usable without
  an application (AIST Dance DB).

## Depth sign from a depth model (2026-12-20; evaluation only)

Depth Anything V2 Small and Video Depth Anything Small (both Apache-2.0) give a per-pixel relative depth map. Sampled
along each bone's 2D segment, it decides the bone's depth sign (`src/humanoid/videoguide/depthsign.ts`,
`scripts/videoguide-depthsign.ts`; write-up [video-guided-results/depth-sign.md](video-guided-results/depth-sign.md)).
No default changed and nothing outside the evaluation calls it.

- **Signs:** right on 95% of the GT bone-frames that point toward or away from the camera (MediaPipe: 70%), with 94%
  of them decided. Depth sign wrong falls from 40% to 18%.
- **GT error**, with the map's depth smoothed in time (`mp-dsm-v2`):
  - direct −3.4° [−5.0, −2.0];
  - D/default −1.8° [−2.7, −1.1];
  - A+L/default −1.0° [−1.9, −0.2].
  - Perfect limb signs through the same code would give −1.7° on A+L.
  - Apple Vision is still better (A+L −2.9°).
- **Regressions:**
  - head +1.7°, from the clip's lean estimate;
  - realism v1 −0.08 [−0.22, 0.02], mostly the 12-frame parasolturn;
  - hard fails +0.25 per clip (wrists into the torso on armysquat).
  - Commons reprojection is unchanged.
- Video Depth Anything is not better than the per-frame V2 model (93% vs 95%), and it is twice as slow.
- Browser path (transformers.js + `onnx-community/depth-anything-v2-small`; per-bone samples on the wire) is proposed,
  not built.

## Our own rig lifter (Stage 2, 2026-12-21; the video default)

A small temporal network trained on mocap retargeted to our rig maps MediaPipe's 2D landmarks of a clip to our rig's
3D landmarks, replacing MediaPipe's world landmarks before the track and retarget (`scripts/lifter/`,
`src/humanoid/videoguide/lifter.ts`, `src/server/lifter-runtime.ts`; write-up
[video-guided-results/lifter.md](video-guided-results/lifter.md); model `data/lifter/rig-lifter.onnx` + model card).
**The video default** (UI and `POST /api/humanoid/video`) since 2026-12-21. `lift: 'mediapipe'` gives the previous
path (MediaPipe's own 3D). If the model cannot load, the server falls back to MediaPipe's 3D with a warning; an explicit
`lift: 'rig-lifter'` returns 503 instead. The lane's "3D" line says which was used.

- **Data:** CMU (50 subjects) + 100STYLE, through random synthetic cameras and MediaPipe-like noise. **CMU subjects 13,
  113 and 143 (every GT take's subject) are held out entirely.** No Bandai, AMASS, H3.6M, Mixamo or Apple Vision data.
- **Model:** dilated TCN, 81-frame window, 3.4 M parameters, flip test-time augmentation; 13.4 MB ONNX; 0.2 ms per frame
  in onnxruntime-node (61 ms for a 300-frame clip). ~27 min of training on the Mac's GPU.
- **GT** (14 mannequin renders, MediaPipe 2D in):
  - direct 14.5° vs MediaPipe 21.0° (Δ −6.4 [−8.4, −4.7]) and Apple Vision 15.1° (Δ −0.5 [−2.5, 1.4]);
  - depth sign wrong 6% (MediaPipe 40%, Vision 14%);
  - through the retarget, A+L 14.3° vs the current product path's 17.7° (Δ −3.4 [−4.5, −2.3]) and Vision's 14.8°.
  - Head, forearm and shin gain most over MediaPipe; thigh and shin still trail Vision by ~2° direct.
- **Commons reprojection** improves (D 3.1 vs 5.0 cm, Δ −1.9 [−3.8, −0.4]); realism v1 0.74 vs 0.75, v2 0.56 vs
  0.59 (the 12-frame parasolturn GIF), Tier 1 93% vs 83%.
- Not done: a real-human 3D check (no licensed set), a UI switch back to MediaPipe's 3D (API only).

## Using it in the UI

The humanoid page (`/humanoid.html`) has an optional **🎞 Video** button next to the prompt. You can also drop a file on the
viewport. With no video chosen, the text flow is unchanged.

**How:**
1. Pick an mp4, webm, mov or (animated) gif. The page shows a small copy of the source in the corner of the viewport.
2. Optionally type a prompt. With a video, the prompt only names the run and drives the style idle: style words such as
   "tired" or "proud" set the idle layer, as in the text pipeline. "Style idle: off" turns that off.
3. Press **Generate**. The status line and the viewport badge show the progress: loading the tracker, then
   "Tracking 120/300 frames in your browser…", then "Building keys + realism layers…". The clip plays with the source
   video beside it, synced to the clip's time (a GIF plays on its own). The lane shows how the clip was made: frames,
   tracking time, the keys on a time bar, the layers and the head fill.
4. **Head fill** (off by default; stored in `localStorage` `motion-arbiter.humanoid.videoHeadFill`):
   - Off = **A+L**: code keys plus the realism layers. Free.
   - On = **Bhd+L**: the page first shows A+L, then sends crops of the person at the key frames. The server reads the
     head at each crop with the decision model, and the head-filled clip replaces A+L.
   - If the head fill fails, A+L stays on screen with the error.
5. Choosing a new prompt re-uses the tracking of the same file; only the server step runs again.
6. ✕ removes the video and returns to the text flow.

**Limits:**
- At most the first 30 s are tracked. The page says so for a longer file, and refuses files over 10 minutes or 500 MB.
- Frames are sampled at 25 fps (the evaluation's rate; a GIF keeps its own frames and times) and downscaled to at most
  720 px tall.
- One person. Fewer than 20% of frames with a person (or under 5 frames) is an error: "No person found in the video."
- A file the browser cannot decode is reported as unreadable, and a non-video file as "not a video".
- GIFs need the browser's `ImageDecoder` (Chrome, Edge).
- Tracking is facing `auto` (MediaPipe's own front/back reading), not the `camera` prior some evaluation clips used.

**Where the data goes (privacy):**
- **The video never leaves the browser.** MediaPipe Pose Landmarker (Apache-2.0, `@mediapipe/tasks-vision` 1.4.0, the
  heavy model the scripts use, CPU delegate, the scripts' thresholds) runs in the page.
- **Its files come from our own server**, not a CDN, at `GET /api/humanoid/mp/<file>`:
  - the wasm (`vision_wasm_internal.{js,wasm}`, 14.8 MB, from `node_modules/@mediapipe/tasks-vision/wasm`, not
    committed);
  - the model (`pose_landmarker_heavy.task`, 30.7 MB, in `out/imagekeys/models/`, git-ignored). The server downloads it
    once from Google's model bucket if it is missing, as the scripts do.
  - Only these names are served (a whitelist).
- **A+L:** `POST /api/humanoid/video` gets only the landmarks: 33 world and 33 image points per frame, about 0.6 MB for
  12 s. The request must be JSON (a video upload gets 415), and the body is capped at 24 MB. The server keeps nothing
  from the request.
- **Head fill (Bhd+L)** also sends one JPEG crop of the person per key frame (about 20-35 crops, cut in the page around
  the detected landmarks).
  - The server checks each crop is a JPEG of one of the clip's key frames, then decodes and re-encodes it in memory.
  - It sends each crop to the OpenAI Decisions API with the server's key, one call per key frame: the 19-question
    bins reading, of which only the head is used.
  - Nothing is written to disk. The key never reaches the page.
- **Cost:** A+L is $0. Bhd+L was $0.0142 (33 key frames) for the 12 s burpee clip and $0.0105 (22) for the 14 s lunge
  clip, about the $0.0125 per clip of the evaluation.
- **Judging:** a video run gets the free code judges only: Tier 1 physics checks and the realism models. The score shown
  is the mean of realism v2 and the Tier 1 pass rate, capped at 0.5 on a hard fail. There is no decision-model or LLM
  judge, no learner update, no feedback revision and no rating panel.

**Timings** (headless Chrome on this machine, CPU delegate):

| clip | frames | tracking | ms / frame | server (A+L) | head fill | total A+L |
|---|---|---|---|---|---|---|
| jjburpee, 12 s, 640×480 mp4 | 300 | 43-45 s | 144-149 | 0.6-0.7 s | +7.6 s | 44-46 s |
| armylunge, 14 s, 1920×1080 webm | 350 | 71.5 s | 204 | – | +8 s | – |
| parasolturn, 12-frame gif | 12 | 1.3 s | 105 | 0.1 s | – | 3 s |

- Tracking takes about 3.6 s per second of video at 25 fps, more for a 1080p source because of the decode and seek.
- `?mpDelegate=GPU` on the page URL uses MediaPipe's GPU delegate: 83 ms per frame (25 s for the 12 s clip). It is not
  the default because the evaluation numbers were measured with the CPU delegate; its landmarks differ slightly (32 keys
  instead of 33 on the burpee).

Code:
- page: `src/app/humanoid/video.ts` and the video section of `src/app/humanoid/main.ts`;
- server: `src/server/video.ts`;
- shared wire format and limits: `src/humanoid/videoguide/wire.ts`;
- tests: `tests/server/video.test.ts`.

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
# realism layers (needs the e2e clips and the GT dets above)
npx tsx scripts/videoguide-layers.ts gt --yes --reps 1,2,3
npx tsx scripts/videoguide-layers.ts run --yes --reps 1,2,3
npx tsx scripts/videoguide-layers.ts judge --yes --reps 1,2,3 && npx tsx scripts/videoguide-layers.ts report
npx tsx scripts/videoguide-layers.ts strips
# retargeting (needs the same dets)
npx tsx scripts/videoguide-retarget.ts diag && npx tsx scripts/videoguide-retarget.ts gt && npx tsx scripts/videoguide-retarget.ts reproj
npx tsx scripts/videoguide-retarget.ts compare --a bvh --b default && npx tsx scripts/videoguide-retarget.ts overlay
# ML bake-off (venv, weights and runners: video-guided-results/bakeoff.md "Reproduce")
npx tsx scripts/videoguide-bakeoff.ts manifest && npx tsx scripts/videoguide-bakeoff.ts convert && npx tsx scripts/videoguide-bakeoff.ts gt
npx tsx scripts/videoguide-bakeoff.ts reproj && npx tsx scripts/videoguide-bakeoff.ts report
# rig lifter (venv, data, training, evaluation: video-guided-results/lifter.md "Reproduce")
npx tsx scripts/lifter/make-data.ts && out/lifter/venv/bin/python -I scripts/lifter/train.py --name e1 --steps 20000
FLIP=1 sh scripts/lifter/eval-run.sh e1 best.pt e1flip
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

Rig lifter training data (`data/lifter/rig-lifter.onnx`): CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu; NSF EIA-0196217), all subjects except 13, 113 and 143; and 100STYLE, "The 100STYLE Dataset - Ian Mason", CC BY 4.0 (Zenodo 8127870; Mason, Starke, Komura, "Real-Time Style Modelling of Human Locomotion via Feature-Wise Transformations and Local Motion Phases", 2022).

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
- Full aggregate tables: [ground truth](video-guided-results/gt.md), [public videos](video-guided-results/e2e.md), [retargeting](video-guided-results/retarget.md).
