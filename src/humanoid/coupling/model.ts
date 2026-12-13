// Joint-angle coupling model (docs/coupling.md): continuous, learned relationships between joint angles, mined from
// the motion library's mocap takes (scripts/coupling-mine.ts). Pure and browser-safe; used both to fit the model
// (Node) and to apply it at sample time (layer.ts).
//
// A degree of freedom (DOF) is one Euler component of one joint's local rotation ('spine.1' = spine yaw). Every model
// works on the DYNAMIC part of the signals: the angle minus its centred moving average over HP_MS. Held postures (the
// decisions) are never modelled or moved; only how a joint moves with its parents around its posture.
//
// (a) conditional model: per target DOF, ridge regression of its dynamic part on the dynamic parts of its predictor
//     DOFs at several time offsets (LAGS_MS; positive = the predictor earlier). Fitted separately for locomotion
//     frames ('gait') and the rest ('still'), with left/right mirrored copies of every take (symmetric by
//     construction). Confidence = the take-held-out R^2.
// (b) timing model: per kinematic edge, the time offset that best aligns the child's angular speed with the parent's
//     (cross-correlation peak, ms; > 0 = the child trails).
import type { Euler, JointName } from '../types.js';
import { JOINTS } from '../types.js';

export type Dof = `${JointName}.${0 | 1 | 2}`;
export const dofJoint = (d: Dof) => d.slice(0, d.indexOf('.')) as JointName;
export const dofAxis = (d: Dof) => Number(d.slice(d.indexOf('.') + 1)) as 0 | 1 | 2;

/** High-pass window (ms): the dynamic part = angle - centred moving average over this window. */
export const HP_MS = 1000;
/** Predictor time offsets (ms; positive = the predictor's value that long BEFORE the target). */
export const LAGS_MS = [-133, -67, 0, 67, 133];
/** Locomotion context: smoothed horizontal root speed above this (m/s). */
export const GAIT_SPEED = 0.25;

export type CouplingContext = 'gait' | 'still';
export const COUPLING_GROUPS = ['trunk', 'head', 'arms', 'forearms'] as const;
export type CouplingGroup = (typeof COUPLING_GROUPS)[number];

/** A target group: the DOFs it predicts and the DOFs it reads (application order = this list's order). */
export interface GroupDef { name: CouplingGroup; targets: Dof[]; predictors: Dof[] }
const side = (s: 'l' | 'r', o: 'l' | 'r') => (s === 'l' ? o : o === 'l' ? 'r' : 'l');
const armDefs = (s: 'l' | 'r'): Dof[] => [`${s}_shoulder.0`, `${s}_shoulder.1`, `${s}_shoulder.2`] as Dof[];
/**
 * Upper body only: the legs carry the planted feet (moving them would slide the feet) and the hips own the pelvis.
 * Targets are read top-down, so a group's predictors may include an earlier group's (already coupled) targets.
 */
export const GROUP_DEFS: GroupDef[] = [
  // counter-rotation: trunk yaw against the pelvis yaw (and the stride)
  { name: 'trunk', targets: ['spine.1', 'chest.1'], predictors: ['hips.1', 'l_hip.0', 'r_hip.0'] },
  // lateral bend with the pelvis roll and the arms' elevation
  { name: 'trunk', targets: ['spine.2', 'chest.2'], predictors: ['hips.2', 'hips.1', 'l_shoulder.2', 'r_shoulder.2'] },
  // trunk pitch with the pelvis tilt and the hips' flexion
  { name: 'trunk', targets: ['spine.0', 'chest.0'], predictors: ['hips.0', 'l_hip.0', 'r_hip.0', 'l_knee.0', 'r_knee.0'] },
  // head vs chest lag / stabilisation
  { name: 'head', targets: ['neck.0', 'head.0'], predictors: ['spine.0', 'chest.0'] },
  { name: 'head', targets: ['neck.1', 'head.1'], predictors: ['hips.1', 'spine.1', 'chest.1'] },
  { name: 'head', targets: ['neck.2', 'head.2'], predictors: ['spine.2', 'chest.2'] },
  // arm swing vs the contralateral hip; the shoulder vs the trunk's yaw
  ...(['l', 'r'] as const).map((s): GroupDef => ({ name: 'arms', targets: [`${s}_shoulder.0`, `${s}_shoulder.1`, `${s}_shoulder.2`] as Dof[], predictors: [`${s}_hip.0`, `${side(s, 'r')}_hip.0`, 'hips.1', 'spine.1', 'chest.1'] as Dof[] })),
  // elbow vs shoulder flexion (reaches), wrist vs elbow
  ...(['l', 'r'] as const).map((s): GroupDef => ({ name: 'forearms', targets: [`${s}_elbow.0`] as Dof[], predictors: armDefs(s) })),
  ...(['l', 'r'] as const).map((s): GroupDef => ({ name: 'forearms', targets: [`${s}_wrist.0`, `${s}_wrist.2`] as Dof[], predictors: [...armDefs(s), `${s}_elbow.0`] as Dof[] })),
];

export interface TargetFit {
  dof: Dof;
  /** coefficients, predictors x lags (predictor-major), on dynamic parts in degrees */
  coef: number[];
  /** take-held-out R^2 (5 folds by take), in-sample R^2, std of the target's dynamic part (deg) */
  r2cv: number;
  r2: number;
  std: number;
}
export interface GroupFit { name: CouplingGroup; context: CouplingContext; predictors: Dof[]; targets: TargetFit[] }
export interface EdgeTiming {
  parent: JointName; child: JointName; lagMs: number; corr: number; takes: number;
  /** movement onsets (bursts of local angular speed): child - nearest parent onset within 300 ms */
  onsetMedianMs?: number; onsetMeanMs?: number; onsetTrailFrac?: number; onsetPairs?: number;
}
export interface CouplingModel {
  version: 1;
  source: string;
  fps: number;
  hpMs: number;
  lagsMs: number[];
  gaitSpeed: number;
  groups: GroupFit[];
  timing: EdgeTiming[];
  /** summary statistics of the mined relationships (docs only) */
  summary?: Record<string, number>;
}

// ---------------- signals ----------------
export interface Frames { fps: number; joints: Record<JointName, Euler>[]; rootSpeed: number[] }

export const dofSeries = (f: Frames, d: Dof): number[] => { const j = dofJoint(d), a = dofAxis(d); return f.joints.map((x) => x[j][a]); };

/** Centred moving average (window w samples, edges shrink). */
export function movingAverage(xs: ArrayLike<number>, w: number): number[] {
  const n = xs.length, h = Math.max(0, Math.floor(w / 2));
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + xs[i];
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - h), b = Math.min(n, i + h + 1); out[i] = (pre[b] - pre[a]) / (b - a); }
  return out;
}
export const highPass = (xs: ArrayLike<number>, fps: number, ms = HP_MS) => { const m = movingAverage(xs, Math.round((ms / 1000) * fps)); return Array.from(xs, (x, i) => x - m[i]); };

/** Shift: out[i] = xs[i - k] (clamped at the ends). */
export function shifted(xs: number[], k: number): number[] { const n = xs.length; return xs.map((_, i) => xs[Math.min(n - 1, Math.max(0, i - k))]); }

/** Feature rows: per frame, every predictor's dynamic part at every lag. */
export function featureMatrix(hp: Record<string, number[]>, predictors: Dof[], lagsMs: number[], fps: number): number[][] {
  const cols: number[][] = [];
  for (const p of predictors) for (const L of lagsMs) cols.push(shifted(hp[p], Math.round((L / 1000) * fps)));
  const n = hp[predictors[0]].length;
  return Array.from({ length: n }, (_, i) => cols.map((c) => c[i]));
}

export const dot = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// ---------------- ridge regression ----------------
export interface Normal { xtx: Float64Array; xty: Float64Array; yy: number; n: number; p: number }
export const emptyNormal = (p: number): Normal => ({ xtx: new Float64Array(p * p), xty: new Float64Array(p), yy: 0, n: 0, p });
export function accumulate(nm: Normal, x: number[], y: number): void {
  const p = nm.p;
  for (let a = 0; a < p; a++) { const xa = x[a]; if (xa === 0) continue; nm.xty[a] += xa * y; for (let b = a; b < p; b++) nm.xtx[a * p + b] += xa * x[b]; }
  nm.yy += y * y; nm.n++;
}
export function addNormal(a: Normal, b: Normal): Normal {
  const o = emptyNormal(a.p);
  for (let i = 0; i < o.xtx.length; i++) o.xtx[i] = a.xtx[i] + b.xtx[i];
  for (let i = 0; i < o.p; i++) o.xty[i] = a.xty[i] + b.xty[i];
  o.yy = a.yy + b.yy; o.n = a.n + b.n;
  return o;
}
/** Solve (X'X + lambda * diag(X'X)) beta = X'y (Gaussian elimination, partial pivoting). */
export function ridge(nm: Normal, lambda = 0.05): number[] {
  const p = nm.p;
  const A = Array.from({ length: p }, (_, a) => Array.from({ length: p + 1 }, (_, b) => (b === p ? nm.xty[a] : nm.xtx[Math.min(a, b) * p + Math.max(a, b)])));
  // scale-free ridge: each feature penalised by its own energy (predictors differ 10x in spread)
  let md = 0;
  for (let a = 0; a < p; a++) md += A[a][a];
  md = md / p || 1;
  for (let a = 0; a < p; a++) A[a][a] += lambda * (A[a][a] || md * 1e-6);
  for (let c = 0; c < p; c++) {
    let piv = c;
    for (let r = c + 1; r < p; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    const d = A[c][c] || 1e-12;
    for (let r = 0; r < p; r++) { if (r === c) continue; const f = A[r][c] / d; if (f === 0) continue; for (let k = c; k <= p; k++) A[r][k] -= f * A[c][k]; }
  }
  return A.map((row, a) => row[p] / (A[a][a] || 1e-12));
}

// ---------------- context ----------------
/** Per frame: 1 = locomotion (smoothed horizontal root speed over GAIT_SPEED), 0 = still; a soft ramp in between. */
export function gaitWeight(rootSpeed: number[], fps: number, thr = GAIT_SPEED): number[] {
  const s = movingAverage(rootSpeed, Math.round(0.6 * fps));
  return s.map((v) => Math.min(1, Math.max(0, (v - 0.6 * thr) / (0.8 * thr))));
}

/** Horizontal root speed (m/s) per frame. */
export function rootSpeeds(roots: { x: number; z: number }[], fps: number): number[] {
  return roots.map((r, i) => { const a = roots[Math.max(0, i - 1)], b = roots[Math.min(roots.length - 1, i + 1)]; const dt = (Math.min(roots.length - 1, i + 1) - Math.max(0, i - 1)) / fps || 1; return Math.hypot(b.x - a.x, b.z - a.z) / dt; });
}

export function mirrorFrameJoints(j: Record<JointName, Euler>): Record<JointName, Euler> {
  const out = {} as Record<JointName, Euler>;
  for (const n of JOINTS) {
    const m = (n.startsWith('l_') ? 'r_' + n.slice(2) : n.startsWith('r_') ? 'l_' + n.slice(2) : n) as JointName;
    out[m] = [j[n][0], -j[n][1] + 0, -j[n][2] + 0];
  }
  return out;
}
