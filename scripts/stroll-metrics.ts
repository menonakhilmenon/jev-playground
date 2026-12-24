// Stroll metrics (docs/stroll.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts): pushing a
// shopping cart, pushing a stroller, walking a dog on a leash.
//   npx tsx scripts/stroll-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from stroll.ts strollOf(prompt). Sampled pose, 20 ms; the prop is the clip's held
// 'stroll' record (props.ts StrollPropLike). A clip without one (the before runs) is measured on the body alone ('-'
// where a number needs the prop).
//   prop:    the clip draws the prop (yes / no); travel: the root's path length (m); speed: its median while it moves
//            (>= 0.3 m/s; m/s); lean: the trunk's forward lean while walking (deg, median; hips -> neck from vertical)
//   spread:  the palms' distance apart while walking (cm, median; a cart / stroller's bar: ~34-38)
//   hand:    the palms' distance to their spots on the bar (cm, median / max over the frames a hand is on it: not in
//            the cart's pick / the stroller's peek for that hand); rigid: the bar's centre in the palms' frame (their
//            midpoint, their line, up), its largest wander from its median there (cm): 0 = the prop is held rigidly
//   yaw:     the cart / stroller's heading range (deg: the steering); item: the bottle ends in the basket (yes / no);
//            canopy: the canopy's range (deg); tip: the front wheels' highest lift (cm)
//   taut:    the leash's taut spells (span >= 97 % of its length, >= 150 ms) and slack: its median span / length;
//            dogT: the dog's travel (m); slide: the dog's paws' slip in stance (cm per stance, median / p95; not in the sit);
//            sniff: the head down >= 60 deg (s); pat: the palm's closest approach to the dog's head top in the
//            pats (the leash hand; cm)
//   tier1:   the judge's hard checks (pass, else the failing names); smooth: the smoothness check; fails: every
//            failing check's name
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { STROLL_PROPS, dogPose, pushFrameOf, pushGrip, pushPoint, strollRowAt, type DogLeg, type StrollPropLike } from '../src/humanoid/props.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { strollOf } from '../src/humanoid/stroll.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface StrollMetrics { kind: string; durS: number; prop: string; travel: number; speed: number; lean: number; spread: number; hand: number; handMax: number; rigid: number; yaw: number; item: string; canopy: number; tip: number; taut: number; slack: number; dogT: number; slide: number; slideP95: number; sniff: number; pat: number; tier1: string; smooth: string; fails: string }

const DT = 20;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const DEG = 180 / Math.PI;
type Ev = { walks?: number[][]; pick?: { off: number; back: number }; peek?: [number, number]; pats?: number[] };

export function strollMetrics(clip: HumanoidClip, decision: SequenceDecision): StrollMetrics | undefined {
  const sp = strollOf(decision.prompt);
  if (!sp) return undefined;
  const held = ((clip as { held?: { kind: string; side: 'l' | 'r'; stroll?: StrollPropLike }[] }).held ?? []).find((h) => h.kind === 'stroll' && h.stroll);
  const S = held?.stroll;
  const ev = ((clip as { handtool?: { stroll?: Ev }[] }).handtool ?? []).find((h) => h.stroll)?.stroll;
  const out: StrollMetrics = { kind: sp.kind, durS: r1(clip.durationMs / 1000), prop: S ? 'yes' : 'no', travel: NaN, speed: NaN, lean: NaN, spread: NaN, hand: NaN, handMax: NaN, rigid: NaN, yaw: NaN, item: '-', canopy: NaN, tip: NaN, taut: NaN, slack: NaN, dogT: NaN, slide: NaN, slideP95: NaN, sniff: NaN, pat: NaN, tier1: '', smooth: '', fails: '' };
  const fr: { t: number; f: FkResult }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); fr.push({ t, f: fkFull(s.joints, s.root) }); }
  let travel = 0;
  const speeds: number[] = [], leans: number[] = [], spreads: number[] = [];
  for (let i = 1; i < fr.length; i++) {
    const a = fr[i - 1].f.pos.hips, b = fr[i].f.pos.hips;
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    travel += d;
    const v = d / (DT / 1000);
    if (v >= 0.3) {
      speeds.push(v);
      // (the lean: the trunk's tip along the way the hips travel)
      const n = fr[i].f.pos.neck.clone().sub(b), dir = new Vector3(b.x - a.x, 0, b.z - a.z).normalize();
      leans.push(Math.atan2(n.x * dir.x + n.z * dir.z, n.y) * DEG);
      spreads.push(handPoint(fr[i].f, 'l', PALM_PT).distanceTo(handPoint(fr[i].f, 'r', PALM_PT)) * 100);
    }
  }
  out.travel = r1(travel); out.speed = r2(med(speeds)); out.lean = r1(med(leans)); out.spread = r1(med(spreads));
  if (S && (S.kind === 'cart' || S.kind === 'stroller')) {
    const errs: number[] = [], offs: Vector3[] = [], yaws: number[] = [];
    const off = (s: 'l' | 'r', t: number) => (S.kind === 'cart' && ev?.pick && held!.side === s && t >= ev.pick.off && t <= ev.pick.back + 100) || (S.kind === 'stroller' && ev?.peek && held!.side === s && t >= ev.peek[0] - 900 && t <= ev.peek[1] + 750);
    let tip = 0;
    const can: number[] = [];
    // (from the first walk: the reach to the bar is not a hold)
    const t00 = ev?.walks?.[0]?.[0] ?? 900;
    for (const { t, f } of fr) {
      const row = strollRowAt(S.path, t);
      const F = pushFrameOf(S.kind, row);
      yaws.push(Math.atan2(F.f.x, F.f.z) * DEG);
      const both = !off('l', t) && !off('r', t) && t >= t00;
      for (const s of ['l', 'r'] as const) if (!off(s, t) && t >= t00) errs.push(handPoint(f, s, PALM_PT).distanceTo(pushGrip(S.kind, F, s)) * 100);
      if (both) {
        const pl = handPoint(f, 'l', PALM_PT), pr = handPoint(f, 'r', PALM_PT);
        const m = pl.clone().add(pr).multiplyScalar(0.5), x = pl.clone().sub(pr).normalize();
        const u = new Vector3(0, 1, 0).addScaledVector(x, -x.y).normalize(), z = new Vector3().crossVectors(x, u);
        const d = F.o.clone().sub(m);
        offs.push(new Vector3(d.dot(x), d.dot(u), d.dot(z)));
      }
      const nS = 1 + 3 * S.np;
      if (S.kind === 'stroller') { can.push(row[nS + 2]); const fw = pushPoint(F, 0, STROLL_PROPS.stroller.front.r, STROLL_PROPS.stroller.front.z); tip = Math.max(tip, fw.y - STROLL_PROPS.stroller.front.r); }
    }
    out.hand = r1(med(errs)); out.handMax = r1(Math.max(...errs));
    if (offs.length) { const mx = med(offs.map((o) => o.x)), my = med(offs.map((o) => o.y)), mz = med(offs.map((o) => o.z)); out.rigid = r1(Math.max(...offs.map((o) => Math.hypot(o.x - mx, o.y - my, o.z - mz))) * 100); }
    const y0 = yaws[0];
    const rel = yaws.map((y) => { let d = y - y0; while (d > 180) d -= 360; while (d < -180) d += 360; return d; });
    out.yaw = r1(Math.max(...rel) - Math.min(...rel));
    if (S.kind === 'cart') {
      const last = strollRowAt(S.path, clip.durationMs), F = pushFrameOf('cart', last);
      const it = new Vector3(last[10], last[11], last[12]).sub(pushPoint(F, 0, 0, 0));
      const lx = it.dot(F.x), ly = it.dot(F.u), lz = it.dot(F.f), B = STROLL_PROPS.cart.basket;
      out.item = Math.abs(lx) < B.w1 / 2 && ly > B.yb - 0.02 && ly < B.yt && lz > B.z0 && lz < B.z1 ? 'yes' : 'no';
    } else { out.canopy = r1(Math.max(...can) - Math.min(...can)); out.tip = r1(tip * 100); }
  }
  if (S && S.kind === 'dog') {
    const L = STROLL_PROPS.dog.leash;
    const spans: number[] = [];
    let taut = 0, run0 = -1, dogT = 0, sniff = 0;
    const slides: number[] = [];
    const acc: Partial<Record<DogLeg, { d: number; p?: Vector3 }>> = {};
    let prevC: Vector3 | undefined;
    let pat = Infinity;
    const patHand = held!.side;
    for (const { t, f } of fr) {
      const row = strollRowAt(S.path, t);
      const P = dogPose(row);
      const h = new Vector3(row[7], row[8], row[9]);
      const span = h.distanceTo(P.collar) / L;
      spans.push(span);
      if (span >= 0.97) { if (run0 < 0) run0 = t; } else { if (run0 >= 0 && t - run0 >= 150) taut++; run0 = -1; }
      const g = new Vector3(row[1], 0, row[3]);
      if (prevC) dogT += g.distanceTo(prevC);
      prevC = g;
      if (row[13] >= 60) sniff += DT;
      for (const leg of ['lf', 'rf', 'lh', 'rh'] as DogLeg[]) {
        const a = acc[leg] ?? (acc[leg] = { d: 0 });
        if (P.stance[leg] && (row[14] ?? 0) < 0.02) { if (a.p) a.d += Math.hypot(P.paws[leg].x - a.p.x, P.paws[leg].z - a.p.z); a.p = P.paws[leg].clone(); }
        else { if (a.p && a.d > 0) slides.push(a.d * 100); a.p = undefined; a.d = 0; }
      }
      if (ev?.pats?.length && t >= ev.pats[0] - 100 && t <= ev.pats[ev.pats.length - 1] + 400) pat = Math.min(pat, handPoint(f, patHand, PALM_PT).distanceTo(P.top) * 100);
    }
    if (run0 >= 0 && clip.durationMs - run0 >= 150) taut++;
    out.taut = taut; out.slack = r2(med(spans)); out.dogT = r1(dogT); out.slide = r1(med(slides)); out.slideP95 = r1(pct(slides, 0.95)); out.sniff = r1(sniff / 1000); out.pat = r1(pat);
  }
  const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = res.filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => r.name);
  const fails = res.filter((r) => !r.pass).map((r) => r.name);
  out.tier1 = hard.length ? hard.join(',') : 'pass';
  out.smooth = fails.includes('smoothness') ? 'fail' : 'pass';
  out.fails = fails.length ? fails.join(',') : '-';
  return out;
}

const isMain = process.argv[1]?.endsWith('stroll-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, StrollMetrics | undefined> = {};
  const cols: (keyof StrollMetrics)[] = ['kind', 'durS', 'prop', 'travel', 'speed', 'lean', 'spread', 'hand', 'handMax', 'rigid', 'yaw', 'item', 'canopy', 'tip', 'taut', 'slack', 'dogT', 'slide', 'slideP95', 'sniff', 'pat', 'tier1', 'smooth', 'fails'];
  console.log(['run'.padEnd(30), ...cols.map((c) => String(c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = strollMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.slice(0, 30).padEnd(30), ...(m ? cols.map((c) => { const v = m[c]; return String(typeof v === 'number' && Number.isNaN(v) ? '-' : v).padStart(7); }) : ['(not a stroll prompt)'])].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
