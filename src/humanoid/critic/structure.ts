// Structure of a dance clip (docs/structural.md): where the hands are in a cycle phase (reins), the shape of an
// overhead circle (lasso), the gallop's vertical bounce and knee lift. Used by the director / rule proposer (the
// current values a structural edit starts from) and by scripts/structural-metrics.ts. Pure (samples the clip).
//
// Frames: the torso's facing comes from the shoulder line ((l - r) x up, horizontal).
//   reins (every non-circle dance phase, from 1 count after its start to 2 counts before its end):
//     fwd     wrist forward of the torso centreline (the hips-spine-chest-neck polyline at the wrist's height), m
//     front   fwd minus the torso's half depth at that height (the mannequin's front surface), m
//     height  wrist above the hips joint, m (navel ~ +0.12, lower chest ~ +0.28)
//     bob     wrist height above the hips, p95 - p5 (it should bounce with the gallop), m
//     follow  correlation of the wrists' world height with the pelvis height (> 0: they ride the gallop)
//   lasso (each circle phase, from 1.5 counts after its start): the circling wrist relative to its shoulder, in the
//   torso frame, projected on the horizontal plane:
//     radius  median distance from the path's centroid, m;  major / minor  PCA half-axes, m
//     turns   winding round the centroid per expected loop (1 = one full loop per circle period: a visible loop)
//     above   wrist height above the head top, m
//   offHand (same window): the OTHER wrist, which should hold the rein: fwd / front / height / bob as for the reins,
//     low     p5 of its height above the hips (how far it drops at the bottom of the bob), m
//     follow  correlation of its world height with the pelvis height (> 0: it rides the gallop; ~0: it hangs still
//             while the body bounces past it)
//   gallop (the dance window): pelvis vertical p95 - p5 and mean per-count range (m); free-foot lift per side
//     (median peak ankle rise of each lift, m), and the fraction of consecutive lifts that alternate L / R.
import { sampleClip } from '../sample.js';
import { fk, HEAD_TOP } from '../skeleton.js';
import type { SequenceDecision } from '../types.js';
import type { CompiledClip } from '../compile.js';

type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[xs.length >> 1] : NaN);
const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : NaN);
/** Pearson correlation (0 when either side is flat). */
const corr = (a: number[], b: number[]) => {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  const ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return saa > 1e-12 && sbb > 1e-12 ? sab / Math.sqrt(saa * sbb) : 0;
};
/** Torso half depth (front surface) at a height above the hips joint (rig.ts ovoids x depth). */
const halfDepth = (h: number) => (h < 0.1 ? 0.15 * 0.72 : h < 0.3 ? 0.115 * 0.75 : 0.16 * 0.68);

export interface Structure {
  reins?: { fwd: number; front: number; height: number; bob: number; cross: number; follow: number };
  lasso?: { radius: number; major: number; minor: number; turns: number; above: number };
  /** The hand that is NOT circling during the lasso (it should stay on the rein): same units as reins. */
  offHand?: { arm: 'left_arm' | 'right_arm'; fwd: number; front: number; height: number; bob: number; low: number; follow: number };
  gallop: { pelvisAmp: number; perCount: number; liftL: number; liftR: number; lifts: number; alternating: number };
}

/** Structure of a compiled dance clip (see the header). Undefined parts when the clip has no grid / no such phase. */
export function structureOf(clip: CompiledClip, d: SequenceDecision, dtMs = 10): Structure {
  const DT = dtMs;
  const grid = clip.dance?.[0];
  const n = Math.floor(clip.durationMs / DT) + 1;
  const S = Array.from({ length: n }, (_, i) => { const s = sampleClip(clip, i * DT); return fk(s.joints, s.root) as unknown as Record<string, V>; });
  const fwdOf = (w: Record<string, V>): V => { const l = sub(w.l_shoulder, w.r_shoulder); const f: V = [-l[2], 0, l[0]]; const m = Math.hypot(f[0], f[2]) || 1; return [f[0] / m, 0, f[2] / m]; };
  const idx = (t: number) => Math.max(0, Math.min(n - 1, Math.round(t / DT)));
  /** A wrist forward of the torso centreline at its own height (m) and its height above the hips joint (m). */
  const wristPlacement = (w: Record<string, V>, s: 'l' | 'r') => {
    const F = fwdOf(w);
    const line = [w.hips, w.spine, w.chest, w.neck];
    const p0 = w[`${s}_wrist`];
    let c = line[0];
    for (let k = 0; k + 1 < line.length; k++) {
      const a = line[k], b = line[k + 1];
      if (p0[1] >= Math.min(a[1], b[1]) && p0[1] <= Math.max(a[1], b[1])) { const u = (p0[1] - a[1]) / (b[1] - a[1] || 1); c = [a[0] + (b[0] - a[0]) * u, p0[1], a[2] + (b[2] - a[2]) * u]; break; }
      if (p0[1] > b[1]) c = b;
    }
    const fwd = dot(sub(p0, c), F), height = p0[1] - w.hips[1];
    return { fwd, front: fwd - halfDepth(height), height };
  };
  const circleBeats = new Set(d.beats.filter((b) => b.alternate?.circle).map((b) => b.beatIndex));
  const circleArm = d.beats.find((b) => b.alternate?.circle)?.alternate?.circle?.arm;
  const phases: Array<{ t0: number; t1: number; circle: boolean }> = [];
  if (grid) {
    grid.phaseStarts.forEach((c0, k) => {
      const c1 = k + 1 < grid.phaseStarts.length ? grid.phaseStarts[k + 1] : grid.counts;
      const t0 = grid.t0Ms + c0 * grid.countMs, t1 = grid.t0Ms + c1 * grid.countMs;
      phases.push({ t0, t1, circle: clip.keys.some((x) => x.tMs > t0 + grid.countMs && x.tMs < t1 - 2 * grid.countMs && circleBeats.has(x.beatIndex)) });
    });
  }
  const out: Structure = { gallop: { pelvisAmp: 0, perCount: 0, liftL: 0, liftR: 0, lifts: 0, alternating: 0 } };
  // ---- reins ----
  const rp = phases.filter((p) => !p.circle);
  if (grid && rp.length) {
    const fwd: number[] = [], front: number[] = [], hgt: number[] = [], wy: number[] = [], cross: number[] = [], ay: number[] = [], py: number[] = [];
    for (const p of rp) {
      for (let i = idx(p.t0 + grid.countMs); i <= idx(p.t1 - 2 * grid.countMs); i++) {
        const w = S[i];
        for (const s of ['l', 'r'] as const) {
          const q = wristPlacement(w, s);
          fwd.push(q.fwd); front.push(q.front); hgt.push(q.height); wy.push(q.height);
        }
        cross.push(Math.hypot(w.l_wrist[0] - w.r_wrist[0], w.l_wrist[2] - w.r_wrist[2]));
        ay.push((w.l_wrist[1] + w.r_wrist[1]) / 2); py.push(w.hips[1]);
      }
    }
    out.reins = { fwd: med(fwd), front: med(front), height: med(hgt), bob: pct(wy, 0.95) - pct(wy, 0.05), cross: med(cross), follow: corr(ay, py) };
  }
  // ---- lasso ----
  const lp = phases.filter((p) => p.circle);
  if (grid && lp.length && circleArm) {
    const s = circleArm === 'left_arm' ? 'l' : 'r';
    const pts: Array<[number, number]> = [];
    const ys: number[] = [];
    let expectLoops = 0;
    const circleCounts = (d.plan as { anchor?: { card?: { dance?: { circleCounts?: number } } } }).anchor?.card?.dance?.circleCounts ?? 2;
    for (const p of lp) {
      const a = p.t0 + 1.5 * grid.countMs, b = p.t1 - 50;
      expectLoops += (b - a) / grid.countMs / circleCounts;
      for (let i = idx(a); i <= idx(b); i++) {
        const w = S[i], F = fwdOf(w);
        const L: V = [F[2], 0, -F[0]]; // toward character left (F x up = -L... left = up x F)
        const r = sub(w[`${s}_wrist`], w[`${s}_shoulder`]);
        pts.push([dot(r, L), dot(r, F)]);
        ys.push(w[`${s}_wrist`][1] - (w.head[1] + HEAD_TOP));
      }
    }
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const radius = med(pts.map((p) => Math.hypot(p[0] - cx, p[1] - cz)));
    let sxx = 0, szz = 0, sxz = 0;
    for (const p of pts) { sxx += (p[0] - cx) ** 2; szz += (p[1] - cz) ** 2; sxz += (p[0] - cx) * (p[1] - cz); }
    sxx /= pts.length; szz /= pts.length; sxz /= pts.length;
    const tr = sxx + szz, det = sxx * szz - sxz * sxz, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const major = Math.sqrt(2 * (tr / 2 + disc)), minor = Math.sqrt(Math.max(0, 2 * (tr / 2 - disc)));
    let wind = 0;
    for (let k = 1; k < pts.length; k++) {
      let da = Math.atan2(pts[k][1] - cz, pts[k][0] - cx) - Math.atan2(pts[k - 1][1] - cz, pts[k - 1][0] - cx);
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      wind += da;
    }
    out.lasso = { radius, major, minor, turns: Math.abs(wind) / (2 * Math.PI) / Math.max(1e-6, expectLoops), above: med(ys) };
    // the other hand, over the same window
    const o = s === 'l' ? 'r' : 'l';
    const of: number[] = [], ofr: number[] = [], oh: number[] = [], wy: number[] = [], py: number[] = [];
    for (const p of lp) for (let i = idx(p.t0 + 1.5 * grid.countMs); i <= idx(p.t1 - 50); i++) {
      const q = wristPlacement(S[i], o);
      of.push(q.fwd); ofr.push(q.front); oh.push(q.height); wy.push(S[i][`${o}_wrist`][1]); py.push(S[i].hips[1]);
    }
    out.offHand = { arm: o === 'l' ? 'left_arm' : 'right_arm', fwd: med(of), front: med(ofr), height: med(oh), bob: pct(oh, 0.95) - pct(oh, 0.05), low: pct(oh, 0.05), follow: corr(wy, py) };
  }
  // ---- gallop ----
  if (grid) {
    const a = idx(grid.t0Ms), b = idx(grid.t0Ms + grid.counts * grid.countMs);
    const hy = S.slice(a, b + 1).map((w) => w.hips[1]);
    const per: number[] = [];
    for (let c = 0; c < grid.counts; c++) {
      const seg = S.slice(idx(grid.t0Ms + c * grid.countMs), idx(grid.t0Ms + (c + 1) * grid.countMs) + 1).map((w) => w.hips[1]);
      per.push(Math.max(...seg) - Math.min(...seg));
    }
    // free-foot lifts: an ankle rising more than 2 cm above the lower ankle, peak per excursion
    const lifts: Array<{ side: string; peak: number; t: number }> = [];
    for (const s of ['l', 'r']) {
      let cur: { peak: number; t: number } | undefined;
      for (let i = a; i <= b; i++) {
        const w = S[i];
        const rise = w[`${s}_ankle`][1] - Math.min(w.l_ankle[1], w.r_ankle[1]);
        if (rise > 0.02) { if (!cur || rise > cur.peak) cur = { peak: rise, t: cur?.t ?? i * DT }; }
        else if (cur) { lifts.push({ side: s, ...cur }); cur = undefined; }
      }
      if (cur) lifts.push({ side: s, ...cur });
    }
    lifts.sort((x, y) => x.t - y.t);
    let alt = 0;
    for (let k = 1; k < lifts.length; k++) if (lifts[k].side !== lifts[k - 1].side) alt++;
    out.gallop = {
      pelvisAmp: pct(hy, 0.95) - pct(hy, 0.05), perCount: per.reduce((x, y) => x + y, 0) / Math.max(1, per.length),
      liftL: med(lifts.filter((l) => l.side === 'l').map((l) => l.peak)) || 0, liftR: med(lifts.filter((l) => l.side === 'r').map((l) => l.peak)) || 0,
      lifts: lifts.length, alternating: lifts.length > 1 ? alt / (lifts.length - 1) : 0,
    };
  }
  return out;
}
