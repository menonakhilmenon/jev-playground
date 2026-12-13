// Repeated pose-pair cycles within one beat (BeatDecision.alternate; docs/selfcorrect.md): dances and rhythmic
// moves alternate between two poses at a tempo (the Gangnam "horse-riding" gallop: crossed forearms held forward
// while the knees alternate, bouncing on every step). The library's per-pose oscillations (wave, nod, march) are
// single-joint sines; this is a whole-body A <-> B alternation with a knee bounce on each pass.
//
// System 0 (compile.ts) calls alternateFrames during the beat's hold; System 1 (direct/selfcorrect.ts) decides the
// poses, the count and the tempo. Pure and deterministic; browser-safe.
//
// Overhead circle (AlternateSpec.circle): one arm traces a parametric lasso loop over the head while the rest of the
// body alternates A <-> B (the Gangnam lasso: the gallop continues while the right hand twirls overhead). An A <-> B
// interpolation between two different raised-arm poses sweeps the arm sideways ("the sprinkler"); the circle is built
// from bone directions instead, so the upper arm stays near vertical and the hand loops horizontally above the head.
import { Quaternion, Vector3 } from 'three';
import { CIRCLE_SIZES, JOINTS, type AlternateSpec, type CircleSize, type Euler, type JointName, type OverheadCircle } from './types.js';
import { clampEuler, eulerToQuat, quatToEuler, type JointPose } from './skeleton.js';
import { leftArm, mirrorJoints } from './poses.js';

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
/**
 * Per size: elbow bend (deg, forearm angle from the upper arm) and the upper arm's cone (deg it leans toward the hand,
 * so the shoulder joins in; the elbow flex is about elbow - cone). Real lasso twirls: upper arm near vertical, elbow bent, hand 0.3-0.4 m above the
 * shoulder looping ~0.2-0.3 m in radius.
 */
export const CIRCLE_SHAPE: Record<CircleSize, { elbow: number; cone: number }> = { small: { elbow: 50, cone: 4 }, medium: { elbow: 60, cone: 6 }, big: { elbow: 70, cone: 9 } };
/** The upper arm leans this far in toward the head (deg), so the loop is centred over the head, not the shoulder. */
export const CIRCLE_INWARD_DEG = 4;
/** Loop phase of the arrival (0.25 = the hand out to the side above the shoulder: an arm rising from the side or from
 * in front of the chest reaches it without the hand passing through the head). */
export const CIRCLE_START = 0.25;
/** Keys per loop (the arm between keys is slerped: 8 keeps the path round). */
export const CIRCLE_STEPS = 8;
const D2R = Math.PI / 180;

/**
 * Arm joints of an overhead circle at `phase` (0..1, one loop). Phase 0 (CIRCLE_START): the hand out to the side above
 * the shoulder; it then travels back, over the head and forward over the forehead (mirrored for the left arm). Chest frame (poses.ts leftArm): x = the arm's own side, y = up, z = forward. Pure.
 */
export function overheadCircleArm(arm: OverheadCircle['arm'], phase: number, size: CircleSize = 'medium'): Partial<Record<JointName, Euler>> {
  const { elbow, cone } = CIRCLE_SHAPE[size] ?? CIRCLE_SHAPE.medium;
  const a = 2 * Math.PI * (phase + CIRCLE_START);
  // horizontal direction of the hand from the loop centre: forward -> out -> back -> in (over the head)
  const h = new Vector3(Math.sin(a), 0, Math.cos(a));
  const up = new Vector3(0, 1, 0);
  const base = new Vector3(-Math.sin(CIRCLE_INWARD_DEG * D2R), Math.cos(CIRCLE_INWARD_DEG * D2R), 0);
  const upper = base.clone().multiplyScalar(Math.cos(cone * D2R)).add(h.clone().multiplyScalar(Math.sin(cone * D2R))).normalize();
  // forearm: `elbow` degrees from vertical toward h, so the hand loops horizontally above the head
  const fore = up.clone().multiplyScalar(Math.cos(elbow * D2R)).add(h.clone().multiplyScalar(Math.sin(elbow * D2R))).normalize();
  const j = leftArm([upper.x, upper.y, upper.z], [fore.x, fore.y, fore.z], [0, 0, 10], [h.x, 0, h.z]);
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

const qa = new Quaternion();
const qb = new Quaternion();
/** Shortest-path slerp of every joint (clamped to the joint limits). */
export function blendPose(a: JointPose, b: JointPose, t: number): JointPose {
  const out = {} as JointPose;
  for (const j of JOINTS) {
    eulerToQuat(a[j], qa);
    eulerToQuat(b[j], qb);
    out[j] = clampEuler(j, quatToEuler(qa.clone().slerp(qb, t)));
  }
  return out;
}

/** The bounce: both knees bend by `deg` more, hips flex by half of it and the ankles compensate (feet stay flat). */
export function withBounce(j: JointPose, deg: number): JointPose {
  if (!deg) return j;
  const out = { ...j };
  for (const s of ['l', 'r'] as const) {
    const hip = `${s}_hip` as JointName, knee = `${s}_knee` as JointName, ankle = `${s}_ankle` as JointName;
    out[hip] = clampEuler(hip, [j[hip][0] - deg / 2, j[hip][1], j[hip][2]]);
    out[knee] = clampEuler(knee, [j[knee][0] + deg, j[knee][1], j[knee][2]]);
    const dh = out[hip][0] - j[hip][0], dk = out[knee][0] - j[knee][0];
    out[ankle] = clampEuler(ankle, [j[ankle][0] - (dh + dk), j[ankle][1], j[ankle][2]]);
  }
  return out;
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
