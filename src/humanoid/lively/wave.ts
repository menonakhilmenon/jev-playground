// Parametric wave (liveliness pass, System 0). The decision model picks the wave's height, elbow bend and driver
// (l__wave_height / l__wave_elbow / l__wave_style); this builds the arm's centre pose and the two extremes of the
// oscillation, and the per-cycle timing/amplitude jitter. Browser-safe, pure.
//
// Real waves (17 bye/wave mocap clips, docs/blandness-diagnosis.md 1c): elbow flex 12-134 deg depending on style, wrist
// -17..+39 cm relative to the head, the oscillation driven by the shoulder in 12 of 17 clips (40-79% of the angular
// speed), by the wrist in 2. The library wave is one pose (hand beside the head, elbow ~65 deg) with an elbow-only
// wiper; this spans the real range.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName, WaveDriver, WaveElbow, WaveHeight } from '../types.js';
import { eulerToQuat, quatToEuler } from '../skeleton.js';
import { leftArm, mirrorJoints } from '../poses.js';

/** Wrist height relative to the shoulder (m) per wave height (head joint is ~0.12 m above the shoulder). */
export const WAVE_HEIGHT_M: Record<WaveHeight, number> = { chest: -0.2, shoulder: 0.02, head: 0.2, overhead: 0.4 };
/** Elbow flex (deg) per elbow option. */
export const WAVE_ELBOW_DEG: Record<WaveElbow, number> = { open: 25, bent: 70, sharp: 115 };
/** Plane of the arm: degrees forward of straight out to the side (low waves come forward, high ones go out). */
const WAVE_PLANE_DEG: Record<WaveHeight, number> = { chest: 55, shoulder: 42, head: 30, overhead: 18 };
/** Oscillation half-amplitudes (deg) per driver. */
/**
 * Wave period (ms) per driver: the hand alone flaps fastest, the whole arm sweeps slowest (real waves: ~7 raised
 * cycles per clip, period CV ~0.07). The tempo's cycle factor still applies.
 */
export const WAVE_PERIOD_MS: Record<WaveDriver, number> = { wrist: 360, elbow: 440, shoulder: 560 };
export const WAVE_SWING: Record<WaveDriver, { arm: number; fore: number; wrist: number }> = {
  shoulder: { arm: 13, fore: 7, wrist: 6 },
  elbow: { arm: 3, fore: 24, wrist: 6 },
  wrist: { arm: 2, fore: 5, wrist: 28 },
};

const UPPER = 0.29, FORE = 0.255;
const D = Math.PI / 180;

/** Upper-arm and forearm directions (chest frame, LEFT arm) for a wrist height and elbow flex. */
export function waveDirections(height: WaveHeight, elbow: WaveElbow, jitter = 0): { upper: Vector3; fore: Vector3; elbowDeg: number } {
  const th = WAVE_ELBOW_DEG[elbow] * (1 + 0.12 * jitter);
  const h = WAVE_HEIGHT_M[height] + 0.03 * jitter;
  // phi = upper arm angle from straight down, in the arm plane; the forearm is at phi + th from down
  let best = 0, bd = Infinity;
  for (let p = 5; p <= 172; p += 0.5) {
    if (p + th > 205) break;
    const y = -UPPER * Math.cos(p * D) - FORE * Math.cos((p + th) * D);
    const d = Math.abs(y - h);
    if (d < bd) { bd = d; best = p; }
  }
  const psi = WAVE_PLANE_DEG[height] * D;
  const side = new Vector3(Math.cos(psi), 0, Math.sin(psi));
  const down = new Vector3(0, -1, 0);
  const dir = (a: number) => side.clone().multiplyScalar(Math.sin(a * D)).add(down.clone().multiplyScalar(Math.cos(a * D))).normalize();
  return { upper: dir(best), fore: dir(best + th), elbowDeg: th };
}

const toArr = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];

/** Rotate a chest-frame vector about an axis through the origin. */
function rot(v: Vector3, axis: Vector3, deg: number): Vector3 {
  return v.clone().applyQuaternion(new Quaternion().setFromAxisAngle(axis, deg * D));
}

export interface WavePoses {
  /** Centre pose (the beat's key pose) and the two extremes of the side-to-side swing, arm joints only. */
  centre: Partial<Record<JointName, Euler>>;
  plus: Partial<Record<JointName, Euler>>;
  minus: Partial<Record<JointName, Euler>>;
}

/** Centre / plus / minus arm poses for one side. */
export function wavePoses(side: 'l' | 'r', height: WaveHeight, elbow: WaveElbow, driver: WaveDriver, jitter = 0): WavePoses {
  const { upper, fore } = waveDirections(height, elbow, jitter);
  const sw = WAVE_SWING[driver];
  const Z = new Vector3(0, 0, 1);
  const wristBase: Euler = [-8, 0, 6];
  const make = (s: number) => {
    // the whole arm swings about the chest-forward axis through the shoulder; the forearm adds its own swing about
    // the forward axis through the elbow; the wrist flaps on its flexion axis
    const u = rot(upper, Z, s * sw.arm);
    const f = rot(rot(fore, Z, s * sw.arm), Z, s * sw.fore);
    return leftArm(toArr(u), toArr(f), [wristBase[0] + s * sw.wrist, 0, wristBase[2]], [0, 0, 1]);
  };
  const L = { centre: make(0), plus: make(1), minus: make(-1) };
  if (side === 'l') return L;
  return { centre: mirrorJoints(L.centre), plus: mirrorJoints(L.plus), minus: mirrorJoints(L.minus) };
}

const qa = new Quaternion(), qb = new Quaternion();
/** Arm joints at swing value s in [-1, 1] (0 = centre), slerping centre -> plus/minus. */
export function waveAt(p: WavePoses, s: number): Partial<Record<JointName, Euler>> {
  const out: Partial<Record<JointName, Euler>> = {};
  const to = s >= 0 ? p.plus : p.minus;
  const k = Math.min(1.25, Math.abs(s));
  for (const j of Object.keys(p.centre) as JointName[]) {
    eulerToQuat(p.centre[j]!, qa);
    eulerToQuat(to[j]!, qb);
    if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
    out[j] = quatToEuler(qa.clone().slerp(qb, k));
  }
  return out;
}

/** Per-cycle periods (ms) and amplitude factors: +-10% period and +-12% amplitude jitter, the last cycle decays. */
export function waveCycles(n: number, periodMs: number, rnd: () => number): { periods: number[]; amps: number[] } {
  const periods: number[] = [], amps: number[] = [];
  for (let k = 0; k < n; k++) {
    periods.push(Math.round(periodMs * (1 + 0.08 * (2 * rnd() - 1))));
    amps.push((1 + 0.07 * (2 * rnd() - 1)) * (k === n - 1 && n > 1 ? 0.8 : 1));
  }
  return { periods, amps };
}

/** Swing value at time t (ms since the hold start) for jittered cycles (0 at every cycle boundary), with phase lag. */
export function swingAt(t: number, c: { periods: number[]; amps: number[] }, lagMs = 0): number {
  let tt = t - lagMs;
  if (tt <= 0) return 0;
  for (let k = 0; k < c.periods.length; k++) {
    if (tt < c.periods[k]) return c.amps[k] * Math.sin((2 * Math.PI * tt) / c.periods[k]);
    tt -= c.periods[k];
  }
  return 0;
}
