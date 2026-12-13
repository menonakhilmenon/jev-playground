// Puppet-ness statistics (docs/secondary.md#puppet-ness): how rigidly the body's segments move together.
// A puppet moves every segment in lockstep: the head and hands carry exactly the pelvis's bounce at zero delay, and the
// head turns with the chest. Real bodies (data/motionlib mocap, its dance takes) decorrelate along the chain: the
// distal segments lag, add their own motion and the head stabilises.
//
//   linkCorr     mean over the chain links (pelvis->chest, chest->head top, chest->elbows, elbows->wrists) of the
//                zero-lag Pearson correlation of the two points' body-frame velocity (x, y, z pooled); 1 = lockstep
//   vertCorr     the same on the vertical velocity only (the bounce channel)
//   followLagMs  mean over links of the lag (0..200 ms) that maximises that correlation; 0 = no follow-through
//   headStab     RMS world angular speed of the head / of the chest (< 1 = the head is steadier than the chest)
//   distalRatio  RMS speed of the wrists relative to the chest / RMS speed of the chest relative to the pelvis (body
//                frame; how much the extremities move on their own)
// Pure; samples with sampleClip at 60 fps.
import { Quaternion, Vector3 } from 'three';
import type { HumanoidClip } from '../types.js';
import { fkFull } from '../skeleton.js';
import { sampleClip } from '../sample.js';

export interface PuppetStats { linkCorr: number; vertCorr: number; followLagMs: number; headStab: number; distalRatio: number; frames: number }

const FPS = 60;
type P3 = [number, number, number];
const LINKS: [string, string][] = [['hips', 'neck'], ['neck', 'headtop'], ['neck', 'l_elbow'], ['neck', 'r_elbow'], ['l_elbow', 'l_wrist'], ['r_elbow', 'r_wrist']];

function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return NaN;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa > 1e-12 && sbb > 1e-12 ? sab / Math.sqrt(saa * sbb) : NaN;
}
const mean = (xs: number[]) => { const f = xs.filter(Number.isFinite); return f.length ? f.reduce((s, x) => s + x, 0) / f.length : NaN; };

/** Puppet stats of a clip over [t0, t1] (default the whole clip). */
export function puppetStats(clip: HumanoidClip, t0 = 0, t1 = clip.durationMs): PuppetStats {
  const n = Math.max(0, Math.floor(((t1 - t0) / 1000) * FPS) + 1);
  const pts: Record<string, P3[]> = {};
  const headQ: Quaternion[] = [], chestQ: Quaternion[] = [];
  const add = (k: string, v: P3) => (pts[k] ??= []).push(v);
  for (let i = 0; i < n; i++) {
    const s = sampleClip(clip, Math.min(t1, t0 + (i * 1000) / FPS));
    const f = fkFull(s.joints, s.root);
    const yaw = (-s.root.yaw * Math.PI) / 180;
    const body = (v: Vector3): P3 => [v.x * Math.cos(yaw) + v.z * Math.sin(yaw), v.y, -v.x * Math.sin(yaw) + v.z * Math.cos(yaw)];
    for (const j of ['hips', 'neck', 'l_elbow', 'r_elbow', 'l_wrist', 'r_wrist'] as const) add(j, body(f.pos[j]));
    add('headtop', body(new Vector3(0, 0.2, 0.03).applyQuaternion(f.rot.head).add(f.pos.head)));
    headQ.push(f.rot.head.clone());
    chestQ.push(f.rot.chest.clone());
  }
  const vel = (p: P3[]) => p.slice(1).map((v, i) => [0, 1, 2].map((c) => (v[c] - p[i][c]) * FPS) as P3);
  const V: Record<string, P3[]> = Object.fromEntries(Object.entries(pts).map(([k, p]) => [k, vel(p)]));
  const flat = (v: P3[], lag = 0, from = 0, to = v.length) => { const out: number[] = []; for (let c = 0; c < 3; c++) for (let i = from; i < to; i++) out.push(v[i + lag][c] - 0); return out; };
  const maxLag = Math.round(0.2 * FPS);
  const corrs: number[] = [], verts: number[] = [], lags: number[] = [];
  for (const [a, b] of LINKS) {
    const va = V[a], vb = V[b];
    if (!va || va.length < maxLag + 10) continue;
    corrs.push(pearson(flat(va), flat(vb)));
    verts.push(pearson(va.map((v) => v[1]), vb.map((v) => v[1])));
    let best = -Infinity, bestL = 0;
    const m = va.length - maxLag;
    for (let L = 0; L <= maxLag; L++) {
      const r = pearson(flat(va, 0, 0, m), flat(vb, L, 0, m));
      if (r > best) { best = r; bestL = L; }
    }
    lags.push((bestL * 1000) / FPS);
  }
  const angSpeed = (qs: Quaternion[]) => qs.slice(1).map((q, i) => { const d = q.clone().multiply(qs[i].clone().invert()); return 2 * Math.acos(Math.min(1, Math.abs(d.w))) * FPS; });
  const rms = (xs: number[]) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / Math.max(1, xs.length));
  const relSpeed = (a: string, b: string) => rms(V[a].map((v, i) => Math.hypot(v[0] - V[b][i][0], v[1] - V[b][i][1], v[2] - V[b][i][2])));
  const chest = rms(angSpeed(chestQ));
  return {
    linkCorr: mean(corrs), vertCorr: mean(verts), followLagMs: mean(lags),
    headStab: chest > 1e-6 ? rms(angSpeed(headQ)) / chest : NaN,
    distalRatio: n > 2 ? (relSpeed('l_wrist', 'neck') + relSpeed('r_wrist', 'neck')) / 2 / Math.max(1e-6, relSpeed('neck', 'hips')) : NaN,
    frames: n,
  };
}
