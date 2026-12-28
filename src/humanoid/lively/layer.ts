// Liveliness pass, System 0, sample-time half: plays a clip's LivelySpec (./spec.ts) on top of the key-sampled pose,
// before the idle layer. Browser-safe, deterministic.
//
//   stance   contrapposto with planted feet: the hips move over the weight foot (lateral shift, pelvis roll and yaw,
//            the chest counters), both legs are solved by a two-bone IK from the moved hips to their planted (or
//            re-planting) ankle targets with toe-out, so the weight knee stays soft and the free knee bends by itself.
//            Feet only move in re-plant steps (lifted 4.5 cm). Gated to standing legs (both ankles flat, knees nearly
//            straight, not airborne, not lowered) and by the compiler's gate keyframes (off while walking/sitting).
//   gaze     the head (neck 40%, head 60%) is steered toward the beat's gaze target with a fast minimum-jerk turn that
//            starts 100-200 ms before the beat's move (gaze leads), glances in long holds, a per-character head roll;
//            the eyes (sample.eyes) take the rest, up to +-18 deg.
//   arms     relaxed hanging arms (elbow +13 deg, a wrist break) on arms near rest, and a wrist follow-through: the hand
//            is dragged by a damped spring on the forearm's angular velocity (lags during a move, overshoots and
//            settles after it).
import { Quaternion, Vector3 } from 'three';
import { JOINTS, type Euler, type JointName, type RootTransform } from '../types.js';
import { ANKLE_HEIGHT, OFFSETS, clampEuler, clampEulerFrom, eulerToQuat, fk, fkFull, groundOffset, quatToEuler } from '../skeleton.js';
import { armFree } from '../personality/events.js';
import { armDepth } from '../idle.js';
import { bodyAt } from './body.js';
import { POSE_CAL_BACK_M, calHead, calHeadOn, calTrunk, calTrunkOn } from '../posecal.js';
import { FACE_GAZE, FACE_GAZE_MAX, FACE_LAG_MS, FACE_MAX, FACE_PELVIS, FACE_REACH, FACE_SIDE, FACE_SLOW, FACE_TAPS_MS, FACE_WEIGHT_DEG, FOLLOW, HIP_FWD_M, HIP_LEAD, LOOK_TRUNK, LOOK_TRUNK_LAG_MS, LOOK_TRUNK_MAX, LOOK_TRUNK_SLOW, PELVIS_ROLL_DEG, PELVIS_YAW_DEG, RELAX, REPLANT_LIFT_M, evalGate, mj, weightAt, type FootPlace, type LivelySpec } from './spec.js';

const ZERO: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };
/** body.ts HIP_TURN: the most a hip's twist (the foot's heading against the pelvis's, deg) may be after the pelvis turn (its range is +-40). */
const BODY_HIP_YAW_SAFE = 36;
const _fw = new Vector3();
const headingOf = (q: Quaternion) => { _fw.set(0, 0, 1).applyQuaternion(q); return Math.atan2(_fw.x, _fw.z) / D; };
const wrapDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const D = Math.PI / 180;
const THIGH = -OFFSETS.l_knee[1];
const SHIN = -OFFSETS.l_ankle[1];
const legLen = (kneeDeg: number) => Math.sqrt(THIGH * THIGH + SHIN * SHIN + 2 * THIGH * SHIN * Math.cos(kneeDeg * D));

export interface LivelySample { joints: Record<JointName, Euler>; root: RootTransform; eyes: [number, number] }
/** Key-sampled joints at another time (for the wrist follow-through); provided by sample.ts. */
export type ChainSampler = (tMs: number, only?: readonly JointName[]) => Record<JointName, Euler>;

/** Foot placement at t: the initial placement, updated by re-plant steps; lift (m) while stepping. */
export function footAt(spec: LivelySpec['stance'], side: 'l' | 'r', t: number): FootPlace & { lift: number } {
  const p = footAt0(spec, side, t);
  // feet off the line (spec.ts STAGGER_M): every placement of the foot a little ahead / back
  return spec.stagger ? { ...p, dz: p.dz + spec.stagger[side] } : p;
}
function footAt0(spec: LivelySpec['stance'], side: 'l' | 'r', t: number): FootPlace & { lift: number } {
  let cur: FootPlace = spec.feet0[side];
  for (const s of spec.steps) {
    if (s.side !== side || t <= s.t) continue;
    const u = (t - s.t) / s.dur;
    if (u >= 1) { cur = s.to; continue; }
    const e = mj(u);
    return { dx: cur.dx + (s.to.dx - cur.dx) * e, dz: cur.dz + (s.to.dz - cur.dz) * e, yaw: cur.yaw + (s.to.yaw - cur.yaw) * e, lift: REPLANT_LIFT_M * Math.sin(Math.PI * u) ** 2 }; // sin^2: lifts off and sets down at zero speed
  }
  return { ...cur, lift: 0 };
}

/** Head target (root frame yaw/pitch deg) and steering weight at t; `speed` < 1 = faster transitions (eyes). */
function gazeAt(spec: LivelySpec['gaze'], t: number, rootYaw: number, speed = 1, early = 0, eyes = false): { yaw: number; pitch: number; w: number; pw: number; vdir: number; own: number; wide: number } {
  let y = 0, p = -1, w = 0.85, pw = 0.85, vdir = 0, own = 0, wide = 0;
  // the viewer's direction in the root frame; faded out (not cut) once the body has turned away from the camera
  const viewer = () => {
    const v = ((((-rootYaw + 180) % 360) + 360) % 360) - 180;
    return clamp(v, -55, 55) * (1 - ss((Math.abs(v) - 90) / 20));
  };
  // the opening segment is the initial state, not a transition from defaults (that was a one-frame pop at t = 0)
  const s0 = spec.segs[0];
  if (s0 && s0.t <= 1) {
    y = s0.viewer ? viewer() : eyes && s0.ey !== undefined ? s0.ey : s0.yaw;
    p = eyes && s0.ep !== undefined ? s0.ep : s0.pitch;
    w = s0.w;
    pw = s0.pw ?? s0.w;
    vdir = s0.vdir ?? 0;
    own = s0.own ?? 0;
    wide = s0.own ?? s0.wide ?? 0;
  }
  for (const s of spec.segs) {
    const t0 = s.t - early;
    if (t <= t0) break;
    const u = mj((t - t0) / Math.max(1, s.dur * speed));
    const ty = s.viewer ? viewer() : eyes && s.ey !== undefined ? s.ey : s.yaw;
    y += (ty - y) * u;
    p += ((eyes && s.ep !== undefined ? s.ep : s.pitch) - p) * u;
    w += (s.w - w) * u;
    pw += ((s.pw ?? s.w) - pw) * u;
    // blended like the rest: a switch at mid-transition stepped the head pitch by up to 6 deg in one frame
    vdir += ((s.vdir ?? 0) - vdir) * u;
    own += ((s.own ?? 0) - own) * u;
    wide += ((s.own ?? s.wide ?? 0) - wide) * u;
  }
  return { yaw: y, pitch: p, w, pw, vdir, own, wide };
}

const _q = new Quaternion();
const _q2 = new Quaternion();
const _qa = new Quaternion(), _qb = new Quaternion();
function slerpE(a: Euler, b: Euler, k: number): Euler {
  eulerToQuat(a, _qa);
  eulerToQuat(b, _qb);
  return quatToEuler(_qa.slerp(_qb, k));
}
const _v = new Vector3();
const UP = new Vector3(0, 1, 0);

/** Two-bone leg IK: local hip/knee/ankle Eulers that put the ankle at `target` with the foot at world rotation `foot`. */
export function solveLeg(side: 'l' | 'r', hipPos: Vector3, hipsWorld: Quaternion, target: Vector3, foot: Quaternion): { hip: Euler; knee: Euler; ankle: Euler } {
  const toT = target.clone().sub(hipPos);
  const d = clamp(toT.length(), 0.3, THIGH + SHIN - 1e-4);
  const u = toT.normalize();
  // knee points over the toes
  const pole = new Vector3(0, 0, 1).applyQuaternion(foot);
  pole.sub(u.clone().multiplyScalar(pole.dot(u)));
  if (pole.lengthSq() < 1e-8) pole.set(0, 0, 1);
  pole.normalize();
  const cosA = clamp((THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d), -1, 1);
  const a = Math.acos(cosA);
  const thigh = u.clone().multiplyScalar(Math.cos(a)).add(pole.clone().multiplyScalar(Math.sin(a))).normalize();
  const cosK = clamp((THIGH * THIGH + SHIN * SHIN - d * d) / (2 * THIGH * SHIN), -1, 1);
  const knee = 180 - Math.acos(cosK) / D;
  // hip world basis: +Y from knee to hip, +Z = knee forward (the pole, orthogonalised), X = Y x Z
  const y = thigh.clone().negate();
  const z = pole.clone().sub(y.clone().multiplyScalar(pole.dot(y))).normalize();
  const x = new Vector3().crossVectors(y, z).normalize();
  const hipW = quatFromBasis(x, y, z, new Quaternion());
  const hipLocal = hipsWorld.clone().invert().multiply(hipW);
  const kneeQ = eulerToQuat([knee, 0, 0]);
  const shinW = hipW.clone().multiply(kneeQ);
  const ankleLocal = shinW.invert().multiply(foot);
  return {
    hip: clampEuler(`${side}_hip`, quatToEuler(hipLocal)),
    knee: clampEuler(`${side}_knee`, [Math.round(knee * 1000) / 1000, 0, 0]),
    ankle: clampEuler(`${side}_ankle`, quatToEuler(ankleLocal)),
  };
}

function quatFromBasis(x: Vector3, y: Vector3, z: Vector3, out: Quaternion): Quaternion {
  // rotation matrix columns x, y, z
  const m00 = x.x, m01 = y.x, m02 = z.x, m10 = x.y, m11 = y.y, m12 = z.y, m20 = x.z, m21 = y.z, m22 = z.z;
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    out.set((m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s);
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    out.set(0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s);
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    out.set((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s);
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    out.set((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s);
  }
  return out.normalize();
}

/** A stepping turn's frame for a foot's stance placement (deg): the heading it is planted under. */
export function turnFrameYaw(tr: NonNullable<NonNullable<LivelySpec['stance']['handoff']>['turn']>[number], s: 'l' | 'r', t: number): number {
  const [a, b] = tr[s];
  return tr.y0 + (tr.y1 - tr.y0) * ss(b > a ? (t - a) / (b - a) : t >= b ? 1 : 0);
}

const FACE_CHAIN: readonly JointName[] = ['hips', 'spine', 'chest', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];

/** The facing turn the keyed arms ask for (deg, + = toward the character's left): spec.ts FACE_REACH / FACE_SIDE. */
export function armFacing(chain: ChainSampler, t: number): number {
  let s = 0;
  const wt = [0.25, 0.5, 0.25];
  FACE_TAPS_MS.forEach((dt, i) => {
    const p = fk(chain(t - FACE_LAG_MS + dt, FACE_CHAIN), ZERO);
    const reach = (p.r_wrist[2] - p.r_shoulder[2]) - (p.l_wrist[2] - p.l_shoulder[2]);
    const side = (p.l_wrist[0] - p.l_shoulder[0]) + (p.r_wrist[0] - p.r_shoulder[0]);
    s += wt[i] * (FACE_REACH * reach + FACE_SIDE * side);
  });
  return clamp(s, -FACE_MAX, FACE_MAX);
}

/** Stance layer (in place on `out`/root); returns the new root. `face` (deg): the facing turn asked for by the lagged
 * gaze yaw (root frame) and the arms (undefined = the square stance, HUMANOID_FACING=0). */
function applyStance(out: Record<JointName, Euler>, root: RootTransform, spec: LivelySpec['stance'], t: number, lift: number, face?: { gaze: number; arms: number }, chain?: ChainSampler): RootTransform {
  // airborne: fade out over 2-12 mm of lift (a hard cut re-solved the legs in one frame)
  const air = 1 - ss((lift - 0.002) / 0.01);
  if (air <= 0.001) return root;
  const g0 = evalGate(spec.gate, t) * air;
  // inside a walk with a foot hand-off: each foot's placement follows its own track (changes only in swing)
  const ho = spec.handoff && spec.handoff.win.some(([a, b]) => t >= a && t <= b) ? { l: evalGate(spec.handoff.l, t) * air, r: evalGate(spec.handoff.r, t) * air } : undefined;
  // a stepping turn's window: each foot's placement in the frame of the heading it is planted under
  const hoI = ho ? spec.handoff!.win.findIndex(([a, b]) => t >= a && t <= b) : -1;
  const hoTurn = hoI >= 0 ? spec.handoff!.turn?.find((x) => x.i === hoI) : undefined;

  const hoOn = !!ho && (ho.l > 0.001 || ho.r > 0.001);
  if (g0 <= 0.001 && !hoOn) return root;
  const f0 = fkFull(out, root);
  const flat = Math.min(...(['l_ankle', 'r_ankle'] as const).map((j) => 1 - ss((f0.pos[j].y - ANKLE_HEIGHT - 0.01) / 0.02)));
  const knees = 1 - ss((Math.max(out.l_knee[0], out.r_knee[0]) - 14) / 10);
  // a side bend already moves the centre of mass: the hip-out would push it off the feet, so it fades out
  const bend = 1 - ss((Math.abs(out.spine[2] + out.chest[2] + out.hips[2]) - 8) / 10);
  const g = g0 * flat * knees * bend;
  if (g <= 0.001 && !hoOn) return root;
  const fg = { l: ho ? ho.l : g, r: ho ? ho.r : g };
  // body weight (body.ts): the hips counter the upper body fore / aft, the knees give with the move, the pelvis turns
  // under a twisted trunk (the spine and chest give the turn back, so the chest keeps its heading) with the weight on
  // the foot on the turn's side
  const body = spec.body && chain && g > 0.001 ? bodyAt(spec.body, chain, t, spec.gate) : undefined;
  const w0 = weightAt(spec.w0, spec.f0, spec.weight, t);
  const w = body?.load ? w0.w + g * body.load : w0.w, f = w0.f;
  const yaw = root.yaw * D;
  const left = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const fwd = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  // targets: planted ankles moved by the stance placement (+ re-plant lift), feet turned out
  const tgt = {} as Record<'l' | 'r', { pos: Vector3; rot: Quaternion }>;
  // pelvis over the weight foot: roll (weight hip up), yaw (free hip forward), the chest counters
  // |w| > 1 = a full transfer onto one foot (a re-plant step): the hips travel further, roll/yaw saturate
  const wc = clamp(w, -1, 1);
  for (const s of ['l', 'r'] as const) {
    const pl = footAt(spec, s, t);
    let out1 = s === 'l' ? left : left.clone().negate(), fw = fwd;
    if (hoTurn) {
      const fy = turnFrameYaw(hoTurn, s, t) * D;
      out1 = new Vector3(Math.cos(fy), 0, -Math.sin(fy)).multiplyScalar(s === 'l' ? 1 : -1);
      fw = new Vector3(Math.sin(fy), 0, Math.cos(fy));
    }
    const gs = fg[s];
    const pos = f0.pos[`${s}_ankle`].clone().addScaledVector(out1, gs * pl.dx).addScaledVector(fw, gs * pl.dz).addScaledVector(UP, gs * pl.lift);
    const rot = _q.setFromAxisAngle(UP, (s === 'l' ? 1 : -1) * gs * pl.yaw * D).clone().multiply(f0.rot[`${s}_ankle`]);
    tgt[s] = { pos, rot };
  }
  // move from the hips (HIP_LEAD): the pelvis takes a share of the keyed trunk's pitch (and twist, HIP_LEAD.yaw), the
  // spine and chest give it back (the trunk's sum stays), the legs are solved below and the hips go back as it tips
  let leadBack = 0;
  if (spec.hipLead) {
    // (it lets go as an arm comes within a few cm of the torso: the lower trunk tipping under a folded arm took the wrist
    // into it, chicken@9102; hipLeadV: the pelvis takes `share` of the trunk's pitch beyond `min` deg only, eased in)
    const v = spec.hipLeadV;
    const arm = Math.min(1, ...(['l', 'r'] as const).map((sd) => ss((-armDepth(out, root, sd) - 0.02) / 0.06)));
    const over = (x: number) => { const m = v?.min ?? 0, ax = Math.abs(x); return m <= 0 ? x : Math.sign(x) * (ax < 2 * m ? (ax * ax) / (4 * m) : ax - m); };
    // a share of the whole trunk's (spine + chest) pitch / twist, taken from the spine joint first, then the chest
    const take = (ax: 0 | 1, share: number) => {
      const a = g * arm * clamp(share * over(out.spine[ax] + out.chest[ax]), -HIP_LEAD.maxDeg, HIP_LEAD.maxDeg);
      const fromSpine = Math.sign(a) * Math.min(Math.abs(a), Math.max(0, Math.sign(a) * out.spine[ax]));
      return [a, fromSpine, a - fromSpine];
    };
    const [lp, sp, cp] = take(0, v?.share ?? HIP_LEAD.pitch), [ly, sy, cy] = take(1, HIP_LEAD.yaw);
    out.hips = clampEuler('hips', [out.hips[0] + lp, out.hips[1] + ly, out.hips[2]]);
    out.spine = clampEuler('spine', [out.spine[0] - sp, out.spine[1] - sy, out.spine[2]]);
    out.chest = clampEuler('chest', [out.chest[0] - cp, out.chest[1] - cy, out.chest[2]]);
    leadBack = lp * D * HIP_LEAD.backM;
  }
  // pose calibration (posecal.ts): the keyed trunk's pitch re-split with the pelvis as real takes carry it, the legs
  // solved below onto the planted feet; it lets go as an arm comes within a few cm of the torso (a folded arm), read
  // off the keyed arm 200 ms either side too, so the trunk eases out and back in instead of following the hand's speed
  if (calTrunkOn(spec.poseCal)) {
    const near = (j: Record<JointName, Euler>) => Math.min(1, ...(['l', 'r'] as const).map((sd) => ss((-armDepth(j, root, sd) - 0.02) / 0.06)));
    const arm = chain ? 0.25 * near(chain(t - 200)) + 0.5 * near(out) + 0.25 * near(chain(t + 200)) : near(out);
    const k = g * arm;
    if (k > 0.001) {
      const [p, sp, cp] = calTrunk(out.spine[0], out.chest[0]);
      out.hips = clampEuler('hips', [out.hips[0] + k * p, out.hips[1], out.hips[2]]);
      out.spine = clampEuler('spine', [out.spine[0] + k * (sp - out.spine[0]), out.spine[1], out.spine[2]]);
      out.chest = clampEuler('chest', [out.chest[0] + k * (cp - out.chest[0]), out.chest[1], out.chest[2]]);
      leadBack += k * p * D * POSE_CAL_BACK_M;
    }
  }
  if (body?.yaw) {
    const y = g * body.yaw;
    out.hips = clampEuler('hips', [out.hips[0], out.hips[1] + y, out.hips[2]]);
    out.spine = clampEuler('spine', [out.spine[0], out.spine[1] - 0.6 * y, out.spine[2]]);
    out.chest = clampEuler('chest', [out.chest[0], out.chest[1] - 0.4 * y, out.chest[2]]);
  }
  const roll = g * wc * (body?.roll ?? spec.roll ?? PELVIS_ROLL_DEG), pyaw = g * wc * PELVIS_YAW_DEG;
  out.hips = clampEuler('hips', [out.hips[0], out.hips[1] + pyaw, out.hips[2] + roll]);
  out.spine = clampEuler('spine', [out.spine[0], out.spine[1] - 0.6 * pyaw, out.spine[2] - 0.55 * roll]);
  const shift = g * w * spec.hipShift, fwdM = g * f * HIP_FWD_M - leadBack + (body ? g * body.fore : 0);
  // body facing: the whole body turns on the planted feet (the root's yaw; the leg IK below keeps the ankles on their
  // targets, which were placed from the unturned root), toward the lagged gaze and with the weight
  const turn = face === undefined ? 0 : g * clamp(clamp(FACE_GAZE * face.gaze, -FACE_GAZE_MAX, FACE_GAZE_MAX) + face.arms + FACE_WEIGHT_DEG * wc, -FACE_MAX, FACE_MAX);
  if (turn) {
    const up = (1 - FACE_PELVIS) * turn / 2;
    out.spine = clampEuler('spine', [out.spine[0], out.spine[1] + up, out.spine[2]]);
    out.chest = clampEuler('chest', [out.chest[0], out.chest[1] + up, out.chest[2]]);
  }
  let r1: RootTransform = { ...root, x: root.x + left.x * shift + fwd.x * fwdM, z: root.z + left.z * shift + fwd.z * fwdM, yaw: root.yaw + FACE_PELVIS * turn };
  let f1 = fkFull(out, r1);
  // hips height: the weight leg keeps a soft knee, the free leg can always reach (knee >= weight knee + a little)
  const kneeMin = (s: 'l' | 'r') => {
    const own = out[`${s}_knee`][0];
    // the free side (w < 0: left is free) bends 3 deg more per unit weight, faded in over |w| 0.1-0.3 (was a switch)
    const free = ss(((s === 'l' ? -w : w) - 0.1) / 0.2);
    const target = spec.knee + (body ? body.freeKnee : 3) * Math.abs(wc) * free;
    return Math.max(own, own + g * (target - own));
  };
  let dy = Infinity;
  for (const s of ['l', 'r'] as const) {
    const H = f1.pos[`${s}_hip`], T = tgt[s].pos;
    const hd = Math.hypot(H.x - T.x, H.z - T.z);
    const L = legLen(kneeMin(s));
    if (L > hd) dy = Math.min(dy, Math.sqrt(L * L - hd * hd) - (H.y - T.y));
  }
  if (Number.isFinite(dy)) { r1 = { ...r1, y: r1.y + dy }; f1 = fkFull(out, r1); }
  if (body?.dip) { r1 = { ...r1, y: r1.y + g * body.dip }; f1 = fkFull(out, r1); }
  // (the pelvis turn stops short of the hips' twist range over the planted feet: a hip held at its yaw limit left the
  // foot turning and sliding on the floor, and the foot lock stepped it, hail_taxi@9102)
  if (body?.yaw) {
    const ph = headingOf(f1.rot.hips);
    let lo = -Infinity, hi = Infinity;
    for (const s of ['l', 'r'] as const) { const d = wrapDeg(headingOf(tgt[s].rot) - ph); lo = Math.max(lo, d - BODY_HIP_YAW_SAFE); hi = Math.min(hi, d + BODY_HIP_YAW_SAFE); }
    const y = g * body.yaw;
    // only the body's own turn is taken back (with the body off nothing here changes)
    const back = clamp(lo > hi ? (lo + hi) / 2 : clamp(0, lo, hi), -Math.abs(y), Math.abs(y));
    if (Math.abs(back) > 1e-6) {
      out.hips = clampEuler('hips', [out.hips[0], out.hips[1] + back, out.hips[2]]);
      out.spine = clampEuler('spine', [out.spine[0], out.spine[1] - 0.6 * back, out.spine[2]]);
      out.chest = clampEuler('chest', [out.chest[0], out.chest[1] - 0.4 * back, out.chest[2]]);
      f1 = fkFull(out, r1);
    }
  }
  // the IK solution replaces the legs only as the gate opens (at g -> 0 it may differ from the keyed legs by the
  // knee's swivel, which popped when the gate crossed its threshold)
  // (inside a walk's foot hand-off, a pelvis lowered for a handed foot re-solves the other leg onto its own ankle:
  // kept as keyed it went through the floor, and the grounding lifted the whole body: a stomping walk's landing foot
  // hovered 2 cm for 120 ms)
  const low = ho && Number.isFinite(dy) ? ss(-dy / 0.006) : 0;
  for (const s of ['l', 'r'] as const) {
    const k = ss(Math.max(g, fg[s], low) / 0.15);
    const sol = solveLeg(s, f1.pos[`${s}_hip`], f1.rot.hips, tgt[s].pos, tgt[s].rot);
    out[`${s}_hip`] = k >= 1 ? sol.hip : slerpE(out[`${s}_hip`], sol.hip, k);
    out[`${s}_knee`] = k >= 1 ? sol.knee : slerpE(out[`${s}_knee`], sol.knee, k);
    out[`${s}_ankle`] = k >= 1 ? sol.ankle : slerpE(out[`${s}_ankle`], sol.ankle, k);
  }
  return r1;
}

/** Gaze layer (in place on `out`); returns the eye angles [yaw, pitch] (deg, + = left / down) relative to the head. */
function applyGaze(out: Record<JointName, Euler>, root: RootTransform, spec: LivelySpec['gaze'], t: number, keep?: boolean, face = 0): [number, number] {
  // `root` is the unturned root (the gaze targets live in its frame); `face` (deg) is the body's facing turn on top of
  // it (applyStance), counted as part of the trunk's own turn so the head keeps its world target
  const cl = (j: JointName, e: Euler) => (keep ? clampEulerFrom(j, e, out[j]) : clampEuler(j, e));
  // a look beat's turn: the trunk follows the head late and partly (spine + chest take LOOK_TRUNK of the look beyond
  // the trunk's own turn, starting LOOK_TRUNK_LAG_MS after the head, more slowly); the head keeps its world target
  const gl = gazeAt(spec, t, root.yaw, LOOK_TRUNK_SLOW, -LOOK_TRUNK_LAG_MS);
  if (gl.own > 0.001) {
    const cy0 = face + out.hips[1] + out.spine[1] + out.chest[1];
    const add = gl.own * clamp(LOOK_TRUNK * (gl.yaw - cy0), -LOOK_TRUNK_MAX, LOOK_TRUNK_MAX);
    out.spine = cl('spine', [out.spine[0], out.spine[1] + 0.4 * add, out.spine[2]]);
    out.chest = cl('chest', [out.chest[0], out.chest[1] + 0.6 * add, out.chest[2]]);
  }
  const cy = face + out.hips[1] + out.spine[1] + out.chest[1];
  const cp = out.hips[0] + out.spine[0] + out.chest[0];
  const g = gazeAt(spec, t, root.yaw);
  // a deep bow / slump: the head follows the trunk (no craning up to hold the target)
  const deep = 1 - ss((cp - 18) / 22);
  g.w *= deep;
  g.pw *= deep;
  // a look beat's own head turn (g.own -> 1) may be steered all the way (up to the neck + head range), a plain gaze
  // target only +-45 deg on top of the pose
  const ymax = 70 + 25 * g.wide, kmax = 45 + 65 * g.wide;
  const dyaw = clamp(g.yaw - 0.8 * cy, -ymax, ymax), dpitch = clamp(g.pitch - 0.5 * cp, -35, 40);
  const hy = out.neck[1] + out.head[1], hp = out.neck[0] + out.head[0];
  // a down (vdir > 0) or up (< 0) gaze only pushes further that way; |vdir| blends between free and one-sided
  const free = dpitch - hp;
  // (weighted by vdir^2: a down -> up switch passes vdir = 0 without a corner, which stopped a fast look up in one frame)
  const dp = free + g.vdir * g.vdir * ((g.vdir > 0 ? Math.max(0, free) : Math.min(0, free)) - free);
  const ky = clamp(g.w * (dyaw - hy), -kmax, kmax), kp = clamp(g.pw * dp, -35, 35);
  out.neck = cl('neck', [out.neck[0] + 0.4 * kp, out.neck[1] + 0.4 * ky, out.neck[2] + 0.35 * spec.tilt]);
  out.head = cl('head', [out.head[0] + 0.6 * kp, out.head[1] + 0.6 * ky, out.head[2] + 0.65 * spec.tilt]);
  // eyes: same targets with saccade-fast transitions that start a little earlier
  const e = gazeAt(spec, t, root.yaw, 0.3, 40, true);
  const fy = cy + out.neck[1] + out.head[1], fp = cp + out.neck[0] + out.head[0];
  return [Math.round(clamp(e.yaw - fy, -18, 18) * 10) / 10 + 0, Math.round(clamp(e.pitch - fp, -15, 15) * 10) / 10 + 0];
}

// ---------- wrist follow-through (damped spring on the forearm's angular velocity) ----------
const TAP_MS = 30, TAPS = 11;
const W0 = 2 * Math.PI * FOLLOW.hz, SIG = FOLLOW.zeta * W0, WD = W0 * Math.sqrt(1 - FOLLOW.zeta ** 2), C = 2 * FOLLOW.zeta * W0;
/** Kernel weights per tap: -(c h(tau) + h'(tau)) d tau (the hand's lag from the forearm's past angular velocity). */
const KERNEL = Array.from({ length: TAPS }, (_, k) => {
  const tau = (k + 0.5) * TAP_MS / 1000;
  const h = (Math.exp(-SIG * tau) * Math.sin(WD * tau)) / WD;
  const hp = Math.exp(-SIG * tau) * (Math.cos(WD * tau) - (SIG / WD) * Math.sin(WD * tau));
  return -(C * h + hp) * (TAP_MS / 1000) * FOLLOW.gain;
});
const CHAIN: Record<'l' | 'r', JointName[]> = { l: ['hips', 'spine', 'chest', 'l_shoulder', 'l_elbow'], r: ['hips', 'spine', 'chest', 'r_shoulder', 'r_elbow'] };
const CHAIN_ALL: readonly JointName[] = ['hips', 'spine', 'chest', 'l_shoulder', 'l_elbow', 'r_shoulder', 'r_elbow'];
const ARMS: readonly JointName[] = ['l_shoulder', 'l_elbow', 'r_shoulder', 'r_elbow'];
function forearmQ(j: Record<JointName, Euler>, s: 'l' | 'r', out: Quaternion): Quaternion {
  out.identity();
  for (const n of CHAIN[s]) out.multiply(eulerToQuat(j[n], _q2));
  return out;
}

function followThrough(chain: ChainSampler, t: number): Record<'l' | 'r', Euler> {
  const res: Record<'l' | 'r', Euler> = { l: [0, 0, 0], r: [0, 0, 0] };
  const frames = Array.from({ length: TAPS + 1 }, (_, k) => chain(t - k * TAP_MS, CHAIN_ALL));
  for (const s of ['l', 'r'] as const) {
    const Q = frames.map((f) => forearmQ(f, s, new Quaternion()));
    if (Q[0].angleTo(Q[TAPS]) < 0.5 * D && Q[0].angleTo(Q[TAPS >> 1]) < 0.5 * D) continue;
    const inv0 = Q[0].clone().invert();
    const o = new Vector3();
    for (let k = 0; k < TAPS; k++) {
      // rotation from tap k+1 to tap k (local to tap k), as angular velocity, expressed in the current forearm frame
      const dq = Q[k + 1].clone().invert().multiply(Q[k]);
      if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
      const ang = 2 * Math.acos(Math.min(1, dq.w));
      if (ang < 1e-6) continue;
      const sn = Math.sin(ang / 2);
      _v.set(dq.x / sn, dq.y / sn, dq.z / sn).multiplyScalar(ang / (TAP_MS / 1000));
      _v.applyQuaternion(inv0.clone().multiply(Q[k]));
      o.addScaledVector(_v, KERNEL[k]);
    }
    const deg = o.multiplyScalar(1 / D);
    const mag = Math.hypot(deg.x, deg.z);
    const k = mag > FOLLOW.maxDeg ? FOLLOW.maxDeg / mag : 1;
    res[s] = [deg.x * k, 0, deg.z * k];
  }
  return res;
}

/**
 * Arm-relax gate per side (1 = hanging, relaxed). `armFree` is a function of the pose, so an arm that swings through
 * its 18-30 deg fade band in 40 ms got its whole relax offset (elbow 12-24 deg) in those 40 ms: a pop. The gate is
 * averaged over a +-RELAX_WINDOW_MS triangle window of the key path (60 ms: wider windows also smoothed away real
 * arm dynamics, eval20 realism 0.574 at 60 ms vs 0.567 at 150 ms, and removed no more pops).
 */
export const RELAX_WINDOW_MS = 60;
const RELAX_TAPS = [-1, -0.5, 0, 0.5, 1];
function relaxGate(out: Record<JointName, Euler>, chain: ChainSampler | undefined, t: number): Record<'l' | 'r', number> {
  if (!chain) return { l: armFree(out, "l"), r: armFree(out, "r") };
  let wl = 0, wr = 0, ws = 0;
  for (const x of RELAX_TAPS) {
    const f = chain(t + x * RELAX_WINDOW_MS, ARMS);
    const wt = 1 - Math.abs(x) + 0.25;
    wl += wt * armFree(f, 'l');
    wr += wt * armFree(f, 'r');
    ws += wt;
  }
  return { l: wl / ws, r: wr / ws };
}

/**
 * Apply the liveliness layer to one key-sampled pose. Returns new objects (inputs untouched), re-grounded with the
 * sample's airborne lift kept, plus the eye angles.
 */
export function applyLively(joints: Record<JointName, Euler>, root: RootTransform, spec: LivelySpec, tMs: number, chain?: ChainSampler): LivelySample {
  const out = {} as Record<JointName, Euler>;
  for (const j of JOINTS) out[j] = [...joints[j]] as Euler;
  const lift = root.y - groundOffset(joints, ZERO);
  // arms first (the stance's chest counter-roll then carries them)
  // a loaded arm (carry.ts) gets neither: 0 inside its windows, ramped over 250 ms at the edges
  const unloaded = (sd: 'l' | 'r') => {
    let g = 1;
    for (const w of spec.arms.loaded ?? []) if (w.side === sd) { const d = Math.max(w.t0 - tMs, tMs - w.t1) / 250; g = Math.min(g, d <= 0 ? 0 : d >= 1 ? 1 : d * d * (3 - 2 * d)); }
    return g;
  };
  if (spec.arms.relax) {
    const freeOf = relaxGate(out, chain, tMs);
    for (const s of ['l', 'r'] as const) {
      const a = freeOf[s] * unloaded(s);
      const sg = s === 'l' ? 1 : -1;
      const wk = a + (1 - a) * RELAX.gestureWrist;
      const pa = spec.posture?.arm[s] ?? [0, 0, 0];
      out[`${s}_shoulder`] = [out[`${s}_shoulder`][0] + (RELAX.shoulderX + pa[0]) * a, out[`${s}_shoulder`][1], out[`${s}_shoulder`][2] + sg * (RELAX.shoulderZ + pa[1]) * a];
      const el: Euler = [out[`${s}_elbow`][0] - (RELAX.elbow + pa[2]) * a, 0, 0];
      out[`${s}_elbow`] = spec.keepRange ? clampEulerFrom(`${s}_elbow`, el, out[`${s}_elbow`]) : clampEuler(`${s}_elbow`, el);
      out[`${s}_wrist`] = [out[`${s}_wrist`][0] + RELAX.wristX * wk, out[`${s}_wrist`][1], out[`${s}_wrist`][2] + sg * RELAX.wristZ * wk];
    }
  }
  if (spec.arms.follow && chain) {
    const ft = followThrough(chain, tMs);
    for (const s of ['l', 'r'] as const) {
      const w = out[`${s}_wrist`];
      const u = unloaded(s);
      out[`${s}_wrist`] = [w[0] + ft[s][0] * u, w[1], w[2] + ft[s][2] * u];
    }
  }
  if (spec.posture) {
    const [lx, lz] = spec.posture.lean;
    out.spine = [out.spine[0] + lx / 2, out.spine[1], out.spine[2] + lz / 2];
    out.chest = [out.chest[0] + lx / 2, out.chest[1], out.chest[2] + lz / 2];
  }
  // (the facing follows looks at things, not the look back at the viewer: with root yaw 0 a viewer target reads 0, so a
  // body turned away by a turn beat is not pulled back toward the camera)
  const face = spec.face ? { gaze: gazeAt(spec.gaze, tMs, 0, FACE_SLOW, -FACE_LAG_MS).yaw, arms: chain ? armFacing(chain, tMs) : 0 } : undefined;
  // pose calibration (posecal.ts): the keyed head's flexion, turn and tilt re-split between the neck and the head
  if (calHeadOn(spec.stance.poseCal)) {
    const n = out.neck, h = out.head;
    const [n0, h0] = calHead(0, n[0], h[0]), [n1, h1] = calHead(1, n[1], h[1]), [n2, h2] = calHead(2, n[2], h[2]);
    out.neck = [n0, n1, n2];
    out.head = [h0, h1, h2];
  }
  let r = applyStance(out, root, spec.stance, tMs, lift, face, spec.stance.poseCal || spec.stance.body ? chain : undefined);
  const eyes = applyGaze(out, { ...r, yaw: root.yaw }, spec.gaze, tMs, spec.keepRange, r.yaw - root.yaw);
  if (spec.posture) out.head = [out.head[0] + spec.posture.head[0], out.head[1] + spec.posture.head[1], out.head[2]];
  for (const j of JOINTS) out[j] = spec.keepRange ? clampEulerFrom(j, out[j], joints[j]) : clampEuler(j, out[j]);
  r = { ...r, y: groundOffset(out, ZERO) + lift };
  return { joints: out, root: r, eyes };
}

