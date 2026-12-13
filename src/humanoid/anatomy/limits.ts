// Human joint ranges for the feasibility layer (docs/anatomy.md). Literature ranges, checked against the data-driven
// envelope of the 174 real mocap takes (scripts/anatomy-envelope.ts -> data/anatomy/envelope.json); where the two
// disagree the docs say which won and why. Left-side convention (right joints are mirrored), degrees.
//
// Sources (normal adult active ROM):
//   AAOS: Greene & Heckman, The Clinical Measurement of Joint Motion (1994)
//   Soucie et al., Range of motion measurements: reference values and a database for comparison studies,
//     Haemophilia 17 (2011)
//   Norkin & White, Measurement of Joint Motion: A Guide to Goniometry (5th ed., 2016)
//   Shoulder elevation / axial-rotation coupling: Wang et al. (Clin Biomech 2012), Ludewig et al. (JBJS 2009)
//   Spine (thoracolumbar split): White & Panjabi, Clinical Biomechanics of the Spine (2nd ed., 1990)
//   Cervical: Ferrario et al. (J Orthop Res 2002)
import type { JointName } from '../types.js';

/** Piecewise-linear lookup over sorted [x, y] knots (clamped at the ends). */
export function interp(knots: readonly (readonly [number, number])[], x: number): number {
  if (x <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    if (x <= knots[i][0]) {
      const [x0, y0] = knots[i - 1], [x1, y1] = knots[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return knots[knots.length - 1][1];
}

// ---------------------------------------------------------------------------------------------------------------
// Shoulder (glenohumeral + shoulder girdle: our one shoulder joint carries both)
// ---------------------------------------------------------------------------------------------------------------
/**
 * Max elevation of the upper arm (deg from hanging) per plane of elevation (deg: 0 forward, +90 out to the side,
 * +-180 back, -90 across the body). Flexion 180, abduction 180, extension ~60, horizontal adduction ~45 past the
 * midline at shoulder height, no reach straight across or across-behind above ~30-45 deg. Mocap p99.5 per 30-deg
 * plane bin: back 51-68, across-back 36, across-front 113-119, forward/side 128-150 (max 163): all inside.
 */
export const SHOULDER_ELEV: readonly (readonly [number, number])[] = [
  [-180, 60], [-150, 50], [-120, 40], [-90, 30], [-60, 110], [-45, 140], [-30, 165], [-15, 180],
  [120, 180], [135, 155], [150, 115], [165, 80], [180, 60],
];
/** Any plane: the arm within this of straight up is reachable (overhead, with the trunk's help). */
export const SHOULDER_POLE = 160;

/**
 * Humeral axial rotation (twist, deg; + = internal) allowed per elevation. Measured from the centre-swing reference
 * (swing.ts): at 90 deg abduction anatomical neutral (forearm forward) is +36, so ER 90 / IR 70 there is -54 / +106.
 * Elevating the arm couples external rotation (the humerus must rotate out to clear the acromion), so internal
 * rotation shrinks overhead: with the arm vertical, the forearm can point medially (over the head) or back (behind the
 * head) but not sideways (twist -174) or straight forward (+91). Mocap p0.5..p99.5 per elevation band: 0-30
 * [-51, 61], 30-60 [-100, 99], 60-90 [-112, 117], 90-120 [-109, 52], 120-150 [-70, 37], 150-180 [-66, 9].
 */
export const SHOULDER_TWIST_LO: readonly (readonly [number, number])[] = [[0, -100], [60, -115], [90, -120], [120, -112], [150, -100], [180, -95]];
export const SHOULDER_TWIST_HI: readonly (readonly [number, number])[] = [[0, 115], [60, 118], [90, 112], [120, 75], [150, 50], [180, 40]];

// ---------------------------------------------------------------------------------------------------------------
// Hip
// ---------------------------------------------------------------------------------------------------------------
/**
 * Max elevation of the thigh per plane (0 = flexion, +90 = abduction, -90 = adduction across the midline, 180 =
 * extension). Literature: flexion 120 (knee bent), abduction 45, adduction 30, extension 20 (30 with pelvic tilt);
 * flexion + abduction combined (sumo / frog) reaches further. Data (p99.5 per plane bin): flexion 126-141,
 * flexed+abducted 154-161, abduction 107, adduction 30-45, extension 42-43. Extension uses the data (40): our pelvis
 * joint stays near level in the retargeted takes, so the hip carries the tilt a real pelvis would.
 */
export const HIP_ELEV: readonly (readonly [number, number])[] = [
  [-180, 40], [-150, 32], [-120, 28], [-90, 32], [-60, 48], [-30, 112], [-15, 128], [0, 132], [30, 135], [60, 130],
  [80, 85], [90, 55], [105, 45], [135, 32], [160, 38], [180, 40],
];
/** With the knee (nearly) straight the hamstrings cap hip flexion (straight-leg raise 80-90, standing toe touch ~100; data: deep bows reach 107-110). */
export const HIP_FLEX_KNEE_STRAIGHT = 110;
/** Knee bend (deg) at which the hamstring cap is fully released. */
export const HIP_FLEX_KNEE_RELEASE = 60;
/**
 * Hip axial rotation (+ = internal): IR 35-40, ER 45 (both a little larger in flexion). Data p0.5..p99.5 near
 * neutral [-37, 40], flexed 60-90 [-60, 19], 90-120 [-78, 15].
 */
export const HIP_TWIST_LO: readonly (readonly [number, number])[] = [[0, -55], [45, -62], [90, -80], [135, -90]];
export const HIP_TWIST_HI: readonly (readonly [number, number])[] = [[0, 45], [90, 45], [135, 35]];

// ---------------------------------------------------------------------------------------------------------------
// Hinges and the rest (Euler-axis ranges in the skeleton's own axes; skeleton.ts conventions)
// ---------------------------------------------------------------------------------------------------------------
export interface AxisRange { lo: number; hi: number }
export const HINGE: Record<'elbow' | 'knee', { flex: AxisRange; offAxis: number }> = {
  /** Elbow: flexion 0-150 (AAOS 150, data p99.5 143 / max 151), hyperextension <= 5. Our elbow flexes on -X. */
  elbow: { flex: { lo: -5, hi: 150 }, offAxis: 0.5 },
  /** Knee: flexion 0-140 (data p99.5 117, deep kneel/squat 140-150 passive), hyperextension <= 10 (genu recurvatum 5-10 is normal; data p0.5 -8). */
  knee: { flex: { lo: -10, hi: 145 }, offAxis: 0.5 },
};
/** Knee axial rotation allowed only when flexed: up to this many deg at >= 90 deg flexion (literature 30-40 passive). */
export const KNEE_TWIST_FLEXED = 20;

/**
 * Wrist (our wrist also carries forearm pronation/supination, the elbow being a pure hinge): X flexion/extension
 * (flex 80 / ext 70; data p0.5..p99.5 -64..56), Y pronation/supination (+-80; data -32..18), Z radial/ulnar deviation
 * (20 / 35 anatomically; our Z also absorbs flexion of a pronated hand, data -60..64, so +-65).
 */
export const WRIST: [AxisRange, AxisRange, AxisRange] = [{ lo: -80, hi: 80 }, { lo: -80, hi: 80 }, { lo: -70, hi: 70 }];
/**
 * Ankle: X plantar (+) 50 / dorsi (-) 20 free, 40-45 weight-bearing (deep squat, lunge test); Y = foot yaw relative to
 * the shin: subtalar ab/adduction 10-20 plus the tibial rotation a flexed knee allows (our knee is a pure hinge), data
 * p0.5..p99.5 -33..39; Z inversion/eversion 20-25 (data -25..26 without tracking glitches). The retargeted takes carry
 * a ~-14 deg X offset at quiet standing (data p50), so X is widened by ~10 deg each way; frames beyond are tracking
 * glitches (foot flipped 110-180 deg in 1-3% of CMU frames).
 */
export const ANKLE: [AxisRange, AxisRange, AxisRange] = [{ lo: -50, hi: 60 }, { lo: -40, hi: 45 }, { lo: -30, hi: 30 }];

/**
 * Trunk (spine = lumbar, chest = thoracic; totals over both): flexion 80, extension 30, lateral bend 35 each side,
 * axial twist 45 each side. Data p0.5..p99.5: flexion -11.5..37 (max 46), twist -22..27 (max 55), side -17..11.
 */
export const TRUNK = { flex: { lo: -30, hi: 80 }, twist: 45, side: 35 } as const;
/** Neck + head (cervical): flexion 55, extension 75, rotation 80, lateral 45. Data: -66..47, +-70, -42..38. */
export const CERVICAL = { flex: { lo: -80, hi: 60 }, twist: 85, side: 48 } as const;

/** Joints the anatomy layer constrains (hips = the pelvis/root orientation is not a joint: balance covers it). */
export const ANATOMY_JOINTS: readonly JointName[] = [
  'spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist',
  'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle',
];

/** Max elevation of a ball joint at a plane of elevation (left convention). */
export function maxElev(kind: 'shoulder' | 'hip', plane: number): number {
  return interp(kind === 'shoulder' ? SHOULDER_ELEV : HIP_ELEV, plane);
}
/** Twist range [lo, hi] of a ball joint at an elevation. */
export function twistRange(kind: 'shoulder' | 'hip', elev: number): [number, number] {
  return kind === 'shoulder' ? [interp(SHOULDER_TWIST_LO, elev), interp(SHOULDER_TWIST_HI, elev)] : [interp(HIP_TWIST_LO, elev), interp(HIP_TWIST_HI, elev)];
}
