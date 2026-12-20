"""Depth-map overlays for the depth-sign test: source | depth map (turbo, near = red) with the 2D bones, their sample
points and the per-bone sign decision. Evaluation only (docs/video-guided-results/depth-sign.md).

    out/bakeoff/venv-depth/bin/python -I scripts/bakeoff/depth_overlay.py out/bakeoff/depth/landmarks.json <v2|vda> <seq> <frame,...> <outdir>

Reads <raw>/maps/<seq>.npz and <raw>/<seq>.json written by depth_run.py (raw = out/bakeoff/depth/raw/<model>).
Bone colour: green = child nearer than parent (disparity rises), magenta = farther; dots = sample points with a value.
"""
import json
import sys

import cv2
import numpy as np

lmfile, model, seq, frames, outdir = sys.argv[1], sys.argv[2], sys.argv[3], [int(x) for x in sys.argv[4].split(',')], sys.argv[5]
raw = f'out/bakeoff/depth/raw/{model}'
row = next(r for r in json.load(open(lmfile)) if r['name'] == seq)
S = json.load(open(f'{raw}/{seq}.json'))
D = np.load(f'{raw}/maps/{seq}.npz')['depth'].astype(np.float32)
HIPC, SHC = -1, -2


def ptof(lms, k, W, H):
    if k == HIPC:
        return ((lms[23][0] + lms[24][0]) / 2 * W, (lms[23][1] + lms[24][1]) / 2 * H)
    if k == SHC:
        return ((lms[11][0] + lms[12][0]) / 2 * W, (lms[11][1] + lms[12][1]) / 2 * H)
    return (lms[k][0] * W, lms[k][1] * H)


for i in frames:
    src = cv2.imread(row['files'][i], cv2.IMREAD_COLOR)
    H, W = src.shape[:2]
    d = cv2.resize(D[i], (W, H), interpolation=cv2.INTER_LINEAR)
    lo, hi = np.percentile(d, 2), np.percentile(d, 99.5)
    col = cv2.applyColorMap(np.clip((d - lo) / (hi - lo + 1e-9) * 255, 0, 255).astype(np.uint8), cv2.COLORMAP_TURBO)
    lms, f = row['image'][i], S['frames'][i]
    if lms is not None and f is not None:
        sc = max(1, round(H / 400))
        for j, (a, b) in enumerate(row['bones']):
            pa, pb = ptof(lms, a, W, H), ptof(lms, b, W, H)
            ys = [(t, y) for t, y in zip(np.linspace(0, 1, 11), f['seg'][j]) if y is not None]
            slope = np.polyfit([t for t, _ in ys], [y for _, y in ys], 1)[0] if len(ys) >= 5 else 0
            c = (80, 220, 60) if slope > 0 else (220, 60, 220)
            cv2.line(col, (round(pa[0]), round(pa[1])), (round(pb[0]), round(pb[1])), c, 2 * sc)
            for t, _ in ys:
                cv2.circle(col, (round(pa[0] + t * (pb[0] - pa[0])), round(pa[1] + t * (pb[1] - pa[1]))), 2 * sc, (255, 255, 255), -1)
    out = np.concatenate([src, col], axis=1)
    cv2.imwrite(f'{outdir}/{seq}-{model}-f{i}.png', out)
    print(f'{outdir}/{seq}-{model}-f{i}.png')
