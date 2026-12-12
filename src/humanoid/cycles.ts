// Repeated pose-pair cycles within one beat (BeatDecision.alternate; docs/selfcorrect.md): dances and rhythmic
// moves alternate between two poses at a tempo (the Gangnam "horse-riding" gallop: crossed forearms held forward
// while the knees alternate, bouncing on every step). The library's per-pose oscillations (wave, nod, march) are
// single-joint sines; this is a whole-body A <-> B alternation with a knee bounce on each pass.
//
// System 0 (compile.ts) calls alternateFrames during the beat's hold; System 1 (direct/selfcorrect.ts) decides the
// poses, the count and the tempo. Pure and deterministic; browser-safe.
import { Quaternion } from 'three';
import { JOINTS, type AlternateSpec, type Euler, type JointName } from './types.js';
import { clampEuler, eulerToQuat, quatToEuler, type JointPose } from './skeleton.js';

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
  return { poses: { ...s.poses }, count, periodMs, ...(bounce ? { bounce } : {}) };
}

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
