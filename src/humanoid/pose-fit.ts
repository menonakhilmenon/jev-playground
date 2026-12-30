// Adjustable poses (docs/gen-bench.md "Adjustable poses"; HUMANOID_POSE_FIT, HUMANOID_TWIST_FIT). Pure; browser-safe.
//
// The decision model picks every part's pose from a fixed library (elbow_bent, twist_right, reach_forward, ...) and an
// anchor card authors custom poses from the words, but neither can say "the hand at lower chest height", "twist 25
// degrees right" or "nearly straighten the elbow" exactly: on the tune set a quarter of the script's measurable
// targets were never met by the picks. Here a picked pose (library or card) is checked against its beat's body lines
// (the fidelity parser, judge/fidelity.ts: the same targets the metric counts, with a narrower inner band) and, where it
// misses, minimally adjusted until it meets them:
//
//  - spine: a pitch / yaw / roll offset on the trunk (spine 0.45, chest 0.55 of it), inside the joint ranges and the
//    trunk's own range (anatomy/feasible.ts), the head keeping its heading (the neck takes the opposite turn);
//    a twist aims at the named amount, "square" at under 8 deg (HUMANOID_TWIST_FIT: spine targets);
//  - head: a neck / head pitch offset for "look down" / "chin up";
//  - each arm: the upper arm swung (three axes in the chest frame) and twisted about itself, and the elbow's flexion,
//    for the hand's (and the elbow's) named height band, forward / out to the side / across / behind, the elbow's
//    angle, straight or bent (HUMANOID_POSE_FIT: arm and head targets).
//
// The search is a pattern search (coordinate steps halving from 16 to 1 deg) from the pose and, for an arm whose hand
// must move, from a two-bone IK seed (anatomy/reach.ts placeHand) too; the cost is the targets' miss (cm and deg) plus
// a small pull back toward the pose, joint-range excess past the pose's own and arm intrusion into the torso or head
// past the pose's own, and the pull of the measures the targets do not name (a twist keeps the lean, a hand raised to
// the cheek keeps its reach forward and out, so the elbow bends). A part is only changed when its miss falls, and is
// left as it is when its targets are met.
import { Quaternion, Vector3 } from 'three';
import { DEG, eulerToQuat, fkFull, quatToEuler, type JointPose } from './skeleton.js';
import { leftArmIntrusion, placeHand, handPlacementOf } from './anatomy/reach.js';
import { maxViolation } from './anatomy/feasible.js';
import { mirrorJoints } from './poses.js';
import { poseMeasures, type FidelityTarget, type PoseMeasures } from './judge/fidelity.js';
import type { Euler, JointName } from './types.js';

const envOf = (k: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k];
/** Arm and head targets fitted (on unless HUMANOID_POSE_FIT=0). */
export const poseFitOn = (): boolean => envOf('HUMANOID_POSE_FIT') !== '0';
/** Spine targets fitted: twist / square / lean / upright / side lean amounts (on unless HUMANOID_TWIST_FIT=0). */
export const twistFitOn = (): boolean => envOf('HUMANOID_TWIST_FIT') !== '0';
/** A strike beat whose arm line sends the stroke down gets the planned hand path (hand-path.ts) on its stroke (on unless HUMANOID_STROKE_DIR=0). */
export const strokeDirOn = (): boolean => envOf('HUMANOID_STROKE_DIR') !== '0';
/** Stroke ends (docs/gen-bench.md "Iconic actions"): the fit reads a move's "from <place>" as its start, not its target,
 *  so a stroke "from above the head to waist height" ends at the waist (on unless HUMANOID_STROKE_END=0). */
export const strokeEndOn = (): boolean => envOf('HUMANOID_STROKE_END') !== '0';
/** "in front of the body / torso" is a centre-line target of the fit, "in front of the (own) shoulder" the shoulder's
 *  line (on unless HUMANOID_STROKE_FRONT=0). */
export const strokeFrontOn = (): boolean => envOf('HUMANOID_STROKE_FRONT') !== '0';
/** Free arms (docs/gen-bench.md "Free arm"): the fit reads the forearm's direction, the hand kept near the body and the
 *  elbow by the ribs from the arm lines (fidelity.ts ParseOpts.arm) (on unless HUMANOID_FOREARM_FIT=0). */
export const forearmFitOn = (): boolean => envOf('HUMANOID_FOREARM_FIT') !== '0';

export const POSE_FIT = {
  /** pull back toward the pose: points per deg of change (shoulder swing / twist, elbow, trunk) */
  reg: 0.08,
  /** a part changes only when its miss falls by at least this (points) */
  minGain: 1,
  /** an arm whose wrist is this close to the other wrist (m) holds a two-hand contact: kept */
  contact: 0.12,
  /** the untargeted measures' pull (points per cm / deg past the dead zone, x keepK); the spine's dead zone (deg) */
  keepK: 1, keepDeg: 2,
  /** a raised hand at least this far in front of its shoulder (m) */
  frontM: 0.1,
};

/** Library picks whose hand touches the body or the other hand (a contact a fit would break): kept. Card poses are
 *  fitted like library ones (their contacts are caught by the two-wrist distance). */
export const FIT_KEEP = /^(?:cover_face|cross_chest|hand_on_hip|clap|hand_to_ear|salute|hand_to_mouth|hand_on_chin|hand_to_forehead|scratch_head|hand_on_heart|shrug|beckon|swing_forward|swing_back)$/;

const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const missOf = (ts: readonly FidelityTarget[], m: PoseMeasures) => ts.reduce((s, t) => s + (t.miss ? t.miss(m) : 0), 0);
const measures = (p: JointPose) => poseMeasures(p, ZERO);
const add3 = (a: Euler, b: readonly number[], k = 1): Euler => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** Pattern search over `n` params from x0 (deg), steps 16 -> 1. */
function search(cost: (x: number[]) => number, x0: number[], steps = [16, 8, 4, 2, 1]): { x: number[]; c: number } {
  let x = [...x0], c = cost(x);
  for (const h of steps) {
    let improved = true, guard = 0;
    while (improved && guard++ < 40) {
      improved = false;
      for (let i = 0; i < x.length; i++) {
        for (const sgn of [1, -1]) {
          const y = [...x]; y[i] += sgn * h;
          const cy = cost(y);
          if (cy < c - 1e-6) { x = y; c = cy; improved = true; break; }
        }
      }
    }
  }
  return { x, c };
}

// ---------- spine ----------
const SPINE_SHARE = 0.45;
function withTrunk(p: JointPose, d: number[], keepHead: boolean): JointPose {
  const o = { ...p };
  o.spine = add3(p.spine, d, SPINE_SHARE);
  o.chest = add3(p.chest, d, 1 - SPINE_SHARE);
  // the head keeps its heading: the neck takes the trunk's turn back (its pitch and roll ride with the trunk)
  if (keepHead) o.neck = [p.neck[0], p.neck[1] - d[1], p.neck[2]];
  return o;
}

/** What a fit keeps: the measures the part's targets do not name stay where the pose had them (past a dead zone),
 *  so a twist is not bought with a lean, nor a hand's height with a straight arm swung out to the side. */
const SPINE_KEEP: [keyof PoseMeasures & ('twist' | 'lean' | 'sideLean'), RegExp][] = [['twist', /^(?:twist|square)$/], ['lean', /^(?:lean|leanBack|upright)$/], ['sideLean', /^sideLean$/]];
function keepSpine(ts: FidelityTarget[], m0: PoseMeasures): (m: PoseMeasures) => number {
  const free = SPINE_KEEP.filter(([, re]) => !ts.some((t) => re.test(t.kind))).map(([k]) => k);
  return (m) => free.reduce((s, k) => s + Math.max(0, Math.abs(m[k] - m0[k]) - POSE_FIT.keepDeg), 0) * POSE_FIT.keepK;
}
// (a forearm direction or a hand kept at the body moves the hand forward and across: those are free; a forearm
// raised, lowered or levelled moves its height too)
const ARM_KEEP: ['y' | 'fwd' | 'side' | 'elbow', RegExp, number, number][] = [['y', /^(?:height|elbowHeight)$/, 0.03, 200], ['fwd', /^(?:forward|behind|forearm|nearBody)$/, 0.04, 200], ['side', /^(?:side|across|centre|shoulderLine|forearm|nearBody)$/, 0.04, 200], ['elbow', /^(?:elbow|straight|bent)$/, 10, 0.25]];
function keepArm(ts: FidelityTarget[], m0: PoseMeasures, s: 'l' | 'r'): (m: PoseMeasures) => number {
  const W = `${s}_wrist` as JointName;
  const val = (m: PoseMeasures, k: 'y' | 'fwd' | 'side' | 'elbow') => (k === 'y' ? m.y[W] : m[k][s]);
  // a hand raised to the chest or above comes up in front of the shoulder (not beside or behind the head) unless the
  // words put it behind: its reach forward is then free
  const front = ts.some((t) => t.kind === 'height' && /\b(?:overhead|above|over|high|up|ears?|temple|forehead|eye|head|brow|chin|mouth|lips|face|nose|cheek|neck|collarbone|throat|shoulder|chest|sternum|heart|breast|solar plexus)\b/.test(t.text)) && !ts.some((t) => t.kind === 'behind');
  const tilt = ts.some((t) => t.kind === 'forearm' && !/forward/.test(t.text));
  const free = ARM_KEEP.filter(([k, re]) => !ts.some((t) => re.test(t.kind)) && !(front && k === 'fwd') && !(tilt && k === 'y'));
  // the elbow does not rise past the shoulder (or where the pose had it) unless the words put it or the hand up there
  const E = `${s}_elbow` as JointName, S = `${s}_shoulder` as JointName;
  const high = ts.some((t) => t.kind === 'elbowHeight' || (t.kind === 'height' && /overhead|above|over|high|straight up/.test(t.text)));
  const eMax = Math.max(m0.y[E], m0.y[S] - 0.05);
  return (m) => (free.reduce((sum, [k, , dead, w]) => sum + Math.max(0, Math.abs(val(m, k) - val(m0, k)) - dead) * w, 0) + (high ? 0 : Math.max(0, m.y[E] - eMax) * 100)
    + (front && m.y[W] > m.y.chest ? Math.max(0, POSE_FIT.frontM - m.fwd[s]) * 300 : 0)) * POSE_FIT.keepK;
}

const intrusionOf = (p: JointPose, s: 'l' | 'r') => (s === 'l' ? leftArmIntrusion(p) : leftArmIntrusion({ ...p, ...mirrorJoints(p) } as JointPose));

function fitSpine(p: JointPose, ts: FidelityTarget[]): JointPose | undefined {
  const mm0 = measures(p);
  const m0 = missOf(ts, mm0);
  if (m0 <= 0) return undefined;
  const keep = keepSpine(ts, mm0);
  const v0 = maxViolation({ spine: p.spine, chest: p.chest, neck: p.neck, head: p.head });
  // the arms ride on the trunk: a turn or bend that pushes a hand or elbow into the torso is not taken
  const iLim = (['l', 'r'] as const).map((s) => Math.max(intrusionOf(p, s), -0.02));
  const into = (q: JointPose) => Math.max(0, intrusionOf(q, 'l') - iLim[0]) + Math.max(0, intrusionOf(q, 'r') - iLim[1]);
  const cost = (x: number[]) => {
    const q = withTrunk(p, x, true);
    const v = maxViolation({ spine: q.spine, chest: q.chest, neck: q.neck, head: q.head });
    const m = measures(q);
    return missOf(ts, m) * 3 + keep(m) + Math.max(0, v - v0) * 20 + into(q) * 1500 + POSE_FIT.reg * Math.hypot(x[0], x[1], x[2]);
  };
  const r = search(cost, [0, 0, 0]);
  const q = withTrunk(p, r.x, true);
  const m1 = missOf(ts, measures(q));
  const v1 = maxViolation({ spine: q.spine, chest: q.chest, neck: q.neck, head: q.head });
  if (m0 - m1 < POSE_FIT.minGain || v1 > v0 + 0.5 || into(q) > 0.005) return undefined;
  return q;
}

// ---------- head ----------
function fitHead(p: JointPose, ts: FidelityTarget[]): JointPose | undefined {
  const m0 = missOf(ts, measures(p));
  if (m0 <= 0) return undefined;
  const v0 = maxViolation({ neck: p.neck, head: p.head });
  const at = (x: number[]) => ({ ...p, neck: [p.neck[0] + x[0] * 0.4, p.neck[1], p.neck[2]] as Euler, head: [p.head[0] + x[0] * 0.6, p.head[1], p.head[2]] as Euler });
  const cost = (x: number[]) => { const q = at(x); return missOf(ts, measures(q)) * 3 + Math.max(0, maxViolation({ neck: q.neck, head: q.head }) - v0) * 20 + POSE_FIT.reg * Math.abs(x[0]); };
  const r = search(cost, [0]);
  const q = at(r.x);
  if (m0 - missOf(ts, measures(q)) < POSE_FIT.minGain) return undefined;
  return q;
}

// ---------- arms ----------
const qa = new Quaternion(), qb = new Quaternion(), qc = new Quaternion();
const AX = new Vector3(1, 0, 0), AY = new Vector3(0, 1, 0), AZ = new Vector3(0, 0, 1);
/** The arm's shoulder swung by (x, y, z) deg about the chest's axes and twisted t deg about the upper arm; the elbow's flexion + f. */
function withArm(p: JointPose, s: 'l' | 'r', x: number[]): JointPose {
  const sh = `${s}_shoulder` as JointName, el = `${s}_elbow` as JointName;
  const q = eulerToQuat(p[sh]);
  qa.setFromAxisAngle(AX, x[0] * DEG).multiply(qb.setFromAxisAngle(AY, x[1] * DEG)).multiply(qc.setFromAxisAngle(AZ, x[2] * DEG));
  const nq = qa.clone().multiply(q).multiply(qb.setFromAxisAngle(AY, x[3] * DEG));
  const flex = Math.min(150, Math.max(0, -p[el][0] + x[4]));
  return { ...p, [sh]: quatToEuler(nq), [el]: [-flex, p[el][1], p[el][2]] } as JointPose;
}
const armViol = (p: JointPose, s: 'l' | 'r') => maxViolation({ [`${s}_shoulder`]: p[`${s}_shoulder` as JointName], [`${s}_elbow`]: p[`${s}_elbow` as JointName], [`${s}_wrist`]: p[`${s}_wrist` as JointName] });

function fitArm(p: JointPose, s: 'l' | 'r', ts: FidelityTarget[]): JointPose | undefined {
  const mm0 = measures(p);
  const m0 = missOf(ts, mm0);
  if (m0 <= 0) return undefined;
  const keep = keepArm(ts, mm0, s);
  const i0 = intrusionOf(p, s), v0 = armViol(p, s);
  const iLim = Math.max(i0, -0.02);
  const sh0 = eulerToQuat(p[`${s}_shoulder` as JointName]);
  const el0 = -p[`${s}_elbow` as JointName][0];
  const pen = (q: JointPose) => Math.max(0, intrusionOf(q, s) - iLim) * 1500 + Math.max(0, armViol(q, s) - v0) * 10;
  const reg = (q: JointPose) => {
    const a = eulerToQuat(q[`${s}_shoulder` as JointName]).angleTo(sh0) / DEG;
    return POSE_FIT.reg * (a + Math.abs(-q[`${s}_elbow` as JointName][0] - el0) * 0.6);
  };
  const costQ = (q: JointPose) => { const m = measures(q); return missOf(ts, m) * 3 + keep(m) + pen(q) + reg(q); };
  let best = search((x) => costQ(withArm(p, s, x)), [0, 0, 0, 0, 0]);
  let base = p;
  // seeds for a hand that must move far: two-bone IK placements (its height into the band, forward / side as the
  // targets say, at three reaches forward) and the elbow folded; each searched on from there
  for (const seed of [...ikSeeds(p, s, ts), withArm(p, s, [0, 0, 0, 0, 60]), withArm(p, s, [0, 0, 0, 0, 100])]) {
    const r2 = search((x) => costQ(withArm(seed, s, x)), [0, 0, 0, 0, 0], [8, 4, 2, 1]);
    if (r2.c < best.c - 1e-6) { best = r2; base = seed; }
  }
  const q = withArm(base, s, best.x);
  const m1 = missOf(ts, measures(q));
  if (m0 - m1 < POSE_FIT.minGain || pen(q) > 1e-6) return undefined;
  return q;
}

/** Placement goals of an arm's targets for the IK seed: the hand's height band's middle, forward / side / across. */
function ikSeeds(p: JointPose, s: 'l' | 'r', ts: FidelityTarget[]): JointPose[] {
  const arm = s === 'l' ? 'left_arm' : 'right_arm';
  const m = measures(p);
  const cur = handPlacementOf(p, arm);
  const f = fkFull(p, ZERO);
  const wy = f.pos[`${s}_wrist` as JointName].y;
  let dy = 0, fwd = cur.fwd, side = cur.side, any = false;
  for (const t of ts) {
    if (!t.miss || t.miss(m) <= 0) continue;
    if (t.kind === 'height') {
      // the miss in cm along the height: try the hand moved by it (sign from a probe)
      const up = t.miss({ ...m, y: { ...m.y, [`${s}_wrist`]: wy + 0.01 } });
      dy += (up < t.miss(m) ? 1 : -1) * (t.miss(m) / 100 + 0.02); any = true;
    } else if (t.kind === 'forward') { fwd = Math.max(fwd, 0.32); any = true; }
    else if (t.kind === 'side') { side = Math.max(side, 0.4); any = true; }
    else if (t.kind === 'across') { side = Math.min(side, 0.0); any = true; }
    else if (t.kind === 'shoulderLine') { side = 0.19; any = true; }
    // a forearm forward or a hand at the body: the hand in front of the hip, a little in from the elbow
    else if ((t.kind === 'forearm' && /forward/.test(t.text)) || t.kind === 'nearBody') { side = Math.min(side, 0.15); fwd = Math.min(Math.max(fwd, 0.16), 0.24); any = true; }
  }
  if (!any) return [];
  const out: JointPose[] = [];
  for (const fw of [...new Set([fwd, Math.max(fwd, 0.2), Math.max(fwd, 0.32)])]) {
    const r = placeHand(p, arm, { fwd: fw, height: wy + dy - f.pos.hips.y, side });
    if (r.err > 0.06) continue;
    const q = { ...p } as JointPose;
    for (const j of [`${s}_shoulder`, `${s}_elbow`] as JointName[]) q[j] = r.joints[j] as Euler;
    out.push(q);
  }
  return out;
}

// ---------- the beat ----------
export interface FitSkip { left_arm?: boolean; right_arm?: boolean; spine?: boolean; head?: boolean }
export interface FitResult { joints: JointPose; changed: string[] }

/**
 * The beat's pose fitted to its targets (FidelityTarget[] of the beat, judge/fidelity.ts scriptTargets): spine
 * (twistFitOn), head and arms (poseFitOn). `skip` keeps parts as they are (contacts, cycles, paths). Pure.
 */
export function fitPose(p0: JointPose, targets: readonly FidelityTarget[], skip: FitSkip = {}, sw = { spine: twistFitOn(), arms: poseFitOn() }): FitResult {
  let p = p0;
  const changed: string[] = [];
  // a part is fitted only when one of its targets fails its check (or misses a named amount): a pose that already does
  // what the words say keeps its own shape
  const of = (part: string) => {
    const ts = targets.filter((t) => t.part === part && t.miss);
    const m = measures(p);
    return ts.some((t) => !t.check(m) || (t.strict && t.miss!(m) > 0)) ? ts : [];
  };
  if (sw.spine && !skip.spine) {
    const q = fitSpine(p, of('spine'));
    if (q) { p = q; changed.push('spine'); }
  }
  if (sw.arms && !skip.head) {
    const q = fitHead(p, of('head'));
    if (q) { p = q; changed.push('head'); }
  }
  if (sw.arms) {
    const f = fkFull(p, ZERO);
    const together = f.pos.l_wrist.distanceTo(f.pos.r_wrist) < POSE_FIT.contact;
    for (const [part, s] of [['left_arm', 'l'], ['right_arm', 'r']] as const) {
      if (skip[part] || together) continue;
      const q = fitArm(p, s, of(part));
      if (q) { p = q; changed.push(part); }
    }
  }
  return { joints: p, changed };
}
