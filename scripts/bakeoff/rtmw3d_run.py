"""RTMW3D-x (rtmlib, onnxruntime) over the bake-off frame sets. Evaluation only (docs/video-guided-results/bakeoff.md).

    out/bakeoff/venv/bin/python -I scripts/bakeoff/rtmw3d_run.py out/bakeoff/manifest.json out/bakeoff/raw/rtmw3d [--device cpu|mps] [--only a,b]

Manifest (written by scripts/videoguide-bakeoff.ts manifest): [{name, files[], mpBox: [x0,y0,x1,y1] | null per frame}].
Per sequence writes <out>/<name>.json: per frame the person box (YOLOX-m HumanArt; the box overlapping MediaPipe's
landmark box most, else the largest; MediaPipe's box if YOLOX finds nobody), the crop center/scale, and the raw SimCC
decode (133 x [x_crop_px, y_crop_px, z_bin]) + scores. Metric z is decoded downstream (input_size z = 288, z_range
2.1744869 m: MMPose projects/rtmpose3d SimCC3DLabel), because rtmlib 0.0.16 divides by the y size (384) instead.
Downloads are data: this script only reads the ONNX files with onnxruntime via rtmlib.
"""
import json
import os
import sys
import time

import cv2
import numpy as np
from rtmlib import YOLOX, RTMPose3d
from rtmlib.tools.pose_estimation.post_processings import get_simcc_maximum3d

args = sys.argv[1:]
manifest, outdir = args[0], args[1]
device = args[args.index('--device') + 1] if '--device' in args else 'cpu'
only = args[args.index('--only') + 1].split(',') if '--only' in args else None
M = 'out/bakeoff/models'
POSE = f'{M}/rtmw3d/rtmw3d-x_8xb64_cocktail14-384x288-b0a0eab7_20240626.onnx'
DET = f'{M}/yolox/20230928/yolox_onnx/yolox_m_8xb8-300e_humanart-c2c7a14a/end2end.onnx'
os.makedirs(outdir, exist_ok=True)

det = YOLOX(DET, model_input_size=(640, 640), backend='onnxruntime', device='cpu')  # CoreML EP fails on this graph (rank mismatch)
pose = RTMPose3d(POSE, model_input_size=(288, 384), backend='onnxruntime', device=device)


def iou(a, b):
    x0, y0, x1, y1 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0, x1 - x0) * max(0, y1 - y0)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0


seqs = json.load(open(manifest))
for s in seqs:
    if only and s['name'] not in only:
        continue
    out = f"{outdir}/{s['name']}.json"
    if os.path.exists(out) and '--fresh' not in args:
        continue
    frames, tdet, tpose = [], [], []
    for i, f in enumerate(s['files']):
        img = cv2.imread(f, cv2.IMREAD_COLOR)
        t0 = time.perf_counter()
        boxes = det(img)
        t1 = time.perf_counter()
        mp = s['mpBox'][i]
        src = 'yolox'
        if len(boxes):
            boxes = [list(map(float, b[:4])) for b in boxes]
            box = max(boxes, key=lambda b: iou(b, mp)) if mp else max(boxes, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
            if mp and iou(box, mp) < 0.1:
                box, src = mp, 'mediapipe'
        elif mp:
            box, src = mp, 'mediapipe'
        else:
            box, src = [0, 0, img.shape[1], img.shape[0]], 'image'
        x, center, scale = pose.preprocess(img, box)
        sx, sy, sz = pose.inference(x)
        locs, scores = get_simcc_maximum3d(sx, sy, sz)
        t2 = time.perf_counter()
        tdet.append(t1 - t0)
        tpose.append(t2 - t1)
        k = (locs[0] / 2.0)  # simcc_split_ratio 2 -> crop px (x, y) and z bins in [0, 288]
        frames.append({'box': [round(v, 1) for v in box], 'boxSrc': src, 'center': [float(v) for v in center], 'scale': [float(v) for v in scale],
                       'k': np.round(k, 2).tolist(), 's': np.round(scores[0], 3).tolist()})
    json.dump({'name': s['name'], 'device': device, 'msDet': 1000 * float(np.mean(tdet[1:] or tdet)), 'msPose': 1000 * float(np.mean(tpose[1:] or tpose)), 'frames': frames}, open(out, 'w'))
    print(f"[rtmw3d] {s['name']}: {len(frames)} frames, det {1000*np.mean(tdet[1:] or tdet):.0f} ms, pose {1000*np.mean(tpose[1:] or tpose):.0f} ms/frame, boxes {sum(f['boxSrc']=='yolox' for f in frames)}/{len(frames)} yolox", flush=True)
