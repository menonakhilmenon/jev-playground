// Shared helpers for the humanoid judge: beat time ranges, trace normalization, small vector math, center of mass.
// Conventions (from src/humanoid/types.ts): meters, Y up, floor at y=0, character faces +Z at yaw 0.
// JointSample.t is milliseconds (same clock as PoseKey.tMs); normalizeTrace() rescales traces sampled in seconds.
import type { BeatDecision, HumanoidClip, JointName, JointSample, JointTrace, SequenceDecision, Vec3 } from '../types.js';
import { JOINTS } from '../types.js';

export interface BeatRange {
  index: number;
  /** Start of the beat (end of the previous beat, or 0), ms. */
  t0: number;
  /** Time of the beat's last key (its settled pose / end of hold), ms. */
  t1: number;
  phrase?: string;
  decision?: BeatDecision;
}

/**
 * Beat i spans (end of beat i-1 .. last key of beat i]. Keys with beatIndex -1 (rest) are not a beat.
 * Beats present in the decision but missing from the clip get a zero-length range at the previous end.
 */
export function beatRanges(clip: HumanoidClip, decision?: SequenceDecision): BeatRange[] {
  const ends = new Map<number, number>();
  for (const k of clip.keys) if (k.beatIndex >= 0) ends.set(k.beatIndex, Math.max(ends.get(k.beatIndex) ?? -Infinity, k.tMs));
  const indices = new Set<number>(ends.keys());
  for (const b of decision?.beats ?? []) indices.add(b.beatIndex);
  for (const b of decision?.plan.beats ?? []) indices.add(b.index);
  const sorted = [...indices].sort((a, b) => a - b);
  const out: BeatRange[] = [];
  let prev = 0;
  for (const index of sorted) {
    const t1 = ends.get(index) ?? prev;
    out.push({
      index,
      t0: prev,
      t1: Math.max(prev, t1),
      phrase: decision?.plan.beats.find((b) => b.index === index)?.phrase,
      decision: decision?.beats.find((b) => b.beatIndex === index),
    });
    prev = Math.max(prev, t1);
  }
  return out;
}

/** Beat index for time t (ms); samples after the last beat belong to the last beat, -1 if there are no beats. */
export function beatAt(beats: BeatRange[], t: number): number {
  for (const b of beats) if (t <= b.t1) return b.index;
  return beats.length ? beats[beats.length - 1].index : -1;
}

/** Returns a trace whose sample times are in ms. Heuristic: if the last t is < 1/100 of the clip duration, t was in seconds. */
export function normalizeTrace(trace: JointTrace, clip: HumanoidClip): JointTrace {
  const last = trace.samples[trace.samples.length - 1]?.t ?? 0;
  if (clip.durationMs > 1000 && last > 0 && last < clip.durationMs / 100) {
    return { ...trace, samples: trace.samples.map((s) => ({ ...s, t: s.t * 1000 })) };
  }
  return trace;
}

// ---------- vectors ----------
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = (a: Vec3) => Math.sqrt(dot(a, a));
export const dist = (a: Vec3, b: Vec3) => len(sub(a, b));
export const hdist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** Distance from p to segment ab. */
export function distToSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2)) : 0;
  return dist(p, add(a, scale(ab, t)));
}

/** Angle between two vectors, degrees. */
export function angleDeg(a: Vec3, b: Vec3): number {
  const la = len(a);
  const lb = len(b);
  if (la < 1e-9 || lb < 1e-9) return 0;
  return (Math.acos(Math.min(1, Math.max(-1, dot(a, b) / (la * lb)))) * 180) / Math.PI;
}

// ---------- skeleton facts the judge relies on ----------
/** Parent -> child bones of the shared skeleton (JOINTS in types.ts). */
export const BONES: Array<[JointName, JointName]> = [
  ['hips', 'spine'], ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'],
  ['chest', 'l_shoulder'], ['l_shoulder', 'l_elbow'], ['l_elbow', 'l_wrist'],
  ['chest', 'r_shoulder'], ['r_shoulder', 'r_elbow'], ['r_elbow', 'r_wrist'],
  ['hips', 'l_hip'], ['l_hip', 'l_knee'], ['l_knee', 'l_ankle'],
  ['hips', 'r_hip'], ['r_hip', 'r_knee'], ['r_knee', 'r_ankle'],
];

/** Approximate segment masses lumped at joints (normalized at use). */
export const COM_WEIGHTS: Record<JointName, number> = {
  hips: 0.14, spine: 0.1, chest: 0.16, neck: 0.03, head: 0.08,
  l_shoulder: 0.03, l_elbow: 0.025, l_wrist: 0.015,
  r_shoulder: 0.03, r_elbow: 0.025, r_wrist: 0.015,
  l_hip: 0.1, l_knee: 0.05, l_ankle: 0.015,
  r_hip: 0.1, r_knee: 0.05, r_ankle: 0.015,
};

export function centerOfMass(s: JointSample): Vec3 {
  let w = 0;
  const c: Vec3 = [0, 0, 0];
  for (const j of JOINTS) {
    const p = s.world[j];
    if (!p) continue;
    const k = COM_WEIGHTS[j];
    c[0] += p[0] * k;
    c[1] += p[1] * k;
    c[2] += p[2] * k;
    w += k;
  }
  return w > 0 ? scale(c, 1 / w) : c;
}

/** Unit forward vector on the floor for a root yaw in degrees (yaw 0 faces +Z). */
export function forwardOf(yawDeg: number): Vec3 {
  const r = (yawDeg * Math.PI) / 180;
  return [Math.sin(r), 0, Math.cos(r)];
}

// ---------- 2D hull (xz plane) ----------
export type P2 = [number, number];

export function convexHull(pts: P2[]): P2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length <= 2) return p;
  const cross = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: P2[] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function segDist2(p: P2, a: P2, b: P2): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const l2 = abx * abx + aby * aby;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + abx * t), p[1] - (a[1] + aby * t));
}

/** Distance from p to the convex hull of pts (0 when inside). */
export function distToHull(p: P2, pts: P2[]): number {
  const h = convexHull(pts);
  if (h.length === 0) return Infinity;
  if (h.length === 1) return Math.hypot(p[0] - h[0][0], p[1] - h[0][1]);
  if (h.length === 2) return segDist2(p, h[0], h[1]);
  let inside = true;
  let best = Infinity;
  for (let i = 0; i < h.length; i++) {
    const a = h[i];
    const b = h[(i + 1) % h.length];
    if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) < 0) inside = false;
    best = Math.min(best, segDist2(p, a, b));
  }
  return inside ? 0 : best;
}

export const r2 = (n: number) => Math.round(n * 100) / 100;
export const r3 = (n: number) => Math.round(n * 1000) / 1000;
