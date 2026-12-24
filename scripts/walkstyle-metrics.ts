// Walking-style metrics (docs/walkstyle.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts):
// a tightrope, a runway walk, a limp / hobble, a zombie walk.
//   npx tsx scripts/walkstyle-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits) and write { decision, clip }
// to <outDir>. The kind comes from walkstyle.ts walkStyleOf(prompt). Sampled pose, 20 ms, in the root's heading frame.
//   prop:   the clip draws the tightrope / catwalk (yes / no); travel: the root's path (m); speed: its median while
//           moving (>= 0.15 m/s); cad: steps per minute while walking (a foot's lift-offs: off the floor >= 100 ms)
//   width:  the step width (cm, median): two successive landings' offsets to their own sides of the walk's midline
//           (the hips smoothed over 1 s), summed (hip-width ~19-25, heel-to-toe 0, crossed < 0); cross: the share of
//           landings at or over the midline (own-side offset <= 1 cm)
//   rope:   tightrope: the share of planted-foot frames on the wire / a platform (the ground under the foot is the
//           prop's; 1 = every planted foot supported), arms: the wrists' spread (cm, median while walking: ~150 = out wide)
//   roll:   the pelvis's roll range per step (deg, median ptp over 1 s windows while walking: the hip sway); sway: the
//           pelvis's sideways ptp (cm, median over 1 s windows)
//   still:  the longest stop (s, root speed < 0.05 m/s after the first move: the runway's pose); yaw: the heading's range (deg)
//   ground: the feet's planted share while walking (l / r) and the limp's ratio short / long (1 = even); lean:
//           the trunk's side lean (deg, + toward the more-planted foot; hips -> neck), shift: the hips' offset from
//           the feet's midpoint toward that foot (cm, median: the weight kept over it); thigh: the share of walking frames with a palm
//           on a thigh (within 7 cm of its front)
//   fwd:    zombie: the share of walking frames with both wrists ahead of the chest (>= 35 cm) at shoulder height
//           (+-18 cm); head: the head's roll (deg, median abs); lift: the lower foot's median swing clearance (cm: the
//           highest the foot's lower sole point, heel or toe, gets over the ground in a swing; a drag ~1-2)
//   tier1:  the judge's hard checks (pass, else the failing names); fails: every failing check's name
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip, sampleTrace } from '../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull, type FkResult } from '../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, groundOf, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/checks.js';
import { handPoint, PALM_PT } from '../src/humanoid/groom.js';
import { walkStyleOf } from '../src/humanoid/walkstyle.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

export interface WalkStyleMetrics { kind: string; durS: number; prop: string; travel: number; speed: number; cad: number; width: number; cross: number; rope: number; arms: number; roll: number; sway: number; still: number; yaw: number; gl: number; gr: number; ratio: number; lean: number; shift: number; thigh: number; fwd: number; head: number; lift: number; tier1: string; fails: string }

const DT = 20;
const med = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : NaN);
const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
const DEG = 180 / Math.PI;

export function walkStyleMetrics(clip: HumanoidClip, decision: SequenceDecision): WalkStyleMetrics | undefined {
  const sp = walkStyleOf(decision.prompt);
  if (!sp) return undefined;
  const seats = (clip as { seats?: { kind: string }[] }).seats ?? [];
  const ground = groundOf(clip);
  const out: WalkStyleMetrics = { kind: sp.kind + (sp.hobble ? '/hob' : ''), durS: r1(clip.durationMs / 1000), prop: seats.some((s) => s.kind === 'tightrope' || s.kind === 'catwalk') ? 'yes' : 'no', travel: NaN, speed: NaN, cad: NaN, width: NaN, cross: NaN, rope: NaN, arms: NaN, roll: NaN, sway: NaN, still: NaN, yaw: NaN, gl: NaN, gr: NaN, ratio: NaN, lean: NaN, shift: NaN, thigh: NaN, fwd: NaN, head: NaN, lift: NaN, tier1: '', fails: '' };
  const fr: { t: number; f: FkResult; yaw: number }[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) { const s = sampleClip(clip, t); fr.push({ t, f: fkFull(s.joints, s.root), yaw: s.root.yaw }); }
  const n = fr.length;
  const lat = (yaw: number) => new Vector3(Math.cos(yaw / DEG), 0, -Math.sin(yaw / DEG));
  const fwd = (yaw: number) => new Vector3(Math.sin(yaw / DEG), 0, Math.cos(yaw / DEG));
  // the walking frames: the hips moving >= 0.15 m/s (smoothed over 0.4 s)
  const sp1: number[] = [];
  for (let i = 0; i < n; i++) { const a = fr[Math.max(0, i - 10)].f.pos.hips, b = fr[Math.min(n - 1, i + 10)].f.pos.hips; sp1.push(Math.hypot(b.x - a.x, b.z - a.z) / (((Math.min(n - 1, i + 10) - Math.max(0, i - 10)) * DT) / 1000)); }
  const walking = sp1.map((v) => v >= 0.15);
  let travel = 0;
  for (let i = 1; i < n; i++) { const a = fr[i - 1].f.pos.hips, b = fr[i].f.pos.hips; travel += Math.hypot(b.x - a.x, b.z - a.z); }
  out.travel = r1(travel); out.speed = r2(med(sp1.filter((v) => v >= 0.15)));
  // planted feet: the ankle within 2.5 cm of its standing height over the ground under it and slow
  const stand = fr[0].f.pos.l_ankle.y - ground(fr[0].f.pos.l_ankle.x, fr[0].f.pos.l_ankle.z);
  const planted: Record<'l' | 'r', boolean[]> = { l: [], r: [] };
  const lifts: Record<'l' | 'r', number[]> = { l: [], r: [] };
  for (const s of ['l', 'r'] as const) {
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const p = fr[i].f.pos[`${s}_ankle`], q = fr[Math.min(n - 1, i + 1)].f.pos[`${s}_ankle`];
      const g = ground(p.x, p.z);
      const h = p.y - g - stand;
      const v = Math.hypot(q.x - p.x, q.z - p.z) / (DT / 1000);
      const pl = h < 0.025 && v < 0.25;
      planted[s].push(pl);
      // (the swing's clearance: the lower of the heel's and the toe's soles over the ground)
      const q2 = fr[i].f.rot[`${s}_ankle`];
      const sole = Math.min(p.clone().add(new Vector3(...FOOT_TOE).applyQuaternion(q2)).y, p.clone().add(new Vector3(...FOOT_HEEL).applyQuaternion(q2)).y) - g;
      if (!pl) peak = Math.max(peak, sole); else if (peak > 0) { if (peak > 0.002) lifts[s].push(peak); peak = 0; }
    }
  }
  let liftOffs = 0, walkMs = 0;
  for (let i = 1; i < n; i++) { if (walking[i]) walkMs += DT; for (const s of ['l', 'r'] as const) if (walking[i] && planted[s][i - 1] && !planted[s].slice(i, i + 5).some(Boolean)) liftOffs++; }
  out.cad = walkMs > 0 ? Math.round((liftOffs / walkMs) * 60000) : NaN;
  // the landings: a foot planted after >= 100 ms in the air while walking; its offset to its own side of the walk's
  // midline (the hips smoothed over 1 s), the width the sum of two successive landings' offsets
  const widths: number[] = [], offs: number[] = [];
  let crossN = 0;
  const smooth = (i: number) => { let x = 0, z = 0, m = 0; for (let k = Math.max(0, i - 25); k <= Math.min(n - 1, i + 25); k++) { x += fr[k].f.pos.hips.x; z += fr[k].f.pos.hips.z; m++; } return { x: x / m, z: z / m }; };
  let prevOff: number | undefined;
  for (let i = 5; i < n; i++) for (const s of ['l', 'r'] as const) {
    if (!planted[s][i] || planted[s].slice(i - 5, i).some(Boolean) || !(walking[i] || walking[Math.max(0, i - 10)])) continue;
    const p = fr[i].f.pos[`${s}_ankle`], c = smooth(i), x = lat(fr[i].yaw);
    const o = ((p.x - c.x) * x.x + (p.z - c.z) * x.z) * (s === 'l' ? 1 : -1);
    offs.push(o);
    if (o <= 0.01) crossN++;
    if (prevOff !== undefined) widths.push((o + prevOff) * 100);
    prevOff = o;
  }
  out.width = r1(med(widths)); out.cross = offs.length ? r2(crossN / offs.length) : NaN;
  // the tightrope's support: planted feet over the prop's ground
  if (sp.kind === 'tightrope') {
    let on = 0, tot = 0;
    for (let i = 0; i < n; i++) for (const s of ['l', 'r'] as const) { if (!planted[s][i]) continue; tot++; const p = fr[i].f.pos[`${s}_ankle`]; if (ground(p.x, p.z) > 0.1) on++; }
    out.rope = tot ? r2(on / tot) : NaN;
  }
  const spreads: number[] = [], rolls: number[] = [], sways: number[] = [];
  for (let i = 0; i < n; i++) if (walking[i]) spreads.push(fr[i].f.pos.l_wrist.distanceTo(fr[i].f.pos.r_wrist) * 100);
  out.arms = r1(med(spreads));
  for (let i = 0; i + 50 < n; i += 25) {
    if (!walking.slice(i, i + 50).every(Boolean)) continue;
    let rmin = Infinity, rmax = -Infinity, smin = Infinity, smax = -Infinity;
    const x = lat(fr[i + 25].yaw);
    for (let k = i; k < i + 50; k++) {
      const P = fr[k].f.pos, r = Math.atan2(P.l_hip.y - P.r_hip.y, P.l_hip.distanceTo(P.r_hip)) * DEG;
      rmin = Math.min(rmin, r); rmax = Math.max(rmax, r);
      const sx = P.hips.x * x.x + P.hips.z * x.z; smin = Math.min(smin, sx); smax = Math.max(smax, sx);
    }
    rolls.push(rmax - rmin); sways.push((smax - smin) * 100);
  }
  out.roll = r1(med(rolls)); out.sway = r1(med(sways));
  let still = 0, run = 0, moved = false;
  for (let i = 0; i < n; i++) { if (sp1[i] >= 0.15) moved = true; if (moved && sp1[i] < 0.05) { run += DT; still = Math.max(still, run); } else run = 0; }
  // (a stop at the clip's end is not a pause)
  out.still = r1(Math.min(still, still === run ? 0 : still) / 1000);
  const yaws = fr.map((x) => x.yaw);
  out.yaw = Math.round(Math.max(...yaws) - Math.min(...yaws));
  let gl = 0, gr = 0, wN = 0;
  const leans: number[] = [], shifts: number[] = [];
  let thigh = 0, fw = 0;
  const heads: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!walking[i]) continue;
    wN++; if (planted.l[i]) gl++; if (planted.r[i]) gr++;
    const P = fr[i].f.pos, x = lat(fr[i].yaw), f = fwd(fr[i].yaw);
    leans.push(Math.atan2((P.neck.x - P.hips.x) * x.x + (P.neck.z - P.hips.z) * x.z, P.neck.y - P.hips.y) * DEG);
    shifts.push((P.hips.x - (P.l_ankle.x + P.r_ankle.x) / 2) * x.x + (P.hips.z - (P.l_ankle.z + P.r_ankle.z) / 2) * x.z);
    // a palm on a thigh's front (hip -> knee, 6-9 cm out front)
    let on = false;
    for (const hs of ['l', 'r'] as const) for (const ls of ['l', 'r'] as const) {
      const p = handPoint(fr[i].f, hs, PALM_PT), a = P[`${ls}_hip`], b = P[`${ls}_knee`];
      const ab = b.clone().sub(a), u = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq()));
      if (p.distanceTo(a.clone().addScaledVector(ab, u)) < 0.07 + 0.075 && u > 0.25 && u < 0.95 && p.clone().sub(a.clone().addScaledVector(ab, u)).dot(f) > 0.02) on = true;
    }
    if (on) thigh++;
    const ch = P.chest, sh = P.l_shoulder.clone().add(P.r_shoulder).multiplyScalar(0.5);
    const ahead = (w: Vector3) => (w.x - ch.x) * f.x + (w.z - ch.z) * f.z;
    if (ahead(P.l_wrist) >= 0.35 && ahead(P.r_wrist) >= 0.35 && Math.abs(P.l_wrist.y - sh.y) < 0.18 && Math.abs(P.r_wrist.y - sh.y) < 0.18) fw++;
    const hd = P.head.clone().sub(P.neck);
    heads.push(Math.abs(Math.atan2(hd.x * x.x + hd.z * x.z, hd.y) * DEG));
  }
  out.gl = wN ? r2(gl / wN) : NaN; out.gr = wN ? r2(gr / wN) : NaN;
  out.ratio = r2(Math.min(gl, gr) / Math.max(1, Math.max(gl, gr)));
  const more = gl >= gr ? 1 : -1;
  out.lean = r1(med(leans) * more); out.shift = r1(med(shifts) * more * 100);
  out.thigh = wN ? r2(thigh / wN) : NaN;
  out.fwd = wN ? r2(fw / wN) : NaN;
  out.head = r1(med(heads));
  // (not on a tightrope: a swinging foot is off the wire's line, over the floor)
  out.lift = sp.kind === 'tightrope' ? NaN : r1(Math.min(med(lifts.l), med(lifts.r)) * 100);
  const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = res.filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => r.name);
  const fails = res.filter((r) => !r.pass).map((r) => r.name);
  out.tier1 = hard.length ? hard.join(',') : 'pass';
  out.fails = fails.length ? fails.join(',') : '-';
  return out;
}

const isMain = process.argv[1]?.endsWith('walkstyle-metrics.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
  const re = args.includes('--recompile') ? args[args.indexOf('--recompile') + 1] : undefined;
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json' && args[i - 1] !== '--recompile');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, WalkStyleMetrics | undefined> = {};
  const cols: (keyof WalkStyleMetrics)[] = ['kind', 'durS', 'prop', 'travel', 'speed', 'cad', 'width', 'cross', 'rope', 'arms', 'roll', 'sway', 'still', 'yaw', 'gl', 'gr', 'ratio', 'lean', 'shift', 'thigh', 'fwd', 'head', 'lift', 'tier1', 'fails'];
  console.log(['run'.padEnd(30), ...cols.map((c) => String(c).padStart(6))].join(' '));
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = walkStyleMetrics(clip, run.decision);
    const name = f.split('/').pop()!.replace(/_off\.json$|\.json$/, '');
    rows[name] = m;
    console.log([name.slice(0, 30).padEnd(30), ...(m ? cols.map((c) => { const v = m[c]; return String(typeof v === 'number' && Number.isNaN(v) ? '-' : v).padStart(6); }) : ['(not a walking-style prompt)'])].join(' '));
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
