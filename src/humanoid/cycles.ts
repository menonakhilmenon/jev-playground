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
import { CIRCLE_CARRIERS, CIRCLE_SIZES, JOINTS, type AlternateSpec, type CircleCarrier, type CircleShape, type CircleSize, type Euler, type JointName, type OverheadCircle } from './types.js';
import { clampEuler, restJoints, type JointPose } from './skeleton.js';
import { leftArm, mirrorJoints } from './poses.js';
import { anatomicalBlend, projectFeasible } from './anatomy/feasible.js';
import { blendLegs, bounceLegs } from './anatomy/legs.js';
import { armIK, reachLeftArm, MAX_REACH } from './anatomy/reach.js';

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
    ? { arm: s.circle.arm, size: (CIRCLE_SIZES as readonly string[]).includes(s.circle.size ?? '') ? s.circle.size! : 'medium', ...normalizeCircleShape(s.circle) } satisfies OverheadCircle
    : undefined;
  // the circling arm does not also alternate between two poses
  const poses = { ...s.poses };
  if (circle) delete poses[circle.arm];
  return { poses, count, periodMs, ...(bounce ? { bounce } : {}), ...(circle ? { circle } : {}), ...(s.fromCard ? { fromCard: true } : {}) };
}

/** The optional shape fields of a circle, validated and clamped (size is handled by the caller). */
export function normalizeCircleShape(c: Partial<CircleShape>): Omit<CircleShape, 'size'> {
  const num = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : undefined);
  const radius = num(c.radius, 0.04, 0.26), height = num(c.height, 0.3, 0.5), tilt = num(c.tilt, -30, 30), lead = num(c.lead, 0, 1);
  const carrier = (CIRCLE_CARRIERS as readonly string[]).includes(c.carrier ?? '') ? c.carrier : undefined;
  return { ...(radius !== undefined ? { radius } : {}), ...(height !== undefined ? { height } : {}), ...(tilt !== undefined ? { tilt } : {}), ...(carrier ? { carrier } : {}), ...(lead !== undefined ? { lead } : {}) };
}

// ---------- overhead circle (lasso) ----------
// A real lasso twirl is a visible horizontal loop of the hand over the head (radius ~15-25 cm), made by SEVERAL joints
// at once (docs/structural.md): the shoulder circumducts (the upper arm cones), the elbow flexes and extends as the
// hand passes over the head and back out to the side, and the wrist / forearm lead the loop. It is never a 360-deg
// humeral twist: the bend plane follows the hand, so the upper-arm twist stays within its range (anatomy/limits.ts).
//
// The hand path is a circle of `radius` around a centre above the shoulder, a little in toward the head and in front;
// each point is reached with anatomy/reach.ts (two-bone IK, the elbow swivel chosen so the arm is feasible and clear
// of the head, continuous along the loop). The earlier version kept the reach constant (a pure shoulder cone) and
// only fit a 5-10 cm loop inside the shoulder's range; the projection then shrank it further.
/** Default hand-path radius per size (m). */
export const CIRCLE_RADIUS: Record<CircleSize, number> = { small: 0.15, medium: 0.19, big: 0.23 };
/** Per carrier: loop centre from the shoulder (left convention, chest frame; m), the wrist's own circling (deg). */
export const CIRCLE_CARRIER: Record<CircleCarrier, { cx: number; cy: number; cz: number; wrist: number }> = {
  shoulder: { cx: 0, cy: 0.45, cz: 0.04, wrist: 8 },
  mixed: { cx: -0.07, cy: 0.44, cz: 0.05, wrist: 14 },
  forearm: { cx: -0.12, cy: 0.38, cz: 0.06, wrist: 22 },
};
/** Loop plane tilt (deg, + = front of the loop lower) by default. */
export const CIRCLE_TILT = 8;
/** Where the elbow prefers to point (left convention): out to the side, a little forward and up. */
export const CIRCLE_POLE: [number, number, number] = [1, 0.15, 0.3];
/** Loop phase 0 = the hand at the outer (own-side) point of the loop; it then travels back, in, forward. */
export const CIRCLE_START = 0;
/** Keys per loop (the arm between keys is slerped: 8 keeps the path round). */
export const CIRCLE_STEPS = 8;
/** Precomputed swivels per loop (the swivel is interpolated between them; continuity along the loop). */
const TABLE_N = 32;

/** The resolved geometry of a circle shape (radius, centre, plane), with the centre lowered until every point is in reach. */
export function circleGeometry(shape: CircleSize | CircleShape = 'medium'): { radius: number; centre: Vector3; e1: Vector3; e2: Vector3; wrist: number; tilt: number } {
  const sh: CircleShape = typeof shape === 'string' ? { size: shape } : shape;
  const radius = Math.min(0.26, Math.max(0.04, sh.radius ?? CIRCLE_RADIUS[sh.size ?? 'medium'] ?? CIRCLE_RADIUS.medium));
  const car = CIRCLE_CARRIER[sh.carrier ?? 'mixed'] ?? CIRCLE_CARRIER.mixed;
  const tilt = Math.min(30, Math.max(-30, sh.tilt ?? CIRCLE_TILT));
  const t = (tilt * Math.PI) / 180;
  const axis = new Vector3(0, Math.cos(t), Math.sin(t));
  const e1 = new Vector3(1, 0, 0); // outward (perpendicular to the axis: the tilt is about x)
  const e2 = new Vector3().crossVectors(e1, axis).normalize(); // forward
  let cy = Math.min(0.5, Math.max(0.3, sh.height ?? car.cy));
  // a big loop moves out to the arm's own side: its inner edge stays at most ~9 cm past the midline (clear of the head)
  const centre = new Vector3(Math.max(car.cx, -0.27 + radius), cy, car.cz);
  // every point of the loop within reach: lower the loop (never shrink it)
  for (let it = 0; it < 40; it++) {
    let far = 0;
    for (let k = 0; k < 16; k++) {
      const a = (2 * Math.PI * k) / 16;
      far = Math.max(far, centre.clone().add(e1.clone().multiplyScalar(radius * Math.cos(a))).add(e2.clone().multiplyScalar(-radius * Math.sin(a))).length());
    }
    if (far <= MAX_REACH - 0.005 || cy <= 0.15) break;
    cy -= 0.01;
    centre.y = cy;
  }
  return { radius, centre, e1, e2, wrist: car.wrist, tilt };
}

/** Hand target of the loop at `phase` (left convention, shoulder-relative, chest frame). */
export function circleTarget(shape: CircleSize | CircleShape, phase: number): Vector3 {
  const g = circleGeometry(shape);
  const a = 2 * Math.PI * (phase + CIRCLE_START);
  // out -> back -> in -> forward
  return g.centre.clone().add(g.e1.clone().multiplyScalar(g.radius * Math.cos(a))).add(g.e2.clone().multiplyScalar(-g.radius * Math.sin(a)));
}

const swivelTables = new Map<string, number[]>();
/** Elbow swivel per loop phase (TABLE_N entries), chosen feasible and continuous (two passes round the loop). */
function swivelTable(shape: CircleSize | CircleShape): number[] {
  const g = circleGeometry(shape);
  const key = `${g.radius.toFixed(3)}|${g.centre.toArray().map((x) => x.toFixed(3)).join(',')}|${g.tilt}|${g.wrist}`;
  let t = swivelTables.get(key);
  if (t) return t;
  const pole = new Vector3(...CIRCLE_POLE);
  // the body the loop is checked against: upright, the head where it is in a dance (no lean)
  const body = projectFeasible({ ...restJoints() } as JointPose);
  const sw: number[] = new Array(TABLE_N).fill(0);
  let prev: number | undefined;
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < TABLE_N; k++) {
      const ph = k / TABLE_N;
      const r = reachLeftArm(circleTarget(shape, ph), { pole, body, wrist: circleWrist(g.wrist, ph), ...(prev !== undefined ? { prevSwivel: prev } : {}) });
      sw[k] = r.swivel;
      prev = r.swivel;
    }
  }
  t = sw;
  swivelTables.set(key, t);
  return t;
}
const circleWrist = (deg: number, phase: number): Euler => { const a = 2 * Math.PI * (phase + CIRCLE_START); return [-deg * Math.cos(a) * 0.6, 0, deg * Math.sin(a)]; };

/**
 * Arm joints of an overhead circle at `phase` (0..1, one loop), left convention mirrored for the right arm. Pure.
 * The hand is on the loop (circleTarget); the swivel comes from the precomputed feasible table (interpolated), the
 * wrist leads the loop (flex / deviation toward the direction of travel). Projected into the ranges. `rise` (m) shifts
 * the hand target up (+) or down in the chest frame (dance/run.ts: the loop holds part of its height against the bounce).
 */
export function overheadCircleArm(arm: OverheadCircle['arm'], phase: number, shape: CircleSize | CircleShape = 'medium', rise = 0): Partial<Record<JointName, Euler>> {
  const g = circleGeometry(shape);
  const lead = typeof shape === 'string' ? 0 : shape.lead ?? 0;
  const ph = (((phase + lead) % 1) + 1) % 1;
  const tab = swivelTable(shape);
  const x = ph * TABLE_N, i0 = Math.floor(x) % TABLE_N, i1 = (i0 + 1) % TABLE_N, u = x - Math.floor(x);
  const swivel = tab[i0] + (tab[i1] - tab[i0]) * u;
  const target = circleTarget(shape, ph);
  if (rise) target.y += rise;
  const j = armIK(target, new Vector3(...CIRCLE_POLE).normalize(), swivel, circleWrist(g.wrist, ph));
  const p = projectFeasible(j as JointPose);
  const left: Partial<Record<JointName, Euler>> = { l_shoulder: p.l_shoulder, l_elbow: p.l_elbow, l_wrist: p.l_wrist };
  const out = arm === 'left_arm' ? left : mirrorJoints(left);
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
      const joints = { ...body, ...overheadCircleArm(c.arm, (phase0 + u) % 1, c) } as JointPose;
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
