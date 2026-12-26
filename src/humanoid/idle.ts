// Idle layer: subtle procedural "life" added at sampling time to generated clips, so holds and lead-in/out are not
// frozen statues. Breathing (spine/chest), weight shift (pelvis sways sideways and fore/aft over planted feet, with a
// small spine counter-tilt), head drift and arm sway. Deterministic: smooth band-limited noise (a few incommensurate
// sines per channel) seeded by the clip id. Browser-safe.
//
// Feet stay planted: the weight shift moves the root, and each planted leg is re-aimed from the hip at its
// un-shifted ankle position (the foot keeps its world orientation), so the ankles do not slide; the sample is then
// re-grounded. The shift fades out unless both feet are flat on the floor and the root is at standing height (no
// crouch, kneel, sit, tiptoe, one-legged pose or airborne). Arm sway fades out when an arm is within a few cm of the
// torso/head or the hand nears the floor (a possible support contact), so limb_through_body / balance margins hold.
//
// Amplitudes are calibrated against the real mocap: frames outside movements (docs/quality/timing-study.md) have a
// median world speed of ~0.02 m/s at the hips/chest, ~0.03 at the head and ~0.06 at the wrists, and about half of
// those frames have every joint below the scorecard's 0.1 m/s "frozen" threshold.
import { Quaternion, Vector3 } from 'three';
import { JOINTS, type Euler, type JointName, type RootTransform } from './types.js';
import { maxViolation } from './anatomy/feasible.js';
import { ANKLE_HEIGHT, clampEuler, clampEulerFrom, fkFull, groundOffset, quatToEuler } from './skeleton.js';

/**
 * Idle-layer strength: scales every idle amplitude. 0 disables it (sampling is then exactly the key interpolation).
 * The compiler stamps it on each clip (`LaggedClip.idle`); clips without it (mocap, hand-made) get no idle motion.
 */
export const IDLE_STRENGTH = 1;
/**
 * The "lively idle" opt-in (request `idle: 'lively'`, docs/pipeline.md): x1.5 idle amplitudes. The held-out astra judge
 * preferred it in 3 of 3 regenerations (15-6, 19-5, 22-2) with eval20 realism unchanged; not the default because
 * realism does not improve and strength 1 is the mocap-calibrated idle speed.
 */
export const IDLE_LIVELY = 1.5;
/** Request field idle: 'lively' -> IDLE_LIVELY; 'normal' / anything else -> absent (the default). */
export function parseIdleRequest(v: unknown): number | undefined {
  return v === 'lively' ? IDLE_LIVELY : undefined;
}

/** Per-clip idle settings, set by the compiler. */
export interface IdleSpec {
  strength: number;
  seed: number;
  /** Personality: weight-shift amplitude multiplier (weight-shift habit, loose posture). Absent = 1. */
  shift?: number;
  /** Windows [t0, t1] (ms) where the weight shift is muted (gait: the walk sways the pelvis itself); ramps over IDLE_QUIET_RAMP_MS. */
  quiet?: [number, number][];
  /** style100 (docs/gait-style.md): every channel's periods x this (slower / faster sway). Absent = 1. */
  period?: number;
  /** style100 posture (deg): trunk lean (+ forward) and head pitch (+ down) while standing (muted in quiet windows). */
  posture?: [number, number];
  /** posture is a target: add only what the sampled pose's own pitch lacks (style100 postureMode 'fill'). */
  postureFill?: boolean;
  /** Clamp only the layer's own push (clampEulerFrom): joints already outside the limits stay (video clips). Absent = clamp to the limits. */
  keepRange?: boolean;
  /** Windows (ms) where an arm carries a load (carry.ts, docs/carry.md): its sway is muted (ramps over IDLE_QUIET_RAMP_MS). */
  loaded?: { side: 'l' | 'r'; t0: number; t1: number }[];
  /** The sway takes no ball joint further out of its anatomical range (a generic clip, docs/gen-bench.md "Smooth
   *  clearance"): an arm held at the edge of the shoulder's twist range, raised forward, went 20 deg past it with the
   *  sway's few degrees (lava@9101). Past IDLE_RANGE_TOL (8 deg, the judge allows 15-20) the joint's offset is halved,
   *  quartered, then dropped until it does not. */
  feasible?: boolean;
  /** The arm sway's gates are read off a per-clip track (sample.ts idleGateTrack: 30 Hz, the closest of 100 ms either
   *  side, then averaged over it) instead of the frame's own pose (a generic clip, docs/gen-bench.md "Smooth
   *  clearance"): an arm swinging past the torso flipped its gate in 1-2 frames, switching 6-8 deg of sway on the
   *  shoulder, elbow and wrist in 20 ms; and the weight shift went off in one frame at a jump's take-off (lift over 5 mm),
   *  the whole body 2.6 cm sideways in 5 ms (monkey@9102's hand at 11 m/s, 9 without the idle). */
  smoothGate?: boolean;
  /** The layers over the keys (style events, lively, idle) take no hand / elbow deeper into the torso than the keys hold
   *  it (a generic clip, docs/gen-bench.md "Played speed"; sample.ts clearLayered): an arm folded close to the chest
   *  (chicken wings, a hand held in) sat 2 cm in on its keys and 4-6 cm in once the stance's chest counter-roll and the
   *  idle's spine sway turned the torso into it. HUMANOID_LAYER_CLEAR=0 (read at sample time) plays the layers as they come. */
  layerClear?: boolean;
}
/** Degrees past a ball joint's range the sway may take it (spec.feasible). */
const IDLE_RANGE_TOL = 8;
const IDLE_BALLS: readonly JointName[] = ['l_shoulder', 'r_shoulder', 'l_hip', 'r_hip'];
/** Ramp (ms) of the weight-shift mute at the edges of IdleSpec.quiet windows. */
export const IDLE_QUIET_RAMP_MS = 250;
/** 1 outside every quiet window, 0 inside (smooth ramps at the edges). */
export function quietGate(quiet: [number, number][] | undefined, tMs: number): number {
  if (!quiet?.length) return 1;
  let g = 1;
  for (const [a, b] of quiet) {
    const d = Math.max(a - tMs, tMs - b); // < 0 inside
    g = Math.min(g, smooth01(d / IDLE_QUIET_RAMP_MS));
  }
  return g;
}

type Channel = { kind: 'joint'; joint: JointName; axis: 0 | 1 | 2; amp: number; periods: number[]} | { kind: 'shift'; axis: 'x' | 'z'; amp: number; periods: number[] };

/**
 * Idle channels at strength 1. amp: degrees (joints) or meters (shift: x = character's left, z = forward), the
 * channel's peak-ish amplitude (RMS = amp / sqrt 2). periods: base periods (ms) of the summed sines; each is
 * jittered +-15% per clip.
 *   breathing  ~4 s (12-20 breaths/min at rest): chest/spine extend on the inhale, the neck counters a little.
 *   weight     slow lateral (~1.5 cm) and fore/aft (~0.8 cm) sway of the pelvis over the planted feet, pelvis roll
 *              with the lateral shift, spine roll / chest twist drift.
 *   head       slow look-around drift (yaw ~5 deg, pitch ~4 deg, neck roll ~3 deg).
 *   arms       pendulum-like sway at the shoulders (~6 deg), elbows and wrists (~8 deg), independent per side.
 * Calibrated (strength 1) so frames outside movements match the real mocap's idle speeds (timing-study.md): median
 * world speed hips 0.01-0.02, chest 0.02, head 0.03, wrists 0.07 m/s; fastest joint p50/p90 0.09/0.13 m/s (real
 * 0.09/0.14); about half of the idle frames are "frozen" (real 0.57). Sweep: 0.75 / 1 / 1.25 / 1.5 gave eval-set
 * frozen 0.20 / 0.15 / 0.07 / 0.06 vs real 0.15.
 */
export const IDLE_CHANNELS: Channel[] = [
  // breathing
  { kind: 'joint', joint: 'chest', axis: 0, amp: -2.4, periods: [4000] },
  { kind: 'joint', joint: 'spine', axis: 0, amp: -1, periods: [4000] },
  { kind: 'joint', joint: 'neck', axis: 0, amp: 1.2, periods: [4000] },
  // weight shift (root) + pelvis roll and spine counter-roll
  { kind: 'shift', axis: 'x', amp: 0.015, periods: [7000, 3100, 11000] },
  { kind: 'shift', axis: 'z', amp: 0.008, periods: [5300, 2300, 9000] },
  { kind: 'joint', joint: 'spine', axis: 2, amp: 2.4, periods: [6100, 2900] },
  { kind: 'joint', joint: 'chest', axis: 1, amp: 3, periods: [5700, 2600] },
  // head drift
  { kind: 'joint', joint: 'head', axis: 1, amp: 5.25, periods: [4300, 2100, 7900] },
  { kind: 'joint', joint: 'head', axis: 0, amp: 3.75, periods: [3700, 1900, 6700] },
  { kind: 'joint', joint: 'neck', axis: 2, amp: 3, periods: [5100, 2300] },
  // arm sway
  { kind: 'joint', joint: 'l_shoulder', axis: 0, amp: 6, periods: [3300, 1700, 5900] },
  { kind: 'joint', joint: 'l_shoulder', axis: 2, amp: 3, periods: [4100, 2200] },
  { kind: 'joint', joint: 'l_elbow', axis: 0, amp: -8, periods: [2900, 1500, 5300] },
  { kind: 'joint', joint: 'l_wrist', axis: 0, amp: 8, periods: [2500, 1300] },
  { kind: 'joint', joint: 'r_shoulder', axis: 0, amp: 6, periods: [3500, 1800, 6300] },
  { kind: 'joint', joint: 'r_shoulder', axis: 2, amp: -3, periods: [3900, 2100] },
  { kind: 'joint', joint: 'r_elbow', axis: 0, amp: -8, periods: [3100, 1600, 4900] },
  { kind: 'joint', joint: 'r_wrist', axis: 0, amp: 8, periods: [2700, 1400] },
];
/** Pelvis roll (deg) per meter of lateral shift (the pelvis drops on the unloaded side). */
const PELVIS_ROLL_PER_M = -60;
/** An ankle counts as planted (and is held in place) within this of its flat-foot height (m). */
const PLANTED_M = 0.03;
/** Weight shift fades out as the root sinks below standing (crouch/kneel/sit re-ground the root lower) (m). */
const STAND_FADE: [number, number] = [0.03, 0.08];

interface Wave { w: number; ph: number; a: number }
interface Prepared { joint: { joint: JointName; axis: 0 | 1 | 2; amp: number; waves: Wave[] }[]; shift: { axis: 'x' | 'z'; amp: number; waves: Wave[] }[] }
const prepared = new Map<number | string, Prepared>();

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function prepare(seed: number, period = 1): Prepared {
  const key = period === 1 ? seed : `${seed}:${period}`;
  let p = prepared.get(key);
  if (p) return p;
  const rnd = mulberry32(seed);
  const waves = (periods: number[]): Wave[] => {
    // decreasing weights for the faster components; normalized so the sum has RMS 1/sqrt(2) (like one unit sine)
    const raw = periods.map((P, k) => ({ w: (2 * Math.PI) / (P * period * (0.85 + 0.3 * rnd())), ph: 2 * Math.PI * rnd(), a: k === 0 ? 1 : 0.6 / k }));
    const norm = Math.sqrt(raw.reduce((s, x) => s + x.a * x.a, 0));
    return raw.map((x) => ({ ...x, a: x.a / norm }));
  };
  p = { joint: [], shift: [] };
  for (const c of IDLE_CHANNELS) {
    if (c.kind === 'joint') p.joint.push({ joint: c.joint, axis: c.axis, amp: c.amp, waves: waves(c.periods) });
    else p.shift.push({ axis: c.axis, amp: c.amp, waves: waves(c.periods) });
  }
  if (prepared.size > 256) prepared.clear();
  prepared.set(key, p);
  return p;
}

const wave = (ws: Wave[], tMs: number) => ws.reduce((s, x) => s + x.a * Math.sin(x.w * tMs + x.ph), 0);

const ZERO: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };
const _r = new Quaternion();
const _u = new Vector3();
const _v = new Vector3();

/** style100 posture as a target (deg): what the pose's own pitch `cur` lacks toward `target` (0 if it already gets there). */
export function postureFillDeg(target: number, cur: number): number {
  return target > 0 ? Math.max(0, target - Math.max(0, cur)) : target < 0 ? Math.min(0, target - Math.min(0, cur)) : 0;
}

/**
 * Adds the idle layer to one sample (joints/root as sampled from the keys). Returns new objects; the inputs are not
 * modified. `lift` is the sample's height above grounded (0 on the floor).
 */
export function applyIdle(joints: Record<JointName, Euler>, root: RootTransform, lift: number, spec: IdleSpec, tMs: number, gates?: IdleGates): { joints: Record<JointName, Euler>; root: RootTransform } {
  const k = spec.strength;
  if (!(k > 0)) return { joints, root };
  const p = prepare(spec.seed, spec.period ?? 1);
  const out = {} as Record<JointName, Euler>;
  for (const j of JOINTS) out[j] = [...joints[j]] as Euler;
  const clampJ = spec.keepRange ? (j: JointName, e: Euler) => clampEulerFrom(j, e, joints[j]) : clampEuler;
  const f0 = fkFull(joints, root);
  // arm sway fades out when the arm is already close to the torso/head (keeps limb_through_body margins) or the hand
  // is near the floor (it may be a support contact)
  const gl = gates ? { ...gates.l } : armGate(f0, 'l'), gr = gates ? { ...gates.r } : armGate(f0, 'r');
  if (spec.loaded?.length) {
    // a loaded arm hangs still (carry.ts)
    const lg = (sd: 'l' | 'r') => quietGate(spec.loaded!.filter((w) => w.side === sd).map((w) => [w.t0, w.t1] as [number, number]), tMs);
    gl.clear *= lg('l'); gr.clear *= lg('r');
  }
  // spine/chest sway moves the hands too: fade it with the lower hand's floor gate
  const torsoGate = Math.min(gl.floor, gr.floor);
  for (const c of p.joint) {
    const side = c.joint[1] === '_' ? (c.joint[0] as 'l' | 'r') : null;
    const gate = side === 'l' ? gl.clear * gl.floor : side === 'r' ? gr.clear * gr.floor : c.joint === 'spine' || c.joint === 'chest' ? torsoGate : 1;
    if (gate > 0) out[c.joint][c.axis] += k * gate * c.amp * wave(c.waves, tMs);
  }

  // weight shift: only when standing on the floor
  // (both feet flat on the floor, root not lowered into a crouch/kneel/sit, not airborne)
  const g = (gates?.shift ?? shiftGate(f0, root, lift)) * quietGate(spec.quiet, tMs);
  let sx = 0, sz = 0;
  if (g > 0) for (const c of p.shift) {
    const v = k * (spec.shift ?? 1) * g * c.amp * wave(c.waves, tMs);
    if (c.axis === 'x') sx = v; else sz = v;
  }
  out.hips[2] += PELVIS_ROLL_PER_M * sx;
  if (spec.posture) {
    // style100 standing posture: held, not scaled by the strength; muted while walking (the gait applies its own)
    const q = quietGate(spec.quiet, tMs) * torsoGate;
    const [lean, head] = spec.postureFill ? [postureFillDeg(spec.posture[0], joints.hips[0] + joints.spine[0] + joints.chest[0]), postureFillDeg(spec.posture[1], joints.neck[0] + joints.head[0])] : spec.posture;
    out.spine[0] += 0.4 * lean * q; out.chest[0] += 0.6 * lean * q;
    out.neck[0] += 0.4 * head * q; out.head[0] += 0.6 * head * q;
  }
  for (const j of JOINTS) out[j] = clampJ(j, out[j]);
  if (spec.feasible) for (const j of IDLE_BALLS) {
    const e0 = joints[j], e1 = out[j];
    if (e0[0] === e1[0] && e0[1] === e1[1] && e0[2] === e1[2]) continue;
    const lim = Math.max(IDLE_RANGE_TOL, maxViolation({ [j]: e0 }, 0) + 0.5);
    if (maxViolation({ [j]: e1 }, 0) <= lim) continue;
    let ok = false;
    for (const f of [0.5, 0.25]) {
      const e = [e0[0] + (e1[0] - e0[0]) * f, e0[1] + (e1[1] - e0[1]) * f, e0[2] + (e1[2] - e0[2]) * f] as Euler;
      if (maxViolation({ [j]: e }, 0) <= lim) { out[j] = e; ok = true; break; }
    }
    if (!ok) out[j] = [...e0] as Euler;
  }
  const yaw = (root.yaw * Math.PI) / 180;
  // character left = (cos yaw, 0, -sin yaw), forward = (sin yaw, 0, cos yaw)
  const r1: RootTransform = { ...root, x: root.x + Math.cos(yaw) * sx + Math.sin(yaw) * sz, z: root.z - Math.sin(yaw) * sx + Math.cos(yaw) * sz };

  if (sx !== 0 || sz !== 0 || out.hips[2] !== joints.hips[2]) {
    // keep planted feet where they were: re-aim each planted leg from its (moved) hip at the original ankle
    const f1 = fkFull(out, r1);
    for (const side of ['l', 'r'] as const) {
      const hip = `${side}_hip` as const, knee = `${side}_knee` as const, ankle = `${side}_ankle` as const;
      if (f0.pos[ankle].y > ANKLE_HEIGHT + PLANTED_M) continue; // the floor is y = 0 (samples are grounded)
      _u.copy(f1.pos[ankle]).sub(f1.pos[hip]).normalize();
      _v.copy(f0.pos[ankle]).sub(f1.pos[hip]).normalize();
      const R = _r.setFromUnitVectors(_u, _v);
      // new hip world = R * hipWorld1; local = hipsWorld1^-1 * that
      const hipW = R.clone().multiply(f1.rot[hip]);
      out[hip] = clampJ(hip, quatToEuler(f1.rot.hips.clone().invert().multiply(hipW)));
      // foot keeps its original world orientation: ankle local = (R * kneeWorld1)^-1 * ankleWorld0
      const kneeW = R.clone().multiply(f1.rot[knee]);
      out[ankle] = clampJ(ankle, quatToEuler(kneeW.invert().multiply(f0.rot[ankle])));
    }
  }
  r1.y = groundOffset(out, ZERO) + lift;
  return { joints: out, root: r1 };
}

const smooth01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Torso capsule (hips -> 40% of chest->neck) and head sphere, as in the limb_through_body check. */
const TORSO_R = 0.13, HEAD_R = 0.11, HEAD_ABOVE = 0.09;
/**
 * Arm sway gates in [0, 1]. clear: 1 when the elbow/wrist are >= 8 cm clear of the torso/head (0 within 2 cm).
 * floor: 1 when the hand is >= 40 cm up, 0 below 25 cm (it may be, or be about to become, a support contact).
 */
/** The arm sway's gates (torso clearance, hand near the floor) per arm. */
export interface IdleGates { l: { clear: number; floor: number }; r: { clear: number; floor: number }; /** The weight shift's (standing on the floor). */ shift?: number }
/** The weight shift's gate: both feet flat on the floor, the root not lowered into a crouch / kneel / sit, not airborne. */
function shiftGate(f0: ReturnType<typeof fkFull>, root: RootTransform, lift: number): number {
  const flat = Math.min(...(['l_ankle', 'r_ankle'] as const).map((j) => 1 - smooth01((f0.pos[j].y - ANKLE_HEIGHT - 0.01) / (PLANTED_M - 0.01))));
  return lift > 0.005 ? 0 : flat * (1 - smooth01((-root.y - STAND_FADE[0]) / (STAND_FADE[1] - STAND_FADE[0])));
}
/** The gates of a pose (the layers under the idle). */
export function idleGatesOf(joints: Record<JointName, Euler>, root: RootTransform, lift: number): IdleGates {
  const f = fkFull(joints, root);
  return { l: armGate(f, 'l'), r: armGate(f, 'r'), shift: shiftGate(f, root, lift) };
}
/** Depth (m) of an arm's elbow / wrist inside the torso capsule or the head sphere (<= 0: clear), as armGate measures it. */
export function armDepth(joints: Record<JointName, Euler>, root: RootTransform, side: 'l' | 'r'): number {
  return -armClear(fkFull(joints, root), side);
}
function armClear(f: ReturnType<typeof fkFull>, side: 'l' | 'r'): number {
  const P = f.pos;
  const top = P.chest.clone().lerp(P.neck, 0.4);
  const nh = P.head.clone().sub(P.neck);
  const hc = P.head.clone().addScaledVector(nh, HEAD_ABOVE / (nh.length() || 1));
  const ab = top.clone().sub(P.hips);
  const l2 = ab.lengthSq() || 1;
  let clear = Infinity;
  for (const j of [`${side}_elbow`, `${side}_wrist`] as const) {
    const p = P[j];
    const t = Math.max(0, Math.min(1, p.clone().sub(P.hips).dot(ab) / l2));
    clear = Math.min(clear, p.distanceTo(P.hips.clone().addScaledVector(ab, t)) - TORSO_R, p.distanceTo(hc) - HEAD_R);
  }
  return clear;
}
function armGate(f: ReturnType<typeof fkFull>, side: 'l' | 'r'): { clear: number; floor: number } {
  const clear = armClear(f, side);
  const P = f.pos;
  const wristY = P[`${side}_wrist`].y;
  return { clear: smooth01((clear - 0.02) / 0.06), floor: smooth01((wristY - 0.25) / 0.15) };
}

/** Seed for a clip id (FNV-1a of the id). */
export function idleSeed(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
