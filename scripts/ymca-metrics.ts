// YMCA letter metrics (docs/dance.md "YMCA") over saved runs ({ decision, clip } JSON from structural-runs.ts):
// per letter phase, the held shape (src/humanoid/dance/letters.ts, medians over the hold, sampled through every layer
// as the viewer sees it), the arrival on the count, the entry, and the guards.
//
//   npx tsx scripts/ymca-metrics.ts [--json out.json] [--recompile] <run.json>...
//
//   Y  V = the angle between the arms (left + right angle from vertical), both hands above the head top (min, m)
//   M  fingertip to the head surface (max of the two, m), elbows out from the midline / above the shoulder (min, m)
//   C  lateral wrist positions (+ = character's left; both > 0 = same side), vertical gap, elbow bends, torso lean
//   A  wrist gap and fingertip gap at the peak (m; median and max over the hold: drift), hands above the head top (min, m)
//   arrive  ms from the count to when both wrists are within 4 cm of their held position (median over phases)
//   entry   frames before the first downbeat with an arm out to the side at shoulder height (a T), and the T time
//   pause   longest stretch with the legs and hips still between the first downbeat and the last count (ms)
//   passes  letter phases found (2 passes = 8), clap phases, duration
//   guards  Tier 1 hard fails, anatomically_impossible, foot sliding (max planted drift), pops/s (quality/jitter.ts)
import { readFileSync, writeFileSync } from 'node:fs';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import type { CompiledClip } from '../src/humanoid/compile.js';
import type { SequenceDecision } from '../src/humanoid/types.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import { letterFaults, letterShape, type LetterId, type LetterShape } from '../src/humanoid/dance/letters.js';
import { findPops, sampleFrames } from '../src/humanoid/quality/jitter.js';
import { structuralMetrics } from './structural-metrics.js';

const med = (xs: number[]) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
const LETTERS: LetterId[] = ['y', 'm', 'c', 'a'];

export interface YmcaMetrics {
  durationMs: number; letters: number; claps: number;
  y?: { v: number; armL: number; armR: number; above: number; faults: number };
  m?: { tipToHead: number; elbowOut: number; elbowUp: number; faults: number };
  c?: { latL: number; latR: number; sameSide: number; gap: number; bend: number; lean: number; faults: number };
  a?: { wristGap: number; tipGap: number; tipGapMax: number; above: number; bend: number; faults: number };
  arriveMs: number; entryTFrames: number; entryTMs: number;
  /** Longest stretch with the legs / hips still (< 0.08 m/s) between the first downbeat and the last count (ms). */
  pauseMs: number;
  hard: string[]; impossible: number; slidePass: boolean; slideMax: number; popsPerS: number;
  faultList: string[];
}

export function ymcaMetrics(clip: CompiledClip, d: SequenceDecision): YmcaMetrics {
  const grid = clip.dance?.[0];
  const anchor = planAnchor(d.plan);
  const shapeAt = (t: number) => { const s = sampleClip(clip, t); return letterShape(fkFull(s.joints, s.root)); };
  const per: Record<string, LetterShape[]> = {};
  const faults: string[] = [];
  const arrive: number[] = [];
  let letters = 0, claps = 0;
  const aMax: number[] = [];
  if (grid) {
    grid.phaseStarts.forEach((c0, i) => {
      const beat = grid.phaseBeats?.[i] ?? grid.beats[i];
      const key = grid.phaseKeys?.[i] || anchor?.beats[beat]?.key || '';
      const c1 = i + 1 < grid.phaseStarts.length ? grid.phaseStarts[i + 1] : grid.counts;
      if (key === 'clap') { claps++; return; }
      if (!(LETTERS as string[]).includes(key)) return;
      letters++;
      const ts: number[] = [];
      for (let c = c0 + 0.25; c <= c1 - 0.55; c += 0.05) ts.push(grid.t0Ms + c * grid.countMs);
      const shapes = ts.map(shapeAt);
      const m = Object.fromEntries(Object.keys(shapes[0]).map((k) => [k, med(shapes.map((s) => s[k as keyof LetterShape]))])) as unknown as LetterShape;
      (per[key] ??= []).push(m);
      if (key === 'a') aMax.push(Math.max(...shapes.map((x) => x.tipGap)));
      for (const f of letterFaults(key as LetterId, m)) faults.push(`${key}@${c0}: ${f}`);
      // arrival: both wrists within 4 cm of where they hold (the hold's median position)
      const held = (t: number) => { const s = sampleClip(clip, t); const p = fkFull(s.joints, s.root).pos; return [p.l_wrist.clone(), p.r_wrist.clone()]; };
      const ref = held(grid.t0Ms + (c0 + 0.6) * grid.countMs);
      for (let dt = -0.9; dt <= 0.6; dt += 0.02) {
        const w = held(grid.t0Ms + (c0 + dt) * grid.countMs);
        if (w[0].distanceTo(ref[0]) < 0.04 && w[1].distanceTo(ref[1]) < 0.04) { arrive.push(Math.round(dt * grid.countMs)); break; }
      }
    });
  }
  const avg = (k: string, f: (s: LetterShape) => number) => { const xs = (per[k] ?? []).map(f); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN; };
  const nf = (k: string) => faults.filter((f) => f.startsWith(`${k}@`)).length;
  // entry: before the first downbeat, an arm straight out to the side at shoulder height (not in front)
  let tFrames = 0;
  const t0 = grid?.t0Ms ?? 0;
  for (let t = 0; t < t0; t += 1000 / 30) {
    const s = sampleClip(clip, t);
    const { pos } = fkFull(s.joints, s.root);
    const lr = pos.l_shoulder.clone().sub(pos.r_shoulder);
    const F = { x: -lr.z, z: lr.x };
    const n = Math.hypot(F.x, F.z) || 1;
    const tee = (['l', 'r'] as const).some((sd) => {
      const w = pos[`${sd}_wrist`], sh = pos[`${sd}_shoulder`];
      const dx = w.x - pos.chest.x, dz = w.z - pos.chest.z;
      const fwd = (dx * F.x + dz * F.z) / n, lat = Math.abs((dx * F.z - dz * F.x) / n);
      return lat > 0.42 && Math.abs(w.y - sh.y) < 0.18 && fwd < 0.25;
    });
    if (tee) tFrames++;
  }
  // the legs never stop between the first downbeat and the last count (dance-metrics' threshold, from the downbeat:
  // standing still before the arms' entry is not a pause in the dance)
  let pause = 0, still = 0, prevW: ReturnType<typeof fkFull>['pos'] | undefined;
  if (grid) for (let t = grid.t0Ms; t <= grid.t0Ms + grid.counts * grid.countMs; t += 10) {
    const s = sampleClip(clip, t);
    const p = fkFull(s.joints, s.root).pos;
    if (prevW) {
      const v = Math.max(...(['hips', 'l_knee', 'r_knee', 'l_ankle', 'r_ankle'] as const).map((j) => p[j].distanceTo(prevW![j]) / 0.01));
      still = v < 0.08 ? still + 10 : 0;
      pause = Math.max(pause, still);
    }
    prevW = p;
  }
  const sm = structuralMetrics(clip, d);
  const fr = sampleFrames(clip, 30);
  const pops = findPops(fr.s, 30).length / (clip.durationMs / 1000);
  return {
    durationMs: clip.durationMs, letters, claps,
    ...(per.y ? { y: { v: avg('y', (s) => s.armDegL + s.armDegR), armL: avg('y', (s) => s.armDegL), armR: avg('y', (s) => s.armDegR), above: avg('y', (s) => Math.min(s.aboveHeadL, s.aboveHeadR)), faults: nf('y') } } : {}),
    ...(per.m ? { m: { tipToHead: avg('m', (s) => Math.max(s.tipToHeadL, s.tipToHeadR)), elbowOut: avg('m', (s) => Math.min(s.elbowOutL, s.elbowOutR)), elbowUp: avg('m', (s) => Math.min(s.elbowUpL, s.elbowUpR)), faults: nf('m') } } : {}),
    ...(per.c ? { c: { latL: avg('c', (s) => s.latL), latR: avg('c', (s) => s.latR), sameSide: avg('c', (s) => (s.latL > 0.08 && s.latR > 0.08 ? 1 : 0)), gap: avg('c', (s) => Math.abs(s.heightL - s.heightR)), bend: avg('c', (s) => Math.min(s.bendL, s.bendR)), lean: avg('c', (s) => s.leanDeg), faults: nf('c') } } : {}),
    ...(per.a ? { a: { wristGap: avg('a', (s) => s.wristGap), tipGap: avg('a', (s) => s.tipGap), tipGapMax: Math.max(...aMax), above: avg('a', (s) => Math.min(s.aboveHeadL, s.aboveHeadR)), bend: avg('a', (s) => Math.max(s.bendL, s.bendR)), faults: nf('a') } } : {}),
    arriveMs: med(arrive), pauseMs: pause, entryTFrames: tFrames, entryTMs: Math.round((tFrames * 1000) / 30),
    hard: sm.hard, impossible: sm.impossible, slidePass: sm.slidePass, slideMax: sm.slideMax, popsPerS: pops,
    faultList: faults,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--json');
  const f = (x: number | undefined, d = 3) => (x === undefined || !Number.isFinite(x) ? '-' : x.toFixed(d));
  const rows: Record<string, YmcaMetrics> = {};
  console.log('file | dur letters claps | Y v armL armR above | M tip->head elbowOut elbowUp | C latL latR same gap bend lean | A wristGap tipGap tipMax above bend | arrive entryT pause | impossible slide pops/s | hard | faults');
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8'));
    const clip: CompiledClip = args.includes('--recompile') ? (compileWithCustoms(run.decision) as CompiledClip) : run.clip;
    const m = ymcaMetrics(clip, run.decision);
    rows[file] = m;
    console.log(`${file.split('/').pop()!.replace(/\.json$/, '').slice(-22)} | ${m.durationMs} ${m.letters} ${m.claps} | ${f(m.y?.v, 0)} ${f(m.y?.armL, 0)} ${f(m.y?.armR, 0)} ${f(m.y?.above)} | ${f(m.m?.tipToHead)} ${f(m.m?.elbowOut)} ${f(m.m?.elbowUp)} | ${f(m.c?.latL)} ${f(m.c?.latR)} ${f(m.c?.sameSide, 2)} ${f(m.c?.gap)} ${f(m.c?.bend, 0)} ${f(m.c?.lean, 1)} | ${f(m.a?.wristGap)} ${f(m.a?.tipGap)} ${f(m.a?.tipGapMax)} ${f(m.a?.above)} ${f(m.a?.bend, 0)} | ${f(m.arriveMs, 0)} ${m.entryTFrames}(${m.entryTMs}ms) ${m.pauseMs} | ${m.impossible} ${m.slidePass ? 'ok' : 'FAIL'}(${f(m.slideMax)}) ${f(m.popsPerS, 2)} | ${m.hard.join(',') || '-'} | ${m.faultList.length}`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
