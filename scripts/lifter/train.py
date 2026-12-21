"""Train the rig lifter (docs/video-guided-results/lifter.md).

  out/lifter/venv/bin/python -I scripts/lifter/train.py --name e1 [--steps 20000] [--cfg '{"p_mirror":0.1}']

Data: out/lifter/data/{train,val}.{f32,json} (scripts/lifter/make-data.ts; CMU + 100STYLE, GT subjects held out).
Writes out/lifter/runs/<name>/{model.pt,lifter.onnx,log.txt,cfg.json}; one line per eval to log.txt + out/lifter/PROGRESS.txt.
"""
import argparse
import json
import math
import os
import sys
import time

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import TCN, Padded, RealSet, Synth, bone_dirs, load_split, metrics  # noqa: E402

DEFAULT = dict(
    C=512, blocks=3, drop=0.25, out_frames=32, batch=192, lr=1e-3, lr_end=2e-5, wd=0.0,
    w_cmu=3.0, w_100style=1.0, w_bandai=1.0,
    speed_lo=0.7, speed_hi=1.5, pitch_lo=-20, pitch_hi=20, roll_sd=3, dist_lo=2.5, dist_hi=9, f_lo=0.9, f_hi=3.0,
    prop_sd=0.06, bias_sd=0.012, jit_lo=0.002, jit_hi=0.012, ext_mul=1.8, drift_sd=0.006, vis_lo=0.5, occ_rate=1.0,
    p_mirror=0.08, p_legswap=0.08, p_drop=0.01, noise_v=1, nf_lo=0.3, nf_hi=1.1,
    w_pos=1.0, w_dir=0.1, w_sign=0.0, w_vel=0.0,
    data='out/lifter/data', real_frac=0.0, real='out/lifter/mannequin',
)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--name', required=True)
    ap.add_argument('--steps', type=int, default=20000)
    ap.add_argument('--cfg', default='{}')
    ap.add_argument('--init', default=None)
    a = ap.parse_args()
    cfg = {**DEFAULT, **json.loads(a.cfg)}
    out = f'out/lifter/runs/{a.name}'
    os.makedirs(out, exist_ok=True)
    json.dump({**cfg, 'steps': a.steps}, open(f'{out}/cfg.json', 'w'), indent=1)
    dev = torch.device('mps' if torch.backends.mps.is_available() else 'cpu')
    torch.manual_seed(0)
    net = TCN(C=cfg['C'], blocks=cfg['blocks'], drop=cfg['drop']).to(dev)
    if a.init:
        net.load_state_dict(torch.load(a.init, map_location=dev))
    T = net.rf + cfg['out_frames'] - 1
    tr_arr, tr_seq = load_split(cfg['data'], 'train')
    va_arr, va_seq = load_split(cfg['data'], 'val')
    tr = Synth(tr_arr, tr_seq, dev, T, cfg)
    va = Synth(va_arr, va_seq, dev, T, cfg)
    rng = np.random.default_rng(1)
    vrng = np.random.default_rng(12345)
    val_batches = [va.batch(128, vrng) for _ in range(6)]
    real = RealSet(cfg['real'], dev, T) if cfg['real_frac'] > 0 else None
    n_real = int(round(cfg['batch'] * cfg['real_frac']))
    nparam = sum(p.numel() for p in net.parameters())
    opt = torch.optim.AdamW(net.parameters(), lr=cfg['lr'], weight_decay=cfg['wd'])
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: (cfg['lr_end'] / cfg['lr']) ** (s / a.steps))
    log = open(f'{out}/log.txt', 'a')
    def say(s):
        line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} [{a.name}] {s}"
        print(line, flush=True)
        log.write(line + '\n'); log.flush()
        with open('out/lifter/PROGRESS.txt', 'a') as f:
            f.write(line + '\n')
    if real is not None:
        say(f'real MediaPipe-on-mannequin set: {len(real.seqs)} seqs, {real.frames} frames ({real.swapped} label-swapped -> mirrored target), {n_real} of {cfg["batch"]} per batch')
    say(f'start: {nparam / 1e6:.2f} M params, rf {net.rf}, chunk {T}, train {len(tr_seq)} seqs {len(tr_arr)} frames, val {len(va_seq)} seqs, device {dev}, cfg {json.dumps(json.loads(a.cfg))}')
    t0 = time.time()
    half = net.rf // 2
    best = math.inf
    for step in range(1, a.steps + 1):
        net.train()
        if cfg.get('bn_decay', False) and step % 1000 == 1:  # VideoPose3D: BN momentum 0.1 -> 0.001 over training
            # (changed once per 1000 steps only: MPS recompiles its kernels whenever the momentum changes)
            mom = 0.1 * (0.01 ** (step / a.steps))
            for mod in net.modules():
                if isinstance(mod, torch.nn.BatchNorm1d):
                    mod.momentum = mom
        x, Y = tr.batch(cfg['batch'] - n_real, rng)
        if real is not None and n_real > 0:
            xr, Yr = real.batch(n_real, rng)
            x, Y = torch.cat([x, xr]), torch.cat([Y, Yr])
        Yc = Y[:, half:half + cfg['out_frames']]
        p = net(x)
        loss = cfg['w_pos'] * (p - Yc).norm(dim=-1).mean()
        if cfg['w_dir'] > 0:
            loss = loss + cfg['w_dir'] * (1 - (bone_dirs(p) * bone_dirs(Yc)).sum(-1)).mean()
        if cfg['w_sign'] > 0:  # hinge on the depth component of strongly in/out-of-plane bones
            bp, bt = bone_dirs(p), bone_dirs(Yc)
            strong = (bt[..., 2].abs() > 0.35).float()
            loss = loss + cfg['w_sign'] * (torch.relu(-bp[..., 2] * torch.sign(bt[..., 2])) * strong).mean()
        if cfg['w_vel'] > 0:
            loss = loss + cfg['w_vel'] * ((p[:, 1:] - p[:, :-1]) - (Yc[:, 1:] - Yc[:, :-1])).norm(dim=-1).mean()
        opt.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
        opt.step()
        sched.step()
        if step % 1000 == 0 or step == a.steps:
            net.eval()
            with torch.no_grad():
                ms = [metrics(net(vx), vY[:, half:half + cfg['out_frames']]) for vx, vY in val_batches]
            ang, sw, mp = (float(np.mean([m[i] for m in ms])) for i in range(3))
            say(f'step {step} loss {loss.item():.4f} val ang {ang:.2f} deg sign-wrong {sw * 100:.1f}% mpjpe {mp * 100:.1f} cm lr {sched.get_last_lr()[0]:.2e} {(time.time() - t0) / 60:.1f} min')
            torch.save(net.state_dict(), f'{out}/model.pt')
            if ang < best:
                best = ang
                torch.save(net.state_dict(), f'{out}/best.pt')
    export(net, out, dev)
    say(f'done: {(time.time() - t0) / 60:.1f} min, best val ang {best:.2f}')


def export(net, out, dev, flip=False):
    net = net.to('cpu').eval()
    m = Padded(net, flip=flip).eval()
    x = torch.randn(1, 200, 33, 3)
    torch.onnx.export(m, (x,), f'{out}/lifter.onnx', input_names=['x'], output_names=['y'], dynamic_axes={'x': {1: 'T'}, 'y': {1: 'T'}}, opset_version=17, dynamo=False)
    import onnxruntime as ort
    s = ort.InferenceSession(f'{out}/lifter.onnx', providers=['CPUExecutionProvider'])
    for TT in (50, 200, 431):
        xx = torch.randn(1, TT, 33, 3)
        y0 = m(xx).detach().numpy()
        y1 = s.run(None, {'x': xx.numpy()})[0]
        assert y1.shape == y0.shape, (y1.shape, y0.shape)
        assert np.abs(y0 - y1).max() < 1e-3, np.abs(y0 - y1).max()
    net.to(dev)


if __name__ == '__main__':
    main()
