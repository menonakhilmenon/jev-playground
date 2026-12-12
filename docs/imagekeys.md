# Image-generated keyframes: feasibility probe

**Question.** Can an image model draw the key poses of an animation, with the pose extracted from each image and the
decision model plus LLMs turning those keys into a full clip (which parts move, timing, easing, holds), while our
engine does the in-betweens?

**Short answer.** It works end to end, cheaply: about **$0.04 per clip**, with images making up about 85% of the cost.
It is slow: **35 to 70 s per clip**, sequential, with images taking about 60% of that. Per-key pose fidelity is the
weak link. The best extractor misses each bone by **23° on average** on ground truth (p90 52°). Edit-chaining also
lets extraction errors drift from key to key.

On 4 prompts with real mocap counterparts, the image-keys clips match or slightly beat the library pipeline on the
scorecard (0.535 vs 0.507) and the realism judge (0.47 vs 0.40). They are clearly worse on Tier 1 physics (0.75 vs
0.97). The sample is small and the variance is high.

**Recommendation:** use image keys as an **offline pose-library expander and a high-quality offline mode**, not as a
live path. Details are at the end.

All numbers below were measured on 2026-12-12. Total probe spend was **$1.17** (29 generated images, about 200
Decisions/Responses calls), from `out/imagekeys/spend.json`.

## Code

| path | what |
|---|---|
| `src/humanoid/imagekeys/images.ts` | Images API client (generations + edits, JSON body), cost from `usage`, house style prompts |
| `src/humanoid/imagekeys/landmarks.ts` | MediaPipe 33 landmarks → our frame; front/back fix (`faceCamera`); landmark sets → **synthetic flat BVH → `retargetBvh`** (the mocap retargeter, reused unchanged) |
| `src/humanoid/imagekeys/mediapipe.ts` | MediaPipe Pose Landmarker in headless Chrome (Playwright `channel: 'chrome'`), CDN + downloaded model |
| `src/humanoid/imagekeys/bins.ts` | 19-parameter pose parametrization; Decisions angle-bin questions; distribution → probability-weighted angle + confidence; params ↔ joints |
| `src/humanoid/imagekeys/extract.ts` | Extractors: `mediapipe`, `bins` (Decisions), `library` (Decisions, nearest library pose), `vlm` (Responses JSON), `hybrid` |
| `src/humanoid/imagekeys/accuracy.ts` | Per-bone direction error in the pelvis-yaw-removed body frame, plus a mirrored (L/R) check |
| `src/humanoid/imagekeys/assemble.ts` | Keys → `HumanoidClip` (held parts, Fitts timing, easing/overshoot, hold, library hold cycles, `clearArmPaths`, overlap lag, idle) |
| `src/humanoid/imagekeys/pipeline.ts` | End to end: plan → edit-chained images → hybrid extraction → per-key Decisions → clip |
| `src/humanoid/imagekeys/ledger.ts` | Spend ledger with a budget guard, plus a one-pose clip helper for the capturer |
| `scripts/imagekeys-images.ts` | Step 1: model comparison, text-only vs edit |
| `scripts/imagekeys-extract-eval.ts` | Step 2: ground-truth extraction accuracy (`--sheet` for the visual check) |
| `scripts/imagekeys-on-generated.ts` | Step 2b: extractors on generated images, rendered side by side |
| `scripts/imagekeys-demo.ts` | Step 3: end to end vs the library pipeline (`--prompt "..."` for free text) |
| `tests/humanoid/imagekeys.test.ts` | 17 unit tests: bins → angle, params round trip, landmark mapping + retarget round trip, front/back fix, clip assembly, image cost |

Every paid script prints an estimate and stops unless `--yes` is given. Results are cached, so rescoring is free.

## 1. Image models: verified behaviour

The Images API was verified live on this account. The pricing is from developers.openai.com (pricing page, read
2026-12-12): image input $8/1M tokens, text input $5/1M, image output $30/1M, the same for the gpt-image-2, 2.5 and 2.6
families. Cost is computed from each response's `usage`, which includes the text/image token split.

| model (low quality, 1024x1536) | output tokens | $ / generation | latency (5 parallel) | look |
|---|---|---|---|---|
| gpt-image-2 (marked deprecated) | 158 | $0.0053 | 42 s | good |
| gpt-image-2.5-flare | 158 | $0.0053 | 36 s | good |
| gpt-image-2.5-sunburst | 158 | $0.0053 | 42 s | good |
| gpt-image-2.6-flare | 664 | $0.0205 | 23 s | slightly crisper |
| gpt-image-2.6-sunburst | 664 | $0.0205 | 36 s | slightly crisper |

All 5 models drew the same correct pose (right hand raised, from the mannequin's own point of view) at the same
quality for this use. The 2.6 models bill about 4x more output tokens at "low". **Chosen: gpt-image-2.5-flare, low,
1024x1536.** I did not test smaller sizes: at $0.005 to $0.011 an image, size is not the cost driver.

Verified API behaviour:

- **Edits** are `POST /v1/images/edits` with a JSON body, `images: [{ image_url: "data:image/png;base64,..." }]`
  (multipart is not needed).
- A 512x768 input render costs **704 image input tokens**. A low 1024x1536 edit totals **$0.0109** (810 in / 158 out).
- Edit latency is **10.7 s mean** (20 sequential edits, 8.7 to 18.5 s). Text-only generation took 15 to 42 s when run in
  parallel.
- Output is always `b64_json`. No URL or revised prompt is returned.
- `input_fidelity` is not sent (the docs say to omit it for gpt-image-2).

**Text-only vs edit** (4 key poses each; `out/imagekeys/images/compare-text-vs-edit.png`):

- **Text-only** gives a beautiful photographic wooden mannequin. Anatomy and the poses were right in 4/4: wave, deep
  bow, sitting on the floor with legs out, arms overhead yawning. It is **always a straight front view**: the
  "three-quarter view" instruction was ignored 9/9 times. It is a different figure from ours (proportions, featureless
  head) and the framing varies.
- **Edit from our render** redraws **our** mannequin: same proportions, face, floor grid, camera angle and framing. The
  pose is still right in 4/4. That is the consistency we need, and the extraction then sees a figure with our bone
  lengths. **Edit is the clear choice** for chained keys, at about 2x the cost ($0.011 vs $0.005).

## 2. Pose extraction accuracy (ground truth)

Setup: 30 renders of our mannequin (front34, 512x768) in known poses, 18 random pose-library combinations and 12 real
mocap frames (the most extreme frame of 12 different clips). Error is the angle between the true and extracted bone
directions, in each pose's pelvis-yaw-removed body frame. Report: `out/imagekeys/extract/report.md`. Visual check:
`out/imagekeys/extract/sheet.png`.

### All 30 poses: mean / p90 error, degrees

| method | mean | p90 | trunk | head | upper arm | forearm | thigh | shin | mirrored | latency | $ / image |
|---|---|---|---|---|---|---|---|---|---|---|---|
| rest pose (do nothing) | 43.5 | 120 | 12.4/24 | 18.1/40 | 57.5/125 | 92.7/147 | 27.9/88 | 23.9/82 | 0 | – | – |
| oracle bins (true params snapped to bins) | 11.2 | 22 | 7.0/20 | 12.1/28 | 11.3/17 | 11.0/16 | 9.1/23 | 14.9/33 | 0 | – | – |
| (a) MediaPipe → retarget | 27.0 | 62 | 11.9/17 | 37.5/56 | 30.2/66 | 37.9/70 | 19.5/48 | 22.9/42 | 1/30 | 0.5 s | 0 |
| (b) Decisions angle bins | 27.5 | 60 | **8.8**/17 | **13.8**/28 | 36.6/77 | 53.1/119 | 17.6/49 | 18.7/40 | 2/30 | 0.76 s | $0.0005 |
| (c) Decisions nearest library pose | 31.3 | 82 | 10.6/24 | 17.6/40 | 41.3/82 | 52.0/99 | 25.4/77 | 23.5/59 | **6/30** | 0.59 s | $0.0002 |
| (d) VLM JSON (gpt-5.5, effort low) | 26.2 | 55 | 9.4/20 | 14.4/23 | 31.4/50 | 51.8/113 | 17.1/30 | 18.6/44 | 2/30 | 7.8 s | $0.020 |
| **hybrid: (a) arms + (b) trunk/head/legs** | **23.1** | **52** | 8.8/17 | 13.8/28 | 30.2/66 | **37.8**/70 | 17.6/49 | 18.7/40 | 0/30 | 0.78 s | $0.0005 |

Library combos only: hybrid 24.6, MediaPipe 30.6, bins 27.4, VLM 27.4. Mocap frames only: hybrid **20.9**, MediaPipe 21.6,
bins 27.5, VLM 24.2. Natural poses are easier for MediaPipe than random library combinations.

**Findings**

- **No single method is good everywhere.** MediaPipe is geometric and wins on arms, but it is poor on the head and
  unreliable on torso lean. The decision model's angle bins win on trunk, head and leg flexion (it reads "bowing",
  "sitting" or "knees bent" well) but are poor at 3D arm directions. The hybrid combines the two and is the best
  (23.1°). It is cheap ($0.0005) and fast (0.8 s, the MediaPipe and Decisions calls run in parallel).
- **The decision model stays central** in the hybrid: 19 choice questions per image (arm elevation and azimuth bins,
  thigh flexion/spread, knee, torso lean/side/twist, head pitch/yaw). Each distribution becomes a probability-weighted
  angle: the expectation for linear parameters, a weighted circular mean for azimuths. The confidence is 1 minus the
  normalized spread. With 6 azimuth bins the forearm error was 64°. Adding "in toward the midline" and "back and in"
  bins brought it to 53°, but forearm azimuth stays the decision model's weakest answer: it over-picks "out".
- **The bin parametrization is not the bottleneck.** Snapping the true parameters to bins costs only 11° (the oracle
  row). The gap to 27° is reading error.
- **Nearest library pose (c)** is the worst. It is quantized to the library and confuses left and right most often
  (6/30 estimates are closer to the mirrored pose).
- **The VLM (d)** is only slightly better than the bins, at 40x the cost and 10x the latency. It is not worth it.
- **MediaPipe front/back confusion.** It read **14/30** of our renders, and the generated text-only images, as back
  views: depth was mirrored and left and right swapped. That projects to the same 2D image, and a faceless or
  near-faceless mannequin gives it no cue. Because every key image is a front or three-quarter view by construction,
  `faceCamera` flips depth and swaps the labels whenever the solved facing points away from the camera. Without this
  fix every MediaPipe pose was mirrored. MediaPipe also gets no head orientation from a featureless head (37° head
  error), so the hybrid takes the head from the bins.
- **Depth ambiguity** is the dominant remaining error: forearms pointing toward or away from the camera, and arms in
  front of vs beside the body. p90 errors of 50 to 70° are almost all depth flips of one forearm.

**On generated images** (`out/imagekeys/generated/sheet.png`, 8 images):

- All extractors recover the gist: wave, bow, sitting with legs out, arms overhead.
- MediaPipe alone failed badly once: the text-only "sitting on the floor" image came out as a floating crouch. The
  hybrid fixes it, because the legs come from the bins.
- Edit images (our mannequin) extract more reliably than text-only images (a different figure with a featureless head).

## 3. End to end

`runImageKeys(prompt)`:

1. **LLM** (gpt-5.5, effort low) plans 2 to 5 key poses as full-body, one-sentence descriptions.
2. For each key:
   1. The **image model** edits our render of the previous extracted key (rest pose for key 1).
   2. **Hybrid extraction** reads the pose from the new image.
   3. **One Decisions call** sees the previous and current key images and answers:
      - 5 predicates: does the head / torso / left arm / right arm / legs actually change? A part with P < 0.5 holds
        the previous key's joints, which also removes extraction jitter.
      - Choices for tempo, easing (including anticipation/overshoot), hold, and a hold cycle (none, wave left/right/both,
        nod, shake head). The cycle reuses the library's mocap-timed oscillations.
3. `assembleClip` builds the keys with the engine's timing rules: Fitts-style `transitionMs`, `holdMs`, overshoot keys
   and `clearArmPaths`. The sampler adds the in-betweens, overlap lag and the idle layer.

Clips are compared with the library pipeline: the cached decisions in `data/quality/decisions.json`, run through
`compileClip`. Both are scored without decisions for Tier 1, the realism tree judge (`judgeRealism`), and the
scorecard (`comparePrompt` and `promptScore` against the real clip, with the same pose pool as
`scripts/quality-scorecard.ts`). Report: `out/imagekeys/demo/report.md`.

| prompt | keys | Tier 1 IK / lib | realism IK / lib (real) | scorecard IK / lib | nearest-real pose dev, deg IK / lib | $ / clip | wall |
|---|---|---|---|---|---|---|---|
| Waves goodbye happily | 2 | 0.63 / 1.00 | 0.18 / **0.69** (0.90) | **0.44** / 0.39 | 10.6 / 9.0 | $0.026 | 34 s |
| Bows | 3 | 0.88 / 1.00 | **0.50** / 0.21 (0.90) | **0.62** / 0.59 | 7.5 / 8.8 | $0.038 | 44 s |
| Stretches and yawns | 4 | 0.75 / 1.00 | 0.56 / **0.64** (0.82) | **0.55** / 0.53 | 12.6 / 11.8 | $0.051 | 71 s |
| Sits down, then gets up | 4 | 0.75 / 0.88 | **0.64** / 0.06 (0.88) | 0.52 / 0.52 | 9.9 / 13.2 | $0.051 | 60 s |
| **mean** | 3.25 | **0.75 / 0.97** | **0.47 / 0.40** | **0.535 / 0.507** | 10.2 / 10.7 | **$0.042** | **52 s** |

Side-by-side sheets: `out/imagekeys/demo/<id>/sheet.png`. The rows are generated key images, extracted pose renders,
the image-keys clip, the library pipeline and the real mocap.

**What works**

- **The image model draws good, varied, specific keys.** Examples: an asymmetric stretch with the weight on one leg, a
  rise from a chair leaning over the knees, a raised wave hand with the other arm out for balance. The library cannot
  express these, and they are closer to how real people move: nearest-real pose deviation is about the same or better,
  and realism is higher on bow and sit.
- **The predicates do useful work.** Example: "Bows" key 1 (a redundant "stand upright" key from the planner) was held
  on 4/5 parts, so it costs nothing visually. Real changes are kept.
- **The choices are sensible.** Slow/long for bows, snappy/overshoot with a `wave_right_hand` cycle for a happy
  goodbye, slow for the stretch.

**What does not**

- **Tier 1 regressions:** balance and foot sliding on 3/4 clips, smoothness on 1. Extracted poses are not balanced:
  - In a bow the image's pelvis shifts back, but our extracted pelvis stays over the feet.
  - Small differences in leg extraction between keys move the planted feet.

  The library poses are hand-authored to be grounded and balanced. A balance/foot-lock pass (keep stance-foot
  positions fixed with leg IK, shift the pelvis back over the support) would be required before shipping. That pass
  is engine work, independent of images.
- **Drift through edit-chaining.** Each edit starts from our render of the previous *extracted* pose, so extraction
  errors feed into the next image. Example: "Waves goodbye happily" key 2 gained a wide stance and a leaning torso.
  - Chaining from the previous *generated image* would hold the image model's figure but lose our framing.
  - A middle ground: send both our render and the original rest render, and ask for "the same figure as image 2".
- **Level changes.** The image model drew "sits down" as a chair-sit without a chair. The extraction lost the deep knee
  bend, giving an asymmetric half-lunge, so the clip never reaches a convincing seat. The library's via-squat path
  does this better.
- **Latency.** Images take 10 to 12 s each and are sequential by construction (each key edits the previous one),
  giving 35 to 70 s per clip. The library pipeline takes about 2 s. Images cannot run in parallel without giving up
  chaining.

### Cost and latency per clip (mean of 4, 3.25 keys)

| stage | calls | $ | latency |
|---|---|---|---|
| plan (Responses, gpt-5.5) | 1 | 0.0021 | 3.5 s |
| image edits (gpt-image-2.5-flare, low) | 3.25 | **0.0359** | **30 s** |
| extraction (MediaPipe + Decisions bins) | 3.25 | 0.0019 | 5.9 s |
| key decisions (Decisions, 2 images) | 3.25 | 0.0015 | 10.1 s |
| **total** | | **$0.042** | **52 s wall** |

For comparison, the library pipeline costs about $0.002 per prompt (planner + router, from the decisions recording)
and takes about 2 s. The gpt-image-2.6 models would add about $0.05 per clip. The VLM extractor would add $0.065 per
clip for no accuracy gain.

## Recommendation

1. **Not a live path.** At 35 to 70 s and with Tier 1 regressions it cannot replace the library pipeline for
   interactive prompts. The quality gain (+0.03 scorecard, +0.07 realism) is within the noise of 4 prompts.
2. **Yes, as an offline pose-library expander.** This is the strongest use. Generate key images for actions the
   library lacks (stretch variants, rising from a chair, curtsy, cupping the hands to call). Extract them with the
   hybrid, then have a human or the realism/Tier 1 judges accept them into `poses.ts` as new named part poses. The
   decision model then picks them at runtime for free, and the authoring cost is about $0.01 per pose.
3. **Optional offline high-quality mode** (e.g. a "render with image keys" button that runs in the background) once two
   prerequisites land: a balance/foot-lock pass in the engine, and less drift (see above).
4. **Do not use the VLM extractor**, and do not use library-pose classification for extraction. The hybrid is the
   right extractor.

## How it would plug into the server and dashboard

- **Server:** a background job endpoint, e.g. `POST /humanoid/imagekeys {prompt}` → job id. It calls
  `runImageKeys(prompt, { mp, capturer, onSpend })` from `src/humanoid/imagekeys/pipeline.ts`, keeping one
  `createPoseLandmarker()` and one `createCapturer()` alive. It streams progress per key (image, extracted render,
  decisions) and returns the `CompiledClip`.

  The clip is an ordinary `HumanoidClip` with `lagMs` and `idle`, so the existing render page, judges, scorecard and
  learner accept it unchanged.
- **Dashboard:** a per-key strip of generated image | extracted pose, with the decision probabilities (held parts,
  tempo/easing/hold/cycle) and a "promote pose to library" action for the expander workflow.
- **Learner:** the key-decision questions use the same option sets as the library beats (`TEMPOS`, `EASINGS`, `HOLDS`),
  so the existing bandit and reward plumbing could score them per key.

## Licences and dependencies

No npm dependencies were added.

- **@mediapipe/tasks-vision 1.4.0** (Apache-2.0, verified in its npm package.json) is loaded from the jsDelivr CDN
  inside the Playwright page.
- **pose_landmarker_heavy.task** comes from Google's `mediapipe-models` bucket. Its licence is Apache-2.0 per the
  MediaPipe model card; I did not re-verify it here. It is downloaded on first use into
  `out/imagekeys/models/` (not committed).
- Generated images are kept under `out/imagekeys/` only.

## Reproduce

```sh
npx tsx scripts/imagekeys-images.ts --models --yes                      # ~$0.06
npx tsx scripts/imagekeys-images.ts --compare --model gpt-image-2.5-flare --yes   # ~$0.07
npx tsx scripts/imagekeys-extract-eval.ts --yes --sheet                 # ~$0.65 with the VLM; --methods mediapipe,bins,library ~$0.02
npx tsx scripts/imagekeys-on-generated.ts --yes                         # ~$0.17
npx tsx scripts/imagekeys-demo.ts --yes                                 # ~$0.17 for the 4 prompts; cached runs rescored free
npx vitest run tests/humanoid/imagekeys.test.ts
```
