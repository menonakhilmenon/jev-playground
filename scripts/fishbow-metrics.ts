// Fishing and archery metrics (docs/fishbow.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/fishbow-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind and the hands come from fishbow.ts fishBowOf(prompt) (the rod / bow hand = spec.side, the
// other hand the crank / draw hand). Sampled pose, 10 ms. The props' points are props.ts ROD_HAND / BOW_HAND in the
// holding hand's terms; the before runs hold nothing, so the same points read as pose proxies (where the rod / bow
// would be in that hand):
//   fish:
//     grip:   the free hand on the rod (its grip point to the butt's axis, or its pinch to the crank knob, the nearer; cm, median / p90) over
//             the clip after the first second, outside the cast's strokes (back cast start - 300 ms to the landing)
//     back / fwd: the rod's angle at the back stop / the forward stop as a clock (12 = upright, 1 = 30 deg behind,
//             10 = 60 deg in front; the rod axis in the body's sagittal plane; the min / the max over the cast, or over
//             the whole clip without a staged cast)
//     flight: the lure's flight (m: the landing point's horizontal distance from the feet; clip.held rod line rows)
//     circles: crank turns (the free palm's angle round the reel's hub, in the reel's plane, unwrapped / 360)
//   archery:
//     draw:   draw length (cm, the AMO convention: the string's nock to the bow's pivot + 4.4 cm; median at full draw)
//     anchor: the string hand's hook to the chin's side anchor point (props.ts chinOf; cm, median at full draw)
//     elbow:  the angle between the draw forearm (hook to elbow) and the arrow line behind the hook (deg; 0 = in line)
//     elevC:  the draw elbow over the hook (cm: + = high)
//     arrows: arrows released (clip.held arrows with a release); hits = arrows whose flight ends in the target
//     full draw: each arrow's [draw end, release]; without staged arrows the frame of the widest hook-to-pivot spread
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { BOW_HAND, CHORE_HAND, chinOf, crankHub, crankKnob, fishBowRow, ROD_HAND, rodPt } from '../src/humanoid/props.js';
import { fishBowOf, type ClipFishBow } from '../src/humanoid/fishbow.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface FishBowMetrics {
  kind: string; durS: number; prop: string;
  grip: number; gripP90: number; back: number; fwd: number; flight: number; circles: number;
  draw: number; anchor: number; elbow: number; elevC: number; arrows: number; hits: number;
  tier1: string; smooth: string; smoothDetail: string;
}

const DT = 10;
const q = (a: number[], p: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const clock = (th: number) => { const c = 12 - th / 30; return r1(c > 12.5 ? c - 12 : c); };
type Held = { object: string; kind: string; side: 'l' | 'r'; fb?: { line?: number[][]; crank?: number[][]; rel?: number; path?: number[][]; draw?: number[][] } };

export function fishBowMetrics(clip: HumanoidClip, decision: SequenceDecision): FishBowMetrics | undefined {
  const spec = fishBowOf(decision.prompt, decision.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right'));
  if (!spec) return undefined;
  const held = ((clip as { held?: Held[] }).held ?? []).filter((h) => h.kind === 'fishbow');
  const fb = ((clip as { fishbow?: ClipFishBow[] }).fishbow ?? [])[0];
  // the rod hand / the bow hand, and the other (the crank / the draw hand)
  const s0 = fb?.side ?? spec.side;
  const s = spec.kind === 'archery' ? (s0 === 'l' ? 'r' : 'l') : s0, o = s === 'l' ? 'r' : 'l';
  const n = Math.floor(clip.durationMs / DT);
  const frames: { t: number; f: FkResult }[] = [];
  for (let i = 0; i <= n; i++) { const sm = sampleClip(clip, i * DT); frames.push({ t: i * DT, f: fkFull(sm.joints, sm.root) }); }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const out: FishBowMetrics = {
    kind: spec.kind, durS: Math.round(clip.durationMs / 100) / 10, prop: held.length ? 'yes' : 'no',
    grip: NaN, gripP90: NaN, back: NaN, fwd: NaN, flight: NaN, circles: NaN, draw: NaN, anchor: NaN, elbow: NaN, elevC: NaN, arrows: 0, hits: 0,
    tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '',
  };
  if (spec.kind === 'fish') {
    const rod = held.find((h) => h.object === 'rod');
    const cast = fb?.cast;
    // the rod's angle from upright in the sagittal plane (+ = toward the front)
    const theta = (f: FkResult) => {
      const a = handPoint(f, s, rodPt(1)).sub(handPoint(f, s, rodPt(0))).normalize();
      const fw = new Vector3(0, 0, 1).applyQuaternion(f.rot.hips).setY(0).normalize();
      return (Math.atan2(a.dot(fw), a.y) * 180) / Math.PI;
    };
    const win = cast ? frames.filter((r) => r.t >= cast.back[0] - 100 && r.t <= cast.fwd[1] + 300) : frames;
    const th = win.map((r) => theta(r.f));
    out.back = clock(Math.min(...th));
    // the forward stop: the stroke's end (the max forward angle over the stroke and the follow)
    out.fwd = clock(cast ? Math.max(...frames.filter((r) => r.t >= cast.fwd[0] && r.t <= cast.fwd[1] + 200).map((r) => theta(r.f))) : Math.max(...th));
    const away = (t: number) => !cast || t < cast.back[0] - 300 || t > cast.land;
    const g: number[] = [];
    for (const { t, f } of frames) {
      if (t < 1000 || !away(t)) continue;
      const p = handPoint(f, o, ROD_HAND.grip), pk = handPoint(f, o, CHORE_HAND.pinch);
      const b0 = handPoint(f, s, rodPt(-ROD_HAND.butt)), b1 = handPoint(f, s, rodPt(0));
      const ab = b1.clone().sub(b0), u = Math.max(0, Math.min(1, p.clone().sub(b0).dot(ab) / ab.lengthSq()));
      const dButt = p.distanceTo(b0.clone().addScaledVector(ab, u));
      const phi = fishBowRow(rod?.fb?.crank, t)?.[1] ?? 0;
      const dKnob = pk.distanceTo(handPoint(f, s, crankKnob(phi)));
      g.push(Math.min(dButt, dKnob) * 100);
    }
    out.grip = r1(q(g, 0.5));
    out.gripP90 = r1(q(g, 0.9));
    if (cast && rod?.fb?.line) {
      const L = fishBowRow(rod.fb.line, cast.land + 50)!;
      const at = frames[Math.min(frames.length - 1, Math.round(cast.land / DT))].f;
      const feet = at.pos.l_ankle.clone().add(at.pos.r_ankle).multiplyScalar(0.5);
      out.flight = r1(Math.hypot(L[1] - feet.x, L[3] - feet.z));
    }
    // crank turns: the free palm round the hub, in the reel's plane (w, u of the rod hand)
    let ang = 0, prev: number | undefined;
    for (const { f } of frames) {
      const hub = handPoint(f, s, crankHub());
      const W = handPoint(f, s, crankKnob(0)).sub(hub).normalize(), U = handPoint(f, s, crankKnob(90)).sub(hub).normalize();
      const p = handPoint(f, o, PALM_PT).sub(hub);
      if (p.length() > 0.14) { prev = undefined; continue; }
      const a = Math.atan2(p.dot(U), p.dot(W));
      if (prev !== undefined) { let d = a - prev; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; ang += d; }
      prev = a;
    }
    out.circles = r1(Math.abs(ang) / (2 * Math.PI));
    return out;
  }
  // archery: s = the bow hand, o = the draw hand
  const arrows = held.filter((h) => h.object === 'arrow' && h.fb?.rel !== undefined);
  out.arrows = arrows.length;
  const tgtX = ((clip as { seats?: { kind: string; x: number }[] }).seats ?? []).find((z) => z.kind === 'archery_target')?.x;
  if (tgtX !== undefined) out.hits = arrows.filter((a) => { const p = a.fb!.path!; const e = p[p.length - 1]; return Math.abs(Math.abs(e[1]) - Math.abs(tgtX)) < 0.6; }).length;
  const full: { f: FkResult }[] = [];
  if (fb?.arrows?.length) {
    for (const a of fb.arrows) for (const r of frames) if (r.t >= a.draw[1] + 50 && r.t <= a.rel - 20) full.push(r);
  } else {
    let best = frames[0], bd = -1;
    for (const r of frames) { const d = handPoint(r.f, o, BOW_HAND.hook).distanceTo(handPoint(r.f, s, BOW_HAND.grip)); if (d > bd) { bd = d; best = r; } }
    full.push(best);
  }
  const dl: number[] = [], an: number[] = [], el: number[] = [], ev: number[] = [];
  for (const { f } of full) {
    const N = handPoint(f, o, BOW_HAND.hook), piv = handPoint(f, s, BOW_HAND.grip);
    dl.push((N.distanceTo(piv) + 0.044) * 100);
    an.push(N.distanceTo(chinOf(f, o)) * 100);
    const back = N.clone().sub(handPoint(f, s, BOW_HAND.grip)).normalize();
    const e = f.pos[`${o}_elbow`];
    el.push((Math.acos(Math.max(-1, Math.min(1, e.clone().sub(N).normalize().dot(back)))) * 180) / Math.PI);
    ev.push((e.y - N.y) * 100);
  }
  out.draw = r1(q(dl, 0.5));
  out.anchor = r1(q(an, 0.5));
  out.elbow = r1(q(el, 0.5));
  out.elevC = r1(q(ev, 0.5));
  return out;
}

const isMain = process.argv[1]?.endsWith('fishbow-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: (FishBowMetrics & { file: string })[] = [];
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${file.split('/').pop()}`, JSON.stringify({ ...run, clip }));
    }
    const m = fishBowMetrics(clip, run.decision);
    if (!m) { console.log(file, '- not a fishing / archery prompt'); continue; }
    rows.push({ file: file.split('/').pop()!, ...m });
    const { smoothDetail, ...show } = m;
    console.log(file.split('/').pop(), JSON.stringify(show), smoothDetail ? `\n   ${smoothDetail}` : '');
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
