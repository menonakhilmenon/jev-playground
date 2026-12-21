# Stage 2: our own rig lifter (MediaPipe 2D → our rig's 3D), 2026-12-21

Opt-in only (server `lift: 'rig-lifter'`); the video default is unchanged. Machine: Apple M3 Max, 36 GB.
Code: `scripts/lifter/` (data, training, export, evaluation), `src/humanoid/videoguide/lifter.ts` (pure: landmark
definitions, input normalisation, output decoding), `src/server/lifter-runtime.ts` (onnxruntime-node). Model:
`data/lifter/rig-lifter.onnx` (13.4 MB, trained only on CMU + 100STYLE) with its
[model card](../../data/lifter/MODEL_CARD.md). Venv, data arrays, checkpoints, logs, eval outputs, videos: `out/lifter/`
(git-ignored); per-experiment log `out/lifter/EXPERIMENTS.md` (copied below).

## Why

The bake-off (bakeoff.md) showed the video path's errors are depth: MediaPipe's world landmarks get the depth sign of a
bone wrong on 40% of GT frames (21.0° direct), and Apple Vision 3D (15.1°, 14%) is Apple-only. The image-plane part
of MediaPipe's landmarks is good, so a model that only has to infer depth from the 2D track — with a temporal window
and a prior learned from mocap retargeted to *our* rig — can fix most of it, and it outputs our rig's own landmark
definitions, so the retarget has nothing left to calibrate.

## Data and split

- **CMU** (mocap.cs.cmu.edu; NSF EIA-0196217) and **100STYLE** ("The 100STYLE Dataset - Ian Mason", CC BY 4.0; Mason,
  Starke, Komura 2022), retargeted to our rig by `src/humanoid/mocap/retarget.ts` (`scripts/lifter/make-data.ts`), then
  FK → MediaPipe's 33 landmarks measured on the rig (`rigMp33`: the points the retarget reads are exactly
  `ourLandmarks()`'s; eyes, mouth, thumbs, heels are fixed offsets). Bandai Namco (CC BY-NC) is supported behind
  `--bandai` but **no model here used it**; no AMASS / H3.6M / Mixamo / LAFAN1 / SMPL / Apple Vision outputs.
- **Held out entirely: CMU subjects 13, 113 and 143** (all 41 of their takes) — the subjects of every GT sequence.
- Validation (checkpoint choice only): CMU subjects 86 and 141 (20 takes), 100STYLE styles Zombie, Elated, Robot, Stiff,
  Swimming (40 takes).
- Train: 252 CMU takes of 50 subjects (133 k frames at 30 fps, 74 min) + 770 100STYLE takes (645 k frames, 6.0 h; a
  centred ≤ 30 s span per take). CMU is weighted ×3 when sampling. 26 CMU takes with dead leg channels are skipped.

## Synthetic training pairs (`scripts/lifter/common.py`, on the fly on the GPU)

Random 112-frame chunks (speed 0.7–1.5×, mirror ×0.5) → random camera (yaw 0–360°, pitch ±20°, roll sd 3°, 2.5–9 m,
focal 0.9–3 image heights, aimed near the hips) → perspective 2D of slightly re-proportioned limbs (±6% per segment,
input only) → MediaPipe-like noise → the same normalisation as `lifterInput` (hip-centred, divided by the clip's median
2D body size, visibility as channel 3). Target: the rig's root-relative 3D in the camera frame, MediaPipe world axes.
Noise (v1, kept): per-clip landmark bias (sd 1.2% of body size), per-frame jitter (0.2–1.2%, ×1.8 at hands and feet),
slow drift, ~1 occlusion span per chunk (3–40 frames, visibility < 0.5, error ×4), 8% whole-body label swaps (MediaPipe's
front/back confusion: target = the mirrored truth, the reading consistent with the labels; the track's facing prior
then chooses), 8% short leg/arm swaps (target unchanged), 1% dropped frames.

Calibration (`scripts/lifter/mannequin-set.ts`, `scripts/lifter/mp_noise_calib.json`): MediaPipe on our mannequin for 27
**training-split** CMU takes at random yaws (3 855 frames), against the rig's projection (fov 30°, fitted distance):
residual robust sd 4–6% of body size at the torso, hips and elbows, 10–14% at wrists, ankles and feet; whole-body
label swaps on 43% of frames (it reads the faceless figure as facing away); visibility < 0.3 on 14% of landmarks.
A noise model calibrated to that (v2) did not help (below).

## Model

VideoPose3D-style dilated TCN: input (T, 33, 3) → 512 channels, kernel 3, dilations 1/3/9/27 (receptive field 81
frames ≈ 2.7 s at 30 fps), BatchNorm + ReLU + dropout 0.25, residual blocks, output (T, 33, 3); 3.36 M parameters. Loss:
mean per-joint position error + 0.1 × (1 − cos) on the 9 scored bone directions. AdamW, lr 1e-3 → 2e-5 exponential,
batch 192 chunks. Export: edge-replicated padding (every frame gets an output, any T ≥ 1) and **flip test-time
augmentation** inside the graph (the mean of the prediction and the un-mirrored prediction on the mirrored input).
ONNX opset 17; onnxruntime 1.32 (Python) matches PyTorch to < 1e-3 m; Node (onnxruntime-node 1.31.1) runs it.

## Experiments (GT = 14 mannequin renders of the held-out subjects; Commons = reprojection on 8 public clips, cm)

All rows trained on CMU + 100STYLE only. Baselines: MediaPipe direct 21.0° / 40%, D/default 17.9°, A+L/default 17.7°,
Commons D/default 5.0; Apple Vision direct 15.1° / 14%, D/default 13.9°, A+L/default 14.8°.

| exp | change | steps (time) | synth val | GT direct | sign wrong | GT D/default | GT A+L/default | Commons D/default |
|---|---|---|---|---|---|---|---|---|
| e1@2k | first run (noise v1) | 2k (6 min) | 12.7 | 18.0 | 11% | 14.5 | 15.6 | – |
| e1@7k | best synthetic-val checkpoint | 7k (27 min) | 10.0 | 15.2 | 9% | 14.4 | 15.2 | 3.6 |
| e2 | noise v2 calibrated on MediaPipe-on-mannequin, 30% whole-body / 25% limb swaps | 12k (48 min) | 11.7* | 15.8 | 8% | 14.1 | 15.0 | 4.1 |
| fuse-e1 | e1's depth with MediaPipe's world x/y | – | – | 19.0 | 20% | 15.7 | 16.3 | 4.6 |
| e3 | receptive field 243 (4 blocks, 4.4 M), 128-frame outputs, batch 64; + flip | 12k (44 min) | 10.5 | 15.8 | 10% | 14.1 | 15.1 | 3.4 |
| **e1flip** | **e1@7k + flip TTA** | – | – | **14.5** | **6%** | 13.6 | 14.5 | 3.2 |
| e4 | e1 fine-tuned with 25% real MediaPipe-on-mannequin 2D (27 takes) | +4k (47 min) | 14.2 | 21.8 | 15% | 17.2 | 17.9 | 4.2 |
| ens12 | mean of e1 + e2, flip, fp16 weights | – | – | 14.8 | 6% | 13.6 | 14.7 | 3.5 |
| e5 | e1 config with 128-frame outputs, batch 64, BN momentum decay; + flip | 16k (44 min) | 10.1 | 16.0 | 10% | 14.1 | 15.0 | 3.2 |
| e6 | e5 + camera pitch prior N(5°, 8°); + flip | 16k (44 min) | 10.5 | 15.9 | 8% | 14.7 | 15.7 | 3.4 |

\* e2's validation is noisier (its own noise model), so not comparable. What did not help: a heavier, calibrated noise
model (e2), a longer window (e3), fewer but longer chunks per step (e5), a pitch prior (e6), fusing with MediaPipe's
x/y (fuse), ensembling (ens12). Fine-tuning on the 27 real mannequin takes overfits them badly (e4: ~5 600 passes over
3 855 frames). What helped: flip test-time augmentation (−0.7° direct, −3 pp sign wrong). The final model is e1@7k +
flip. Note: these configurations were compared on the GT set itself (6 trainings, 3 retarget variants), so the final
GT numbers carry a small selection effect; the margin over MediaPipe is far larger than that.

## Final results (`data/lifter/rig-lifter.onnx`; `out/lifter/eval/final/`)

### GT: mean bone error (deg) and depth sign wrong

| model | method | mean | trunk | head | upper arm | forearm | thigh | shin | sign wrong |
|---|---|---|---|---|---|---|---|---|---|
| MediaPipe | direct | 21.0 | 10.2 | 37.4 | 20.8 | 26.0 | 13.7 | 20.6 | 40% |
| Apple Vision | direct | 15.1 | 8.4 | 19.6 | 19.3 | 20.9 | 10.8 | 10.3 | 14% |
| **rig lifter** | direct | **14.5** | 8.6 | **15.4** | **16.3** | **19.2** | 12.6 | 12.6 | **6%** |
| MediaPipe | D/default | 17.9 | 7.9 | 25.9 | 20.1 | 26.8 | 11.1 | 14.6 | 29% |
| Apple Vision | D/default | 13.9 | 7.4 | 16.4 | 17.3 | 20.7 | 10.6 | 9.0 | 13% |
| rig lifter | D/default | 13.6 | 6.0 | 15.8 | 14.8 | 21.7 | 10.7 | 9.8 | 8% |
| rig lifter | D/lifter | 13.2 | 6.5 | 14.4 | 14.8 | 20.6 | 10.8 | 9.2 | 6% |
| rig lifter | **D/raise (opt-in path)** | 13.3 | 6.0 | 15.7 | 14.8 | 21.2 | 9.9 | 9.8 | 8% |
| MediaPipe | A+L/default (current product path) | 17.7 | 7.6 | 24.1 | 20.4 | 27.5 | 11.1 | 13.6 | – |
| Apple Vision | A+L/default | 14.8 | 7.3 | 16.5 | 19.4 | 22.9 | 10.4 | 9.5 | – |
| rig lifter | A+L/default | 14.5 | 6.4 | 15.8 | 17.9 | 23.1 | 10.6 | 9.8 | – |
| rig lifter | **A+L/raise (opt-in path)** | **14.3** | 7.0 | 15.8 | 17.5 | 22.9 | 9.9 | 9.8 | – |

Retarget variants: `default` = VIDEO_RETARGET (limb rebuild from the 2D with the foreshortening cap, level, neck,
'auto' head calibration); `lifter` = LIFTER_RETARGET (no rebuild, level only, rig head geometry); `raise` =
LIFTER_RAISE_RETARGET (default + `raiseAbove: 0.2`: where the 3D commits to a depth sign, the depth is raised to the
foreshortening bound instead of only capped). `raise` was the one value tried. By view (direct): front 15.1° / 7%,
three-quarter 14.0° / 6% (MediaPipe 22.3 / 42%, 19.7 / 38%; Vision 15.1 / 16%, 15.0 / 11%).

### Paired (per sequence, 95% bootstrap CI; negative = lifter better)

| lifter | vs | Δ mean | Δ head | Δ forearm | Δ thigh | Δ shin | Δ sign wrong (pp) | wins |
|---|---|---|---|---|---|---|---|---|
| direct | MediaPipe direct | −6.4 [−8.4, −4.7] | −22.0 [−25.0, −19.0] | −6.9 [−9.2, −4.4] | −1.0 [−3.1, 1.1] | −8.0 [−12.0, −4.2] | −33.2 [−47.1, −20.9] | 14/14 |
| direct | Vision direct | −0.5 [−2.5, 1.4] | −4.2 [−6.7, −1.6] | −1.8 [−5.1, 1.9] | +1.9 [−0.9, 5.1] | +2.3 [0.2, 4.1] | −7.5 [−14.4, −1.8] | 9/14 |
| D/raise | MediaPipe D/default | −4.6 [−5.9, −3.3] | −10.2 [−13.0, −7.5] | −5.6 [−8.3, −2.9] | −1.1 [−2.5, −0.2] | −4.9 [−6.5, −3.3] | −21.1 [−30.7, −12.5] | 14/14 |
| D/raise | Vision D/default | −0.6 [−2.2, 1.1] | −0.7 [−3.0, 1.8] | +0.5 [−2.4, 3.8] | −0.7 [−2.0, 0.9] | +0.8 [−0.4, 1.9] | −5.2 [−11.4, 0.4] | 9/14 |
| A+L/raise | MediaPipe A+L/default | −3.4 [−4.5, −2.3] | −8.3 [−11.3, −5.4] | −4.5 [−7.3, −1.9] | −1.2 [−2.4, −0.3] | −3.8 [−5.2, −2.4] | – | 13/14 |
| A+L/raise | Vision A+L/default | −0.5 [−2.4, 1.2] | −0.6 [−3.1, 2.1] | +0.1 [−3.4, 3.8] | −0.5 [−2.0, 1.0] | +0.3 [−1.1, 1.6] | – | 6/14 |

So: clearly better than MediaPipe everywhere except the thigh direct (CI spans 0); level with Apple Vision overall
(CIs span 0), better on head and depth signs, worse on shin direct (+2.3°, the one significant loss). The worst GT
sequence is jumping jacks three-quarter (20.7° direct vs Vision 13.2°): arms overhead, where MediaPipe's own 2D on the
mannequin is poor — the lifter cannot fix bad 2D.

### Commons reprojection (8 public clips of people; cm; target = MediaPipe 2D; regression guard)

| | MediaPipe | Apple Vision | rig lifter |
|---|---|---|---|
| D/default | 5.0 | 7.1 | 3.2 |
| D/raise | – | – | **3.1** (Δ −1.9 [−3.8, −0.4]) |
| D/lifter | – | – | 4.8 (Δ −0.2 [−1.2, 0.6]) |
| A+L/default | 6.1 | 7.6 | 5.1 (Δ −1.0 [−2.0, −0.3]) |
| A+L/raise | – | – | 5.0 (Δ −1.1 [−2.2, −0.3]) |

Better than MediaPipe on its own 2D target (no regression); per clip 2.3–4.0 cm D/raise, e.g. dressdance 3.8 vs 10.4,
parasolturn 3.3 vs 8.4.

### Realism and Tier 1 (Commons A+L clips, each model's product path; `out/lifter/eval/final/judge.md`)

| | realism v1 | realism v2 | Tier 1 pass |
|---|---|---|---|
| MediaPipe (A+L/default) | 0.75 | 0.59 | 83% |
| Apple Vision (A+L/default) | 0.72 | 0.56 | 90% |
| rig lifter (A+L/raise) | 0.74 | 0.56 | 93% |

Not wrecked: v1 −0.01, v2 −0.03, Tier 1 +10 pp. The v2 mean is pulled down by parasolturn (12-frame GIF: 0.09 vs
MediaPipe's 0.60, like Vision's 0.09); without it the lifter's v2 is 0.63 vs 0.59.

### Speed and size

13.4 MB ONNX (fp32, 3.36 M parameters, flip TTA = two passes). onnxruntime-node, CPU: 61 ms for a 300-frame clip
(0.20 ms per frame), 23 ms / 100 frames, 142 ms / 750 frames; first call 187 ms incl. loading. Negligible next to
MediaPipe's ~127 ms per frame in the browser.

## What the stills show (`out/lifter/eval/final/compare/{jjburpee,armylunge}-f*.png`, videos `*.mp4`)

Columns: source | MediaPipe (current) | Apple Vision | our lifter, front and side view of the A+L clips (the lifter
through its opt-in retarget).
- jjburpee f45 (standing between jumping jacks, arms slightly out): all three similar.
- jjburpee f120 (bent forward, hands toward the knees): the lifter bends at the hips with the knees slightly bent and
  the arms hanging forward, like Vision and the source; MediaPipe squats with a more upright trunk.
- jjburpee f194 (standing, arms at the sides): the lifter is upright and symmetric; in the side view one forearm is
  bent forward although the source's arms hang straight. Vision leans back with the arms behind.
- armylunge f140 (standing with kettlebells, three-quarter): all similar; the lifter's arms hang straight down (the
  source's do), MediaPipe holds one forearm forward in the side view.
- armylunge f227 (kneeling lunge, side-on): the lifter reads a lunge with one knee down and the other leg forward,
  close to MediaPipe's (the best reading in the bake-off); Vision reads a squat with the legs together.

## Using it

- Server: `POST /api/humanoid/video { ..., lift: 'rig-lifter' }` lifts the received landmarks with the ONNX and
  retargets with `RIG_LIFTER_RETARGET` (= `raise`); `video.lift = { model, ms }` in the response. Without `lift` (or
  `lift: 'mediapipe'`) nothing changes. A missing model gives 503. `RIG_LIFTER_ONNX` overrides the model path.
  The web UI does not offer the option yet.
- Offline: `npx tsx scripts/lifter/eval.ts infer --onnx data/lifter/rig-lifter.onnx --model rig-lifter` writes
  lifted detections for every bake-off sequence (`out/bakeoff/dets/rig-lifter/`).

## Limits and next steps

- **No real-human 3D check**: GT is our faceless mannequin (MediaPipe's 2D is worse on it than on people; 43% of its
  frames come label-swapped); Commons only checks consistency with MediaPipe's 2D. A licensed real-human 3D set (AIST++
  after applying, or our own capture) is still the missing test.
- **Camera pitch**: the lifter assumes a near-level camera (trunk depth-elevation bias −6°, shin +10° on the GT camera,
  which looks down ~7°); the `level` step of the retarget removes part of it. A pitch prior in training did not fix it.
- **Averaged depth**: regression hedges between "toward" and "away" for strongly foreshortened bones (e.g. an arm
  reaching at the camera comes out shorter and hanging, `scripts/lifter/probe.ts`); `raise` compensates only where the
  lifter commits to a sign. A two-hypothesis head (or a sign classifier) is the obvious next model change.
- Legs: thigh/shin still trail Apple Vision by ~2° direct.

## Reproduce

```
uv venv --python 3.12 out/lifter/venv && uv pip install --python out/lifter/venv/bin/python torch==2.9.1 numpy onnx onnxruntime
npx tsx scripts/lifter/make-data.ts                                    # -> out/lifter/data (CMU + 100STYLE, split above)
npx tsx scripts/lifter/mannequin-set.ts render && npx tsx scripts/lifter/mannequin-set.ts calib   # calibration only
out/lifter/venv/bin/python -I scripts/lifter/train.py --name e1 --steps 20000   # final = best.pt (step 7000)
FLIP=1 sh scripts/lifter/eval-run.sh e1 best.pt e1flip                 # export (+flip) -> Node inference -> GT/Commons
cp out/lifter/runs/e1/eval.onnx data/lifter/rig-lifter.onnx
npx tsx scripts/lifter/eval.ts infer --onnx data/lifter/rig-lifter.onnx --model rig-lifter
npx tsx scripts/videoguide-bakeoff.ts gt --models vision3d,rig-lifter --rts legacy,default,lifter,raise --res out/lifter/eval/final
npx tsx scripts/videoguide-bakeoff.ts reproj --models vision3d,rig-lifter --rts default,lifter,raise --res out/lifter/eval/final
npx tsx scripts/lifter/report.ts --res out/lifter/eval/final --model rig-lifter
npx tsx scripts/lifter/eval.ts judge --models mediapipe,vision3d,rig-lifter --out out/lifter/eval/final/judge.md
npx tsx scripts/lifter/eval.ts latency --onnx data/lifter/rig-lifter.onnx
npx tsx scripts/videoguide-bakeoff.ts video jjburpee armylunge --models vision3d,rig-lifter --res out/lifter/eval/final
```
(e1 was stopped at ~10k of 20k steps; its best synthetic-val checkpoint is step 7000. Training is not bit-reproducible
on MPS.)
