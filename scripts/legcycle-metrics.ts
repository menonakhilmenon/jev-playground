// In-place leg cycle metrics (docs/legcycle.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/legcycle-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// Per clip (10 ms samples, world space, the character faces +z):
//   lifts:   knee-lift peaks (knee >= 8 cm above its standing height, 4 cm prominence), per leg; alt = consecutive
//            peaks on different legs; cad = steps/s between the first and last peak; liftCm = median peak height
//   holdMs:  longest time one knee stays lifted (>= 8 cm) without the other lifting; endCm = knee lift at the clip end
//   arm:     wrist fore-aft p2p (cm, relative to the pelvis) while the knees cycle; phase = correlation of
//            (right wrist z - left wrist z) with (left knee lift - right knee lift): +1 = the opposite arm forward
//            with each knee (a real gait), -1 = same-side; elbow = mean elbow flexion (deg) while cycling
//   taps:    toe rises >= 1.5 cm (1 cm prominence) with the heel within 1.5 cm of the floor; tapCm = median rise;
//            tapHz = taps/s; heelCm = p95 heel height of the tapping foot during taps
//   slide:   summed horizontal drift (cm) of foot contact points on the floor (< 8 mm) in consecutive frames
//   bounce:  pelvis height p2p (cm) while cycling
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface LegCycleMetrics {
  lifts: number; alt: number; cad: number; liftCm: number; holdMs: number; endCm: number;
  armP2p: number; phase: number; elbow: number; taps: number; tapCm: number; tapHz: number; heelCm: number; slide: number; bounce: number;
}

const DT = 10;
const median = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

/** Local maxima of v above `min` with at least `prom` drop to both neighbouring minima. */
function peaks(v: number[], min: number, prom: number): number[] {
  const out: number[] = [];
  let i = 1;
  while (i < v.length - 1) {
    if (v[i] >= min && v[i] >= v[i - 1] && v[i] > v[i + 1]) {
      let l = i, lo = v[i];
      while (l > 0 && v[l - 1] <= v[l] + 1e-9) { l--; lo = Math.min(lo, v[l]); if (v[i] - lo >= prom) break; }
      let r = i, ro = v[i];
      while (r < v.length - 1 && v[r + 1] <= v[r] + 1e-9) { r++; ro = Math.min(ro, v[r]); if (v[i] - ro >= prom) break; }
      if (v[i] - lo >= prom && v[i] - ro >= prom) out.push(i);
    }
    i++;
  }
  return out;
}

export function legCycleMetrics(clip: HumanoidClip): LegCycleMetrics {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const F = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    return { s, f, heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) } };
  });
  const knee0 = { l: F[0].f.pos.l_knee.y, r: F[0].f.pos.r_knee.y };
  const lift = { l: F.map((x) => (x.f.pos.l_knee.y - knee0.l) * 100), r: F.map((x) => (x.f.pos.r_knee.y - knee0.r) * 100) };
  const pk = [...peaks(lift.l, 8, 4).map((i) => ({ i, s: 'l' as const })), ...peaks(lift.r, 8, 4).map((i) => ({ i, s: 'r' as const }))].sort((a, b) => a.i - b.i);
  let alt = 0;
  for (let k = 1; k < pk.length; k++) if (pk[k].s !== pk[k - 1].s) alt++;
  const cad = pk.length >= 2 ? (pk.length - 1) / (((pk[pk.length - 1].i - pk[0].i) * DT) / 1000) : 0;
  const liftCm = median(pk.map((p) => lift[p.s][p.i]));
  // longest single-knee hold
  let holdMs = 0;
  for (const s of ['l', 'r'] as const) {
    const o = s === 'l' ? 'r' : 'l';
    let run = 0;
    for (let i = 0; i < n; i++) {
      if (lift[s][i] >= 8 && lift[o][i] < 8) { run++; holdMs = Math.max(holdMs, run * DT); } else run = 0;
    }
  }
  const endCm = Math.max(lift.l[n - 1], lift.r[n - 1]);
  // cycling window: from the first to the last knee peak (or the whole clip without peaks)
  const w0 = pk.length >= 2 ? pk[0].i : 0, w1 = pk.length >= 2 ? pk[pk.length - 1].i : n - 1;
  const fwd = (i: number, j: 'l_wrist' | 'r_wrist') => {
    const yaw = F[i].s.root.yaw ?? 0;
    const d = F[i].f.pos[j].clone().sub(F[i].f.pos.hips);
    return d.x * Math.sin(yaw) + d.z * Math.cos(yaw);
  };
  const zl: number[] = [], zr: number[] = [], kd: number[] = [], ad: number[] = [], el: number[] = [], py: number[] = [];
  for (let i = w0; i <= w1; i++) {
    zl.push(fwd(i, 'l_wrist')); zr.push(fwd(i, 'r_wrist'));
    kd.push(lift.l[i] - lift.r[i]); ad.push(fwd(i, 'r_wrist') - fwd(i, 'l_wrist'));
    el.push((-F[i].s.joints.l_elbow[0] - F[i].s.joints.r_elbow[0]) / 2);
    py.push(F[i].f.pos.hips.y * 100);
  }
  const corr = (a: number[], b: number[]) => {
    const ma = a.reduce((x, y) => x + y, 0) / a.length, mb = b.reduce((x, y) => x + y, 0) / b.length;
    let sab = 0, sa = 0, sb = 0;
    for (let k = 0; k < a.length; k++) { sab += (a[k] - ma) * (b[k] - mb); sa += (a[k] - ma) ** 2; sb += (b[k] - mb) ** 2; }
    return sa > 1e-9 && sb > 1e-9 ? sab / Math.sqrt(sa * sb) : 0;
  };
  const armP2p = pk.length >= 2 ? ((pct(zl, 0.97) - pct(zl, 0.03) + pct(zr, 0.97) - pct(zr, 0.03)) / 2) * 100 : 0;
  const phase = pk.length >= 2 ? corr(ad, kd) : 0;
  const elbow = el.length ? el.reduce((x, y) => x + y, 0) / el.length : 0;
  const bounce = pk.length >= 2 ? pct(py, 0.97) - pct(py, 0.03) : 0;
  // foot taps: toe rises while the heel stays down
  let taps = 0, tapCm = 0, tapHz = 0, heelCm = 0;
  for (const s of ['l', 'r'] as const) {
    const toe = F.map((x) => x.toe[s].y * 100), heel = F.map((x) => x.heel[s].y * 100);
    const tp = peaks(toe, 1.5, 1).filter((i) => heel[i] < 1.5 && lift[s][i] < 8);
    if (tp.length > taps) {
      taps = tp.length;
      tapCm = median(tp.map((i) => toe[i]));
      tapHz = tp.length >= 2 ? (tp.length - 1) / (((tp[tp.length - 1] - tp[0]) * DT) / 1000) : 0;
      heelCm = pct(tp.length >= 2 ? heel.slice(tp[0], tp[tp.length - 1] + 1) : [0], 0.95);
    }
  }
  // sliding: contact points on the floor in consecutive frames
  let slide = 0;
  for (let i = 1; i < n; i++) for (const s of ['l', 'r'] as const) for (const pts of ['heel', 'toe'] as const) {
    const c = F[i][pts][s], c0 = F[i - 1][pts][s];
    if (c.y < 0.008 && c0.y < 0.008) slide += Math.hypot(c.x - c0.x, c.z - c0.z) * 100;
  }
  return { lifts: pk.length, alt, cad, liftCm, holdMs, endCm, armP2p, phase, elbow, taps, tapCm, tapHz, heelCm, slide, bounce };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const keys: (keyof LegCycleMetrics)[] = ['lifts', 'alt', 'cad', 'liftCm', 'holdMs', 'endCm', 'armP2p', 'phase', 'elbow', 'taps', 'tapCm', 'tapHz', 'heelCm', 'slide', 'bounce'];
  const rows: Record<string, LegCycleMetrics> = {};
  console.log('file'.padEnd(46) + keys.map((k) => k.slice(0, 7).padStart(8)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = legCycleMetrics(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    rows[name] = m;
    console.log(name.slice(0, 45).padEnd(46) + keys.map((k) => (Number.isInteger(m[k]) ? String(m[k]) : m[k].toFixed(2)).padStart(8)).join(''));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
