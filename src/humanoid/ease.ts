// Measured easing per action class (docs/motionlib.md "Measured easing"). The speed profile of real discrete moves in
// the motion library (scripts/ease-fit.ts: time-to-peak, accel/decel asymmetry, overshoot), fitted as one cubic-bezier
// per class. The compiler uses it for a plain pose move whose class it can tell from the poses (opt-in `ease:
// 'measured'`); everything else keeps the beat's generic easing (BEAT_EASING_TO_KEY).
import type { BodyPart } from './types.js';

export const EASE_CLASSES = ['wave', 'raise', 'lower', 'point', 'reach', 'bow', 'bow_up', 'gesture'] as const;
export type EaseClass = (typeof EASE_CLASSES)[number];
export type EaseMode = 'generic' | 'measured';

/**
 * Fitted on library v2 (sources2; eval20 performer+action takes left out). Aggregate statistics only.
 * Filled from out/sources2/ease-fit.json; a class without enough moves is absent (generic easing).
 */
export const MEASURED_EASING: Partial<Record<EaseClass, string>> = {
  // n = discrete moves; tpeak = time-to-peak fraction (median); generic ease_in_out peaks at 0.5
  wave: 'cubic-bezier(0.5, 0.15, 0.45, 1)', // raise into the wave: n 44, tpeak 0.43, accel/decel 0.76
  raise: 'cubic-bezier(0.5, 0.2, 0.2, 1)', // hand(s) up: n 23, tpeak 0.34, accel/decel 0.52 (fast up, long braking)
  lower: 'cubic-bezier(0.55, 0.05, 0.55, 1)', // arm back down: n 267, tpeak 0.54, accel/decel 1.17
  point: 'cubic-bezier(0.55, 0, 0.5, 1)', // point / signal / guide strokes: n 237, tpeak 0.53
  reach: 'cubic-bezier(0.5, 0.05, 0.6, 1)', // n 80, tpeak 0.50
  gesture: 'cubic-bezier(0.5, 0.05, 0.55, 1)', // talk / argue / shrug strokes: n 86, tpeak 0.52
  // bow / bow_up: 3-4 moves after the leakage exclusion: generic
};

const RAISED_ARM = new Set(['wave', 'raise_overhead', 'fist_pump', 'salute', 'point_forward', 'point_side', 'point_back', 'arm_out_side', 'beckon', 'reach_forward', 'hand_to_ear', 'cover_face', 'clap', 'shrug', 'hand_to_mouth', 'hand_on_chin', 'hand_to_forehead', 'scratch_head']);
const ARM_CLASS: Record<string, EaseClass> = {
  wave: 'wave', raise_overhead: 'raise', fist_pump: 'raise', salute: 'raise',
  point_forward: 'point', point_side: 'point', point_back: 'point', arm_out_side: 'point', beckon: 'point',
  reach_forward: 'reach', shrug: 'gesture', clap: 'gesture',
};

/**
 * Class of a pose move from the previous beat's poses to this beat's (null = not a class we measured: generic easing).
 * Arms decide first (the dominant visible move); a bow (or the return from one) when the arms do not move.
 */
export function easeClassOf(prev: Partial<Record<BodyPart, string>>, next: Partial<Record<BodyPart, string>>): EaseClass | null {
  const arms = (['right_arm', 'left_arm'] as const).filter((p) => (prev[p] ?? 'rest') !== (next[p] ?? 'rest'));
  for (const p of arms) {
    const c = ARM_CLASS[next[p] ?? 'rest'];
    if (c) return c;
  }
  if (arms.some((p) => (next[p] ?? 'rest') === 'rest' && RAISED_ARM.has(prev[p] ?? 'rest'))) return 'lower';
  if (arms.length) return null;
  if ((next.spine ?? 'upright') === 'bow' && (prev.spine ?? 'upright') !== 'bow') return 'bow';
  if ((prev.spine ?? 'upright') === 'bow' && (next.spine ?? 'upright') !== 'bow') return 'bow_up';
  return null;
}

/** The key easing for a plain pose move: the measured one when asked for and known, else the generic one. */
export function moveEasing(mode: EaseMode | undefined, cls: EaseClass | null, generic: string): string {
  if (mode !== 'measured' || !cls) return generic;
  return MEASURED_EASING[cls] ?? generic;
}
