// Structural dance metrics (docs/structural.md; core in src/humanoid/critic/structure.ts) over saved runs ({ decision, clip } JSON from structural-runs.ts or the
// UI): where the hands are in a cycle phase (reins), the shape of an overhead circle (lasso), the gallop's vertical
// bounce and knee lift, plus the guards (anatomically_impossible, foot sliding, longest pause).
//
//   npx tsx scripts/structural-metrics.ts [--json out.json] [--recompile] <run.json>...
//
// Frames: the torso's facing comes from the shoulder line ((l - r) x up, horizontal). Per sample, 10 ms apart.
//   reins (every non-circle dance phase, from 1 count after its start to its end):
//     fwd     wrist forward of the torso centreline (the hips-spine-chest-neck polyline at the wrist's height), m
//     front   fwd minus the torso's half depth at that height (the mannequin's front surface), m
//     height  wrist above the hips joint, m (navel ~ +0.12, lower chest ~ +0.28)
//     bob     wrist vertical range p95 - p5 (it should bounce with the gallop), m
//   lasso (each circle phase, from 1.5 counts after its start to its end): the circling wrist relative to its
//   shoulder, in the torso frame, projected on the horizontal plane:
//     radius  median distance from the path's centroid, m;  axes  PCA half-axes (major, minor), m
//     turns   winding of the path around its centroid per expected loop (1 = one full loop per circle period)
//     above   loop centre height above the head top, m
//   offhand (same window): the non-circling wrist (it should hold the rein): fwd / front / height / bob as for reins
//   gallop (the dance window): pelvis vertical p95 - p5 and mean per-count range (m); free-foot lift per side
//     (median of each lift's peak ankle rise, m), and lifts that alternate L / R.
//   guards: Tier 1 hard fails, anatomically_impossible, foot_sliding (check + max planted drift, m), longest pause.
import { readFileSync, writeFileSync } from 'node:fs';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fk, ANKLE_HEIGHT } from '../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { CompiledClip } from '../src/humanoid/compile.js';
import { structureOf, type Structure } from '../src/humanoid/critic/structure.js';
import { danceMetrics } from './dance-metrics.js';

type V = [number, number, number];
export interface StructuralMetrics extends Structure { hard: string[]; impossible: number; slidePass: boolean; slideMax: number; longestPauseMs: number }

export function structuralMetrics(clip: CompiledClip, d: SequenceDecision): StructuralMetrics {
  const out: StructuralMetrics = { ...structureOf(clip, d), hard: [], impossible: 0, slidePass: true, slideMax: 0, longestPauseMs: 0 };
  const DT = 10;
  const n = Math.floor(clip.durationMs / DT) + 1;
  const S = Array.from({ length: n }, (_, i) => { const s = sampleClip(clip, i * DT); return fk(s.joints, s.root) as unknown as Record<string, V>; });
  const grid = clip.dance?.[0];
  // ---- guards ----
  const cs = runHumanoidChecks(clip as HumanoidClip, sampleTrace(clip, recommendedSampleCount(clip)), d);
  out.hard = cs.filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
  const an = cs.find((c) => c.name === 'anatomically_impossible');
  out.impossible = an && !an.pass ? ((an as { offenders?: unknown[] }).offenders?.length ?? 1) : 0;
  const sl = cs.find((c) => c.name === 'foot_sliding');
  out.slidePass = !sl || sl.pass;
  // planted drift: each ankle within 1.5 cm of its flat height, horizontal drift over the contact window
  let slide = 0;
  for (const s of ['l', 'r']) {
    let anchor: V | undefined;
    for (const w of S) {
      const p = w[`${s}_ankle`];
      const planted = p[1] <= ANKLE_HEIGHT + 0.015;
      if (!planted) { anchor = undefined; continue; }
      if (!anchor) { anchor = p; continue; }
      slide = Math.max(slide, Math.hypot(p[0] - anchor[0], p[2] - anchor[2]));
    }
  }
  out.slideMax = slide;
  const bpm = grid?.bpm ?? 120;
  out.longestPauseMs = danceMetrics(clip, bpm).longestPauseMs;
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--json');
  const rows: Array<Record<string, unknown>> = [];
  const f2 = (x: number | undefined) => (x === undefined || !Number.isFinite(x) ? '  -  ' : x.toFixed(3));
  console.log('file                                   | reins fwd front height bob | lasso radius major minor turns above | offhand fwd front height bob low follow | gallop amp perCount liftL liftR alt | impossible slide(max) pause | hard');
  for (const f of files) {
    const d = JSON.parse(readFileSync(f, 'utf8'));
    const clip: CompiledClip = args.includes('--recompile') ? (compileWithCustoms(d.decision) as CompiledClip) : d.clip;
    const m = structuralMetrics(clip, d.decision);
    rows.push({ file: f, ...m });
    const r = m.reins, l = m.lasso, g = m.gallop, o = m.offHand;
    console.log(`${f.split('/').slice(-1)[0].slice(0, 38).padEnd(38)} | ${f2(r?.fwd)} ${f2(r?.front)} ${f2(r?.height)} ${f2(r?.bob)} | ${f2(l?.radius)} ${f2(l?.major)} ${f2(l?.minor)} ${f2(l?.turns)} ${f2(l?.above)} | ${f2(o?.fwd)} ${f2(o?.front)} ${f2(o?.height)} ${f2(o?.bob)} ${f2(o?.low)} ${f2(o?.follow)} | ${f2(g.pelvisAmp)} ${f2(g.perCount)} ${f2(g.liftL)} ${f2(g.liftR)} ${f2(g.alternating)} | ${m.impossible} ${m.slidePass ? 'ok' : 'FAIL'}(${f2(m.slideMax)}) ${m.longestPauseMs} | ${m.hard.join(',') || '-'}`);
  }
  if (rows.length > 1) {
    const mean = (f: (r: StructuralMetrics) => number | undefined) => { const xs = rows.map((r) => f(r as unknown as StructuralMetrics)).filter((x): x is number => x !== undefined && Number.isFinite(x)); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN; };
    console.log(`${'MEAN'.padEnd(38)} | ${f2(mean((r) => r.reins?.fwd))} ${f2(mean((r) => r.reins?.front))} ${f2(mean((r) => r.reins?.height))} ${f2(mean((r) => r.reins?.bob))} | ${f2(mean((r) => r.lasso?.radius))} ${f2(mean((r) => r.lasso?.major))} ${f2(mean((r) => r.lasso?.minor))} ${f2(mean((r) => r.lasso?.turns))} ${f2(mean((r) => r.lasso?.above))} | ${f2(mean((r) => r.offHand?.fwd))} ${f2(mean((r) => r.offHand?.front))} ${f2(mean((r) => r.offHand?.height))} ${f2(mean((r) => r.offHand?.bob))} ${f2(mean((r) => r.offHand?.low))} ${f2(mean((r) => r.offHand?.follow))} | ${f2(mean((r) => r.gallop.pelvisAmp))} ${f2(mean((r) => r.gallop.perCount))} ${f2(mean((r) => r.gallop.liftL))} ${f2(mean((r) => r.gallop.liftR))} ${f2(mean((r) => r.gallop.alternating))} | ${mean((r) => r.impossible)} - ${f2(mean((r) => r.slideMax))} ${Math.round(mean((r) => r.longestPauseMs))}`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
