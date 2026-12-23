// Floor-reach metrics (docs/floorreach.md) for saved UI-path runs ({ decision, clip } JSON, structural-runs.ts).
//   npx tsx scripts/floorreach-metrics.ts <run.json>... [--recompile <outDir>] [--json out.json]
// --recompile: compile each saved decision with THIS checkout's engine (compileWithEdits, as the server does) and
// write { decision, clip } to <outDir>, so before/after compare the same decisions.
// From the sampled pose (every layer, as rendered), every 20 ms, per clip:
//   tip     lowest fingertip height above the floor over the clip (cm), and which hand
//   fwd     at that moment: the fingertip's distance in front of the toe line (cm, character frame; + = in front)
//   lowMs   longest stretch with a fingertip within 6 cm of the lowest height (the grasp hold, ms)
//   com     CoM-to-support margin at the lowest moment (cm; + = inside the feet's hull, - = outside)
//   comMin  worst CoM margin over the reach (the 1.5 s around the lowest moment)
//   slide   largest horizontal drift of a planted foot's floor contact (heel / toe on the floor) over the reach (cm)
//   trunk   at the lowest moment: the pelvis-to-neck line's angle from vertical (deg; 90 = level, more = head down)
//   headHip head height above the pelvis at the lowest moment (cm; < 0 = the head below the hips)
//   knee    mean knee bend at the lowest moment (deg); neck = neck + head pitch (deg, + = chin down); flex = spine +
//           chest pitch (deg: how rounded the back is; the pelvis tilt is the rest of the trunk's lean)
//   gaze    angle between the head's forward axis and the direction to the fingertip at the lowest moment (deg)
//   carry   after the lowest moment: highest the reaching hand gets while it stays in front of the pelvis (cm;
//           "brings the object up": >= 90 cm is the waist)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { sampleClip } from '../src/humanoid/sample.js';
import { fkFull, FOOT_HEEL, FOOT_TOE, JOINTS, type JointPose } from '../src/humanoid/skeleton.js';
import { COM_WEIGHTS, distToHull, convexHull, type P2 } from '../src/humanoid/judge/beats.js';
import { FINGERTIP, worldOf } from '../src/humanoid/face.js';
import type { HumanoidClip, RootTransform, SequenceDecision } from '../src/humanoid/types.js';

const DT = 20;
const pct = (a: number[], q: number) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

export interface FloorReach { tip: number; hand: 'l' | 'r'; tMs: number; fwd: number; lowMs: number; com: number; comMin: number; slide: number; gaze: number; carry: number; trunk: number; headHip: number; knee: number; neck: number; flex: number; arms: string; legs: string; spine: string }

interface Frame { trunk: number; headHip: number; knee: number; neck: number; flex: number; contacts: Record<string, Vector3 | undefined>; t: number; tip: Record<'l' | 'r', Vector3>; com: Vector3; feet: { l: Vector3; r: Vector3; lLow: boolean; rLow: boolean }; hull: P2[]; fwd: Vector3; toeLine: number; head: Vector3; headFwd: Vector3; pelvis: Vector3 }

export function frameAt(clip: HumanoidClip, t: number): Frame {
  const s = sampleClip(clip, t);
  const root = s.root as RootTransform;
  const f = fkFull(s.joints as JointPose, root);
  const tip = { l: worldOf(f, 'l_wrist', FINGERTIP), r: worldOf(f, 'r_wrist', FINGERTIP) };
  const com = new Vector3();
  let w = 0;
  for (const j of JOINTS) { com.addScaledVector(f.pos[j], COM_WEIGHTS[j]); w += COM_WEIGHTS[j]; }
  com.multiplyScalar(1 / w);
  const pts: P2[] = [];
  const toes: Vector3[] = [];
  const low: Record<'l' | 'r', boolean> = { l: false, r: false };
  const contacts: Record<string, Vector3 | undefined> = {};
  for (const side of ['l', 'r'] as const) {
    const a = `${side}_ankle` as const;
    const heel = worldOf(f, a, FOOT_HEEL), toe = worldOf(f, a, FOOT_TOE);
    toes.push(toe);
    if (Math.min(heel.y, toe.y) < 0.05) { low[side] = true; pts.push([heel.x, heel.z], [toe.x, toe.z]); }
    contacts[`${side}_heel`] = heel.y < 0.03 ? heel : undefined;
    contacts[`${side}_toe`] = toe.y < 0.03 ? toe : undefined;
    // a knee on the floor supports too
    const k = f.pos[`${side}_knee` as const];
    if (k.y < 0.09) pts.push([k.x, k.z]);
  }
  const r = (root.yaw * Math.PI) / 180;
  const fwd = new Vector3(Math.sin(r), 0, Math.cos(r));
  const toeLine = Math.max(...toes.map((p) => p.dot(fwd)));
  const headFwd = new Vector3(0, 0, 1).applyQuaternion(f.rot.head);
  const up = f.pos.neck.clone().sub(f.pos.hips);
  const trunk = (Math.atan2(Math.hypot(up.x, up.z), up.y) * 180) / Math.PI;
  const j = s.joints as JointPose;
  return { trunk, headHip: (f.pos.head.y - f.pos.hips.y) * 100, knee: (j.l_knee[0] + j.r_knee[0]) / 2, neck: j.neck[0] + j.head[0], flex: j.spine[0] + j.chest[0], contacts, t, tip, com, feet: { l: f.pos.l_ankle.clone(), r: f.pos.r_ankle.clone(), lLow: low.l, rLow: low.r }, hull: pts, fwd, toeLine, head: worldOf(f, 'head', [0, 0.1, 0.06]), headFwd, pelvis: f.pos.hips.clone() };
}

export function margin(fr: Frame): number {
  if (fr.hull.length < 3) return NaN;
  const h = convexHull(fr.hull);
  const p: P2 = [fr.com.x, fr.com.z];
  const d = distToHull(p, h);
  if (d > 0) return -d;
  // inside: distance to the nearest edge
  let m = Infinity;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const ex = b[0] - a[0], ez = b[1] - a[1];
    const L = Math.hypot(ex, ez) || 1;
    m = Math.min(m, Math.abs((p[0] - a[0]) * ez - (p[1] - a[1]) * ex) / L);
  }
  return m;
}

export function floorReach(d: SequenceDecision, clip: HumanoidClip): FloorReach {
  const frames: Frame[] = [];
  for (let t = 0; t <= clip.durationMs; t += DT) frames.push(frameAt(clip, t));
  let best = { i: 0, side: 'r' as 'l' | 'r', y: Infinity };
  frames.forEach((fr, i) => { for (const side of ['l', 'r'] as const) if (fr.tip[side].y < best.y) best = { i, side, y: fr.tip[side].y }; });
  const F = frames[best.i];
  const tipP = F.tip[best.side];
  // hold: longest run within 6 cm of the lowest
  let run = 0, lowMs = 0;
  for (const fr of frames) { if (fr.tip[best.side].y < best.y + 0.06) { run += DT; lowMs = Math.max(lowMs, run); } else run = 0; }
  const near = frames.filter((fr) => Math.abs(fr.t - F.t) <= 750);
  const comMin = Math.min(...near.map(margin).filter((x) => !Number.isNaN(x)));
  // slide: planted-foot drift inside the reach window
  let slide = 0;
  for (const c of ['l_heel', 'l_toe', 'r_heel', 'r_toe']) {
    let anchor: Vector3 | undefined;
    for (const fr of near) {
      const p = fr.contacts[c];
      if (!p) { anchor = undefined; continue; }
      anchor ??= p.clone();
      slide = Math.max(slide, Math.hypot(p.x - anchor.x, p.z - anchor.z));
    }
  }
  const toTip = tipP.clone().sub(F.head).normalize();
  const gaze = (Math.acos(Math.max(-1, Math.min(1, toTip.dot(F.headFwd.clone().normalize())))) * 180) / Math.PI;
  let carry = 0;
  for (const fr of frames) {
    if (fr.t <= F.t) continue;
    const p = fr.tip[best.side];
    if (p.clone().sub(fr.pelvis).dot(fr.fwd) > 0.12) carry = Math.max(carry, p.y);
  }
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return {
    tip: best.y * 100, hand: best.side, tMs: F.t, fwd: (tipP.dot(F.fwd) - F.toeLine) * 100, lowMs, com: margin(F) * 100, comMin: comMin * 100, slide: slide * 100, gaze, carry: carry * 100, trunk: F.trunk, headHip: F.headHip, knee: F.knee, neck: F.neck, flex: F.flex,
    arms: beats.map((b) => `${b.poses.left_arm}/${b.poses.right_arm}`).join(' | '), legs: beats.map((b) => b.poses.legs).join(' | '), spine: beats.map((b) => b.poses.spine).join(' | '),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const re = opt('--recompile'), jsonOut = opt('--json');
  const files = args.filter((a, i) => a.endsWith('.json') && args[i - 1] !== '--json');
  let compile: ((d: SequenceDecision) => HumanoidClip) | undefined;
  if (re) { mkdirSync(re, { recursive: true }); compile = (await import('../src/humanoid/critic/edits.js')).compileWithEdits; }
  const rows: Record<string, FloorReach> = {};
  for (const f of files) {
    const run = JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    let clip = run.clip;
    if (compile) { clip = compile(run.decision); writeFileSync(`${re}/${f.split('/').pop()}`, JSON.stringify({ ...run, clip })); }
    const m = floorReach(run.decision, clip);
    const name = f.split('/').pop()!.replace(/\.json$/, '').replace(/_off$/, '');
    rows[name] = m;
    console.log(`${name.slice(0, 44).padEnd(45)} tip=${m.tip.toFixed(1).padStart(5)}${m.hand} fwd=${m.fwd.toFixed(0).padStart(4)} low=${String(m.lowMs).padStart(4)} com=${m.com.toFixed(1).padStart(5)}/${m.comMin.toFixed(1).padStart(5)} slide=${m.slide.toFixed(1)} gaze=${m.gaze.toFixed(0).padStart(3)} carry=${m.carry.toFixed(0).padStart(3)} trunk=${m.trunk.toFixed(0).padStart(3)} headHip=${m.headHip.toFixed(0).padStart(4)} knee=${m.knee.toFixed(0).padStart(3)} neck=${m.neck.toFixed(0).padStart(3)}  ${m.legs} ; ${m.spine} ; ${m.arms}`);
  }
  const v = Object.values(rows);
  if (v.length) {
    const med = (k: keyof FloorReach) => pct(v.map((x) => x[k] as number), 0.5).toFixed(1);
    console.log(`N=${v.length} med: tip ${med('tip')} cm (<=12: ${v.filter((x) => x.tip <= 12).length}), fwd ${med('fwd')}, lowMs ${med('lowMs')}, com ${med('com')} (comMin<0: ${v.filter((x) => x.comMin < 0).length}), slide ${med('slide')} (max ${Math.max(...v.map((x) => x.slide)).toFixed(1)}), gaze ${med('gaze')}, carry ${med('carry')}, trunk ${med('trunk')} (<=70: ${v.filter((x) => x.trunk <= 70).length}), headHip ${med('headHip')} (head below hips: ${v.filter((x) => x.headHip < 0).length}), knee ${med('knee')}, neck ${med('neck')}, flex ${med('flex')}`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}
