// Lasso-hand wobble (docs/jitter.md "Cycle-driven limbs"): the circling hand over the circle phases of a dance run,
// measured as the jitter metric measures hands (body frame, 30 fps), plus pops on that arm at 60 fps.
// Per clip: reversals/s, hfFrac and hfRms of the hand (body frame), the same for the hand relative to its shoulder (the
// loop itself), circling-arm pops/s (shoulder, elbow, wrist; 60 fps), the hand's vertical range relative to the
// shoulder, and the coefficient of variation of its speed (a steady loop has a near-constant speed). CLI:
// scripts/lasso-wobble.ts. Pure, browser-safe.
import type { HumanoidClip, JointName, SequenceDecision } from '../types.js';
import { sampleClip, type ClipSample } from '../sample.js';
import { fk } from '../skeleton.js';
import { bandPower, findPops, HF_CUT_HZ, REV_MIN_M } from './jitter.js';

type V = [number, number, number];
export interface LassoWobble {
  revPerS: number; hfFrac: number; hfRms: number;
  relRevPerS: number; relHfFrac: number;
  pops60: number; speedCv: number; vertRange: number; windowS: number;
}

/** The circle phases' window (ms) and the circling side, as critic/structure.ts reads them. */
export function lassoWindow(clip: HumanoidClip & { dance?: { t0Ms: number; countMs: number; counts: number; phaseStarts: number[] }[] }, d: SequenceDecision): { side: 'l' | 'r'; spans: [number, number][] } | undefined {
  const grid = clip.dance?.[0];
  const arm = d.beats.find((b) => b.alternate?.circle)?.alternate?.circle?.arm;
  if (!grid || !arm) return undefined;
  const circleBeats = new Set(d.beats.filter((b) => b.alternate?.circle).map((b) => b.beatIndex));
  const spans: [number, number][] = [];
  grid.phaseStarts.forEach((c0, k) => {
    const c1 = k + 1 < grid.phaseStarts.length ? grid.phaseStarts[k + 1] : grid.counts;
    const t0 = grid.t0Ms + c0 * grid.countMs, t1 = grid.t0Ms + c1 * grid.countMs;
    if (clip.keys.some((x) => x.tMs > t0 + grid.countMs && x.tMs < t1 - 2 * grid.countMs && circleBeats.has(x.beatIndex))) spans.push([t0 + 1.5 * grid.countMs, t1 - 50]);
  });
  return spans.length ? { side: arm === 'left_arm' ? 'l' : 'r', spans } : undefined;
}

function bodyFrame(p: V, r: ClipSample['root']): V {
  const a = (-r.yaw * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const d: V = [p[0] - r.x, p[1], p[2] - r.z];
  return [c * d[0] + s * d[2], d[1], -s * d[0] + c * d[2]];
}
const norm = (v: V) => Math.hypot(v[0], v[1], v[2]);
function revs(v: V[]): number {
  let rev = 0, ref: V | undefined;
  for (const x of v) {
    const s = norm(x);
    if (s < REV_MIN_M) continue;
    if (!ref) { ref = x; continue; }
    const cos = (x[0] * ref[0] + x[1] * ref[1] + x[2] * ref[2]) / (s * norm(ref));
    if (cos < -0.5) { rev++; ref = x; } else if (cos > 0.5) ref = x;
  }
  return rev;
}
function hf(v: V[], fps: number): [number, number] {
  let t = 0, h = 0;
  for (let c = 0; c < 3; c++) { const [a, b] = bandPower(v.map((x) => x[c]), fps, HF_CUT_HZ); t += a; h += b; }
  return [t, h];
}

export function lassoWobble(clip: HumanoidClip, d: SequenceDecision, sampler: (t: number) => ClipSample = (t) => sampleClip(clip, t)): LassoWobble | undefined {
  const w = lassoWindow(clip, d);
  if (!w) return undefined;
  const s = w.side;
  let rev = 0, relRev = 0, tot = 0, hfp = 0, n = 0, rtot = 0, rhf = 0, dur = 0, pops = 0;
  const cvs: number[] = [], vr: number[] = [];
  for (const [a, b] of w.spans) {
    const fps = 30;
    const fr: ClipSample[] = [];
    for (let t = a; t <= b; t += 1000 / fps) fr.push(sampler(t));
    const P = fr.map((f) => { const x = fk(f.joints, f.root); return { h: bodyFrame(x[`${s}_wrist` as JointName] as V, f.root), sh: bodyFrame(x[`${s}_shoulder` as JointName] as V, f.root) }; });
    const v: V[] = P.slice(1).map((p, i) => [(p.h[0] - P[i].h[0]) * fps, (p.h[1] - P[i].h[1]) * fps, (p.h[2] - P[i].h[2]) * fps]);
    const rv: V[] = P.slice(1).map((p, i) => [(p.h[0] - p.sh[0] - P[i].h[0] + P[i].sh[0]) * fps, (p.h[1] - p.sh[1] - P[i].h[1] + P[i].sh[1]) * fps, (p.h[2] - p.sh[2] - P[i].h[2] + P[i].sh[2]) * fps]);
    rev += revs(v); relRev += revs(rv);
    const [t1, h1] = hf(v, fps); tot += t1; hfp += h1;
    const [t2, h2] = hf(rv, fps); rtot += t2; rhf += h2;
    n += v.length;
    const sp = v.map(norm), m = sp.reduce((x, y) => x + y, 0) / sp.length;
    cvs.push(Math.sqrt(sp.reduce((x, y) => x + (y - m) ** 2, 0) / sp.length) / m);
    const ys = P.map((p) => p.h[1] - p.sh[1]).sort((x, y) => x - y);
    vr.push(ys[Math.floor(0.95 * (ys.length - 1))] - ys[Math.floor(0.05 * (ys.length - 1))]);
    dur += (b - a) / 1000;
    // pops on the circling arm at 60 fps
    const f60: ClipSample[] = [];
    for (let t = a; t <= b; t += 1000 / 60) f60.push(sampler(t));
    pops += findPops(f60, 60).filter((p) => p.joint.startsWith(`${s}_`) && /shoulder|elbow|wrist/.test(p.joint)).length;
  }
  return {
    revPerS: rev / dur, hfFrac: tot > 1e-12 ? hfp / tot : 0, hfRms: n ? Math.sqrt((2 * hfp) / 0.375 / n) : 0,
    relRevPerS: relRev / dur, relHfFrac: rtot > 1e-12 ? rhf / rtot : 0,
    pops60: pops / dur, speedCv: cvs.reduce((x, y) => x + y, 0) / cvs.length, vertRange: vr.reduce((x, y) => x + y, 0) / vr.length, windowS: dur,
  };
}

