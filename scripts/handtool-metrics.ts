// One-handed tool metrics (docs/handtool.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/handtool-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind (vacuum / hammer) and the tool hand come from handtool.ts handToolOf(prompt). Sampled pose,
// 10 ms. The tool point is the vacuum's nozzle contact / the hammer's face (props.ts HANDTOOL_HAND) when the clip holds
// the tool (clip.held kind 'handtool'), else the tool hand's palm centre (the before runs hold nothing):
//   vacuum:
//     floor:  the tool point's height over the floor while held (cm, median; max = the worst frame)
//     strokes / len: push strokes (the tool point's travel over the floor along the current heading rising >= 15 cm,
//             with hysteresis) and their median length (cm)
//     travel: the feet's (the ankles' midpoint's) path over the floor (m, 100 ms steps: the steps, not the lunges); net
//             its start-to-end distance; turn the heading's
//             total turn (deg)
//   hammer:
//     strikes: contacts (the tool point coming down at >= 1 m/s and stopping / reversing)
//     miss:   the face to the nail head's top at the contacts (cm, median / max; the nail from clip.seats workbench;
//             a staged run's contacts are clip.handtool strikes, else the detected ones)
//     speed:  the tool point's speed into each contact (m/s, the median of the 30 ms before the contact; max)
//     depth:  how far the nail is driven (cm: its exposed length at the start minus at the end); sinks = the strikes
//             after which the nail is lower
//   tier1:  the judge's hard checks (pass, else the failing names); smooth: the smoothness check (pass / its offender count)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { HANDTOOL_HAND, handToolPoint, nailHeadAt, type SeatLike } from '../src/humanoid/props.js';
import { handToolOf } from '../src/humanoid/handtool.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface HandToolMetrics { kind: string; durS: number; tool: string; floor: number; floorMax: number; strokes: number; len: number; travel: number; net: number; turn: number; strikes: number; miss: number; missMax: number; speed: number; speedMax: number; depth: number; sinks: number; tier1: string; smooth: string; smoothDetail: string }

const DT = 10;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);

/** Rises of a signal by >= h (hysteresis): their sizes. */
function rises(xs: number[], h: number): number[] {
  const out: number[] = [];
  let lo = xs[0] ?? 0, hi = lo, dir = 0;
  for (const x of xs) {
    if (dir >= 0) { if (x > hi) hi = x; if (hi - x >= h) { if (dir > 0 || hi - lo >= h) out.push(hi - lo); dir = -1; lo = x; } }
    if (dir <= 0) { if (x < lo) lo = x; if (x - lo >= h) { dir = 1; hi = x; } }
  }
  if (dir > 0 && hi - lo >= h) out.push(hi - lo);
  return out;
}

export function handToolMetrics(clip: HumanoidClip, decision: SequenceDecision): HandToolMetrics | undefined {
  const spec = handToolOf(decision.prompt, decision.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right'));
  if (!spec) return undefined;
  const held = ((clip as { held?: { object: string; kind: string; side: 'l' | 'r'; t0: number; t1: number }[] }).held ?? []).find((h) => h.kind === 'handtool');
  const s = held?.side ?? spec.side;
  const e = spec.kind === 'vacuum' ? HANDTOOL_HAND.vacuum.nozzle : HANDTOOL_HAND.hammer.face;
  const pt = (f: FkResult) => (held ? handToolPoint(f, s, e) : handPoint(f, s, PALM_PT));
  const n = Math.floor(clip.durationMs / DT);
  const rows: { t: number; p: Vector3; hip: Vector3; fw: Vector3; feet: Vector3 }[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i * DT;
    const sm = sampleClip(clip, t);
    const f = fkFull(sm.joints, sm.root);
    const fw = new Vector3(0, 0, 1).applyQuaternion(f.rot.hips).setY(0).normalize();
    rows.push({ t, p: pt(f).clone(), hip: f.pos.hips.clone(), fw, feet: f.pos.l_ankle.clone().add(f.pos.r_ankle).multiplyScalar(0.5) });
  }
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  const res = runHumanoidChecks(clip, trace, decision);
  const fails = res.filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => r.name);
  const sm = res.find((r) => r.name === 'smoothness');
  const base = { kind: spec.kind, durS: Math.round(clip.durationMs / 100) / 10, tool: held ? 'yes' : 'no', tier1: fails.length ? fails.join('+') : 'pass', smooth: !sm ? '-' : sm.pass ? 'pass' : 'fail', smoothDetail: sm && !sm.pass ? sm.detail.slice(0, 300) : '' };
  const blank = { floor: NaN, floorMax: NaN, strokes: NaN, len: NaN, travel: NaN, net: NaN, turn: NaN, strikes: NaN, miss: NaN, missMax: NaN, speed: NaN, speedMax: NaN, depth: NaN, sinks: NaN };
  if (spec.kind === 'vacuum') {
    const on = rows.filter((r) => !held || (r.t >= held.t0 && (held.t1 < 0 || r.t <= held.t1)));
    const hts = on.map((r) => Math.abs(r.p.y));
    // (the nozzle's own travel over the floor along the heading: a push's length on the floor, the lunge in it)
    const reach = on.map((r) => r.p.clone().setY(0).dot(r.fw));
    const st = rises(reach, 0.15);
    let travel = 0, turn = 0;
    for (let i = 10; i < rows.length; i += 10) {
      travel += Math.hypot(rows[i].feet.x - rows[i - 10].feet.x, rows[i].feet.z - rows[i - 10].feet.z);
      const a = Math.atan2(rows[i].fw.x, rows[i].fw.z), b = Math.atan2(rows[i - 10].fw.x, rows[i - 10].fw.z);
      let d = Math.abs(a - b); if (d > Math.PI) d = 2 * Math.PI - d; turn += (d * 180) / Math.PI;
    }
    const a = rows[0].feet, z = rows[rows.length - 1].feet;
    return { ...base, ...blank, floor: r1(med(hts) * 100), floorMax: r1(Math.max(...hts) * 100), strokes: st.length, len: r1(med(st) * 100), travel: r2(travel), net: r2(Math.hypot(z.x - a.x, z.z - a.z)), turn: Math.round(turn) };
  }
  // hammer: contacts = the tool point coming down fast, then stopping / reversing
  const vy = rows.map((r, i) => (i ? (r.p.y - rows[i - 1].p.y) / (DT / 1000) : 0));
  const sp = rows.map((r, i) => (i ? r.p.distanceTo(rows[i - 1].p) / (DT / 1000) : 0));
  const contacts: number[] = [];
  for (let i = 3; i < rows.length - 1; i++) {
    const before = Math.min(vy[i - 1], vy[i - 2]);
    if (before <= -1.0 && vy[i + 1] > -0.3 && vy[i] < vy[i + 1] && (!contacts.length || i - contacts[contacts.length - 1] > 15)) contacts.push(i);
  }
  const bench = ((clip as { seats?: SeatLike[] }).seats ?? []).find((x) => x.kind === 'workbench' && x.nail);
  // (a staged run's own contact times when it has them: the face at the nail's head just before it sinks)
  const stagedT = (clip as { handtool?: { strikes?: { t: number }[] }[] }).handtool?.[0]?.strikes?.map((x) => x.t);
  const staged = stagedT?.map((t) => Math.round(t / DT));
  const at = staged?.length ? staged : contacts;
  const faceAt = (t: number) => { const q = sampleClip(clip, t); return pt(fkFull(q.joints, q.root)); };
  const misses = bench ? (staged?.length ? stagedT!.map((t) => faceAt(t).distanceTo(nailHeadAt(bench, t - 1))) : contacts.map((i) => rows[i].p.distanceTo(nailHeadAt(bench, rows[i].t - 1)))) : [];
  const speeds = at.filter((i) => i >= 3).map((i) => Math.max(sp[i], sp[i - 1], sp[i - 2]));
  let depth = NaN, sinks = NaN;
  if (bench) {
    const path = bench.nail!.path;
    depth = (path[0][1] - path[path.length - 1][1]) * 100;
    sinks = 0;
    for (let i = 1; i < path.length; i++) if (path[i][1] < path[i - 1][1] - 1e-4) sinks++;
  }
  return { ...base, ...blank, strikes: contacts.length, miss: r1(med(misses) * 100), missMax: r1(misses.length ? Math.max(...misses) * 100 : NaN), speed: r1(med(speeds)), speedMax: r1(speeds.length ? Math.max(...speeds) : NaN), depth: r1(depth), sinks };
}

const isMain = process.argv[1]?.endsWith('handtool-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, HandToolMetrics | undefined> = {};
  const cols: (keyof HandToolMetrics)[] = ['kind', 'durS', 'tool', 'floor', 'floorMax', 'strokes', 'len', 'travel', 'net', 'turn', 'strikes', 'miss', 'missMax', 'speed', 'speedMax', 'depth', 'sinks', 'tier1', 'smooth'];
  console.log(['run'.padEnd(30), ...cols.map((c) => String(c).padStart(7))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = handToolMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.slice(0, 30).padEnd(30), ...(m ? cols.map((c) => { const v = m[c]; return String(typeof v === 'number' && Number.isNaN(v) ? '-' : v).padStart(7); }) : ['(not a handtool prompt)'])].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
