// Dance-motion statistics shared by real dance mocap (AIST++ keypoints, our dance takes) and generated clips
// (docs/critic.md, "measure against the real version"). Everything works on a 13-point skeleton in metres, Y up,
// sampled at a fixed rate, so a COCO keypoint track and our FK trace are measured the same way. Pure.
import type { HumanoidClip, JointName, Vec3 } from '../types.js';
import { sampleClip } from '../sample.js';
import { fk } from '../skeleton.js';

export const SKEL_POINTS = ['head', 'lsh', 'rsh', 'le', 're', 'lw', 'rw', 'lhip', 'rhip', 'lk', 'rk', 'la', 'ra'] as const;
export type SkelPoint = (typeof SKEL_POINTS)[number];
export type SkelFrame = Record<SkelPoint, Vec3>;
export interface SkelTrack { fps: number; frames: SkelFrame[] }

/** Feature names, in report order. All are scale-free (divided by leg length or height) or in seconds / degrees. */
export const DANCE_FEATURES = [
  'bounce_amp', 'bounce_period_s', 'bounce_reg', 'knee_flex_mean', 'knee_flex_range', 'stance_width',
  'sway_amp', 'trunk_lean_mean', 'trunk_lean_std', 'head_bob_amp', 'head_lag_ms',
  'wrist_speed', 'wrist_speed_p90', 'ankle_speed', 'sync', 'accel_ratio', 'wrist_above_shoulder', 'planted_frac',
] as const;
export type DanceFeature = (typeof DANCE_FEATURES)[number];
export type DanceFeatures = Record<DanceFeature, number>;

/** What each feature means, which body part it belongs to, and the plain-language direction when it is low / high. */
export const FEATURE_INFO: Record<DanceFeature, { part: 'legs' | 'spine' | 'head' | 'arms' | 'whole'; what: string; low: string; high: string }> = {
  bounce_amp: { part: 'legs', what: 'vertical hip bounce (peak to peak / leg length)', low: 'bounce deeper: the hips should drop and rise on every count', high: 'bounce less: the hips pump too much' },
  bounce_period_s: { part: 'legs', what: 'period of the hip bounce (s)', low: 'the bounce is faster than real dancers bounce', high: 'the bounce is slower than real dancers bounce' },
  bounce_reg: { part: 'legs', what: 'regularity of the bounce (autocorrelation at its period)', low: 'make the bounce a steady pulse on the count', high: 'the bounce is metronomic; real dancers vary it slightly' },
  knee_flex_mean: { part: 'legs', what: 'mean knee bend (deg)', low: 'bend the knees more', high: 'the knees are bent much deeper than real dancers hold them; stand a little taller' },
  knee_flex_range: { part: 'legs', what: 'knee bend range p10-p90 (deg)', low: 'the knees should flex and extend more with the bounce', high: 'the knee bend varies too much' },
  stance_width: { part: 'legs', what: 'median ankle distance / leg length', low: 'widen the stance', high: 'the stance is wider than real dancers stand; narrow it' },
  sway_amp: { part: 'legs', what: 'side-to-side and front-back hip sway (2 x std / leg length)', low: 'shift the weight side to side more', high: 'the hips sway too much' },
  trunk_lean_mean: { part: 'spine', what: 'mean trunk lean from vertical (deg)', low: 'lean the chest forward a little more', high: 'the trunk leans more than real dancers' },
  trunk_lean_std: { part: 'spine', what: 'trunk lean variation (deg)', low: 'the torso is rigid: let the chest move with the bounce (pops, small leans)', high: 'the torso flops around' },
  head_bob_amp: { part: 'head', what: 'head bob relative to the chest (2 x std / height)', low: 'let the head bob with the rhythm', high: 'the head bobs too much' },
  head_lag_ms: { part: 'head', what: 'lag of the head behind the chest (ms, + = head follows)', low: 'the head should follow the chest slightly, not lead it', high: 'the head lags the chest too much' },
  wrist_speed: { part: 'arms', what: 'mean wrist speed relative to the pelvis (heights / s)', low: 'the arms are too still: keep them moving with the music', high: 'the arms move faster than real dancers' },
  wrist_speed_p90: { part: 'arms', what: 'p90 wrist speed (heights / s)', low: 'the arm hits are too soft: sharpen the accents', high: 'the arm hits are too violent' },
  ankle_speed: { part: 'legs', what: 'mean ankle speed relative to the pelvis (heights / s)', low: 'the feet barely move: step / lift the free foot more', high: 'the feet move a lot more than in real dancing' },
  sync: { part: 'whole', what: 'mean correlation of the wrist, ankle and head speed curves (lockstep)', low: 'the limbs are uncoordinated', high: 'every limb starts and stops together (lockstep): offset the parts slightly' },
  accel_ratio: { part: 'whole', what: 'mean |acceleration| / mean speed of the wrists (1/s): sharpness of accents', low: 'the motion is mushy: sharpen the hits on the count', high: 'the motion is jerky' },
  wrist_above_shoulder: { part: 'arms', what: 'fraction of frames a wrist is above its shoulder', low: 'raise the arms more often', high: 'the arms are up much more than usual' },
  planted_frac: { part: 'legs', what: 'fraction of frames with at least one foot planted', low: 'the feet are rarely planted (floaty)', high: 'the feet are glued to the floor' },
};

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const mid = (a: Vec3, b: Vec3): Vec3 => mul(add(a, b), 0.5);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const std = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };
export function quantile(xs: number[], q: number): number {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const p = (s.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p);
  return s[lo] + (s[hi] - s[lo]) * (p - lo);
}
const median = (xs: number[]) => quantile(xs, 0.5);
const angleDeg = (a: Vec3, b: Vec3) => (Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (len(a) * len(b) || 1)))) * 180) / Math.PI;

function movingMean(xs: number[], w: number): number[] {
  const h = Math.max(1, Math.floor(w / 2));
  const cs = [0];
  for (const x of xs) cs.push(cs[cs.length - 1] + x);
  return xs.map((_, i) => { const a = Math.max(0, i - h), b = Math.min(xs.length, i + h + 1); return (cs[b] - cs[a]) / (b - a); });
}
function corr(a: number[], b: number[]): number {
  const ma = mean(a), mb = mean(b);
  let s = 0, sa = 0, sb = 0;
  for (let i = 0; i < a.length; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; }
  return sa > 0 && sb > 0 ? s / Math.sqrt(sa * sb) : 0;
}
function lagCorr(a: number[], b: number[], lag: number): number {
  return lag >= 0 ? corr(a.slice(0, a.length - lag), b.slice(lag)) : corr(a.slice(-lag), b.slice(0, b.length + lag));
}
function speeds(ps: Vec3[], fps: number): number[] {
  return ps.map((_, i) => { const a = Math.max(0, i - 1), b = Math.min(ps.length - 1, i + 1); return b > a ? (len(sub(ps[b], ps[a])) * fps) / (b - a) : 0; });
}

/** Dance features of a skeleton track (at least ~2 s). */
export function danceFeatures(tr: SkelTrack): DanceFeatures {
  const F = tr.frames, fps = tr.fps;
  const pelvis = F.map((f) => mid(f.lhip, f.rhip));
  const chest = F.map((f) => mid(f.lsh, f.rsh));
  const legLen = median(F.flatMap((f) => [len(sub(f.lhip, f.lk)) + len(sub(f.lk, f.la)), len(sub(f.rhip, f.rk)) + len(sub(f.rk, f.ra))]));
  const height = median(F.map((f) => f.head[1] - Math.min(f.la[1], f.ra[1]))) + 0.1;
  // bounce: hip height minus its ~0.8 s moving mean
  const hy = pelvis.map((p) => p[1]);
  const hyMM = movingMean(hy, Math.round(0.8 * fps));
  const hyHP = hy.map((y, i) => y - hyMM[i]);
  const bounce_amp = (2 * std(hyHP)) / legLen;
  let bestLag = 0, bestC = -1;
  for (let lag = Math.round(0.25 * fps); lag <= Math.round(1.2 * fps) && lag < hyHP.length - 5; lag++) {
    const c = lagCorr(hyHP, hyHP, lag);
    if (c > bestC) { bestC = c; bestLag = lag; }
  }
  // knees
  const knee = (h: Vec3, k: Vec3, a: Vec3) => 180 - angleDeg(sub(h, k), sub(a, k));
  const kf = F.flatMap((f) => [knee(f.lhip, f.lk, f.la), knee(f.rhip, f.rk, f.ra)]);
  const horiz = (v: Vec3) => Math.hypot(v[0], v[2]);
  const stance = median(F.map((f) => horiz(sub(f.la, f.ra)))) / legLen;
  // sway: horizontal hip displacement relative to the feet midpoint, high-passed
  const swayX = F.map((f, i) => sub(pelvis[i], mid(f.la, f.ra)));
  const sx = swayX.map((v) => v[0]), sz = swayX.map((v) => v[2]);
  const hp = (xs: number[]) => { const m = movingMean(xs, Math.round(1.5 * fps)); return xs.map((x, i) => x - m[i]); };
  const sway_amp = (2 * Math.hypot(std(hp(sx)), std(hp(sz)))) / legLen;
  const lean = F.map((f, i) => angleDeg(sub(chest[i], pelvis[i]), [0, 1, 0]));
  const headRel = F.map((f, i) => f.head[1] - chest[i][1]);
  const head_bob_amp = (2 * std(hp(headRel))) / height;
  // pelvis-relative limb speeds
  const rel = (k: SkelPoint) => F.map((f, i) => sub(f[k], pelvis[i]));
  const sp = (k: SkelPoint) => speeds(rel(k), fps).map((v) => v / height);
  const lw = sp('lw'), rw = sp('rw'), la = sp('la'), ra = sp('ra'), hd = sp('head');
  const ch = speeds(chest.map((c, i) => sub(c, pelvis[i])), fps);
  const hs = speeds(F.map((f, i) => sub(f.head, pelvis[i])), fps);
  let lagBest = 0, lagC = -2;
  for (let l = -Math.round(0.25 * fps); l <= Math.round(0.25 * fps); l++) { const c = lagCorr(ch, hs, l); if (c > lagC) { lagC = c; lagBest = l; } }
  const curves = [lw, rw, la, ra, hd];
  const pc: number[] = [];
  for (let a = 0; a < curves.length; a++) for (let b = a + 1; b < curves.length; b++) pc.push(corr(curves[a], curves[b]));
  const wr = [...lw, ...rw];
  const acc = (v: number[]) => v.map((_, i) => { const a = Math.max(0, i - 1), b = Math.min(v.length - 1, i + 1); return b > a ? (Math.abs(v[b] - v[a]) * fps) / (b - a) : 0; });
  const floorY = quantile(F.flatMap((f) => [f.la[1], f.ra[1]]), 0.02);
  const lAbs = speeds(F.map((f) => f.la), fps), rAbs = speeds(F.map((f) => f.ra), fps);
  const planted = F.map((f, i) => (f.la[1] - floorY < 0.05 && lAbs[i] < 0.25) || (f.ra[1] - floorY < 0.05 && rAbs[i] < 0.25));
  return {
    bounce_amp,
    bounce_period_s: bestLag / fps,
    bounce_reg: Math.max(0, bestC),
    knee_flex_mean: mean(kf),
    knee_flex_range: quantile(kf, 0.9) - quantile(kf, 0.1),
    stance_width: stance,
    sway_amp,
    trunk_lean_mean: mean(lean),
    trunk_lean_std: std(lean),
    head_bob_amp,
    head_lag_ms: (lagBest * 1000) / fps,
    wrist_speed: mean(wr),
    wrist_speed_p90: quantile(wr, 0.9),
    ankle_speed: mean([...la, ...ra]),
    sync: mean(pc),
    accel_ratio: mean(acc(lw).concat(acc(rw))) / Math.max(1e-6, mean(wr)),
    wrist_above_shoulder: mean(F.map((f) => (f.lw[1] > f.lsh[1] || f.rw[1] > f.rsh[1] ? 1 : 0))),
    planted_frac: mean(planted.map((x) => (x ? 1 : 0))),
  };
}

const OURS: Record<SkelPoint, JointName> = {
  head: 'head', lsh: 'l_shoulder', rsh: 'r_shoulder', le: 'l_elbow', re: 'r_elbow', lw: 'l_wrist', rw: 'r_wrist',
  lhip: 'l_hip', rhip: 'r_hip', lk: 'l_knee', rk: 'r_knee', la: 'l_ankle', ra: 'r_ankle',
};

/** Our clip (or a window of it) as a skeleton track, through the engine's sampler + FK. */
export function clipSkel(clip: HumanoidClip, fps = 30, t0 = 0, t1 = clip.durationMs): SkelTrack {
  const frames: SkelFrame[] = [];
  for (let t = t0; t <= t1 + 1e-6; t += 1000 / fps) {
    const s = sampleClip(clip, Math.min(clip.durationMs, t));
    const w = fk(s.joints, s.root);
    frames.push(Object.fromEntries(SKEL_POINTS.map((k) => [k, w[OURS[k]] as Vec3])) as SkelFrame);
  }
  return { fps, frames };
}

/** COCO-17 keypoints (AIST++ keypoints3d, cm, Y up) -> skeleton track (m); head = the ears' midpoint. */
export function cocoSkel(data: Float64Array, n: number, fps: number, step = 1): SkelTrack {
  const p = (f: number, k: number): Vec3 => [data[(f * 17 + k) * 3] / 100, data[(f * 17 + k) * 3 + 1] / 100, data[(f * 17 + k) * 3 + 2] / 100];
  const frames: SkelFrame[] = [];
  for (let f = 0; f < n; f += step) {
    frames.push({ head: mid(p(f, 3), p(f, 4)), lsh: p(f, 5), rsh: p(f, 6), le: p(f, 7), re: p(f, 8), lw: p(f, 9), rw: p(f, 10), lhip: p(f, 11), rhip: p(f, 12), lk: p(f, 13), rk: p(f, 14), la: p(f, 15), ra: p(f, 16) });
  }
  return { fps: fps / step, frames };
}

/** Robust reference statistics of a feature over a corpus. */
export interface FeatureStat { n: number; p10: number; p25: number; median: number; p75: number; p90: number }
export interface DanceStats {
  version: number;
  builtAt: string;
  sources: Array<{ id: string; name: string; licence: string; attribution: string; sequences: number }>;
  /** Reference sets: 'aist_basic' (AIST++ basic choreographies), 'aist_all', 'takes' (our dance mocap). */
  sets: Record<string, Record<DanceFeature, FeatureStat>>;
}

export function featureStats(rows: DanceFeatures[]): Record<DanceFeature, FeatureStat> {
  return Object.fromEntries(DANCE_FEATURES.map((k) => {
    const xs = rows.map((r) => r[k]).filter(Number.isFinite);
    return [k, { n: xs.length, p10: quantile(xs, 0.1), p25: quantile(xs, 0.25), median: quantile(xs, 0.5), p75: quantile(xs, 0.75), p90: quantile(xs, 0.9) }];
  })) as Record<DanceFeature, FeatureStat>;
}

/** Robust z: distance from the median in units of the reference's spread (IQR / 1.35, floored). */
export function robustZ(x: number, s: FeatureStat): number {
  const sigma = Math.max((s.p75 - s.p25) / 1.35, Math.abs(s.median) * 0.08, 1e-6);
  return (x - s.median) / sigma;
}
