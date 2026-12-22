// Hand-to-face contact solve (docs/handface.md). A face-touch arm pose (face.ts FACE_TOUCH: cover_face, hand_to_mouth,
// hand_on_chin, hand_to_forehead, hand_to_ear, salute, scratch_head) authored as joint angles lands its hand wherever
// the head of THAT beat is not: a slumped chest, a head looking up / down / tilted or a lean moves the face by 10-20 cm,
// and the hand hovers or goes through the skull. Here the arm is solved onto the face instead:
//   1. the head meets the hand: neck + head pitch down / roll toward the hand by the touch's small amounts
//   2. the hand's orientation: palm toward the face (palm touches), fingers across / up; tips touches keep the pose's wrist
//   3. two-bone IK (anatomy/reach.ts armIK) for the wrist position that puts the touching hand point (palm centre or
//      fingertips) on the face point, standing off the surface by the hand's half thickness; the elbow's swivel is the
//      one with the least joint-range violation, elbow / forearm intrusion into the head and torso, and contact error
// The right arm solves the mirror image (left convention) and is mirrored back. Pure, deterministic, browser-safe.
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { BeatDecision, BodyPart, Euler, JointName, PoseKey } from './types.js';
import { clampEuler, eulerToQuat, fkFull, groundOffset, quatToEuler, type JointPose } from './skeleton.js';
import { getPose, mirrorJoints } from './poses.js';
import { armIK } from './anatomy/reach.js';
import { maxViolation, projectFeasible } from './anatomy/feasible.js';
import { FACE_TOUCH, FINGERTIP, PALM, facePoint, headDepth, headNormal, measureTouch, worldOf, FACE_POINTS, type FaceTouch } from './face.js';

const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const SWIVELS = Array.from({ length: 19 }, (_, i) => -90 + i * 10);
const TORSO_R = 0.13;

function mirrorPose(p: JointPose): JointPose {
  return { ...p, ...mirrorJoints(p) } as JointPose;
}

/** Neck + head with the touch's "head meets the hand" lean added, scaled by w (left hand; the right mirrors roll). */
const EAR_TILT_MAX = 10;
/** The elbow opens this much (deg) on the key the hand leaves the face from (the next beat's anticipation). */
const LEAVE_DEG = 30;

export function headIntoHand(p: JointPose, t: FaceTouch, side: 'l' | 'r', w = 1): Pick<JointPose, 'neck' | 'head'> {
  const roll = (side === 'l' ? -1 : 1) * t.headRoll * w, pitch = t.headPitch * w;
  // an ear the head is tilted down toward sits on the shoulder, inside the elbow's fold (the hand cannot get there):
  // the head comes up out of the tilt to ~10 deg and the hand meets it (a 'listen' beat often adds tilt_right)
  const toward = (side === 'l' ? -1 : 1) * (p.neck[2] + p.head[2]);
  const keep = t.spot === 'ear' && toward > EAR_TILT_MAX ? 1 - w * (1 - EAR_TILT_MAX / toward) : 1;
  const add = (e: Euler, k: number): Euler => [e[0] + pitch * k, e[1], e[2] * keep + roll * k];
  return { neck: clampEuler('neck', add(p.neck, 0.4)), head: clampEuler('head', add(p.head, 0.6)) };
}

/** Desired world rotation of the LEFT hand (wrist frame) for a palm touch: palm into the face, fingers up / across. */
function palmFrame(f: ReturnType<typeof fkFull>, t: FaceTouch): Quaternion {
  const hq = f.rot.head;
  const p = FACE_POINTS[t.spot];
  const n = headNormal(p).applyQuaternion(hq); // outward, world
  const up = new Vector3(0, 1, 0).applyQuaternion(hq);
  const fwd = new Vector3(0, 0, 1).applyQuaternion(hq);
  const across = new Vector3(-1, 0, 0).applyQuaternion(hq); // toward the other side of the face (left hand)
  // palm normal (direction the palm faces) and preferred finger direction per spot
  let palm: Vector3, pref: Vector3;
  if (t.spot === 'ear') { palm = fwd.clone(); pref = up.clone(); }                         // cupped behind the ear
  else if (t.spot === 'chin') { palm = fwd.clone().negate(); pref = up.clone().add(across.clone().multiplyScalar(0.3)); } // palm to the jaw, fingers up the cheek
  else if (t.spot === 'forehead') { palm = n.clone().negate(); pref = up.clone().multiplyScalar(0.7).add(across.clone().multiplyScalar(0.7)); }
  else { palm = n.clone().negate(); pref = across.clone().add(up.clone().multiplyScalar(0.35)); } // mouth / face: fingers across
  const fingers = pref.sub(palm.clone().multiplyScalar(pref.dot(palm))).normalize();
  // left hand: local -X = palm, local -Y = fingers, Z = X x Y (thumb)
  const X = palm.clone().negate(), Y = fingers.clone().negate();
  const Z = new Vector3().crossVectors(X, Y).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(X, Y, Z));
}

const _q = new Quaternion(), _h = new Quaternion();
/**
 * Wrist angles (within the wrist's range) turning the hand as close as it gets to `desired` (world), by coordinate
 * descent from `start`: deterministic and continuous in its inputs (a clamp of the exact Euler flips between two
 * representations when the target is out of range, and the palm would flip between frames).
 */
export function wristToward(elbowRot: Quaternion, desired: Quaternion, start: Euler): Euler {
  const cost = (e: Euler) => { _h.copy(elbowRot).multiply(eulerToQuat(e, _q)); return 1 - Math.abs(_h.dot(desired)); };
  let cur = clampEuler('l_wrist', start);
  let c = cost(cur);
  for (const step of [24, 12, 6, 3, 1.5]) {
    for (let it = 0, moved = true; moved && it < 8; it++) {
      moved = false;
      for (let ax = 0; ax < 3; ax++) for (const d of [step, -step]) {
        const e = [...cur] as Euler;
        e[ax] += d;
        const ce = clampEuler('l_wrist', e);
        const cc = cost(ce);
        if (cc < c - 1e-9) { cur = ce; c = cc; moved = true; }
      }
    }
  }
  return cur.map((x) => Math.round(x * 100) / 100) as Euler;
}

export interface FaceSolve {
  /** Arm joints (shoulder, elbow, wrist) for the side solved. */
  arm: Partial<Record<JointName, Euler>>;
  swivel: number;
  /** Hand point to target (m) after the solve. */
  err: number;
  pen: number;
}

/** Solve the LEFT arm of pose p onto touch t (p's head as it is). */
function solveLeft(p: JointPose, t: FaceTouch, wrist0: Euler, shift = 0, swivels: readonly number[] = SWIVELS): FaceSolve {
  const f = fkFull(p, ZERO);
  const target = worldOf(f, 'head', facePoint(t, 'l').add(new Vector3(shift, 0, 0)));
  const chestInv = f.rot.chest.clone().invert();
  const handPt = new Vector3(...(t.hand === 'palm' ? PALM : FINGERTIP));
  const desired = t.hand === 'palm' ? palmFrame(f, t) : undefined;
  const POLE = new Vector3(...t.pole).normalize();
  let best: (FaceSolve & { cost: number }) | undefined;
  for (const s of swivels) {
    let wrist = wrist0;
    let wTarget = target.clone().sub(handPt.clone().applyQuaternion(desired ?? f.rot.l_elbow)); // first guess
    let arm: Partial<Record<JointName, Euler>> = {};
    for (let it = 0; it < 4; it++) {
      const local = wTarget.clone().sub(f.pos.l_shoulder).applyQuaternion(chestInv);
      arm = armIK(local, POLE, s, wrist);
      const g = fkFull({ ...p, ...arm } as JointPose, ZERO);
      if (desired) wrist = wristToward(g.rot.l_elbow, desired, wrist);
      const handQ = g.rot.l_elbow.clone().multiply(eulerToQuat(wrist));
      wTarget = target.clone().sub(handPt.clone().applyQuaternion(handQ));
      arm = { ...arm, l_wrist: wrist };
    }
    arm = { ...arm, ...(armIK(wTarget.clone().sub(f.pos.l_shoulder).applyQuaternion(chestInv), POLE, s, wrist)) };
    const full = { ...p, ...arm } as JointPose;
    const viol = maxViolation({ l_shoulder: arm.l_shoulder, l_elbow: arm.l_elbow, l_wrist: arm.l_wrist });
    const g = fkFull(full, ZERO);
    // elbow and the upper forearm must stay out of the head and torso (the hand itself touches the face)
    const top = g.pos.chest.clone().lerp(g.pos.neck, 0.4);
    let intr = -Infinity;
    for (const u of [0, 0.3, 0.55]) {
      const q = g.pos.l_elbow.clone().lerp(g.pos.l_wrist, u);
      intr = Math.max(intr, headDepth(g, q), TORSO_R - segDist(q, g.pos.hips, top));
    }
    const m = measureTouch(full, ZERO, 'l', t, g);
    const cost = viol * 2 + Math.max(0, intr + 0.01) * 400 + Math.max(0, m.pen - 0.015) * 600 + m.err * 300 + Math.abs(s) / 15;
    if (!best || cost < best.cost) best = { arm, swivel: s, err: m.err, pen: m.pen, cost };
  }
  const b = best!;
  const proj = projectFeasible({ ...p, ...b.arm } as JointPose);
  const arm = { l_shoulder: proj.l_shoulder, l_elbow: proj.l_elbow, l_wrist: clampEuler('l_wrist', proj.l_wrist) };
  const m = measureTouch({ ...p, ...arm }, ZERO, 'l', t);
  return { arm, swivel: b.swivel, err: m.err, pen: m.pen };
}

/** Both hands on one central spot (both hands over the mouth / face): each lands this far toward its own side (m). */
const TWO_HAND_SHIFT = 0.035;
const CENTRAL = new Set(['face', 'mouth', 'chin', 'forehead']);

function segDist(p: Vector3, a: Vector3, b: Vector3): number {
  const ab = b.clone().sub(a);
  const u = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / (ab.lengthSq() || 1)));
  return p.distanceTo(a.clone().add(ab.multiplyScalar(u)));
}

/**
 * Pose p with `side`'s hand on the face for arm pose `pose` (a FACE_TOUCH key): the head leans into the hand, then the
 * arm is solved onto the face point. Returns undefined for poses that are not face touches.
 */
export function touchFace(p: JointPose, side: 'l' | 'r', pose: string, opts: { lean?: number; twoHands?: boolean; swivels?: readonly number[] } = {}): { joints: JointPose; swivel: number; err: number; pen: number } | undefined {
  const t = FACE_TOUCH[pose];
  if (!t) return undefined;
  const leaned = { ...p, ...headIntoHand(p, t, side, opts.lean ?? 1) } as JointPose;
  const w0 = p[`${side}_wrist`];
  const shift = opts.twoHands && CENTRAL.has(t.spot) ? TWO_HAND_SHIFT : 0;
  if (side === 'l') {
    const r = solveLeft(leaned, t, w0, shift, opts.swivels);
    return { joints: { ...leaned, ...r.arm } as JointPose, swivel: r.swivel, err: r.err, pen: r.pen };
  }
  const m = mirrorPose(leaned);
  const r = solveLeft(m, t, [w0[0], -w0[1], -w0[2]], shift, opts.swivels);
  return { joints: { ...leaned, ...mirrorJoints(r.arm) } as JointPose, swivel: r.swivel, err: r.err, pen: r.pen };
}

/** A/B switch: env HUMANOID_FACE=0 turns the contact solve off in Node scripts (the "before" numbers). */
export const FACE_CONTACT = { enabled: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_FACE !== '0' };

const ARM_JOINTS = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] } as const;
/** Keys that are the beat's own arrival / hold (the touch is fully on); others blend by how close the arm is to the pose. */
const ON_ROLES = new Set<string | undefined>([undefined, 'cycle', 'settle', 'recover']);
const SKIP_ROLES = new Set<string | undefined>(['real', 'dance']);
const qa = new Quaternion(), qb = new Quaternion();
const angDeg = (a: Euler, b: Euler) => { eulerToQuat(a, qa); eulerToQuat(b, qb); return (2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb))))) * 180 / Math.PI; };
const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
function slerpE(a: Euler, b: Euler, u: number): Euler {
  if (u >= 1) return [...b] as Euler;
  eulerToQuat(a, qa); eulerToQuat(b, qb);
  return quatToEuler(qa.slerp(qb, u));
}

/**
 * Hand-to-face contact on compiled keys (docs/handface.md): every key of a beat whose effective arm pose is a face touch
 * (FACE_TOUCH) gets that arm solved onto the face of the key's own head / trunk pose, and the head leaning into the hand.
 * The beat's arrival and hold keys (incl. cycle keys) are fully solved; other keys of the beat (anticipation, clearance
 * via keys, the return) blend by how close their arm already is to the pose (full within 25 deg of its shoulder / elbow,
 * none past 60 deg), so the reach in and the way out keep their own paths. Overshoot keys are solved too: the hand
 * lands on the face and stops there (an overshoot would push it into the head). Clips without a face touch: untouched.
 */
export function addFaceContact(keys: (PoseKey & { role?: string })[], beats: readonly BeatDecision[], effective: readonly Record<BodyPart, string>[]): FaceKeyWindow[] {
  const byBeat = new Map<number, [string | undefined, string | undefined]>();
  beats.forEach((b, i) => {
    const l = effective[i]?.left_arm, r = effective[i]?.right_arm;
    const pair: [string | undefined, string | undefined] = [l && FACE_TOUCH[l] ? l : undefined, r && FACE_TOUCH[r] ? r : undefined];
    if (pair[0] || pair[1]) byBeat.set(b.beatIndex, pair);
  });
  if (!byBeat.size || !FACE_CONTACT.enabled) return [];
  const wins: FaceKeyWindow[] = [];
  const open: Partial<Record<'l' | 'r', FaceKeyWindow>> = {};
  const returned = new Set<number>();
  // the last solved arrival / hold key per arm: an anticipation right after it (the next beat's wind-up, extrapolated
  // away from the next pose) would swing the hand into the face, so the arm leaves from the face instead
  const lastOn: Partial<Record<'l' | 'r', PoseKey>> = {};
  for (const k of keys) {
    const pair = byBeat.get(k.beatIndex);
    if (k.role === 'return') returned.add(k.beatIndex);
    if (k.kind === 'anticipation') {
      for (const s of ['l', 'r'] as const) {
        const prev = lastOn[s];
        if (!prev || prev.beatIndex === k.beatIndex) continue;
        const j0 = k.joints as JointPose;
        const out = { ...j0 };
        for (const a of ARM_JOINTS[s]) out[a] = [...(prev.joints as JointPose)[a]] as Euler;
        // ... with the elbow opened by LEAVE_DEG: the hand comes off the face first (from the face itself the next
        // reach's folding elbow carried the hand through the head: 4-5 cm on a yawn -> stretch, and clearArmPaths
        // cannot clear a path whose end already touches the head)
        const el = ARM_JOINTS[s][1];
        out[el] = clampEuler(el, [Math.min(0, out[el][0] + LEAVE_DEG), out[el][1], out[el][2]]);
        k.joints = out;
      }
    }
    for (const s of ['l', 'r'] as const) if (lastOn[s] && lastOn[s]!.beatIndex !== k.beatIndex) delete lastOn[s];
    const skip = !pair || SKIP_ROLES.has(k.role);
    const both = !!pair?.[0] && !!pair?.[1] && pair[0] === pair[1];
    // the beat's arrival / hold / cycle keys, before its return to rest
    const onKey = !skip && (k.kind === 'pose' || k.kind === 'hold' || k.kind === 'overshoot') && ON_ROLES.has(k.role) && !returned.has(k.beatIndex);
    let j = k.joints as JointPose;
    let leaned = false;
    for (const [i, s] of (['l', 'r'] as const).entries()) {
      const pose = skip ? undefined : pair![i];
      const lib = pose ? getPose(s === 'l' ? 'left_arm' : 'right_arm', pose) : undefined;
      let w = 0;
      if (pose && lib) {
        const [sh, el] = ARM_JOINTS[s];
        const d = Math.max(angDeg(j[sh], lib.joints[sh] ?? [0, 0, 0]), Math.abs(j[el][0] - (lib.joints[el]?.[0] ?? 0)));
        // an arrival / hold key is solved fully unless its arm is nowhere near the pose (an arm already back at rest)
        w = onKey && d < 100 ? 1 : 1 - smooth((d - 25) / 35);
      }
      // a window runs over consecutive solved keys of the same touch, across beats that keep it (an anticipation key
      // between two such beats included: the arm stays on the face)
      const on = w >= 1 && (onKey || (k.kind === 'anticipation' && open[s]?.pose === pose));
      if (!on && open[s]) { wins.push(open[s]!); delete open[s]; }
      if (w <= 0.01) continue;
      const sol = touchFace(j, s, pose!, { lean: leaned ? 0 : w, twoHands: both });
      if (!sol) continue;
      if (on) {
        lastOn[s] = k;
        const cur = open[s];
        if (cur && cur.pose === pose) cur.k1 = k;
        else {
          if (cur) wins.push(cur);
          open[s] = { k0: k, k1: k, beat: k.beatIndex, side: s, pose: pose!, swivel: sol.swivel, ...(both ? { two: true } : {}) };
        }
      }
      const out = { ...j, neck: sol.joints.neck, head: sol.joints.head } as JointPose;
      for (const a of ARM_JOINTS[s]) out[a] = slerpE(j[a], sol.joints[a], w);
      j = out;
      leaned = true;
    }
    if (j !== k.joints) k.joints = j;
  }
  for (const s of ['l', 'r'] as const) if (open[s]) wins.push(open[s]!);
  for (const w of wins) approachVia(keys, w);
  return wins;
}

/**
 * The reach to the face folds the elbow early (hand-to-mouth is elbow-led): a C1 via key (role 'clear', sample.ts
 * smoothSeg) halfway through the approach with the elbow / wrist most of the way and the shoulder less. Without it the
 * overlap lag (the elbow trails the shoulder by ~100 ms) swung the straight arm up past the face first, and the hand
 * came down onto the mouth from above the head.
 */
function approachVia(keys: (PoseKey & { role?: string })[], w: FaceKeyWindow): void {
  const i = keys.indexOf(w.k0 as PoseKey & { role?: string });
  const prev = keys[i - 1];
  if (i < 1 || w.k0.tMs - prev.tMs < 240) return;
  const a = prev.joints as JointPose, b = w.k0.joints as JointPose;
  if (measureTouch(a, ZERO, w.side, FACE_TOUCH[w.pose]).err < 0.2) return;
  const [sh, el, wr] = ARM_JOINTS[w.side];
  // the other arm swinging far at the same time (overhead -> rest): a mid key would cut its path at an Euler slerp
  // midpoint the anatomy pass rejects, and clearArmPaths owns that path
  const other = ARM_JOINTS[w.side === 'l' ? 'r' : 'l'][0];
  if (angDeg(a[other], b[other]) > 45) return;
  const via = {} as JointPose;
  for (const j of Object.keys(b) as JointName[]) via[j] = slerpE(a[j], b[j], 0.5);
  via[sh] = slerpE(a[sh], b[sh], 0.45);
  via[el] = slerpE(a[el], b[el], 0.8);
  via[wr] = slerpE(a[wr], b[wr], 0.65);
  const lerp = (x: number, y: number) => x + (y - x) * 0.5;
  // (grounded like compile.ts clearArmPaths' via keys: the slerped legs with a lerped root height float the feet)
  const lift = lerp((prev as { lift?: number }).lift ?? 0, (w.k0 as { lift?: number }).lift ?? 0);
  const root = { x: lerp(prev.root.x, w.k0.root.x), y: groundOffset(via, ZERO) + lift, z: lerp(prev.root.z, w.k0.root.z), yaw: lerp(prev.root.yaw, w.k0.root.yaw) };
  keys.splice(i, 0, { tMs: Math.round((prev.tMs + w.k0.tMs) / 2), beatIndex: w.k0.beatIndex, joints: via, root, easing: 'linear', kind: 'pose', role: 'clear', ...(lift ? { lift } : {}) } as PoseKey & { role?: string });
}

/** A face window by its first / last key (compile.ts re-times keys afterwards: the times are read at the end). */
export interface FaceKeyWindow { k0: PoseKey; k1: PoseKey; beat: number; side: 'l' | 'r'; pose: string; swivel: number; two?: boolean }
export function faceWindowTimes(wins: readonly FaceKeyWindow[], lagMs: Partial<Record<JointName, number>> = {}): FaceWindow[] {
  // the window follows the arm's overlap lag (sample.ts): the layered arm arrives / leaves that much after its keys
  // (from its first joint's arrival, the shoulder's, to its last joint's departure, the wrist's)
  const lag = (s: 'l' | 'r', f: (...x: number[]) => number) => Math.max(0, f(...ARM_JOINTS[s].map((j) => lagMs[j] ?? 0)));
  return wins.map((w) => ({ t0: w.k0.tMs + lag(w.side, Math.min), t1: w.k1.tMs + lag(w.side, Math.max), side: w.side, pose: w.pose, swivel: w.swivel, ...(w.two ? { two: true } : {}) })).sort((a, b) => a.t0 - b.t0 || (a.side < b.side ? -1 : 1));
}

/**
 * Sample-time contact (sample.ts): a face touch held from t0 to t1 (the arm's arrival / last hold key, shifted by its
 * overlap lag). Within FACE_FADE_MS around it, the layered arm (lag, idle, liveliness: on its way in or out) is drawn to
 * the face by proximity: fully while its hand is within FACE_NEAR of the target (hovering, or a lagged elbow still
 * folding into the head), released by FACE_FAR, so the hand settles onto the face and lifts off it, never through it.
 */
export interface FaceWindow { t0: number; t1: number; side: 'l' | 'r'; pose: string; swivel: number; two?: boolean }
export const FACE_FADE_MS = 400;
const FACE_NEAR = 0.05, FACE_FAR = 0.12;

/** Time gate (0..1) of a face window at t: 1 from t0 to t1, smoothstep tapers over FACE_FADE_MS outside. */
export function faceGate(w: FaceWindow, t: number): number {
  if (t <= w.t0 - FACE_FADE_MS || t >= w.t1 + FACE_FADE_MS) return 0;
  return Math.min(smooth((t - w.t0 + FACE_FADE_MS) / FACE_FADE_MS), smooth((w.t1 + FACE_FADE_MS - t) / FACE_FADE_MS));
}

/**
 * The sampled pose with every active face touch re-solved onto the face as it is AFTER the sample-time layers (the
 * overlap lag, idle sway, liveliness gaze, secondary motion move the head by 5-15 deg, i.e. 2-5 cm at the face, and
 * would take the keyed hand off it / into it). The swivel stays near the compiled one (+-10 deg) so the elbow does
 * not flip between frames.
 */
export function applyFaceWindows(joints: JointPose, wins: readonly FaceWindow[], t: number): JointPose {
  let j = joints;
  for (const fw of wins) {
    const g = faceGate(fw, t);
    if (g <= 0) continue;
    let w = 1;
    if (g < 1) {
      // in and out by time (a weight by the layered hand's distance to the face jumped 0 -> 1 in ~25 ms on a snappy
      // reach, and the re-solve with free swivels flipped between near-tied elbows: a 10-20 cm elbow jump in one
      // frame). On the release a layered hand / forearm that folds into the head (the next beat's reach past the face)
      // is also held on the face while the window fades.
      w = g;
      if (t > fw.t1) {
        const m = measureTouch(j, ZERO, fw.side, FACE_TOUCH[fw.pose]);
        w = Math.max(g, smooth((m.pen - 0.005) / 0.015) * Math.min(1, g * 4));
      }
      if (w <= 0.001) continue;
    }
    const sol = touchFace(j, fw.side, fw.pose, { lean: 0, twoHands: !!fw.two, swivels: [fw.swivel] });
    if (!sol) continue;
    const out = { ...j };
    for (const a of ARM_JOINTS[fw.side]) out[a] = slerpE(j[a], sol.joints[a], w);
    j = out;
  }
  return j;
}
