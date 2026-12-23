// Boxing metrics (docs/box.md): punches, their snap and reach, the guard between them, the stance, trunk rotation, bounce.
//   npx tsx scripts/box-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions. 10 ms samples.
//   punch   a fist excursion: the shoulder->fist distance rises >= 12 cm above the minima on both sides of a peak and
//           the fist moves >= 1.5 m/s on the way out (slower ones are counted as `slow` points)
//   ext     median extension time (ms): 10% -> 90% of the excursion's rise    ret: 90% -> 10% on the way back
//   vPk     median peak fist speed on the way out (m/s)
//   reach   median shoulder->fist distance at the peak / the arm's length (0.605 m: upper arm, forearm, fist centre)
//   back    share of punches whose fist is back within 30% of the rise of its start within 450 ms of the peak
//   guardY  fists above the chin (cm; the head joint, ~1.47 m standing) between punches (both fists, median); guardD
//           the fist's distance from the head joint (cm)
//   stag    feet fore-aft stagger along the facing (cm, median); wide: lateral (cm)
//   rot     shoulder-line yaw range relative to the root (deg): the trunk turning into the punches
//   bnc     pelvis bounce: height p95-p5 between punches (cm); bHz: its peaks per second
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import { palmPointOf } from '../src/humanoid/clap.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface BoxMetrics { punches: number; slow: number; ext: number; ret: number; vPk: number; reach: number; back: number; guardY: number; guardD: number; stag: number; wide: number; rot: number; bnc: number; bHz: number; dur: number; peaksMs: number[] }

const DT = 10;
const ARM = 0.605;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

interface Exc { side: 'l' | 'r'; i0: number; ip: number; i1: number; d0: number; dp: number; vPk: number; ext: number; ret: number; back: boolean }

export function boxMetrics(clip: HumanoidClip): BoxMetrics {
  const n = Math.floor(clip.durationMs / DT);
  const rows = [] as { fist: Record<'l' | 'r', Vector3>; d: Record<'l' | 'r', number>; head: Vector3; hipsY: number; stag: number; wide: number; yaw: number }[];
  for (let i = 0; i <= n; i++) {
    const s = sampleClip(clip, i * DT);
    const f = fkFull(s.joints, s.root);
    const fist = { l: palmPointOf(f, 'l'), r: palmPointOf(f, 'r') };
    const yawR = ((s.root.yaw ?? 0) * Math.PI) / 180;
    const fwd = new Vector3(Math.sin(yawR), 0, Math.cos(yawR)), side = new Vector3(Math.cos(yawR), 0, -Math.sin(yawR));
    const da = f.pos.l_ankle.clone().sub(f.pos.r_ankle);
    const sl = f.pos.l_shoulder.clone().sub(f.pos.r_shoulder);
    let yaw = (Math.atan2(-sl.z, sl.x) * 180) / Math.PI - (s.root.yaw ?? 0);
    while (yaw > 180) yaw -= 360;
    while (yaw < -180) yaw += 360;
    rows.push({ fist, d: { l: fist.l.distanceTo(f.pos.l_shoulder), r: fist.r.distanceTo(f.pos.r_shoulder) }, head: f.pos.head.clone(), hipsY: f.pos.hips.y, stag: Math.abs(da.dot(fwd)), wide: Math.abs(da.dot(side)), yaw });
  }
  const exc: Exc[] = [];
  let slow = 0;
  for (const s of ['l', 'r'] as const) {
    const d = rows.map((r) => r.d[s]);
    // excursions by hysteresis: out once 12 cm above the running minimum, the peak = the maximum until 12 cm below it
    const segs: [number, number, number][] = [];
    let lo = 0, hi = -1, out = false;
    for (let i = 1; i < d.length; i++) {
      if (!out) {
        if (d[i] < d[lo]) lo = i;
        if (d[i] - d[lo] >= 0.12) { out = true; hi = i; }
      } else {
        if (d[i] > d[hi]) hi = i;
        if (d[hi] - d[i] >= 0.12 || i === d.length - 1) {
          // the return's end: the minimum before the next rise
          let e = i;
          while (e < d.length - 1 && d[e + 1] <= d[e]) e++;
          segs.push([lo, hi, e]);
          out = false; lo = e; i = e;
        }
      }
    }
    for (const [i0, i, i1] of segs) {
      const rise = d[i] - d[i0];
      let k10 = i0, k90 = i0;
      for (let k = i0; k <= i; k++) { if (d[k] < d[i0] + 0.1 * rise) k10 = k; if (d[k] < d[i0] + 0.9 * rise) k90 = k + 1; }
      let r90 = i, r10 = i;
      for (let k = i; k <= i1; k++) { if (d[k] >= d[i0] + 0.9 * rise) r90 = k; if (d[k] >= d[i0] + 0.1 * rise) r10 = k; }
      let vPk = 0;
      for (let k = Math.max(1, i0); k <= i; k++) vPk = Math.max(vPk, rows[k].fist[s].distanceTo(rows[k - 1].fist[s]) / (DT / 1000));
      let back = false;
      for (let k = i; k <= Math.min(d.length - 1, i + 45); k++) if (d[k] <= d[i0] + 0.3 * rise) { back = true; break; }
      // a fist that ends low is an arm lowering to the side (the guard dropping), not a punch
      if (rows[i].fist[s].y < rows[i].head.y - 0.55) continue;
      if (vPk < 1.5) { slow++; continue; }
      exc.push({ side: s, i0, ip: i, i1, d0: d[i0], dp: d[i], vPk, ext: (k90 - k10) * DT, ret: (r10 - r90) * DT, back });
    }
  }
  exc.sort((a, b) => a.ip - b.ip);
  const span = exc.length ? [Math.max(0, exc[0].i0 - 60), Math.min(rows.length - 1, exc[exc.length - 1].i1 + 60)] : [Math.floor(rows.length * 0.2), Math.floor(rows.length * 0.8)];
  const inExc = (i: number) => exc.some((e) => i >= e.i0 && i <= e.i1);
  const guard: number[] = [], guardD: number[] = [], hy: number[] = [];
  const stag: number[] = [], wide: number[] = [], yaw: number[] = [];
  for (let i = span[0]; i <= span[1]; i++) {
    const r = rows[i];
    stag.push(r.stag * 100); wide.push(r.wide * 100); yaw.push(r.yaw);
    if (inExc(i)) continue;
    for (const s of ['l', 'r'] as const) { guard.push((r.fist[s].y - r.head.y) * 100); guardD.push(r.fist[s].distanceTo(r.head) * 100); }
    hy.push(r.hipsY);
  }
  // bounce: the pelvis about its 500 ms moving mean over the span; a bounce = an upward crossing of +0.4 cm after -0.4 cm
  const ys = rows.slice(span[0], span[1] + 1).map((r) => r.hipsY);
  let peaks = 0, armed = false;
  for (let i = 0; i < ys.length; i++) {
    const w = ys.slice(Math.max(0, i - 25), Math.min(ys.length, i + 26));
    const dv = ys[i] - w.reduce((a, b) => a + b, 0) / w.length;
    if (dv < -0.004) armed = true;
    else if (armed && dv > 0.004) { peaks++; armed = false; }
  }
  return {
    punches: exc.length,
    slow,
    ext: med(exc.map((e) => e.ext)),
    ret: med(exc.map((e) => e.ret)),
    vPk: med(exc.map((e) => e.vPk)),
    reach: med(exc.map((e) => e.dp / ARM)),
    back: exc.length ? exc.filter((e) => e.back).length / exc.length : NaN,
    guardY: med(guard),
    guardD: med(guardD),
    stag: med(stag),
    wide: med(wide),
    rot: yaw.length ? pct(yaw, 0.98) - pct(yaw, 0.02) : NaN,
    bnc: hy.length ? (pct(hy, 0.95) - pct(hy, 0.05)) * 100 : NaN,
    bHz: ys.length ? peaks / ((ys.length * DT) / 1000) : NaN,
    dur: clip.durationMs,
    peaksMs: exc.map((e) => e.ip * DT),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: (BoxMetrics & { file: string })[] = [];
  const f0 = (x: number) => (Number.isFinite(x) ? x.toFixed(0) : '-');
  const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '-');
  const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '-');
  console.log('file'.padEnd(40), 'pun slow  ext  ret  vPk reach back guardY guardD stag wide  rot  bnc  bHz   dur  peaks');
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8'));
    let clip: HumanoidClip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = boxMetrics(clip);
    rows.push({ file: f, ...m });
    console.log(f.split('/').pop()!.replace(/_off\.json$|\.json$/, '').slice(0, 39).padEnd(40), String(m.punches).padStart(3), String(m.slow).padStart(4), f0(m.ext).padStart(4), f0(m.ret).padStart(4), f1(m.vPk).padStart(4), f2(m.reach).padStart(5), f2(m.back).padStart(4), f1(m.guardY).padStart(6), f1(m.guardD).padStart(6), f1(m.stag).padStart(4), f1(m.wide).padStart(4), f0(m.rot).padStart(4), f1(m.bnc).padStart(4), f1(m.bHz).padStart(4), String(m.dur).padStart(5), ' ' + m.peaksMs.join(','));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
  process.exit(0);
}
