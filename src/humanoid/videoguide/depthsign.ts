// Video retargeting, optional step before refine (evaluation only; docs/video-guided-results/depth-sign.md): use a
// monocular depth model's map to decide each limb bone's depth SIGN (child nearer or farther than its parent).
//
// MediaPipe's world landmarks get the image-plane part of a bone right, and refine.ts already bounds the |depth| of each
// bone by its 2D foreshortening; the open question is mostly the sign. A depth model (Depth Anything V2 / Video Depth
// Anything) sees the pixels: sampled along the bone's 2D segment, its relative inverse depth (disparity: higher =
// nearer) rises or falls from parent to child. Disparity is affine-invariant per frame (unknown scale and shift), so
// only the slope's sign and its size relative to the sampling noise are used:
//   - mode 'sign': keep MediaPipe's |depth| per bone, flip its sign where the depth model is confident and disagrees;
//   - mode 'fit' : replace each bone's depth by k x slope, k fitted per frame so that the summed |depth| matches
//                  MediaPipe's (a sign-free scale fit), i.e. the map's own depth differences at MediaPipe's magnitude;
//   - mode 'fore': the depth model's sign at the 2D foreshortening magnitude (|dz| = sqrt(L^2 - r^2), refine.ts's
//                  bound): refine.ts never raises MediaPipe's depth to the bound because MediaPipe's sign is unreliable;
//                  with a confident sign from the map the bound itself can be used.
// Positions are rebuilt down the tree (only z changes); hands, feet and face move with their parent joint.
// Front/back: the track may take a frame's depth-mirrored, sides-swapped twin (track.ts chooseFlips). The map's depth
// belongs to the image points, so the sign must be applied AFTER that choice: frames the track would mirror are
// mirrored here first (labels swapped, z negated, image labels swapped too), then corrected; the track then reads them
// as they are. Without this, a mirrored frame would negate every corrected sign.
// Samples come from scripts/bakeoff/depth_run.py (pixels are not available to the server; see depth-sign.md for the
// proposed browser path). Pure.
import { fromMediaPipe, type MpLandmark } from '../imagekeys/landmarks.js';
import { chooseFlips, type FrameDet } from './track.js';
import { clipLengths, frameScale } from './refine.js';

/** Virtual points: -1 = hip centre (MediaPipe's world origin), -2 = shoulder centre. */
const HIPC = -1, SHC = -2;

export interface DepthBone {
  name: string;
  /** MediaPipe indices (or HIPC / SHC) of parent and child. */
  a: number; b: number;
  /** BONE_DEFS name for the GT comparison (undefined: no GT bone). */
  gt?: string;
  /** World point (MediaPipe convention: +z away from the camera) of the parent ('a') or child ('b'). */
  pt: (w: MpLandmark[], which: 'a' | 'b') => { x: number; y: number; z: number };
}
const P = (w: MpLandmark[], k: number) => {
  if (k === HIPC) return { x: (w[23].x + w[24].x) / 2, y: (w[23].y + w[24].y) / 2, z: (w[23].z + w[24].z) / 2 };
  if (k === SHC) return { x: (w[11].x + w[12].x) / 2, y: (w[11].y + w[12].y) / 2, z: (w[11].z + w[12].z) / 2 };
  return { x: w[k].x, y: w[k].y, z: w[k].z };
};
const bone = (name: string, a: number, b: number, gt?: string): DepthBone => ({ name, a, b, gt, pt: (w, which) => P(w, which === 'a' ? a : b) });
/** Sampled bones, tree order (parents first). The width bones carry no GT bone and are never changed. */
export const DEPTH_BONES: DepthBone[] = [
  bone('trunk', HIPC, SHC, 'trunk'),
  bone('l_upper_arm', 11, 13, 'l_upper_arm'), bone('r_upper_arm', 12, 14, 'r_upper_arm'),
  bone('l_forearm', 13, 15, 'l_forearm'), bone('r_forearm', 14, 16, 'r_forearm'),
  bone('l_thigh', 23, 25, 'l_thigh'), bone('r_thigh', 24, 26, 'r_thigh'),
  bone('l_shin', 25, 27, 'l_shin'), bone('r_shin', 26, 28, 'r_shin'),
  bone('shoulders', 12, 11), bone('hips', 24, 23),
];
const CHANGEABLE = DEPTH_BONES.filter((b) => b.gt);

/** depth_run.py output for one sequence. */
export interface DepthSamples {
  model: string;
  msPerFrame?: number;
  /** Per frame (null: no 2D landmarks): disparity at the 33 landmarks, along each DEPTH_BONES segment, body range. */
  frames: Array<null | {
    lm: Array<number | null>;
    /** Per bone, disparity samples at t = 0, 0.1, .., 1 along the 2D segment (null = no foreground pixel). */
    seg: Array<Array<number | null>>;
    /** Foreground (body) disparity percentiles p10, p50, p90. */
    fg: [number, number, number];
  }>;
}

export interface Decision {
  /** +1: child nearer the camera than the parent, -1: farther, 0: undecided. */
  sign: number;
  /** |slope| / its standard error (after the temporal window). */
  conf: number;
  /** Disparity change parent -> child, normalized by the frame's body range (p90 - p10). */
  slope: number;
}

export interface DepthSignOptions {
  /** 'decide': decisions only; 'sign': flip MediaPipe's sign where confident; 'fit': depth from the map. */
  mode: 'decide' | 'sign' | 'fit' | 'fore';
  /** Confidence needed to flip (mode 'sign') or to use the map's depth (mode 'fit'). Default 3. */
  minConf?: number;
  /** Temporal window: +-n frames, slopes and errors pooled (default 1). */
  window?: number;
  /** Image landmarks below this visibility: no decision (default 0.5). */
  minVis?: number;
  /**
   * Only bones whose MediaPipe depth is at least this fraction of their 3D length may change (default 0: all). Near
   * in-plane bones gain nothing from a sign and their flips shift the clip's lean estimate (refine.ts level).
   */
  minRel?: number;
  /**
   * Only bones that the 2D foreshortening says point at least this far out of the image plane (sin of the angle:
   * sqrt(1 - (r / L)^2), r = image length / the frame's scale, L = the clip's bone length, as refine.ts) may change.
   * Default 0: all.
   */
  minFore?: number;
  /** Bones that may change (default: all limb bones and the trunk). */
  bones?: string[];
  /**
   * Temporal consistency: per bone, a 2-state Viterbi over the sign (cost of a sign change between frames; unary = the
   * decision's confidence, capped at 8, plus `mpPrior` for departing from MediaPipe's sign). Frames with a decision get
   * the path's sign. Default 0 = off (per-frame decisions).
   */
  switchCost?: number;
  /**
   * Mode 'fit': one depth scale for the whole clip (the median of the per-frame fits) instead of one per frame, and the
   * resulting per-bone depth series Gaussian-smoothed in time (sigma in ms; 0 = off; skipped when sigma is under 1.5
   * frames). Default false / 0.
   */
  fitClipK?: boolean;
  fitSmoothMs?: number;
  /** Unary cost of departing from MediaPipe's own sign in the temporal pass (default 1). */
  mpPrior?: number;
  /** Evaluation hook: use these decisions (in the track's labels) instead of the map's, e.g. the GT sign (an oracle). */
  override?: Array<Record<string, Decision>>;
  /** The track's facing prior, for the front/back choice made before the signs are applied (default 'auto'). */
  facing?: 'camera' | 'auto';
}

/** Least-squares slope of y over t and its standard error (with a floor), ignoring nulls. */
function slopeFit(ys: Array<number | null>, floor: number): { b: number; se: number } | undefined {
  const pts: Array<[number, number]> = [];
  ys.forEach((y, i) => { if (y !== null && Number.isFinite(y)) pts.push([i / (ys.length - 1), y]); });
  if (pts.length < 5) return undefined;
  const tm = pts.reduce((s, p) => s + p[0], 0) / pts.length, ym = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let sxx = 0, sxy = 0;
  for (const [t, y] of pts) { sxx += (t - tm) ** 2; sxy += (t - tm) * (y - ym); }
  if (sxx < 0.05) return undefined; // samples bunched at one end
  const b = sxy / sxx;
  let rss = 0;
  for (const [t, y] of pts) rss += (y - ym - b * (t - tm)) ** 2;
  const sd = Math.sqrt(rss / Math.max(1, pts.length - 2));
  return { b, se: Math.max(floor, sd / Math.sqrt(sxx)) };
}

/** Per frame, per bone decisions. */
export function decideSigns(dets: FrameDet[], S: DepthSamples, opts: { window?: number; minVis?: number } = {}): Array<Record<string, Decision>> {
  const win = opts.window ?? 1, minVis = opts.minVis ?? 0.5;
  const raw = dets.map((d, i) => {
    const f = S.frames[i];
    const out: Record<string, { b: number; se: number } | undefined> = {};
    if (!f || !d.image) return out;
    const range = Math.max(1e-6, f.fg[2] - f.fg[0]);
    const vis = (k: number) => (k === HIPC ? Math.min(d.image![23].visibility ?? 1, d.image![24].visibility ?? 1) : k === SHC ? Math.min(d.image![11].visibility ?? 1, d.image![12].visibility ?? 1) : (d.image![k].visibility ?? 1));
    DEPTH_BONES.forEach((bn, j) => {
      if (vis(bn.a) < minVis || vis(bn.b) < minVis) return;
      const r = slopeFit(f.seg[j].map((y) => (y === null ? null : y / range)), 0.01);
      if (r) out[bn.name] = r;
    });
    return out;
  });
  return raw.map((_, i) => {
    const out: Record<string, Decision> = {};
    for (const bn of DEPTH_BONES) {
      if (!raw[i][bn.name]) continue;
      // inverse-variance pooling over the window (centre frame required)
      let wsum = 0, bsum = 0;
      for (let k = -win; k <= win; k++) {
        const r = raw[i + k]?.[bn.name];
        if (!r) continue;
        const w = 1 / (r.se * r.se);
        wsum += w; bsum += w * r.b;
      }
      const b = bsum / wsum, se = Math.sqrt(1 / wsum);
      out[bn.name] = { sign: b > 0 ? 1 : b < 0 ? -1 : 0, conf: Math.abs(b) / se, slope: b };
    }
    return out;
  });
}

/** Tree parent of each MediaPipe landmark (HIPC / SHC virtual), for rebuilding z down the tree. */
const PARENT: Record<number, number> = {
  23: HIPC, 24: HIPC, [SHC]: HIPC, 11: SHC, 12: SHC, 0: SHC, 1: SHC, 2: SHC, 3: SHC, 4: SHC, 5: SHC, 6: SHC, 7: SHC, 8: SHC, 9: SHC, 10: SHC,
  13: 11, 14: 12, 15: 13, 16: 14, 17: 15, 19: 15, 21: 15, 18: 16, 20: 16, 22: 16,
  25: 23, 26: 24, 27: 25, 28: 26, 29: 27, 31: 27, 30: 28, 32: 28,
};
const ORDER = [SHC, 23, 24, 11, 12, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 25, 26, 27, 28, 29, 30, 31, 32];

/** MediaPipe index of each landmark's left/right twin. */
const SWAP_MP = Array.from({ length: 33 }, (_, k) => (k >= 11 ? (k % 2 ? k + 1 : k - 1) : k === 0 ? 0 : k <= 3 ? k + 3 : k <= 6 ? k - 3 : k % 2 ? k + 1 : k - 1));
const SWAP_BONE: Record<string, string> = Object.fromEntries(DEPTH_BONES.map((b) => [b.name, b.name.startsWith('l_') ? `r_${b.name.slice(2)}` : b.name.startsWith('r_') ? `l_${b.name.slice(2)}` : b.name]));
/** The depth-mirrored, sides-swapped twin of a detection (world z negated; image labels swapped to match). */
export function mirrorDet(d: FrameDet): FrameDet {
  if (!d.world) return d;
  return { ...d, world: d.world.map((_, k) => ({ ...d.world![SWAP_MP[k]], z: -d.world![SWAP_MP[k]].z })), image: d.image ? d.image.map((_, k) => d.image![SWAP_MP[k]]) : d.image };
}
/** The front/back choice the track makes (chooseFlips on the found frames). */
export function trackFlips(dets: FrameDet[], facing: 'camera' | 'auto'): boolean[] {
  const idx = dets.map((d, i) => (d.world && d.world.length >= 33 ? i : -1)).filter((i) => i >= 0);
  const f = chooseFlips(idx.map((i) => fromMediaPipe(dets[i].world!)), facing);
  const out = dets.map(() => false);
  idx.forEach((i, k) => { out[i] = f[k]; });
  return out;
}

export interface DepthSignResult {
  /** Changed detections (frames the track mirrors are returned mirrored, see the header). */
  dets: FrameDet[];
  /** Decisions in the labels of the returned detections. */
  decisions: Array<Record<string, Decision>>;
  flips: boolean[];
  stats: { decided: number; flipped: number };
}

/** In place: each bone's decisions replaced by a temporally consistent sign path (DepthSignOptions.switchCost). */
function smoothSigns(base: FrameDet[], decisions: Array<Record<string, Decision>>, W: number, prior: number, minConf: number) {
  const n = base.length;
  for (const bn of CHANGEABLE) {
    const mpD = base.map((d) => (d.world && d.world.length >= 33 ? -Math.sign(bn.pt(d.world, 'b').z - bn.pt(d.world, 'a').z) : 0));
    const S = [1, -1];
    const unary = (i: number, s: number) => { const r = decisions[i][bn.name]; return (r && r.sign !== 0 && r.sign !== s ? Math.min(8, r.conf) : 0) + (mpD[i] !== 0 && mpD[i] !== s ? prior : 0); };
    const cost: number[][] = [S.map((s) => unary(0, s))];
    const back: number[][] = [[0, 0]];
    for (let i = 1; i < n; i++) {
      const row = [0, 0], b = [0, 0];
      S.forEach((s, a) => {
        const stay = cost[i - 1][a], sw = cost[i - 1][1 - a] + W;
        b[a] = stay <= sw ? a : 1 - a;
        row[a] = Math.min(stay, sw) + unary(i, s);
      });
      cost.push(row); back.push(b);
    }
    let st = cost[n - 1][0] <= cost[n - 1][1] ? 0 : 1;
    for (let i = n - 1; i >= 0; i--) {
      const r = decisions[i][bn.name];
      if (r) decisions[i][bn.name] = { sign: S[st], conf: Math.max(r.conf, minConf), slope: S[st] * Math.abs(r.slope) };
      st = back[i][st];
    }
  }
}

/** Detections with world z changed per bone (see the header). Frames without samples or landmarks are unchanged. */
export function applyDepthSign(dets: FrameDet[], S: DepthSamples, aspect: number, opts: DepthSignOptions): DepthSignResult {
  const minConf = opts.minConf ?? 3;
  // 2D foreshortening per frame and bone (as-read labels; left/right share a length)
  const needFore = !!opts.minFore || opts.mode === 'fore';
  const scales = needFore ? dets.map((d) => frameScale(d, aspect)) : [];
  const lens = needFore ? clipLengths(dets, aspect, scales) : {};
  const fore = (i: number, bn: DepthBone): number => {
    const d = dets[i], s = scales[i], key = bn.name === 'trunk' ? 'trunk' : bn.name.slice(2);
    if (!d.image || !s || !lens[key]) return 1;
    const ip = (k: number) => (k === HIPC ? [(d.image![23].x + d.image![24].x) / 2, (d.image![23].y + d.image![24].y) / 2] : k === SHC ? [(d.image![11].x + d.image![12].x) / 2, (d.image![11].y + d.image![12].y) / 2] : [d.image![k].x, d.image![k].y]);
    const a = ip(bn.a), b = ip(bn.b);
    const r = Math.hypot((b[0] - a[0]) * aspect, b[1] - a[1]) / s;
    return Math.sqrt(Math.max(0, 1 - (r / lens[key]) ** 2));
  };
  const flips = trackFlips(dets, opts.facing ?? 'auto');
  const raw = decideSigns(dets, S, opts);
  // decisions in the track's labels: a mirrored frame's l_ bone is the as-read r_ bone; width bones reverse
  const decisions = opts.override ?? raw.map((r, i) => {
    if (!flips[i]) return r;
    const o: Record<string, Decision> = {};
    for (const [k, x] of Object.entries(r)) o[SWAP_BONE[k]] = SWAP_BONE[k] === k && (k === 'shoulders' || k === 'hips') ? { ...x, sign: -x.sign, slope: -x.slope } : x;
    return o;
  });
  const base = dets.map((d, i) => (flips[i] ? mirrorDet(d) : d));
  if (opts.switchCost && !opts.override) smoothSigns(base, decisions, opts.switchCost, opts.mpPrior ?? 1, minConf);
  if (opts.mode === 'decide') return { dets: base, decisions, flips, stats: { decided: 0, flipped: 0 } };
  let n = 0, decided = 0, flipped = 0;
  // mode 'fit': per-frame sign-free scale k (summed |dz| of MediaPipe = k x summed |slope| over decided bones)
  const use = (bn: DepthBone) => !opts.bones || opts.bones.includes(bn.name);
  const kOf = base.map((d, i) => {
    if (opts.mode !== 'fit' || !d.world || d.world.length < 33) return 0;
    let num = 0, den = 0;
    for (const bn of CHANGEABLE) { const r = decisions[i][bn.name]; if (!r || r.conf < minConf || !use(bn)) continue; num += Math.abs(bn.pt(d.world, 'b').z - bn.pt(d.world, 'a').z); den += Math.abs(r.slope); }
    return den > 1e-9 ? num / den : 0;
  });
  const kClip = (() => { const ks = kOf.filter((x) => x > 0).sort((a, b) => a - b); return ks.length ? ks[ks.length >> 1] : 0; })();
  // mode 'fit' with fitSmooth: per-bone dz series (decided: -k slope; else MediaPipe's), Gaussian-smoothed
  const smoothDz = new Map<string, number[]>();
  if (opts.mode === 'fit' && opts.fitSmoothMs && base.length > 1) {
    const dt = Math.max(1, (base[base.length - 1].tMs - base[0].tMs) / (base.length - 1));
    const sig = opts.fitSmoothMs / dt, R = Math.ceil(3 * sig);
    // sparse clips (sigma under 1.5 frames, i.e. fewer than ~7 fps at 200 ms) are not smoothed: neighbours are too far apart
    if (sig >= 1.5)
    for (const bn of CHANGEABLE) {
      if (!use(bn)) continue;
      const series = base.map((d, i) => {
        if (!d.world || d.world.length < 33) return NaN;
        const r = decisions[i][bn.name], k = opts.fitClipK ? kClip : kOf[i];
        return r && r.conf >= minConf && r.sign !== 0 && k > 0 ? -k * r.slope : bn.pt(d.world, 'b').z - bn.pt(d.world, 'a').z;
      });
      smoothDz.set(bn.name, series.map((_, i) => {
        let a = 0, wsum = 0;
        for (let j = Math.max(0, i - R); j <= Math.min(series.length - 1, i + R); j++) if (Number.isFinite(series[j])) { const w = Math.exp(-((j - i) ** 2) / (2 * sig * sig)); a += w * series[j]; wsum += w; }
        return wsum > 0 ? a / wsum : series[i];
      }));
    }
  }
  const out = base.map((d, i) => {
    if (!d.world || d.world.length < 33) return d;
    const w = d.world;
    const dec = decisions[i];
    // new depth delta per changeable bone (child z - parent z, MediaPipe convention)
    const dz = new Map<number, number>();
    const k = opts.fitClipK ? kClip : kOf[i];
    for (const bn of CHANGEABLE) {
      if (opts.bones && !opts.bones.includes(bn.name)) continue;
      n++;
      const pa = bn.pt(w, 'a'), pb = bn.pt(w, 'b');
      const old = pb.z - pa.z;
      const r = dec[bn.name];
      const sm = smoothDz.get(bn.name);
      if (sm) {
        // smoothed fit series: every frame takes it (undecided frames were MediaPipe's own value before smoothing)
        if (r && r.conf >= minConf) decided++;
        if (Math.sign(sm[i]) !== Math.sign(old)) flipped++;
        dz.set(bn.b, sm[i]);
        continue;
      }
      if (!r || r.conf < minConf || r.sign === 0) continue;
      if (opts.minRel && Math.abs(old) < opts.minRel * Math.hypot(pb.x - pa.x, pb.y - pa.y, old)) continue;
      const fz = needFore ? fore(i, flips[i] ? DEPTH_BONES.find((x) => x.name === SWAP_BONE[bn.name])! : bn) : 1;
      if (opts.minFore && fz < opts.minFore) continue;
      decided++;
      // disparity up (nearer) = z down (MediaPipe: +z away)
      const want = -r.sign;
      let nz = old;
      if (opts.mode === 'sign') nz = Math.sign(old) === want ? old : -old;
      else if (opts.mode === 'fit') { if (k > 0) nz = -k * r.slope; }
      else {
        // elevation asin(fz) with MediaPipe's image-plane part: |dz| = |xy| tan(asin fz) (refine then rescales to L)
        const xy = Math.hypot(pb.x - pa.x, pb.y - pa.y), f = Math.min(0.97, fz);
        nz = want * xy * (f / Math.sqrt(1 - f * f));
      }
      if (Math.sign(nz) !== Math.sign(old)) flipped++;
      dz.set(bn.b, nz);
    }
    if (!dz.size) return d;
    // rebuild z down the tree: z(child) = z'(parent) + (changed delta, else the original offset)
    const oldZ = (k2: number) => P(w, k2).z;
    const newZ = new Map<number, number>([[HIPC, oldZ(HIPC)]]);
    for (const c of ORDER) {
      const p = PARENT[c];
      newZ.set(c, newZ.get(p)! + (dz.has(c) ? dz.get(c)! : oldZ(c) - oldZ(p)));
    }
    // the trunk changes the shoulder centre: SHC's children follow it (shoulders keep their offsets from SHC)
    const world = w.map((l, j) => ({ ...l, z: newZ.get(j) ?? l.z }));
    return { ...d, world };
  });
  return { dets: out, decisions, flips, stats: { decided: n ? decided / n : 0, flipped: n ? flipped / n : 0 } };
}

/** The recommended opt-in form (docs/video-guided-results/depth-sign.md): limbs, fitted depth, smoothed (sigma 200 ms). */
export const DEPTH_SIGN_DEFAULT: DepthSignOptions = {
  mode: 'fit', bones: ['l_upper_arm', 'r_upper_arm', 'l_forearm', 'r_forearm', 'l_thigh', 'r_thigh', 'l_shin', 'r_shin'], fitSmoothMs: 200,
};

/**
 * Opt-in entry point: a video input whose detections carry the depth model's per-bone depth (videoMotion(withDepthSign(v,
 * samples)) then runs the usual retarget). Not used by any default path: the server receives landmarks only.
 */
export function withDepthSign<T extends { dets: FrameDet[]; aspect: number; track?: { facing?: 'camera' | 'auto' } }>(v: T, samples: DepthSamples, opts: Partial<DepthSignOptions> = {}): T {
  return { ...v, dets: applyDepthSign(v.dets, samples, v.aspect, { ...DEPTH_SIGN_DEFAULT, facing: v.track?.facing, ...opts }).dets };
}
