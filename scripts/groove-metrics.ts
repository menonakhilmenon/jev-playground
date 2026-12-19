// The groove of our dance clips measured like the AIST++ dancers (docs/groove.md): beat-locked pelvis dip depth, where
// in the count it bottoms out, the 2-count lateral weight shift, knee flexion and free-ankle rise, over the dance grid
// (first downbeat to the last body count), with src/humanoid/critic/groovefeat.ts. Prints them next to the AIST++
// held-out dancers (d16-d30) and the template genre (d01-d15) from data/dance/aist-groove.json.
//   npx tsx scripts/groove-metrics.ts [--recompile] [--footwork '{"groove":"LO"}'] [--save <dir>] [--json out.json]
//        [--ref LO] <run.json>...
//   --recompile  compile the decision with this tree's engine and the card file's dance block (else: the clip as saved)
//   --footwork   merge these fields into the card's footwork before recompiling (implies --recompile; null deletes)
//   --save       write the recompiled runs ({ decision, clip }) there, for structural-judge.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import type { CompiledClip } from '../src/humanoid/compile.js';
import { measureGroove, quantile, shiftTemplate, type GrooveFrame, type GrooveMeasure, type V3 } from '../src/humanoid/critic/groovefeat.js';

export function clipGroove(clip: CompiledClip): (GrooveMeasure & { bpm: number }) | null {
  const g = clip.dance?.[0];
  if (!g) return null;
  const FPS = 60, t0 = g.t0Ms, t1 = g.t0Ms + g.counts * g.countMs;
  const frames: GrooveFrame[] = [];
  const v = (p: { x: number; y: number; z: number }): V3 => [p.x, p.y, p.z];
  for (let t = t0; t < t1 - 1e-6; t += 1000 / FPS) {
    const s = sampleClip(clip, t);
    const p = fkFull(s.joints, s.root).pos;
    frames.push({ lhip: v(p.l_hip), rhip: v(p.r_hip), lk: v(p.l_knee), rk: v(p.r_knee), la: v(p.l_ankle), ra: v(p.r_ankle) });
  }
  const cpf = 1000 / FPS / g.countMs;
  const m = measureGroove(frames, FPS, (i) => i * cpf, cpf);
  return m ? { ...m, bpm: g.bpm } : null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const valued = new Set(['--json', '--footwork', '--save', '--ref']);
  const files = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));
  const fwOver = opt('--footwork') ? (JSON.parse(opt('--footwork')!) as Record<string, unknown>) : undefined;
  const recompile = args.includes('--recompile') || !!fwOver;
  const save = opt('--save');
  if (save) mkdirSync(save, { recursive: true });
  const rows: Record<string, unknown> = {};
  const all: GrooveMeasure[] = [];
  const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '-');
  type Row = { depth: number; depthRaw: number; bottom: number; shift: number; shiftRaw: number; knee: number; kneeRange: number; ankleRise: number; xc: number; xr: number };
  const line = (name: string, m: Row) =>
    console.log(`${name.padEnd(30)} dip ${f(m.depth * 100)} cm (raw ${f(m.depthRaw * 100)}) bottom ${f(m.bottom, 2)} | shift ${f(m.shift * 100)} cm (raw ${f(m.shiftRaw * 100)}) transfer centre ${f(m.xc, 2)} rise ${f(m.xr, 2)} | knee ${f(m.knee)} deg (raw ${f(m.kneeRange)}) | ankle ${f(m.ankleRise * 100)} cm`);
  /** The weight transfer's timing from a 2-count lateral curve (count 1 = left): centre (counts after the beat) and 10-90 % rise. */
  const xfer = (lat: number[]) => { const a = Math.max(...lat.map(Math.abs)) || 1; const t = shiftTemplate(lat.map((x) => x / a)); return { xc: t.center, xr: t.rise }; };
  const xs: { xc: number; xr: number }[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8'));
    let clip: CompiledClip = run.clip;
    if (recompile) {
      const a = run.decision?.plan?.anchor;
      if (a?.card) {
        try { a.card.dance = JSON.parse(readFileSync(new URL(`../data/anchor/cards/${a.card.id}.json`, import.meta.url), 'utf8')).dance; } catch { /* keep */ }
        if (fwOver && a.card.dance?.footwork) {
          for (const [k, val] of Object.entries(fwOver)) { if (val === null) delete a.card.dance.footwork[k]; else a.card.dance.footwork[k] = val; }
        }
      }
      clip = compileWithCustoms(run.decision) as CompiledClip;
      if (save) writeFileSync(join(save, file.split('/').pop()!), JSON.stringify({ ...run, clip }));
    }
    const m = clipGroove(clip);
    if (!m) { console.log(`${file}: no dance grid`); continue; }
    all.push(m);
    const { vCurve, latCurve, kneeCurve, ankleCurve, ...sc } = m;
    const x = xfer(latCurve);
    xs.push(x);
    rows[file] = { ...sc, ...x, vCurve, latCurve };
    line(file.split('/').pop()!.replace(/\.json$/, '').slice(-30), { ...m, ...x });
  }
  if (all.length) {
    const med = (k: keyof GrooveMeasure) => quantile(all.map((m) => m[k] as number), 0.5);
    const circMean = (ph: number[]) => { let c = 0, s = 0; for (const p of ph) { c += Math.cos(2 * Math.PI * p); s += Math.sin(2 * Math.PI * p); } return (((Math.atan2(s, c) / (2 * Math.PI)) % 1) + 1) % 1; };
    line('MEDIAN (ours)', { depth: med('depth'), depthRaw: med('depthRaw'), bottom: circMean(all.map((m) => m.bottom)), shift: med('shift'), shiftRaw: med('shiftRaw'), knee: med('knee'), kneeRange: med('kneeRange'), ankleRise: med('ankleRise'), xc: quantile(xs.map((x) => x.xc), 0.5), xr: quantile(xs.map((x) => x.xr), 0.5) });
    const statsPath = new URL('../data/dance/aist-groove.json', import.meta.url);
    if (existsSync(statsPath)) {
      const S = JSON.parse(readFileSync(statsPath, 'utf8'));
      const ref = (name: string, g: any) => g && line(name, { depth: g.grooving.dip_depth_m.median, depthRaw: g.scalars.dip_depth_raw_m.median, bottom: g.bottom_phase_grooving.mean, shift: g.grooving.shift_m.median, shiftRaw: g.scalars.shift_raw_m.median, knee: g.grooving.knee_range_deg.median, kneeRange: g.scalars.knee_range_raw_deg.median, ankleRise: g.grooving.ankle_rise_m.median, xc: g.template.shift.center, xr: g.template.shift.rise });
      ref('AIST held-out d16-30 (all)', S.heldout.all);
      ref('AIST template d01-15 (all)', S.template.all);
      const r = opt('--ref');
      if (r) ref(`AIST template ${r}`, S.template[r]);
      console.log(`(AIST: grooving sequences; leg length ~${f(S.heldout.all.scalars.leg_len_m.median, 3)} m vs ours 0.82 m)`);
    }
  }
  if (opt('--json')) writeFileSync(opt('--json')!, JSON.stringify(rows, null, 1));
}
