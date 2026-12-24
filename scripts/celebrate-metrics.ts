// Knee slide, limbo and dab metrics (docs/celebrate.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/celebrate-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. Sampled pose, 20 ms. Everything is read off the posed body (the bar from clip.seats, else NaN), so a
// before run reads the same way.
//   kneeslide: runV      the pelvis's top horizontal speed before the knees reach the floor (m/s, 120 ms mean);
//              glideM    how far the pelvis travels kneeling (both knee joints within 13 cm of the floor); shinS the time
//                        both shins lie on the floor (knee and ankle within 12 cm); kneeCm the knee joints' least
//                        height (the whole clip); archDeg the trunk's widest lean back while kneeling (hips->neck from upright,
//                        behind); headUp the face's most upward heading while kneeling (1 = straight up); armsUpS the
//                        time kneeling with both wrists above the shoulders; standsUp the clip ends standing
//   limbo:     barGapCm  the least gap between the body's surface (fall.ts SURFACE spheres) and the bar (r 3 cm) over the
//                        clip, the part nearest it (barPart); passed the head ends beyond the bar; topCm the body's
//                        lowest top while the head is within 30 cm of the bar's plane; leanDeg the trunk's widest lean
//                        back (hips->neck from upright); faceUp the face's heading up at that lean; steps the feet's
//                        moves (over 0.1 m/s) of 5 cm or more; travelM the pelvis's travel
//   dab:       dabs      the frames where the face is buried in an elbow crook (within 6 cm) counted as separate hits;
//                        sides the sides pointed to (l / r: the straight
//                        arm, the figure's own side); crookCm the face's least distance from the crook (median
//                        over hits; no hit: the least over the clip); elevDeg the straight arm's elevation above horizontal at the hits (median);
//                        straightDeg its elbow bend (median, 0 = straight); alignDeg the angle between the straight arm
//                        and the bent forearm (the same direction: small)
//   all:       durS; tier1 the judge's hard checks (pass, else the failing names); smooth / balance / grounded / sliding
//              / timing: those checks
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { DAB_STAGING, KNEESLIDE_STAGING, LIMBO_STAGING, barGap, celebrateHits, surfaceSpheres } from '../src/humanoid/celebrate.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface CelebrateMetrics {
  kind: string; durS: number;
  runV: number; glideM: number; shinS: number; kneeCm: number; archDeg: number; headUp: number; armsUpS: number; standsUp: boolean;
  barGapCm: number; barPart: string; passed: boolean; topCm: number; leanDeg: number; faceUp: number; steps: number; travelM: number;
  dabs: number; sides: string; crookCm: number; elevDeg: number; straightDeg: number; alignDeg: number;
  tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string;
}

const DT = 20;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const deg = (r: number) => (r * 180) / Math.PI;
/** The face point (head frame) and the face's heading. */
const FACE = V(0, 0.09, 0.108);
const faceDir = (g: FkResult) => V(0, 0, 1).applyQuaternion(g.rot.head);
const facePt = (g: FkResult) => FACE.clone().applyQuaternion(g.rot.head).add(g.pos.head);
const heading = (g: FkResult) => { const v = V(0, 0, 1).applyQuaternion(g.rot.hips); return V(v.x, 0, v.z).normalize(); };
/** The trunk's lean back (deg; negative = forward): hips->neck against upright, signed by the pelvis's heading. */
const leanBack = (g: FkResult) => { const v = g.pos.neck.clone().sub(g.pos.hips); const a = deg(v.angleTo(V(0, 1, 0))); return v.dot(heading(g)) < 0 ? a : -a; };
/** The elbow crook: the elbow pushed 5 cm along the inner bisector of the arm. */
const crook = (g: FkResult, s: 'l' | 'r') => {
  const e = g.pos[`${s}_elbow`], u = g.pos[`${s}_shoulder`].clone().sub(e).normalize(), f = g.pos[`${s}_wrist`].clone().sub(e).normalize();
  return e.clone().addScaledVector(u.add(f).normalize(), 0.05);
};
const bend = (g: FkResult, s: 'l' | 'r') => deg(g.pos[`${s}_shoulder`].clone().sub(g.pos[`${s}_elbow`]).angleTo(g.pos[`${s}_wrist`].clone().sub(g.pos[`${s}_elbow`])));

/** The kind the words name (celebrate.ts's own word match, whatever the switches: a before run reads the same way). */
export const CELEBRATE_KIND = (p: string): string => {
  const sw = [KNEESLIDE_STAGING, LIMBO_STAGING, DAB_STAGING], keep = sw.map((x) => x.on);
  for (const x of sw) x.on = true;
  try { return [...celebrateHits(p)].sort((a, b) => a[1] - b[1])[0]?.[0] ?? ''; }
  finally { sw.forEach((x, q) => { x.on = keep[q]; }); }
};

export function celebrateMetrics(clip: HumanoidClip, decision: SequenceDecision): CelebrateMetrics | undefined {
  const kind = CELEBRATE_KIND(decision.prompt.toLowerCase());
  if (!kind) return undefined;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass);
  const ck = (n: string) => { const r = res.find((x) => x.name === n); return !r ? '-' : r.pass ? 'pass' : 'fail'; };
  const soft = ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].map((n) => res.find((x) => x.name === n)).filter((r) => r && !r.pass);
  const out: CelebrateMetrics = {
    kind, durS: r1(clip.durationMs / 1000),
    runV: NaN, glideM: NaN, shinS: NaN, kneeCm: NaN, archDeg: NaN, headUp: NaN, armsUpS: NaN, standsUp: false,
    barGapCm: NaN, barPart: '', passed: false, topCm: NaN, leanDeg: NaN, faceUp: NaN, steps: NaN, travelM: NaN,
    dabs: NaN, sides: '', crookCm: NaN, elevDeg: NaN, straightDeg: NaN, alignDeg: NaN,
    tier1: fails.length ? fails.map((r) => r.name).join('+') : 'pass', smooth: ck('smoothness'), balance: ck('balance'), grounded: ck('feet_grounded'), sliding: ck('foot_sliding'), timing: ck('timing'),
    failDetail: [...fails, ...soft].map((r) => `${r!.name}: ${r!.detail.slice(0, 160)}`).join(' | '),
  };
  const n = Math.floor(clip.durationMs / DT);
  const fr: FkResult[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(clip, i * DT); fr.push(fkFull(s.joints, s.root)); }
  const kneel = fr.map((g) => g.pos.l_knee.y < 0.13 && g.pos.r_knee.y < 0.13);
  const last = fr[n];
  out.standsUp = last.pos.hips.y > fr[0].pos.hips.y - 0.05;

  if (kind === 'kneeslide') {
    const k0 = kneel.indexOf(true);
    // no kneeling (a before run): the knees' least height and the top speed over the whole clip
    out.kneeCm = r1(Math.min(...fr.map((g) => Math.min(g.pos.l_knee.y, g.pos.r_knee.y))) * 100);
    out.glideM = 0;
    { const w = Math.round(120 / DT); let best = 0; for (let i = w; i <= (k0 >= 0 ? k0 : n); i++) { const a = fr[i - w].pos.hips, b = fr[i].pos.hips; best = Math.max(best, Math.hypot(b.x - a.x, b.z - a.z) / (w * DT / 1000)); } out.runV = r2(best); }
    if (k0 >= 0) {
      let glide = 0, shin = 0, kneeMin = Infinity, arch = -Infinity, up = -Infinity, armsUp = 0;
      for (let i = k0 + 1; i <= n; i++) {
        if (!kneel[i]) continue;
        const g = fr[i];
        if (kneel[i - 1]) glide += Math.hypot(g.pos.hips.x - fr[i - 1].pos.hips.x, g.pos.hips.z - fr[i - 1].pos.hips.z);
        if (Math.max(g.pos.l_ankle.y, g.pos.r_ankle.y) < 0.12) shin++;
        kneeMin = Math.min(kneeMin, g.pos.l_knee.y, g.pos.r_knee.y);
        arch = Math.max(arch, leanBack(g));
        up = Math.max(up, faceDir(g).y);
        if (g.pos.l_wrist.y > g.pos.l_shoulder.y && g.pos.r_wrist.y > g.pos.r_shoulder.y) armsUp++;
      }
      out.glideM = r2(glide); out.shinS = r1(shin * DT / 1000); out.kneeCm = r1(kneeMin * 100);
      out.archDeg = Math.round(arch); out.headUp = r2(up); out.armsUpS = r1(armsUp * DT / 1000);
    }
  }

  if (kind === 'limbo') {
    const seat = ((clip as { seats?: { kind: string; x: number; z: number; flw?: { h: number; w: number } }[] }).seats ?? []).find((s) => s.kind === 'limbo_bar');
    let lean = -Infinity, faceUp = NaN;
    for (const g of fr) { const l = leanBack(g); if (l > lean) { lean = l; faceUp = faceDir(g).y; } }
    out.leanDeg = Math.round(lean); out.faceUp = r2(faceUp);
    out.travelM = r2(Math.hypot(last.pos.hips.x - fr[0].pos.hips.x, last.pos.hips.z - fr[0].pos.hips.z));
    let steps = 0;
    for (const s of ['l', 'r'] as const) {
      let from: Vector3 | undefined;
      for (let i = 1; i <= n; i++) {
        const p = fr[i].pos[`${s}_ankle`], q = fr[i - 1].pos[`${s}_ankle`];
        const moving = Math.hypot(p.x - q.x, p.z - q.z) / (DT / 1000) > 0.1;
        if (moving && !from) from = q.clone();
        if (!moving && from) { if (Math.hypot(p.x - from.x, p.z - from.z) >= 0.05) steps++; from = undefined; }
      }
    }
    out.steps = steps;
    if (seat?.flw) {
      const bar = { x: seat.x, y: seat.flw.h, z: seat.z, r: 0.03, half: seat.flw.w / 2 };
      let gap = Infinity, part = '', top = Infinity;
      for (const g of fr) {
        const b = barGap(g, bar);
        if (b.gap < gap) { gap = b.gap; part = b.j; }
        if (Math.abs(g.pos.head.z - bar.z) < 0.3) top = Math.min(top, Math.max(...surfaceSpheres(g).map((q) => q.c.y + q.r)));
      }
      out.barGapCm = r1(gap * 100); out.barPart = part; out.topCm = r1(top * 100);
      out.passed = last.pos.head.z - bar.z > 0.1 && fr[0].pos.head.z < bar.z;
    }
  }

  if (kind === 'dab') {
    const hits: { s: 'l' | 'r'; d: number; i: number }[] = [];
    let cur: { s: 'l' | 'r'; d: number; i: number } | undefined, least = Infinity;
    for (let i = 0; i <= n; i++) {
      const g = fr[i], f = facePt(g);
      const dl = f.distanceTo(crook(g, 'l')), dr = f.distanceTo(crook(g, 'r'));
      const s = dl < dr ? 'l' : 'r', d = Math.min(dl, dr);
      least = Math.min(least, d);
      if (d < 0.06) { if (!cur || cur.s !== s) { cur = { s, d, i }; hits.push(cur); } else if (d < cur.d) { cur.d = d; cur.i = i; } }
      else if (d > 0.1) cur = undefined;
    }
    out.dabs = hits.length; out.sides = hits.map((h) => (h.s === 'l' ? 'r' : 'l')).join('');
    out.crookCm = r1((hits.length ? med(hits.map((h) => h.d)) : least) * 100);
    const el: number[] = [], sb: number[] = [], al: number[] = [];
    for (const h of hits) {
      const g = fr[h.i], o = h.s === 'l' ? 'r' : 'l';
      const arm = g.pos[`${o}_wrist`].clone().sub(g.pos[`${o}_shoulder`]).normalize();
      el.push(deg(Math.asin(arm.y)));
      sb.push(180 - bend(g, o));
      al.push(deg(arm.angleTo(g.pos[`${h.s}_wrist`].clone().sub(g.pos[`${h.s}_elbow`]).normalize())));
    }
    out.elevDeg = Math.round(med(el)); out.straightDeg = Math.round(med(sb)); out.alignDeg = Math.round(med(al));
  }
  return out;
}

const isMain = process.argv[1]?.endsWith('celebrate-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (CelebrateMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = celebrateMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a knee slide / limbo / dab prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { failDetail, ...show } = m;
    const keep = Object.fromEntries(Object.entries(show).filter(([, v]) => !(typeof v === 'number' && Number.isNaN(v)) && v !== ''));
    console.log(file.split('/').pop(), JSON.stringify(keep), failDetail ? `\n   ${failDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
