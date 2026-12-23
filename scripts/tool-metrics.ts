// Tool work metrics (docs/tool.md): the hands on the implied tool, its head on the floor / wall, the stroke count and
// rate, the trunk, the dig's stomp / squat / twist, the rower's seat.
//   npx tsx scripts/tool-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and write
// { decision, clip } to <outDir>. 10 ms samples over the working window (from 15% of the clip / 0.9 s to 0.7 s before
// its end), in the clip's start frame (x left, z ahead of the start). The implied tool is measured from the hands
// alone, so a clip without the prop is measured the same way: a shaft tool is the line through both palms' grips
// (props.ts gripAxisOf), its head `top` below the top hand's grip (props.ts TOOL); an oar runs from the palm through
// its oarlock (the boat's, or where a rowboat's would be under this pelvis).
//   grip    | |top grip - lower grip| - their spacing on the shaft | (cm, median; rowing: | |handle - oarlock| - inboard |)
//   wrap    the palms' normals off square to the shaft (deg, median: a hand on a shaft faces it)
//   head    the implied head's distance from its surface (cm, median over the contact phases: the floor; the roller:
//           the wall plane 0.6 m ahead; the shovel: the ground, the tip may be in it; rowing: the blade from the water)
//   on      share of the window the head is within 5 cm of its surface (the shovel: or in the ground; rowing: share of
//           the drive with both grips within 5 cm and the blades 0-15 cm under the water)
//   n/rate  strokes (direction reversals of the hands' midpoint along the work's axis with hysteresis: broom / mop x,
//           rake: the implied head's z, rowing z, roller y, shovel y) and strokes / s
//   trunk   the trunk's forward pitch (deg, median: hips -> neck from vertical)
//   squat   the pelvis' travel (cm, p95 - p5); twist: the chest's yaw range (deg, p95 - p5); stomp: the right foot up
//           (> 12 cm) while the left is on the floor (episodes); seat: share with the pelvis < 0.6 m; prop: held + seats
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { TOP_HAND, palmNormalOf, toolOf } from '../src/humanoid/tool.js';
import { BOAT, TOOL, gripAxisOf, oarlockOf } from '../src/humanoid/props.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface ToolMetrics { kind: string; grip: number; wrap: number; head: number; on: number; n: number; rate: number; trunk: number; squat: number; twist: number; stomp: number; seat: number; prop: string; dur: number }
const DT = 10;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
/** Oscillation count: direction reversals of x with a hysteresis of h (each down-going reversal = one stroke). */
function reversals(x: number[], h: number): number {
  let n = 0, dir = 0, ext = x[0] ?? 0;
  for (const v of x) {
    if (dir >= 0) { if (v > ext) ext = v; else if (ext - v > h) { if (dir > 0) n++; dir = -1; ext = v; } }
    else { if (v < ext) ext = v; else if (v - ext > h) { dir = 1; ext = v; } }
  }
  return n;
}

export function toolMetrics(clip: HumanoidClip, prompt: string): ToolMetrics {
  const kind = toolOf(prompt)?.kind ?? 'broom';
  const t0 = Math.max(900, 0.15 * clip.durationMs), t1 = clip.durationMs - 700;
  const s0 = sampleClip(clip, 0);
  const yaw0 = ((s0.root.yaw ?? 0) * Math.PI) / 180, ox = s0.root.x, oz = s0.root.z;
  /** World -> the clip's start frame. */
  const loc = (p: Vector3) => { const x = p.x - ox, z = p.z - oz; return new Vector3(x * Math.cos(yaw0) - z * Math.sin(yaw0), p.y, x * Math.sin(yaw0) + z * Math.cos(yaw0)); };
  const seats = (clip as HumanoidClip & { seats?: { kind: string; x: number; z: number; yaw: number; h: number }[] }).seats ?? [];
  const held = (clip as HumanoidClip & { held?: { object: string }[] }).held ?? [];
  const wall = seats.find((s) => s.kind === 'wall');
  const wallZ = wall ? loc(new Vector3(wall.x, 0, wall.z)).z : 0.6;
  const grip: number[] = [], wrap: number[] = [], head: number[] = [], on: boolean[] = [], axis: number[] = [], trunk: number[] = [], hipsY: number[] = [], twist: number[] = [];
  let stomp = 0, up = false;
  const fs: FkResult[] = [];
  for (let t = t0; t <= t1; t += DT) { const s = sampleClip(clip, t); fs.push(fkFull(s.joints, s.root)); }
  for (const f of fs) {
    const hip = f.pos.hips, neck = f.pos.neck;
    const fwd = new Vector3(0, 0, 1).applyQuaternion(f.rot.hips).setY(0).normalize();
    const d = neck.clone().sub(hip);
    trunk.push((Math.atan2(d.dot(fwd), d.y) * 180) / Math.PI);
    hipsY.push(hip.y);
    const cf = new Vector3(0, 0, 1).applyQuaternion(f.rot.chest);
    const lc = loc(cf.clone().add(new Vector3(ox, 0, oz))).sub(loc(new Vector3(ox, 0, oz)));
    twist.push((Math.atan2(lc.x, lc.z) * 180) / Math.PI);
    const la = gripAxisOf(f, 'l'), ra = gripAxisOf(f, 'r');
    const mid = loc(la.clone().add(ra).multiplyScalar(0.5));
    if (kind === 'oars') {
      // (the drive: the hands coming in toward the body; the blade's centre in the water, 0-15 cm under)
      const drive = axis.length > 0 && mid.z < axis[axis.length - 1] - 0.0005;
      let ok = true;
      for (const s of ['l', 'r'] as const) {
        const a = gripAxisOf(f, s), lock = oarlockOf(f, s);
        const g = Math.abs(a.distanceTo(lock) - BOAT.inboard) * 100;
        grip.push(g);
        const z = lock.clone().sub(a).normalize();
        wrap.push((Math.asin(Math.min(1, Math.abs(palmNormalOf(f, s).dot(z)))) * 180) / Math.PI);
        const blade = a.clone().addScaledVector(z, BOAT.oar - 0.27);
        if (drive) head.push(Math.abs(blade.y) * 100);
        ok &&= g < 5 && blade.y < 0.02 && blade.y > -0.15;
      }
      if (drive) on.push(ok);
      axis.push(mid.z);
    } else {
      const T = TOOL[kind];
      const top = TOP_HAND[kind];
      const a = top === 'l' ? la : ra, b = top === 'l' ? ra : la;
      grip.push(Math.abs(a.distanceTo(b) - (T.top - T.low)) * 100);
      const z = a.clone().sub(b).normalize();
      for (const s of ['l', 'r'] as const) wrap.push((Math.asin(Math.min(1, Math.abs(palmNormalOf(f, s).dot(z)))) * 180) / Math.PI);
      const h = loc(a.clone().addScaledVector(z, -T.top));
      const dist = kind === 'roller' ? Math.abs(h.z - (wallZ - TOOL.roller.r)) : kind === 'shovel' ? Math.max(0, h.y) : Math.abs(h.y);
      head.push(dist * 100);
      on.push(dist < 0.05);
      axis.push(kind === 'broom' || kind === 'mop' ? mid.x : kind === 'rake' ? h.z : mid.y);
      // the stomp: the right foot up on the blade while the left stands
      const ry = f.pos.r_ankle.y - 0.08, ly = f.pos.l_ankle.y - 0.08;
      if (!up && ry > 0.12 && ly < 0.03) { up = true; stomp++; }
      if (up && ry < 0.05) up = false;
    }
  }
  const dur = (fs.length * DT) / 1000;
  const hy = kind === 'roller' ? 0.25 : kind === 'shovel' ? 0.12 : kind === 'oars' ? 0.12 : kind === 'rake' ? 0.15 : 0.1;
  const n = reversals(axis, hy) * (kind === 'mop' || kind === 'roller' ? 2 : 1);
  return {
    kind, grip: med(grip), wrap: med(wrap), head: med(head), on: on.filter(Boolean).length / Math.max(1, on.length), n, rate: n / dur,
    trunk: med(trunk), squat: (pct(hipsY, 0.95) - pct(hipsY, 0.05)) * 100, twist: pct(twist, 0.95) - pct(twist, 0.05), stomp,
    seat: hipsY.filter((y) => y < 0.6).length / Math.max(1, hipsY.length),
    prop: [...held.map((h) => h.object), ...seats.map((s) => s.kind)].filter((x, i, arr) => arr.indexOf(x) === i).join('+') || '-',
    dur: clip.durationMs,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: (ToolMetrics & { file: string })[] = [];
  const f0 = (x: number) => (Number.isFinite(x) ? x.toFixed(0) : '-');
  const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '-');
  const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '-');
  console.log('file'.padEnd(30), 'kind     grip  wrap  head    on   n  rate trunk squat twist stmp seat   dur  prop');
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8'));
    let clip: HumanoidClip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = toolMetrics(clip, run.decision.prompt);
    rows.push({ file: f, ...m });
    console.log(f.split('/').pop()!.replace(/_off\.json$|\.json$/, '').slice(0, 29).padEnd(30), m.kind.padEnd(7), f1(m.grip).padStart(5), f0(m.wrap).padStart(5), f1(m.head).padStart(5), f2(m.on).padStart(5), String(m.n).padStart(3), f2(m.rate).padStart(5), f0(m.trunk).padStart(5), f1(m.squat).padStart(5), f0(m.twist).padStart(5), String(m.stomp).padStart(4), f2(m.seat).padStart(4), String(m.dur).padStart(5), ' ' + m.prop);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
  process.exit(0);
}
