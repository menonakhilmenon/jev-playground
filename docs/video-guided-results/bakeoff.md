# Stage 0 bake-off: image-based 3D pose models vs MediaPipe (2026-12-20)

Offline, evaluation only. No default changed (video or text). Machine: Apple M3 Max, 36 GB, macOS 27.2.1.
Tool: `scripts/videoguide-bakeoff.ts` (+ `scripts/bakeoff/rtmw3d_run.py`, `scripts/bakeoff/vision3d.swift`). Weights,
venv, raw outputs, videos: `out/bakeoff/` (git-ignored); licences, sources and sha256: `out/bakeoff/MODELS.md`.

## What ran

| candidate | ran? | why / how |
|---|---|---|
| RTMW3D-x (rtmlib 0.0.16, onnxruntime 1.32 CPU) | yes | YOLOX-m HumanArt person boxes, 133 keypoints, x/y in crop pixels + z in metres |
| Apple Vision `VNDetectHumanBodyPose3DRequest` | yes | Swift CLI, one `VNSequenceRequestHandler` per clip, 17 joints |
| SAM 3D Body | **no** | Hugging Face repos `facebook/sam-3d-body-{dinov3,vith}` are gated (manual approval; 401 without an approved login) |
| GVHMR / WHAM / SMPL-based | no (by plan) | SMPL/SMPL-X registration; GVHMR also project registration and an animation ban |
| real-human 3D set (AIST++ etc.) | no | AIST Dance DB requires an application form first; 3DPW/EMDB/H3.6M need licence forms |

## How the candidates are scored

Each model's output is converted to MediaPipe-format detections (33 world landmarks in MediaPipe's camera-aligned frame
+ 33 normalized image landmarks), so the existing track, retarget, keys/layers and metrics run unchanged:

- **direct**: the model's own 3D landmarks (the track's front/back choice, no smoothing), bone directions in the
  camera frame vs the truth (as `videoguide-retarget.ts diag`, "lm").
- **D / A+L**: through the retarget (`legacy` = RETARGET_LEGACY, `default` = VIDEO_RETARGET), body-frame `poseError`.
- **depth sign wrong**: % of frames where the true bone points more than ~20° toward/away from the camera and the
  estimate has the opposite depth sign.
- **Commons reprojection** (regression guard only): the mannequin projected onto **MediaPipe's** 2D for every model
  (one common target), cm via MediaPipe's world-to-image scale, one camera pitch per clip.

Conversion details that matter:
- RTMW3D: z decoded with MMPose's own constants (z input size 288, `z_range` 2.1744869 m). rtmlib 0.0.16 divides by the
  y size (384) instead, which compresses depth by 0.75; the raw SimCC values are re-decoded. x/y (crop pixels) are
  joined to z (metres) by one scale, 2.6 m per crop height. A per-clip, GT-free bone-length-constancy fit was unstable
  (8 of 22 clips ran to the 5.0 bound), so the fixed value is used; GT direct mean is insensitive (1.8 / 2.6 / 3.5 →
  33.3 / 30.8 / 29.7°). Scores ≥ 0.3 → visibility 0.95, else 0.3. CoreML EP: YOLOX fails to load (rank mismatch);
  the pose net runs (37 ms) but disagrees with CPU (5–7 crop px mean, some frames fully off), so CPU is used.
- Apple Vision: joint rotations come back identity, so only positions are used. Model space is root-aligned (turns and
  tilts with the pelvis); `cameraOriginMatrix`'s rotation maps it to the camera frame (checked against its transpose and
  no rotation on 4 GT sequences: direct 15.4/12.5/16.1/26.0 vs 30.3/14.7/26.6/34.5 vs 19.5/11.7/16.2/34.8°). No face
  or feet points: nose/ears synthesized from centerHead→topHead and the body facing (nose 5° below the ear line, our
  rest geometry), hands/heels/toes extrapolated. So its head number measures the up axis only.
- Coverage: RTMW3D always returns a pose; Vision returned none on 1–6% of GT frames and on 12% (jjburpee), 41%
  (farmerwalk, walking away/back view), 5/12 (parasolturn) of Commons frames (gaps are bridged by the track).

## CAVEAT: the GT frames show our wooden mannequin, not people

Image models are out of domain on these renders. MediaPipe was already known to struggle on the faceless figure;
RTMW3D clearly struggles more (its 2D is visibly off on several frames, and it puts the nose behind the ears: head error
~100°). Treat the GT ranking as "on mannequin renders"; no licence-compatible real-human 3D set was usable without the
user applying for one (see above).

## GT results (14 CMU sequences, front + three-quarter)

Mean bone error (deg):

| model | method | mean | w/o head | trunk | head | upper arm | forearm | thigh | shin |
|---|---|---|---|---|---|---|---|---|---|
| MediaPipe | direct | 21.0 | 18.3 | 10.2 | 37.4 | 20.8 | 26.0 | 13.7 | 20.6 |
| RTMW3D-x | direct | 30.8 | 22.3 | 15.1 | 100.6 | 27.5 | 40.1 | 14.2 | 14.5 |
| Apple Vision | direct | **15.1** | **13.9** | 8.4 | 19.6 | 19.3 | 20.9 | 10.8 | 10.3 |
| MediaPipe | D/default | 17.9 | 16.1 | 7.9 | 25.9 | 20.1 | 26.8 | 11.1 | 14.6 |
| RTMW3D-x | D/default | 30.5 | 21.2 | 13.3 | 106.2 | 22.0 | 39.8 | 14.5 | 16.4 |
| Apple Vision | D/default | **13.9** | **13.0** | 7.4 | 16.4 | 17.3 | 20.7 | 10.6 | 9.0 |
| MediaPipe | A+L/default (current product path) | 17.7 | 16.0 | 7.6 | 24.1 | 20.4 | 27.5 | 11.1 | 13.6 |
| RTMW3D-x | A+L/default | 24.6 | 20.8 | 12.8 | 50.4 | 23.4 | 38.7 | 14.5 | 14.7 |
| Apple Vision | A+L/default | **14.8** | **13.9** | 7.3 | 16.5 | 19.4 | 22.9 | 10.4 | 9.5 |

Depth sign wrong (%):

| model | method | all | trunk | head | upper arm | forearm | thigh | shin |
|---|---|---|---|---|---|---|---|---|
| MediaPipe | direct | 40 | 6 | 60 | 34 | 37 | 16 | 41 |
| RTMW3D-x | direct | 35 | 19 | 33 | 39 | 62 | 45 | 19 |
| Apple Vision | direct | **14** | 2 | 19 | 16 | 13 | 28 | 5 |
| MediaPipe | D/default | 29 | 22 | 8 | 33 | 32 | 9 | 39 |
| Apple Vision | D/default | **13** | 17 | 19 | 20 | 12 | 7 | 6 |

Paired vs MediaPipe (per sequence, 95% bootstrap CI; negative = better):

| model | method | Δ mean | Δ head | Δ forearm | Δ shin | Δ depth sign wrong (pp) |
|---|---|---|---|---|---|---|
| Apple Vision | direct | −5.9 [−8.5, −3.2] | −17.8 [−21.2, −13.6] | −5.1 [−8.7, −1.8] | −10.2 [−14.8, −5.8] | −25.8 [−37.7, −14.7] |
| Apple Vision | D/default | −4.0 [−6.0, −1.9] | −9.5 [−12.7, −6.6] | −6.1 [−9.4, −2.9] | −5.6 [−8.0, −3.2] | −15.8 [−25.8, −6.8] |
| Apple Vision | A+L/default | −2.9 [−4.6, −0.8] | −7.7 [−11.1, −4.8] | −4.6 [−7.8, −1.4] | −4.1 [−6.5, −1.7] | – |
| RTMW3D-x | direct | +9.8 [6.8, 12.9] | +63.2 [43.1, 82.4] | +14.0 [8.7, 19.7] | −6.1 [−11.7, −0.4] | −4.8 [−22.0, 11.4] |
| RTMW3D-x | A+L/default | +6.9 [3.8, 10.2] | | | | – |

Upper arm and thigh: no significant difference for Vision (CIs span 0); Vision's thigh depth sign is worse (28% vs 16%
direct). Vision wins on 13 of 14 sequences (direct); it loses on bow front34 (27.1 vs 21.4°). By view, Vision is
15.1/15.0° (front/front34) against MediaPipe's 22.3/19.7°. Full tables: [bakeoff-tables.md](bakeoff-tables.md) (= `out/bakeoff/report.md`).

## Commons reprojection (8 public clips; regression guard, cm)

| | MediaPipe | RTMW3D-x | Apple Vision |
|---|---|---|---|
| D/default | 5.0 | 6.5 | 7.1 |
| A+L/default | 6.1 | 7.3 | 7.6 |
| Δ D/default vs MediaPipe [CI] | | +1.5 [0.7, 2.3] | +2.1 [0.3, 4.3] |

Both candidates are worse on this metric, and it is **biased toward MediaPipe**: the target is MediaPipe's own 2D. Apple
Vision's own 2D joints sit 7–11 cm away from MediaPipe's (its hips and shoulders are skeletal joint centres, not
MediaPipe's surface landmarks; `out/bakeoff/agree.md`), while RTMW3D's 2D agrees to 2–5 cm. Vision's worst clip,
farmerwalk (11.8 cm), is a real failure: no pose on 41% of frames (walking away from the camera).

## Speed and size (this Mac, per frame)

| model | ms / frame | size |
|---|---|---|
| MediaPipe heavy (headless Chrome WASM CPU, existing path) | ~127 | 31 MB |
| Apple Vision 3D | ~96 (alone; GPU/ANE via Vision) | system framework |
| RTMW3D-x + YOLOX-m, ONNX CPU | ~373 (det 198 + pose 175) | 369 MB + 101 MB |

## What the stills show (`out/bakeoff/compare/{jjburpee,armylunge}-f*.png`, videos `*.mp4`)

Columns: source | MediaPipe | RTMW3D | Vision, front and side views of the A+L clips.
- jjburpee f45 (jumping jacks): all three similar.
- jjburpee f120 (bent forward, hands on knees): Vision bends at the hips with knees bent, closest to the source; MediaPipe
  squats with an upright trunk; RTMW3D stands almost straight.
- armylunge f140 (standing, three-quarter): similar; RTMW3D holds an arm out.
- armylunge f227 (kneeling lunge, side-on): MediaPipe reads the lunge best; Vision reads a squat with the legs
  together; RTMW3D a lunge with one leg extended back.

## Recommendation

- **RTMW3D-x: drop** (worse than MediaPipe on GT and Commons, broken head on the mannequin, 3× slower, H3.6M in its
  training data).
- **Stage 1 (demo):** Apple Vision 3D is the best measured option and it is local and free: pre-bake its detections
  for the showcase clips with the Swift CLI and play back through the existing retarget (A+L/default). Keep MediaPipe
  for live in-browser input, and fall back to MediaPipe on frames where Vision finds no pose (Vision misses
  back views). It is Apple-only, so it is a demo backend, not a product path. SAM 3D Body is still the expected
  ceiling and is unmeasured until access is granted.
- **Stage 2 (own lifter):** the teacher can be Apple Vision now (positions only: ~14° on GT, 13–14% depth-sign errors)
  or SAM 3D Body once accessible. Check Apple's terms before training on Vision outputs. Train the rig-specific lifter
  on CMU + 100STYLE through random cameras as planned, and use this harness (direct, D, A+L, depth sign) as the gate:
  the bar is Vision's 14% depth-sign rate and 15° direct error on GT, without losing Commons reprojection.
- A real-human 3D check is still missing (the user must apply for AIST Dance DB or similar).

## Reproduce

```
npx tsx scripts/videoguide-bakeoff.ts manifest
out/bakeoff/venv/bin/python -I scripts/bakeoff/rtmw3d_run.py out/bakeoff/manifest.json out/bakeoff/raw/rtmw3d --device cpu
swiftc -O scripts/bakeoff/vision3d.swift -o out/bakeoff/bin/vision3d && out/bakeoff/bin/vision3d out/bakeoff/manifest.json out/bakeoff/raw/vision3d
npx tsx scripts/videoguide-bakeoff.ts convert && npx tsx scripts/videoguide-bakeoff.ts gt && npx tsx scripts/videoguide-bakeoff.ts reproj
npx tsx scripts/videoguide-bakeoff.ts report && npx tsx scripts/videoguide-bakeoff.ts agree
npx tsx scripts/videoguide-bakeoff.ts video jjburpee armylunge
```
Venv: `uv venv --python 3.12 out/bakeoff/venv && uv pip install --python out/bakeoff/venv/bin/python rtmlib==0.0.16 onnxruntime opencv-python-headless numpy`;
weights: see `out/bakeoff/MODELS.md` (download each into its own directory under `out/bakeoff/models/`).
