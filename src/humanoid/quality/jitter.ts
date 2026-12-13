// Jitter metric (docs/jitter.md): how much high-frequency, back-and-forth motion a clip has, per joint and for the
// root, hands and feet, so generated clips can be compared with real mocap (data/motionlib, 174 takes at 30 fps).
//
// Every clip is resampled through the engine's own sampler at a fixed rate (default 30 fps, the mocap rate), then:
//   hfFrac    share of the angular (or linear) velocity power above HF_CUT_HZ (6 Hz); Hann window, mean removed.
//             Pooled over a group as sum(HF power) / sum(power), so still joints do not dominate.
//   hfRms     RMS of that high-frequency velocity (deg/s for joints, m/s for points): the absolute amount of shake.
//   jerk      |third derivative| of the rotation (deg/s^3) or position (m/s^3), p50 / p95 / p99, raw (no smoothing).
//   revPerS   direction reversals per second: the velocity turns by more than 120 deg against the last strong
//             velocity, both above a floor (REV_MIN_DEG / REV_MIN_M), so drift and noise near rest do not count.
//   jumpP99   p99 of the frame-to-frame velocity change |v_i - v_(i-1)| (a pop shows up here first).
// Joints use the local rotation (parent frame): the angular velocity is the log map of q_i * q_(i-1)^-1.
// Points: root = pelvis translation in the world; hands (wrists) and feet (ankles) in the body frame (root
// position and yaw removed), so a walk's travel does not count as hand motion; headPos = the head joint, body frame.
// Pure and deterministic; browser-safe.
import { Quaternion } from 'three';
import { JOINTS, type HumanoidClip, type JointName, type RootTransform, type Vec3 } from '../types.js';
import { eulerToQuat, fk } from '../skeleton.js';
import { sampleClip, type ClipSample } from '../sample.js';

export const JITTER_FPS = 30;
export const HF_CUT_HZ = 6;
/** Reversal floors: below these speeds a direction change is drift, not a reversal. */
export const REV_MIN_DEG = 20;
export const REV_MIN_M = 0.05;

export const JITTER_GROUPS = {
  trunk: ['hips', 'spine', 'chest'],
  head: ['neck', 'head'],
  arms: ['l_shoulder', 'l_elbow', 'r_shoulder', 'r_elbow'],
  wrists: ['l_wrist', 'r_wrist'],
  legs: ['l_hip', 'l_knee', 'r_hip', 'r_knee'],
  ankles: ['l_ankle', 'r_ankle'],
} as const satisfies Record<string, readonly JointName[]>;
export type JitterGroup = keyof typeof JITTER_GROUPS;
export const JITTER_POINTS = ['root', 'headPos', 'hands', 'feet'] as const;
export type JitterPoint = (typeof JITTER_POINTS)[number];

export interface JitterCell {
  hfFrac: number;
  hfRms: number;
  jerkP50: number;
  jerkP95: number;
  jerkP99: number;
  revPerS: number;
  jumpP99: number;
}

export interface JitterStats {
  fps: number;
  durationS: number;
  joints: Record<JointName, JitterCell>;
  groups: Record<JitterGroup, JitterCell>;
  points: Record<JitterPoint, JitterCell>;
  /** Headline: power-weighted HF share over all joints, and mean reversals per second over all joints. */
  all: JitterCell;
}

/** One channel set: velocity vectors per frame (n-1 of them). */
interface Channel { v: Vec3[] }

interface ChannelRaw {
  /** total and HF power (sum over components and frequency bins, per-sample normalized) */
  pTot: number;
  pHf: number;
  n: number;
  jerk: number[];
  rev: number;
  jumps: number[];
}

const quantile = (xs: number[], p: number): number => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const x = p * (s.length - 1);
  const i = Math.floor(x);
  return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (x - i) : s[i];
};
const norm = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);

/** Power of a real signal above / in total (DFT, Hann window, mean removed). Returns [total, hf] summed over bins. */
export function bandPower(x: number[], fps: number, cutHz = HF_CUT_HZ): [number, number] {
  const n = x.length;
  if (n < 8) return [0, 0];
  const m = x.reduce((s, v) => s + v, 0) / n;
  const w = x.map((v, i) => (v - m) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))));
  let tot = 0, hf = 0;
  const half = Math.floor(n / 2);
  for (let k = 1; k <= half; k++) {
    let re = 0, im = 0;
    const a = (-2 * Math.PI * k) / n;
    for (let i = 0; i < n; i++) { re += w[i] * Math.cos(a * i); im += w[i] * Math.sin(a * i); }
    const p = (re * re + im * im) / n;
    tot += p;
    if ((k * fps) / n > cutHz) hf += p;
  }
  return [tot, hf];
}

function channelRaw(ch: Channel, fps: number, revMin: number): ChannelRaw {
  const v = ch.v;
  let pTot = 0, pHf = 0;
  for (let c = 0; c < 3; c++) {
    const [t, h] = bandPower(v.map((x) => x[c]), fps);
    pTot += t;
    pHf += h;
  }
  const jumps: number[] = [];
  for (let i = 1; i < v.length; i++) jumps.push(norm([v[i][0] - v[i - 1][0], v[i][1] - v[i - 1][1], v[i][2] - v[i - 1][2]]));
  const jerk: number[] = [];
  for (let i = 2; i < v.length; i++) {
    const d: Vec3 = [0, 1, 2].map((c) => v[i][c] - 2 * v[i - 1][c] + v[i - 2][c]) as Vec3;
    jerk.push(norm(d) * fps * fps);
  }
  let rev = 0;
  let ref: Vec3 | undefined;
  for (const x of v) {
    const s = norm(x);
    if (s < revMin) continue;
    if (!ref) { ref = x; continue; }
    const cos = (x[0] * ref[0] + x[1] * ref[1] + x[2] * ref[2]) / (s * norm(ref));
    if (cos < -0.5) { rev++; ref = x; } else if (cos > 0.5) ref = x;
  }
  return { pTot, pHf, n: v.length, jerk, rev, jumps };
}

function cellOf(raws: ChannelRaw[], durationS: number): JitterCell {
  const pTot = raws.reduce((s, r) => s + r.pTot, 0);
  const pHf = raws.reduce((s, r) => s + r.pHf, 0);
  const n = raws.reduce((s, r) => s + r.n, 0);
  const jerk = raws.flatMap((r) => r.jerk);
  const jumps = raws.flatMap((r) => r.jumps);
  return {
    hfFrac: pTot > 1e-12 ? pHf / pTot : 0,
    // Parseval: mean square of the HF part ~ 2 * sum(HF bins) / n (one-sided spectrum); /0.375 undoes the Hann loss
    hfRms: n ? Math.sqrt((2 * pHf) / 0.375 / n) : 0,
    jerkP50: quantile(jerk, 0.5),
    jerkP95: quantile(jerk, 0.95),
    jerkP99: quantile(jerk, 0.99),
    revPerS: raws.length && durationS > 0 ? raws.reduce((s, r) => s + r.rev, 0) / raws.length / durationS : 0,
    jumpP99: quantile(jumps, 0.99),
  };
}

export type Sampler = (tMs: number) => ClipSample;

/** Per-frame samples at `fps` over [0, durationMs]. */
export function sampleFrames(clip: HumanoidClip, fps = JITTER_FPS, sampler: Sampler = (t) => sampleClip(clip, t)): { t: number[]; s: ClipSample[] } {
  const step = 1000 / fps;
  const t: number[] = [];
  for (let i = 0; i * step <= clip.durationMs + 1e-6; i++) t.push(i * step);
  return { t, s: t.map((x) => sampler(x)) };
}

const qa = new Quaternion(), qb = new Quaternion(), qd = new Quaternion();

/** Angular velocity (deg/s, vector) of each joint between consecutive frames. */
function angularVel(frames: ClipSample[], j: JointName, fps: number): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 1; i < frames.length; i++) {
    eulerToQuat(frames[i - 1].joints[j], qa);
    eulerToQuat(frames[i].joints[j], qb);
    qd.copy(qb).multiply(qa.invert());
    if (qd.w < 0) qd.set(-qd.x, -qd.y, -qd.z, -qd.w);
    const s = Math.hypot(qd.x, qd.y, qd.z);
    const ang = 2 * Math.atan2(s, qd.w);
    const k = s > 1e-12 ? ((ang * 180) / Math.PI) * fps / s : 0;
    out.push([qd.x * k, qd.y * k, qd.z * k]);
  }
  return out;
}

function bodyFrame(p: Vec3, r: RootTransform): Vec3 {
  const a = (-r.yaw * Math.PI) / 180;
  const c = Math.cos(a), sn = Math.sin(a);
  const d: Vec3 = [p[0] - r.x, p[1], p[2] - r.z];
  return [c * d[0] + sn * d[2], d[1], -sn * d[0] + c * d[2]];
}

const linVel = (p: Vec3[], fps: number): Vec3[] => p.slice(1).map((x, i) => [(x[0] - p[i][0]) * fps, (x[1] - p[i][1]) * fps, (x[2] - p[i][2]) * fps]);

/** Jitter stats of pre-sampled frames (see sampleFrames). */
export function jitterOfFrames(frames: ClipSample[], fps = JITTER_FPS): JitterStats {
  const durationS = Math.max(1e-6, (frames.length - 1) / fps);
  const raw = {} as Record<JointName, ChannelRaw>;
  for (const j of JOINTS) raw[j] = channelRaw({ v: angularVel(frames, j, fps) }, fps, REV_MIN_DEG);
  const joints = {} as Record<JointName, JitterCell>;
  for (const j of JOINTS) joints[j] = cellOf([raw[j]], durationS);
  const groups = {} as Record<JitterGroup, JitterCell>;
  for (const g of Object.keys(JITTER_GROUPS) as JitterGroup[]) groups[g] = cellOf(JITTER_GROUPS[g].map((j) => raw[j]), durationS);
  const w = frames.map((s) => fk(s.joints, s.root));
  const rootP = frames.map((s) => [s.root.x, s.root.y, s.root.z] as Vec3);
  const body = (j: JointName) => w.map((f, i) => bodyFrame(f[j], frames[i].root));
  const pr = (p: Vec3[]) => channelRaw({ v: linVel(p, fps) }, fps, REV_MIN_M);
  const points: Record<JitterPoint, JitterCell> = {
    root: cellOf([pr(rootP)], durationS),
    headPos: cellOf([pr(body('head'))], durationS),
    hands: cellOf([pr(body('l_wrist')), pr(body('r_wrist'))], durationS),
    feet: cellOf([pr(body('l_ankle')), pr(body('r_ankle'))], durationS),
  };
  return { fps, durationS, joints, groups, points, all: cellOf(JOINTS.map((j) => raw[j]), durationS) };
}

/** Jitter stats of a clip, sampled at `fps` through `sampler` (default: sampleClip, every layer on). */
export function jitterStats(clip: HumanoidClip, opts: { fps?: number; sampler?: Sampler } = {}): JitterStats {
  const fps = opts.fps ?? JITTER_FPS;
  return jitterOfFrames(sampleFrames(clip, fps, opts.sampler).s, fps);
}

/** Flat summary (for tables): group/point -> cell, plus 'all'. */
export function jitterSummary(s: JitterStats): Record<string, JitterCell> {
  return { all: s.all, ...s.groups, ...s.points };
}

// ---------- pops: isolated velocity steps ----------
/** A pop: the frame-to-frame velocity change spikes above POP_MIN and POP_RATIO x its neighbourhood's median. */
export const POP_MIN_DEG = 40;
export const POP_RATIO = 3;
export interface Pop { joint: JointName; frame: number; tMs: number; jump: number }

/** Isolated velocity steps per joint (C1 breaks: a layer switching, a clamp engaging, a key-path kink). */
export function findPops(frames: ClipSample[], fps: number, minDeg = POP_MIN_DEG * (fps / 30)): Pop[] {
  const out: Pop[] = [];
  for (const j of JOINTS) {
    const v = angularVel(frames, j, fps);
    const jump = v.map((x, i) => (i ? norm([x[0] - v[i - 1][0], x[1] - v[i - 1][1], x[2] - v[i - 1][2]]) : 0));
    for (let i = 1; i < jump.length; i++) {
      if (jump[i] < minDeg) continue;
      const nb: number[] = [];
      for (let k = i - 4; k <= i + 4; k++) if (k !== i && k > 0 && k < jump.length && Math.abs(k - i) > 1) nb.push(jump[k]);
      const med = quantile(nb, 0.5);
      if (!(jump[i] > POP_RATIO * Math.max(med, 1)) || jump[i] < Math.max(...jump.slice(Math.max(1, i - 1), i + 2))) continue;
      out.push({ joint: j, frame: i, tMs: ((i + 1) * 1000) / fps, jump: Math.round(jump[i]) });
    }
  }
  return out.sort((a, b) => a.tMs - b.tMs);
}
