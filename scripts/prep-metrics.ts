// Kitchen prep and sawing metrics (docs/prep.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/prep-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind (chop / knead / saw) comes from the prompt's words (prep.ts prepOf; a run whose prompt the
// switches turn off still measures as its kind by the words). Sampled pose, 10 ms. The tool point is the knife's heel /
// tip or the saw's teeth (props.ts PREP_HAND) when the clip holds the tool (clip.held kind 'handtool'), else the tool
// hand's palm centre (the before runs hold nothing). "work" = the window the tool hand is working in (a staged run's
// clip.handtool window; else the whole clip):
//   chop:   strokes = rises of the knife's heel (the palm) of >= 2 cm; hz = strokes per second (one over the
//           median gap between strokes (the pauses aside); lift = the heel's rise per stroke (cm, median); tip = the knife's tip over the board's
//           top in the runs (cm, median; - with no board); guide = the free hand's fingertips to the food's top (cm,
//           median in the runs; - with no food); creep = the guide hand's travel along the food (cm); slices = the
//           food's slices (clip.seats prep)
//   knead:  cycles = pushes (the two palms' heels' midpoint travelling forward >= 8 cm); hz per second; depth = the
//           heels' drop in a push (cm, median); fwd = their forward travel to their lowest (cm, median); onDough = the
//           heels to the dough's top at the pushes' lowest (cm, median); lean = the trunk's pitch (deg, median over the work); turns = the
//           dough's turn over the clip (deg)
//   saw:    strokes = rises of the tool point's travel along the stroke direction (the blade: 45 deg forward-down from
//           the heading) of >= 8 cm; hz; len = the median stroke (cm, strokes >= 15 cm); angle = the blade below
//           level (deg, median; - with no saw); kerf = the teeth line to the kerf's contact (cm, median over the
//           strokes); elbow = the tool elbow's distance from the stroke plane (cm, median: the shoulder-elbow-wrist in
//           line); pin = the free palm to the plank's top (cm, median); drop = the offcut drops (yes / no)
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, PALM_PT, TIPS_PT } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { KITCHEN, PREP_HAND, handToolDir, handToolPoint, kerfC, prepRow, sawTooth, type PrepSeatLike, type SeatLike } from '../src/humanoid/props.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface PrepMetrics { kind: string; durS: number; tool: string; strokes: number; hz: number; lift: number; tip: number; guide: number; creep: number; slices: number; depth: number; fwd: number; onDough: number; lean: number; turns: number; len: number; angle: number; kerf: number; elbow: number; pin: number; drop: string; tier1: string; smooth: string }

const DT = 10;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
/** Rises of a signal by >= h (hysteresis): their sizes and the times (indices) of their tops. */
function rises(xs: number[], h: number): { size: number; at: number; from: number }[] {
  const out: { size: number; at: number; from: number }[] = [];
  let lo = xs[0] ?? 0, hi = lo, dir = 0, hiAt = 0, loAt = 0, riseFrom = 0;
  for (const [i, x] of xs.entries()) {
    if (dir >= 0) { if (x > hi) { hi = x; hiAt = i; } if (hi - x >= h) { if (dir > 0 || hi - lo >= h) out.push({ size: hi - lo, at: hiAt, from: riseFrom }); dir = -1; lo = x; loAt = i; } }
    if (dir <= 0) { if (x < lo) { lo = x; loAt = i; } if (x - lo >= h) { dir = 1; hi = x; hiAt = i; riseFrom = loAt; } }
  }
  if (dir > 0 && hi - lo >= h) out.push({ size: hi - lo, at: hiAt, from: riseFrom });
  return out;
}

/** The prep kind a prompt names by its words alone (the switches aside). */
function kindOf(prompt: string): 'chop' | 'knead' | 'saw' | undefined {
  const s = prompt.toLowerCase();
  if (/\bsaw\b|\bsawing\b|\bhand ?saw\b/.test(s)) return 'saw';
  if (/\bknead\w*|\b(?:make|bake)\w* (?:\w+ )?bread\b/.test(s)) return 'knead';
  if (/\b(?:chop|dice|slice|mince|cut)\w*\b/.test(s)) return 'chop';
  return undefined;
}

export function prepMetrics(clip: HumanoidClip, decision: SequenceDecision): PrepMetrics | undefined {
  const kind = kindOf(decision.prompt);
  if (!kind) return undefined;
  const held = ((clip as { held?: { object: string; kind: string; side: 'l' | 'r' }[] }).held ?? []).find((h) => h.kind === 'handtool');
  const ht = (clip as { handtool?: { kind: string; side: 'l' | 'r'; t0: number; t1: number; chops?: number[]; kneads?: unknown[]; saws?: { push: [number, number]; len: number }[]; drop?: number }[] }).handtool?.[0];
  const s: 'l' | 'r' = held?.side ?? ht?.side ?? 'r';
  const fs: 'l' | 'r' = s === 'l' ? 'r' : 'l';
  const seat = ((clip as { seats?: SeatLike[] }).seats ?? []).find((x) => x.prep);
  const pr: PrepSeatLike | undefined = seat?.prep;
  /** Seat frame -> world. */
  const yawR = ((seat?.yaw ?? 0) * Math.PI) / 180;
  const toW = (x: number, y: number, z: number) => new Vector3((seat?.x ?? 0) + x * Math.cos(yawR) + z * Math.sin(yawR), y, (seat?.z ?? 0) - x * Math.sin(yawR) + z * Math.cos(yawR));
  const toL = (p: Vector3) => { const dx = p.x - (seat?.x ?? 0), dz = p.z - (seat?.z ?? 0); return new Vector3(dx * Math.cos(yawR) - dz * Math.sin(yawR), p.y, dx * Math.sin(yawR) + dz * Math.cos(yawR)); };
  const w0 = ht ? ht.t0 : 0, w1 = ht ? ht.t1 : clip.durationMs;
  const n = Math.floor(clip.durationMs / DT);
  const F: { t: number; f: FkResult }[] = [];
  for (let i = 0; i <= n; i++) { const t = i * DT; const sm = sampleClip(clip, t); F.push({ t, f: fkFull(sm.joints, sm.root) }); }
  const work = F.filter((r) => r.t >= w0 && r.t <= w1);
  const f0 = F[0].f;
  const fw0 = new Vector3(0, 0, 1).applyQuaternion(f0.rot.hips).setY(0).normalize();
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const base = { kind, durS: Math.round(clip.durationMs / 100) / 10, tool: held ? held.object : pr ? 'none' : 'no', tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail' };
  const blank = { strokes: NaN, hz: NaN, lift: NaN, tip: NaN, guide: NaN, creep: NaN, slices: NaN, depth: NaN, fwd: NaN, onDough: NaN, lean: NaN, turns: NaN, len: NaN, angle: NaN, kerf: NaN, elbow: NaN, pin: NaN, drop: '-' };
  /** Strokes per second: one over the median time between consecutive strokes (the pauses between runs aside). */
  const rate = (rs: { at: number }[], xs: { t: number }[]) => (rs.length >= 2 ? 1000 / med(rs.slice(1).map((r, i) => xs[r.at].t - xs[rs[i].at].t)) : NaN);
  if (kind === 'chop') {
    const K = PREP_HAND.knife;
    const heel = work.map((r) => (held ? handToolPoint(r.f, s, K.heel) : handPoint(r.f, s, PALM_PT)).y);
    const st = rises(heel, 0.02);
    const yB = KITCHEN.top + KITCHEN.board.t;
    const runsW = (ht as { runs?: [number, number][] } | undefined)?.runs;
    const inRuns = (t: number) => !!runsW?.some(([a, b]) => t >= a && t <= b);
    const tips = held && pr ? work.filter((r) => inRuns(r.t)).map((r) => (handToolPoint(r.f, s, K.tip).y - yB) * 100) : [];
    let guide: number[] = [], creep = NaN;
    if (pr?.food) {
      const Fd = (KITCHEN.food as Record<string, { r: number; dome: boolean }>)[pr.food];
      const top = yB + (Fd.dome ? Fd.r * 0.8 : 2 * Fd.r);
      const gs = work.filter((r) => inRuns(r.t)).map((r) => toL(handPoint(r.f, fs, TIPS_PT)));
      guide = gs.map((p) => Math.abs(p.y - top) * 100);
      creep = gs.length ? Math.abs(gs[gs.length - 1].x - gs[0].x) * 100 : NaN;
    }
    return { ...base, ...blank, strokes: st.length, hz: r2(rate(st, work)), lift: r1(med(st.map((x) => x.size)) * 100), tip: r1(med(tips)), guide: r1(med(guide)), creep: r1(creep), slices: pr?.slices?.length ?? 0 };
  }
  if (kind === 'knead') {
    const HEEL = [0.006, 0.03, 0.005];
    const hy = work.map((r) => (handPoint(r.f, 'l', HEEL).y + handPoint(r.f, 'r', HEEL).y) / 2);
    const hz_ = work.map((r) => (handPoint(r.f, 'l', HEEL).clone().add(handPoint(r.f, 'r', HEEL)).multiplyScalar(0.5)));
    // a push: the heels travelling forward >= 8 cm (with hysteresis); its depth the heels' drop from its start to their lowest in it
    const fw = hz_.map((p) => p.dot(fw0));
    const drops = rises(fw, 0.08).map((r) => { let lo = r.from; for (let q = r.from; q <= r.at; q++) if (hy[q] < hy[lo]) lo = q; return { ...r, size: hy[r.from] - hy[lo], low: lo }; });
    const fwds = drops.map((d) => (fw[d.low] - fw[d.from]) * 100);
    let onDough: number[] = [];
    if (pr?.dough) {
      const D = KITCHEN.dough;
      onDough = drops.map((d) => { const t = work[d.low].t; const [flat, , , , fold] = prepRow(pr.dough!.path, t); const top = KITCHEN.top + 2 * D.r * D.h * (1 - 0.5 * flat) * (1 + 0.12 * fold); return Math.abs(hy[d.low] - top) * 100; });
    }
    const lean = work.map((r) => { const up = new Vector3(0, 1, 0).applyQuaternion(r.f.rot.chest); return (Math.atan2(up.clone().setY(0).dot(fw0), up.y) * 180) / Math.PI; });
    let turns = NaN;
    if (pr?.dough) { const p = pr.dough.path; turns = Math.abs(p[p.length - 1][4] - p[0][4]); }
    return { ...base, ...blank, strokes: drops.length, hz: r2(rate(drops, work)), depth: r1(med(drops.map((d) => d.size)) * 100), fwd: r1(med(fwds)), onDough: r1(med(onDough)), lean: r1(med(lean)), turns };
  }
  // saw: the stroke direction (seat frame: the blade 45 deg forward-down), in the world
  const D = toW(0, 0, 1).sub(toW(0, 0, 0)).normalize().multiplyScalar(Math.SQRT1_2).add(new Vector3(0, -Math.SQRT1_2, 0));
  const S = PREP_HAND.saw;
  const pt = (f: FkResult) => (held ? handToolPoint(f, s, S.grip) : handPoint(f, s, PALM_PT));
  const along = work.map((r) => pt(r.f).dot(D));
  const st = rises(along, 0.08);
  const full = st.filter((x) => x.size >= 0.15);
  let angle: number[] = [], kerf: number[] = [], elbow: number[] = [], pin: number[] = [];
  if (held && pr?.plank) {
    const sawsW = ht?.saws ?? [];
    const inS = (t: number) => sawsW.some((x) => t >= x.push[0] && t <= x.push[1]);
    const PK = KITCHEN.plank, z0 = pr.plank.z - PK.d / 2, z1 = pr.plank.z + PK.d / 2, yT = PK.top + PK.t, yB = PK.top;
    for (const r of work) {
      if (!inS(r.t)) continue;
      const u = handToolDir(r.f, s, S.u);
      angle.push((Math.asin(-u.y) * 180) / Math.PI);
      // the teeth line to the kerf's contact (seat frame)
      const p = prepRow(pr.kerf ?? [], r.t)[0] ?? 0;
      const c = kerfC(p);
      const za = Math.max(z0, c - yT), zb = Math.min(z1, c - yB), zm = (za + zb) / 2;
      const Kc = toW(pr.plank.cut, c - zm, zm);
      const a = toL(handToolPoint(r.f, s, sawTooth(S.heel))), b = toL(handToolPoint(r.f, s, sawTooth(S.toe)));
      const KL = toL(Kc);
      const ab = b.clone().sub(a), q = Math.max(0, Math.min(1, KL.clone().sub(a).dot(ab) / ab.lengthSq()));
      kerf.push(a.clone().addScaledVector(ab, q).distanceTo(KL) * 100);
      elbow.push(Math.abs(toL(r.f.pos[`${s}_elbow`]).x - pr.plank.cut) * 100);
      pin.push(Math.abs(handPoint(r.f, fs, PALM_PT).y - yT) * 100);
    }
  }
  return { ...base, ...blank, strokes: st.length, hz: r2(rate(st, work)), len: r1(med(full.map((x) => x.size)) * 100), angle: r1(med(angle)), kerf: r1(med(kerf)), elbow: r1(med(elbow)), pin: r1(med(pin)), drop: pr?.drop !== undefined ? 'yes' : 'no' };
}

const isMain = process.argv[1]?.endsWith('prep-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, PrepMetrics | undefined> = {};
  const colsOf: Record<string, (keyof PrepMetrics)[]> = {
    chop: ['durS', 'tool', 'strokes', 'hz', 'lift', 'tip', 'guide', 'creep', 'slices', 'tier1', 'smooth'],
    knead: ['durS', 'tool', 'strokes', 'hz', 'depth', 'fwd', 'onDough', 'lean', 'turns', 'tier1', 'smooth'],
    saw: ['durS', 'tool', 'strokes', 'hz', 'len', 'angle', 'kerf', 'elbow', 'pin', 'drop', 'tier1', 'smooth'],
  };
  let lastKind = '';
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = prepMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    if (!m) { console.log(`${name}: (not a prep prompt)`); continue; }
    const cols = colsOf[m.kind];
    if (m.kind !== lastKind) { console.log(['run'.padEnd(34), ...cols.map((c) => String(c).padStart(10))].join(' ')); lastKind = m.kind; }
    console.log([name.slice(0, 34).padEnd(34), ...cols.map((c) => { const v = m[c]; return String(typeof v === 'number' && Number.isNaN(v) ? '-' : v).padStart(10); })].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
