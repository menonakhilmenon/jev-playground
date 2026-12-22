// Segment adaptation for System 0 (compile.ts): mirror, speed, amplitude, the parts a beat takes, and root alignment.
// Pure and browser-safe. Frames are never clamped to JOINT_LIMITS (real motion exceeds them, docs/mocap-eval.md);
// the Tier 1 guard (guard.ts) rejects a segment whose adapted clip fails a hard check.
import { Quaternion, Vector3 } from 'three';
import { JOINTS, type BodyPart, type Euler, type JointName } from '../types.js';
import { eulerToQuat, fkFull, FOOT_HEEL, FOOT_TOE, groundOffset, quatToEuler, withinLimits, type JointPose } from '../skeleton.js';
import { solveLeg } from '../lively/layer.js';
import { decodeFrame, type Frame } from './track.js';
import type { SegParts, SegmentChoice } from './types.js';

/** Crossfade into a segment (ms): 150 ms for a small pose change, up to 300 ms for a big one. */
export const SEG_FADE_MS: [number, number] = [150, 500];
/**
 * Extra crossfade time per metre of joint displacement between the current pose and the segment's first frame:
 * a typical 0.3-0.5 m change fades in 250-330 ms; a hand that must travel ~1 m (rest to overhead) gets up to 500 ms
 * so the fade's peak speed stays near 3 m/s (300 ms gave 5-7 m/s wrist pops, a Tier 1 smoothness fail).
 */
export const SEG_FADE_PER_M = 350;
/** At most this much extra hold after a segment when the script asks for more time (ms). */
export const SEG_MAX_EXTRA_HOLD_MS = 1500;
/** A segment longer than SEG_TRIM_RATIO x the script's beat time is trimmed at an activity minimum (>= 60% kept). */
export const SEG_TRIM_RATIO = 1.6;

const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const ARM = { left: ['l_shoulder', 'l_elbow', 'l_wrist'], right: ['r_shoulder', 'r_elbow', 'r_wrist'] } as const;

/** Joints a beat takes from its segment ('all' = every joint and the root). */
export function ownedJoints(parts: SegParts, arm?: 'left' | 'right'): JointName[] | 'all' {
  if (parts === 'whole_body') return 'all';
  if (parts === 'upper_body') return [...UPPER];
  return [...ARM[arm ?? 'right']];
}
/** Body parts a beat takes from its segment. */
export function ownedParts(parts: SegParts, arm?: 'left' | 'right'): BodyPart[] {
  if (parts === 'whole_body') return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
  if (parts === 'upper_body') return ['head', 'spine', 'left_arm', 'right_arm'];
  return [arm === 'left' ? 'left_arm' : 'right_arm'];
}

const MIRROR_NAME = (j: JointName): JointName => (j.startsWith('l_') ? (`r_${j.slice(2)}` as JointName) : j.startsWith('r_') ? (`l_${j.slice(2)}` as JointName) : j);
/** Left-right mirror of a pose: swap l_/r_ and map [x, y, z] -> [x, -y, -z] (skeleton.ts convention). */
export function mirrorJoints(j: Record<JointName, Euler>): Record<JointName, Euler> {
  const out = {} as Record<JointName, Euler>;
  for (const n of JOINTS) {
    const e = j[MIRROR_NAME(n)];
    out[n] = [e[0], -e[1] + 0, -e[2] + 0];
  }
  return out;
}

const q1 = new Quaternion(), q2 = new Quaternion();
/** Shortest-path slerp of two Euler rotations (t outside [0,1] extrapolates). No joint-limit clamp. */
export function slerpEuler(a: Euler, b: Euler, t: number): Euler {
  if (t === 0) return [...a] as Euler;
  if (t === 1) return [...b] as Euler;
  eulerToQuat(a, q1);
  eulerToQuat(b, q2);
  let bx = q2.x, by = q2.y, bz = q2.z, bw = q2.w;
  let cos = q1.x * bx + q1.y * by + q1.z * bz + q1.w * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let wa: number, wb: number;
  if (cos > 0.9995) { wa = 1 - t; wb = t; }
  else {
    const th = Math.acos(Math.min(1, cos));
    const s = Math.sin(th);
    wa = Math.sin((1 - t) * th) / s;
    wb = Math.sin(t * th) / s;
  }
  return quatToEuler(new Quaternion(q1.x * wa + bx * wb, q1.y * wa + by * wb, q1.z * wa + bz * wb, q1.w * wa + bw * wb).normalize());
}

export function slerpPose(a: JointPose, b: JointPose, t: number, joints: readonly JointName[] = JOINTS): JointPose {
  const out = { ...a };
  for (const j of joints) out[j] = slerpEuler(a[j], b[j], t);
  return out;
}

/** An adapted frame: joints, root relative to the segment start (x = character-left, z = forward, yaw deg), lift (m). */
export interface SegFrame { joints: JointPose; dx: number; dz: number; yaw: number; lift: number }
export interface AdaptedSegment { frames: SegFrame[]; dtMs: number; durationMs: number }

const unwrap = (d: number) => { while (d > 180) d -= 360; while (d < -180) d += 360; return d; };

/**
 * Decode a SegmentChoice and apply its adaptations: mirror, playback speed (resampled at the track rate), amplitude
 * (upper-body joints scaled around `rest`), with the root expressed relative to the first frame's position/heading.
 * `maxMs` trims the (sped-up) segment at its slowest frame after 60% of maxMs.
 */
export function adaptSegment(c: SegmentChoice, rest: JointPose, maxMs?: number): AdaptedSegment {
  const raw = c.frames.map(decodeFrame);
  if (!raw.length) return { frames: [], dtMs: 1000 / c.fps, durationMs: 0 };
  const y0 = raw[0].root.yaw, x0 = raw[0].root.x, z0 = raw[0].root.z;
  const r0 = (y0 * Math.PI) / 180;
  let yawAcc = 0, prevYaw = y0;
  const rel: SegFrame[] = raw.map((f: Frame) => {
    yawAcc += unwrap(f.root.yaw - prevYaw);
    prevYaw = f.root.yaw;
    const wx = f.root.x - x0, wz = f.root.z - z0;
    // world delta -> the start frame's character frame (x = its left, z = its forward)
    let dx = wx * Math.cos(r0) - wz * Math.sin(r0);
    const dz = wx * Math.sin(r0) + wz * Math.cos(r0);
    let joints = f.joints as JointPose;
    let yaw = yawAcc;
    if (c.mirror) { joints = mirrorJoints(joints) as JointPose; dx = -dx; yaw = -yaw; }
    const lift = f.root.y - groundOffset(f.joints, { x: 0, y: 0, z: 0, yaw: 0 });
    return { joints, dx, dz, yaw, lift: Math.max(0, lift) };
  });
  const dtMs = 1000 / c.fps;
  const speed = c.speed > 0 ? c.speed : 1;
  const srcMs = (rel.length - 1) * dtMs;
  let outMs = srcMs / speed;
  const n = Math.max(1, Math.floor(outMs / dtMs + 1e-6) + 1);
  const at = (srcT: number): SegFrame => {
    const u = Math.min(rel.length - 1, Math.max(0, srcT / dtMs));
    const i = Math.floor(u), f = u - i;
    const a = rel[i], b = rel[Math.min(i + 1, rel.length - 1)];
    if (f < 1e-6 || a === b) return a;
    return { joints: slerpPose(a.joints, b.joints, f), dx: a.dx + (b.dx - a.dx) * f, dz: a.dz + (b.dz - a.dz) * f, yaw: a.yaw + (b.yaw - a.yaw) * f, lift: a.lift + (b.lift - a.lift) * f };
  };
  let frames: SegFrame[] = [];
  for (let k = 0; k < n; k++) frames.push(at(Math.min(srcMs, k * dtMs * speed)));
  if (c.amplitude !== 1) {
    frames = frames.map((f) => {
      const joints = { ...f.joints };
      for (const j of UPPER) joints[j] = slerpEuler(rest[j], f.joints[j], c.amplitude);
      return { ...f, joints };
    });
  }
  // trim a segment much longer than the beat's time at its quietest frame after 60% of maxMs. A complete gesture (it
  // ends where it started, e.g. a bow that comes back up) is never trimmed: its quietest frame is often the held
  // extreme, and cutting there leaves a pose the return-to-rest cannot undo cleanly. The beat runs longer instead.
  const complete = frames.length > 1 && maxAngle(frames[0].joints, frames[frames.length - 1].joints) < 20;
  if (maxMs && !complete && outMs > maxMs * SEG_TRIM_RATIO && frames.length > 8) {
    const lo = Math.floor((0.6 * maxMs) / dtMs), hi = Math.min(frames.length - 1, Math.ceil((1.25 * maxMs) / dtMs));
    let best = hi, bestV = Infinity;
    for (let k = Math.max(2, lo); k <= hi; k++) {
      const v = poseSpeed(frames[k - 1].joints, frames[k].joints);
      if (v < bestV) { bestV = v; best = k; }
    }
    frames = frames.slice(0, best + 1);
    outMs = best * dtMs;
  }
  frames = trimAirborneEnd(frames);
  return { frames, dtMs, durationMs: Math.round((frames.length - 1) * dtMs) };
}

/** A segment that ends this high in the air (m) is cut back to its last landing (trimAirborneEnd). */
const AIRBORNE_END_M = 0.03;

/**
 * A take cut mid-jump (CMU 49_02 "jump up and down" ends at the apex of the next hop) would leave the body to float
 * down after the real window. Cut the trailing airborne frames and the push-off before them: the segment ends at the
 * bottom of its last landing (lowest grounded pelvis), where a landing recovery can stand it up. Kept as is when that
 * would remove more than half the segment.
 */
export function trimAirborneEnd(frames: SegFrame[]): SegFrame[] {
  if (frames.length < 4 || frames[frames.length - 1].lift <= AIRBORNE_END_M) return frames;
  const zero = { x: 0, y: 0, z: 0, yaw: 0 };
  const pelvis = (f: SegFrame) => fkFull(f.joints, zero).pos.hips.y + groundOffset(f.joints, zero) + f.lift;
  let k = frames.length - 1;
  while (k > 0 && frames[k].lift > 0.005) k--;
  while (k > 0 && pelvis(frames[k - 1]) < pelvis(frames[k])) k--;
  return k >= frames.length / 2 ? frames.slice(0, k + 1) : frames;
}

/** Largest per-joint rotation (deg) between two poses, over the body joints (hips and upper body). */
function maxAngle(a: JointPose, b: JointPose): number {
  let m = 0;
  for (const j of ['hips', ...UPPER] as JointName[]) {
    eulerToQuat(a[j], q1);
    eulerToQuat(b[j], q2);
    m = Math.max(m, (2 * Math.acos(Math.min(1, Math.abs(q1.dot(q2)))) * 180) / Math.PI);
  }
  return m;
}

/** Sum of per-joint rotation change between two poses (deg), a cheap activity measure. */
function poseSpeed(a: JointPose, b: JointPose): number {
  let s = 0;
  for (const j of UPPER) s += Math.abs(a[j][0] - b[j][0]) + Math.abs(a[j][1] - b[j][1]) + Math.abs(a[j][2] - b[j][2]);
  return s;
}

/** Crossfade length (ms) for a displacement (m) between the current pose and the segment's first frame. */
export function fadeMs(dispM: number): number {
  return Math.round(Math.min(SEG_FADE_MS[1], Math.max(SEG_FADE_MS[0], SEG_FADE_MS[0] + SEG_FADE_PER_M * dispM)));
}

/** Smoothstep 0..1. */
export const smooth01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** Upper-body joints that differ from rest by more than `deg` (for a return to rest after a segment). */
export function awayFromRest(j: JointPose, rest: JointPose, deg = 12, joints: readonly JointName[] = UPPER): JointName[] {
  const out: JointName[] = [];
  for (const n of joints) {
    eulerToQuat(j[n], q1);
    eulerToQuat(rest[n], q2);
    if ((2 * Math.acos(Math.min(1, Math.abs(q1.dot(q2)))) * 180) / Math.PI > deg) out.push(n);
  }
  return out;
}

const LEG_JOINTS: JointName[] = ['l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'];

/**
 * Feet planted across the cut into a whole-body segment. Returns the root offset (body frame, metres: x = left,
 * z = forward) that puts the segment's feet midpoint where the current pose's feet are, and, when every frame's legs
 * are within the joint limits, re-solves the legs (two-bone IK, the recorded foot rotation kept) so each foot keeps
 * the current stance: the recorded foot motion is applied as a delta on top of where the foot already stands. A
 * recording whose legs leave the limits (a deep bow folds the pelvis past them) keeps its own legs and only gets the
 * midpoint offset. Mutates nothing: returns new frames.
 */
export function plantFeet(frames: SegFrame[], cur: JointPose): { frames: SegFrame[]; ox: number; oz: number; ik: boolean } {
  if (!frames.length) return { frames, ox: 0, oz: 0, ik: false };
  const zero = { x: 0, y: 0, z: 0, yaw: 0 };
  const pc = fkFull(cur, zero), p0 = fkFull(frames[0].joints, zero);
  const ox = (pc.pos.l_ankle.x + pc.pos.r_ankle.x - p0.pos.l_ankle.x - p0.pos.r_ankle.x) / 2;
  const oz = (pc.pos.l_ankle.z + pc.pos.r_ankle.z - p0.pos.l_ankle.z - p0.pos.r_ankle.z) / 2;
  const d = {
    l: new Vector3(pc.pos.l_ankle.x - p0.pos.l_ankle.x - ox, 0, pc.pos.l_ankle.z - p0.pos.l_ankle.z - oz),
    r: new Vector3(pc.pos.r_ankle.x - p0.pos.r_ankle.x - ox, 0, pc.pos.r_ankle.z - p0.pos.r_ankle.z - oz),
  };
  // hips and knees must be within the limits (the IK output is clamped); a toed-out recorded ankle is fine (clamped a little)
  const inLimits = frames.every((f) => LEG_JOINTS.every((j) => j.endsWith('ankle') || withinLimits(j, f.joints[j], 0.5)));
  if (!inLimits || (d.l.length() < 0.01 && d.r.length() < 0.01)) return { frames, ox, oz, ik: false };
  const out = frames.map((f) => {
    const p = fkFull(f.joints, zero);
    const joints = { ...f.joints };
    for (const s of ['l', 'r'] as const) {
      const target = p.pos[`${s}_ankle`].clone().add(d[s]);
      const sol = solveLeg(s, p.pos[`${s}_hip`], p.rot.hips, target, p.rot[`${s}_ankle`]);
      joints[`${s}_hip`] = sol.hip; joints[`${s}_knee`] = sol.knee; joints[`${s}_ankle`] = sol.ankle;
    }
    return { ...f, joints };
  });
  return { frames: out, ox, oz, ik: true };
}

/** Knee flexion (deg, mean of both) above which a recording's end stance counts as bent (settleLegs). */
export const SETTLE_KNEE_DEG = 12;
/** Knee flexion the settled legs end at (deg; the library stand has 2). */
const SETTLE_KNEE_END = 4;

/**
 * Stand up out of a recording's bent end stance (a jump take that stops while the knees still absorb the landing),
 * feet planted: returns g (0 = the recorded legs, 1 = standing) -> joints. The pelvis (hips joint) turns to the rest
 * pelvis; each foot turns flat (its recorded heading kept) and its ankle goes to the flat-foot height over the
 * recorded floor contact, lowered by g x the drop that leaves the straighter knee at SETTLE_KNEE_END; each leg is
 * re-solved (two-bone IK). The grounding then lifts the body by the drop; the ankles do not move horizontally.
 * Undefined when the knees are not bent.
 */
export function settleLegs(end: JointPose, rest: JointPose): ((g: number) => JointPose) | undefined {
  if ((end.l_knee[0] + end.r_knee[0]) / 2 < SETTLE_KNEE_DEG) return undefined;
  const zero = { x: 0, y: 0, z: 0, yaw: 0 };
  const p = fkFull(end, zero);
  const contact = (s: 'l' | 'r', v: readonly number[]) => new Vector3(v[0], v[1], v[2]).applyQuaternion(p.rot[`${s}_ankle`]).add(p.pos[`${s}_ankle`]).y;
  const floor = Math.min(contact('l', FOOT_HEEL), contact('l', FOOT_TOE), contact('r', FOOT_HEEL), contact('r', FOOT_TOE));
  const flat = (q: Quaternion) => { const f = new Vector3(0, 0, 1).applyQuaternion(q); return new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.atan2(f.x, f.z)); };
  const side = (s: 'l' | 'r') => ({ a: p.pos[`${s}_ankle`].clone(), q: p.rot[`${s}_ankle`].clone(), qf: flat(p.rot[`${s}_ankle`]) });
  const S = { l: side('l'), r: side('r') };
  const legsAt = (g: number, drop: number): JointPose => {
    const j = { ...end, hips: slerpEuler(end.hips, rest.hips, g) };
    const q = fkFull(j, zero);
    for (const s of ['l', 'r'] as const) {
      const { a, q: q0, qf } = S[s];
      const target = a.clone().setY(a.y + (floor - FOOT_HEEL[1] - drop - a.y) * g);
      const sol = solveLeg(s, q.pos[`${s}_hip`], q.rot.hips, target, q0.clone().slerp(qf, g));
      j[`${s}_hip`] = sol.hip; j[`${s}_knee`] = sol.knee; j[`${s}_ankle`] = sol.ankle;
    }
    return j;
  };
  // the largest drop that keeps both knees at SETTLE_KNEE_END or more (bisection: the knees straighten as it grows)
  const ok = (d: number) => { const j = legsAt(1, d); return Math.min(j.l_knee[0], j.r_knee[0]) >= SETTLE_KNEE_END; };
  let lo = -0.2, hi = 0.4;
  if (!ok(lo)) return undefined;
  for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; }
  const drop = lo;
  return (g: number) => legsAt(Math.min(1, Math.max(0, g)), drop);
}
