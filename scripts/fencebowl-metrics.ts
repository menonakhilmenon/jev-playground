// Fencing / bowling / rope-climb metrics (docs/fencebowl.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/fencebowl-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from fencebowl.ts fwOf(prompt), the sword / ball hand its side (default right). Sampled
// pose, 10 ms; measured on the posed body (so a before run, with no staging, is measured the same way) and the clip's
// props (a before run has no foil / ball / rope: those read '-'):
//   fence:
//     stance:  the ankles' distance (m, median over the frames with them >= 0.4 m apart: the fencing stance)
//     backArm: the back (non-sword) hand's height over its shoulder (cm, median over those frames; en garde: + ~25-35)
//     lunge:   the widest stance minus the stance (m: how far the front foot went out); kneeF: the front knee's angle there (deg)
//     recover: after the widest frame the stance comes back within 12 cm of the stance (ms after it, else -)
//     cross:   frames where the back ankle is ahead of the front one along the line (the feet crossed; count)
//     foil:    a foil in the hand (yes / no)
//   bowl:
//     steps:   foot moves forward (an ankle travelling >= 0.25 m down the lane between rests) before the release / the lowest forward hand
//     slide:   the last step's foot travel while its sole stays on the floor (m)
//     backswing: the ball hand's top behind the body over its shoulder (cm; ~0 = shoulder height)
//     release: the ball's centre height at the release (m; a before run: the ball hand's palm at its lowest ahead of the pelvis)
//     ball:    a ball in the hand (yes / no); strike: the pins hit (yes / no)
//   rope:
//     climb:   the feet's highest common height off the floor (m: the lower ankle's max)
//     hand:    the gripping hands' fist centre to the rope's axis while they hold (cm, median / max)
//     cycles:  the climb's stand-ups (count)
//     rope:    a rope prop (yes / no)
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / fail)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { fwOf } from '../src/humanoid/fencebowl.js';
import { ballAt } from '../src/humanoid/props.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface FwMetrics {
  kind: string; durS: number;
  stance: number; backArm: number; lunge: number; kneeF: number; recover: number; cross: number; foil: string;
  steps: number; slide: number; backswing: number; release: number; ball: string; strike: string;
  climb: number; handMed: number; handMax: number; cycles: number; rope: string;
  tier1: string; smooth: string; smoothDetail: string;
}

const DT = 10;
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const deg = (r: number) => (r * 180) / Math.PI;
const kneeAng = (f: FkResult, s: 'l' | 'r') => deg(f.pos[`${s}_hip`].clone().sub(f.pos[`${s}_knee`]).angleTo(f.pos[`${s}_ankle`].clone().sub(f.pos[`${s}_knee`])));
const hd = (a: Vector3, b: Vector3) => Math.hypot(a.x - b.x, a.z - b.z);
type Win = { kind: string; t0: number; t1: number; hang?: [number, number]; cycles?: [number, number][]; release?: number; strike?: number; lunges?: number[][] };
type Held = { object: string; side: 'l' | 'r'; t1: number; ball?: { r: number; path: number[][] } };
type Seat = { kind: string; x: number; z: number };

export function fwMetrics(clip: HumanoidClip, decision: SequenceDecision): FwMetrics | undefined {
  const spec = fwOf(decision.prompt);
  if (!spec) return undefined;
  const s = spec.side, o: 'l' | 'r' = s === 'l' ? 'r' : 'l';
  const n = Math.floor(clip.durationMs / DT);
  const fr: { t: number; f: FkResult }[] = [];
  for (let i = 0; i <= n; i++) { const sm = sampleClip(clip, i * DT); fr.push({ t: i * DT, f: fkFull(sm.joints, sm.root) }); }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const out: FwMetrics = {
    kind: spec.kind, durS: Math.round(clip.durationMs / 100) / 10,
    stance: NaN, backArm: NaN, lunge: NaN, kneeF: NaN, recover: NaN, cross: NaN, foil: '-',
    steps: NaN, slide: NaN, backswing: NaN, release: NaN, ball: '-', strike: '-',
    climb: NaN, handMed: NaN, handMax: NaN, cycles: NaN, rope: '-',
    tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '',
  };
  const win = ((clip as { fencebowl?: Win[] }).fencebowl ?? [])[0];
  const held = ((clip as { held?: Held[] }).held ?? []) as Held[];
  const seats = ((clip as { seats?: Seat[] }).seats ?? []) as Seat[];
  // the heading: the start's pelvis forward
  const f0 = fr[0].f;
  const fwd = new Vector3(0, 0, 1).applyQuaternion(f0.rot.hips).setY(0).normalize();
  const along = (p: Vector3) => p.x * fwd.x + p.z * fwd.z;
  const ankD = (f: FkResult) => hd(f.pos.l_ankle, f.pos.r_ankle);
  if (spec.kind === 'fence') {
    out.foil = held.some((h) => h.object === 'foil') ? 'yes' : 'no';
    const wide = fr.filter((x) => ankD(x.f) >= 0.4);
    if (!wide.length) return out;
    const ds = wide.map((x) => ankD(x.f));
    out.stance = r2(med(ds));
    out.backArm = r1(med(wide.map((x) => (x.f.pos[`${o}_wrist`].y - x.f.pos[`${o}_shoulder`].y) * 100)));
    let iMax = 0;
    fr.forEach((x, i) => { if (ankD(x.f) > ankD(fr[iMax].f)) iMax = i; });
    out.lunge = r2(ankD(fr[iMax].f) - out.stance);
    out.kneeF = r1(kneeAng(fr[iMax].f, s));
    const back = fr.slice(iMax).find((x) => Math.abs(ankD(x.f) - out.stance) < 0.12);
    out.recover = back ? back.t - fr[iMax].t : NaN;
    out.cross = fr.filter((x) => along(x.f.pos[`${o}_ankle`]) > along(x.f.pos[`${s}_ankle`]) + 0.02 && ankD(x.f) > 0.15).length;
    return out;
  }
  if (spec.kind === 'bowl') {
    const ball = held.find((h) => h.object === 'ball' && h.ball);
    out.ball = ball ? 'yes' : 'no';
    out.strike = win?.strike !== undefined ? 'yes' : ball ? 'no' : '-';
    // the release: the clip's event, else the ball hand's lowest palm ahead of the pelvis
    const palm = (f: FkResult) => handPoint(f, s, [0, 0.06, 0.005]);
    let tRel = win?.release;
    if (tRel === undefined) {
      let best = Infinity;
      for (const x of fr) { const p = palm(x.f); if (along(p) - along(x.f.pos.hips) > 0.2 && p.y < best) { best = p.y; tRel = x.t; } }
      out.release = r2(best);
    } else out.release = r2(ballAt(ball!.ball!, tRel).y);
    const tEnd = tRel ?? clip.durationMs;
    // the steps: ankle moves of >= 0.25 m down the lane between rests (speed < 0.3 m/s for 80 ms) before the release
    let steps = 0;
    for (const a of ['l_ankle', 'r_ankle'] as const) {
      // (a rest is >= 80 ms still: the slide straight off step 4's plant is the same step)
      let restP: Vector3 | undefined = fr[0].f.pos[a].clone(), moved = 0, still = 0;
      for (let i = 1; i < fr.length && fr[i].t <= tEnd + 100; i++) {
        const v = hd(fr[i].f.pos[a], fr[i - 1].f.pos[a]) / (DT / 1000);
        still = v < 0.3 ? still + DT : 0;
        if (still >= 80) { if (restP && moved >= 0.25) steps++; restP = fr[i].f.pos[a].clone(); moved = 0; } else if (restP) moved = Math.max(moved, along(fr[i].f.pos[a]) - along(restP));
      }
      if (restP && moved >= 0.25) steps++;
    }
    out.steps = steps;
    // the slide: the front-most foot at the release, its travel while on the floor (ankle under 11 cm) just before
    const fe = fr.find((x) => x.t >= tEnd)?.f ?? fr[fr.length - 1].f;
    const sl = along(fe.pos.l_ankle) > along(fe.pos.r_ankle) ? 'l_ankle' : 'r_ankle';
    let i1 = fr.findIndex((x) => x.t >= tEnd);
    if (i1 < 0) i1 = fr.length - 1;
    let i0 = i1;
    while (i0 > 0 && fr[i0 - 1].f.pos[sl].y < 0.11) i0--;
    out.slide = r2(hd(fr[i1].f.pos[sl], fr[i0].f.pos[sl]));
    // the backswing: the ball hand behind its shoulder, its top over the shoulder
    let top = -Infinity;
    for (const x of fr) { if (x.t > tEnd) break; const w = x.f.pos[`${s}_wrist`], sh = x.f.pos[`${s}_shoulder`]; if (along(w) < along(sh) - 0.1) top = Math.max(top, w.y - sh.y); }
    out.backswing = Number.isFinite(top) ? r1(top * 100) : NaN;
    return out;
  }
  // rope
  const rope = seats.find((x) => x.kind === 'rope');
  out.rope = rope ? 'yes' : 'no';
  out.climb = r2(Math.max(...fr.map((x) => Math.min(x.f.pos.l_ankle.y, x.f.pos.r_ankle.y) - 0.08)));
  out.cycles = win?.cycles?.length ?? 0;
  if (rope && win?.hang) {
    const ds: number[] = [];
    for (const x of fr) {
      if (x.t < win.hang[0] + 400 || x.t > win.hang[1]) continue;
      for (const sd of ['l', 'r'] as const) {
        const p = handPoint(x.f, sd, [0.022, 0.068, 0]);
        const d = Math.hypot(p.x - rope.x, p.z - rope.z);
        // (a hand reaching to its next grip is off the rope: only the hands within 6 cm count as holding)
        if (d < 0.06) ds.push(d * 100);
      }
    }
    out.handMed = r1(med(ds));
    out.handMax = r1(Math.max(...ds));
  }
  return out;
}

if (process.argv[1]?.endsWith('fencebowl-metrics.ts')) {
  const args = process.argv.slice(2);
  const outDir = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  const compileWithEdits = outDir ? (await import('../src/humanoid/critic/edits.js')).compileWithEdits : undefined;
  if (outDir) mkdirSync(outDir, { recursive: true });
  const rows: Record<string, FwMetrics | undefined> = {};
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (outDir && compileWithEdits) {
      clip = compileWithEdits(run.decision);
      writeFileSync(`${outDir}/${f.split('/').pop()}`, JSON.stringify({ decision: run.decision, clip }));
    }
    const m = fwMetrics(clip, run.decision);
    rows[f] = m;
    const name = f.split('/').pop()!.replace(/\.json$/, '');
    if (!m) { console.log(`${name}: -`); continue; }
    const common = `dur ${m.durS}s tier1 ${m.tier1} smooth ${m.smooth}${m.smoothDetail ? ` (${m.smoothDetail.slice(0, 160)})` : ''}`;
    if (m.kind === 'fence') console.log(`${name}: stance ${m.stance} backArm ${m.backArm}cm lunge ${m.lunge} kneeF ${m.kneeF} recover ${m.recover}ms cross ${m.cross} foil ${m.foil} | ${common}`);
    else if (m.kind === 'bowl') console.log(`${name}: steps ${m.steps} slide ${m.slide} backswing ${m.backswing}cm release ${m.release}m ball ${m.ball} strike ${m.strike} | ${common}`);
    else console.log(`${name}: climb ${m.climb}m hand ${m.handMed}/${m.handMax}cm cycles ${m.cycles} rope ${m.rope} | ${common}`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
