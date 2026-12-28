// System 0 gait: root motion for step_* / turn_* beats as real stepping. Pure and deterministic; browser-safe.
//
// A beat that walks N steps (or side-steps, steps back, or turns on the spot) becomes a dense run of keys (every
// GAIT_KEY_MS) generated here:
//   - footsteps: alternating left/right foot placements along the root path (walk/back/turn), or step-together
//     pairs (side steps), ending with a closing step that brings the feet together. The stance foot is planted in
//     world space; only the swing foot moves (eased path with a lift arc).
//   - the root advances continuously (monotone cubic through "midway between the feet" after every landing, zero
//     velocity at the start and the end), sways ~2 cm over the stance foot and bobs (lowest in double support).
//   - legs are solved by analytic two-bone IK from the hip to the foot (knee hinge in the foot's sagittal plane), so
//     planted feet do not slide; forward walking rolls the foot (heel strike, flat, heel-off about the toe).
//   - pelvis yaw/roll, a chest counter-rotation and arm counter-swing driven by the actual foot spread (arms peak at
//     heel strike, fade in/out with the start/stop).
//   - turns rotate the root about its own position over 1-4 stepping moves (45 / 90 / 180 degrees).
// Timing: a step (half gait cycle) per tempo from the mocap timing study (docs/quality/timing-study.md: cycle
// 1.1-1.3 s, sad 1.7 s, happy 1.0 s); stride from the real walking clips (normal 0.57-0.73 m, sad 0.42-0.54 m).
import { Euler as TEuler, Matrix4, Quaternion, Vector3 } from 'three';
import { JOINTS, type JointName, type RootMove, type RootTransform } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, OFFSETS, clampEuler, fkFull, groundOffset, quatToEuler, type JointPose } from './skeleton.js';
import { postureFillDeg } from './idle.js';
import { blendPath } from './anatomy/feasible.js';

/** Walk arm-swing multipliers (1 = today's walk). */
export interface WalkArms {
  swing?: number; elbow?: number; counter?: number;
  /**
   * Speed-matched swing: walks slower than speedRef (m/s, step length / step time) swing (speed / speedRef)^speedExp
   * less (never more); with withSpeed the elbow bend and chest counter-rotation shrink by the same factor.
   */
  speedRef?: number; speedExp?: number; withSpeed?: boolean;
}
/**
 * Speed-matched walk arm swing (opt-in, CompileOptions.walkArms; docs/gait-style.md "Arm swing"): walks slower than
 * the normal tempo (0.66 m / 575 ms = 1.15 m/s) swing (speed / 1.15)^0.5 less. Real arm swing grows with speed
 * (1.4 + 36.8 x speed deg over 110 real walks); the engine's swing scaled with stride only, so its slow walks swung
 * like normal ones.
 */
export const WALK_ARMS_SPEED: WalkArms = { speedRef: 1.15, speedExp: 0.5 };

export interface GaitBase { x: number; z: number; yaw: number }
export type GaitKind = 'walk' | 'back' | 'side' | 'turn';

/** Step time (half a gait cycle, ms) per tempo: real cycles 1.0 s quick/happy, 1.15 s normal, 1.7 s slow/sad. */
export const GAIT_STEP_MS: Record<string, number> = { snappy: 500, normal: 575, slow: 850 };
/** Step length (m) per tempo when the step count is decided (real walks: 0.54-0.73 m normal/happy, 0.42-0.54 sad/old). */
export const GAIT_STRIDE_M: Record<string, number> = { snappy: 0.72, normal: 0.66, slow: 0.5 };
/** Legacy step length (m): a step beat without a decided step count moves this far (today's single step). */
export const LEGACY_STEP_M = 0.35;
/** Step length relative to the forward stride for steps back / side steps. */
export const GAIT_KIND_STRIDE: Record<GaitKind, number> = { walk: 1, back: 0.7, side: 0.55, turn: 0 };
/** Step time relative to a walking step (turning and side steps are a little quicker). */
export const GAIT_KIND_TIME: Record<GaitKind, number> = { walk: 1, back: 1, side: 0.85, turn: 0.8 };
/** Spacing of the generated keys (ms). */
export const GAIT_KEY_MS = 40;
/** Fraction of a step the swing foot is in the air (the rest is double support). */
export const SWING_FRAC = 0.8;
/**
 * Forward walks: the trailing heel starts to rise this fraction of a step before the other foot's heel strike (real
 * gait: heel rise at ~30-35 % of the cycle, contralateral strike at 50 %). 0 = heel-off only at the strike.
 */
export const GAIT_HEEL_RISE = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_HEEL_RISE ?? 0.2);
/**
 * Forward walks: toe-off foot pitch scale (1 = 22 deg per 0.62 m stride, capped at 28; real feet leave the floor at
 * ~50-60 deg, and the trailing knee should flex to ~40 deg by toe-off instead of straightening).
 */
export const GAIT_TOE_OFF = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_TOE_OFF ?? 1.5);
/** Forward walks: max pelvis vertical acceleration (m/s^2) of the height smoothing (0 = off). */
export const GAIT_PELVIS_ACC = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_PELVIS_ACC ?? 8);
/** A run's pelvis height smoothing (m/s^2): in a flight the body falls at g. */
const RUN_PELVIS_ACC = 30;
export const GAIT_BOB = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_GAIT_BOB ?? 1.5);
/** Most turn per stepping move (deg): 45 -> 1 move, 90 -> 2, 180 -> 4 (the old shuffle, HUMANOID_TURN=0). */
export const TURN_DEG_PER_STEP = 45;
/**
 * Step-pivot turns (docs/turnkneel.md; HUMANOID_TURN=0 = the old shuffle): up to 90 deg per stepping move (180 -> 2
 * moves and the closing step, 90 -> 1 and the closing step), the stance foot pivoting on its toe (heel up) toward the
 * new heading while the other foot is in the air, the swing foot lifted before it moves and set down vertically, the
 * pelvis following the mean of the feet's headings, the chest and head leading it (the eyes lead a real turn by
 * ~100-200 ms).
 */
export const TURN_PIVOT = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_TURN !== '0' };
export const TURN_PIVOT_DEG_PER_STEP = 90;
/** Step-pivot turns: step time relative to the old turn step (GAIT_KIND_TIME.turn). */
const TURN_PIVOT_STEP_K = 1.15;
/** Stance-foot pivot per move (deg, at most half the swing foot's turn), its heel lift at the middle of the pivot (deg). */
const TURN_PIVOT_MAX = 35;
/** Pelvis heading at a landing: the feet's mean heading, this share of the way toward the landed foot. */
const TURN_LAND_BIAS = 0.3;
/** Step-pivot turn weight shift: toward a point this far in front of the stance ankle (m: the forefoot it turns on), at most this far (m). */
const TURN_WEIGHT_FWD = 0.09;
const TURN_WEIGHT_MAX = 0.095;
const TURN_PIVOT_HEEL = 9;
/** Turn swing: lift (m), and the share of the swing at either end that is vertical only (lift-off / set-down). */
const TURN_LIFT = 0.08;
const TURN_LIFT_LEAD = 0.15;
/** How far ahead (ms) of the pelvis the head / chest face during a turn. */
const TURN_HEAD_LEAD_MS = 170;
const TURN_CHEST_LEAD_MS = 70;
/** Max steps per beat (keeps a walk under ~8 s even when slow). */
export const MAX_GAIT_STEPS = 8;

const THIGH = Math.abs(OFFSETS.l_knee[1]);
const SHIN = Math.abs(OFFSETS.l_ankle[1]);
const LEG_MAX = (THIGH + SHIN) * 0.999;

export function gaitKindOf(root: RootMove): GaitKind | null {
  if (root === 'step_forward') return 'walk';
  if (root === 'step_back') return 'back';
  if (root === 'step_left' || root === 'step_right') return 'side';
  if (root === 'turn_left' || root === 'turn_right') return 'turn';
  return null;
}

export interface GaitInput {
  move: RootMove;
  /** Start state (grounded): joints and floor base. */
  startJoints: JointPose;
  startBase: GaitBase;
  /** Target joints: upper body to blend to; its legs give the final stance (foot homes). */
  target: JointPose;
  /** Walking steps (step_*), >= 1. */
  steps: number;
  /** Step length (m) for this kind (already scaled). */
  strideM: number;
  /** Signed turn (deg), turn_* only (+ = left). */
  turnDeg: number;
  /** Step time (ms) for this kind (already scaled by tempo/personality). */
  stepMs: number;
  /** Upper-body blend time (ms) from the start pose to the target. */
  upperMs: number;
  /** First foot to move. */
  lead: 'l' | 'r';
  /** Arms that swing (resting arms; a gesturing arm keeps its pose). */
  swing: { l: boolean; r: boolean };
  /** Arm swing amplitude scale (1 = normal walk ~ +-16 deg at the shoulder). */
  armScale?: number;
  /**
   * Walk arm options (docs/gait-style.md "Arm swing"; absent = today's walk): swing scales the shoulder swing, elbow the
   * forward-swing elbow bend (the 12 deg part; the 8 deg carry bend stays), counter the chest's counter-rotation
   * against the pelvis.
   */
  walkArms?: WalkArms;
  /** Pelvis bounce scale (1 = today's bob; style100, docs/gait-style.md). */
  bobScale?: number;
  /** 'keep': bobScale scales the bounce about today's mean pelvis drop (default 'scale': the whole drop, 2026-12-19). */
  bobMean?: 'keep' | 'scale';
  /** Extra trunk lean (deg, + = forward) and head pitch (deg, + = down) while walking, faded in/out with the walk (style100). */
  leanDeg?: number;
  headDeg?: number;
  /** leanDeg / headDeg are targets: add only what the pose's own pitch (hips + spine + chest, neck + head) lacks. */
  postureFill?: boolean;
  /** Extra pelvis drop while walking (m, >= 0), faded in/out with the walk; the leg IK bends the knees (style100 crouch). */
  crouchM?: number;
  /** A sneak (docs/sneak.md; absent = the walk as before). */
  sneak?: SneakGait;
  /** Stomping steps (docs/stomp.md; absent = the walk as before). */
  stomp?: StompGait;
  /** A loaded walk (docs/carry.md; absent = the walk as before): more side sway, a deeper pelvic drop. */
  carry?: { swayM: number; rollDeg: number };
  /**
   * A stance step (docs/gen-bench.md "Script fidelity"; walk kind, one step): only `foot` moves, `stagger` m ahead of
   * (step_forward) or behind (step_back) the other foot, which stays planted; the root ends midway between them. Absent =
   * the walking step (both feet move, the walk ends with the feet side by side).
   */
  stance?: { foot: 'l' | 'r'; stagger: number };
  /** A run (forward only; absent = the walk as before): flights between the steps, a pumping arm swing (RunGait). */
  run?: RunGait;
}

/**
 * A run (docs/gen-bench.md "Footfalls"): the first step accelerates out of the stance (no flight), the running steps
 * take off before the other foot lands (a flight of `flight` of a step), the last one brakes and the closing step
 * brings the feet together. Each landing is `aheadM` ahead of the pelvis (the pelvis travels over the stance foot);
 * the pelvis is `crouchM` low, lowest mid-stance and `bobM` higher mid-flight; the swing foot's heel kicks up `liftM`
 * behind; the trunk leans `leanDeg` forward; the arms pump `armDeg` about elbows bent `elbowDeg`.
 */
export interface RunGait { flight: number; aheadM: number; crouchM: number; bobM: number; liftM: number; leanDeg: number; armDeg: number; elbowDeg: number; strike: number; toeOff: number }
/** The run's step time (ms) and length (m) per tempo: cadence 2.9-3.3 steps/s, 2.6-3.1 m/s (an easy run). */
export const RUN_STEP_MS: Record<string, number> = { snappy: 305, normal: 325, slow: 350 };
export const RUN_STRIDE_M: Record<string, number> = { snappy: 0.95, normal: 0.9, slow: 0.8 };
export const RUN_GAIT: RunGait = { flight: 0.25, aheadM: 0.26, crouchM: 0.045, bobM: 0.035, liftM: 0.2, leanDeg: 9, armDeg: 30, elbowDeg: 75, strike: -3, toeOff: 35 };

/**
 * A stomping walk: the swing foot lifted `liftM` high and fast (the knee comes up), most of the way to its new spot
 * early, a brief hang, then driven straight down flat (no heel strike, fastest at the contact); on each landing the
 * pelvis drops `dipM` (the knees give) and the trunk jolts `joltDeg` forward, recovering over `recoverMs`.
 */
export interface StompGait { liftM: number; dipM: number; joltDeg: number; recoverMs: number }

/**
 * A sneaking / tiptoeing walk: the pelvis held `crouchM` low through the whole walk (from the start pose's own drop and
 * into the target's: a crouched stance before and after keeps its knees), the ball of the foot touching down first
 * (`strike` deg heel-up at contact), the heel lowered slowly over `rollIn` of a step (or kept `stanceHeel` deg up: on the
 * toes), the swing foot lifted `liftM`, set down gently.
 */
export interface SneakGait { crouchM: number; strike: number; rollIn: number; stanceHeel: number; liftM: number }

/** Foot pitch (deg, + = heel up) of a pose's foot at the zero root. */
function footPitchOf(j: JointPose, side: 'l' | 'r'): number {
  const f = fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 });
  const h = new Vector3(...FOOT_HEEL).applyQuaternion(f.rot[`${side}_ankle`]), t = new Vector3(...FOOT_TOE).applyQuaternion(f.rot[`${side}_ankle`]);
  return Math.atan2(h.y - t.y, Math.hypot(t.x - h.x, t.z - h.z)) / DEG;
}

/** lift: a run's flight, the lowest foot point's height above the floor (m; absent = grounded). */
export interface GaitFrame { tMs: number; joints: JointPose; base: GaitBase; lift?: number }
export interface GaitPlan {
  frames: GaitFrame[];
  durationMs: number;
  endBase: GaitBase;
  /** Footstep contacts in order (world ankle xz when flat), for tests and debugging. */
  footsteps: { foot: 'l' | 'r'; x: number; z: number; yaw: number; landMs: number }[];
  /** Planted (stance) windows per foot [t0, t1] (ms, relative to the gait start). */
  stance: { foot: 'l' | 'r'; t0: number; t1: number }[];
  /** Swing windows per move [t0 toe-off, t1 landing] (ms, relative to the gait start), in order. */
  swings: { foot: 'l' | 'r'; t0: number; t1: number }[];
  /** Step-pivot turns: the stance foot's pivots on its toe (ms, relative to the gait start), in order. */
  pivots?: { foot: 'l' | 'r'; t0: number; t1: number }[];
  /** A run: its flights, both feet off the floor (ms, relative to the gait start), in order. */
  flights?: { t0: number; t1: number }[];
}

interface Contact { x: number; z: number; yaw: number }
interface Move { foot: 'l' | 'r'; s: number; to: Contact; t0: number; t1: number; strike: number; off: number; rollOut: number }

const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/**
 * Swing-foot progress: mostly smoothstep with a linear share, so the foot's speed peaks at ~1.33x its mean (a pure
 * minimum-jerk swing peaks at 1.9x: > 5 m/s for a 0.7 m step, which real feet do not do) and lands still moving a little.
 */
const swingEase = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : 0.35 * u + 0.65 * u * u * (3 - 2 * u));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Character-frame (lx = left, lz = forward) offset to world xz at yaw (deg). */
function toWorld(lx: number, lz: number, yawDeg: number): [number, number] {
  const r = yawDeg * DEG;
  return [lx * Math.cos(r) + lz * Math.sin(r), -lx * Math.sin(r) + lz * Math.cos(r)];
}
function toLocal(wx: number, wz: number, yawDeg: number): [number, number] {
  const r = yawDeg * DEG;
  return [wx * Math.cos(r) - wz * Math.sin(r), wx * Math.sin(r) + wz * Math.cos(r)];
}

/** Monotone cubic (Fritsch-Carlson) through (ts, vs), zero slope at both ends; clamped outside. */
export function monotoneCubic(ts: number[], vs: number[]): (t: number) => number {
  const n = ts.length;
  if (n === 1) return () => vs[0];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((vs[i + 1] - vs[i]) / Math.max(1e-9, ts[i + 1] - ts[i]));
  const m: number[] = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]; }
  }
  return (t: number) => {
    if (t <= ts[0]) return vs[0];
    if (t >= ts[n - 1]) return vs[n - 1];
    let i = 0;
    while (i < n - 2 && t > ts[i + 1]) i++;
    const h = ts[i + 1] - ts[i];
    const u = (t - ts[i]) / h;
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    return h00 * vs[i] + h10 * h * m[i] + h01 * vs[i + 1] + h11 * h * m[i + 1];
  };
}

/** Smooth (cosine) interpolation through knots; clamped outside. */
function cosineKnots(ts: number[], vs: number[]): (t: number) => number {
  return (t: number) => {
    if (t <= ts[0]) return vs[0];
    if (t >= ts[ts.length - 1]) return vs[vs.length - 1];
    let i = 0;
    while (i < ts.length - 2 && t > ts[i + 1]) i++;
    const u = (t - ts[i]) / Math.max(1e-9, ts[i + 1] - ts[i]);
    return lerp(vs[i], vs[i + 1], 0.5 - 0.5 * Math.cos(Math.PI * u));
  };
}

const _qx = new Quaternion();
const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);

/** World foot rotation for yaw (deg) and pitch (deg, + = heel up / toes down). */
function footQuat(yawDeg: number, pitchDeg: number): Quaternion {
  return new Quaternion().setFromAxisAngle(Y, yawDeg * DEG).multiply(_qx.setFromAxisAngle(X, pitchDeg * DEG));
}

/**
 * Ankle world position for a foot whose flat-foot ankle projection is c (xz), yaw and pitch. Heel up (pitch > 0)
 * pivots about the toe contact, toes up (pitch < 0) about the heel contact, so the contact point stays put.
 */
export function ankleFrom(c: Contact, pitchDeg: number): { pos: Vector3; q: Quaternion } {
  const q = footQuat(c.yaw, pitchDeg);
  const contact = pitchDeg >= 0 ? FOOT_TOE : FOOT_HEEL;
  const [px, pz] = toWorld(0, contact[2], c.yaw);
  const pivot = new Vector3(c.x + px, 0, c.z + pz);
  const off = new Vector3(...contact).applyQuaternion(q);
  return { pos: pivot.sub(off), q };
}

/**
 * Two-bone leg IK: sets `${side}_hip`, `${side}_knee`, `${side}_ankle` in `joints` (mutated) so the ankle reaches
 * `ankleW` and the foot has world rotation `footQ`, given the hips joint rotation already in `joints` and the root.
 * The knee hinge lies in the foot's sagittal plane (knee forward), or turned `kneeOut` deg outward about the hip-ankle
 * line. Unreachable targets straighten the leg.
 */
export function solveLeg(joints: JointPose, root: RootTransform, side: 'l' | 'r', ankleW: Vector3, footQ: Quaternion, kneeOut = 0): void {
  const f = fkFull(joints, root);
  const hipJ = `${side}_hip` as JointName, kneeJ = `${side}_knee` as JointName, ankJ = `${side}_ankle` as JointName;
  const hipsInv = f.rot.hips.clone().invert();
  const d = ankleW.clone().sub(f.pos[hipJ]).applyQuaternion(hipsInv);
  const len = Math.min(LEG_MAX, Math.max(Math.abs(THIGH - SHIN) + 1e-3, d.length()));
  const dh = d.clone().normalize();
  // hinge axis: the foot's lateral axis (hips frame), made perpendicular to the leg line
  const a = X.clone().applyQuaternion(footQ).applyQuaternion(hipsInv);
  a.addScaledVector(dh, -a.dot(dh));
  if (a.lengthSq() < 1e-8) a.set(1, 0, 0);
  a.normalize();
  // knee out (deg): the hinge turned about the leg line so the knee points outward (a wide squat)
  if (kneeOut) a.applyAxisAngle(dh, (side === 'l' ? -1 : 1) * kneeOut * DEG);
  const cosB = Math.min(1, Math.max(-1, (len * len - THIGH * THIGH - SHIN * SHIN) / (2 * THIGH * SHIN)));
  const beta = Math.acos(cosB);
  // leg line in the hip's own frame for knee flexion beta (thigh along -Y, hinge X)
  const dl = new Vector3(0, -(THIGH + SHIN * Math.cos(beta)), -SHIN * Math.sin(beta)).normalize();
  const Ml = new Matrix4().makeBasis(X, dl, X.clone().cross(dl));
  const Mw = new Matrix4().makeBasis(a, dh, a.clone().cross(dh));
  const qHip = new Quaternion().setFromRotationMatrix(Mw.multiply(Ml.transpose()));
  joints[hipJ] = clampEuler(hipJ, quatToEuler(qHip));
  joints[kneeJ] = clampEuler(kneeJ, [beta / DEG, 0, 0]);
  // ankle: foot world rotation relative to the (clamped) shin
  const f2 = fkFull(joints, root);
  joints[ankJ] = clampEuler(ankJ, quatToEuler(f2.rot[kneeJ].clone().invert().multiply(footQ)));
}

/** Character-frame ankle offsets (lx, lz) of a legs pose at the zero root. */
function footOffsets(j: JointPose): Record<'l' | 'r', [number, number]> {
  const f = fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 });
  return { l: [f.pos.l_ankle.x, f.pos.l_ankle.z], r: [f.pos.r_ankle.x, f.pos.r_ankle.z] };
}

/** Plans and samples a gait. Frames are every GAIT_KEY_MS from GAIT_KEY_MS to durationMs (last frame = end state). */
export function planGait(inp: GaitInput): GaitPlan {
  const kind = gaitKindOf(inp.move)!;
  // a step-pivot turn's steps turn twice as far as the old shuffle's: a little longer each
  const Ts = kind === 'turn' && TURN_PIVOT.on ? Math.round(inp.stepMs * TURN_PIVOT_STEP_K) : inp.stepMs;
  const b0 = inp.startBase;
  const pivotTurn = kind === 'turn' && TURN_PIVOT.on;
  const rn = kind === 'walk' && inp.steps >= 2 ? inp.run : undefined;

  const n = Math.max(1, Math.min(MAX_GAIT_STEPS, Math.round(kind === 'turn' ? Math.ceil(Math.abs(inp.turnDeg) / (pivotTurn ? TURN_PIVOT_DEG_PER_STEP : TURN_DEG_PER_STEP) - 1e-9) : inp.steps)));
  // path: P(s) = start + s * delta (position) or start yaw + s * turn
  const dirL = inp.move === 'step_forward' ? [0, 1] : inp.move === 'step_back' ? [0, -1] : inp.move === 'step_left' ? [1, 0] : inp.move === 'step_right' ? [-1, 0] : [0, 0];
  // a stance step: the planted foot's and the stepping foot's spots in the start frame (lx, lz), the root's travel
  const stc = inp.stance && kind === 'walk' && n === 1 && !rn ? (() => {
    const f0s = fkFull(inp.startJoints, { x: b0.x, y: 0, z: b0.z, yaw: b0.yaw });
    const o = inp.stance.foot === 'l' ? 'r' : 'l';
    const [px, pz] = toLocal(f0s.pos[`${o}_ankle`].x - b0.x, f0s.pos[`${o}_ankle`].z - b0.z, b0.yaw);
    const [mx] = toLocal(f0s.pos[`${inp.stance.foot}_ankle`].x - b0.x, f0s.pos[`${inp.stance.foot}_ankle`].z - b0.z, b0.yaw);
    const mz = pz + dirL[1] * inp.stance.stagger;
    const travel = dirL[1] * ((pz + mz) / 2);
    return travel > 0.03 ? { foot: inp.stance.foot, mx, mz, travel } : undefined;
  })() : undefined;
  // (a run: a short first step out of the stance and a shorter last one into the stop)
  const runF = rn ? Array.from({ length: n }, (_, k) => (k === 0 ? 0.55 : k === n - 1 ? 0.75 : 1)) : [];
  const runCum = runF.map((_, k) => runF.slice(0, k + 1).reduce((a, b) => a + b, 0));
  const dist = kind === 'turn' ? 0 : stc ? stc.travel : rn ? runCum[n - 1] * inp.strideM : n * inp.strideM;
  const [dx, dz] = toWorld(dirL[0] * dist, dirL[1] * dist, b0.yaw);
  const turn = kind === 'turn' ? inp.turnDeg : 0;
  const P = (s: number): GaitBase => ({ x: b0.x + dx * s, z: b0.z + dz * s, yaw: b0.yaw + turn * s });
  const homesLocal = footOffsets(inp.target);
  const home = (foot: 'l' | 'r', s: number): Contact => {
    const p = P(s);
    const [hx, hz] = toWorld(homesLocal[foot][0], homesLocal[foot][1], p.yaw);
    return { x: p.x + hx, z: p.z + hz, yaw: p.yaw };
  };
  // start contacts: where the feet actually are
  const f0 = fkFull(inp.startJoints, { x: b0.x, y: 0, z: b0.z, yaw: b0.yaw });
  const sk = inp.sneak;
  const stp = inp.stomp;
  const pitch0 = sk ? { l: Math.max(0, footPitchOf(inp.startJoints, 'l')), r: Math.max(0, footPitchOf(inp.startJoints, 'r')) } : { l: 0, r: 0 };
  const pitch1 = sk ? Math.max(0, (footPitchOf(inp.target, 'l') + footPitchOf(inp.target, 'r')) / 2) : 0;
  /** (a sneak: a heel-up foot's flat contact is under its toe, not its ankle) */
  const contactOf = (side: 'l' | 'r'): Contact => {
    if (!sk || pitch0[side] < 0.5) return { x: f0.pos[`${side}_ankle`].x, z: f0.pos[`${side}_ankle`].z, yaw: b0.yaw };
    const toe = new Vector3(...FOOT_TOE).applyQuaternion(f0.rot[`${side}_ankle`]).add(f0.pos[`${side}_ankle`]);
    const [tx, tz] = toWorld(0, FOOT_TOE[2], b0.yaw);
    return { x: toe.x - tx, z: toe.z - tz, yaw: b0.yaw };
  };
  const startC: Record<'l' | 'r', Contact> = { l: contactOf('l'), r: contactOf('r') };

  // moves
  const other = (f: 'l' | 'r') => (f === 'l' ? 'r' : 'l');
  const seq: { foot: 'l' | 'r'; s: number }[] = [];
  if (kind === 'side') {
    for (let k = 1; k <= n; k++) seq.push({ foot: inp.lead, s: k / n }, { foot: other(inp.lead), s: k / n });
  } else {
    if (stc) seq.push({ foot: stc.foot, s: 1 });
    else {
      for (let k = 1; k <= n; k++) seq.push({ foot: k % 2 ? inp.lead : other(inp.lead), s: rn ? runCum[k - 1] / runCum[n - 1] : k / n });
      seq.push({ foot: n % 2 ? other(inp.lead) : inp.lead, s: 1 });
    }
  }
  /** A stance step's landing spot (world) for the stepping foot. */
  const stanceTo = (): Contact => { const [wx, wz] = toWorld(stc!.mx, stc!.mz, b0.yaw); return { x: b0.x + wx, z: b0.z + wz, yaw: b0.yaw }; };
  const walk = kind === 'walk';
  const roll = walk ? Math.min(28 * GAIT_TOE_OFF, 22 * GAIT_TOE_OFF * inp.strideM / 0.62) : 6;
  const pre = 0.35 * Ts;
  const swing = SWING_FRAC * Ts;
  const post = 0.45 * Ts;
  // a run's moves: lift-off every step, the running swings longer than a step (the flight), the stop's slower
  const runT0 = (k: number) => (k < n ? pre + k * Ts : pre + (n - 1) * Ts + 1.15 * Ts);
  const runSw = (k: number) => (k === 0 || k === n ? 1.0 : k === n - 1 ? 1.05 : 1 + rn!.flight) * Ts;
  const moves: Move[] = rn ? seq.map((m, k) => ({
    foot: m.foot, s: m.s, to: home(m.foot, m.s), t0: runT0(k), t1: runT0(k) + runSw(k),
    strike: k === n ? 0 : rn.strike, off: k === 0 ? rn.toeOff * 0.6 : rn.toeOff, rollOut: k === 0 ? pre * 0.8 : 0.35 * Ts,
  })) : seq.map((m, k) => {
    const t0 = pre + k * Ts;
    const last = k === seq.length - 1;
    return {
      foot: m.foot, s: m.s, to: stc ? stanceTo() : home(m.foot, m.s), t0, t1: t0 + swing,
      strike: sk ? sk.strike : inp.stomp ? 0 : walk ? (last ? -4 : -10) : 0,
      off: k === 0 ? roll * 0.5 : roll,
      rollOut: k === 0 ? pre * 0.8 : Ts - swing + (walk ? GAIT_HEEL_RISE * Ts : 0),
    };
  });
  const lastLand = moves[moves.length - 1].t1;
  const dur = Math.round(lastLand + post);
  // step-pivot turn: while a foot swings, the stance foot pivots on its toe toward the new heading (at most half the
  // swing foot's turn, never past its own final heading); the pelvis heading follows the mean of the feet's headings
  const pivots: Record<'l' | 'r', { t0: number; t1: number; from: Contact; to: Contact }[]> = { l: [], r: [] };
  let yawCurve: ((t: number) => number) | undefined;
  if (pivotTurn) {
    const c: Record<'l' | 'r', Contact> = { ...startC };
    const sg = Math.sign(turn) || 1;
    const yt = [0], yv = [b0.yaw];
    for (const m of moves) {
      const o = other(m.foot);
      const end = b0.yaw + turn;
      // the pelvis does not run ahead of the foot about to lift (the hip's rotation range)
      const mean0 = (c.l.yaw + c.r.yaw) / 2;
      const tl = m.t0 + TURN_LIFT_LEAD * (m.t1 - m.t0);
      if (tl > yt[yt.length - 1] + 1) { yt.push(tl); yv.push(sg > 0 ? Math.max(mean0, yv[yv.length - 1]) : Math.min(mean0, yv[yv.length - 1])); }
      const p = Math.max(0, Math.min(TURN_PIVOT_MAX, 0.5 * sg * (m.to.yaw - c[o].yaw), sg * (end - c[o].yaw)));
      if (p > 0.5) {
        const to = pivotOnToe(c[o], c[o].yaw + sg * p);
        pivots[o].push({ t0: m.t0, t1: m.t1, from: c[o], to });
        c[o] = to;
      }
      c[m.foot] = m.to;
      // at the landing the pelvis faces between the feet, a little toward the foot that just landed (the other one
      // lifts next, and the lively stance turns the landed foot out again)
      const mean = (c.l.yaw + c.r.yaw) / 2;
      yt.push(m.t1); yv.push(mean + TURN_LAND_BIAS * (c[m.foot].yaw - mean));
      // keep turning a little through the double support (no dead stop between steps)
      if (yt.length >= 3) yv[yv.length - 2] = lerp(yv[yv.length - 2], yv[yv.length - 1], 0.1);
    }
    yt.push(dur); yv.push(b0.yaw + turn);
    const Y = monotoneCubic(yt, yv);
    yawCurve = (t: number) => Y(Math.max(0, Math.min(dur, t)));
  }

  // root progress: midway between the feet after every landing
  // (a stance step: the planted foot is already where the step leaves it)
  const sOf: Record<'l' | 'r', number> = stc ? { l: stc.foot === 'l' ? 0 : 1, r: stc.foot === 'r' ? 0 : 1 } : { l: 0, r: 0 };
  const kt = [0], kv = [0];
  moves.forEach((m, k) => {
    sOf[m.foot] = m.s;
    kt.push(m.t1);
    // (a run: the pelvis aheadM behind the foot that just landed, never going back)
    kv.push(rn && k > 0 && k < n ? Math.max(kv[kv.length - 1], Math.min(1, m.s - rn.aheadM / Math.max(0.1, dist))) : rn && k === n ? 1 : (sOf.l + sOf.r) / 2);
  });
  kt.push(dur); kv.push(1);
  const S = monotoneCubic(kt, kv);
  // weight shift over the stance foot: walks sway the pelvis ~2 cm sideways (character left = +); stepping turns move
  // the root a good part of the way toward the stance foot (single support while the body rotates needs it over the foot)
  const swayAmp = kind === 'side' ? 0 : inp.carry && walk ? inp.carry.swayM : rn ? 0.012 : 0.022;
  const st = [0, pre], sx = [0, 0], sz = [0, 0];
  const lastC: Record<'l' | 'r', Contact> = { ...startC };
  moves.forEach((m, k) => {
    const tm = (m.t0 + m.t1) / 2;
    const p = P(S(tm));
    let ox: number, oz: number;
    if (pivotTurn) {
      // a step-pivot turn: the weight goes over the stance foot's forefoot (it turns on its toe), mid-pivot
      const o = other(m.foot);
      const pv = pivots[o].find((q) => q.t0 === m.t0);
      const c0 = pv ? pivotOnToe(pv.from, (pv.from.yaw + pv.to.yaw) / 2) : lastC[o];
      // (a closing step, the stance foot not pivoting: a smaller shift toward its ankle)
      const [fx, fz] = pv ? toWorld(0, TURN_WEIGHT_FWD, c0.yaw) : [0, 0];
      const dx0 = c0.x + fx - p.x, dz0 = c0.z + fz - p.z;
      const l = Math.hypot(dx0, dz0) || 1;
      const k2 = (pv ? Math.min(0.75 * l, TURN_WEIGHT_MAX) : Math.min(0.5 * l, 0.06)) / l;
      [ox, oz] = [dx0 * k2, dz0 * k2];
      if (pv) lastC[o] = pv.to;
    } else if (kind === 'turn') {
      const stance = lastC[other(m.foot)];
      const dx0 = stance.x - p.x, dz0 = stance.z - p.z;
      const l = Math.hypot(dx0, dz0) || 1;
      const k2 = Math.min(0.6 * l, 0.09) / l;
      [ox, oz] = [dx0 * k2, dz0 * k2];
    } else [ox, oz] = toWorld((m.foot === 'l' ? -1 : 1) * swayAmp, 0, p.yaw);
    if (k === 0) { sx[1] = ox * 0.7; sz[1] = oz * 0.7; }
    st.push(tm); sx.push(ox); sz.push(oz);
    lastC[m.foot] = m.to;
  });
  st.push(dur); sx.push(0); sz.push(0);
  const swayX = cosineKnots(st, sx), swayZ = cosineKnots(st, sz);
  // vertical bob: lowest in double support, highest mid-swing; ramps in/out with the start/stop
  // bobScale scales the oscillation about the same mean pelvis drop (bobMean 'keep') or the whole drop (legacy 'scale':
  // a smaller bounce then also raises the pelvis, so the stance knees run near full extension and snap)
  const bobK = inp.bobScale ?? 1;
  const bobKeep = inp.bobMean === 'keep';
  const bobB = (walk ? (inp.strideM / 0.62) * 0.028 * GAIT_BOB : 0.012) * (bobKeep ? 1 : bobK);
  const bob0 = (walk ? 0.012 : 0.008) * (bobKeep ? 1 : bobK);
  const bobOsc = bobKeep ? bobK : 1;
  const tMid0 = (moves[0].t0 + moves[0].t1) / 2;
  /** A run's first mid-stance (the pelvis lowest): after the second step's landing. */
  const runMid0 = rn && moves.length > 1 ? moves[1].t1 + 0.375 * Ts : 0;
  const env = (t: number) => ss(t / (pre + swing * 0.5)) * ss((dur - t) / (post + swing * 0.5));

  /** A stomp landing's give (0..1) at t: the most recent landing's (fast in, smooth out). */
  const stompImpact = (t: number): number => {
    if (!stp) return 0;
    let v = 0;
    for (const m of moves) {
      const dt = t - m.t1;
      if (dt <= 0 || dt >= stp.recoverMs) continue;
      v = Math.max(v, dt < 50 ? Math.sin((Math.PI / 2) * (dt / 50)) : 1 - ss((dt - 50) / (stp.recoverMs - 50)));
    }
    return v;
  };
  /** Foot state at t: contact, pitch, in swing (and swing fraction). */
  /** A sneak's planted heel lift (deg): from the start pose's, the walk's, into the target's. */
  const stanceHeel = (foot: 'l' | 'r', t: number, landed: boolean): number => {
    if (!sk) return 0;
    if (!landed) return pitch0[foot] + (sk.stanceHeel - pitch0[foot]) * ss(t / (pre + swing * 0.5));
    return pitch1 + (sk.stanceHeel - pitch1) * ss((dur - t) / (post + swing * 0.5));
  };
  const footAt = (foot: 'l' | 'r', t: number): { ankle: Vector3; q: Quaternion; swingU: number; planted: boolean } => {
    if (pivotTurn) return footAtTurn(foot, t);
    let prev = startC[foot];
    let prevLand = -Infinity, prevStrike = 0;
    for (const m of moves) {
      if (m.foot !== foot) continue;
      if (t < m.t0 - m.rollOut) break;
      if (t < m.t0) {
        // heel-off: roll about the toe of the current contact
        const u = ss((t - (m.t0 - m.rollOut)) / m.rollOut);
        const h0 = stanceHeel(foot, t, prevLand > -Infinity);
        const a = ankleFrom(prev, h0 + (Math.max(m.off, h0) - h0) * u);
        return { ankle: a.pos, q: a.q, swingU: 0, planted: true };
      }
      if (t < m.t1) {
        const u = (t - m.t0) / (m.t1 - m.t0);
        const h = swingEase(u);
        const A0 = ankleFrom(prev, m.off), A1 = ankleFrom(m.to, m.strike);
        const stepLen = Math.hypot(m.to.x - prev.x, m.to.z - prev.z);
        const lift = sk ? sk.liftM : stp ? stp.liftM : rn ? (m.t1 - m.t0 > Ts * 1.02 ? rn.liftM : 0.6 * rn.liftM) : walk ? Math.min(0.13, 0.06 + 0.07 * stepLen / 0.62) : 0.06;
        // (a sneak sets the foot down gently: it slows into the contact; a stomp travels early, then drives down; a
        // running foot kicks up behind first, then swings through)
        const pos = A0.pos.clone().lerp(A1.pos, sk ? ss(u) : stp ? ss(Math.min(1, u / 0.68)) : rn ? swingEase(Math.pow(u, 1.3)) : h);
        pos.y += stp ? lift * stompSwingY(u) : rn ? lift * Math.sin(Math.PI * Math.pow(u, 0.75)) : lift * Math.sin(Math.PI * u) * (1 - 0.3 * u);
        const pitch = lerp(m.off, m.strike, h);
        const yaw = lerp(prev.yaw, m.to.yaw, h);
        return { ankle: pos, q: footQuat(yaw, pitch), swingU: u, planted: false };
      }
      prev = m.to;
      prevLand = m.t1;
      prevStrike = m.strike;
    }
    // planted at prev; after a heel strike, roll flat about the heel (a sneak: the heel lowers slowly from the ball of
    // the foot, or stays up on the toes)
    const rollIn = (sk ? sk.rollIn : 0.15) * Ts;
    const sh = stanceHeel(foot, t, prevLand > -Infinity);
    const pitch = prevStrike && t < prevLand + rollIn ? sh + (prevStrike - sh) * (1 - ss((t - prevLand) / rollIn)) : sh;
    const a = ankleFrom(prev, pitch);
    return { ankle: a.pos, q: a.q, swingU: 0, planted: true };
  };

  /** Step-pivot turn feet: the heel-off roll, the lifted swing, the stance foot's pivots on its toe. */
  const footAtTurn = (foot: 'l' | 'r', t: number): { ankle: Vector3; q: Quaternion; swingU: number; planted: boolean } => {
    let prev = startC[foot];
    const evs = [...moves.filter((m) => m.foot === foot).map((m) => ({ m, t: m.t0 - m.rollOut })), ...pivots[foot].map((p) => ({ p, t: p.t0 }))].sort((a, b) => a.t - b.t);
    for (const ev of evs) {
      if (t < ev.t) break;
      if ('p' in ev && ev.p) {
        const pv = ev.p;
        if (t < pv.t1) {
          // heel up first, the pivot on the toe, the heel back down
          const w = (t - pv.t0) / (pv.t1 - pv.t0);
          const v = ss((w - 0.2) / 0.6);
          const a = ankleFrom(pivotOnToe(pv.from, lerp(pv.from.yaw, pv.to.yaw, v)), TURN_PIVOT_HEEL * ss(w / 0.2) * ss((1 - w) / 0.2));
          return { ankle: a.pos, q: a.q, swingU: 0, planted: true };
        }
        prev = pv.to;
        continue;
      }
      const m = (ev as { m: Move }).m;
      if (t < m.t0) {
        const u = ss((t - (m.t0 - m.rollOut)) / m.rollOut);
        const a = ankleFrom(prev, m.off * u);
        return { ankle: a.pos, q: a.q, swingU: 0, planted: true };
      }
      if (t < m.t1) {
        const u = (t - m.t0) / (m.t1 - m.t0);
        // lifted first, set down vertically: the foot moves (and turns) only while it is clear of the floor
        const h = swingEase(Math.min(1, Math.max(0, (u - TURN_LIFT_LEAD) / (1 - 2 * TURN_LIFT_LEAD))));
        const A0 = ankleFrom(prev, m.off), A1 = ankleFrom(m.to, 0);
        const pos = A0.pos.clone().lerp(A1.pos, h);
        pos.y += TURN_LIFT * Math.sin(Math.PI * u);
        return { ankle: pos, q: footQuat(lerp(prev.yaw, m.to.yaw, h), lerp(m.off, 0, ss(u / (1 - TURN_LIFT_LEAD)))), swingU: u, planted: false };
      }
      prev = m.to;
    }
    const a = ankleFrom(prev, 0);
    return { ankle: a.pos, q: a.q, swingU: 0, planted: true };
  };

  const armA0 = (rn ? rn.armDeg : walk ? 16 : kind === 'back' ? 10 : 4) * (inp.strideM > 0 ? Math.min(1.4, Math.max(0.5, inp.strideM / 0.62)) : 1) * (inp.armScale ?? 1) * (inp.walkArms?.swing ?? 1);
  const wa = inp.walkArms;
  const speedK = wa?.speedRef && walk && inp.stepMs > 0 ? Math.min(1, ((inp.strideM / inp.stepMs) * 1000) / wa.speedRef) ** (wa.speedExp ?? 1) : 1;
  const armA = armA0 * speedK;
  const elbowK = (wa?.elbow ?? 1) * (wa?.withSpeed ? speedK : 1), counterK = (wa?.counter ?? 1) * (wa?.withSpeed ? speedK : 1);
  const spreadRef = Math.max(0.2, inp.strideM);
  // the start / target poses' own pelvis drop (a crouched or on-the-toes stance; groundOffset < 0 = lower)
  const crouch0 = sk ? -groundOffset(inp.startJoints, { x: 0, y: 0, z: 0, yaw: 0 }) : 0;
  const crouch1 = sk ? -groundOffset(inp.target, { x: 0, y: 0, z: 0, yaw: 0 }) : 0;
  // (the upper body's blend: the anatomical in-between where the slerp's short way is impossible, anatomy/feasible.ts blendPath)
  const upperPath = blendPath(inp.startJoints, inp.target);
  const frameAt = (t: number, yFix?: number): GaitFrame & { y: number } => {
    const s = S(t);
    const p = P(s);
    const base: GaitBase = { x: p.x + swayX(t), z: p.z + swayZ(t), yaw: yawCurve ? yawCurve(t) : p.yaw };
    // upper body: blend start -> target
    const u = ss(t / Math.max(1, inp.upperMs));
    const j = upperPath ? upperPath(u) : blendPose(inp.startJoints, inp.target, u);
    const fl = footAt('l', t), fr = footAt('r', t);
    // foot spread along the walking direction (character frame), drives pelvis yaw and arm swing
    const [, dl] = toLocal(fl.ankle.x - base.x, fl.ankle.z - base.z, p.yaw);
    const [, dr] = toLocal(fr.ankle.x - base.x, fr.ankle.z - base.z, p.yaw);
    const spread = walk || kind === 'back' ? (dl - dr) / spreadRef : 0;
    const e = env(t);
    const pelvisYaw = -5 * spread * (walk ? 1 : 0.5);
    const lift = (x: { swingU: number; planted: boolean }) => (x.planted ? 0 : Math.sin(Math.PI * x.swingU));
    const roll = (inp.carry && walk ? inp.carry.rollDeg : 3) * (lift(fr) - lift(fl)) * (kind === 'turn' ? 0.5 : 1);
    const add = (jn: JointName, v: [number, number, number]) => { j[jn] = clampEuler(jn, [j[jn][0] + v[0], j[jn][1] + v[1], j[jn][2] + v[2]]); };
    add('hips', [0, pelvisYaw, roll]);
    add('spine', [0, -pelvisYaw, -roll * 0.8]);
    add('chest', [0, -pelvisYaw * 0.5 * counterK, 0]);
    if (yawCurve) {
      // the eyes and head lead the turn, the chest a little: they face where the pelvis will be shortly
      const yh = yawCurve(t + TURN_HEAD_LEAD_MS) - base.yaw, yc = yawCurve(t + TURN_CHEST_LEAD_MS) - base.yaw;
      add('chest', [0, 0.6 * yc, 0]);
      add('spine', [0, 0.4 * yc, 0]);
      add('neck', [0, 0.4 * (yh - yc), 0]);
      add('head', [0, 0.6 * (yh - yc), 0]);
    }
    const lean = inp.postureFill ? postureFillDeg(inp.leanDeg ?? 0, j.hips[0] + j.spine[0] + j.chest[0]) : inp.leanDeg;
    const head = inp.postureFill ? postureFillDeg(inp.headDeg ?? 0, j.neck[0] + j.head[0]) : inp.headDeg;
    if (lean) { add('spine', [0.4 * lean * e, 0, 0]); add('chest', [0.6 * lean * e, 0, 0]); }
    if (head) { add('neck', [0.4 * head * e, 0, 0]); add('head', [0.6 * head * e, 0, 0]); }
    if (stp) add('spine', [stp.joltDeg * stompImpact(t), 0, 0]);
    // (a run pumps the arms about elbows bent near a right angle, the trunk leaning into it)
    const elb0 = rn ? rn.elbowDeg : 8;
    if (rn) { add('spine', [0.4 * rn.leanDeg * e, 0, 0]); add('chest', [0.6 * rn.leanDeg * e, 0, 0]); add('neck', [-0.3 * rn.leanDeg * e, 0, 0]); }
    if (inp.swing.l) { add('l_shoulder', [armA * spread, 0, 0]); add('l_elbow', [-(elb0 * e + 12 * elbowK * Math.max(0, -spread)), 0, 0]); }
    if (inp.swing.r) { add('r_shoulder', [-armA * spread, 0, 0]); add('r_elbow', [-(elb0 * e + 12 * elbowK * Math.max(0, spread)), 0, 0]); }
    // pelvis height: bob, limited so the planted legs can reach their feet
    // a sneak holds its crouch from the start pose's drop, through the walk, into the target's
    const sneakDrop = sk ? sk.crouchM + (crouch0 - sk.crouchM) * (1 - ss(t / (pre + swing * 0.5))) + (crouch1 - sk.crouchM) * (1 - ss((dur - t) / (post + swing * 0.5))) : 0;
    const yNom = rn ? -e * (rn.crouchM + rn.bobM * (0.5 + 0.5 * Math.cos((2 * Math.PI * (t - runMid0)) / Ts))) : -e * (bob0 + bobB * (0.5 - 0.5 * bobOsc * Math.cos((2 * Math.PI * (t - tMid0)) / Ts)) + (inp.crouchM ?? 0)) - sneakDrop;
    let y = yNom;
    const f = fkFull(j, { x: base.x, y: 0, z: base.z, yaw: base.yaw });
    for (const [side, ft] of [['l', fl], ['r', fr]] as const) {
      // (a stomp drives the foot down onto the floor: the leg must reach it at the contact)
      if (!ft.planted && !(stp && ft.swingU > 0.7)) continue;
      const hp = f.pos[`${side}_hip`];
      const horiz = Math.hypot(hp.x - ft.ankle.x, hp.z - ft.ankle.z);
      // (a stomp lands on a bent knee: slack for the lively stance's foot placement, which moves the landing foot)
      const reach = stp ? 0.97 : 0.995;
      const yMax = ft.ankle.y - hp.y + Math.sqrt(Math.max(0, LEG_MAX * LEG_MAX * reach - horiz * horiz));
      y = softMin(y, yMax, 0.004);
    }
    if (yFix !== undefined) y = Math.min(y, yFix);
    const root: RootTransform = { x: base.x, y, z: base.z, yaw: base.yaw };
    solveLeg(j, root, 'l', fl.ankle, fl.q);
    solveLeg(j, root, 'r', fr.ankle, fr.q);
    // (a run's flight: the body is off the floor; the compile grounds a frame on its lowest point unless it is lifted)
    const lo = rn ? -groundOffset(j, root) : 0;
    return { tMs: t, joints: j, base, y, ...(lo > 0.001 ? { lift: lo } : {}) };
  };

  const times: number[] = [];
  // (stomping steps: denser keys, so the fast drive down keeps its speed into the contact)
  const keyMs = stp ? GAIT_KEY_MS / 2 : GAIT_KEY_MS;
  for (let t = keyMs; t < dur - keyMs * 0.5; t += keyMs) times.push(t);
  times.push(dur);
  let frames: GaitFrame[];
  if (walk && GAIT_PELVIS_ACC > 0) {
    const acc = rn ? RUN_PELVIS_ACC : GAIT_PELVIS_ACC;
    // pelvis height: the lower envelope of parabolas (max vertical acceleration GAIT_PELVIS_ACC) under the raw height, so
    // a reach limit that engages at heel strike lowers the pelvis smoothly ahead of it instead of in a V-shaped jolt
    // (never higher than the raw height: the legs can always reach)
    const raw = [0, ...times].map((t) => (t === 0 ? 0 : frameAt(t).y));
    const ts = [0, ...times];
    const yS = ts.map((ti) => {
      let m = Infinity;
      for (let k = 0; k < ts.length; k++) { const d = (ts[k] - ti) / 1000; if (Math.abs(d) <= 0.4) m = Math.min(m, raw[k] + 0.5 * acc * d * d); }
      return m;
    });
    // (a stomp's landing drop goes on after the smoothing: it is the impact, not a reach limit)
    frames = times.map((t, i) => strip(frameAt(t, stp ? yS[i + 1] - stp.dipM * stompImpact(t) : yS[i + 1])));
  } else frames = times.map((t) => strip(frameAt(t)));
  // stance windows per foot (planted, including the toe/heel rolls) for tests
  const stance: GaitPlan['stance'] = [];
  for (const foot of ['l', 'r'] as const) {
    let t0 = 0;
    for (const m of moves) {
      if (m.foot !== foot) continue;
      stance.push({ foot, t0, t1: m.t0 - m.rollOut });
      t0 = m.t1 + 0.15 * Ts;
    }
    stance.push({ foot, t0, t1: dur });
  }
  return {
    frames,
    durationMs: dur,
    endBase: P(1),
    footsteps: moves.map((m) => ({ foot: m.foot, x: m.to.x, z: m.to.z, yaw: m.to.yaw, landMs: m.t1 })),
    stance,
    swings: moves.map((m) => ({ foot: m.foot, t0: m.t0, t1: m.t1 })),
    ...(rn ? { flights: moves.slice(1).map((m, k) => ({ t0: m.t0, t1: moves[k].t1 })).filter((f) => f.t1 > f.t0 + 1) } : {}),
    ...(pivotTurn ? { pivots: (['l', 'r'] as const).flatMap((f) => pivots[f].map((p) => ({ foot: f, t0: p.t0, t1: p.t1 }))).sort((a, b) => a.t0 - b.t0) } : {}),
  };
}

/** The contact turned to `yaw` about its toe (the toe stays on its spot: a pivot on the ball of the foot). */
function pivotOnToe(c: Contact, yaw: number): Contact {
  const [tx, tz] = toWorld(0, FOOT_TOE[2], c.yaw);
  const [ux, uz] = toWorld(0, FOOT_TOE[2], yaw);
  return { x: c.x + tx - ux, z: c.z + tz - uz, yaw };
}

/** A stomping swing's height profile (0..1 over the swing): up fast, a hang, an accelerating drive down. */
export function stompSwingY(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < 0.4) { const v = u / 0.4; return 1 - (1 - v) * (1 - v); }
  if (u < 0.7) return 1;
  return 1 - Math.pow((u - 0.7) / 0.3, 2);
}

const strip = ({ y: _y, ...f }: GaitFrame & { y: number }): GaitFrame => f;

function softMin(a: number, b: number, k: number): number {
  const m = Math.min(a, b);
  return m - k * Math.log(Math.exp(-(a - m) / k) + Math.exp(-(b - m) / k));
}

/** Per-joint quaternion blend (shortest path), clamped. */
function blendPose(a: JointPose, b: JointPose, t: number): JointPose {
  const out = {} as JointPose;
  const qa = new Quaternion(), qb = new Quaternion();
  for (const jn of JOINTS) {
    if (t <= 0) { out[jn] = [...a[jn]] as JointPose[JointName]; continue; }
    if (t >= 1) { out[jn] = [...b[jn]] as JointPose[JointName]; continue; }
    qa.setFromEuler(eul(a[jn]));
    qb.setFromEuler(eul(b[jn]));
    out[jn] = clampEuler(jn, quatToEuler(qa.slerp(qb, t)));
  }
  return out;
}
const _e = new TEuler();
const eul = (e: [number, number, number]) => _e.set(e[0] * DEG, e[1] * DEG, e[2] * DEG, 'XYZ');
