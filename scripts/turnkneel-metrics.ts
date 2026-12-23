// Stepping-turn and kneel metrics (docs/turnkneel.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/turnkneel-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// From the sampled pose (every layer, as rendered), every 20 ms, per clip:
// Turns (each stretch where the root yaw changes faster than 15 deg/s, gaps < 450 ms merged, >= 30 deg in all):
//   deg     the turn (deg, + = left); ms the time from 5 % to 95 % of it
//   steps   foot lift-offs (heel and toe off the floor) from 150 ms before the 5 % point to 150 ms after the 95 % point
//   rate    peak root yaw rate (deg/s, 100 ms differences)
//   slide   largest horizontal drift of a heel / toe while it stays on the floor, 300 ms either side of the turn (cm)
//   lead    head-before-pelvis lead (ms): when the pelvis passes half the turn minus when the head does (+ = head first)
//   square  500 ms after the turn: the feet's yaw apart (deg), and their stagger along the pelvis' facing (cm)
// Kneels (each time a knee comes within 10 cm of the floor from standing):
//   down    ms from the pelvis starting down (3 cm below standing) to the knee on the floor
//   slide   largest planted heel / toe drift from 300 ms before the descent to the knee down, and over the rise (cm)
//   com     worst CoM margin (feet: 8 cm wide footprints; a heel 5 cm up does not support) to the support (feet on the floor and a knee on the floor) over the descent (cm, - = out)
//   comUp   the same over the rise (300 ms before the knee leaves the floor to standing)
//   up      ms from the knee leaving the floor to the pelvis back within 3 cm of standing (- = never stands)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull, FOOT_HEEL, FOOT_TOE, JOINTS, type JointPose } from '../src/humanoid/skeleton.js';
import { COM_WEIGHTS, distToHull, convexHull, type P2 } from '../src/humanoid/judge/beats.js';
import { worldOf } from '../src/humanoid/face.js';
import type { HumanoidClip, RootTransform, SequenceDecision } from '../src/humanoid/types.js';

const DT = 20;
const R2D = 180 / Math.PI;
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const yawOf = (v: Vector3) => Math.atan2(v.x, v.z) * R2D;

interface Fr { t: number; rootYaw: number; pelvisYaw: number; headYaw: number; contacts: Record<string, Vector3 | undefined>; lifted: Record<'l' | 'r', boolean>; footYaw: Record<'l' | 'r', number>; ankle: Record<'l' | 'r', Vector3>; knee: Record<'l' | 'r', number>; hipsY: number; margin: number }

export function frame(clip: HumanoidClip, t: number): Fr {
  const s = sampleClip(clip, t);
  const root = s.root as RootTransform;
  const f = fkFull(s.joints as JointPose, root);
  const contacts: Fr['contacts'] = {};
  const lifted = { l: false, r: false }, footYaw = { l: 0, r: 0 }, knee = { l: 0, r: 0 };
  const pts: P2[] = [];
  for (const side of ['l', 'r'] as const) {
    const a = `${side}_ankle` as const;
    const heel = worldOf(f, a, FOOT_HEEL), toe = worldOf(f, a, FOOT_TOE);
    contacts[`${side}_heel`] = heel.y < 0.03 ? heel : undefined;
    contacts[`${side}_toe`] = toe.y < 0.03 ? toe : undefined;
    lifted[side] = Math.min(heel.y, toe.y) > 0.025;
    // the footprint (4 cm either side of the heel-toe line) of a foot on the floor
    if (Math.min(heel.y, toe.y) < 0.05) {
      const d = toe.clone().sub(heel).setY(0).normalize();
      const lx = -d.z * 0.04, lz = d.x * 0.04;
      for (const p of heel.y < 0.05 ? [heel, toe] : [toe]) pts.push([p.x + lx, p.z + lz], [p.x - lx, p.z - lz]);
    }
    footYaw[side] = yawOf(toe.clone().sub(heel));
    const k = f.pos[`${side}_knee` as const];
    knee[side] = k.y;
    if (k.y < 0.1) pts.push([k.x, k.z]);
  }
  const com = new Vector3();
  let w = 0;
  for (const j of JOINTS) { com.addScaledVector(f.pos[j], COM_WEIGHTS[j]); w += COM_WEIGHTS[j]; }
  com.multiplyScalar(1 / w);
  let margin = NaN;
  if (pts.length >= 3) {
    const h = convexHull(pts);
    const p: P2 = [com.x, com.z];
    const d = distToHull(p, h);
    if (d > 0) margin = -d;
    else {
      margin = Infinity;
      for (let i = 0; i < h.length; i++) {
        const A = h[i], B = h[(i + 1) % h.length];
        const ex = B[0] - A[0], ez = B[1] - A[1];
        margin = Math.min(margin, Math.abs((p[0] - A[0]) * ez - (p[1] - A[1]) * ex) / (Math.hypot(ex, ez) || 1));
      }
    }
  }
  return {
    t, rootYaw: root.yaw, pelvisYaw: yawOf(new Vector3(0, 0, 1).applyQuaternion(f.rot.hips)), headYaw: yawOf(new Vector3(0, 0, 1).applyQuaternion(f.rot.head)),
    contacts, lifted, footYaw, ankle: { l: f.pos.l_ankle.clone(), r: f.pos.r_ankle.clone() }, knee, hipsY: f.pos.hips.y, margin,
  };
}

const unwrap = (xs: number[]) => { const o = [xs[0]]; for (let i = 1; i < xs.length; i++) { let d = xs[i] - xs[i - 1]; while (d > 180) d -= 360; while (d < -180) d += 360; o.push(o[i - 1] + d); } return o; };

function slideIn(frs: Fr[], t0: number, t1: number): number {
  let slide = 0;
  for (const c of ['l_heel', 'l_toe', 'r_heel', 'r_toe']) {
    let anchor: Vector3 | undefined;
    for (const fr of frs) {
      if (fr.t < t0 || fr.t > t1) continue;
      const p = fr.contacts[c];
      if (!p) { anchor = undefined; continue; }
      anchor ??= p.clone();
      slide = Math.max(slide, Math.hypot(p.x - anchor.x, p.z - anchor.z));
    }
  }
  return slide * 100;
}

export interface Turn { deg: number; ms: number; steps: number; rate: number; slide: number; lead: number; feetApart: number; stagger: number; t0: number; t1: number }
export interface Kneel { side: 'l' | 'r'; down: number; slideDown: number; slideUp: number; com: number; comUp: number; up: number; tKnee: number }

export function measure(clip: HumanoidClip): { turns: Turn[]; kneels: Kneel[] } {
  const frs: Fr[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) frs.push(frame(clip, t));
  const ry = unwrap(frs.map((f) => f.rootYaw)), py = unwrap(frs.map((f) => f.pelvisYaw)), hy = unwrap(frs.map((f) => f.headYaw));
  // turning stretches
  const k5 = 5; // 100 ms
  const rate = frs.map((_, i) => { const a = Math.max(0, i - k5 / 2 | 0), b = Math.min(frs.length - 1, a + k5); return ((ry[b] - ry[a]) / ((b - a) * DT)) * 1000; });
  const segs: [number, number][] = [];
  for (let i = 0; i < frs.length; i++) {
    if (Math.abs(rate[i]) < 15) continue;
    const last = segs[segs.length - 1];
    if (last && (i - last[1]) * DT < 450 && Math.sign(rate[i]) === Math.sign(rate[last[1]])) last[1] = i; else segs.push([i, i]);
  }
  const turns: Turn[] = [];
  for (const [a0, b0] of segs) {
    const a = Math.max(0, a0 - 5), b = Math.min(frs.length - 1, b0 + 5);
    const deg = ry[b] - ry[a];
    if (Math.abs(deg) < 30) continue;
    const at = (series: number[], q: number) => { const target = series[a] + q * (series[b] - series[a]); for (let i = a; i <= b; i++) if ((series[i] - target) * Math.sign(deg) >= 0) return frs[i].t; return frs[b].t; };
    const t0 = at(ry, 0.05), t1 = at(ry, 0.95);
    // pelvis / head half way: their own series relative to the root's start/end yaw
    const half = (series: number[]) => { const target = ry[a] + 0.5 * deg; for (let i = Math.max(0, a - 25); i < frs.length; i++) if ((series[i] - target) * Math.sign(deg) >= 0) return frs[i].t; return NaN; };
    const shift = (s: number[]) => { const d = Math.round((s[a] - ry[a]) / 360) * 360; return s.map((x) => x - d); };
    const lead = half(shift(py)) - half(shift(hy));
    let steps = 0;
    for (let i = 1; i < frs.length; i++) {
      if (frs[i].t < t0 - 150 || frs[i].t > t1 + 150) continue;
      for (const s of ['l', 'r'] as const) if (frs[i].lifted[s] && !frs[i - 1].lifted[s]) steps++;
    }
    const pr = Math.max(...rate.slice(a, b + 1).map(Math.abs));
    const e = frs[Math.min(frs.length - 1, Math.round((t1 + 500) / DT))];
    let fa = Math.abs(e.footYaw.l - e.footYaw.r); fa = Math.min(fa % 360, 360 - (fa % 360));
    const pf = new Vector3(Math.sin(e.pelvisYaw / R2D), 0, Math.cos(e.pelvisYaw / R2D));
    const stagger = Math.abs(e.ankle.l.clone().sub(e.ankle.r).dot(pf)) * 100;
    turns.push({ deg, ms: t1 - t0, steps, rate: pr, slide: slideIn(frs, t0 - 300, t1 + 300), lead, feetApart: fa, stagger, t0, t1 });
  }
  // kneels
  const stand = pct(frs.map((f) => f.hipsY), 0.9);
  const kneels: Kneel[] = [];
  for (let i = 1; i < frs.length; i++) {
    const kn = Math.min(frs[i].knee.l, frs[i].knee.r), kp = Math.min(frs[i - 1].knee.l, frs[i - 1].knee.r);
    if (!(kn < 0.1 && kp >= 0.1)) continue;
    const side = frs[i].knee.l < frs[i].knee.r ? 'l' : 'r';
    let s0 = i;
    while (s0 > 0 && frs[s0].hipsY < stand - 0.03) s0--;
    let u = i;
    while (u < frs.length - 1 && Math.min(frs[u].knee.l, frs[u].knee.r) < 0.12) u++;
    let st = u;
    while (st < frs.length - 1 && frs[st].hipsY < stand - 0.03) st++;
    const stood = frs[st].hipsY >= stand - 0.03 && u < frs.length - 1;
    const near = frs.filter((f) => f.t >= frs[s0].t && f.t <= frs[i].t + 200).map((f) => f.margin).filter((x) => !Number.isNaN(x));
    const nearUp = stood ? frs.filter((f) => f.t >= frs[u].t - 300 && f.t <= frs[st].t).map((f) => f.margin).filter((x) => !Number.isNaN(x)) : [];
    kneels.push({
      side, tKnee: frs[i].t, down: frs[i].t - frs[s0].t, slideDown: slideIn(frs, frs[s0].t - 300, frs[i].t),
      slideUp: u < frs.length - 1 ? slideIn(frs, frs[u].t - 200, frs[st].t + 300) : NaN, com: Math.min(...near) * 100, comUp: nearUp.length ? Math.min(...nearUp) * 100 : NaN, up: stood ? frs[st].t - frs[u].t : -1,
    });
  }
  return { turns, kneels };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, ReturnType<typeof measure>> = {};
  const T: Turn[] = [], K: Kneel[] = [];
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = measure(clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    T.push(...m.turns); K.push(...m.kneels);
    const beats = [...run.decision.beats].sort((a, b) => a.beatIndex - b.beatIndex);
    const tt = m.turns.map((x) => `turn ${x.deg.toFixed(0)}deg ${x.ms}ms steps=${x.steps} rate=${x.rate.toFixed(0)} slide=${x.slide.toFixed(1)} lead=${x.lead.toFixed(0)} apart=${x.feetApart.toFixed(0)} stagger=${x.stagger.toFixed(0)}`).join(' ; ');
    const kk = m.kneels.map((x) => `kneel ${x.side} @${x.tKnee} down=${x.down} slide=${x.slideDown.toFixed(1)}/${x.slideUp.toFixed(1)} com=${x.com.toFixed(1)}/${x.comUp.toFixed(1)} up=${x.up}`).join(' ; ');
    console.log(`${name.slice(0, 48).padEnd(49)} ${tt}${tt && kk ? ' ; ' : ''}${kk}   [${beats.map((b) => `${b.root}:${b.poses.legs}`).join(' ')}]`);
  }
  const med = (xs: number[]) => pct(xs.filter((x) => !Number.isNaN(x)), 0.5).toFixed(1);
  if (T.length) console.log(`turns N=${T.length} med: deg|${med(T.map((x) => Math.abs(x.deg)))} ms ${med(T.map((x) => x.ms))} steps ${med(T.map((x) => x.steps))} rate ${med(T.map((x) => x.rate))} slide ${med(T.map((x) => x.slide))} (max ${Math.max(...T.map((x) => x.slide)).toFixed(1)}) lead ${med(T.map((x) => x.lead))} apart ${med(T.map((x) => x.feetApart))} stagger ${med(T.map((x) => x.stagger))}`);
  if (K.length) console.log(`kneels N=${K.length} med: down ${med(K.map((x) => x.down))} slideDown ${med(K.map((x) => x.slideDown))} (max ${Math.max(...K.map((x) => x.slideDown)).toFixed(1)}) slideUp ${med(K.map((x) => x.slideUp))} com ${med(K.map((x) => x.com))} (min ${Math.min(...K.map((x) => x.com)).toFixed(1)}) comUp ${med(K.map((x) => x.comUp))} up ${med(K.map((x) => x.up))} (never ${K.filter((x) => x.up < 0).length})`);
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
