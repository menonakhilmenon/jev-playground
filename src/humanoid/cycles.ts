// Repeated pose-pair cycles within one beat (BeatDecision.alternate; docs/selfcorrect.md): dances and rhythmic
// moves alternate between two poses at a tempo (the Gangnam "horse-riding" gallop: crossed forearms held forward
// while the knees alternate, bouncing on every step). The library's per-pose oscillations (wave, nod, march) are
// single-joint sines; this is a whole-body A <-> B alternation with a knee bounce on each pass.
//
// System 0 (compile.ts) calls alternateFrames during the beat's hold; System 1 (direct/selfcorrect.ts) decides the
// poses, the count and the tempo. Pure and deterministic; browser-safe.
//
// Overhead circle (AlternateSpec.circle): one arm twirls a lasso over the head while the rest of the body alternates
// A <-> B (the Gangnam lasso: the gallop continues while the right hand twirls overhead). It is shoulder
// circumduction (docs/anatomy.md): the hand loops a small circle (radius 5-10 cm by size) just above and slightly in
// front of the head, the elbow stays bent ~30 deg, the forearm stays within ~35 deg of vertical and the upper arm
// barely twists, so every phase is inside the human joint ranges. (The earlier big loop swung the forearm round
// sideways and swept the upper-arm twist through +-170 deg, which no shoulder can do.) The A <-> B blend is anatomical
// (anatomy/feasible.ts): legs in leg space (feet stay planted and flat), the rest by bone direction + twist.
import { Vector3 } from 'three';
import { CIRCLE_SIZES, JOINTS, type AlternateSpec, type CircleSize, type Euler, type JointName, type OverheadCircle } from './types.js';
import { clampEuler, type JointPose } from './skeleton.js';
import { leftArm, mirrorJoints } from './poses.js';
import { anatomicalBlend, projectFeasible } from './anatomy/feasible.js';
import { blendLegs, bounceLegs } from './anatomy/legs.js';

export const ALT_MAX_COUNT = 8;
export const ALT_PERIOD_MS: [number, number] = [300, 2400];
export const ALT_MAX_BOUNCE = 25;
/** Total time cap for one beat's alternation (keeps clips under Tier 1's length cap). */
export const ALT_MAX_TOTAL_MS = 7000;

/** Choice options the decision model picks from (fixed order). Period = one A->B->A cycle. */
export const ALT_COUNTS = ['2', '3', '4', '6', '8'] as const;
export const ALT_TEMPOS = { fast: 600, medium: 900, slow: 1300 } as const;
export const ALT_BOUNCES = { none: 0, small: 8, big: 16 } as const;

/** Clamp a spec to the engine's ranges (count 1..8, period 300..2400 ms, bounce 0..25 deg, total <= 7 s). */
export function normalizeAlternate(s: AlternateSpec): AlternateSpec {
  const periodMs = Math.round(Math.min(ALT_PERIOD_MS[1], Math.max(ALT_PERIOD_MS[0], Number.isFinite(s.periodMs) ? s.periodMs : 900)));
  let count = Math.round(Math.min(ALT_MAX_COUNT, Math.max(1, Number.isFinite(s.count) ? s.count : 2)));
  count = Math.max(1, Math.min(count, Math.floor(ALT_MAX_TOTAL_MS / periodMs)));
  const bounce = Math.min(ALT_MAX_BOUNCE, Math.max(0, Number.isFinite(s.bounce ?? 0) ? s.bounce ?? 0 : 0));
  const circle = s.circle && (s.circle.arm === 'left_arm' || s.circle.arm === 'right_arm')
    ? { arm: s.circle.arm, size: (CIRCLE_SIZES as readonly string[]).includes(s.circle.size ?? '') ? s.circle.size! : 'medium' } satisfies OverheadCircle
    : undefined;
  // the circling arm does not also alternate between two poses
  const poses = { ...s.poses };
  if (circle) delete poses[circle.arm];
  return { poses, count, periodMs, ...(bounce ? { bounce } : {}), ...(circle ? { circle } : {}), ...(s.fromCard ? { fromCard: true } : {}) };
}

// ---------- overhead circle (lasso) ----------
// A real lasso twirl is shoulder CIRCUMDUCTION (docs/anatomy.md): the hand traces a small loop (radius ~0.1 m) just
// above the head, the forearm stays near vertical with the elbow bent 20-40 deg, the upper arm cones a little and the
// wrist does part of the circle. There is no big axial twist: the earlier version held the upper arm vertical and swung
// a 60-deg-bent forearm 360 deg around it, which needs a full 360-deg humeral rotation (a shoulder allows ~160) and
// reads as a forearm sticking out sideways at head height.
/** Per size: loop radius of the wrist (m) and the wrist's own circling (deg). All sizes stay small and feasible. */
export const CIRCLE_SHAPE: Record<CircleSize, { radius: number; wrist: number }> = { small: { radius: 0.055, wrist: 8 }, medium: { radius: 0.075, wrist: 12 }, big: { radius: 0.095, wrist: 15 } };
/**
 * Loop axis from the shoulder (left convention, chest frame: +X = the arm's own side, +Y up, +Z forward): up, ~8 deg
 * in toward the head and ~7 deg forward, so the hand circles above the head's own side, slightly in front of it.
 */
export const CIRCLE_AXIS: [number, number, number] = [-0.14, 1, 0.13];
/** Shoulder-to-wrist distance on the loop (m): with the 0.29 / 0.255 m arm this keeps the elbow bent ~30 deg. */
export const CIRCLE_REACH = 0.525;
/** Where the elbow points (left convention): out to the side and a little forward, as when twirling a rope. */
export const CIRCLE_POLE: [number, number, number] = [1, 0.1, 0.3];
/** Loop phase 0 = the hand at the outer (own-side) point of the loop; it then travels back, in, forward. */
export const CIRCLE_START = 0;
/** Keys per loop (the arm between keys is slerped: 8 keeps the path round). */
export const CIRCLE_STEPS = 8;
const UPPER = 0.29, FORE = 0.255;

/**
 * Arm joints of an overhead circle at `phase` (0..1, one loop), left convention mirrored for the right arm. Pure.
 * Two-bone IK: the wrist on a cone around CIRCLE_AXIS (constant reach, so the elbow bend is constant), the elbow
 * pointing at CIRCLE_POLE; the wrist tilts toward the direction of travel.
 */
export function overheadCircleArm(arm: OverheadCircle['arm'], phase: number, size: CircleSize = 'medium'): Partial<Record<JointName, Euler>> {
  const { radius, wrist } = CIRCLE_SHAPE[size] ?? CIRCLE_SHAPE.medium;
  const a = 2 * Math.PI * (phase + CIRCLE_START);
  const axis = new Vector3(...CIRCLE_AXIS).normalize();
  const e1 = new Vector3(1, 0, 0).sub(axis.clone().multiplyScalar(axis.x)).normalize(); // outward
  const e2 = new Vector3().crossVectors(e1, axis).normalize(); // forward (x cross y = z)
  // out -> back -> in -> forward
  const w = axis.clone().multiplyScalar(Math.sqrt(CIRCLE_REACH ** 2 - radius ** 2))
    .add(e1.clone().multiplyScalar(radius * Math.cos(a))).add(e2.clone().multiplyScalar(-radius * Math.sin(a)));
  const d = w.length(), wn = w.clone().normalize();
  const cosA = (UPPER * UPPER + d * d - FORE * FORE) / (2 * UPPER * d);
  const sA = Math.acos(Math.max(-1, Math.min(1, cosA)));
  const pole = new Vector3(...CIRCLE_POLE).normalize();
  const n = pole.sub(wn.clone().multiplyScalar(pole.dot(wn))).normalize();
  const elbow = wn.clone().multiplyScalar(Math.cos(sA) * UPPER).add(n.multiplyScalar(Math.sin(sA) * UPPER));
  const upper = elbow.clone().normalize();
  const fore = w.clone().sub(elbow).normalize();
  // the hand leads the loop: flex / deviate toward the direction of travel
  const j = leftArm([upper.x, upper.y, upper.z], [fore.x, fore.y, fore.z], [-wrist * Math.cos(a) * 0.6, 0, wrist * Math.sin(a)], [1, 0, 0]);
  const out = arm === 'left_arm' ? j : mirrorJoints(j);
  for (const k of Object.keys(out) as JointName[]) out[k] = clampEuler(k, out[k]!);
  return out;
}

/**
 * The way up to the lasso from a low arm (compile.ts adds it as a path key half way): the elbow leads up in front and
 * out, bent ~100 deg, the forearm already pointing up, the hand passing beside the face. (A straight blend from crossed
 * reins swings the forearm across at shoulder height, like a punch.)
 */
export function circleRaiseVia(arm: OverheadCircle['arm']): Partial<Record<JointName, Euler>> {
  const j = leftArm([0.3, 0.1, 0.95], [0.05, 0.97, 0.12], [0, 0, 0], [1, 0, 0]);
  const out = arm === 'left_arm' ? j : mirrorJoints(j);
  for (const k of Object.keys(out) as JointName[]) out[k] = clampEuler(k, out[k]!);
  return out;
}

/**
 * Keys of an alternation with an overhead circle: CIRCLE_STEPS per cycle; the body blends A -> B -> A smoothly (the
 * bounce peaks at the passes, as in alternateFrames), the circling arm follows overheadCircleArm, one loop per cycle.
 * The last frame is exactly A with the arm back at `phase0` (the loop phase the compiler staged the arm's arrival at).
 */
export function circleFrames(a: JointPose, b: JointPose, spec: AlternateSpec, phase0 = 0): AltFrame[] {
  const s = normalizeAlternate(spec);
  const c = s.circle!;
  const P = s.periodMs;
  const out: AltFrame[] = [];
  for (let k = 0; k < s.count; k++) {
    for (let i = 1; i <= CIRCLE_STEPS; i++) {
      const u = i / CIRCLE_STEPS;
      const w = (1 - Math.cos(2 * Math.PI * u)) / 2;
      const bo = (s.bounce ?? 0) * Math.sin(2 * Math.PI * u) ** 2;
      const body = i === CIRCLE_STEPS ? a : withBounce(blendPose(a, b, w), bo);
      const joints = { ...body, ...overheadCircleArm(c.arm, (phase0 + u) % 1, c.size) } as JointPose;
      out.push({ tMs: Math.round(k * P + u * P), joints, easing: i === CIRCLE_STEPS && k === s.count - 1 ? 'ease_out' : 'linear', phase: i === CIRCLE_STEPS ? 'A' : i === CIRCLE_STEPS / 2 ? 'B' : 'pass' });
    }
  }
  return out;
}

/** Number of cycle keys up to and including the first B phase (alternateFrames: pass, B; circleFrames: STEPS / 2). */
export const alternateKeysToB = (spec: AlternateSpec) => (spec.circle ? CIRCLE_STEPS / 2 : 2);

/** Anatomical blend of two poses (anatomy/feasible.ts: ball joints interpolate direction + twist, then projected). */
export function blendPose(a: JointPose, b: JointPose, t: number): JointPose {
  // legs in leg space (feet stay planted and flat through the pass), the rest anatomically
  const legs = blendLegs(a, b, t);
  const out = anatomicalBlend({ ...a, ...pickLegs(legs) }, { ...b, ...pickLegs(legs) }, t);
  for (const j of LEG_JOINTS) out[j] = legs[j];
  return projectFeasible(Object.fromEntries(JOINTS.map((j) => [j, clampEuler(j, out[j])])) as JointPose);
}
const LEG_JOINTS = ['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'] as const;
const pickLegs = (j: JointPose) => Object.fromEntries(LEG_JOINTS.map((n) => [n, j[n]]));

/**
 * The bounce: the pelvis drops until the more-bent knee bends `deg` more, both feet planted and flat where they are
 * (anatomy/legs.ts two-bone IK; the knees keep pointing over the toes of a turned-out stance). Then projected into the
 * feasible set.
 */
export function withBounce(j: JointPose, deg: number): JointPose {
  if (!deg) return j;
  return projectFeasible(bounceLegs(j, deg));
}

export interface AltFrame { tMs: number; joints: JointPose; easing: string; phase: 'pass' | 'B' | 'A' }

/**
 * Keys (times relative to the start of the hold, > 0) for `count` cycles A -> B -> A, each cycle:
 * a pass through the midpoint (with the bounce) at 1/4, pose B at 1/2, a second pass at 3/4 and A again at the end.
 * The last frame is exactly A, so the beat continues from its own pose.
 */
export function alternateFrames(a: JointPose, b: JointPose, spec: AlternateSpec): AltFrame[] {
  const s = normalizeAlternate(spec);
  const P = s.periodMs;
  const mid = withBounce(blendPose(a, b, 0.5), s.bounce ?? 0);
  const out: AltFrame[] = [];
  for (let k = 0; k < s.count; k++) {
    const t0 = k * P;
    out.push({ tMs: Math.round(t0 + P / 4), joints: mid, easing: 'ease_in', phase: 'pass' });
    out.push({ tMs: Math.round(t0 + P / 2), joints: b, easing: 'ease_out', phase: 'B' });
    out.push({ tMs: Math.round(t0 + (3 * P) / 4), joints: mid, easing: 'ease_in', phase: 'pass' });
    out.push({ tMs: Math.round(t0 + P), joints: a, easing: 'ease_out', phase: 'A' });
  }
  return out;
}

/** Times (relative to the hold start) at which pose B is reached: where the verifier looks for "mid-cycle". */
export function alternateBTimes(spec: AlternateSpec): number[] {
  const s = normalizeAlternate(spec);
  return Array.from({ length: s.count }, (_, k) => Math.round(k * s.periodMs + s.periodMs / 2));
}

/** Total hold time the alternation takes (ms). */
export const alternateDurationMs = (spec: AlternateSpec) => {
  const s = normalizeAlternate(spec);
  return s.count * s.periodMs;
};

export type { Euler };
