// Cross-joint coordination metrics (docs/tree.md): how the body's parts move together, for generated clips and real
// mocap alike (both sampled through the engine's sampler at 30 fps). Pure.
//
//   pcCorr      mean over the kinematic parent -> child joint edges of the Pearson correlation of the two joints' local
//               angular speeds (deg/s). 1 = every joint starts and stops with its parent (keyframe lockstep); real
//               bodies are coupled but not locked.
//   pcMI        the same edges, mutual information (bits) of the two speeds in 6 quantile bins, Miller-Madow corrected
//   counterRot  correlation of the pelvis yaw with the trunk's (spine + chest) yaw relative to it; < 0 = the chest
//               counter-rotates against the pelvis (walks). Only when both turn (std > 1 deg).
//   armLegOpp   arm-leg opposition: corr(wrist forward, opposite ankle forward) minus corr(wrist forward, same-side
//               ankle forward), in the body frame, averaged over both sides. ~ +1 or more in a natural walk. Only when
//               the feet step (ankle forward std > 3 cm).
//   kneePelvis  correlation of mean knee flexion with the pelvis drop (hips joint height, negated). ~ +1 when the
//               pelvis lowers by bending the knees. Only when the pelvis moves (std > 1 cm).
import { Quaternion } from 'three';
import type { HumanoidClip, JointName } from '../types.js';
import { sampleClip } from '../sample.js';
import { eulerToQuat, fk } from '../skeleton.js';

export const COORD_EDGES: [JointName, JointName][] = [
  ['hips', 'spine'], ['spine', 'chest'], ['chest', 'neck'], ['neck', 'head'],
  ['chest', 'l_shoulder'], ['l_shoulder', 'l_elbow'], ['l_elbow', 'l_wrist'],
  ['chest', 'r_shoulder'], ['r_shoulder', 'r_elbow'], ['r_elbow', 'r_wrist'],
  ['hips', 'l_hip'], ['l_hip', 'l_knee'], ['l_knee', 'l_ankle'],
  ['hips', 'r_hip'], ['r_hip', 'r_knee'], ['r_knee', 'r_ankle'],
];

export interface CoordStats { pcCorr: number; pcMI: number; counterRot: number; armLegOpp: number; kneePelvis: number; frames: number }
export const COORD_KEYS = ['pcCorr', 'pcMI', 'counterRot', 'armLegOpp', 'kneePelvis'] as const;

export function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return NaN;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa > 1e-12 && sbb > 1e-12 ? sab / Math.sqrt(saa * sbb) : NaN;
}
const std = (xs: number[]) => { const m = xs.reduce((s, x) => s + x, 0) / (xs.length || 1); return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length || 1)); };
const mean = (xs: number[]) => { const f = xs.filter(Number.isFinite); return f.length ? f.reduce((s, x) => s + x, 0) / f.length : NaN; };

/** Quantile bin index (0..k-1) of every value. */
function bins(xs: number[], k: number): number[] {
  const s = [...xs].sort((a, b) => a - b);
  const edges = Array.from({ length: k - 1 }, (_, i) => s[Math.floor(((i + 1) * s.length) / k)]);
  return xs.map((x) => { let b = 0; while (b < edges.length && x > edges[b]) b++; return b; });
}

/** Mutual information (bits) of two series in k quantile bins, Miller-Madow bias-corrected, floored at 0. */
export function mutualInfo(a: number[], b: number[], k = 6): number {
  const n = Math.min(a.length, b.length);
  if (n < 20) return NaN;
  const ba = bins(a.slice(0, n), k), bb = bins(b.slice(0, n), k);
  const pj = new Map<number, number>(), pa = new Map<number, number>(), pb = new Map<number, number>();
  for (let i = 0; i < n; i++) { const j = ba[i] * k + bb[i]; pj.set(j, (pj.get(j) ?? 0) + 1); pa.set(ba[i], (pa.get(ba[i]) ?? 0) + 1); pb.set(bb[i], (pb.get(bb[i]) ?? 0) + 1); }
  const H = (m: Map<number, number>) => { let h = 0; for (const c of m.values()) { const p = c / n; h -= p * Math.log2(p); } return h + (m.size - 1) / (2 * n * Math.LN2); };
  return Math.max(0, H(pa) + H(pb) - H(pj));
}

const yawOf = (e: [number, number, number]) => e[1];

export function coordStats(clip: HumanoidClip, fps = 30): CoordStats {
  const n = Math.max(2, Math.floor((clip.durationMs / 1000) * fps) + 1);
  const quats: Record<string, Quaternion[]> = {};
  const hipsYaw: number[] = [], trunkYaw: number[] = [], knee: number[] = [], hipsY: number[] = [];
  const wz: Record<'l' | 'r', number[]> = { l: [], r: [] }, az: Record<'l' | 'r', number[]> = { l: [], r: [] };
  for (let k = 0; k < n; k++) {
    const s = sampleClip(clip, Math.min(clip.durationMs, (k * 1000) / fps));
    for (const [p, c] of COORD_EDGES) for (const j of [p, c]) (quats[j] ??= []).push(eulerToQuat(s.joints[j] ?? [0, 0, 0]));
    hipsYaw.push(yawOf(s.joints.hips));
    trunkYaw.push(yawOf(s.joints.spine) + yawOf(s.joints.chest));
    knee.push((Math.abs(s.joints.l_knee[0]) + Math.abs(s.joints.r_knee[0])) / 2);
    const pos = fk(s.joints, { x: 0, y: s.root.y, z: 0, yaw: 0 });
    hipsY.push(pos.hips[1]);
    for (const side of ['l', 'r'] as const) { wz[side].push(pos[`${side}_wrist`][2] - pos.hips[2]); az[side].push(pos[`${side}_ankle`][2] - pos.hips[2]); }
  }
  // local angular speed per joint (deg/s)
  const speed: Record<string, number[]> = {};
  for (const [j, qs] of Object.entries(quats)) {
    speed[j] = qs.slice(1).map((q, i) => ((2 * Math.acos(Math.min(1, Math.abs(q.dot(qs[i])))) * 180) / Math.PI) * fps);
  }
  const corrs: number[] = [], mis: number[] = [];
  for (const [p, c] of COORD_EDGES) {
    const a = speed[p], b = speed[c];
    if (std(a) < 2 || std(b) < 2) continue; // a still joint has no motion to correlate
    corrs.push(pearson(a, b));
    mis.push(mutualInfo(a, b));
  }
  const counterRot = std(hipsYaw) > 1 && std(trunkYaw) > 1 ? pearson(hipsYaw, trunkYaw) : NaN;
  const stepping = std(az.l) > 0.03 && std(az.r) > 0.03;
  const armLegOpp = stepping ? mean([pearson(wz.l, az.r), pearson(wz.r, az.l)]) - mean([pearson(wz.l, az.l), pearson(wz.r, az.r)]) : NaN;
  const kneePelvis = std(hipsY) > 0.01 ? pearson(knee, hipsY.map((y) => -y)) : NaN;
  return { pcCorr: mean(corrs), pcMI: mean(mis), counterRot, armLegOpp, kneePelvis, frames: n };
}
