"""Stage 2 rig lifter: shared data synthesis + model (docs/video-guided-results/lifter.md).

Training pairs are synthesised on the fly from mocap retargeted to OUR rig (scripts/lifter/make-data.ts):
3D MediaPipe-33 landmarks of the rig -> random camera -> perspective 2D -> MediaPipe-like noise -> normalised input
(must match src/humanoid/videoguide/lifter.ts `lifterInput`); target = the rig's root-relative 3D landmarks in the
camera frame, MediaPipe world convention (x right, y down, z away from the camera, origin at the hip midpoint).
"""
import json
import math
import os
import numpy as np
import torch
import torch.nn as nn

N = 33
CALIB = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mp_noise_calib.json')))
L_IDX = [1, 2, 3, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31]
R_IDX = [4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32]
SWAP = list(range(N))
for a, b in zip(L_IDX, R_IDX):
    SWAP[a], SWAP[b] = b, a
LEG_SWAP = list(range(N))
for a, b in [(23, 24), (25, 26), (27, 28), (29, 30), (31, 32)]:
    LEG_SWAP[a], LEG_SWAP[b] = b, a
ARM_SWAP = list(range(N))
for a, b in [(13, 14), (15, 16), (17, 18), (19, 20), (21, 22)]:
    ARM_SWAP[a], ARM_SWAP[b] = b, a
EXTREMITY = [15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32]
# bones scored like src/humanoid/imagekeys/accuracy.ts BONE_DEFS (trunk = hip mid -> shoulder mid)
BONES = [(11, 13), (12, 14), (13, 15), (14, 16), (23, 25), (24, 26), (25, 27), (26, 28)]
BONE_NAMES = ['l_upper_arm', 'r_upper_arm', 'l_forearm', 'r_forearm', 'l_thigh', 'r_thigh', 'l_shin', 'r_shin']

# landmark tree for the proportion augmentation: (point, parent, group); -1 = pelvis mid, -2 = shoulder mid
TREE = [(-2, -1, 'torso'), (11, -2, 'shw'), (12, -2, 'shw'), (13, 11, 'uarm'), (14, 12, 'uarm'), (15, 13, 'farm'), (16, 14, 'farm'),
        (17, 15, 'hand'), (18, 16, 'hand'), (19, 15, 'hand'), (20, 16, 'hand'), (21, 15, 'hand'), (22, 16, 'hand'),
        (23, -1, 'hipw'), (24, -1, 'hipw'), (25, 23, 'thigh'), (26, 24, 'thigh'), (27, 25, 'shin'), (28, 26, 'shin'),
        (29, 27, 'foot'), (30, 28, 'foot'), (31, 27, 'foot'), (32, 28, 'foot')] + [(k, -2, 'head') for k in range(11)]
GROUPS = ['torso', 'shw', 'uarm', 'farm', 'hand', 'hipw', 'thigh', 'shin', 'foot', 'head']


def load_split(root, split):
    idx = json.load(open(f'{root}/{split}.json'))
    arr = np.fromfile(f'{root}/{split}.f32', dtype=np.float32).reshape(-1, N, 3)
    return arr, idx['sequences']


def body_size_2d(p):
    """p (..., 33, 2) -> (...,): shoulder-mid->hip-mid + mean thigh+shin (lifter.ts bodySize2d)."""
    d = lambda a, b: torch.linalg.norm(p[..., a, :] - p[..., b, :], dim=-1)
    sm = (p[..., 11, :] + p[..., 12, :]) / 2
    hm = (p[..., 23, :] + p[..., 24, :]) / 2
    torso = torch.linalg.norm(sm - hm, dim=-1)
    legs = (d(23, 25) + d(25, 27) + d(24, 26) + d(26, 28)) / 2
    return torso + legs


def normalise_2d(xy, vis):
    """xy (B,T,33,2) image coords (x * aspect, y down), vis (B,T,33) -> (B,T,33,3); clip-wide median scale."""
    hip = (xy[:, :, 23] + xy[:, :, 24]) / 2
    s = body_size_2d(xy).median(dim=1).values.clamp(min=1e-4)  # (B,)
    out = (xy - hip[:, :, None]) / s[:, None, None, None]
    return torch.cat([out, vis[..., None]], dim=-1)


class Synth:
    """Random chunks of mocap -> (input (B,T,33,3), target (B,T,33,3)) on `device`."""

    def __init__(self, arr, seqs, device, T, cfg):
        self.dev = device
        self.T = T
        self.cfg = cfg
        self.arr = torch.from_numpy(arr).to(device)
        self.seqs = [s for s in seqs if s['frames'] >= 16]
        w = np.array([s['frames'] for s in self.seqs], dtype=np.float64)
        src_w = np.array([cfg.get('w_' + s['source'], 1.0) for s in self.seqs])
        w = w * src_w
        self.p = w / w.sum()
        self.off = np.array([s['offset'] for s in self.seqs])
        self.len = np.array([s['frames'] for s in self.seqs])

    def chunks(self, B, rng):
        T = self.T
        si = rng.choice(len(self.seqs), size=B, p=self.p)
        speed = np.exp(rng.uniform(math.log(self.cfg['speed_lo']), math.log(self.cfg['speed_hi']), size=B))
        span = (T - 1) * speed
        L = self.len[si]
        start = np.array([rng.uniform(0, max(0.0, L[b] - 1 - span[b])) for b in range(B)])
        t = start[:, None] + np.arange(T)[None] * speed[:, None]
        t = np.minimum(t, (L - 1)[:, None])  # short sequences: hold the last frame
        i0 = np.floor(t).astype(np.int64)
        i1 = np.minimum(i0 + 1, (L - 1)[:, None])
        a = torch.tensor(t - i0, dtype=torch.float32, device=self.dev)[..., None, None]
        g0 = torch.tensor(self.off[si][:, None] + i0, device=self.dev)
        g1 = torch.tensor(self.off[si][:, None] + i1, device=self.dev)
        return self.arr[g0] * (1 - a) + self.arr[g1] * a  # (B,T,33,3) world, +Y up

    def batch(self, B, rng):
        c = self.cfg
        dev = self.dev
        P = self.chunks(B, rng)
        T = self.T
        # mirror augmentation (world x -> -x, labels swapped)
        m = torch.tensor(rng.random(B) < 0.5, device=dev)
        Pm = P[:, :, SWAP].clone()
        Pm[..., 0] = -Pm[..., 0]
        P = torch.where(m[:, None, None, None], Pm, P)
        # ---- camera ----
        hip = (P[:, :, 23] + P[:, :, 24]) / 2  # (B,T,3)
        tgt = hip.mean(dim=1)
        tgt = tgt + torch.tensor(np.stack([rng.uniform(-0.2, 0.2, B), rng.uniform(-0.25, 0.35, B), rng.uniform(-0.2, 0.2, B)], 1), dtype=torch.float32, device=dev)
        yaw = rng.uniform(0, 2 * math.pi, B)
        if c.get('pitch_sd'):  # prior: cameras usually sit a little above the hips, looking slightly down
            pitch = np.radians(np.clip(rng.normal(c['pitch_mu'], c['pitch_sd'], B), c['pitch_lo'], c['pitch_hi']))
        else:
            pitch = np.radians(rng.uniform(c['pitch_lo'], c['pitch_hi'], B))
        roll = np.radians(rng.normal(0, c['roll_sd'], B))
        dist = np.exp(rng.uniform(math.log(c['dist_lo']), math.log(c['dist_hi']), B))
        focal = np.exp(rng.uniform(math.log(c['f_lo']), math.log(c['f_hi']), B))
        u = np.stack([np.sin(yaw) * np.cos(pitch), np.sin(pitch), np.cos(yaw) * np.cos(pitch)], 1)
        f = -u
        upw = np.array([0.0, 1.0, 0.0])
        r = np.cross(f, upw)
        r /= np.linalg.norm(r, axis=1, keepdims=True)
        d = np.cross(f, r)
        cr, sr = np.cos(roll)[:, None], np.sin(roll)[:, None]
        r, d = cr * r + sr * d, -sr * r + cr * d
        R = torch.tensor(np.stack([r, d, f], 1), dtype=torch.float32, device=dev)  # (B,3,3) rows = cam axes
        C = tgt + torch.tensor(u * dist[:, None], dtype=torch.float32, device=dev)
        # proportions (input only)
        Pin = self.proportions(P, rng) if c['prop_sd'] > 0 else P
        cam = lambda X: torch.einsum('bij,btkj->btki', R, X - C[:, None, None])
        Xin = cam(Pin)
        Xt = cam(P)
        z = Xin[..., 2].clamp(min=0.3)
        fo = torch.tensor(focal, dtype=torch.float32, device=dev)[:, None, None]
        xy = torch.stack([fo * Xin[..., 0] / z, fo * Xin[..., 1] / z], -1)  # image units of height
        # target: root-relative camera frame
        Y = Xt - ((Xt[:, :, 23] + Xt[:, :, 24]) / 2)[:, :, None]
        xy, vis, Y = self.noise(xy, Y, rng)
        return normalise_2d(xy, vis), Y

    def proportions(self, P, rng):
        B = P.shape[0]
        sd = self.cfg['prop_sd']
        s = {g: torch.tensor(np.clip(rng.normal(1, sd, B), 0.75, 1.3), dtype=torch.float32, device=self.dev)[:, None, None] for g in GROUPS}
        pel = (P[:, :, 23] + P[:, :, 24]) / 2
        shm = (P[:, :, 11] + P[:, :, 12]) / 2
        src = {-1: pel, -2: shm}
        dst = {-1: pel}
        out = P.clone()
        for k, par, g in TREE:
            pk = src[-2] if k == -2 else P[:, :, k]
            pp = src[par] if par < 0 else P[:, :, par]
            base = dst[par] if par < 0 else out[:, :, par]
            q = base + (pk - pp) * s[g]
            if k == -2:
                dst[-2] = q
            else:
                out[:, :, k] = q
        return out

    def noise(self, xy, Y, rng):
        """MediaPipe-like 2D noise. Returns noisy xy, visibility and the (possibly mirrored) target."""
        c = self.cfg
        dev = self.dev
        B, T = xy.shape[:2]
        size = body_size_2d(xy).median(dim=1).values[:, None, None, None]  # (B,1,1,1)
        g = lambda *sh: torch.randn(*sh, device=dev)
        if c.get('noise_v', 1) >= 2:
            # calibrated on MediaPipe-on-mannequin (scripts/lifter/mp_noise_calib.json): per-landmark sd x a per-clip
            # factor (people track better than our faceless mannequin), half white / half temporally smoothed
            # (MediaPipe VIDEO mode is smoothed), plus a per-clip bias (a fraction of the calibrated median offset + noise)
            cal = CALIB
            sd = torch.tensor(cal['sd'], dtype=torch.float32, device=dev)[None, None]  # (1,1,33,2)
            fac = torch.tensor(rng.uniform(c['nf_lo'], c['nf_hi'], B), dtype=torch.float32, device=dev)[:, None, None, None]
            k5 = torch.ones(1, 1, 7, device=dev) / math.sqrt(7)
            sm = torch.nn.functional.conv1d(g(B * N * 2, 1, T), k5, padding=3).reshape(B, N, 2, T).permute(0, 3, 1, 2)
            jit = (math.sqrt(0.5) * g(B, T, N, 2) + math.sqrt(0.5) * sm) * sd * fac
            mb = torch.tensor(cal['bias'], dtype=torch.float32, device=dev)[None, None]
            bias = mb * torch.tensor(rng.uniform(0, 1, B), dtype=torch.float32, device=dev)[:, None, None, None] + g(B, 1, N, 2) * c['bias_sd']
            drift = torch.zeros_like(jit)
        else:
            # per-clip landmark bias (definition mismatch), per-frame jitter, slow drift
            bias = g(B, 1, N, 2) * c['bias_sd']
            jit_sd = torch.tensor(rng.uniform(c['jit_lo'], c['jit_hi'], B), dtype=torch.float32, device=dev)[:, None, None, None]
            ext = torch.ones(N, device=dev)
            ext[EXTREMITY] = c['ext_mul']
            jit = g(B, T, N, 2) * jit_sd * ext[None, None, :, None]
            drift = g(B, T, N, 2)
            k = torch.ones(1, 1, 9, device=dev) / 9
            drift = torch.nn.functional.conv1d(drift.permute(0, 2, 3, 1).reshape(-1, 1, T), k, padding=4).reshape(B, N, 2, T).permute(0, 3, 1, 2) * 3 * c['drift_sd']
        vis = torch.tensor(rng.uniform(c['vis_lo'], 1.0, (B, 1, N)), dtype=torch.float32, device=dev).expand(B, T, N).clone()
        # occlusion spans: a few landmarks get low visibility and big errors for a while
        occ_np = np.zeros((B, T, N), dtype=np.float32)
        n_occ = rng.poisson(c['occ_rate'], B)
        cand = EXTREMITY + [13, 14, 25, 26, 0, 7, 8]
        for b in range(B):
            for _ in range(n_occ[b]):
                t0 = rng.integers(0, T)
                occ_np[b, t0:t0 + rng.integers(3, 40), rng.choice(cand)] = 1
        occ = torch.from_numpy(occ_np).to(dev)
        vis = torch.where(occ > 0, torch.rand(B, T, N, device=dev) * 0.5, vis)
        xy = xy + (bias + jit * (1 + c.get('occ_mul', 3.0) * occ[..., None]) + drift) * size
        # label swaps (per-frame landmark permutation) and dropped frames (hold the previous detection, visibility 0)
        perm = np.tile(np.arange(N), (B, T, 1))
        mir = np.zeros((B, T), dtype=bool)
        src_t = np.tile(np.arange(T), (B, 1))
        for b in range(B):
            r = rng.random()
            if r < c['p_mirror']:  # front/back confusion: whole-body labels swapped, consistent with the mirrored 3D
                t0 = rng.integers(0, T)
                sl = slice(t0, min(T, t0 + rng.integers(T // 4, T + 1)))
                perm[b, sl] = SWAP
                mir[b, sl] = True
            elif r < c['p_mirror'] + c['p_legswap']:  # leg (or arm) labels swapped for a few frames: target unchanged
                t0 = rng.integers(0, T)
                perm[b, t0:t0 + rng.integers(2, 20)] = LEG_SWAP if rng.random() < 0.7 else ARM_SWAP
            for t in np.nonzero(rng.random(T) < c['p_drop'])[0]:
                if t > 0:
                    src_t[b, t] = src_t[b, t - 1]
        dropped = torch.from_numpy(src_t != np.arange(T)[None]).to(dev)
        bi = torch.arange(B, device=dev)[:, None, None]
        ti = torch.from_numpy(src_t).to(dev)[:, :, None]
        pi = torch.from_numpy(perm).to(dev)
        xy = xy[bi, ti, pi]
        vis = vis[bi, ti, pi]
        vis = torch.where(dropped[..., None], torch.zeros_like(vis), vis)
        mirt = torch.from_numpy(mir).to(dev)
        Ym = Y[:, :, SWAP] * torch.tensor([1.0, 1.0, -1.0], device=dev)
        Y = torch.where(mirt[..., None, None], Ym, Y)
        return xy, vis, Y


class TCN(nn.Module):
    """VideoPose3D-style dilated temporal convolution net (valid convolutions; receptive field 3^(blocks+1))."""

    def __init__(self, C=512, blocks=3, drop=0.25, k=3, in_ch=N * 3, out_ch=N * 3):
        super().__init__()
        self.k = k
        self.expand = nn.Conv1d(in_ch, C, k, bias=False)
        self.bn0 = nn.BatchNorm1d(C, momentum=0.1)
        self.dil = [k ** (i + 1) for i in range(blocks)]
        self.convs = nn.ModuleList([nn.Conv1d(C, C, k, dilation=d, bias=False) for d in self.dil])
        self.bns = nn.ModuleList([nn.BatchNorm1d(C, momentum=0.1) for _ in self.dil])
        self.pw = nn.ModuleList([nn.Conv1d(C, C, 1, bias=False) for _ in self.dil])
        self.bnp = nn.ModuleList([nn.BatchNorm1d(C, momentum=0.1) for _ in self.dil])
        self.drop = nn.Dropout(drop)
        self.shrink = nn.Conv1d(C, out_ch, 1)
        self.rf = 1 + (k - 1) * (1 + sum(self.dil))

    def forward(self, x):  # x (B, T, 33, 3) -> (B, T - rf + 1, 33, 3)
        B, T = x.shape[:2]
        h = x.reshape(B, T, -1).transpose(1, 2)
        h = self.drop(torch.relu(self.bn0(self.expand(h))))
        for d, cv, bn, pw, bp in zip(self.dil, self.convs, self.bns, self.pw, self.bnp):
            p = d * (self.k - 1) // 2
            res = h[:, :, p:h.shape[2] - p]
            h = self.drop(torch.relu(bn(cv(h))))
            h = res + self.drop(torch.relu(bp(pw(h))))
        y = self.shrink(h).transpose(1, 2)
        return y.reshape(B, y.shape[1], N, 3)


class Padded(nn.Module):
    """Export wrapper: (1, T, 33, 3) -> (1, T, 33, 3), edge-replicated by rf // 2 frames on each side.
    flip=True: test-time augmentation, the mean of the prediction and the un-mirrored prediction on the mirrored input."""

    def __init__(self, net, flip=False):
        super().__init__()
        self.net = net
        self.pad = net.rf // 2
        self.flip = flip
        self.register_buffer('swap', torch.tensor(SWAP), persistent=False)
        self.register_buffer('sx_in', torch.tensor([-1.0, 1.0, 1.0]), persistent=False)

    def run(self, x):
        a = x[:, :1].expand(-1, self.pad, -1, -1)
        b = x[:, -1:].expand(-1, self.pad, -1, -1)
        return self.net(torch.cat([a, x, b], dim=1))

    def forward(self, x):
        y = self.run(x)
        if not self.flip:
            return y
        xm = x[:, :, self.swap] * self.sx_in
        ym = self.run(xm)[:, :, self.swap] * self.sx_in
        return (y + ym) / 2


def bone_dirs(Y):
    """(...,33,3) -> (...,9,3) unit directions: trunk + 8 limb bones."""
    hm = (Y[..., 23, :] + Y[..., 24, :]) / 2
    sm = (Y[..., 11, :] + Y[..., 12, :]) / 2
    v = [sm - hm] + [Y[..., b, :] - Y[..., a, :] for a, b in BONES]
    v = torch.stack(v, dim=-2)
    return v / v.norm(dim=-1, keepdim=True).clamp(min=1e-6)


def metrics(pred, Y):
    """Angle error (deg) per bone and depth-sign-wrong rate (true |z| > 0.35), MPJPE (m)."""
    a, b = bone_dirs(pred), bone_dirs(Y)
    ang = torch.rad2deg(torch.acos((a * b).sum(-1).clamp(-1, 1)))
    strong = b[..., 2].abs() > 0.35
    wrong = (torch.sign(a[..., 2]) != torch.sign(b[..., 2])) & strong
    mpjpe = (pred - Y).norm(dim=-1).mean()
    return ang.mean().item(), (wrong.sum() / strong.sum().clamp(min=1)).item(), mpjpe.item()


class RealSet:
    """Real MediaPipe 2D on mannequin renders of training-split takes (scripts/lifter/mannequin-set.ts) -> chunks."""

    def __init__(self, root, device, T, aspect=0.75):
        import glob
        self.dev = device
        self.T = T
        self.seqs = []
        self.swapped = 0
        for d in sorted(glob.glob(f'{root}/*/truth.json')):
            dd = os.path.dirname(d)
            Y = np.array(json.load(open(d)), dtype=np.float32)
            dets = json.load(open(f'{dd}/dets.json'))
            n = len(dets)
            found = [bool(x['image']) for x in dets]
            if not any(found):
                continue
            xy = np.zeros((n, N, 2), np.float32)
            vis = np.zeros((n, N), np.float32)
            for i in range(n):
                j = i if found[i] else min((k for k in range(n) if found[k]), key=lambda k: abs(k - i))
                im = dets[j]['image']
                xy[i] = [[l['x'] * aspect, l['y']] for l in im]
                vis[i] = [l.get('visibility', 1.0) if found[i] else 0.0 for l in im]
            # frames whose 2D labels are swapped (MediaPipe's front/back confusion): the target is the mirrored truth,
            # as in the synthetic data (the reading consistent with the labels; the track's facing prior picks one)
            ks = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]
            for i in range(n):
                errs = []
                for perm in (list(range(N)), SWAP):
                    A = Y[i][perm][ks, :2]; Bm = xy[i][ks]
                    A = A - A.mean(0); Bm = Bm - Bm.mean(0)
                    sc = (A * Bm).sum() / max(1e-9, (A * A).sum())
                    errs.append(np.linalg.norm(sc * A - Bm, axis=1).mean())
                if errs[1] < 0.8 * errs[0]:
                    Y[i] = Y[i][SWAP] * np.array([1, 1, -1], np.float32)
                    self.swapped += 1
            self.seqs.append((torch.tensor(xy, device=device), torch.tensor(vis, device=device), torch.tensor(Y, device=device)))
        self.frames = sum(s[0].shape[0] for s in self.seqs)

    def batch(self, B, rng):
        X, V, Ys = [], [], []
        T = self.T
        for _ in range(B):
            xy, vis, Y = self.seqs[rng.integers(len(self.seqs))]
            n = xy.shape[0]
            t0 = rng.integers(0, max(1, n - T + 1))
            idx = torch.clamp(torch.arange(t0, t0 + T, device=self.dev), max=n - 1)
            a, v, y = xy[idx], vis[idx], Y[idx]
            if rng.random() < 0.5:  # mirror: image x -> -x and labels swapped; target likewise
                a = a[:, SWAP] * torch.tensor([-1.0, 1.0], device=self.dev)
                v = v[:, SWAP]
                y = y[:, SWAP] * torch.tensor([-1.0, 1.0, 1.0], device=self.dev)
            X.append(a); V.append(v); Ys.append(y)
        return normalise_2d(torch.stack(X), torch.stack(V)), torch.stack(Ys)
