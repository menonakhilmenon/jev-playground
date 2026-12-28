// Strikes (docs/gen-bench.md "Action timing"): the effort-shaped timing of a generic clip's strong, sudden beats, the
// stroke's path through its target and the body's drive behind it, at the key level. Pure; browser-safe.
//
// Real strikes (CMU boxing, punches, karate kata, swats, chopping; Bandai punches and slashes: 513 hand strokes) take
// 283 ms (250-383) from the onset to the stop against 400 ms for a gesture, peak at 3.9 m/s (gestures 1.3) a little
// after the middle (0.57), are loaded by a move the other way of about 250 ms that runs straight into them (no pause),
// and are recovered at once (no hold) at 0.7 of their speed. The pelvis turns 54 deg about them (gestures 4), the chest
// 66, the hips sink 4 cm (0.3), and the pelvis's turn peaks 100 ms before the hand, the chest's and the shoulder's 67,
// the elbow's 17. Fighting strikes are thrown from a wide, staggered stance (ankles 42 cm across, 53 along; gestures
// 24 / 4).
import { solveLeg } from './gait.js';
import { clampEuler, fkFull, groundOffset, type JointPose } from './skeleton.js';
import type { JointName, RootTransform } from './types.js';

const envOf = (k: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k];
/** Effort-shaped phase timing of strike, load and recover beats (on unless HUMANOID_EFFORT_TIME=0). */
export const effortTimeOn = (): boolean => envOf('HUMANOID_EFFORT_TIME') !== '0';
/** The stroke through its target and back onto it (on unless HUMANOID_STRIKE_PATH=0). */
export const strikePathOn = (): boolean => envOf('HUMANOID_STRIKE_PATH') !== '0';
/** The pelvis's and the chest's turn behind a strike and its kinetic chain (on unless HUMANOID_STRIKE_DRIVE=0). */
export const strikeDriveOn = (): boolean => envOf('HUMANOID_STRIKE_DRIVE') !== '0';
/** A fighting strike's staggered stance (opt-in, HUMANOID_STRIKE_STANCE=1: it cost foot sliding and balance soft fails). */
export const strikeStanceOn = (): boolean => envOf('HUMANOID_STRIKE_STANCE') === '1';
/** Effort-paced plain beats: their move time follows the beat's effort (opt-in, HUMANOID_EFFORT_PACE=1). */
export const effortPaceOn = (): boolean => envOf('HUMANOID_EFFORT_PACE') === '1';

export const STRIKE = {
  /** Strike move time (ms) = baseMs + perM x the hand's chord (m), x (1 + soft x (1 - effort above EFFORT_STRIKE)). */
  baseMs: 190, perM: 200, soft: 0.35, minMs: 240, maxMs: 460,
  /** A late-peaking, accelerating stroke that stops at rest (peak at 0.58 between its 15 % edges; real 0.57). */
  ease: 'cubic-bezier(0.5, 0, 0.65, 1)',
  /** The arms' path goes this fraction of the stroke past the pose, and settles back onto it over settleMs. */
  past: 0.14, pastMaxDeg: 22, pastTotalDeg: 150, settleMs: 150,
  /** Hold after a strike (ms) unless the words ask for one (real: none, the recovery starts at once). */
  holdMs: 120,
  /** The hands' speed budget on a strike or a load (m/s; real strikes p50 3.9, p75 4.9; the judge's smoothness limit 5). */
  peak: 4.8,
  /** A load's hands at most this share of the strike's budget (real wind-ups: 0.76 of the strike's peak). */
  loadPeak: 0.8,
  /** The fastest average speed (m/s) of any joint over a strike's or a load's move (real strikes: 2.0; plain moves 1.5). */
  avgMax: 2.6,
  /**
   * Drive: the pelvis's turn (deg) toward the stroke at full effort, the chest's on top of it, the knees' drop (m; real
   * 4.2 cm, but a 3.5 cm drop cost the changed clips 0.04 of offline realism, so 0), a load's coil (share of the turn).
   */
  yawDeg: 26, chestDeg: 10, dropM: 0, coil: 0.35,
} as const;
export const LOAD = {
  /** Load move time (ms) = baseMs + perM x chord, in [minMs, maxMs] (real wind-ups ~250 ms, 0.76 of the strike's speed). */
  baseMs: 230, perM: 250, minMs: 300, maxMs: 520,
  /** Thrown up fast, braked into the chamber (the measured raise's shape). */
  ease: 'cubic-bezier(0.4, 0.1, 0.3, 1)',
  holdMs: 30,
} as const;
export const RECOVER = {
  /** Recovery move time (ms): k x the strike's, in [minMs, maxMs] (real recoveries at 0.7 of the strike's speed). */
  k: 1.6, minMs: 380, maxMs: 700,
  ease: 'ease_in_out',
} as const;
/** Effort pace: a plain beat's move time x (1 + k x (mid - effort)), within [lo, hi]. */
export const PACE = { k: 0.35, mid: 0.4, lo: 0.85, hi: 1.12 } as const;

const ZERO: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };
const SIDES = ['l', 'r'] as const;

/** The wrists' travel (m) from a to b (zero root), and the side that travels more. */
export function handChord(a: JointPose, b: JointPose): { len: number; side: 'l' | 'r' } {
  const fa = fkFull(a, ZERO).pos, fb = fkFull(b, ZERO).pos;
  const d = SIDES.map((s) => fa[`${s}_wrist`].distanceTo(fb[`${s}_wrist`]));
  return d[0] >= d[1] ? { len: d[0], side: 'l' } : { len: d[1], side: 'r' };
}

/**
 * The strike's turn about the vertical (-1..1, + = left): both hands' horizontal travel against their shoulders' levers,
 * over the longer hand's whole travel (a two-handed push or a raise overhead turns them against each other, or not at
 * all; a mostly vertical chop turns less than a hook).
 */
export function strikeTurn(a: JointPose, b: JointPose): number {
  const fa = fkFull(a, ZERO).pos, fb = fkFull(b, ZERO).pos;
  let tau = 0, len = 0;
  for (const side of SIDES) {
    const r = fa[`${side}_shoulder`].clone().sub(fa.hips), d = fb[`${side}_wrist`].clone().sub(fa[`${side}_wrist`]);
    len = Math.max(len, d.length());
    const rl = Math.hypot(r.x, r.z);
    if (rl > 1e-3) tau += (r.z * d.x - r.x * d.z) / rl;
  }
  if (len < 0.05) return 0;
  return Math.max(-1, Math.min(1, (2 * tau) / Math.max(0.3, len)));
}

/** Strike move time (ms) for a hand chord (m) at effort e. */
export function strikeMs(chord: number, e: number, strikeAt: number): number {
  const over = Math.max(0, Math.min(1, (e - strikeAt) / (1 - strikeAt)));
  return Math.round(Math.min(STRIKE.maxMs, Math.max(STRIKE.minMs, (STRIKE.baseMs + STRIKE.perM * chord) * (1 + STRIKE.soft * (1 - over)))));
}
export function loadMs(chord: number): number {
  return Math.round(Math.min(LOAD.maxMs, Math.max(LOAD.minMs, LOAD.baseMs + LOAD.perM * chord)));
}
export function recoverMs(strike: number): number {
  return Math.round(Math.min(RECOVER.maxMs, Math.max(RECOVER.minMs, RECOVER.k * strike)));
}

/**
 * The kinetic chain (real: the pelvis's turn peaks 100 ms before the hand, the chest's 67, the shoulder's 67, the
 * elbow's 17): how far ahead of the arms each joint runs on a strike's path (ms). The arms' own overlap lag (sample.ts)
 * comes on top.
 */
export const CHAIN_LEAD: Partial<Record<JointName, number>> = { hips: 70, l_hip: 70, l_knee: 70, l_ankle: 70, r_hip: 70, r_knee: 70, r_ankle: 70, spine: 50, chest: 40, neck: 25, head: 15 };
/** A strike's path keys this far apart (ms; played as a dense C1 chain). */
export const CHAIN_KEY_MS = 40;
/**
 * The body's drive into a pose: the pelvis turned `yawDeg` (+ = left), the spine and chest `chestDeg` more on top of
 * it, the pelvis lowered `dropM`, the legs re-solved so each ankle stays where it was (position and turn). Returns
 * undefined when the legs cannot keep the feet within 6 mm.
 */
export function drivePose(j: JointPose, yawDeg: number, chestDeg: number, dropM: number): JointPose | undefined {
  const y0 = groundOffset(j, ZERO);
  const r0 = { ...ZERO, y: y0 };
  const f0 = fkFull(j, r0);
  const ank = SIDES.map((s) => ({ p: f0.pos[`${s}_ankle`].clone(), q: f0.rot[`${s}_ankle`].clone() }));
  const o: JointPose = { ...j };
  o.hips = clampEuler('hips', [j.hips[0], j.hips[1] + yawDeg, j.hips[2]]);
  o.spine = clampEuler('spine', [j.spine[0], j.spine[1] + 0.5 * chestDeg, j.spine[2]]);
  o.chest = clampEuler('chest', [j.chest[0], j.chest[1] + 0.5 * chestDeg, j.chest[2]]);
  const r1 = { ...ZERO, y: y0 - dropM };
  SIDES.forEach((s, k) => solveLeg(o, r1, s, ank[k].p, ank[k].q));
  const f1 = fkFull(o, r1);
  for (const [k, s] of SIDES.entries()) {
    if (f1.pos[`${s}_ankle`].distanceTo(ank[k].p) > 0.006) return undefined;
    if (f1.rot[`${s}_ankle`].angleTo(ank[k].q) > (4 * Math.PI) / 180) return undefined;
  }
  // grounded again, the pelvis is where it was asked to be (the feet stand where they stood)
  if (Math.abs(groundOffset(o, ZERO) - (y0 - dropM)) > 0.008) return undefined;
  return o;
}

/** drivePose at the largest share (1, 0.7, 0.45, 0.25) of the drive the legs can keep the feet under. */
export function drivePoseFit(j: JointPose, yawDeg: number, chestDeg: number, dropM: number, ok?: (p: JointPose) => boolean): JointPose {
  for (const k of [1, 0.7, 0.45, 0.25]) { const o = drivePose(j, k * yawDeg, k * chestDeg, k * dropM); if (o && (!ok || ok(o))) return o; }
  return j;
}
