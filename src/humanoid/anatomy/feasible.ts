// Human-body feasibility (docs/anatomy.md): is a pose something a human body can do, and the smallest change that
// makes it one. Per joint (swing cone + twist for the shoulders and hips, hinges for elbows and knees, boxes for wrists
// and ankles, trunk and neck ranges summed over their segments); between keys (the per-joint slerp must stay feasible
// and must not sweep a hand through the body); and balance (centre of mass over the feet when both are planted).
//
// Pure, browser-safe (three math only). Every function returns its input unchanged when nothing is violated, so a
// feasible clip compiles byte-identically.
import { Quaternion, Vector3 } from 'three';
import { JOINTS, type Euler, type JointName, type Vec3 } from '../types.js';
import { FOOT_HEEL, FOOT_TOE, eulerToQuat, fk, quatToEuler, type JointPose } from '../skeleton.js';
import { centerOfMass, distToHull, type P2 } from '../judge/beats.js';
import { ANKLE, CERVICAL, HINGE, HIP_FLEX_KNEE_RELEASE, HIP_FLEX_KNEE_STRAIGHT, KNEE_TWIST_FLEXED, SHOULDER_POLE, TRUNK, WRIST, maxElev, twistRange } from './limits.js';
import { ballOf, composeJoint, decomposeJoint, dirFrom, type BallJoint, type SwingTwist } from './swing.js';

/** Global switch (A/B and the "before" counts): env HUMANOID_ANATOMY=0 turns the projection off in Node scripts. */
export const ANATOMY = { enabled: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ANATOMY !== '0' };

export type ViolationKind = 'swing' | 'twist' | 'hinge' | 'off_axis' | 'range' | 'trunk' | 'neck';
export interface Violation {
  joint: JointName;
  kind: ViolationKind;
  /** Degrees beyond the limit. */
  excess: number;
  msg: string;
}

const r0 = (x: number) => Math.round(x);
const sideOf = (j: JointName) => (j.startsWith('r_') ? 'right' : j.startsWith('l_') ? 'left' : '');
const nice = (j: JointName) => `${sideOf(j)} ${j.replace(/^[lr]_/, '')}`.trim();

/** Effective max elevation of a ball joint (the hip's flexion is capped by the hamstrings when the knee is straight). */
function elevCap(kind: BallJoint, plane: number, kneeBend = 90): number {
  const m = maxElev(kind, plane);
  if (kind !== 'hip' || Math.abs(plane) > 60 || kneeBend >= HIP_FLEX_KNEE_RELEASE) return m;
  const cap = HIP_FLEX_KNEE_STRAIGHT + (m - HIP_FLEX_KNEE_STRAIGHT) * Math.max(0, kneeBend) / HIP_FLEX_KNEE_RELEASE;
  return Math.min(m, cap);
}
const swingOk = (kind: BallJoint, st: SwingTwist, knee: number) => st.elev <= elevCap(kind, st.plane, knee) || (kind === 'shoulder' && st.elev >= SHOULDER_POLE);

function ballViolations(j: JointName, e: Euler, knee: number, tol: number, out: Violation[]): void {
  const b = ballOf(j)!;
  const st = decomposeJoint(j, e)!;
  const cap = elevCap(b.kind, st.plane, knee);
  if (!swingOk(b.kind, st, knee) && st.elev - cap > tol) {
    // excess = angular distance to the nearest feasible direction (continuous across the overhead cap)
    const ex = (nearestSwing(b.kind, st, knee).angleTo(st.d) * 180) / Math.PI;
    const dir = Math.abs(st.plane) < 45 ? 'forward' : Math.abs(st.plane) > 135 ? 'back' : st.plane > 0 ? 'out to the side' : 'across the body';
    if (ex > tol) out.push({ joint: j, kind: 'swing', excess: ex, msg: `${nice(j)} raised ${r0(st.elev)} deg ${dir} (${r0(ex)} deg past what the joint reaches)` });
  }
  const [lo, hi] = twistRange(b.kind, st.elev);
  if (st.twist > hi + tol) out.push({ joint: j, kind: 'twist', excess: st.twist - hi, msg: `${nice(j)} rotated ${r0(st.twist - hi)} deg past its internal-rotation limit` });
  if (st.twist < lo - tol) out.push({ joint: j, kind: 'twist', excess: lo - st.twist, msg: `${nice(j)} rotated ${r0(lo - st.twist)} deg past its external-rotation limit` });
}

function boxViolations(j: JointName, e: Euler, box: typeof WRIST, tol: number, out: Violation[]): void {
  const m = j.startsWith('r_') ? -1 : 1;
  const v: Euler = [e[0], m * e[1], m * e[2]];
  const ax = ['flexion', 'twist', 'deviation'];
  v.forEach((x, i) => {
    if (x > box[i].hi + tol) out.push({ joint: j, kind: 'range', excess: x - box[i].hi, msg: `${nice(j)} ${ax[i]} ${r0(x)} deg (max ${box[i].hi})` });
    if (x < box[i].lo - tol) out.push({ joint: j, kind: 'range', excess: box[i].lo - x, msg: `${nice(j)} ${ax[i]} ${r0(x)} deg (min ${box[i].lo})` });
  });
}

const Y180 = new Quaternion(0, 1, 0, 0);
/**
 * A hyperextended hinge with its ball joint twisted ~180 deg past its range is the SAME bone geometry as a slightly
 * flexed hinge with the twist turned back by 180 (retargeted mocap flips the bend plane this way when an elbow or knee
 * goes a little past straight). Returns the pose in that canonical form (the hand / foot keeps its world orientation),
 * or the input when no limb needs it.
 */
export function canonicalHinges<T extends Partial<JointPose>>(p: T): T {
  let out = p;
  for (const s of ['l', 'r'] as const) {
    for (const [ball, hinge, distal, sign, lim] of [[`${s}_shoulder`, `${s}_elbow`, `${s}_wrist`, 1, HINGE.elbow], [`${s}_hip`, `${s}_knee`, `${s}_ankle`, -1, HINGE.knee]] as const) {
      const eb = p[ball as JointName], eh = p[hinge as JointName];
      if (!eb || !eh) continue;
      const hyper = sign * eh[0]; // degrees past straight
      if (hyper <= -lim.flex.lo) continue;
      const st = decomposeJoint(ball as JointName, eb)!;
      const [lo, hi] = twistRange(ballOf(ball as JointName)!.kind, st.elev);
      const flipped = st.twist > 0 ? st.twist - 180 : st.twist + 180;
      const dist = (t: number) => Math.max(0, lo - t, t - hi);
      if (dist(flipped) >= dist(st.twist)) continue;
      if (out === p) out = { ...p };
      (out as Partial<JointPose>)[ball as JointName] = composeJoint(ball as JointName, st.d, flipped);
      (out as Partial<JointPose>)[hinge as JointName] = [-eh[0], 0, 0];
      const ed = p[distal as JointName];
      if (ed) (out as Partial<JointPose>)[distal as JointName] = quatToEuler(Y180.clone().invert().multiply(eulerToQuat(ed)));
    }
  }
  return out;
}

/** Every anatomical violation of a pose beyond `tol` degrees (empty = feasible). */
export function jointViolations(p0: Partial<JointPose>, tol = 0.5): Violation[] {
  const p = canonicalHinges(p0);
  const out: Violation[] = [];
  for (const s of ['l', 'r'] as const) {
    const sh = `${s}_shoulder` as JointName, el = `${s}_elbow` as JointName, wr = `${s}_wrist` as JointName;
    const hp = `${s}_hip` as JointName, kn = `${s}_knee` as JointName, an = `${s}_ankle` as JointName;
    const knee = p[kn]?.[0] ?? 0;
    if (p[sh]) ballViolations(sh, p[sh]!, 90, tol, out);
    if (p[hp]) ballViolations(hp, p[hp]!, knee, tol, out);
    for (const [hj, kind, flex] of [[el, 'elbow', -(p[el]?.[0] ?? 0)], [kn, 'knee', knee]] as const) {
      const e = p[hj];
      if (!e) continue;
      const h = HINGE[kind];
      if (flex > h.flex.hi + tol) out.push({ joint: hj, kind: 'hinge', excess: flex - h.flex.hi, msg: `${nice(hj)} bent ${r0(flex)} deg (max ${h.flex.hi})` });
      if (flex < h.flex.lo - tol) out.push({ joint: hj, kind: 'hinge', excess: h.flex.lo - flex, msg: `${nice(hj)} hyperextended ${r0(-flex)} deg` });
      const twistOk = kind === 'knee' ? KNEE_TWIST_FLEXED * Math.min(1, Math.max(0, flex) / 90) : 0;
      const off = Math.max(Math.abs(e[1]) - twistOk, Math.abs(e[2]));
      if (off > h.offAxis + tol) out.push({ joint: hj, kind: 'off_axis', excess: off - h.offAxis, msg: `${nice(hj)} bends sideways or twists ${r0(off)} deg (a hinge)` });
    }
    if (p[wr]) boxViolations(wr, p[wr]!, WRIST, tol, out);
    if (p[an]) boxViolations(an, p[an]!, ANKLE, tol, out);
  }
  for (const [a, b, lim, kind] of [['spine', 'chest', TRUNK, 'trunk'], ['neck', 'head', CERVICAL, 'neck']] as const) {
    const ea = p[a], eb = p[b];
    if (!ea || !eb) continue;
    const flex = ea[0] + eb[0], twist = ea[1] + eb[1], side = ea[2] + eb[2];
    const name = kind === 'trunk' ? 'torso' : 'neck';
    if (flex > lim.flex.hi + tol) out.push({ joint: a, kind, excess: flex - lim.flex.hi, msg: `${name} bent forward ${r0(flex)} deg (max ${lim.flex.hi})` });
    if (flex < lim.flex.lo - tol) out.push({ joint: a, kind, excess: lim.flex.lo - flex, msg: `${name} bent back ${r0(-flex)} deg (max ${-lim.flex.lo})` });
    if (Math.abs(twist) > lim.twist + tol) out.push({ joint: a, kind, excess: Math.abs(twist) - lim.twist, msg: `${name} twisted ${r0(Math.abs(twist))} deg (max ${lim.twist})` });
    if (Math.abs(side) > lim.side + tol) out.push({ joint: a, kind, excess: Math.abs(side) - lim.side, msg: `${name} bent sideways ${r0(Math.abs(side))} deg (max ${lim.side})` });
  }
  return out;
}

/** Largest violation (deg) of a pose, 0 when feasible. */
export const maxViolation = (p: Partial<JointPose>, tol = 0.5) => jointViolations(p, tol).reduce((m, v) => Math.max(m, v.excess), 0);

// ---------------------------------------------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------------------------------------------
const PLANE_STEP = 2;
/** Nearest feasible bone direction (minimal angular change) for a ball joint, left convention. */
function nearestSwing(kind: BallJoint, st: SwingTwist, knee: number): Vector3 {
  let best = st.d, bestA = Infinity;
  const consider = (v: Vector3) => {
    const a = v.angleTo(st.d);
    if (a < bestA) { bestA = a; best = v; }
  };
  for (let p = -180; p < 180; p += PLANE_STEP) consider(dirFrom(Math.max(0, elevCap(kind, p, knee) - 0.05), p));
  if (kind === 'shoulder') consider(dirFrom(SHOULDER_POLE + 0.05, st.plane));
  // refine around the best plane
  const st2 = { plane: Math.atan2(best.x, best.z) * 180 / Math.PI };
  for (let p = st2.plane - PLANE_STEP; p <= st2.plane + PLANE_STEP; p += 0.25) consider(dirFrom(Math.max(0, elevCap(kind, ((p + 540) % 360) - 180, knee) - 0.05), p));
  return best;
}

function projectBall(j: JointName, e: Euler, knee: number): Euler {
  const b = ballOf(j)!;
  const st = decomposeJoint(j, e)!;
  let d = st.d, elev = st.elev;
  let changed = false;
  if (!swingOk(b.kind, st, knee)) {
    d = nearestSwing(b.kind, st, knee);
    elev = Math.acos(Math.max(-1, Math.min(1, -d.y))) * 180 / Math.PI;
    changed = true;
  }
  const [lo, hi] = twistRange(b.kind, elev);
  const tw = Math.min(hi, Math.max(lo, st.twist));
  if (tw !== st.twist) changed = true;
  return changed ? composeJoint(j, d, tw) : e;
}

const clampN = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
function projectBox(j: JointName, e: Euler, box: typeof WRIST): Euler {
  const m = j.startsWith('r_') ? -1 : 1;
  const out: Euler = [clampN(e[0], box[0].lo, box[0].hi), m * clampN(m * e[1], box[1].lo, box[1].hi), m * clampN(m * e[2], box[2].lo, box[2].hi)];
  return out[0] === e[0] && out[1] === e[1] && out[2] === e[2] ? e : out.map((x) => x + 0) as Euler;
}

/** Split an excess over two segments in proportion to how much each contributes in that direction. */
function shrinkSum(a: number, b: number, lo: number, hi: number): [number, number] {
  const s = a + b;
  const target = clampN(s, lo, hi);
  if (target === s) return [a, b];
  const ex = s - target;
  const wa = Math.sign(a) === Math.sign(ex) ? Math.abs(a) : 0, wb = Math.sign(b) === Math.sign(ex) ? Math.abs(b) : 0;
  const w = wa + wb || 1;
  return [a - (ex * (wa || (wb ? 0 : 0.5))) / w, b - (ex * (wb || (wa ? 0 : 0.5))) / w];
}

/**
 * Minimal-change projection into the feasible set: ball joints keep their twist and move their swing to the nearest
 * point of the cone (then clamp the twist), hinges drop their off-axis components and clamp their bend, boxes clamp,
 * trunk / neck excess is taken out of the segments that bend that way. Returns the input object when it is feasible.
 */
export function projectFeasible<T extends Partial<JointPose>>(p: T, tol = 0.5): T {
  if (!ANATOMY.enabled) return p;
  if (!jointViolations(p, tol).length) return p;
  const out = { ...canonicalHinges(p) } as T;
  const set = (j: JointName, e: Euler) => { if (e !== out[j]) (out as Partial<JointPose>)[j] = e.map((x) => Math.round(x * 1000) / 1000 + 0) as Euler; };
  for (const s of ['l', 'r'] as const) {
    const el = `${s}_elbow` as JointName, kn = `${s}_knee` as JointName;
    if (out[el]) {
      const e = out[el]!;
      const x = clampN(e[0], -HINGE.elbow.flex.hi, -HINGE.elbow.flex.lo);
      if (x !== e[0] || e[1] || e[2]) set(el, [x, 0, 0]);
    }
    if (out[kn]) {
      const e = out[kn]!;
      const x = clampN(e[0], HINGE.knee.flex.lo, HINGE.knee.flex.hi);
      const tw = KNEE_TWIST_FLEXED * Math.min(1, Math.max(0, x) / 90);
      const y = clampN(e[1], -tw, tw);
      if (x !== e[0] || y !== e[1] || e[2]) set(kn, [x, y, 0]);
    }
    const knee = out[kn]?.[0] ?? 0;
    for (const j of [`${s}_shoulder`, `${s}_hip`] as JointName[]) if (out[j]) set(j, projectBall(j, out[j]!, j.endsWith('hip') ? knee : 90));
    for (const [j, box] of [[`${s}_wrist`, WRIST], [`${s}_ankle`, ANKLE]] as const) if (out[j as JointName]) set(j as JointName, projectBox(j as JointName, out[j as JointName]!, box));
  }
  for (const [a, b, lim] of [['spine', 'chest', TRUNK], ['neck', 'head', CERVICAL]] as const) {
    const ea = out[a], eb = out[b];
    if (!ea || !eb) continue;
    const [fa, fb] = shrinkSum(ea[0], eb[0], lim.flex.lo, lim.flex.hi);
    const [ta, tb] = shrinkSum(ea[1], eb[1], -lim.twist, lim.twist);
    const [sa, sb] = shrinkSum(ea[2], eb[2], -lim.side, lim.side);
    if (fa !== ea[0] || ta !== ea[1] || sa !== ea[2]) set(a, [fa, ta, sa]);
    if (fb !== eb[0] || tb !== eb[1] || sb !== eb[2]) set(b, [fb, tb, sb]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Paths between keys
// ---------------------------------------------------------------------------------------------------------------
const qa = new Quaternion(), qb = new Quaternion();
/** Per-joint shortest-path slerp, unclamped (what the sampler plays between two keys). */
export function slerpJoints(a: JointPose, b: JointPose, u: number): JointPose {
  const out = {} as JointPose;
  for (const j of JOINTS) {
    if (a[j] === b[j] || (a[j][0] === b[j][0] && a[j][1] === b[j][1] && a[j][2] === b[j][2])) { out[j] = a[j]; continue; }
    eulerToQuat(a[j], qa);
    eulerToQuat(b[j], qb);
    out[j] = quatToEuler(qa.clone().slerp(qb, u));
  }
  return out;
}

export interface PathCheck { ok: boolean; u?: number; violations?: Violation[]; intrusion?: { side: 'l' | 'r'; depth: number } }
/** Interior samples checked along a key-to-key slerp. */
export const PATH_SAMPLES = [0.2, 0.4, 0.5, 0.6, 0.8];

/**
 * Does the per-joint slerp from a to b stay feasible? Joint ranges at the interior samples (tolerance `tol`) and, with
 * `intrusion`, the hands / elbows must not sweep through the torso or head deeper than the end keys do.
 */
export function pathFeasible(a: JointPose, b: JointPose, opts: { tol?: number; intrusion?: (j: JointPose, side: 'l' | 'r') => number } = {}): PathCheck {
  const tol = opts.tol ?? 2;
  const ends = opts.intrusion ? (['l', 'r'] as const).map((s) => Math.max(opts.intrusion!(a, s), opts.intrusion!(b, s))) : [];
  for (const u of PATH_SAMPLES) {
    const m = slerpJoints(a, b, u);
    const v = jointViolations(m, tol);
    if (v.length) return { ok: false, u, violations: v };
    if (opts.intrusion) {
      for (const [i, s] of (['l', 'r'] as const).entries()) {
        const d = opts.intrusion(m, s);
        if (d > 0.02 && d > ends[i] + 0.01) return { ok: false, u, intrusion: { side: s, depth: d } };
      }
    }
  }
  return { ok: true };
}

/**
 * The anatomical in-between of two poses at u: ball joints interpolate their bone direction (great-circle) and their
 * twist (linearly, through the feasible interval: a quaternion slerp takes the short way round, which for two twists
 * near opposite limits is through the impossible back half of the rotation), everything else slerps; then projected.
 */
export function anatomicalBlend(a: JointPose, b: JointPose, u: number, tol = 0.5, opts?: { detour?: boolean }): JointPose {
  const out = slerpJoints(a, b, u);
  for (const j of JOINTS) {
    const ba = ballOf(j);
    if (!ba || out[j] === a[j]) continue;
    const sa = decomposeJoint(j, a[j])!, sb = decomposeJoint(j, b[j])!;
    const m = opts?.detour && ba.kind === 'shoulder' ? shoulderDetour(sa.d, sb.d) : undefined;
    let d: Vector3;
    if (m) {
      // around the cone's edge: two great-circle arcs through the detour direction, by angle travelled
      const l1 = sa.d.angleTo(m), l2 = m.angleTo(sb.d), s = u * (l1 + l2);
      d = s <= l1 ? arcPoint(sa.d, m, l1 > 1e-9 ? s / l1 : 1) : arcPoint(m, sb.d, l2 > 1e-9 ? (s - l1) / l2 : 1);
    } else {
      const ang = sa.d.angleTo(sb.d);
      d = ang < 1e-6 ? sa.d.clone() : sa.d.clone().multiplyScalar(Math.sin((1 - u) * ang) / Math.sin(ang)).add(sb.d.clone().multiplyScalar(Math.sin(u * ang) / Math.sin(ang)));
      if (d.lengthSq() < 1e-9) continue; // opposite directions: keep the slerp
    }
    out[j] = composeJoint(j, d.normalize(), sa.twist + (sb.twist - sa.twist) * u);
  }
  return ANATOMY.enabled ? projectFeasible(out, tol) : out;
}

/**
 * Arm paths (docs/gen-bench.md "Arm paths"): the great circle between two feasible upper-arm directions can cross the
 * part of the sphere no shoulder reaches: an arm going from low in front up overhead, both ends a little across the
 * midline, swings straight across the chest at shoulder height (elevation 75-145 deg in the across-the-body plane,
 * capped at 30-110). The per-frame projection then holds the arm on the cone's edge near the start and lets go of it
 * near the end: the hand jumped 0.9 m in one frame (celebrate_win, 27 m/s). With the detour, such a swing goes round
 * the edge instead, through the feasible direction with the shortest total path whose two arcs stay feasible (a raise
 * through the front or the side, as people do). HUMANOID_ARM_PATH=0 (read at call time) restores the great
 * circle. Only callers that ask for it (generic clips, compile.ts) take the detour.
 */
export const armPathOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ARM_PATH !== '0';
const ARC_CHECKS = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
/** Great-circle point between unit vectors p and q at fraction f (p when they coincide). */
function arcPoint(p: Vector3, q: Vector3, f: number): Vector3 {
  const ang = p.angleTo(q);
  if (ang < 1e-6) return p.clone();
  const s = Math.sin(ang);
  if (s < 1e-6) return p.clone();
  return p.clone().multiplyScalar(Math.sin((1 - f) * ang) / s).add(q.clone().multiplyScalar(Math.sin(f * ang) / s)).normalize();
}
/** The upper-arm direction is inside the shoulder's cone, `margin` deg inside its edge. */
function shoulderDirOk(d: Vector3, margin = 0): boolean {
  const elev = Math.acos(Math.max(-1, Math.min(1, -d.y))) * 180 / Math.PI;
  if (elev >= SHOULDER_POLE + margin) return true;
  return elev <= maxElev('shoulder', Math.atan2(d.x, d.z) * 180 / Math.PI) - margin;
}
const arcOk = (p: Vector3, q: Vector3, tol: number) => ARC_CHECKS.every((f) => shoulderDirOk(arcPoint(p, q, f), -tol));
const detourCache = new Map<string, Vector3 | null>();
/** The detour direction for an upper-arm swing da -> db whose great circle leaves the cone (undefined: none needed / found). */
export function shoulderDetour(da: Vector3, db: Vector3): Vector3 | undefined {
  if (!armPathOn() || da.angleTo(db) < 0.35) return undefined;
  const key = [da.x, da.y, da.z, db.x, db.y, db.z].map((x) => x.toFixed(5)).join(',');
  const hit = detourCache.get(key);
  if (hit !== undefined) return hit ?? undefined;
  let best: Vector3 | undefined;
  if (!arcOk(da, db, 2)) {
    const cands: { m: Vector3; c: number }[] = [];
    for (let e = 10; e <= 170; e += 10) for (let p = -180; p < 180; p += 10) {
      const m = dirFrom(e, p);
      if (shoulderDirOk(m, 5)) cands.push({ m, c: da.angleTo(m) + m.angleTo(db) });
    }
    cands.sort((x, y) => x.c - y.c);
    best = cands.find((x) => arcOk(da, x.m, 2) && arcOk(x.m, db, 2))?.m;
  }
  if (detourCache.size > 4096) detourCache.clear();
  detourCache.set(key, best ?? null);
  return best;
}

/**
 * A planned in-between path a -> b (gait.ts planGait's upper-body blend, compile.ts planJump's upper body to the apex):
 * undefined where the per-joint slerp stays possible (the caller keeps it), else the anatomical in-between. Those
 * frames are dense 'pose' keys, so a slerp taking the short way round (an arm swung behind the back, point_back /
 * swing_back, going overhead or forward: 50-90 deg past the shoulder's internal rotation) was projected frame by frame
 * by the final pass, which popped the arm and recorded the in-between as an impossible decided pose (Tier 1's
 * anatomically_impossible: "spike a volleyball", docs/sport.md). Off with HUMANOID_SPIKE=0 (the old slerp).
 */
export const BLEND_PATH = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SPIKE !== '0', tol: 10 };
export function blendPath(a: JointPose, b: JointPose, opts?: { detour?: boolean }): ((u: number) => JointPose) | undefined {
  if (opts?.detour && armPathOn() && ANATOMY.enabled) {
    // arm paths (a generic clip's jump, docs/gen-bench.md "Arm paths"): an upper-arm swing whose great circle crosses
    // the shoulder's cone goes round it, also when the in-between passes the looser BLEND_PATH tolerance (the frames'
    // final projection otherwise jumps the arm across the cone: monkey's hop "bounces upright with both arms raised",
    // 1.1 m of wrist in 63 ms)
    const sw = (['l_shoulder', 'r_shoulder'] as const).some((j) => {
      const sa = decomposeJoint(j, a[j]), sb = decomposeJoint(j, b[j]);
      return !!(sa && sb && shoulderDetour(sa.d, sb.d));
    });
    if (sw || !pathFeasible(a, b, { tol: 2 }).ok) return (u: number) => (u <= 0 ? { ...a } : u >= 1 ? { ...b } : anatomicalBlend(a, b, u, 0.5, { detour: true }));
  }
  if (!BLEND_PATH.on || !ANATOMY.enabled || pathFeasible(a, b, { tol: BLEND_PATH.tol }).ok) return undefined;
  return (u: number) => (u <= 0 ? { ...a } : u >= 1 ? { ...b } : anatomicalBlend(a, b, u));
}

/**
 * Via-keys (as fractions of the segment, with poses) that keep the a -> b path feasible: the anatomical midpoint of
 * any infeasible segment, recursively (at most 2^depth - 1 keys). Empty when the straight path is already feasible.
 */
export function viaKeys(a: JointPose, b: JointPose, depth = 3, tol = 2, opts?: { detour?: boolean }): { u: number; joints: JointPose }[] {
  if (!ANATOMY.enabled || depth <= 0 || pathFeasible(a, b, { tol }).ok) return [];
  const mid = anatomicalBlend(a, b, 0.5, tol / 4, opts);
  const left = viaKeys(a, mid, depth - 1, tol, opts).map((k) => ({ u: k.u / 2, joints: k.joints }));
  const right = viaKeys(mid, b, depth - 1, tol, opts).map((k) => ({ u: 0.5 + k.u / 2, joints: k.joints }));
  return [...left, { u: 0.5, joints: mid }, ...right];
}

// ---------------------------------------------------------------------------------------------------------------
// Balance
// ---------------------------------------------------------------------------------------------------------------
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
/** A heel / toe within this of the lowest contact is on the floor (m). */
export const PLANTED_TOL = 0.02;

export interface BalanceInfo {
  /** Both feet touch the floor (heel or toe). */
  bothPlanted: boolean;
  /** Distance (m) of the floor-projected centre of mass outside the support polygon of the floor contacts (0 = inside). */
  outside: number;
  com: Vec3;
}

/** Centre of mass vs the support polygon of the heels / toes on the floor (body frame). */
export function balanceOf(p: JointPose): BalanceInfo {
  const w = fk(p, ZERO) as Record<JointName, Vec3>;
  const com = centerOfMass({ t: 0, world: w, root: ZERO } as never);
  const pts: { s: 'l' | 'r'; p: Vector3 }[] = [];
  for (const s of ['l', 'r'] as const) {
    const q = new Quaternion();
    for (const j of ['hips', `${s}_hip`, `${s}_knee`, `${s}_ankle`] as JointName[]) q.multiply(eulerToQuat(p[j]));
    const a = new Vector3(...w[`${s}_ankle`]);
    for (const c of [FOOT_HEEL, FOOT_TOE]) pts.push({ s, p: new Vector3(...c).applyQuaternion(q).add(a) });
  }
  const lo = Math.min(...pts.map((x) => x.p.y));
  const on = pts.filter((x) => x.p.y <= lo + PLANTED_TOL);
  const hull: P2[] = on.map((x) => [x.p.x, x.p.z]);
  // a foot flat on the floor is a strip about 9 cm wide, not a line
  for (const x of on) hull.push([x.p.x + 0.045, x.p.z], [x.p.x - 0.045, x.p.z]);
  return { bothPlanted: on.some((x) => x.s === 'l') && on.some((x) => x.s === 'r'), outside: Math.max(0, distToHull([com[0], com[2]], hull)), com };
}
