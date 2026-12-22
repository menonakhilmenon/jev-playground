// Kick metrics (docs/kick.md) for saved UI-path runs ({ decision, clip } JSON) or recorded clips (HumanoidClip JSON,
// e.g. out/mocap/clips/cmu_143_24_kick.json), sampled at 60 fps with every layer on (sampleClip). A kick = a run where
// one foot's lowest point (heel / toe) is > 10 cm above the floor while the other is planted; per kick:
//   airMs:    foot off the floor (> 10 cm), ms
//   frozenMs: longest run inside it where the airborne ankle moves < 0.25 m/s (a leg held up in the air)
//   endsUp:   the foot is still up when the clip ends
//   footV:    peak ankle speed (m/s)
//   hipPk:    peak hip flexion (deg, + = forward); windup: peak hip extension (deg, + = back) and kneeCk: peak knee
//             flexion in the 600 ms before the hip peak; leadMs: from that back-swing peak to the hip peak
//   downMs:   from the hip peak to the foot back on the floor (< 10 cm)
//   npx tsx scripts/kick-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile compiles each saved decision with THIS checkout's engine (compileWithEdits, as the server does).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { sampleClip } from '../src/humanoid/sample.js';
import { contactPoints, fkFull } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const DT = 1000 / 60;
const UP_M = 0.1;

export interface KickMetrics { foot: 'l' | 'r'; t0: number; airMs: number; frozenMs: number; endsUp: boolean; footV: number; hipPk: number; windup: number; kneeCk: number; leadMs: number; downMs: number }

export function kickMetrics(clip: HumanoidClip): KickMetrics[] {
  const n = Math.floor(clip.durationMs / DT) + 1;
  const fr = Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, Math.min(clip.durationMs, i * DT));
    const f = fkFull(s.joints, s.root);
    const cp = contactPoints(f);
    const low = (side: 'l' | 'r') => Math.min(...cp.filter((p) => p.name === `${side}_heel` || p.name === `${side}_toe`).map((p) => p.y));
    return { t: i * DT, j: s.joints, h: { l: low('l'), r: low('r') }, a: { l: f.pos.l_ankle.clone(), r: f.pos.r_ankle.clone() } };
  });
  const out: KickMetrics[] = [];
  for (const side of ['l', 'r'] as const) {
    const o = side === 'l' ? 'r' : 'l';
    const floor = Math.min(...fr.map((f) => f.h[side]));
    let i = 0;
    while (i < n) {
      if (!(fr[i].h[side] - floor > UP_M && fr[i].h[o] - floor < 0.05)) { i++; continue; }
      let e = i;
      while (e + 1 < n && fr[e + 1].h[side] - floor > UP_M) e++;
      const sp = (k: number) => (k > 0 ? fr[k].a[side].distanceTo(fr[k - 1].a[side]) / (DT / 1000) : 0);
      let frozen = 0, run = 0, footV = 0;
      for (let k = i; k <= e; k++) { const v = sp(k); footV = Math.max(footV, v); run = v < 0.25 ? run + DT : 0; frozen = Math.max(frozen, run); }
      // hip peak (flexion = negative x) over the run; wind-up in the 600 ms before it (the run's start may be later)
      let kp = i;
      for (let k = i; k <= e; k++) if (fr[k].j[`${side}_hip`][0] < fr[kp].j[`${side}_hip`][0]) kp = k;
      let kw = kp, kneeCk = -Infinity;
      for (let k = Math.max(0, kp - Math.round(600 / DT)); k <= kp; k++) {
        if (fr[k].j[`${side}_hip`][0] > fr[kw].j[`${side}_hip`][0]) kw = k;
        kneeCk = Math.max(kneeCk, fr[k].j[`${side}_knee`][0]);
      }
      if (-fr[kp].j[`${side}_hip`][0] >= 35) {
        out.push({
          foot: side, t0: Math.round(fr[i].t), airMs: Math.round((e - i + 1) * DT), frozenMs: Math.round(frozen), endsUp: e === n - 1, footV: +footV.toFixed(2),
          hipPk: Math.round(-fr[kp].j[`${side}_hip`][0]), windup: Math.round(fr[kw].j[`${side}_hip`][0]), kneeCk: Math.round(kneeCk), leadMs: Math.round((kp - kw) * DT), downMs: Math.round((e + 1 - kp) * DT),
        });
      }
      i = e + 1;
    }
  }
  return out.sort((a, b) => a.t0 - b.t0);
}

if (process.argv[1]?.endsWith('kick-metrics.ts')) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, KickMetrics[]> = {};
  const cols: (keyof KickMetrics)[] = ['foot', 't0', 'airMs', 'frozenMs', 'endsUp', 'footV', 'hipPk', 'windup', 'kneeCk', 'leadMs', 'downMs'];
  console.log('file'.padEnd(44) + cols.map((c) => String(c).padStart(9)).join(''));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision?: SequenceDecision; clip?: HumanoidClip } & HumanoidClip;
    let clip: HumanoidClip = run.clip ?? { ...run, recorded: true };
    if (compile && run.decision) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    const ks = kickMetrics(clip);
    rows[name] = ks;
    if (!ks.length) console.log(name.padEnd(44) + '  (no kick)');
    for (const k of ks) console.log(name.padEnd(44) + cols.map((c) => String(k[c]).padStart(9)).join(''));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
