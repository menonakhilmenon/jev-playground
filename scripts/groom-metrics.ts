// Grooming metrics (docs/groom.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/groom-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir> (a quick check of the same decisions; the after numbers are fresh UI runs).
// The kind comes from the prompt (groom.ts groomOf). Per clip (20 ms samples of the played clip, sampleClip), with the
// hand's effector = the held prop's working point when the clip holds one (the toothbrush's bristles, the comb's teeth,
// the hairbrush's bristles), else the hand point that would touch (the palm; the fingertips for scratching):
//   on:    seconds the effector is engaged (within 6 cm of the teeth / 4 cm of the scalp / the palms within 6 cm of each
//          other or of the face)
//   err:   median contact error over the engaged frames (cm): teeth = the bristles to the dental arch (the palm when
//          there is no brush: it stops at the lips); scalp = |off the surface| of the teeth / fingertips (- the 1.2 cm
//          fingertip standoff); hands = |palm-to-palm - 3.2 cm|; face = |palm off the face - 2.6 cm| (the palm's half thickness and a little); hat = the palms to
//          the brim's grips of a hat on the head (the best frame)
//   p90:   the 90th percentile of the same
//   strokes / rate: teeth / scratch / hands = scrub cycles (the effector's high-passed motion, >= 4 mm peak to peak,
//          along its principal axis; hands: the right palm relative to the left); comb = front-to-back sweeps over
//          >= 50 deg of the scalp; face = separate hands-on-face episodes (splashes); rate per engaged second (Hz)
//   cover: teeth = the zones the bristles spend >= 0.3 s in (F front, L left, R right); comb = the scalp angle swept
//          (deg, +90 the hairline .. -90 the back) and the sides (T top, L, R); hands = the rub kinds (P palm to palm,
//          I interlaced, B the backs); face = the palms' height range on the face (cm); scratch = the head's mean tilt
//          (deg); hat = on the head at the end (put on) / in the hands (take off)
//   pen:   the deepest any hand box / forearm point goes into the head ellipsoid (cm; <= 0 clear) and the share of
//          frames > 0.5 cm in
//   prop:  the held prop(s)
//   tier1: the judge's hard checks (pass, else the failing names)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { GROOM_PROPS } from '../src/humanoid/props.js';
import { PALM_PT, TIPS_PT, groomOf, handInHead, handPoint, offHead, type GroomKind } from '../src/humanoid/groom.js';
import { HEAD_C } from '../src/humanoid/face.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface GroomMetrics { kind: string; durS: number; on: number; err: number; p90: number; strokes: number; rate: number; cover: string; pen: number; penShare: number; prop: string; tier1: string }

const DT = 20;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => Math.round(x * 100) / 100;
const toHead = (f: FkResult, w: Vector3) => w.clone().sub(f.pos.head).applyQuaternion(f.rot.head.clone().invert());
const toChest = (f: FkResult, w: Vector3) => w.clone().sub(f.pos.chest).applyQuaternion(f.rot.chest.clone().invert());

/** The dental arch (head frame): the bristles' line along the outer faces of the teeth. */
const ARCH = Array.from({ length: 21 }, (_, i) => { const a = (-60 + 6 * i) * (Math.PI / 180); return new Vector3(0.034 * Math.sin(a) / Math.sin(Math.PI / 3), 0.05, 0.062 + 0.028 * Math.cos(a * 1.5)); });
const archDist = (p: Vector3) => Math.min(...ARCH.map((a) => a.distanceTo(p)));

/** Scrub cycles of a sequence of points (one per engaged frame, with gaps): the high-passed motion along its principal axis. */
function cycles(pts: (Vector3 | undefined)[], win = 12): number {
  let n = 0;
  let sign = 0;
  let last: Vector3 | undefined;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!p) { sign = 0; last = undefined; continue; }
    const nb: Vector3[] = [];
    for (let j = Math.max(0, i - win); j <= Math.min(pts.length - 1, i + win); j++) if (pts[j]) nb.push(pts[j]!);
    if (nb.length < win) continue;
    const m = nb.reduce((a, q) => a.add(q), new Vector3()).multiplyScalar(1 / nb.length);
    // principal axis (power iteration on the covariance)
    let ax = new Vector3(1, 0.3, 0.2).normalize();
    for (let it = 0; it < 8; it++) {
      const acc = new Vector3();
      for (const q of nb) { const d = q.clone().sub(m); acc.addScaledVector(d, d.dot(ax)); }
      if (acc.lengthSq() < 1e-14) break;
      ax = acc.normalize();
    }
    const x = p.clone().sub(m).dot(ax);
    // (the axis' sign is arbitrary per window: use the velocity's sign along it, and count a reversal only after
    // >= 4 mm of travel since the last one)
    const q0 = pts[i - 1];
    if (!q0) continue;
    const v = p.clone().sub(q0).dot(ax);
    const s = Math.abs(v) < 0.0003 ? 0 : Math.sign(v);
    if (s !== 0 && s !== sign) {
      if (sign !== 0 && last && p.distanceTo(last) >= 0.004) { n++; last = p.clone(); }
      else if (!last) last = p.clone();
      sign = s;
    }
    void x;
  }
  // two velocity reversals per cycle
  return Math.round(n / 2);
}

export function groomMetrics(clip: HumanoidClip, decision?: SequenceDecision): GroomMetrics {
  const prompt = decision?.prompt ?? (clip as { prompt?: string }).prompt ?? '';
  const spec = groomOf(prompt);
  const kind: GroomKind | 'none' = spec?.kind ?? 'none';
  const held = ((clip as { held?: { object: string; kind: string; side: 'l' | 'r'; t0: number; t1: number }[] }).held ?? []).filter((h) => ['toothbrush', 'comb', 'hairbrush', 'hat'].includes(h.object));
  const tool = held.find((h) => h.object !== 'hat');
  const hat = held.find((h) => h.object === 'hat');
  const n = Math.floor(clip.durationMs / DT) + 1;
  const errs: number[] = [];
  const pts: (Vector3 | undefined)[] = [];
  let on = 0, pen = -Infinity, penN = 0;
  const zoneT: Record<string, number> = {};
  const angs: { t: number; a: number; b: number }[] = [];
  const faceY: number[] = [];
  const episodes: number[] = [];
  let inEp = false, epLen = 0;
  const tilts: number[] = [];
  let hatBest = Infinity;
  for (let i = 0; i < n; i++) {
    const t = i * DT;
    const s = sampleClip(clip, t);
    const f = fkFull(s.joints, s.root);
    const p0 = Math.max(handInHead(f, 'l'), handInHead(f, 'r'));
    pen = Math.max(pen, p0);
    if (p0 > 0.005) penN++;
    let engaged = false;
    if (kind === 'teeth') {
      // the brush's bristles, else the hand nearer the mouth (its palm)
      const sides: ('l' | 'r')[] = tool ? [tool.side] : ['l', 'r'];
      let best: { p: Vector3; d: number } | undefined;
      for (const sd of sides) {
        const p = toHead(f, handPoint(f, sd, tool ? GROOM_PROPS.toothbrush.effector : PALM_PT));
        const d = archDist(p);
        if (!best || d < best.d) best = { p, d };
      }
      if (best && best.d < 0.06) {
        engaged = true; errs.push(best.d * 100); pts.push(best.p);
        const z = best.p.x > 0.015 ? 'L' : best.p.x < -0.015 ? 'R' : 'F';
        zoneT[z] = (zoneT[z] ?? 0) + DT;
      } else pts.push(undefined);
    } else if (kind === 'comb' || kind === 'hairbrush' || kind === 'scratch') {
      const eff = tool ? (tool.object === 'comb' ? GROOM_PROPS.comb.effector : GROOM_PROPS.hairbrush.effector) : TIPS_PT;
      const sides: ('l' | 'r')[] = tool ? [tool.side] : ['l', 'r'];
      let best: { p: Vector3; d: number; w: Vector3 } | undefined;
      for (const sd of sides) {
        for (const e of tool ? [eff] : [TIPS_PT, PALM_PT]) {
          const w = handPoint(f, sd, e);
          const p = toHead(f, w);
          const stand = tool ? 0 : e === TIPS_PT ? 0.012 : 0.02;
          const d = Math.abs(offHead(f, w) - stand);
          if (p.y > HEAD_C[1] - 0.01 && (!best || d < best.d)) best = { p, d, w };
        }
      }
      if (best && best.d < 0.04) {
        engaged = true; errs.push(best.d * 100); pts.push(best.p);
        const c = best.p.clone().sub(new Vector3(...HEAD_C));
        angs.push({ t, a: (Math.atan2(c.z, c.y) * 180) / Math.PI, b: (Math.atan2(c.x, Math.hypot(c.y, c.z)) * 180) / Math.PI });
      } else pts.push(undefined);
      if (kind === 'scratch') {
        const up = new Vector3(0, 1, 0).applyQuaternion(f.rot.head), up2 = new Vector3(0, 1, 0).applyQuaternion(f.rot.chest);
        if (engaged) tilts.push((Math.acos(Math.max(-1, Math.min(1, up.dot(up2)))) * 180) / Math.PI);
      }
    } else if (kind === 'hands') {
      const pl = handPoint(f, 'l', PALM_PT), pr = handPoint(f, 'r', PALM_PT);
      const d = pl.distanceTo(pr);
      if (d < 0.06 && pl.y < f.pos.chest.y) {
        engaged = true; errs.push(Math.abs(d - 0.032) * 100); pts.push(toChest(f, pr).sub(toChest(f, pl)));
        const nl = new Vector3(-1, 0, 0).applyQuaternion(f.rot.l_wrist), nr = new Vector3(1, 0, 0).applyQuaternion(f.rot.r_wrist);
        const dd = nl.dot(nr);
        const z = dd < -0.6 ? (Math.abs(nl.y) > 0.6 ? 'P' : 'I') : dd > 0.6 ? 'B' : undefined;
        if (z) zoneT[z] = (zoneT[z] ?? 0) + DT;
      } else pts.push(undefined);
    } else if (kind === 'face') {
      const ds = (['l', 'r'] as const).map((sd) => { const w = handPoint(f, sd, PALM_PT); const p = toHead(f, w); return { d: offHead(f, w), p }; });
      const front = ds.every((x) => x.p.z > 0.03 && x.p.y < 0.17);
      if (front && ds.every((x) => Math.abs(x.d - 0.026) < 0.05)) {
        engaged = true;
        for (const x of ds) { errs.push(Math.abs(x.d - 0.026) * 100); faceY.push(x.p.y * 100); }
      }
    } else if (kind === 'hat_on' || kind === 'hat_off') {
      // the palms on the brim's grips of a hat on the head
      const grips = (['l', 'r'] as const).map((sd) => new Vector3(...GROOM_PROPS.hat.onHead).add(new Vector3((sd === 'l' ? 1 : -1) * GROOM_PROPS.hat.grip, 0.005, 0)).applyQuaternion(f.rot.head).add(f.pos.head));
      const d = Math.max(...(['l', 'r'] as const).map((sd, q) => handPoint(f, sd, PALM_PT).distanceTo(grips[q])));
      hatBest = Math.min(hatBest, d);
      if (d < 0.06) { engaged = true; errs.push(d * 100); }
    }
    if (engaged) on += DT;
    if (kind === 'face') {
      if (engaged) { epLen += DT; if (!inEp && epLen >= 140) { inEp = true; episodes.push(t); } } else { inEp = false; epLen = 0; }
    }
  }
  // strokes and coverage
  let strokes = 0, cover = '-';
  if (kind === 'teeth' || kind === 'scratch' || kind === 'hands') strokes = cycles(pts);
  if (kind === 'teeth') cover = ['F', 'L', 'R'].filter((z) => (zoneT[z] ?? 0) >= 300).join('+') || '-';
  if (kind === 'hands') cover = ['P', 'I', 'B'].filter((z) => (zoneT[z] ?? 0) >= 300).join('+') || '-';
  if (kind === 'comb' || kind === 'hairbrush') {
    // sweeps: runs of the scalp angle going back (decreasing) by >= 50 deg
    let run0: number | undefined, prev: { t: number; a: number } | undefined;
    for (const x of angs) {
      if (prev && x.t - prev.t <= 3 * DT && x.a <= prev.a + 1) { if (run0 === undefined) run0 = prev.a; }
      else { if (run0 !== undefined && prev && run0 - prev.a >= 50) strokes++; run0 = undefined; }
      prev = x;
    }
    if (run0 !== undefined && prev && run0 - prev.a >= 50) strokes++;
    const as = angs.map((x) => x.a);
    const sides = new Set<string>(angs.map((x) => (x.b > 25 ? 'L' : x.b < -25 ? 'R' : 'T')));
    cover = as.length ? `${Math.round(Math.max(...as))}..${Math.round(Math.min(...as))}${['T', 'L', 'R'].filter((z) => sides.has(z)).join('')}` : '-';
  }
  if (kind === 'face') { strokes = episodes.length; cover = faceY.length ? `${Math.round(Math.min(...faceY))}..${Math.round(Math.max(...faceY))}cm` : '-'; }
  if (kind === 'scratch') cover = tilts.length ? `tilt${Math.round(med(tilts))}` : '-';
  if (kind === 'hat_on' || kind === 'hat_off') {
    cover = !hat ? 'no hat' : hat.kind === 'hat_on' ? (hat.t1 >= 0 ? 'on head' : 'in hands') : 'in hands';
    if (!errs.length) errs.push(hatBest * 100);
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  return {
    kind, durS: r2(clip.durationMs / 1000), on: r2(on / 1000), err: r1(med(errs)), p90: r1(pct(errs, 0.9)), strokes,
    rate: on > 0 && (kind === 'teeth' || kind === 'scratch' || kind === 'hands') ? r1(strokes / (on / 1000)) : on > 0 && kind !== 'hat_on' && kind !== 'hat_off' ? r2(strokes / (on / 1000)) : 0,
    cover, pen: r1(pen * 100), penShare: r2(penN / n), prop: held.map((h) => h.object).join('+') || '-', tier1: fails.length ? fails.join('+') : 'pass',
  };
}

const isMain = process.argv[1]?.endsWith('groom-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a) => a.endsWith('.json') && a !== jsonOut);
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, GroomMetrics> = {};
  const cols: (keyof GroomMetrics)[] = ['kind', 'durS', 'on', 'err', 'p90', 'strokes', 'rate', 'cover', 'pen', 'penShare', 'prop', 'tier1'];
  console.log(['run'.padEnd(30), ...cols.map((c) => String(c).padStart(c === 'cover' ? 12 : 7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const decision = run.decision;
    let clip = run.clip;
    if (compile) { clip = compile(decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = groomMetrics(clip, decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.padEnd(30), ...cols.map((c) => String(m[c]).padStart(c === 'cover' ? 12 : 7))].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
