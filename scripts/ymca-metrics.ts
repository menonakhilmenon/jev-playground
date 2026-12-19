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
//   arrive  ms from the count to when both wrists are within 4 cm of their held position, relative to the pelvis
//           (median over phases)
//   entry   frames before the first downbeat with an arm out to the side at shoulder height (a T), and the T time
//   pause   longest stretch with the legs and hips still between the first downbeat and the last count (ms)
//   passes  letter phases found (2 passes = 8), clap phases, duration
//   groove  (weight and bounce, from the first downbeat to the last count) pelvis vertical range per count (median,
//           cm), knee flexion range per count (median, deg, mean of both knees), lateral weight shift (pelvis across
//           the ankle line, peak to peak, cm; and the median per-2-count range), ankle excursion (max horizontal
//           distance of an ankle from where it stood at the downbeat, cm: drift / lunge), and the letter snap (ms for
//           the wrists to cover 10 -> 90 % of a letter change, median; wrist peak speed m/s, median; both relative to the
//           pelvis)
//   clap    (the interlude between passes, from its first count to the next letter's count) hand contacts (palm gap
//           under 2 cm after being over 8 cm apart), palm gap on each count and on each 'and' (median, m), palms facing
//           on the counts (min), forearms crossed (share of frames from a count before the section, the swing down
//           into it; seen from the front or 35 deg to a side), forearm rise above horizontal on the counts (median,
//           deg), the hands above the shoulder line / the chest joint on the counts (median, m), and the wrists' peak
//           speed (m/s)
//   guards  Tier 1 hard fails, anatomically_impossible, foot sliding (max planted drift), pops/s (quality/jitter.ts)
import { readFileSync, writeFileSync } from 'node:fs';
import { compileWithCustoms } from '../src/humanoid/anchor/stage.js';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull } from '../src/humanoid/skeleton.js';
import type { CompiledClip } from '../src/humanoid/compile.js';
import type { SequenceDecision } from '../src/humanoid/types.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import { clapShape, letterFaults, letterShape, type LetterId, type LetterShape } from '../src/humanoid/dance/letters.js';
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
  groove?: GrooveMetrics;
  clap?: ClapMetrics;
}

export interface ClapMetrics {
  /** Hand contacts in the clap section (palm gap < 2 cm after > 8 cm). */
  contacts: number;
  /** Palm gap on each count of the clap section and on each 'and' (m). */
  gapCounts: number[]; gapAnds: number[];
  /** Palms facing each other on the counts (min), share of frames with the forearms crossed. */
  facing: number; crossedFrac: number;
  /** Forearm rise above horizontal on the counts (median of the lower forearm, deg). */
  foreRise: number;
  /** Hands above the shoulder line / the chest joint on the counts (median, m). */
  aboveShoulder: number; aboveChest: number;
  /** Wrist peak speed over the section (m/s, world). */
  peakWrist: number;
}

/** The clap interlude(s) of a dance run (see the header). */
export function clapMetrics(clip: CompiledClip): ClapMetrics | undefined {
  const g = clip.dance?.[0];
  if (!g?.phaseKeys) return undefined;
  const out: ClapMetrics = { contacts: 0, gapCounts: [], gapAnds: [], facing: Infinity, crossedFrac: 0, foreRise: NaN, aboveShoulder: NaN, aboveChest: NaN, peakWrist: 0 };
  const at = (c: number) => { const s = sampleClip(clip, g.t0Ms + c * g.countMs); return fkFull(s.joints, s.root); };
  const sh: number[] = [], ch: number[] = [], fr: number[] = [];
  let frames = 0, crossed = 0;
  let found = false;
  g.phaseKeys.forEach((key, i) => {
    if (key !== 'clap') return;
    found = true;
    const c0 = g.phaseStarts[i], c1 = i + 1 < g.phaseStarts.length ? g.phaseStarts[i + 1] : g.counts;
    for (let c = c0; c < c1 - 1e-9; c++) {
      const k = clapShape(at(c));
      out.gapCounts.push(k.palmGap);
      out.facing = Math.min(out.facing, k.facing);
      sh.push(k.aboveShoulder); ch.push(k.aboveChest); fr.push(k.foreRise);
      // (the 'and' after the last clap is the swing into the next letter, not an open)
      if (c + 1 < c1 - 1e-9) out.gapAnds.push(clapShape(at(c + 0.5)).palmGap);
    }
    // contacts and crossing, every 10 ms from a count before the section (the swing down into it: the hands start
    // apart, an A overhead has its fingertips together but not the palms) to the next letter's count
    let open = true;
    let prev: ReturnType<typeof at> | undefined;
    const dc = 10 / g.countMs;
    for (let c = c0 - 1; c <= c1 + 1e-9; c += dc) {
      const f = at(c);
      const k = clapShape(f);
      frames++; if (k.crossed) crossed++;
      if (open && k.palmGap < 0.02 && c >= c0 - 0.25) { out.contacts++; open = false; }
      else if (!open && k.palmGap > 0.08) open = true;
      if (prev && c >= c0) for (const s of ['l_wrist', 'r_wrist'] as const) out.peakWrist = Math.max(out.peakWrist, f.pos[s].distanceTo(prev.pos[s]) / 0.01);
      prev = f;
    }
  });
  if (!found) return undefined;
  out.crossedFrac = frames ? crossed / frames : 0;
  out.aboveShoulder = med(sh); out.aboveChest = med(ch); out.foreRise = med(fr);
  return out;
}

export interface GrooveMetrics {
  /** Pelvis vertical range within each count (median / min over counts, cm). */
  pelvisCm: number; pelvisMinCm: number;
  /** Knee flexion range within each count (median, deg; mean of both knees). */
  kneeDeg: number;
  /** Pelvis lateral position across the ankle line: peak to peak over the run, and the median range per 2 counts (cm). */
  shiftCm: number; shift2Cm: number;
  /** Max horizontal distance of an ankle from where it stood at the first downbeat (cm). */
  ankleExcCm: number;
  /** Letter changes: ms for the wrists to cover 10 -> 90 % of the change (median), wrist peak speed (median, m/s). */
  snapMs: number; peakWrist: number;
}

const kneeFlex = (p: ReturnType<typeof fkFull>['pos'], s: 'l' | 'r') => {
  const a = p[`${s}_knee`].clone().sub(p[`${s}_hip`]), b = p[`${s}_ankle`].clone().sub(p[`${s}_knee`]);
  return (a.angleTo(b) * 180) / Math.PI;
};

/** Weight and bounce of a dance run (see the header). */
export function grooveMetrics(clip: CompiledClip): GrooveMetrics | undefined {
  const g = clip.dance?.[0];
  if (!g) return undefined;
  const DT = 10;
  const t0 = g.t0Ms, t1 = g.t0Ms + g.counts * g.countMs;
  const fr: { t: number; p: ReturnType<typeof fkFull>['pos'] }[] = [];
  for (let t = t0; t <= t1 + 1e-6; t += DT) { const s = sampleClip(clip, t); fr.push({ t, p: fkFull(s.joints, s.root).pos }); }
  const ank0 = { l: fr[0].p.l_ankle.clone(), r: fr[0].p.r_ankle.clone() };
  const lat = fr.map(({ p }) => {
    const mid = p.l_ankle.clone().add(p.r_ankle).multiplyScalar(0.5);
    const ax = ank0.l.clone().sub(ank0.r).setY(0).normalize();
    return p.hips.clone().sub(mid).setY(0).dot(ax);
  });
  const range = (xs: number[]) => (xs.length ? Math.max(...xs) - Math.min(...xs) : NaN);
  const pel: number[] = [], knee: number[] = [], sh2: number[] = [];
  for (let c = 0; c < g.counts; c++) {
    const idx = fr.map((f, i) => [f, i] as const).filter(([f]) => f.t >= t0 + c * g.countMs - 1e-6 && f.t < t0 + (c + 1) * g.countMs - 1e-6);
    pel.push(range(idx.map(([f]) => f.p.hips.y)) * 100);
    knee.push(range(idx.map(([f]) => (kneeFlex(f.p, 'l') + kneeFlex(f.p, 'r')) / 2)));
    if (c % 2 === 0) {
      const two = fr.map((f, i) => [f, i] as const).filter(([f]) => f.t >= t0 + c * g.countMs - 1e-6 && f.t < t0 + (c + 2) * g.countMs - 1e-6);
      sh2.push(range(two.map(([, i]) => lat[i])) * 100);
    }
  }
  let exc = 0;
  for (const { p } of fr) for (const s of ['l', 'r'] as const) exc = Math.max(exc, Math.hypot(p[`${s}_ankle`].x - ank0[s].x, p[`${s}_ankle`].z - ank0[s].z));
  // letter snap: each phase change between letters (not the clap), the wrists' 10 -> 90 % of their displacement
  const snap: number[] = [], peak: number[] = [];
  for (let i = 1; i < g.phaseStarts.length; i++) {
    const tc = t0 + g.phaseStarts[i] * g.countMs;
    const a = fr.filter((f) => f.t >= tc - 1.6 * g.countMs && f.t <= tc + 0.5 * g.countMs);
    if (a.length < 3) continue;
    const w = (f: (typeof a)[number]) => [f.p.l_wrist.clone().sub(f.p.hips), f.p.r_wrist.clone().sub(f.p.hips)];
    const s0 = w(a[0]), s1 = w(a[a.length - 1]);
    const tot = Math.max(s0[0].distanceTo(s1[0]), s0[1].distanceTo(s1[1]));
    if (tot < 0.1) continue;
    const prog = a.map((f) => { const x = w(f); return 1 - Math.max(x[0].distanceTo(s1[0]), x[1].distanceTo(s1[1])) / tot; });
    const i10 = prog.findIndex((u) => u >= 0.1), i90 = prog.findIndex((u) => u >= 0.9);
    if (i10 >= 0 && i90 >= 0) snap.push(a[i90].t - a[i10].t);
    let pk = 0;
    for (let k = 1; k < a.length; k++) { const x = w(a[k]), y = w(a[k - 1]); pk = Math.max(pk, x[0].distanceTo(y[0]) / (DT / 1000), x[1].distanceTo(y[1]) / (DT / 1000)); }
    peak.push(pk);
  }
  return { pelvisCm: med(pel), pelvisMinCm: Math.min(...pel), kneeDeg: med(knee), shiftCm: range(lat) * 100, shift2Cm: med(sh2), ankleExcCm: exc * 100, snapMs: med(snap), peakWrist: med(peak) };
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
      // (relative to the pelvis: the bounce and the weight shift carry the held hands with the body)
      const held = (t: number) => { const s = sampleClip(clip, t); const p = fkFull(s.joints, s.root).pos; return [p.l_wrist.clone().sub(p.hips), p.r_wrist.clone().sub(p.hips)]; };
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
    ...(grid ? { groove: grooveMetrics(clip) } : {}),
    ...(grid && clapMetrics(clip) ? { clap: clapMetrics(clip) } : {}),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--json');
  const f = (x: number | undefined, d = 3) => (x === undefined || !Number.isFinite(x) ? '-' : x.toFixed(d));
  const rows: Record<string, YmcaMetrics> = {};
  console.log('file | dur letters claps | Y v armL armR above | M tip->head elbowOut elbowUp | C latL latR same gap bend lean | A wristGap tipGap tipMax above bend | arrive entryT pause | impossible slide pops/s | hard | faults || groove pelvis(min)cm kneeDeg shift/2ct cm ankleExc cm snapMs peakWrist || clap n count-gaps and-gaps facing crossed foreRise aboveSh aboveChest peakWrist');
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8'));
    const clip: CompiledClip = args.includes('--recompile') ? (compileWithCustoms(run.decision) as CompiledClip) : run.clip;
    const m = ymcaMetrics(clip, run.decision);
    rows[file] = m;
    console.log(`${file.split('/').pop()!.replace(/\.json$/, '').slice(-22)} | ${m.durationMs} ${m.letters} ${m.claps} | ${f(m.y?.v, 0)} ${f(m.y?.armL, 0)} ${f(m.y?.armR, 0)} ${f(m.y?.above)} | ${f(m.m?.tipToHead)} ${f(m.m?.elbowOut)} ${f(m.m?.elbowUp)} | ${f(m.c?.latL)} ${f(m.c?.latR)} ${f(m.c?.sameSide, 2)} ${f(m.c?.gap)} ${f(m.c?.bend, 0)} ${f(m.c?.lean, 1)} | ${f(m.a?.wristGap)} ${f(m.a?.tipGap)} ${f(m.a?.tipGapMax)} ${f(m.a?.above)} ${f(m.a?.bend, 0)} | ${f(m.arriveMs, 0)} ${m.entryTFrames}(${m.entryTMs}ms) ${m.pauseMs} | ${m.impossible} ${m.slidePass ? 'ok' : 'FAIL'}(${f(m.slideMax)}) ${f(m.popsPerS, 2)} | ${m.hard.join(',') || '-'} | ${m.faultList.length} || ${f(m.groove?.pelvisCm, 1)}(${f(m.groove?.pelvisMinCm, 1)}) ${f(m.groove?.kneeDeg, 1)} ${f(m.groove?.shiftCm, 1)}/${f(m.groove?.shift2Cm, 1)} ${f(m.groove?.ankleExcCm, 1)} ${f(m.groove?.snapMs, 0)} ${f(m.groove?.peakWrist, 2)} || clap ${m.clap ? `n=${m.clap.contacts} count ${m.clap.gapCounts.map((x) => f(x)).join('/')} and ${m.clap.gapAnds.map((x) => f(x)).join('/')} facing ${f(m.clap.facing, 2)} crossed ${f(m.clap.crossedFrac, 2)} rise ${f(m.clap.foreRise, 0)} aboveSh ${f(m.clap.aboveShoulder)} aboveChest ${f(m.clap.aboveChest)} peak ${f(m.clap.peakWrist, 2)}` : '-'}`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
