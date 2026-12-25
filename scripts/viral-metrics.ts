// Thriller, Carlton and sprinkler metrics (docs/viral.md) for saved UI-path runs ({ decision, clip } JSON,
// structural-runs.ts).
//   npx tsx scripts/viral-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. Sampled pose, 20 ms; everything is read off the posed body (the heading frame of the start), so a before
// run reads the same way; staged counts come from clip.mlb (a before run has none: NaN).
//   all:       card      the move card the plan carries (the anchor's pick; '-' none); durS; bpm (clip.mlb)
//   thriller:  jerks     the head's snaps to a side (its roll against the chest crossing 10 deg, sign alternating);
//              clawPct   the frames with both hands up in front and apart (the wrists at least 15 cm in front of the
//                        chest, no more than 12 cm under it, 20 cm or more apart: not crossed reins); shuffleCm the pelvis's widest sideways travel from the start (each way, the
//                        smaller); lungeCm the pelvis's deepest drop under standing; clapCm the wrists' least distance;
//              shrugCm   the shoulders' lift (the shrug channel, max)
//   carlton:   swingCm   the hands' middle sideways range in front of the hips (heading frame); swings its reversals
//                        (8 cm either way of the middle); opp the correlation of the hands' middle with the pelvis's
//                        sideways shift (negative = the hips the other way); steps the feet's lifts of 2 cm or more;
//                        upS the time with a wrist above the head; snaps (clip.mlb shots)
//   sprinkler: headPct   the frames with the free hand behind the head (the wrist within 22 cm of the head joint, behind its
//                        centre); outPct the frames with the other arm straight out (the wrist within 12 cm of shoulder
//                        height, 50 cm or more from the shoulder); sweepDeg the straight arm's azimuth range (world);
//                        ticks the azimuth's bursts (its speed over 60 deg/s, apart by a stop under 25 deg/s) per
//                        sweep direction (the outward ones); bounces the pelvis's dips of 6 mm or more
//   tier1: the judge's hard checks (pass, else the failing names); smooth / balance / grounded / sliding / timing:
//   those checks
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { CARLTON_STAGING, SPRINKLER_STAGING, THRILLER_STAGING, viralHits } from '../src/humanoid/viral.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface ViralMetrics {
  kind: string; card: string; durS: number; bpm: number;
  jerks: number; clawPct: number; shuffleCm: number; lungeCm: number; clapCm: number; shrugCm: number;
  swingCm: number; swings: number; opp: number; steps: number; upS: number; snaps: number;
  headPct: number; outPct: number; sweepDeg: number; ticks: number; bounces: number;
  tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const deg = (r: number) => (r * 180) / Math.PI;

/** The kind the words name (viral.ts's own word match, whatever the switches: a before run reads the same way). */
export const VIRAL_KIND = (p: string): string => {
  const sw = [THRILLER_STAGING, CARLTON_STAGING, SPRINKLER_STAGING], keep = sw.map((x) => x.on);
  for (const x of sw) x.on = true;
  try { return [...viralHits(p)].sort((a, b) => a[1] - b[1])[0]?.[0] ?? ''; }
  finally { sw.forEach((x, q) => { x.on = keep[q]; }); }
};
/** Reversals of a signal past +-th about its middle. */
function reversals(xs: number[], th: number): number {
  let side = 0, n = 0;
  for (const x of xs) { const s = x > th ? 1 : x < -th ? -1 : 0; if (s && s !== side) { if (side) n++; side = s; } }
  return n;
}
function corr(a: number[], b: number[]): number {
  const n = a.length, ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return sab / Math.sqrt(saa * sbb || 1);
}

export function viralMetrics(clip: HumanoidClip, decision: SequenceDecision): ViralMetrics | undefined {
  const kind = VIRAL_KIND(decision.prompt.toLowerCase());
  if (!kind) return undefined;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass);
  const ck = (n: string) => { const r = res.find((x) => x.name === n); return !r ? '-' : r.pass ? 'pass' : 'fail'; };
  const soft = ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].map((n) => res.find((x) => x.name === n)).filter((r) => r && !r.pass);
  const f = (clip as { mlb?: { kind: string; side?: 'l' | 'r'; bpm?: number; counts?: number[]; shots?: number[] }[] }).mlb?.find((m) => m.kind === kind);
  const out: ViralMetrics = {
    kind, card: planAnchor(decision.plan)?.card.id ?? '-', durS: Math.round(clip.durationMs / 100) / 10, bpm: f?.bpm ?? NaN,
    jerks: NaN, clawPct: NaN, shuffleCm: NaN, lungeCm: NaN, clapCm: NaN, shrugCm: NaN,
    swingCm: NaN, swings: NaN, opp: NaN, steps: NaN, upS: NaN, snaps: NaN,
    headPct: NaN, outPct: NaN, sweepDeg: NaN, ticks: NaN, bounces: NaN,
    tier1: fails.length ? fails.map((r) => r.name).join('+') : 'pass', smooth: ck('smoothness'), balance: ck('balance'), grounded: ck('feet_grounded'), sliding: ck('foot_sliding'), timing: ck('timing'),
    failDetail: [...fails, ...soft].map((r) => `${r!.name}: ${r!.detail.slice(0, 160)}`).join(' | '),
  };
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [], shl: number[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(clip, i * DT); fr.push(fkFull(s.joints, s.root)); shl.push(Math.max(...(s.shoulders ?? [0, 0]))); }
  // the start's heading frame (x left, y up, z forward) about the start's pelvis
  const h0 = (() => { const v = V(0, 0, 1).applyQuaternion(fr[0].rot.hips); return Math.atan2(v.x, v.z); })();
  const o0 = fr[0].pos.hips.clone();
  const H = (p: Vector3) => { const d = p.clone().sub(o0); return V(d.x * Math.cos(h0) - d.z * Math.sin(h0), d.y, d.x * Math.sin(h0) + d.z * Math.cos(h0)); };
  const y0 = fr[0].pos.hips.y;

  if (kind === 'thriller') {
    // the head's roll against the chest: the head's up vector across the chest's right axis
    const roll = fr.map((g) => { const u = V(0, 1, 0).applyQuaternion(g.rot.head), r = V(1, 0, 0).applyQuaternion(g.rot.chest); return deg(Math.asin(Math.max(-1, Math.min(1, u.dot(r))))); });
    out.jerks = (() => { let side = 0, k = 0; for (const x of roll) { const s = x > 10 ? 1 : x < -10 ? -1 : 0; if (s && s !== side) { k++; side = s; } } return k; })();
    out.clawPct = Math.round((100 * fr.filter((g) => (['l', 'r'] as const).every((s) => { const w = H(g.pos[`${s}_wrist`]), c = H(g.pos.chest); return w.z - c.z > 0.15 && w.y > c.y - 0.12; }) && g.pos.l_wrist.distanceTo(g.pos.r_wrist) > 0.2).length) / fr.length);
    const xs = fr.map((g) => H(g.pos.hips).x);
    out.shuffleCm = r1(Math.max(Math.max(...xs), -Math.min(...xs)) * 100);
    out.lungeCm = r1((y0 - Math.min(...fr.map((g) => g.pos.hips.y))) * 100);
    out.clapCm = r1(Math.min(...fr.map((g) => g.pos.l_wrist.distanceTo(g.pos.r_wrist))) * 100);
    out.shrugCm = r1(Math.max(...shl) * 100);
  }
  if (kind === 'carlton') {
    const mid = fr.map((g) => (H(g.pos.l_wrist).x + H(g.pos.r_wrist).x) / 2 - H(g.pos.hips).x);
    const m0 = (Math.max(...mid) + Math.min(...mid)) / 2;
    out.swingCm = r1((Math.max(...mid) - Math.min(...mid)) * 100);
    out.swings = reversals(mid.map((x) => x - m0), 0.08);
    out.opp = r2(corr(mid, fr.map((g) => H(g.pos.hips).x)));
    let st = 0;
    for (const a of ['l_ankle', 'r_ankle'] as const) { let up = false; for (const g of fr) { const z = g.pos[a].y - fr[0].pos[a].y; if (!up && z > 0.02) { st++; up = true; } else if (up && z < 0.008) up = false; } }
    out.steps = st;
    out.upS = r1((fr.filter((g) => Math.max(g.pos.l_wrist.y, g.pos.r_wrist.y) > g.pos.head.y + 0.05).length * DT) / 1000);
    out.snaps = f ? (f.shots ?? []).length : NaN;
  }
  if (kind === 'sprinkler') {
    const behind = (g: FkResult, s: 'l' | 'r') => { const w = g.pos[`${s}_wrist`], hd = g.pos.head, fwd = V(0, 0, 1).applyQuaternion(g.rot.head); return w.distanceTo(hd) < 0.22 && w.clone().sub(hd).dot(fwd) < 0.02; };
    const b: 'l' | 'r' = f?.side ? (f.side === 'l' ? 'r' : 'l') : fr.filter((g) => behind(g, 'l')).length >= fr.filter((g) => behind(g, 'r')).length ? 'l' : 'r';
    const a: 'l' | 'r' = b === 'l' ? 'r' : 'l';
    out.headPct = Math.round((100 * fr.filter((g) => behind(g, b)).length) / fr.length);
    const isOut = (g: FkResult) => { const w = g.pos[`${a}_wrist`], sh = g.pos[`${a}_shoulder`]; return Math.abs(w.y - sh.y) < 0.12 && w.distanceTo(sh) > 0.5; };
    out.outPct = Math.round((100 * fr.filter(isOut).length) / fr.length);
    const az = fr.map((g) => { const d = H(g.pos[`${a}_wrist`]).sub(H(g.pos[`${a}_shoulder`])); return deg(Math.atan2(d.x, d.z)); });
    const outIdx = fr.map((g, i) => (isOut(g) ? i : -1)).filter((i) => i >= 0);
    const azo = outIdx.map((i) => az[i]);
    out.sweepDeg = azo.length ? Math.round(Math.max(...azo) - Math.min(...azo)) : NaN;
    // bursts of turning toward the arm's own side (outward), each ended by a stop
    const sgn = a === 'l' ? 1 : -1;
    let ticks = 0, moving = false;
    for (let i = 1; i < az.length; i++) {
      if (!isOut(fr[i])) { moving = false; continue; }
      const v = ((az[i] - az[i - 1]) / DT) * 1000 * sgn;
      if (!moving && v > 60) { moving = true; ticks++; } else if (moving && Math.abs(v) < 25) moving = false;
    }
    out.ticks = ticks;
    const hy = fr.map((g) => g.pos.hips.y);
    let bn = 0, hi = hy[0], down = false;
    for (let i = 1; i < hy.length; i++) { if (!down) { hi = Math.max(hi, hy[i]); if (hi - hy[i] > 0.006) { down = true; bn++; } } else if (hy[i] > hy[i - 1] + 0.0005 && hy[i] - Math.min(...hy.slice(Math.max(0, i - 8), i)) > 0.004) { down = false; hi = hy[i]; } }
    out.bounces = bn;
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('viral-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (ViralMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = viralMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a thriller / carlton / sprinkler prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { failDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), failDetail ? `\n   ${failDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
