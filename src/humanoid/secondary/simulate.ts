// Secondary-motion layer, the simulation (docs/secondary.md). Pre-simulates a clip once on a fixed 120 Hz grid and
// stores, per step and per joint, the rotation to put in front of the primary pose's local rotation. Sampling then
// interpolates the table (./apply.ts), so sampleClip(t) is a pure function of t (any query order gives the same pose).
//
// Model (all angles small, each segment an angular mass-spring about its joint, in its parent's frame):
//   δ'' = ω² (δ_static − δ) − 2 ζ ω δ' − m · α_primary + impulses
//   δ_static  inertial deflection of the segment's centre of mass under its joint's linear acceleration a
//             (pelvis bounce, chest sway, upper-arm swing for the forearm): C · r̂ × (−a_eff) / g, with
//             a_eff = inertia · a_horizontal + bounceCoupling · a_vertical, plus a trunk flexion on vertical load
//   m · α     the segment resists its own primary angular acceleration (arms: armMomentum, head: headLag,
//             trunk: a little): drag while a swing speeds up, overshoot + settle when it stops (a hit)
//   head      also resists the chest's world angular acceleration (stabilisation: the gaze stays steadier, then
//             catches up through its spring)
//   pelvis    counter-rotation on weight shifts: the pelvis yaws/rolls toward the weight foot (filtered through the
//             trunk spring), spine and chest counter so the shoulders turn the other way
//   chest     pop on accents: a velocity kick into chest/spine extension
//   lag       an explicit follow-through delay at the distal end of each chain
// Pure and browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { JointName, RootTransform } from '../types.js';
import { OFFSETS, eulerToQuat, fkFull, type JointPose } from '../skeleton.js';
import type { SecondaryChain, SecondaryParams, SecondarySpec } from './params.js';
import { legFrameOf, solveLegs } from '../anatomy/footwork.js';
import { maxViolation } from '../anatomy/feasible.js';

export const SIM_HZ = 120;
export const SIM_DT = 1000 / SIM_HZ;
const SUB = 2;
const G = 9.81;

/** Joints the table stores (hips = pelvis counter-rotation; the legs are re-solved at sample time). */
export const SEC_JOINTS = ['hips', 'spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] as const satisfies readonly JointName[];
export type SecJoint = (typeof SEC_JOINTS)[number];

interface Seg {
  j: Exclude<SecJoint, 'hips'>;
  parent: JointName;
  chain: SecondaryChain;
  /** Centre of mass of everything the joint carries, in the joint's local frame (m). */
  com: [number, number, number];
  /** Compliance: deflection (rad) per g of perpendicular acceleration at the calibrated gain. */
  C: number;
  /** Which knob scales its own-angular-momentum term, and the base factor. */
  mom: 'torso' | 'head' | 'arm';
  /** Hinge: only the X axis is free. */
  hinge?: boolean;
  /** Share of `lag` (sample.ts OVERLAP_CHAIN). */
  lagShare: number;
}

const SEGS: Seg[] = [
  { j: 'spine', parent: 'hips', chain: 'torso', com: [0, 0.18, 0.03], C: 0.025, mom: 'torso', lagShare: 0.1 },
  { j: 'chest', parent: 'spine', chain: 'torso', com: [0, 0.16, 0.035], C: 0.035, mom: 'torso', lagShare: 0.2 },
  { j: 'neck', parent: 'chest', chain: 'head', com: [0, 0.12, 0.03], C: 0.05, mom: 'head', lagShare: 0.35 },
  { j: 'head', parent: 'neck', chain: 'head', com: [0, 0.09, 0.035], C: 0.07, mom: 'head', lagShare: 0.75 },
  { j: 'l_shoulder', parent: 'chest', chain: 'arm', com: [0, -0.2, 0], C: 0.05, mom: 'arm', lagShare: 0.25 },
  { j: 'r_shoulder', parent: 'chest', chain: 'arm', com: [0, -0.2, 0], C: 0.05, mom: 'arm', lagShare: 0.25 },
  { j: 'l_elbow', parent: 'l_shoulder', chain: 'forearm', com: [0, -0.16, 0], C: 0.06, mom: 'arm', hinge: true, lagShare: 0.6 },
  { j: 'r_elbow', parent: 'r_shoulder', chain: 'forearm', com: [0, -0.16, 0], C: 0.06, mom: 'arm', hinge: true, lagShare: 0.6 },
  { j: 'l_wrist', parent: 'l_elbow', chain: 'forearm', com: [0, -0.07, 0], C: 0.06, mom: 'arm', lagShare: 1 },
  { j: 'r_wrist', parent: 'r_elbow', chain: 'forearm', com: [0, -0.07, 0], C: 0.06, mom: 'arm', lagShare: 1 },
];

/** Calibration constants (one place to tune). */
export const SEC_K = {
  /** Own-momentum factor per unit knob (arms / head / trunk). */
  momArm: 0.3, momHead: 0.35, momTorso: 0.15,
  /** Trunk flexion (rad) per g of vertical acceleration per unit bounceCoupling (the column folds under load). */
  bounceFlex: 0.06,
  /** Counter-rotation at full weight transfer, per unit knob (deg): pelvis yaw, pelvis roll. */
  pelvisYaw: 7, pelvisRoll: 4,
  /** Pelvis travel toward one foot that counts as a full weight transfer (m). */
  weightShiftM: 0.08,
  /** Time constant (s) of the weight signal's high-pass: holds longer than this stop counter-rotating. */
  weightHoldS: 1.2,
  /** Spine / chest share of the pelvis counter (negative = against it): shoulders end at ~ -0.4 x the pelvis yaw. */
  counterSpine: -0.6, counterChest: -0.8,
  /** Head stabilisation split over neck / head. */
  stabNeck: 0.55, stabHead: 0.45,
  /** Accent pop split spine / chest, and a cap on the per-segment deflection (rad) as a safety net. */
  popSpine: 0.35, popChest: 0.65, maxDefl: 0.35,
  /**
   * Arms are held by muscle, not hung: the inertial (static) deflection of the arm and forearm saturates at this many
   * rad (soft, tanh), so a hard bounce (a hopping gallop, ~2-3 g at the pelvis) bobs the hands a few cm instead of
   * flapping them (docs/structural.md). Below ~0.5 g the response is unchanged.
   */
  maxStaticArm: 0.12,
  /** The same for the trunk column (spine, chest; the fold under vertical load included). */
  maxStaticTorso: 0.06,
  /**
   * Cycle-driven limbs (spec.cycleLimbs; docs/jitter.md): an arm that follows a cycle's path (the lasso loop) is under
   * active control, not hanging. Its springs keep this share of their drive (inertial deflection and own momentum),
   * damp at least at `cycleZeta`, and the shoulder cancels this share of the trunk's secondary rotation (pelvis
   * counter-rotation, spine and chest springs, accent pops), so the hand keeps its loop instead of riding the trunk's
   * rocking at the bounce rate.
   */
  cycleDrive: 0.25, cycleZeta: 1, cycleHold: 0.85,
};

/** Fade (ms) of a cycle-driven limb's damping in and out. */
export const CYCLE_LIMB_FADE_MS = 150;

/** Weight (0..1) of side `side`'s cycle-driven damping at t. */
export function cycleLimbWeight(spec: SecondarySpec, side: 'l' | 'r', t: number): number {
  const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const f = CYCLE_LIMB_FADE_MS;
  let w = 0;
  for (const [s, t0, t1] of spec.cycleLimbs ?? []) if (s === side) w = Math.max(w, Math.min(ss((t - t0 + f) / f), ss((t1 + f - t) / f)));
  return w;
}

export interface SecondaryTable {
  dt: number;
  n: number;
  /** n x SEC_JOINTS.length x 4 (x, y, z, w): the parent-frame rotation to pre-multiply onto the primary local rotation. */
  q: Float32Array;
}

export interface PrimarySample { joints: JointPose; root: RootTransform }

const NEUTRAL = (): SecondaryParams => ({
  springs: { torso: { hz: 3, zeta: 0.7 }, head: { hz: 2.5, zeta: 0.6 }, arm: { hz: 3, zeta: 0.5 }, forearm: { hz: 4, zeta: 0.45 } },
  inertia: 0, bounceCoupling: 0, lag: 0, counterRotation: 0, headLag: 0, armMomentum: 0, accentPop: 0,
});

/** Weight (0..1) of the dance parameters at t. */
export function danceWeight(spec: SecondarySpec, t: number): number {
  const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const f = Math.max(1, spec.fade ?? 150);
  let w = 0;
  for (const [t0, t1] of spec.windows ?? []) w = Math.max(w, Math.min(ss((t - t0 + f) / f), ss((t1 + f - t) / f)));
  return w;
}

/** Parameters in effect at t (acting <-> dance blended across the window fades; a missing side is the identity). */
export function paramsAt(spec: SecondarySpec, t: number): SecondaryParams {
  const a = spec.acting ?? NEUTRAL(), d = spec.dance ?? NEUTRAL();
  const w = spec.dance ? danceWeight(spec, t) : 0;
  if (w <= 0) return a;
  if (w >= 1) return d;
  const L = (x: number, y: number) => x + (y - x) * w;
  const springs = {} as SecondaryParams['springs'];
  for (const c of Object.keys(a.springs) as SecondaryChain[]) springs[c] = { hz: L(a.springs[c].hz, d.springs[c].hz), zeta: L(a.springs[c].zeta, d.springs[c].zeta) };
  return {
    springs, inertia: L(a.inertia, d.inertia), bounceCoupling: L(a.bounceCoupling, d.bounceCoupling), lag: L(a.lag, d.lag),
    counterRotation: L(a.counterRotation, d.counterRotation), headLag: L(a.headLag, d.headLag), armMomentum: L(a.armMomentum, d.armMomentum), accentPop: L(a.accentPop, d.accentPop),
  };
}

/** Drive smoothing (docs/jitter.md): Gaussian sigma (ms) of the springs' input velocities; accent kick spread (ms). */
export const SEC_SMOOTH = { driveMs: 18, kickMs: 60 } as const;

/** Gaussian low-pass of a vector series (sigma in steps), edges clamped. */
function gaussSmooth(xs: Vector3[], sigma: number): Vector3[] {
  if (!(sigma > 0.3)) return xs;
  const R = Math.ceil(3 * sigma);
  const w = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * sigma * sigma)));
  const ws = w.reduce((a, b) => a + b, 0);
  return xs.map((_, k) => {
    const o = new Vector3();
    for (let i = -R; i <= R; i++) o.addScaledVector(xs[Math.min(xs.length - 1, Math.max(0, k + i))], w[i + R] / ws);
    return o;
  });
}

// ---------- rotation vectors ----------
const _v = new Vector3();
function logQ(q: Quaternion, out: Vector3): Vector3 {
  let { x, y, z, w } = q;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return out.set(2 * x, 2 * y, 2 * z);
  const a = (2 * Math.atan2(s, w)) / s;
  return out.set(x * a, y * a, z * a);
}
export function expV(v: Vector3, out = new Quaternion()): Quaternion {
  const th = v.length();
  if (th < 1e-9) return out.set(v.x / 2, v.y / 2, v.z / 2, 1).normalize();
  const s = Math.sin(th / 2) / th;
  return out.set(v.x * s, v.y * s, v.z * s, Math.cos(th / 2));
}

/**
 * Pre-simulate the layer over [0, durationMs] on a fixed grid. `primaryAt(t)` is the layered primary sample (no
 * secondary, no anatomy projection).
 */
export function simulateSecondary(spec: SecondarySpec, durationMs: number, primaryAt: (t: number) => PrimarySample): SecondaryTable {
  const dt = SIM_DT;
  const n = Math.max(2, Math.ceil(durationMs / dt) + 1);
  const tOf = (k: number) => Math.min(durationMs, k * dt);
  // 1. primary on the grid: local rotations (SEC joints), world positions + rotations of the parents
  const local: Quaternion[][] = [];
  const pos: Record<string, Vector3>[] = [];
  const wrot: Record<string, Quaternion>[] = [];
  const weightSig: number[] = [];
  const standing: number[] = [];
  const legsPrimary: JointPose[] = [];
  for (let k = 0; k < n; k++) {
    const s = primaryAt(tOf(k));
    legsPrimary.push(s.joints);
    const f = fkFull(s.joints, s.root);
    local.push(SEC_JOINTS.map((j) => eulerToQuat(s.joints[j])));
    pos.push(f.pos as unknown as Record<string, Vector3>);
    wrot.push(f.rot as unknown as Record<string, Quaternion>);
    // weight signal: the pelvis over one foot (body frame, -1 = right .. +1 = left), only on standing legs
    const yaw = (s.root.yaw * Math.PI) / 180;
    const lx = (p: Vector3) => p.x * Math.cos(yaw) - p.z * Math.sin(yaw);
    const la = lx(f.pos.l_ankle), ra = lx(f.pos.r_ankle), hx = lx(f.pos.hips);
    // a full transfer = the pelvis WEIGHT_SHIFT_M toward one foot (or over it on a narrow stance)
    const scale = Math.max(0.03, Math.min(SEC_K.weightShiftM, Math.abs(la - ra) / 2));
    weightSig.push(Math.max(-1, Math.min(1, (hx - (la + ra) / 2) / scale)) * Math.sign(la - ra || 1));
    const hipsY = f.pos.hips.y - Math.min(f.pos.l_ankle.y, f.pos.r_ankle.y);
    standing.push(hipsY > 0.55 ? 1 : hipsY < 0.45 ? 0 : (hipsY - 0.45) / 0.1);
  }
  // 2. accents (ms, strength), as step indices. Each kick is spread over KICK_MS from the accent (raised cosine, same
  // total): a one-step velocity kick was a velocity step in the trunk and head on every count.
  const kicks = new Map<number, number>();
  const KR = Math.max(1, Math.round(SEC_SMOOTH.kickMs / dt));
  const kw = Array.from({ length: KR }, (_, i) => 1 - Math.cos((2 * Math.PI * (i + 0.5)) / KR));
  const kws = kw.reduce((a, b) => a + b, 0);
  for (const [ta, st] of spec.accents ?? []) {
    const k0 = Math.round(ta / dt);
    for (let i = 0; i < KR; i++) {
      const k = k0 + i;
      if (k > 0 && k < n) kicks.set(k, (kicks.get(k) ?? 0) + (st * kw[i]) / kws);
    }
  }
  // 2b. the springs' drive: each segment's own angular velocity and its joint's linear velocity (half a step ahead),
  // low-passed (Gaussian, SEC_SMOOTH.driveMs). Their per-step change is the acceleration the springs answer; taken raw,
  // every kink in the primary (a foot landing, a key corner) was a one-step acceleration spike, i.e. a kick.
  const omS: Vector3[][] = [], vS: Vector3[][] = [];
  {
    const q1 = new Quaternion(), q2 = new Quaternion();
    for (let i = 0; i < SEGS.length; i++) {
      const sg = SEGS[i], li = SEC_JOINTS.indexOf(sg.j);
      const om: Vector3[] = [], v: Vector3[] = [];
      for (let k = 0; k < n; k++) {
        const kp = Math.min(n - 1, k + 1);
        om.push(logQ(q1.copy(local[kp][li]).multiply(q2.copy(local[k][li]).invert()), new Vector3()).multiplyScalar(1000 / dt));
        v.push(pos[kp][sg.j].clone().sub(pos[k][sg.j]).multiplyScalar(1000 / dt));
      }
      omS.push(gaussSmooth(om, SEC_SMOOTH.driveMs / dt));
      vS.push(gaussSmooth(v, SEC_SMOOTH.driveMs / dt));
    }
  }
  // 3. counter-rotation: the weight signal through the trunk spring, then scaled down wherever the re-solved legs
  // would leave their joint ranges (the anatomy projection would then move the planted feet), the scale smoothed
  const crYaw = new Float64Array(n), crRoll = new Float64Array(n);
  {
    let wf = 0, wfv = 0, base = weightSig[0] * standing[0];
    const scale = new Float64Array(n).fill(1);
    for (let k = 0; k < n; k++) {
      const P = paramsAt(spec, tOf(k));
      const w = 2 * Math.PI * P.springs.torso.hz, h = dt / 1000;
      // high-passed: a weight SHIFT counter-rotates; a pelvis held off-centre does not twist the body for good
      const sig = weightSig[k] * standing[k];
      base += (sig - base) * Math.min(1, h / SEC_K.weightHoldS);
      wfv += h * (w * w * (sig - base - wf) - 2 * w * wfv);
      wf += h * wfv;
      const cr = P.counterRotation * standing[k];
      crYaw[k] = cr * SEC_K.pelvisYaw * wf;
      crRoll[k] = cr * SEC_K.pelvisRoll * wf;
      if (Math.abs(crYaw[k]) + Math.abs(crRoll[k]) > 0.05) scale[k] = feasibleScale(legsPrimary[k], crYaw[k], crRoll[k]);
    }
    // running minimum over +-80 ms, then a +-80 ms moving average: no frame-to-frame pops
    const R = Math.round(80 / dt);
    const mn = new Float64Array(n), sm = new Float64Array(n);
    for (let k = 0; k < n; k++) { let m = 1; for (let i = Math.max(0, k - R); i <= Math.min(n - 1, k + R); i++) m = Math.min(m, scale[i]); mn[k] = m; }
    for (let k = 0; k < n; k++) { let a = 0, c = 0; for (let i = Math.max(0, k - R); i <= Math.min(n - 1, k + R); i++) { a += mn[i]; c++; } sm[k] = a / c; }
    for (let k = 0; k < n; k++) { crYaw[k] *= sm[k]; crRoll[k] *= sm[k]; }
  }
  // 4. integrate
  const J = SEC_JOINTS.length;
  const q = new Float32Array(n * J * 4);
  const idx = (j: SecJoint) => SEC_JOINTS.indexOf(j);
  const d = SEGS.map(() => new Vector3());
  const dv = SEGS.map(() => new Vector3());
  const prevW = SEGS.map(() => new Vector3());
  const prevV = SEGS.map(() => new Vector3());
  const chestPrevW = new Vector3();
  const tmpQ = new Quaternion(), tmpQ2 = new Quaternion(), inv = new Quaternion();
  const om = new Vector3(), vel = new Vector3(), acc = new Vector3(), r = new Vector3(), tq = new Vector3(), dstat = new Vector3();
  const chestW = new Vector3(), chestAlpha = new Vector3(), torsoAcc = new Vector3();
  const delta = SEGS.map(() => new Quaternion());
  const cycle = !!spec.cycleLimbs?.length;
  const trunkSec = new Quaternion(), trunkPrim = new Quaternion(), hold = new Quaternion();
  const shDisp = { l: new Vector3(), r: new Vector3() }, dA = new Vector3(), dB = new Vector3();
  const OFF = { spine: new Vector3(...OFFSETS.spine), chest: new Vector3(...OFFSETS.chest), l_shoulder: new Vector3(...OFFSETS.l_shoulder), r_shoulder: new Vector3(...OFFSETS.r_shoulder) };
  /** Accumulate (secondary - primary) of one trunk offset into both shoulders' displacement (or one side's). */
  const addTrunkDisp = (qs: Quaternion, qp: Quaternion, off: Vector3, only?: 'l' | 'r') => {
    dA.copy(off).applyQuaternion(qs).sub(dB.copy(off).applyQuaternion(qp));
    if (only !== 'r') shDisp.l.add(dA);
    if (only !== 'l') shDisp.r.add(dA);
  };
  for (let k = 0; k < n; k++) {
    const P = paramsAt(spec, tOf(k));
    const kp = Math.min(n - 1, k + 1);
    // chest world angular velocity (half step ahead) and its change: what the head resists
    logQ(tmpQ.copy(wrot[kp].chest).multiply(inv.copy(wrot[k].chest).invert()), chestW).multiplyScalar(1000 / dt);
    chestAlpha.copy(chestW).sub(chestPrevW);
    chestPrevW.copy(chestW);
    torsoAcc.set(0, 0, 0);
    const pelvisYaw = crYaw[k], pelvisRoll = crRoll[k];
    const cw = { l: cycle ? cycleLimbWeight(spec, 'l', tOf(k)) : 0, r: cycle ? cycleLimbWeight(spec, 'r', tOf(k)) : 0 };
    // the trunk's secondary rotation (root frame -> chest), for cycle-driven arms to hold their path against
    // (and the shoulder joint's displacement by it: the hips -> spine -> chest -> shoulder offsets, secondary vs primary)
    if (cycle) {
      trunkSec.copy(eulerToQuat([0, pelvisYaw, pelvisRoll], tmpQ2)).multiply(local[k][idx('hips')]);
      trunkPrim.copy(local[k][idx('hips')]);
      shDisp.l.set(0, 0, 0); shDisp.r.set(0, 0, 0);
      addTrunkDisp(trunkSec, trunkPrim, OFF.spine);
    }
    for (let i = 0; i < SEGS.length; i++) {
      const sg = SEGS[i];
      const sp = P.springs[sg.chain];
      // a cycle-driven arm (spec.cycleLimbs): reduced drive, at least cycleZeta damping
      const cyc = sg.chain === 'arm' || sg.chain === 'forearm' ? cw[sg.j[0] as 'l' | 'r'] : 0;
      const drive = 1 - (1 - SEC_K.cycleDrive) * cyc;
      const w = 2 * Math.PI * sp.hz, z = sp.zeta + Math.max(0, SEC_K.cycleZeta - sp.zeta) * cyc;
      const pi = inv.copy(wrot[k][sg.parent]).invert();
      // own primary angular velocity (parent frame, half step ahead, low-passed) and its change
      const li = idx(sg.j);
      om.copy(omS[i][k]);
      const dOm = vel.copy(om).sub(prevW[i]);
      prevW[i].copy(om);
      // joint linear velocity (world, half step ahead, low-passed) and its change = acceleration * dt
      const v = acc.copy(vS[i][k]);
      const dV = tq.copy(v).sub(prevV[i]);
      prevV[i].copy(v);
      if (k === 0) { dOm.set(0, 0, 0); dV.set(0, 0, 0); }
      // effective acceleration (world): horizontal x inertia, vertical x bounceCoupling
      const aEff = dV.multiplyScalar(1000 / dt);
      aEff.set(aEff.x * P.inertia, aEff.y * P.bounceCoupling, aEff.z * P.inertia);
      r.set(...sg.com).applyQuaternion(wrot[k][sg.j]).normalize();
      dstat.copy(r).cross(_v.copy(aEff).negate()).multiplyScalar(sg.C / G).applyQuaternion(pi);
      // the trunk column folds a little under vertical load (aEff.y already carries bounceCoupling)
      if (sg.chain === 'torso') dstat.x += (SEC_K.bounceFlex * aEff.y) / G;
      const cap = sg.chain === 'arm' || sg.chain === 'forearm' ? SEC_K.maxStaticArm : sg.chain === 'torso' ? SEC_K.maxStaticTorso : 0;
      if (cap) {
        const m0 = dstat.length();
        if (m0 > 1e-9) dstat.multiplyScalar((cap * Math.tanh(m0 / cap)) / m0);
      }
      if (cyc) dstat.multiplyScalar(drive);
      const m = (sg.mom === 'arm' ? SEC_K.momArm * P.armMomentum : sg.mom === 'head' ? SEC_K.momHead * P.headLag : SEC_K.momTorso * P.inertia) * drive;
      // integrate (SUB substeps; impulses applied once)
      const h = dt / 1000 / SUB;
      dv[i].addScaledVector(dOm, -m);
      if (sg.chain === 'head') {
        const stab = (sg.j === 'neck' ? SEC_K.stabNeck : SEC_K.stabHead) * P.headLag;
        dv[i].addScaledVector(_v.copy(chestAlpha).add(torsoAcc).applyQuaternion(pi), -stab);
        // damped against the WORLD (not the chest): the head resists the chest's angular velocity too, so it trails a
        // turning chest without overshooting it (gaze stabilisation)
        dv[i].addScaledVector(_v.copy(chestW).applyQuaternion(pi), -stab * 2 * z * w * (dt / 1000));
      }
      const kick = kicks.get(k);
      if (kick && P.accentPop > 0 && (sg.j === 'spine' || sg.j === 'chest')) {
        const share = sg.j === 'spine' ? SEC_K.popSpine : SEC_K.popChest;
        dv[i].x -= share * ((P.accentPop * Math.PI) / 180) * w * Math.E * kick;
      }
      const beforeV = sg.chain === 'torso' ? dv[i].clone() : undefined;
      for (let s = 0; s < SUB; s++) {
        dv[i].x += h * (w * w * (dstat.x - d[i].x) - 2 * z * w * dv[i].x);
        dv[i].y += h * (w * w * (dstat.y - d[i].y) - 2 * z * w * dv[i].y);
        dv[i].z += h * (w * w * (dstat.z - d[i].z) - 2 * z * w * dv[i].z);
        d[i].addScaledVector(dv[i], h);
      }
      if (sg.hinge) { d[i].y = 0; d[i].z = 0; dv[i].y = 0; dv[i].z = 0; }
      if (d[i].length() > SEC_K.maxDefl) { d[i].setLength(SEC_K.maxDefl); dv[i].multiplyScalar(0.5); }
      // the trunk's own angular change this step joins what the head resists (cascade)
      if (beforeV) torsoAcc.add(beforeV.sub(dv[i]).negate().applyQuaternion(wrot[k][sg.parent]));
      // rotation to store: exp(δ) · q(t − lag) · q(t)^-1, plus the counter-rotation
      const lagMs = P.lag * sg.lagShare;
      const ql = lagMs > 0 ? localAt(local, li, k - lagMs / dt, tmpQ) : tmpQ.copy(local[k][li]);
      const out = expV(d[i], delta[i]).multiply(ql).multiply(tmpQ2.copy(local[k][li]).invert());
      if (sg.j === 'spine' || sg.j === 'chest') {
        const f = sg.j === 'spine' ? SEC_K.counterSpine : SEC_K.counterChest;
        out.premultiply(eulerToQuat([0, f * pelvisYaw, f * pelvisRoll], tmpQ2));
        if (cycle) {
          trunkSec.multiply(out).multiply(local[k][li]);
          trunkPrim.multiply(local[k][li]);
          if (sg.j === 'spine') addTrunkDisp(trunkSec, trunkPrim, OFF.chest);
          else { addTrunkDisp(trunkSec, trunkPrim, OFF.l_shoulder, 'l'); addTrunkDisp(trunkSec, trunkPrim, OFF.r_shoulder, 'r'); }
        }
      }
      if (cyc && sg.chain === 'arm') {
        // hold the path (task space): cancel cycleHold of the trunk's secondary rotation at the shoulder (chest frame),
        // and swing the arm about the shoulder against the shoulder joint's displacement by it, so the hand stays on
        // its loop (small angle: the hand moves by ~ -disp across the arm; root frame, then into the chest's frame)
        const a = SEC_K.cycleHold * cyc;
        hold.copy(trunkSec).invert().multiply(trunkPrim);
        out.premultiply(tmpQ2.identity().slerp(hold, a));
        const side = sg.j[0] as 'l' | 'r';
        const rootQ = tmpQ2.copy(wrot[k].hips).multiply(inv.copy(local[k][idx('hips')]).invert());
        const arm = r.copy(pos[k][`${side}_wrist`]).sub(pos[k][sg.j]).applyQuaternion(rootQ.invert());
        const swing = _v.copy(arm).cross(shDisp[side]).multiplyScalar(-a / Math.max(0.05, arm.lengthSq()));
        const R = expV(swing, inv);
        out.premultiply(tmpQ2.copy(trunkSec).invert().multiply(R).multiply(trunkSec));
      }
      const o = (k * J + li) * 4;
      q[o] = out.x; q[o + 1] = out.y; q[o + 2] = out.z; q[o + 3] = out.w;
    }
    const ph = eulerToQuat([0, pelvisYaw, pelvisRoll], tmpQ2);
    const o = (k * J + idx('hips')) * 4;
    q[o] = ph.x; q[o + 1] = ph.y; q[o + 2] = ph.z; q[o + 3] = ph.w;
  }
  return { dt, n, q };
}

/** Primary local rotation of SEC joint `li` at fractional step x (clamped), slerped. */
function localAt(local: Quaternion[][], li: number, x: number, out: Quaternion): Quaternion {
  const n = local.length;
  const c = Math.max(0, Math.min(n - 1, x));
  const k0 = Math.floor(c), k1 = Math.min(n - 1, k0 + 1);
  return out.copy(local[k0][li]).slerp(local[k1][li], c - k0);
}

const LEGS = ['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'] as const;
/** Largest share (1, 0.8 .. 0) of the pelvis counter-rotation whose leg re-solve stays inside the leg joint ranges. */
function feasibleScale(p: JointPose, yaw: number, roll: number): number {
  const pick = (j: Partial<JointPose>) => Object.fromEntries(LEGS.map((n) => [n, j[n]!])) as Partial<JointPose>;
  const v0 = maxViolation(pick(p));
  const f = legFrameOf(p);
  const p0 = f.pelvis.clone();
  for (const s of [1, 0.8, 0.6, 0.4, 0.2]) {
    f.pelvis = eulerToQuat([0, s * yaw, s * roll]).multiply(p0);
    const sol = solveLegs(f).joints as Partial<JointPose>;
    if (maxViolation(sol) <= v0 + 0.3) return s;
  }
  return 0;
}
