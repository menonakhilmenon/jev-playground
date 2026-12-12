// Quality-scorecard metrics: a generated clip vs the real mocap clip for the same prompt. Pure functions over
// MotionSeries (see series.ts); every definition is documented in docs/quality/README.md.
//
//   timing   duration ratio, frozen fraction, mean/peak speed of hips/head/wrists (world space)
//   texture  per-joint speed-distribution distance (Wasserstein-1, body frame), jerk, lockstep (movement-onset
//            simultaneity across joints, from local joint angular speeds)
//   pose     distance from each generated frame to its nearest real frame in a pooled mocap reference set
//   physics  Tier 1 pass rate and hard fails (computed by the caller with runHumanoidChecks; scored here)
// Each sub-metric maps to a 0..1 component (1 = indistinguishable from the real clip); the headline realism score
// is their weighted mean, so a real clip scored against itself gets exactly 1.
import { JOINTS, type JointName, type Vec3 } from '../types.js';
import { BONES } from '../judge/beats.js';
import type { MotionSeries, Quat } from './series.js';

// ------------------------------------------------------------------------------------------------------------
// Constants
// ------------------------------------------------------------------------------------------------------------

export const Q = {
  /** frozen: an interval is frozen when every joint's world speed is below this (m/s). */
  frozenSpeed: 0.1,
  /** Smoothing radius (frames) of positions before speeds (1 = 3-frame centered mean) and before jerk (2 = 5-frame). */
  speedSmooth: 1,
  jerkSmooth: 2,
  /** Joints for the mean/peak speed ratio (world space). */
  keyJoints: ['hips', 'head', 'l_wrist', 'r_wrist'] as JointName[],
  /** Joints for jerk statistics (body frame). */
  jerkJoints: ['head', 'l_elbow', 'l_wrist', 'r_elbow', 'r_wrist', 'l_knee', 'l_ankle', 'r_knee', 'r_ankle'] as JointName[],
  /** Floor for the W1 normalizer (m/s): idle clips have tiny speeds. */
  w1Floor: 0.05,
  /** lockstep: a burst is a run of local angular speed > burstLow (deg/s) that peaks above burstHigh. */
  burstLow: 10,
  burstHigh: 40,
  /** lockstep: burst onset = first frame at >= this fraction of the burst's own peak. */
  onsetFrac: 0.25,
  /** lockstep: onsets within this of a cluster's first onset belong to the same movement event (ms). */
  clusterMs: 300,
  /** lockstep: an onset is "simultaneous" when within this of its cluster's median onset (ms). */
  simultaneousMs: 50,
  /** lockstep: clusters with fewer joints than this are ignored. */
  minClusterJoints: 3,
  /** pose realism: descriptor rate (frames/s) for generated frames and the reference pool. */
  poseFps: 10,
} as const;

/** Component scales: component = exp(-distance / scale). */
export const SCALES = {
  /** |ln ratio| scale for duration and speeds: a 2x error gives exp(-1) = 0.37. */
  ratio: Math.LN2,
  /** |ln ratio| scale for jerk p95: a 4x error gives 0.37. */
  jerkRatio: Math.log(4),
  /** absolute frozen-fraction difference. */
  frozen: 0.2,
  /** W1 / real mean speed. */
  speedDist: 0.5,
  /** |ln ratio| scale for the movement-onset spread (floored at onsetSpreadFloorMs): 2x too simultaneous gives 0.37. */
  lockstep: Math.LN2,
  onsetSpreadFloorMs: 15,
  /** mean nearest-real-frame distance, degrees. */
  poseDeg: 10,
} as const;

export const WEIGHTS = {
  duration: 0.05,
  frozen: 0.1,
  meanSpeed: 0.075,
  peakSpeed: 0.075,
  speedDist: 0.15,
  jerk: 0.1,
  lockstep: 0.15,
  pose: 0.2,
  physics: 0.1,
} as const;
export type ComponentName = keyof typeof WEIGHTS;
export const COMPONENTS = Object.keys(WEIGHTS) as ComponentName[];

// ------------------------------------------------------------------------------------------------------------
// Small numeric helpers
// ------------------------------------------------------------------------------------------------------------

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/** Quantile by linear interpolation on a sorted copy. */
export function quantile(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return quantileSorted(s, p);
}
function quantileSorted(s: number[], p: number): number {
  const x = (s.length - 1) * Math.min(1, Math.max(0, p));
  const i = Math.floor(x);
  const f = x - i;
  return i + 1 < s.length ? s[i] * (1 - f) + s[i + 1] * f : s[i];
}

/** Wasserstein-1 distance between two 1-D empirical distributions (integral of |Qa(p) - Qb(p)| dp, 200-point grid). */
export function wasserstein1(a: number[], b: number[], grid = 200): number {
  if (!a.length || !b.length) return NaN;
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  let s = 0;
  for (let k = 0; k < grid; k++) {
    const p = (k + 0.5) / grid;
    s += Math.abs(quantileSorted(sa, p) - quantileSorted(sb, p));
  }
  return s / grid;
}

export function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return NaN;
  const ma = mean(a.slice(0, n));
  const mb = mean(b.slice(0, n));
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    sab += x * y;
    saa += x * x;
    sbb += y * y;
  }
  return saa > 1e-12 && sbb > 1e-12 ? sab / Math.sqrt(saa * sbb) : NaN;
}

/** Centered moving average with radius r (edges use the available window). */
export function smooth(xs: number[], r: number): number[] {
  if (r <= 0) return [...xs];
  return xs.map((_, i) => {
    let s = 0, n = 0;
    for (let k = Math.max(0, i - r); k <= Math.min(xs.length - 1, i + r); k++) {
      s += xs[k];
      n++;
    }
    return s / n;
  });
}
function smoothVec(ps: Vec3[], r: number): Vec3[] {
  const xs = smooth(ps.map((p) => p[0]), r);
  const ys = smooth(ps.map((p) => p[1]), r);
  const zs = smooth(ps.map((p) => p[2]), r);
  return ps.map((_, i) => [xs[i], ys[i], zs[i]]);
}

const J = (j: JointName) => JOINTS.indexOf(j);

/** Per joint: world positions over time. */
function worldTracks(s: MotionSeries): Vec3[][] {
  return JOINTS.map((_, j) => s.world.map((f) => f[j]));
}

/** Per joint: positions in the character's body frame (root x/z removed, yaw removed; height kept). */
export function bodyTracks(s: MotionSeries): Vec3[][] {
  return JOINTS.map((_, j) =>
    s.world.map((f, i) => {
      const r = s.root[i];
      const a = (-r.yaw * Math.PI) / 180;
      const c = Math.cos(a), sn = Math.sin(a);
      const d: Vec3 = [f[j][0] - r.x, f[j][1], f[j][2] - r.z];
      return [c * d[0] + sn * d[2], d[1], -sn * d[0] + c * d[2]];
    }),
  );
}

function speeds(track: Vec3[], fps: number, r: number): number[] {
  const p = smoothVec(track, r);
  const out: number[] = [];
  for (let i = 1; i < p.length; i++) out.push(norm(sub(p[i], p[i - 1])) * fps);
  return out;
}

function jerks(track: Vec3[], fps: number, r: number): number[] {
  const p = smoothVec(track, r);
  const out: number[] = [];
  const f3 = fps * fps * fps;
  for (let i = 0; i + 3 < p.length; i++) {
    const d: Vec3 = [0, 1, 2].map((k) => p[i + 3][k] - 3 * p[i + 2][k] + 3 * p[i + 1][k] - p[i][k]) as Vec3;
    out.push(norm(d) * f3);
  }
  return out;
}

function quatAngleDeg(a: Quat, b: Quat): number {
  const d = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
  return (2 * Math.acos(d) * 180) / Math.PI;
}

/** Per joint: local angular speed (deg/s), lightly smoothed. */
export function angularSpeeds(s: MotionSeries): number[][] {
  return JOINTS.map((_, j) => {
    const w: number[] = [];
    for (let i = 1; i < s.local.length; i++) w.push(quatAngleDeg(s.local[i - 1][j], s.local[i][j]) * s.fps);
    return smooth(w, 1);
  });
}

// ------------------------------------------------------------------------------------------------------------
// Per-clip features (computed once per clip, compared afterwards)
// ------------------------------------------------------------------------------------------------------------

export interface LockstepStats {
  /** Mean fraction of a movement event's joint onsets that fall within simultaneousMs of the event median (0..1). */
  index: number | null;
  /** Mean standard deviation of onset times within an event (ms). */
  onsetSpreadMs: number | null;
  /** Number of movement events (clusters with >= minClusterJoints joints). */
  events: number;
  /** Mean pairwise Pearson correlation of active joints' angular-speed envelopes. */
  envelopeCorr: number | null;
}

export interface ClipFeatures {
  id: string;
  durationMs: number;
  frozenFrac: number;
  /** Mean world speed over key joints and frames (m/s). */
  meanSpeed: number;
  /** Max over key joints of the joint's p95 world speed (m/s). */
  peakSpeed: number;
  /** Per joint (JOINTS order): body-frame speed samples (m/s). */
  bodySpeeds: number[][];
  /** Mean body-frame speed over all joints (m/s). */
  bodyMeanSpeed: number;
  jerkP50: number;
  jerkP95: number;
  lockstep: LockstepStats;
}

export function clipFeatures(s: MotionSeries): ClipFeatures {
  const wt = worldTracks(s);
  const ws = wt.map((tr) => speeds(tr, s.fps, Q.speedSmooth));
  const n = ws[0]?.length ?? 0;
  let frozen = 0;
  for (let i = 0; i < n; i++) if (ws.every((v) => v[i] < Q.frozenSpeed)) frozen++;
  const key = Q.keyJoints.map(J);
  const bt = bodyTracks(s);
  const bodySpeeds = bt.map((tr) => speeds(tr, s.fps, Q.speedSmooth));
  const jk = Q.jerkJoints.map(J).flatMap((j) => jerks(bt[j], s.fps, Q.jerkSmooth));
  return {
    id: s.id,
    durationMs: s.durationMs,
    frozenFrac: n ? frozen / n : 0,
    meanSpeed: mean(key.flatMap((j) => ws[j])),
    peakSpeed: Math.max(...key.map((j) => quantile(ws[j], 0.95))),
    bodySpeeds,
    bodyMeanSpeed: mean(bodySpeeds.flat()),
    jerkP50: quantile(jk, 0.5),
    jerkP95: quantile(jk, 0.95),
    lockstep: lockstepStats(angularSpeeds(s), s.fps),
  };
}

export interface Burst { joint: number; onsetMs: number; peak: number }

/** Movement bursts per joint: runs above burstLow that peak above burstHigh; onset at onsetFrac of the burst peak. */
export function findBursts(omega: number[][], fps: number): Burst[] {
  const out: Burst[] = [];
  omega.forEach((w, j) => {
    let i = 0;
    while (i < w.length) {
      if (w[i] <= Q.burstLow) {
        i++;
        continue;
      }
      let k = i;
      let peak = 0;
      while (k < w.length && w[k] > Q.burstLow) peak = Math.max(peak, w[k++]);
      if (peak >= Q.burstHigh) {
        let o = i;
        while (o < k && w[o] < Q.onsetFrac * peak) o++;
        // sub-frame onset by linear interpolation between o-1 and o; interval index i covers frames i..i+1
        let x = o;
        if (o > i && w[o] > w[o - 1]) x = o - 1 + (Q.onsetFrac * peak - w[o - 1]) / (w[o] - w[o - 1]);
        out.push({ joint: j, onsetMs: ((x + 0.5) * 1000) / fps, peak });
      }
      i = k;
    }
  });
  return out.sort((a, b) => a.onsetMs - b.onsetMs || a.joint - b.joint);
}

export function lockstepStats(omega: number[][], fps: number): LockstepStats {
  const bursts = findBursts(omega, fps);
  // greedy clustering in onset order; each joint contributes its first onset to a cluster
  const clusters: Burst[][] = [];
  for (const b of bursts) {
    const c = clusters[clusters.length - 1];
    if (c && b.onsetMs - c[0].onsetMs <= Q.clusterMs) {
      if (!c.some((x) => x.joint === b.joint)) c.push(b);
    } else clusters.push([b]);
  }
  const events = clusters.filter((c) => c.length >= Q.minClusterJoints);
  let simSum = 0, simN = 0;
  const spreads: number[] = [];
  for (const c of events) {
    const ts = c.map((b) => b.onsetMs);
    const med = quantile(ts, 0.5);
    simSum += ts.filter((t) => Math.abs(t - med) <= Q.simultaneousMs).length;
    simN += ts.length;
    const m = mean(ts);
    spreads.push(Math.sqrt(mean(ts.map((t) => (t - m) ** 2))));
  }
  const active = omega.filter((w) => w.some((v) => v >= Q.burstHigh));
  const corrs: number[] = [];
  for (let a = 0; a < active.length; a++) for (let b = a + 1; b < active.length; b++) {
    const r = pearson(active[a], active[b]);
    if (Number.isFinite(r)) corrs.push(r);
  }
  return {
    index: simN ? simSum / simN : null,
    onsetSpreadMs: spreads.length ? mean(spreads) : null,
    events: events.length,
    envelopeCorr: corrs.length ? mean(corrs) : null,
  };
}

// ------------------------------------------------------------------------------------------------------------
// Pose realism: nearest real frame in joint-direction space
// ------------------------------------------------------------------------------------------------------------

/** Unit bone directions (BONES order) in the yaw-removed root frame, flattened: 3 * BONES.length numbers. */
export function poseDescriptor(world: Vec3[], yawDeg: number): Float64Array {
  const a = (-yawDeg * Math.PI) / 180;
  const c = Math.cos(a), sn = Math.sin(a);
  const out = new Float64Array(BONES.length * 3);
  BONES.forEach(([p, ch], k) => {
    const d = sub(world[J(ch)], world[J(p)]);
    const l = norm(d) || 1;
    out[3 * k] = (c * d[0] + sn * d[2]) / l;
    out[3 * k + 1] = d[1] / l;
    out[3 * k + 2] = (-sn * d[0] + c * d[2]) / l;
  });
  return out;
}

/** Descriptors at Q.poseFps (every round(fps / poseFps)-th frame). */
export function poseDescriptors(s: MotionSeries, rate: number = Q.poseFps): Float64Array[] {
  const step = Math.max(1, Math.round(s.fps / rate));
  const out: Float64Array[] = [];
  for (let i = 0; i < s.world.length; i += step) out.push(poseDescriptor(s.world[i], s.root[i].yaw));
  return out;
}

/** Mean angle (deg) between corresponding bone directions. */
export function descriptorDistance(a: Float64Array, b: Float64Array): number {
  let s = 0;
  const nb = a.length / 3;
  for (let k = 0; k < a.length; k += 3) {
    const d = a[k] * b[k] + a[k + 1] * b[k + 1] + a[k + 2] * b[k + 2];
    s += Math.acos(d > 1 ? 1 : d < -1 ? -1 : d);
  }
  return ((s / nb) * 180) / Math.PI;
}

/** Per query descriptor: distance to the nearest pool descriptor (deg). */
export function nearestDistances(queries: Float64Array[], pool: Float64Array[]): number[] {
  return queries.map((q) => {
    let best = Infinity;
    for (const p of pool) {
      const d = descriptorDistance(q, p);
      if (d < best) {
        best = d;
        if (best === 0) break;
      }
    }
    return best;
  });
}

// ------------------------------------------------------------------------------------------------------------
// Comparison and scoring
// ------------------------------------------------------------------------------------------------------------

export interface PhysicsSummary {
  /** Fraction of Tier 1 checks that pass (0..1). */
  passRate: number;
  hardFails: number;
  fails: string[];
}

export interface PromptMetrics {
  timing: {
    durationRatio: number;
    frozenFrac: { gen: number; real: number };
    meanSpeed: { gen: number; real: number; ratio: number };
    peakSpeed: { gen: number; real: number; ratio: number };
  };
  texture: {
    /** Mean over joints of W1(gen body-frame speeds, real) (m/s). */
    speedW1: number;
    /** speedW1 / max(real mean body speed, w1Floor). */
    speedW1Rel: number;
    jerk: { genP50: number; genP95: number; realP50: number; realP95: number; ratioP95: number };
    lockstep: { gen: LockstepStats; real: LockstepStats };
  };
  pose: { meanDeg: number; p90Deg: number };
  physics?: { gen: PhysicsSummary; real: PhysicsSummary };
}

export function comparePrompt(
  gen: ClipFeatures,
  real: ClipFeatures,
  pose: { genNearest: number[] },
  physics?: { gen: PhysicsSummary; real: PhysicsSummary },
): PromptMetrics {
  const w1s = JOINTS.map((_, j) => wasserstein1(gen.bodySpeeds[j], real.bodySpeeds[j])).filter(Number.isFinite);
  const speedW1 = mean(w1s);
  return {
    timing: {
      durationRatio: gen.durationMs / real.durationMs,
      frozenFrac: { gen: gen.frozenFrac, real: real.frozenFrac },
      meanSpeed: { gen: gen.meanSpeed, real: real.meanSpeed, ratio: safeRatio(gen.meanSpeed, real.meanSpeed) },
      peakSpeed: { gen: gen.peakSpeed, real: real.peakSpeed, ratio: safeRatio(gen.peakSpeed, real.peakSpeed) },
    },
    texture: {
      speedW1,
      speedW1Rel: speedW1 / Math.max(real.bodyMeanSpeed, Q.w1Floor),
      jerk: { genP50: gen.jerkP50, genP95: gen.jerkP95, realP50: real.jerkP50, realP95: real.jerkP95, ratioP95: safeRatio(gen.jerkP95, real.jerkP95) },
      lockstep: { gen: gen.lockstep, real: real.lockstep },
    },
    pose: { meanDeg: mean(pose.genNearest), p90Deg: quantile(pose.genNearest, 0.9) },
    physics,
  };
}

/** Ratio with a floor on both sides so near-zero speeds (idle clips) do not explode. */
function safeRatio(a: number, b: number, floor = 0.02): number {
  return Math.max(a, floor) / Math.max(b, floor);
}

const ratioScore = (r: number, scale: number) => (Number.isFinite(r) && r > 0 ? Math.exp(-Math.abs(Math.log(r)) / scale) : 0);

export function physicsScore(p: { gen: PhysicsSummary; real: PhysicsSummary }): number {
  const rel = p.real.passRate > 0 ? Math.min(1, p.gen.passRate / p.real.passRate) : p.gen.passRate > 0 ? 1 : 1;
  return rel * Math.pow(0.5, Math.max(0, p.gen.hardFails - p.real.hardFails));
}

/** 0..1 components (1 = matches the real clip). Components that cannot be computed are omitted. */
export function components(m: PromptMetrics): Partial<Record<ComponentName, number>> {
  const c: Partial<Record<ComponentName, number>> = {
    duration: ratioScore(m.timing.durationRatio, SCALES.ratio),
    frozen: Math.exp(-Math.abs(m.timing.frozenFrac.gen - m.timing.frozenFrac.real) / SCALES.frozen),
    meanSpeed: ratioScore(m.timing.meanSpeed.ratio, SCALES.ratio),
    peakSpeed: ratioScore(m.timing.peakSpeed.ratio, SCALES.ratio),
    speedDist: Number.isFinite(m.texture.speedW1Rel) ? Math.exp(-m.texture.speedW1Rel / SCALES.speedDist) : undefined,
    jerk: ratioScore(m.texture.jerk.ratioP95, SCALES.jerkRatio),
    pose: Number.isFinite(m.pose.meanDeg) ? Math.exp(-m.pose.meanDeg / SCALES.poseDeg) : undefined,
  };
  // Lockstep: how staggered joint onsets are within a movement event. Real motion spreads onsets by ~50-100 ms;
  // keyframed motion starts every joint on the same frame. Omitted when either clip has no multi-joint event.
  const sg = m.texture.lockstep.gen.onsetSpreadMs;
  const sr = m.texture.lockstep.real.onsetSpreadMs;
  if (sg !== null && sr !== null) c.lockstep = ratioScore((sg + SCALES.onsetSpreadFloorMs) / (sr + SCALES.onsetSpreadFloorMs), SCALES.lockstep);
  if (m.physics) c.physics = physicsScore(m.physics);
  for (const k of COMPONENTS) if (c[k] === undefined || !Number.isFinite(c[k]!)) delete c[k];
  return c;
}

/** Weighted mean of the available components (weights renormalized over what is present). */
export function headline(c: Partial<Record<ComponentName, number>>): number {
  let s = 0, w = 0;
  for (const k of COMPONENTS) {
    const v = c[k];
    if (v === undefined) continue;
    s += WEIGHTS[k] * v;
    w += WEIGHTS[k];
  }
  return w ? s / w : NaN;
}
