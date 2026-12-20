# Depth sign from a monocular depth model (2026-12-20; evaluation only)

**Question:** MediaPipe gets each bone's image-plane direction right, and the retarget already bounds each bone's |depth|
by its 2D foreshortening, but MediaPipe's depth **sign** is wrong on 40% of the GT bone-frames that point toward or
away from the camera. Does a per-pixel depth map fix the sign?

**Answer:** partly. The depth map decides the sign right on 95% of those bone-frames (MediaPipe: 70% on the same ones).
It halves the sign errors and lowers GT error at every stage:
- direct (MediaPipe's own 3D): −3.4°;
- the retarget, every frame: −1.8°;
- the product path: −1.0° [−1.9, −0.2].

Commons reprojection is unchanged. Realism does not improve, and hard fails go up by 0.25 per clip. Apple Vision 3D is
still better on GT. **Not wired into the video path; no default changed.**

Tools:
- `scripts/videoguide-depthsign.ts`;
- `scripts/bakeoff/depth_run.py` and `scripts/bakeoff/depth_overlay.py`;
- `src/humanoid/videoguide/depthsign.ts` (pure; tested in `tests/humanoid/videoguide-depthsign.test.ts`);
- scoring by the bake-off harness (`scripts/videoguide-bakeoff.ts`).

Full tables: [depth-sign-tables.md](depth-sign-tables.md). Weights, venv, depth maps and videos live in
`out/bakeoff/` (git-ignored). Licences, sources and sha256 are in `out/bakeoff/MODELS.md`.

## Models (licences checked 2026-12-20; not legal advice)

| model | source | licence | runner | speed (this Mac, M3 Max, PyTorch MPS) |
|---|---|---|---|---|
| Depth Anything V2 Small (25M) | HF `depth-anything/Depth-Anything-V2-Small-hf` (not gated) | Apache-2.0 (model card). V2 Base/Large are CC-BY-NC-4.0 | transformers 5.27.1 (Apache-2.0), `AutoModelForDepthEstimation`, per frame | ~105–125 ms/frame alone; 173 mean over all clips while other jobs ran |
| Video Depth Anything Small (28M) | HF `depth-anything/Video-Depth-Anything-Small` (not gated); code from the official repo `DepthAnything/Video-Depth-Anything` @4f5ae23 | Apache-2.0 (model card and repo LICENSE; the README says Small is Apache-2.0, Base/Large are CC-BY-NC-4.0) | repo `VideoDepthAnything.infer_video_depth`, fp32 (its fp16 autocast path targets CUDA), no xformers | ~180–270 ms/frame alone; 319 mean (158–591) under load |

Both output relative inverse depth (disparity), which is affine-invariant. Only orderings and relative differences are
used.

## Method

1. **Samples** (`depth_run.py`). Each frame's map is computed and saved (longest side ≤ 640 px). It is then sampled
   at MediaPipe's 2D landmarks:
   - patch medians at the 33 landmarks;
   - 11 patch medians along each bone's 2D segment (trunk, upper arms, forearms, thighs, shins, shoulder and hip widths).
   - Only foreground pixels are used. Foreground = pixels of the padded person box nearer than halfway between the
     body (torso patches) and the background (the box's top, left and right edges).
   - A first version used an Otsu split of the box. On jjburpee it split the floor from everything else and dropped the
     person; only 21% of bone-frames were decided. The midpoint rule gives 70%.
2. **Decision** (`decideSigns`). Per bone and frame, fit a line to the disparity along the segment, normalized by the
   frame's body disparity range. The sign of the slope gives the decision: positive = the child is nearer. Confidence
   = slope / standard error, pooled over ±1 frame.
3. **Front/back.** The track may take a frame's mirrored twin (`chooseFlips`). The depth belongs to the image points,
   so the sign has to be applied after that choice. Frames the track would mirror are mirrored first (labels swapped,
   z negated, image labels too), then corrected.
   - Applied before the mirror, it negated every correction on 30–90% of the frames of some GT sequences.
   - The track still re-flips 0–8 frames per sequence.
4. **Variants.** Each produces MediaPipe-format detections (`out/bakeoff/dets/<variant>/`), scored by the bake-off
   harness unchanged:
   - `dsign`: keep MediaPipe's |dz| per bone; flip its sign where confidence ≥ 3 and the map disagrees.
   - `dfit`: replace each bone's dz by k × slope. k is fitted per frame, sign-free: summed |dz| = k × summed |slope|.
   - `dsm` (recommended form, `DEPTH_SIGN_DEFAULT`): `dfit` on the limbs, with each bone's dz series Gaussian-smoothed
     in time (σ 200 ms; clips under ~7 fps are not smoothed).
   - `-limbs`: the trunk keeps MediaPipe's sign.
   - Positions are rebuilt down the tree; only z changes.

## Sign decisions vs GT (14 GT sequences, bone-frames with true |z| > 0.35, track labels)

| bone | n | MediaPipe | V2, conf ≥ 0 (all) | V2, conf ≥ 3 (acc / coverage) | V2, conf ≥ 6 | VDA, conf ≥ 3 |
|---|---|---|---|---|---|---|
| upper arm L / R | 479 / 354 | 58 / 75% | 90 / 81% | 93% / 92%, 88% / 86% | 94 / 90% | 92 / 76% |
| forearm L / R | 751 / 722 | 52 / 96% | 93 / 96% | 97% / 93%, 98% / 95% | 98 / 99% | 94 / 91% |
| thigh L / R | 315 / 311 | 93 / 79% | 93 / 89% | 95% / 97%, 94% / 89% | 97 / 97% | 93 / 92% |
| shin L / R | 1285 / 886 | 57 / 67% | 93 / 93% | 95% / 95%, 95% / 97% | 95 / 95% | 96 / 97% |
| trunk | 342 | 95% | 95% | 97% / 90% | 98% | 96% |
| **all** | 5445 | **70%** | 92% | **95% / 94%** | 96% / 87% | 93% / 92% |

At confidence ≥ 3, V2 fixes 1435 of MediaPipe's 1626 wrong bone-frames. It breaks 165 that MediaPipe had right, a net
of +1270, which is the best threshold (curve in the tables).
- The weakest bone is the right upper arm (88%), often foreshortened against the torso.
- Video Depth Anything is temporally smoother but not more often right: 93% vs 95%, and more new errors (240 vs 165).

## GT (14 CMU sequences on our mannequin), paired vs MediaPipe, 95% bootstrap CI

| variant | direct Δ mean | D/default Δ mean | A+L/default Δ mean (product path) | depth sign wrong, direct | A+L Δ head |
|---|---|---|---|---|---|
| MediaPipe (absolute) | 21.0° | 17.9° | 17.7° | 40% | |
| dsign-v2-limbs | −2.4 [−4.0, −1.1] | −1.1 [−2.0, −0.3] | −0.6 [−1.4, 0.2] | 20% | +1.1 |
| dfit-v2-limbs | −2.5 [−4.1, −1.1] | −1.5 [−2.3, −0.8] | −0.8 [−1.5, −0.2] | 20% | +1.5 |
| **dsm-v2** | **−3.4 [−5.0, −2.0]** | **−1.8 [−2.7, −1.1]** | **−1.0 [−1.9, −0.2]** | **18%** | +1.7 [0.2, 3.1] |
| dsm-vda | −2.9 [−4.4, −1.6] | −1.4 [−2.3, −0.7] | −0.7 [−1.6, 0.2] | 18% | +2.8 |
| oracle (GT limb signs, same code) | −4.8 [−6.3, −3.6] | −2.7 [−3.6, −1.9] | −1.7 [−2.6, −0.9] | 12% | +1.9 |
| Apple Vision 3D (bake-off) | −5.9 [−8.5, −3.2] | −4.0 [−6.0, −1.9] | −2.9 [−4.6, −0.8] | 14% | −7.7 |

Absolute values:
- dsm-v2: 17.6° direct (14.9° without the head), 16.0° D/default, 16.6° A+L/default.
- Vision: 15.1 (13.9), 13.9 and 14.8°.

Per-group gains for dsm-v2:
- **Direct:** upper arm −4.5°, forearm −5.4°, thigh −3.0°, shin −3.6°.
- **Product path (A+L/default):**
  - forearm −2.5 [−4.5, −0.8];
  - shin −1.2 [−2.1, −0.5];
  - upper arm −1.9 [−4.2, 0.2], not significant;
  - head +1.7 [0.2, 3.1], worse.

Depth sign wrong (direct, per group), dsm-v2 vs MediaPipe vs Vision:

| | upper arm | forearm | thigh | shin | head |
|---|---|---|---|---|---|
| dsm-v2 | 6% | 9% | 5% | 15% | 61% |
| MediaPipe | 34% | 37% | 16% | 41% | 60% |
| Vision | 16% | 13% | 28% | 5% | 19% |

dsm-v2 is better than Vision on the arms and thighs. It is worse on the shins and the head (head is untouched).

**Why the gain shrinks through the retarget.** Even perfect limb signs through this code gain only 2.7° (D) and 1.7°
(A+L); the depth model gets about 60% of that.
- The default retarget already caps |depth| by the foreshortening, so a wrong sign on a nearly in-plane bone costs
  little.
- The remaining error is magnitude, head and hip twist.

**Why the head gets worse.** The head itself is not changed. The new leg depths change the clip's lean estimate
(`refine.ts` level): it drops by up to 3.5° on GT, 6° on armylunge. That tilts the whole head calibration. The oracle
shows the same +1.9°.

**Tried and dropped:**
- flipping only bones that MediaPipe or the 2D foreshortening says are well out of the image plane (≥ 0.2–0.5): this
  removes the gain, because the useful flips are on bones MediaPipe reads as nearly in-plane;
- using the foreshortening bound as the magnitude (`dfore`): no better than `dfit`;
- a temporal sign Viterbi (switch cost 3 or 8): GT unchanged, realism not fixed;
- one depth scale per clip: no better;
- including the trunk: its sign is already 95% right in MediaPipe, and changing it worsens head and trunk in D/default.

## Commons reprojection (8 clips; regression guard, cm; target = MediaPipe 2D)

| | MediaPipe | dsm-v2 | dsm-vda | dsign-v2-limbs | Vision |
|---|---|---|---|---|---|
| D/default | 5.0 | 5.1 (Δ 0.0 [−0.4, 0.2]) | 5.9 (Δ +0.8 [−0.1, 2.5]) | 5.1 (+0.1 [0.0, 0.1]) | 7.1 (+2.1) |
| A+L/default | 6.1 | 6.0 (Δ −0.0 [−0.4, 0.3]) | 6.1 (Δ 0.0 [−0.3, 0.2]) | 6.5 (+0.4 [0.2, 0.6]) | 7.6 (+1.5) |

dsm-v2 is unchanged on average.
- squat improves: 5.1 → 3.9 cm (D/default).
- sandwalk is worse: +0.3 cm (D/default), +0.8 cm (A+L/default).
- dressdance: 10.4 → 10.7 cm. Smoothing 12 frames that are 200 ms apart made it 17 cm, hence the sparse-clip rule.
- dsm-vda's +0.8 is dressdance alone (16.8 cm). Video Depth Anything assumes a continuous video, and these are 12
  stills 200 ms apart.

Reprojection is weakly sensitive to depth sign by construction.

## Realism (free judges, A+L/default, 8 Commons clips; paired vs MediaPipe)

| | realism v1 | realism v2 | Tier 1 pass | hard fails / clip |
|---|---|---|---|---|
| MediaPipe | 0.750 | 0.590 | 0.83 | 0.50 |
| dsm-v2 | 0.674 (Δ −0.076 [−0.221, 0.020]) | 0.547 (Δ −0.043 [−0.192, 0.052]) | 0.85 | 0.75 (Δ +0.25 [0.00, 0.75]) |
| dsm-vda | 0.694 (Δ −0.056 [−0.137, 0.020]) | 0.548 | 0.82 | 0.63 |
| dfit-v2-limbs (unsmoothed) | 0.636 (Δ −0.114) | 0.507 | 0.83 | 0.63 |
| dsign-v2-limbs | 0.600 (Δ −0.150) | 0.451 | 0.81 | 0.88 |
| Vision (bake-off) | 0.719 | 0.562 | 0.90 | 0.00 |

- **Unsmoothed per-frame depth makes the motion jerky.** For example, jerk p95 on armysquat is 2918 against
  MediaPipe's 201. Smoothing in time recovers most of it.
- **The v1 drop comes mostly from parasolturn** (12 frames, 140 ms apart, not smoothed): 0.79 → 0.27. Vision also
  drops there, to 0.42. Without it, dsm-v2 is 0.733 against 0.744.
- **armysquat gains 2 hard fails.** The wrists pass 11 cm into the torso: arms hanging along a side-on body sample the
  torso's depth. There is also one neck frame at 118°.

## What the stills show

Columns: source | MediaPipe (current) | Apple Vision 3D | mp-dsm-v2. Each still has the A+L clip in front and side views.
Files: `out/bakeoff/depth/compare/{jjburpee,armylunge}-f*.png`, videos `out/bakeoff/depth/compare/{jjburpee,armylunge}.mp4`.

- **jjburpee f120** (bent forward, hands on knees): MediaPipe squats with an upright trunk and knees forward. dsm-v2
  bends at the hips with straighter legs, like Vision and closer to the source. This is the clearest improvement.
- **jjburpee f45** (standing): all similar. dsm-v2's side view is slightly hunched.
- **armylunge f140** (standing with kettlebells): MediaPipe holds the forearms forward. dsm-v2 lets them hang, which is
  closer to the source. Its trunk leans a little forward and a hand sits close to the hip (the limb-through-body risk
  above).
- **armylunge f227** (kneeling lunge, side-on): dsm-v2 still reads a lunge, like MediaPipe; Vision reads a squat.

**Depth-map overlays** (`out/bakeoff/depth/overlays/*.png`; source | map, near = red; bones green = the child is
nearer, magenta = farther; dots = samples):
- On the GT renders the mannequin is cleanly separated. Forearms crossing the chest (chicken dance) stand out as
  nearer.
- On armylunge (large, side-on) the legs separate.
- On jjburpee the person is small and far, and the map shows little relief inside the body; confidences are lower there.

## Recommendation

1. **Do not change any default.** The GT gain on the product path is real but small: −1.0° [−1.9, −0.2]. Realism does
   not improve, and hard fails rise slightly. The head regresses through the lean estimate.
   - `withDepthSign` / `DEPTH_SIGN_DEFAULT` in `depthsign.ts` is the opt-in form.
   - Nothing calls it outside the evaluation script.
2. **If it is pursued**, three fixes come first:
   - apply the sign after the track's front/back choice inside the pipeline, which removes the residual re-flips;
   - compute the clip lean from MediaPipe's own reading, which removes the head regression (oracle: the same +1.9°);
   - gate arm samples whose 2D segment lies on the torso silhouette, which fixes the limbs passing through the body.
   After those, rerun the A+L / realism gate.
3. **Compared with the alternatives:** Apple Vision 3D still wins on GT (head especially) and is local, but Apple-only.
   The depth map is the cross-platform way to fix MediaPipe's limb signs:
   - it beats Vision on arm and thigh signs;
   - it is a cheap teacher signal for the Stage 2 rig lifter, as per-bone sign labels on unlabeled real video, with
     95% accuracy at 94% coverage on GT.
4. **Caveat:** the GT is our mannequin on a clean background, which is easy for a depth model. On the real clips the
   only checks are reprojection, realism and the stills.

## Browser integration (proposed, not built)

Depth needs pixels, and in the UI only landmarks reach the server. The proposed path:

1. **Model in the browser.** Run Depth Anything V2 Small in the page with transformers.js (WebGPU, WASM fallback), on
   the frames that MediaPipe already decodes. The port is `onnx-community/depth-anything-v2-small` on HF: Apache-2.0,
   not gated, transformers.js. It ships fp16 (~50 MB), q4f16 and int8 variants. Not downloaded here.
   - Budget: about 100 ms/frame on a laptop GPU, so a 30 s clip at 25 fps takes ~75 s.
   - Running it on every second frame is acceptable: the decision is pooled and smoothed in time anyway.
2. **Sampling in the browser.** Port `depth_run.py`'s sampling to TypeScript (pure, alongside `wire.ts`): mask,
   landmark patches and 11 samples per bone.
   - Send per frame 11 bones × 11 samples + 3 percentiles as int16.
   - That is ~250 bytes per frame and ~190 kB for a 30 s clip, well under `VIDEO_BODY_MAX_BYTES`.
   - No pixels leave the browser, as now.
3. **Wire format.** An optional 4th element on `WireFrame` (`depth: number[] | null`), validated in `wire.ts`.
4. **Server.** `withDepthSign(input, samples)` before `videoMotion`, behind an explicit request flag. The default stays
   off.

This is a ~1–2 day change. It is only worth it after the fixes in recommendation 2 pass the gate.

## Reproduce

```
uv venv --python 3.12 out/bakeoff/venv-depth
uv pip install --python out/bakeoff/venv-depth/bin/python torch torchvision transformers pillow einops easydict opencv-python-headless numpy safetensors
# weights: see out/bakeoff/MODELS.md (V2 Small files from the HF repo; VDA Small .pth + shallow clone of the official repo)
npx tsx scripts/videoguide-depthsign.ts export
out/bakeoff/venv-depth/bin/python -I scripts/bakeoff/depth_run.py out/bakeoff/depth/landmarks.json v2 out/bakeoff/depth/raw/v2
out/bakeoff/venv-depth/bin/python -I scripts/bakeoff/depth_run.py out/bakeoff/depth/landmarks.json vda out/bakeoff/depth/raw/vda
npx tsx scripts/videoguide-depthsign.ts curve
npx tsx scripts/videoguide-depthsign.ts apply --variants mp-dsm-v2,mp-dsm-vda,mp-dfit-v2-limbs,mp-dsign-v2-limbs
npx tsx scripts/videoguide-depthsign.ts oracle
npx tsx scripts/videoguide-bakeoff.ts gt --models mp-dsm-v2,mp-dsm-vda,vision3d --res out/bakeoff/depth
npx tsx scripts/videoguide-bakeoff.ts reproj --models mp-dsm-v2,mp-dsm-vda,vision3d --res out/bakeoff/depth
npx tsx scripts/videoguide-bakeoff.ts report --res out/bakeoff/depth
npx tsx scripts/videoguide-depthsign.ts realism --models mp-dsm-v2,mp-dsm-vda,vision3d
npx tsx scripts/videoguide-bakeoff.ts video jjburpee armylunge --models vision3d,mp-dsm-v2 --res out/bakeoff/depth
out/bakeoff/venv-depth/bin/python -I scripts/bakeoff/depth_overlay.py out/bakeoff/depth/landmarks.json v2 jjburpee 45,120,194 out/bakeoff/depth/overlays
```
