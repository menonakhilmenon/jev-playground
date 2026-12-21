# rig-lifter.onnx — model card

A small temporal network that maps a clip's **MediaPipe Pose 2D image landmarks** (33 points + visibility) to the
**3D landmarks of our wooden-mannequin rig** (root-relative, camera frame, MediaPipe world axes). Used only by the
opt-in video path `lift: 'rig-lifter'` (src/server/lifter-runtime.ts); the video default is unchanged.
Full write-up: [docs/video-guided-results/lifter.md](../../docs/video-guided-results/lifter.md).

| | |
|---|---|
| file | `rig-lifter.onnx`, 13.4 MB, sha256 `78e67b98307794f3cd7775a3ea858386ed9bb816fdbbbe9e861872b8490c854b` |
| architecture | dilated temporal convolution net (VideoPose3D-style): 512 channels, kernel 3, dilations 1/3/9/27, receptive field 81 frames, BatchNorm, 3.36 M parameters; edge-replicated padding so every frame gets an output; flip test-time augmentation inside the graph (mean of the prediction and the un-mirrored prediction on the mirrored input) |
| input | `x` float32 (1, T, 33, 3): image landmarks (x × aspect, y down) minus the 2D hip midpoint, divided by the clip's median 2D body size (shoulder-mid→hip-mid + mean thigh+shin); channel 3 = visibility (`lifterInput`, src/humanoid/videoguide/lifter.ts) |
| output | `y` float32 (1, T, 33, 3): metres at our rig's size, origin hip midpoint, +x image right, +y down, +z away from the camera |
| runtime | onnxruntime-node 1.31.1, CPU: ~0.2 ms per frame (61 ms for a 300-frame clip; first call incl. load 187 ms) on an Apple M3 Max |
| training | run `e1` (scripts/lifter/train.py defaults), 7 000 steps × 192 chunks of 112 frames (best synthetic-val checkpoint), AdamW 1e-3 → exp decay, ~27 min on Apple MPS |

## Training data (licence-clean; no other data)

- **CMU Graphics Lab Motion Capture Database** — "The data used in this project was obtained from mocap.cs.cmu.edu.
  The database was created with funding from NSF EIA-0196217." 252 takes of 50 subjects, 133 k frames at 30 fps.
- **100STYLE** — "The 100STYLE Dataset - Ian Mason", CC BY 4.0 (Zenodo 8127870); I. Mason, S. Starke, T. Komura,
  "Real-Time Style Modelling of Human Locomotion via Feature-Wise Transformations and Local Motion Phases", 2022.
  770 takes (≤ 30 s centred span each), 645 k frames at 30 fps.
- Both retargeted to our rig with src/humanoid/mocap/retarget.ts (scripts/lifter/make-data.ts). No Bandai Namco,
  AMASS, Human3.6M, Mixamo, LAFAN1, SMPL or real-video data; no Apple Vision outputs.
- 2D inputs are **synthetic**: random cameras (yaw 0–360°, pitch ±20°, roll sd 3°, 2.5–9 m, focal 0.9–3 image heights),
  ±6% limb proportions, MediaPipe-like noise (per-clip landmark bias, per-frame jitter, slow drift, occlusion spans
  with low visibility, 8% whole-body label swaps with the mirrored target, 8% short limb swaps, 1% dropped frames),
  speed 0.7–1.5×, mirror augmentation.

## Split

- **Held out entirely: CMU subjects 13, 113, 143** (every take, 41 files) — the subjects of the GT evaluation set
  (scripts/videoguide-gt.ts: 13_29, 113_25, 143_25, 113_02, 143_18, 143_34, 113_16).
- Validation (checkpoint choice): CMU subjects 86 and 141; 100STYLE styles Zombie, Elated, Robot, Stiff, Swimming.

## Metrics (GT: 14 CMU sequences of the held-out subjects rendered on our mannequin; MediaPipe 2D as input)

| | mean bone error | depth sign wrong |
|---|---|---|
| MediaPipe world landmarks (direct) | 21.0° | 40% |
| Apple Vision 3D (direct) | 15.1° | 14% |
| **rig-lifter (direct)** | **14.5°** | **6%** |
| MediaPipe, current product path (A+L/default) | 17.7° | – |
| **rig-lifter, opt-in path (A+L/raise)** | **14.3°** | – |

Paired vs MediaPipe (per sequence, 95% bootstrap CI): direct −6.4° [−8.4, −4.7]; A+L −3.4° [−4.5, −2.3]. Vs Apple
Vision: direct −0.5° [−2.5, 1.4] (a tie). Commons reprojection (8 public clips, MediaPipe 2D target): D 3.1 cm vs
MediaPipe 5.0 cm.

## Limits

- The GT renders show our faceless mannequin, not people; there is no real-human 3D check (needs a licensed set).
- The model and retarget choices were compared on this GT set (6 training configurations, 3 retarget variants), so
  the GT numbers are slightly optimistic.
- Thigh and shin are worse than Apple Vision (+1.9° / +2.3° direct): the lifter assumes a near-level camera
  (trunk depth-elevation bias −6° on the GT camera, which looks down ~7°).
- Regression averages ambiguous toward/away bones: a strongly foreshortened limb comes out shorter rather than
  committed to one side (the `raise` retarget option compensates in part).
