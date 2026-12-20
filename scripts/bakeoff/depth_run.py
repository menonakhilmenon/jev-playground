"""Monocular depth (relative inverse depth) sampled at MediaPipe's 2D landmarks. Evaluation only
(docs/video-guided-results/depth-sign.md).

    out/bakeoff/venv-depth/bin/python -I scripts/bakeoff/depth_run.py out/bakeoff/depth/landmarks.json v2|vda <outdir> [--only a,b] [--device mps|cpu] [--sample-only]

Models (weights under out/bakeoff/models/, see out/bakeoff/MODELS.md):
  v2  Depth Anything V2 Small (transformers AutoModelForDepthEstimation, per frame)
  vda Video Depth Anything Small (official repo code, out/bakeoff/models/video-depth-anything-small/code, whole clip)
Both output relative disparity (higher = nearer; affine-invariant). Per frame and landmark set (landmarks.json, written by
scripts/videoguide-depthsign.ts export) this writes <outdir>/<seq>.json:
  lm[33]       patch median at each landmark (radius 1.5% of the person-box height), foreground pixels only
  seg[bone][11] patch medians (half radius) at t = 0, .1, .., 1 along each bone's 2D segment, foreground pixels only
  fg           foreground disparity p10/p50/p90
Foreground = pixels of the padded person box nearer than halfway between the body (patch medians on the torso) and the
background (the box's top, left and right edges; the bottom edge is floor), so thin limbs do not sample the wall behind
them (the floor at the feet is nearer and stays in). The maps are saved first (float16, longest side 640:
<outdir>/maps/<seq>.npz) and sampled from there; --sample-only re-samples saved maps without running the model.
"""
import json
import os
import sys
import time

import cv2
import numpy as np
import torch

args = sys.argv[1:]
lmfile, model, outdir = args[0], args[1], args[2]
only = args[args.index('--only') + 1].split(',') if '--only' in args else None
sample_only = '--sample-only' in args
device = args[args.index('--device') + 1] if '--device' in args else ('mps' if torch.backends.mps.is_available() else 'cpu')
M = os.path.abspath('out/bakeoff/models')
os.makedirs(outdir, exist_ok=True)
os.makedirs(f'{outdir}/maps', exist_ok=True)


def load_v2():
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation
    d = f'{M}/depth-anything-v2-small-hf'
    proc = AutoImageProcessor.from_pretrained(d, local_files_only=True)
    net = AutoModelForDepthEstimation.from_pretrained(d, local_files_only=True).to(device).eval()

    def run(frames):
        out = []
        for f in frames:
            inp = proc(images=f, return_tensors='pt').to(device)
            with torch.no_grad():
                pd = net(**inp).predicted_depth  # [1, h, w] relative disparity
            pd = torch.nn.functional.interpolate(pd[:, None], size=f.shape[:2], mode='bilinear', align_corners=False)[0, 0]
            out.append(pd.float().cpu().numpy())
        return out
    return run


def load_vda():
    sys.path.insert(0, f'{M}/video-depth-anything-small/code')
    from video_depth_anything.video_depth import VideoDepthAnything
    net = VideoDepthAnything(encoder='vits', features=64, out_channels=[48, 96, 192, 384])
    net.load_state_dict(torch.load(f'{M}/video-depth-anything-small/video_depth_anything_vits.pth', map_location='cpu', weights_only=True), strict=True)
    net = net.to(device).eval()

    def run(frames):
        d, _ = net.infer_video_depth(np.stack(frames), 30, input_size=518, device=device, fp32=True)
        return list(d)
    return run


run = None if sample_only else (load_v2() if model == 'v2' else load_vda())


def otsu(vals):
    v = vals[np.isfinite(vals)]
    if v.size < 50:
        return -np.inf
    lo, hi = np.percentile(v, 1), np.percentile(v, 99)
    if hi <= lo:
        return -np.inf
    q = np.clip(((v - lo) / (hi - lo) * 255).astype(np.int32), 0, 255).astype(np.uint8)
    t, _ = cv2.threshold(q.reshape(-1, 1), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return lo + t / 255 * (hi - lo)


def raw_median(D, x, y, r):
    H, W = D.shape
    x0, x1, y0, y1 = int(max(0, x - r)), int(min(W, x + r + 1)), int(max(0, y - r)), int(min(H, y + r + 1))
    return float(np.median(D[y0:y1, x0:x1])) if x1 > x0 and y1 > y0 else None


def patch_median(D, fg, x, y, r):
    H, W = D.shape
    x0, x1, y0, y1 = int(max(0, x - r)), int(min(W, x + r + 1)), int(max(0, y - r)), int(min(H, y + r + 1))
    if x1 <= x0 or y1 <= y0:
        return None
    p, m = D[y0:y1, x0:x1], fg[y0:y1, x0:x1]
    if m.sum() < max(3, 0.15 * m.size):
        return None
    return float(np.median(p[m]))


HIPC, SHC = -1, -2


def ptof(lms, k, W, H):
    if k == HIPC:
        return ((lms[23][0] + lms[24][0]) / 2 * W, (lms[23][1] + lms[24][1]) / 2 * H)
    if k == SHC:
        return ((lms[11][0] + lms[12][0]) / 2 * W, (lms[11][1] + lms[12][1]) / 2 * H)
    return (lms[k][0] * W, lms[k][1] * H)


def sample(D, lms, bones):
    H, W = D.shape
    xs = [l[0] * W for l in lms]
    ys = [l[1] * H for l in lms]
    bx0, bx1, by0, by1 = min(xs), max(xs), min(ys), max(ys)
    bh = max(by1 - by0, bx1 - bx0, 20)
    pad = 0.15 * bh
    x0, x1, y0, y1 = int(max(0, bx0 - pad)), int(min(W, bx1 + pad)), int(max(0, by0 - pad)), int(min(H, by1 + pad))
    fg = np.zeros_like(D, dtype=bool)
    if x1 > x0 + 4 and y1 > y0 + 4:
        box = D[y0:y1, x0:x1]
        r0 = max(2, 0.03 * bh)
        torso = [ptof(lms, k, W, H) for k in (11, 12, 23, 24, HIPC, SHC)]
        tv = [v for v in (raw_median(D, x, y, r0) for x, y in torso) if v is not None]
        body = float(np.median(tv)) if tv else float(np.median(box))
        edge = np.concatenate([box[0, :], box[:, 0], box[:, -1]])
        bg = float(np.median(edge))
        thr = bg + 0.5 * (body - bg) if body > bg else -np.inf
        fg[y0:y1, x0:x1] = box > thr
    r = max(2, 0.015 * bh)
    lm = [patch_median(D, fg, xs[k], ys[k], r) for k in range(33)]
    seg = []
    for a, b in bones:
        pa, pb = ptof(lms, a, W, H), ptof(lms, b, W, H)
        seg.append([patch_median(D, fg, pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1]), max(1.5, r / 2)) for t in np.linspace(0, 1, 11)])
    v = D[fg]
    fgp = [float(x) for x in np.percentile(v, [10, 50, 90])] if v.size else [0.0, 0.0, 1.0]
    return {'lm': lm, 'seg': seg, 'fg': fgp}


rows = json.load(open(lmfile))
for row in rows:
    name = row['name']
    if only and name not in only:
        continue
    out, mp = f'{outdir}/{name}.json', f'{outdir}/maps/{name}.npz'
    meta = {}
    if not sample_only:
        if os.path.exists(mp):
            print(f'[depth] {name}: map exists, re-sampling only', flush=True)
        else:
            frames = [cv2.cvtColor(cv2.imread(f, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB) for f in row['files']]
            t0 = time.time()
            D = run(frames)
            if device == 'mps':
                torch.mps.synchronize()
            ms = (time.time() - t0) * 1000 / len(frames)
            H, W = D[0].shape
            s = min(1.0, 640 / max(H, W))
            small = np.stack([cv2.resize(d, (round(W * s), round(H * s)), interpolation=cv2.INTER_AREA) if s < 1 else d for d in D]).astype(np.float16)
            np.savez_compressed(mp, depth=small)
            json.dump({'msPerFrame': ms, 'device': device, 'frames': len(frames)}, open(f'{outdir}/maps/{name}.meta.json', 'w'))
            print(f'[depth] {model} {name}: {len(frames)} frames, {ms:.0f} ms/frame ({device})', flush=True)
            del D, frames
    if not os.path.exists(mp):
        continue
    if os.path.exists(f'{outdir}/maps/{name}.meta.json'):
        meta = json.load(open(f'{outdir}/maps/{name}.meta.json'))
    Dm = np.load(mp)['depth'].astype(np.float32)
    res = [None if row['image'][i] is None else sample(Dm[i], row['image'][i], row['bones']) for i in range(len(Dm))]
    json.dump({'model': model, 'device': meta.get('device'), 'msPerFrame': meta.get('msPerFrame'), 'frames': res}, open(out, 'w'))
    print(f'[sample] {model} {name}: {len(res)} frames', flush=True)
