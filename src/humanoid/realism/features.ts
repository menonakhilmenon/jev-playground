// Realism features: interpretable motion-texture statistics over a dense (~30 Hz) window of a JointTrace.
// Pure and deterministic (no I/O). Every feature is documented in FEATURES and in docs/realism.md.
//
// Conventions: positions are taken in the character's *body frame* (root x/z subtracted, root yaw removed, y kept
// absolute) so travel and turning do not count as limb motion. Speeds use central differences on the actual sample
// times. Features that cannot be measured in a window take a documented neutral value (never NaN).
import { JOINTS, type JointName, type JointSample, type Vec3 } from '../types.js';
import { nearestPoseDistance, poseDescriptor, type PosePool } from './posepool.js';

export type FeatureGroup = 'stillness' | 'speed' | 'envelope' | 'accel' | 'lockstep' | 'micro' | 'profile' | 'symmetry' | 'hips' | 'root' | 'pose' | 'duration';

export interface FeatureDef {
  name: string;
  group: FeatureGroup;
  desc: string;
  /** Scales with window length (excluded in the "no duration-like features" ablation). */
  durationLike?: boolean;
  /** Not used by the default model (bookkeeping only). */
  excluded?: boolean;
}

export const GROUP_JOINTS = {
  wrists: ['l_wrist', 'r_wrist'],
  elbows: ['l_elbow', 'r_elbow'],
  head: ['head'],
  hips: ['hips'],
  ankles: ['l_ankle', 'r_ankle'],
} as const satisfies Record<string, readonly JointName[]>;
export type JointGroup = keyof typeof GROUP_JOINTS;
const GROUP_NAMES = Object.keys(GROUP_JOINTS) as JointGroup[];

/** Joints analysed for per-joint movement segments (onsets, peaks, velocity profiles). */
export const LOCK_JOINTS: JointName[] = ['head', 'chest', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist', 'l_knee', 'l_ankle', 'r_knee', 'r_ankle'];
/** One joint per kinematic chain, for envelope correlation. */
const REP_JOINTS: JointName[] = ['head', 'l_wrist', 'r_wrist', 'hips', 'l_ankle', 'r_ankle'];

const speedDefs: FeatureDef[] = GROUP_NAMES.flatMap((g) =>
  ([10, 50, 90] as const).map((p) => ({ name: `${g}_speed_p${p}`, group: 'speed' as const, desc: `${p}th percentile body-frame speed of the ${g} (m/s)` })),
);

export const FEATURES: FeatureDef[] = [
  { name: 'still_frac_05', group: 'stillness', desc: 'fraction of frames where every joint moves < 0.05 m/s (whole body frozen)' },
  { name: 'still_frac_10', group: 'stillness', desc: 'fraction of frames where every joint moves < 0.10 m/s' },
  { name: 'still_frac_20', group: 'stillness', desc: 'fraction of frames where every joint moves < 0.20 m/s' },
  { name: 'longest_still_s', group: 'stillness', desc: 'longest run (s) with every joint < 0.10 m/s', durationLike: true },
  { name: 'longest_group_freeze_s', group: 'stillness', desc: 'longest run (s) in which one joint group (wrists/elbows/head/hips/ankles) stays < 0.05 m/s', durationLike: true },
  ...speedDefs,
  { name: 'env_cv', group: 'envelope', desc: 'coefficient of variation of the whole-body speed envelope (mean joint speed per frame)' },
  { name: 'env_peaks_per_s', group: 'envelope', desc: 'prominent peaks of the whole-body speed envelope per second' },
  { name: 'acc_p50', group: 'accel', desc: 'median tangential acceleration |d speed/dt| over all joints (m/s^2)' },
  { name: 'acc_p95', group: 'accel', desc: '95th percentile tangential acceleration over all joints (m/s^2)' },
  { name: 'jerk_p95', group: 'accel', desc: '95th percentile jerk magnitude over all joints (m/s^3)' },
  { name: 'acc_kurtosis', group: 'accel', desc: 'kurtosis of the envelope acceleration (spiky = velocity jumps at keys)' },
  { name: 'const_vel_frac', group: 'accel', desc: 'fraction of moving frames (envelope > 0.15 m/s) at near-constant speed (|dE/dt|/E < 1/s): linear interpolation' },
  { name: 'peak_sync_frac', group: 'lockstep', desc: 'fraction of joint movements whose speed peak AND onset coincide (within 1 frame) with >= 3 other joints' },
  { name: 'onset_sync_max', group: 'lockstep', desc: 'largest number of joints starting a movement within the same 40 ms' },
  { name: 'onset_spread_ms', group: 'lockstep', desc: 'median spread (std, ms) of onset times within groups of joints moving together (-1 = none)' },
  { name: 'env_corr', group: 'lockstep', desc: 'mean pairwise correlation of speed curves of moving chain-end joints (head, wrists, hips, ankles)' },
  { name: 'hold_rms_mm', group: 'micro', desc: 'RMS (mm) of joint motion around a 0.5 s moving average, in the quietest 25% of frames (idle micro-motion)' },
  { name: 'env_p10', group: 'micro', desc: '10th percentile of the whole-body speed envelope (m/s): does the body ever stop completely' },
  { name: 'seg_peak_mean', group: 'profile', desc: 'median peak/mean speed ratio of single-joint movements (bell ~1.6-2, linear/trapezoid ~1.0-1.3; -1 = none)' },
  { name: 'seg_plateau', group: 'profile', desc: 'median fraction of a movement spent above 85% of its peak speed (flat-top = linear)' },
  { name: 'snap_start_frac', group: 'profile', desc: 'fraction of movements that jump from rest to > 80% peak speed within 2 frames (linear snaps)' },
  { name: 'snap_stop_frac', group: 'profile', desc: 'fraction of movements that stop from > 80% peak to < 20% within 2 frames (dead stops)' },
  { name: 'moves_per_s', group: 'profile', desc: 'single-joint movements per joint per second' },
  { name: 'lr_wrist_asym', group: 'symmetry', desc: '|p90 left - p90 right| / sum for wrist speed' },
  { name: 'lr_ankle_asym', group: 'symmetry', desc: '|p90 left - p90 right| / sum for ankle speed' },
  { name: 'lr_wrist_corr', group: 'symmetry', desc: 'correlation of left/right wrist speed curves when both move (0 otherwise); 1 = mirrored lockstep' },
  { name: 'hips_bob_cm', group: 'hips', desc: 'std (cm) of hips height after removing a linear trend' },
  { name: 'hips_vy_p90', group: 'hips', desc: '90th percentile vertical hips speed (m/s)' },
  { name: 'weight_shift_cm', group: 'hips', desc: 'std (cm) of the hips position relative to the midpoint of the ankles (weight shifting)' },
  { name: 'root_speed', group: 'root', desc: 'horizontal root path length per second (m/s)' },
  { name: 'yaw_rate', group: 'root', desc: 'total |yaw change| per second (deg/s)' },
  { name: 'pose_dist_med', group: 'pose', desc: 'median angle (deg) from each pose (5 Hz) to the nearest real mocap pose (leave-one-clip-out for real data)' },
  { name: 'pose_dist_p90', group: 'pose', desc: '90th percentile of the nearest-real-pose angle (deg)' },
  { name: 'window_s', group: 'duration', desc: 'window length (s); bookkeeping, not a model input', durationLike: true, excluded: true },
];
export const FEATURE_NAMES = FEATURES.map((f) => f.name);
export const MODEL_FEATURES = FEATURES.filter((f) => !f.excluded).map((f) => f.name);
export const FEATURE_INDEX = new Map(FEATURES.map((f) => [f.name, f]));

/** Where/what in the window a feature's value comes from (absolute clip ms). Used for explanations. */
export interface FeatureEvidence { joints?: string[]; t0?: number; t1?: number; value?: number; count?: number }

export interface WindowFeatures {
  values: Record<string, number>;
  evidence: Record<string, FeatureEvidence>;
  t0: number;
  t1: number;
}

export interface FeatureOptions {
  pool?: PosePool;
  /** Source clip id whose frames are excluded from the pose pool (leave-one-clip-out for real data). */
  excludeSource?: string;
  /**
   * What `yaw_rate` measures: 'root' (default, v1 and realism v2.0) = the root transform's |yaw change| per second;
   * 'facing' = the body's facing as mocap retargeting defines the root (mocap/retarget.ts: the pelvis + shoulder
   * left-right axes, unwrapped). On real takes the two agree (median ratio 1.01); on generated clips the root can stay
   * square while the pelvis and chest turn, so 'root' rewards where the engine puts the turn, not the turn.
   */
  yaw?: 'root' | 'facing';
}

/** Facing yaw (deg) per sample from the pelvis + shoulder left-right axes, as mocap/retarget.ts sets a take's root. */
export function facingYaws(samples: JointSample[]): number[] {
  return samples.map((s) => {
    const w = s.world;
    const hx = w.l_hip[0] - w.r_hip[0], hz = w.l_hip[2] - w.r_hip[2];
    const sx = w.l_shoulder[0] - w.r_shoulder[0], sz = w.l_shoulder[2] - w.r_shoulder[2];
    const hn = Math.hypot(hx, hz) || 1, sn = Math.hypot(sx, sz) || 1;
    return (Math.atan2(-(hz / hn + sz / sn), hx / hn + sx / sn) * 180) / Math.PI;
  });
}

/** Total |yaw change| (deg) along a yaw series, each step wrapped to (-180, 180]. */
export function yawTravel(yaws: number[]): number {
  let s = 0;
  for (let i = 1; i < yaws.length; i++) { const d = ((((yaws[i] - yaws[i - 1]) % 360) + 540) % 360) - 180; s += Math.abs(d); }
  return s;
}

// ---------------- helpers ----------------
const qsorted = (s: number[], p: number) => (s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))] : 0);
function pct(xs: number[], p: number): number {
  return qsorted([...xs].sort((a, b) => a - b), p);
}
const meanOf = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
function stdOf(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / xs.length);
}
export function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  const ma = meanOf(a), mb = meanOf(b);
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    sab += x * y; saa += x * x; sbb += y * y;
  }
  return saa > 1e-12 && sbb > 1e-12 ? sab / Math.sqrt(saa * sbb) : 0;
}
const r4 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : 0);

/** Longest run of indices where pred holds: [start, end] inclusive, or null. */
function longestRun(n: number, pred: (i: number) => boolean): [number, number] | null {
  let best: [number, number] | null = null;
  let s = -1;
  for (let i = 0; i <= n; i++) {
    if (i < n && pred(i)) { if (s < 0) s = i; }
    else if (s >= 0) {
      if (!best || i - 1 - s > best[1] - best[0]) best = [s, i - 1];
      s = -1;
    }
  }
  return best;
}

export interface Move { joint: JointName; on: number; peak: number; off: number; peakV: number }

/** Single-joint movements: speed peaks > 0.25 m/s, bounded by the frames where speed falls below 20% of the peak or turns up again. */
export function jointMoves(joint: JointName, v: number[]): Move[] {
  const n = v.length;
  const peaks: number[] = [];
  for (let i = 1; i < n - 1; i++) if (v[i] > 0.25 && v[i] >= v[i - 1] && v[i] > v[i + 1]) peaks.push(i);
  peaks.sort((a, b) => v[b] - v[a]);
  const moves: Move[] = [];
  for (const p of peaks) {
    if (moves.some((m) => p >= m.on && p <= m.off)) continue;
    const pv = v[p];
    let on = p;
    while (on > 0 && v[on - 1] < v[on] && v[on] > 0.2 * pv) on--;
    let off = p;
    while (off < n - 1 && v[off + 1] < v[off] && v[off] > 0.2 * pv) off++;
    if (off - on < 3) continue;
    if (moves.some((m) => !(off < m.on || on > m.off))) continue;
    moves.push({ joint, on, peak: p, off, peakV: pv });
  }
  return moves.sort((a, b) => a.on - b.on);
}

// ---------------- main ----------------

/** Body-frame positions: root x/z removed, yaw removed, y absolute. */
export function bodyFrame(s: JointSample, j: JointName): Vec3 {
  const w = s.world[j];
  const r = (-s.root.yaw * Math.PI) / 180;
  const c = Math.cos(r), sn = Math.sin(r);
  const dx = w[0] - s.root.x, dz = w[2] - s.root.z;
  return [c * dx + sn * dz, w[1], -sn * dx + c * dz];
}

export interface Kinematics {
  t: number[]; // seconds
  pos: Record<JointName, Vec3[]>;
  spd: Record<JointName, number[]>;
  env: number[];
}

export function kinematics(samples: JointSample[]): Kinematics {
  const n = samples.length;
  const t = samples.map((s) => s.t / 1000);
  const pos = {} as Record<JointName, Vec3[]>;
  const spd = {} as Record<JointName, number[]>;
  for (const j of JOINTS) {
    const P = samples.map((s) => bodyFrame(s, j));
    pos[j] = P;
    const v: number[] = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const dt = t[b] - t[a];
      v[i] = dt > 0 ? Math.hypot(P[b][0] - P[a][0], P[b][1] - P[a][1], P[b][2] - P[a][2]) / dt : 0;
    }
    spd[j] = v;
  }
  const env = t.map((_, i) => meanOf(JOINTS.map((j) => spd[j][i])));
  return { t, pos, spd, env };
}

/** Compute all features for one window of samples (>= 6 samples, ~30 Hz). */
export function computeFeatures(samples: JointSample[], opts: FeatureOptions = {}): WindowFeatures {
  if (samples.length < 6) throw new Error(`computeFeatures: need >= 6 samples, got ${samples.length}`);
  const K = kinematics(samples);
  const { t, pos, spd, env } = K;
  const n = t.length;
  const T = Math.max(1e-3, t[n - 1] - t[0]);
  const dtMed = pct(t.slice(1).map((x, i) => x - t[i]), 0.5) || 1 / 30;
  const ms = (i: number) => samples[Math.max(0, Math.min(n - 1, i))].t;
  const V: Record<string, number> = {};
  const E: Record<string, FeatureEvidence> = {};

  // --- stillness ---
  const maxSpd = t.map((_, i) => Math.max(...JOINTS.map((j) => spd[j][i])));
  for (const [name, thr] of [['still_frac_05', 0.05], ['still_frac_10', 0.1], ['still_frac_20', 0.2]] as const) {
    V[name] = maxSpd.filter((x) => x < thr).length / n;
  }
  const lr = longestRun(n, (i) => maxSpd[i] < 0.1);
  V.longest_still_s = lr ? (lr[1] - lr[0] + 1) * dtMed : 0;
  if (lr) E.longest_still_s = E.still_frac_10 = E.still_frac_05 = E.still_frac_20 = { t0: ms(lr[0]), t1: ms(lr[1]), joints: ['all joints'] };
  let bestFreeze = { s: 0, g: '' as string, run: null as [number, number] | null };
  for (const g of GROUP_NAMES) {
    const js = GROUP_JOINTS[g] as readonly JointName[];
    const run = longestRun(n, (i) => js.every((j) => spd[j][i] < 0.05));
    const s = run ? (run[1] - run[0] + 1) * dtMed : 0;
    if (run) E[`${g}_speed_p10`] = { joints: [g], t0: ms(run[0]), t1: ms(run[1]), value: Math.round(s * 1000) };
    if (s > bestFreeze.s) bestFreeze = { s, g, run };
  }
  V.longest_group_freeze_s = bestFreeze.s;
  if (bestFreeze.run) E.longest_group_freeze_s = { joints: [bestFreeze.g], t0: ms(bestFreeze.run[0]), t1: ms(bestFreeze.run[1]) };

  // --- speeds ---
  for (const g of GROUP_NAMES) {
    const js = GROUP_JOINTS[g] as readonly JointName[];
    const all = js.flatMap((j) => spd[j]).sort((a, b) => a - b);
    for (const p of [10, 50, 90]) {
      V[`${g}_speed_p${p}`] = qsorted(all, p / 100);
      E[`${g}_speed_p${p}`] ??= { joints: [g] };
    }
  }

  // --- envelope ---
  const envMean = meanOf(env);
  V.env_cv = envMean > 1e-6 ? stdOf(env) / envMean : 0;
  let peaks = 0;
  const prom = Math.max(0.05, 0.2 * Math.max(...env));
  for (let i = 1; i < n - 1; i++) {
    if (env[i] >= env[i - 1] && env[i] > env[i + 1]) {
      let lo = env[i], hi = env[i];
      for (let k = i - 1; k >= 0 && env[k] <= env[i]; k--) lo = Math.min(lo, env[k]);
      for (let k = i + 1; k < n && env[k] <= env[i]; k++) hi = Math.min(hi, env[k]);
      if (env[i] - Math.max(lo, hi) > prom || env[i] - Math.min(lo, hi) > prom) peaks++;
    }
  }
  V.env_peaks_per_s = peaks / T;

  // --- acceleration / jerk ---
  const tang: number[] = [];
  const jerk: number[] = [];
  for (const j of JOINTS) {
    const v = spd[j];
    const P = pos[j];
    for (let i = 1; i < n - 1; i++) {
      const dt = t[i + 1] - t[i - 1];
      if (dt > 0) tang.push(Math.abs(v[i + 1] - v[i - 1]) / dt);
    }
    // vector acceleration then jerk (finite differences)
    const acc: Vec3[] = [];
    for (let i = 1; i < n - 1; i++) {
      const d1 = t[i] - t[i - 1], d2 = t[i + 1] - t[i];
      if (d1 <= 0 || d2 <= 0) { acc.push([0, 0, 0]); continue; }
      const a: Vec3 = [0, 0, 0];
      for (let k = 0; k < 3; k++) a[k] = ((P[i + 1][k] - P[i][k]) / d2 - (P[i][k] - P[i - 1][k]) / d1) / ((d1 + d2) / 2);
      acc.push(a);
    }
    for (let i = 1; i < acc.length; i++) {
      const dt = t[i + 1] - t[i];
      if (dt > 0) jerk.push(Math.hypot(acc[i][0] - acc[i - 1][0], acc[i][1] - acc[i - 1][1], acc[i][2] - acc[i - 1][2]) / dt);
    }
  }
  tang.sort((a, b) => a - b);
  V.acc_p50 = qsorted(tang, 0.5);
  V.acc_p95 = qsorted(tang, 0.95);
  V.jerk_p95 = pct(jerk, 0.95);
  const dE: number[] = [];
  let moving = 0, constVel = 0;
  for (let i = 1; i < n - 1; i++) {
    const dt = t[i + 1] - t[i - 1];
    if (dt <= 0) continue;
    const d = (env[i + 1] - env[i - 1]) / dt;
    dE.push(d);
    if (env[i] > 0.15) { moving++; if (Math.abs(d) / env[i] < 1) constVel++; }
  }
  const mE = meanOf(dE), sE = stdOf(dE);
  V.acc_kurtosis = sE > 1e-9 ? meanOf(dE.map((x) => ((x - mE) / sE) ** 4)) : 0;
  V.const_vel_frac = moving ? constVel / moving : 0;

  // --- per-joint movements: lockstep + velocity profiles ---
  const moves = LOCK_JOINTS.flatMap((j) => jointMoves(j, spd[j]));
  const tol = Math.max(1, Math.round(0.034 / dtMed)); // ~1 frame at 30 Hz
  let synced = 0;
  for (const m of moves) {
    const others = new Set(moves.filter((o) => o.joint !== m.joint && Math.abs(o.peak - m.peak) <= tol && Math.abs(o.on - m.on) <= tol).map((o) => o.joint));
    if (others.size >= 3) synced++;
  }
  V.peak_sync_frac = moves.length ? synced / moves.length : 0;
  let bestOn = { count: 0, at: 0, joints: [] as string[] };
  const win = Math.max(1, Math.round(0.04 / dtMed));
  for (const m of moves) {
    const js = new Set(moves.filter((o) => o.on >= m.on && o.on <= m.on + win).map((o) => o.joint));
    if (js.size > bestOn.count) bestOn = { count: js.size, at: m.on, joints: [...js] };
  }
  V.onset_sync_max = bestOn.count;
  if (bestOn.count) E.onset_sync_max = E.peak_sync_frac = { t0: ms(bestOn.at), joints: bestOn.joints, count: bestOn.count };
  const spreads: number[] = [];
  const used = new Set<Move>();
  for (const m of [...moves].sort((a, b) => b.peakV - a.peakV)) {
    if (used.has(m)) continue;
    const cl = moves.filter((o) => !used.has(o) && Math.abs(o.peak - m.peak) * dtMed <= 0.2);
    const byJoint = new Map<string, Move>();
    for (const o of cl) if (!byJoint.has(o.joint)) byJoint.set(o.joint, o);
    if (byJoint.size >= 3) {
      spreads.push(stdOf([...byJoint.values()].map((o) => samples[o.on].t)));
      for (const o of byJoint.values()) used.add(o);
    } else used.add(m);
  }
  V.onset_spread_ms = spreads.length ? pct(spreads, 0.5) : -1;
  const movingReps = REP_JOINTS.filter((j) => pct(spd[j], 0.9) > 0.15);
  const corrs: number[] = [];
  for (let a = 0; a < movingReps.length; a++) for (let b = a + 1; b < movingReps.length; b++) corrs.push(pearson(spd[movingReps[a]], spd[movingReps[b]]));
  V.env_corr = corrs.length ? meanOf(corrs) : 0;
  if (corrs.length) E.env_corr = { joints: movingReps };

  const ratios: number[] = [], plateaus: number[] = [];
  let snapStart = 0, snapStop = 0;
  let snapEv: FeatureEvidence | undefined, stopEv: FeatureEvidence | undefined;
  let worstRatio: { r: number; m: Move } | undefined;
  for (const m of moves) {
    const seg = spd[m.joint].slice(m.on, m.off + 1);
    const r = m.peakV / Math.max(1e-6, meanOf(seg));
    ratios.push(r);
    plateaus.push(seg.filter((x) => x > 0.85 * m.peakV).length / seg.length);
    if (!worstRatio || r < worstRatio.r) worstRatio = { r, m };
    const v = spd[m.joint];
    const startLow = v[m.on] < 0.3 * m.peakV;
    const hit = v.findIndex((x, i) => i >= m.on && x >= 0.8 * m.peakV);
    if (startLow && hit >= 0 && hit - m.on <= 2) { snapStart++; snapEv ??= { joints: [m.joint], t0: ms(m.on), t1: ms(hit) }; }
    let lastHigh = -1;
    for (let i = m.off; i >= m.on; i--) if (v[i] >= 0.8 * m.peakV) { lastHigh = i; break; }
    if (lastHigh >= 0 && v[m.off] < 0.2 * m.peakV && m.off - lastHigh <= 2) { snapStop++; stopEv ??= { joints: [m.joint], t0: ms(lastHigh), t1: ms(m.off) }; }
  }
  V.seg_peak_mean = ratios.length ? pct(ratios, 0.5) : -1;
  V.seg_plateau = plateaus.length ? pct(plateaus, 0.5) : -1;
  if (worstRatio) E.seg_peak_mean = E.seg_plateau = { joints: [worstRatio.m.joint], t0: ms(worstRatio.m.on), t1: ms(worstRatio.m.off), value: worstRatio.r };
  V.snap_start_frac = moves.length ? snapStart / moves.length : 0;
  V.snap_stop_frac = moves.length ? snapStop / moves.length : 0;
  if (snapEv) E.snap_start_frac = { ...snapEv, count: snapStart };
  if (stopEv) E.snap_stop_frac = { ...stopEv, count: snapStop };
  V.moves_per_s = moves.length / LOCK_JOINTS.length / T;

  // --- micro-motion ---
  const half = Math.max(1, Math.round(0.25 / dtMed));
  const resid: number[] = new Array(n).fill(0);
  for (const j of JOINTS) {
    const P = pos[j];
    // prefix sums for a centered moving average
    const cs: Vec3[] = [[0, 0, 0]];
    for (let i = 0; i < n; i++) cs.push([cs[i][0] + P[i][0], cs[i][1] + P[i][1], cs[i][2] + P[i][2]]);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - half), b = Math.min(n - 1, i + half);
      const c = b - a + 1;
      const m: Vec3 = [(cs[b + 1][0] - cs[a][0]) / c, (cs[b + 1][1] - cs[a][1]) / c, (cs[b + 1][2] - cs[a][2]) / c];
      resid[i] += (P[i][0] - m[0]) ** 2 + (P[i][1] - m[1]) ** 2 + (P[i][2] - m[2]) ** 2;
    }
  }
  const quietThr = pct(env, 0.25);
  const quiet = resid.filter((_, i) => env[i] <= quietThr).map((x) => x / JOINTS.length);
  V.hold_rms_mm = Math.sqrt(meanOf(quiet)) * 1000;
  V.env_p10 = pct(env, 0.1);
  {
    const qi = env.map((e, i) => [e, i] as const).sort((a, b) => a[0] - b[0]).slice(0, Math.max(1, Math.round(n * 0.25))).map((x) => x[1]).sort((a, b) => a - b);
    E.hold_rms_mm = E.env_p10 = { t0: ms(qi[0]), t1: ms(qi[qi.length - 1]), joints: ['all joints'] };
  }

  // --- symmetry ---
  const asym = (l: JointName, r: JointName) => {
    const a = pct(spd[l], 0.9), b = pct(spd[r], 0.9);
    return Math.abs(a - b) / (a + b + 0.05);
  };
  V.lr_wrist_asym = asym('l_wrist', 'r_wrist');
  V.lr_ankle_asym = asym('l_ankle', 'r_ankle');
  V.lr_wrist_corr = pct(spd.l_wrist, 0.9) > 0.15 && pct(spd.r_wrist, 0.9) > 0.15 ? pearson(spd.l_wrist, spd.r_wrist) : 0;
  E.lr_wrist_corr = E.lr_wrist_asym = { joints: ['l_wrist', 'r_wrist'] };

  // --- hips ---
  const hy = samples.map((s) => s.world.hips[1]);
  const tm = meanOf(t), ym = meanOf(hy);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (t[i] - tm) * (hy[i] - ym); den += (t[i] - tm) ** 2; }
  const slope = den > 0 ? num / den : 0;
  V.hips_bob_cm = stdOf(hy.map((y, i) => y - slope * (t[i] - tm))) * 100;
  const vy: number[] = [];
  for (let i = 1; i < n; i++) { const dt = t[i] - t[i - 1]; if (dt > 0) vy.push(Math.abs(hy[i] - hy[i - 1]) / dt); }
  V.hips_vy_p90 = pct(vy, 0.9);
  const shx: number[] = [], shz: number[] = [];
  for (let i = 0; i < n; i++) {
    shx.push(pos.hips[i][0] - (pos.l_ankle[i][0] + pos.r_ankle[i][0]) / 2);
    shz.push(pos.hips[i][2] - (pos.l_ankle[i][2] + pos.r_ankle[i][2]) / 2);
  }
  V.weight_shift_cm = Math.sqrt(stdOf(shx) ** 2 + stdOf(shz) ** 2) * 100;
  E.weight_shift_cm = E.hips_bob_cm = { joints: ['hips'] };

  // --- root ---
  let travel = 0, yaw = 0;
  for (let i = 1; i < n; i++) {
    travel += Math.hypot(samples[i].root.x - samples[i - 1].root.x, samples[i].root.z - samples[i - 1].root.z);
    yaw += Math.abs(samples[i].root.yaw - samples[i - 1].root.yaw);
  }
  if (opts.yaw === 'facing') yaw = yawTravel(facingYaws(samples));
  V.root_speed = travel / T;
  V.yaw_rate = yaw / T;

  // --- pose distance ---
  if (opts.pool) {
    const step = Math.max(1, Math.round(0.2 / dtMed));
    const ds: number[] = [];
    let worst = { d: -1, i: 0 };
    for (let i = 0; i < n; i += step) {
      const d = nearestPoseDistance(opts.pool, poseDescriptor(samples[i]), opts.excludeSource);
      ds.push(d);
      if (d > worst.d) worst = { d, i };
    }
    V.pose_dist_med = pct(ds, 0.5);
    V.pose_dist_p90 = pct(ds, 0.9);
    E.pose_dist_p90 = E.pose_dist_med = { t0: ms(worst.i), value: worst.d };
  } else {
    V.pose_dist_med = 0;
    V.pose_dist_p90 = 0;
  }

  V.window_s = T;
  const values: Record<string, number> = {};
  for (const f of FEATURE_NAMES) values[f] = r4(V[f] ?? 0);
  return { values, evidence: E, t0: samples[0].t, t1: samples[n - 1].t };
}

/** Samples of `trace` with t in [t0, t1] (ms). */
export function sliceSamples(samples: JointSample[], t0: number, t1: number): JointSample[] {
  return samples.filter((s) => s.t >= t0 - 1e-6 && s.t <= t1 + 1e-6);
}

/** Window placements over a clip of durationMs: overlapping windows of lengths from `lengths`, stride strideMs. */
export function windowSpans(durationMs: number, lengthMs: number, strideMs: number, minMs = 1200): Array<[number, number]> {
  if (durationMs < minMs) return [];
  if (durationMs <= lengthMs) return [[0, durationMs]];
  const out: Array<[number, number]> = [];
  for (let s = 0; s + lengthMs <= durationMs + 1e-6; s += strideMs) out.push([s, s + lengthMs]);
  const last = out[out.length - 1];
  if (last && durationMs - last[1] > strideMs / 2) out.push([durationMs - lengthMs, durationMs]);
  return out;
}
