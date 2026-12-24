// Makeup, shivering and blown-kiss metrics (docs/selfcare.md) for saved UI-path runs ({ decision, clip } JSON,
// structural-runs.ts).
//   npx tsx scripts/selfcare-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. Sampled pose, 20 ms. The props come from the clip.held records (a before run has none: NaN); what can be
// read off the body alone is measured on the posed body, so the before runs read the same way.
//   all:     faceFrac    the share of the clip with a hand's fingertips within 6 cm of the face's surface (either hand)
//   makeup:  tool        the applicator staged (lipstick / mascara / brush); strokes the strokes staged (clip.mlb counts);
//                        mirrorPct the strokes' frames with the hand mirror in the free hand (its centre within 12 cm
//                        of the hand) and facing the eyes (its normal 0.5 or more toward them); tipMinMm / tipMedMm the
//                        applicator tip's distance from the head's surface over the strokes (the least: never inside
//                        the head, negative = inside; the median of the frames on the face, within 2 cm); checkDeg the
//                        smaller of the head's widest turn each way in the chest frame over the check (both sides seen)
//   shiver:  tremorHz    the trunk's tremor rate (the chest's sideways sway less its 160 ms mean: zero crossings / 2 a
//                        second); tremorMm its rms (mm); hugPct the frames with both hands on the other upper arm
//                        (the wrist within 12 cm of the shoulder-elbow segment); rubs the rub strokes staged; shCm the
//                        shoulders' lift (the shrug channel, max, cm); stamps the feet's lifts of 3 cm or more; blows the
//                        blows into the hands staged; cupS the time with both hands up at the mouth (both wrists within
//                        13 cm of it, s)
//   kiss:    variant     blow / two / air; kisses the kisses staged; lipsCm the fingertips' least distance from the lips;
//                        holdMs the longest stretch with them within 3 cm; reachCm the kissing wrist's furthest forward of
//                        the chest after the first touch; palmUp the palm normal's height at that reach (1 = facing up);
//                        leanDeg the trunk's widest lean; sideCm (air) the smaller of the head's widest sideways move
//                        each way (the room's frame, from where it stands as the hands come up: a lean in to both sides)
//   tier1: the judge's hard checks (pass, else the failing names); smooth / balance / grounded / sliding / timing:
//   those checks
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Quaternion, Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { TIPS_PT, handFrame, handPoint } from '../src/humanoid/groom.js';
import { HEAD_C, HEAD_R } from '../src/humanoid/face.js';
import { KISS_STAGING, MAKEUP_STAGING, MOUTH, SHIVER_STAGING, selfcareHits } from '../src/humanoid/selfcare.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface SelfcareMetrics {
  kind: string; durS: number; faceFrac: number;
  tool: string; strokes: number; mirrorPct: number; tipMinMm: number; tipMedMm: number; checkDeg: number;
  tremorHz: number; tremorMm: number; hugPct: number; rubs: number; shCm: number; stamps: number; blows: number; cupS: number;
  variant: string; kisses: number; lipsCm: number; holdMs: number; reachCm: number; palmUp: number; leanDeg: number; sideCm: number;
  tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const deg = (r: number) => (r * 180) / Math.PI;
const heading = (f: FkResult) => { const v = V(0, 0, 1).applyQuaternion(f.rot.hips); return Math.atan2(v.x, v.z); };

/** The kind the words name (selfcare.ts's own word match, whatever the switches: a before run reads the same way). */
export const SELFCARE_KIND = (p: string): string => {
  const sw = [MAKEUP_STAGING, SHIVER_STAGING, KISS_STAGING], keep = sw.map((x) => x.on);
  for (const x of sw) x.on = true;
  try { return [...selfcareHits(p)].sort((a, b) => a[1] - b[1])[0]?.[0] ?? ''; }
  finally { sw.forEach((x, q) => { x.on = keep[q]; }); }
};

interface Held { object: string; mlb?: { path: number[][] } }
const rowsOf = (clip: HumanoidClip, o: string) => (clip as { held?: Held[] }).held?.find((h) => h.object === o)?.mlb?.path;
const pt = (row: number[], k: number) => V(row[1 + 3 * k], row[2 + 3 * k], row[3 + 3 * k]);
const rowAt = (rows: number[][], t: number) => { let q = 0; while (q + 1 < rows.length && rows[q + 1][0] <= t) q++; return rows[q]; };
/** A point's distance from the head's surface (the ellipsoid, m; negative = inside: the radial scale's excess times the mean radius). */
const headDist = (g: FkResult, p: Vector3) => {
  const l = p.clone().sub(g.pos.head).applyQuaternion(g.rot.head.clone().invert()).sub(V(HEAD_C[0], HEAD_C[1], HEAD_C[2]));
  const s = Math.hypot(l.x / HEAD_R[0], l.y / HEAD_R[1], l.z / HEAD_R[2]);
  return (s - 1) * l.length() / Math.max(1e-6, s);
};
type J = keyof FkResult['pos'];
const local = (g: FkResult, j: J, p: Vector3) => p.clone().sub(g.pos[j]).applyQuaternion((g.rot[j] as Quaternion).clone().invert());
const world = (g: FkResult, j: J, l: readonly number[]) => V(l[0], l[1], l[2]).applyQuaternion(g.rot[j]).add(g.pos[j]);
const segDist = (p: Vector3, a: Vector3, b: Vector3) => { const ab = b.clone().sub(a); const u = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq())); return p.distanceTo(a.clone().addScaledVector(ab, u)); };

export function selfcareMetrics(clip: HumanoidClip, decision: SequenceDecision): SelfcareMetrics | undefined {
  const kind = SELFCARE_KIND(decision.prompt.toLowerCase());
  if (!kind) return undefined;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass);
  const ck = (n: string) => { const r = res.find((x) => x.name === n); return !r ? '-' : r.pass ? 'pass' : 'fail'; };
  const soft = ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].map((n) => res.find((x) => x.name === n)).filter((r) => r && !r.pass);
  const out: SelfcareMetrics = {
    kind, durS: Math.round(clip.durationMs / 100) / 10, faceFrac: NaN,
    tool: '', strokes: NaN, mirrorPct: NaN, tipMinMm: NaN, tipMedMm: NaN, checkDeg: NaN,
    tremorHz: NaN, tremorMm: NaN, hugPct: NaN, rubs: NaN, shCm: NaN, stamps: NaN, blows: NaN, cupS: NaN,
    variant: '', kisses: NaN, lipsCm: NaN, holdMs: NaN, reachCm: NaN, palmUp: NaN, leanDeg: NaN, sideCm: NaN,
    tier1: fails.length ? fails.map((r) => r.name).join('+') : 'pass', smooth: ck('smoothness'), balance: ck('balance'), grounded: ck('feet_grounded'), sliding: ck('foot_sliding'), timing: ck('timing'),
    failDetail: [...fails, ...soft].map((r) => `${r!.name}: ${r!.detail.slice(0, 160)}`).join(' | '),
  };
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [], shl: number[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(clip, i * DT); fr.push(fkFull(s.joints, s.root)); shl.push(Math.max(...(s.shoulders ?? [0, 0]))); }
  const hd = fr.map(heading);
  /** A point in the heading frame round the chest (x left, y up, z forward). */
  const loc = (i: number, p: Vector3) => { const h = hd[i], d = p.clone().sub(fr[i].pos.chest); return V(d.x * Math.cos(h) - d.z * Math.sin(h), d.y, d.x * Math.sin(h) + d.z * Math.cos(h)); };
  const f = (clip as { mlb?: { kind: string; side?: 'l' | 'r'; counts?: number[]; phases?: Record<string, [number, number]>; focus?: [number, number][]; pats?: number[]; variant?: string }[] }).mlb?.find((m) => m.kind === kind);
  const ph = f?.phases ?? {};
  const s: 'l' | 'r' = f?.side ?? 'r', fs: 'l' | 'r' = s === 'l' ? 'r' : 'l';
  const iOf = (t: number) => Math.max(0, Math.min(n, Math.round(t / DT)));
  out.faceFrac = r2(fr.filter((g) => (['l', 'r'] as const).some((sd) => headDist(g, handPoint(g, sd, TIPS_PT)) < 0.06)).length / fr.length);

  if (kind === 'makeup') {
    out.tool = f?.variant ?? '';
    out.strokes = f?.counts?.length ?? NaN;
    const mir = rowsOf(clip, 'handmirror');
    const app = rowsOf(clip, 'lipstick') ?? rowsOf(clip, 'mascara') ?? rowsOf(clip, 'makeupbrush');
    if (ph.strokes && mir && app) {
      let ok = 0, all = 0; const dists: number[] = [];
      for (let i = iOf(ph.strokes[0]); i <= iOf(ph.strokes[1]); i++) {
        const g = fr[i], t = i * DT;
        const mr = rowAt(mir, t), c = pt(mr, 0), nn = pt(mr, 1).sub(c).normalize();
        const eye = world(g, 'head', [0, 0.115, 0.087]);
        all++;
        if (c.distanceTo(handPoint(g, fs, [0, 0.07, 0])) < 0.12 && nn.dot(eye.clone().sub(c).normalize()) >= 0.5) ok++;
        dists.push(headDist(g, pt(rowAt(app, t), 1)));
      }
      out.mirrorPct = Math.round((100 * ok) / Math.max(1, all));
      out.tipMinMm = r1(Math.min(...dists) * 1000);
      out.tipMedMm = r1(med(dists.filter((d) => d < 0.02)) * 1000);
    }
    if (ph.check) {
      let lo = 0, hi = 0;
      for (let i = iOf(ph.check[0]); i <= iOf(ph.check[1]); i++) { const fw = local(fr[i], 'chest', world(fr[i], 'head', [0, 0, 1])); const y = deg(Math.atan2(fw.x, fw.z)); lo = Math.min(lo, y); hi = Math.max(hi, y); }
      out.checkDeg = Math.round(Math.min(hi, -lo));
    }
    return out;
  }

  if (kind === 'shiver') {
    const xs = fr.map((g, i) => loc(i, g.pos.chest.clone().sub(g.pos.hips).add(fr[i].pos.chest)).x);
    const W = Math.round(80 / DT);
    const res2: number[] = [];
    for (let i = W; i <= n - W; i++) { let m = 0; for (let q = i - W; q <= i + W; q++) m += xs[q]; res2.push(xs[i] - m / (2 * W + 1)); }
    let zc = 0; for (let i = 1; i < res2.length; i++) if (Math.sign(res2[i]) !== Math.sign(res2[i - 1]) && res2[i] !== 0) zc++;
    out.tremorHz = r1(zc / 2 / ((res2.length * DT) / 1000));
    out.tremorMm = r1(Math.sqrt(res2.reduce((a, x) => a + x * x, 0) / Math.max(1, res2.length)) * 1000);
    let hug = 0;
    for (const g of fr) if (segDist(g.pos.l_wrist, g.pos.r_shoulder, g.pos.r_elbow) < 0.12 && segDist(g.pos.r_wrist, g.pos.l_shoulder, g.pos.l_elbow) < 0.12) hug++;
    out.hugPct = Math.round((100 * hug) / fr.length);
    out.rubs = f?.counts?.length ?? NaN;
    out.shCm = r1(Math.max(...shl) * 100);
    let st = 0;
    for (const a of ['l_ankle', 'r_ankle'] as const) { const y0 = Math.min(...fr.map((g) => g.pos[a].y)); let up = false; for (const g of fr) { const u = g.pos[a].y - y0 >= 0.03; if (u && !up) st++; up = u; } }
    out.stamps = st;
    out.blows = ph.blow ? (f?.focus ?? []).filter((x) => x[0] >= ph.blow[0] && x[1] <= ph.blow[1] + 1).length : NaN;
    out.cupS = r1(fr.filter((g) => { const m = world(g, 'head', MOUTH); return g.pos.l_wrist.distanceTo(m) < 0.13 && g.pos.r_wrist.distanceTo(m) < 0.13; }).length * DT / 1000);
    return out;
  }

  out.variant = f?.variant ?? '';
  out.kisses = f?.counts?.length ?? NaN;
  const lip = fr.map((g) => Math.min(...(['l', 'r'] as const).map((sd) => handPoint(g, sd, TIPS_PT).distanceTo(world(g, 'head', MOUTH)))));
  out.lipsCm = r1(Math.min(...lip) * 100);
  let run = 0, best = 0;
  for (const d of lip) { run = d < 0.03 ? run + 1 : 0; best = Math.max(best, run); }
  out.holdMs = best * DT;
  const first = lip.findIndex((d) => d < 0.03);
  if (first >= 0) {
    let bi = first, bz = -Infinity;
    for (let i = first; i <= Math.min(n, first + Math.round(2500 / DT)); i++) { const z = loc(i, fr[i].pos[`${s}_wrist`]).z; if (z > bz) { bz = z; bi = i; } }
    out.reachCm = r1(bz * 100);
    out.palmUp = r2(handFrame(fr[bi], s).palm.y);
  }
  out.leanDeg = Math.round(Math.max(...fr.map((g) => deg(g.pos.neck.clone().sub(g.pos.hips).angleTo(V(0, 1, 0))))));
  if (out.variant === 'air') {
    const h0 = hd[0], sx = (p: Vector3) => p.x * Math.cos(h0) - p.z * Math.sin(h0);
    const i0 = iOf(ph.reach?.[0] ?? 0), sides = fr.map((g) => sx(g.pos.head) - sx(fr[i0].pos.head));
    out.sideCm = r1(Math.min(Math.max(...sides), -Math.min(...sides)) * 100);
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('selfcare-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (SelfcareMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = selfcareMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a makeup / shiver / kiss prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { failDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), failDetail ? `\n   ${failDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
