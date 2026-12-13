// Joint-angle coupling layer (docs/coupling.md): applies the mocap-learned conditional model (model.ts) to a compiled
// clip at sample time. Pre-computed once per clip on a 30 fps grid (cached per clip object), so sampleClip(t) stays a
// pure function of t. Pure, browser-safe.
//
// Per target DOF (upper body; application order trunk -> head -> arms -> forearms, each reading the already coupled
// trunk), on the dynamic part of the signals (angle - centred 1 s moving average; held postures never move):
//   pred_m = the mocap model's prediction from the clip's own parent DOFs (gait / still blended by root speed)
//   recouple: delta = w * (pred_m - pred_c), pred_c = the clip's own regression of the DOF on the same features
//   w = gain(group) * confidence(take-held-out R^2) * free(t)
// free(t) = 0 where the DOF is pinned: the beat's (effective) pose sets it (> PIN_DEG from rest) or a pose cycle
// drives it, inside dance runs and real-motion windows, and on arms that follow a cycle's path; ramps over GATE_MS.
import { JOINTS, type Euler, type JointName, type RootTransform } from '../types.js';
import { COUPLING_GROUPS, GROUP_DEFS, dofAxis, dofJoint, featureMatrix, gaitWeight, highPass, movingAverage, ridge, accumulate, emptyNormal, dot, rootSpeeds, type CouplingGroup, type CouplingModel, type Dof } from './model.js';
import type { CouplingMode } from './params.js';
import { LEARNED_COUPLING } from './learned.js';

/** A DOF counts as set by a pose when it is this far (deg) from the rest pose. */
export const PIN_DEG = 3;
/** Ramp (ms) at the edges of pinned / gated windows. */
export const GATE_MS = 150;
/** Confidence: R^2 (take-held-out) mapped to 0..1, saturating at R2_FULL; targets under R2_MIN are not applied. */
export const R2_MIN = 0.05;
export const R2_FULL = 0.25;
/** Largest change the layer makes on one DOF (deg). */
export const MAX_DELTA = 10;
const GRID_FPS = 30;

/** What compile stores on the clip (absent = no layer). */
export interface CouplingSpec {
  gains: Record<CouplingGroup, number>;
  mode: CouplingMode;
  /** DOFs the decision pinned, per beat index ('*' = the whole clip, e.g. timeline clips) */
  pinned: Record<string, Dof[]>;
  /** windows [t0, t1] ms where the layer is off for every DOF (dance runs, whole-body real motion) */
  gates: [number, number][];
  /** windows where only some joints are off: partial real-motion segments, arms on a cycle path */
  jointGates?: { joints: JointName[]; t0: number; t1: number }[];
}

let modelOverride: CouplingModel | undefined;
/** Replace the learned model (held-out A/B runs, tests); undefined = the committed one. */
export function setCouplingModel(m: CouplingModel | undefined): void { modelOverride = m; tableCache = new WeakMap(); }
export const couplingModel = (): CouplingModel => modelOverride ?? LEARNED_COUPLING;

export interface CouplingTable { dt: number; n: number; dofs: Dof[]; delta: Float32Array; stats: { maxAbs: number; rms: number } }
interface Sampled { joints: Record<JointName, Euler>; root: RootTransform; beatIndex: number }

let tableCache = new WeakMap<object, { keys: unknown; n: number; dur: number; spec: CouplingSpec; table: CouplingTable }>();

export function couplingTable(clip: { keys: unknown[]; durationMs: number; coupling?: CouplingSpec }, baseAt: (t: number) => Sampled): CouplingTable | undefined {
  const spec = clip.coupling;
  if (!spec) return undefined;
  const c = tableCache.get(clip);
  if (c && c.keys === clip.keys && c.n === clip.keys.length && c.dur === clip.durationMs && c.spec === spec) return c.table;
  const table = buildCouplingTable(spec, clip.durationMs, baseAt, couplingModel());
  tableCache.set(clip, { keys: clip.keys, n: clip.keys.length, dur: clip.durationMs, spec, table });
  return table;
}

const confOf = (r2: number) => (r2 < R2_MIN ? 0 : Math.min(1, (r2 - R2_MIN) / (R2_FULL - R2_MIN)));

/** Free mask 0..1 per frame for one DOF (pinned / gated frames 0, ramped). */
function freeMask(spec: CouplingSpec, dof: Dof, frames: Sampled[], times: number[]): number[] {
  const j = dofJoint(dof);
  const pinnedBy = new Map<string, boolean>();
  const isPinned = (b: number) => {
    const k = String(b);
    if (!pinnedBy.has(k)) pinnedBy.set(k, !!spec.pinned['*']?.includes(dof) || !!spec.pinned[k]?.includes(dof));
    return pinnedBy.get(k)!;
  };
  const raw = frames.map((f, i) => {
    const t = times[i];
    if (isPinned(f.beatIndex)) return 0;
    for (const [a, b] of spec.gates) if (t >= a - GATE_MS && t <= b + GATE_MS) return 0;
    for (const g of spec.jointGates ?? []) if (g.joints.includes(j) && t >= g.t0 - GATE_MS && t <= g.t1 + GATE_MS) return 0;
    return 1;
  });
  // erode by GATE_MS (a free frame next to a pinned one becomes 0), then ramp: 0 everywhere inside pinned windows
  const h = Math.round((GATE_MS / 1000) * GRID_FPS);
  const eroded = raw.map((_, i) => { for (let k = Math.max(0, i - h); k <= Math.min(raw.length - 1, i + h); k++) if (raw[k] === 0) return 0; return 1; });
  return movingAverage(eroded, 2 * h + 1).map((x, i) => (eroded[i] === 0 && raw[i] === 0 ? 0 : x));
}

export function buildCouplingTable(spec: CouplingSpec, durationMs: number, baseAt: (t: number) => Sampled, model: CouplingModel): CouplingTable {
  const dt = 1000 / GRID_FPS;
  const n = Math.max(2, Math.floor(durationMs / dt) + 1);
  const times = Array.from({ length: n }, (_, k) => Math.min(durationMs, k * dt));
  const frames = times.map((t) => baseAt(t));
  const raw: Record<string, number[]> = {}, hp: Record<string, number[]> = {};
  const series = (d: Dof) => {
    if (!raw[d]) { raw[d] = frames.map((f) => f.joints[dofJoint(d)][dofAxis(d)]); hp[d] = highPass(raw[d], GRID_FPS, model.hpMs); }
    return hp[d];
  };
  const g = gaitWeight(rootSpeeds(frames.map((f) => f.root), GRID_FPS), GRID_FPS, model.gaitSpeed);
  const out = new Map<Dof, Float64Array>();
  for (const def of GROUP_DEFS) {
    const gain = spec.gains[def.name] ?? 0;
    if (!(gain > 0)) continue;
    const fitG = model.groups.find((x) => x.name === def.name && x.context === 'gait' && x.targets.some((t) => t.dof === def.targets[0]));
    const fitS = model.groups.find((x) => x.name === def.name && x.context === 'still' && x.targets.some((t) => t.dof === def.targets[0]));
    if (!fitG || !fitS) continue;
    for (const p of fitG.predictors) series(p);
    const X = featureMatrix(hp, fitG.predictors, model.lagsMs, GRID_FPS);
    for (const dof of def.targets) {
      const tg = fitG.targets.find((t) => t.dof === dof), ts = fitS.targets.find((t) => t.dof === dof);
      if (!tg || !ts) continue;
      const cg = confOf(tg.r2cv), cs = confOf(ts.r2cv);
      if (cg <= 0 && cs <= 0) continue;
      const free = freeMask(spec, dof, frames, times);
      if (!free.some((x) => x > 0)) continue;
      const y = series(dof);
      const pm = X.map((x, i) => g[i] * dot(tg.coef, x) + (1 - g[i]) * dot(ts.coef, x));
      let pc: number[] | undefined;
      if (spec.mode === 'recouple') {
        // the clip's own coupling on its free frames (same scale-free ridge as the mocap fit)
        const nm = emptyNormal(X[0].length);
        for (let i = 0; i < n; i++) if (free[i] > 0.5) accumulate(nm, X[i], y[i]);
        const beta = nm.n >= GRID_FPS ? ridge(nm, 0.05) : undefined;
        pc = beta ? X.map((x) => dot(beta, x)) : new Array(n).fill(0);
      }
      const v = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const c = gain * (g[i] * cg + (1 - g[i]) * cs);
        const e = spec.mode === 'add' ? pm[i] : spec.mode === 'nudge' ? pm[i] - y[i] : pm[i] - pc![i];
        v[i] = Math.max(-MAX_DELTA, Math.min(MAX_DELTA, Math.min(1, c) * e));
      }
      // keep the change dynamic (no drift of the held posture), then gate it (continuous ramps)
      const lo = movingAverage(v, Math.round((model.hpMs / 1000) * GRID_FPS));
      const d = new Float64Array(n);
      for (let i = 0; i < n; i++) d[i] = (v[i] - lo[i]) * free[i];
      // downstream groups read the coupled DOF
      for (let i = 0; i < n; i++) { raw[dof][i] += d[i]; hp[dof][i] += d[i]; }
      const prev = out.get(dof);
      if (prev) for (let i = 0; i < n; i++) prev[i] += d[i]; else out.set(dof, d);
    }
  }
  const dofs = [...out.keys()];
  const delta = new Float32Array(n * dofs.length);
  let maxAbs = 0, ss = 0;
  dofs.forEach((d, k) => { const s = out.get(d)!; for (let i = 0; i < n; i++) { delta[i * dofs.length + k] = s[i]; maxAbs = Math.max(maxAbs, Math.abs(s[i])); ss += s[i] * s[i]; } });
  return { dt, n, dofs, delta, stats: { maxAbs, rms: Math.sqrt(ss / Math.max(1, n * dofs.length)) } };
}

/** The sample with the coupling deltas added at t (Catmull-Rom on the 30 fps table: C1, no velocity kinks). */
export function applyCoupling(tab: CouplingTable, joints: Record<JointName, Euler>, t: number): Record<JointName, Euler> {
  if (!tab.dofs.length) return joints;
  const x = Math.max(0, Math.min(tab.n - 1, t / tab.dt));
  const k1 = Math.floor(x), u = x - k1;
  const k0 = Math.max(0, k1 - 1), k2 = Math.min(tab.n - 1, k1 + 1), k3 = Math.min(tab.n - 1, k1 + 2);
  const D = tab.dofs.length;
  const out = { ...joints };
  const touched = new Set<JointName>();
  for (let k = 0; k < D; k++) {
    const p0 = tab.delta[k0 * D + k], p1 = tab.delta[k1 * D + k], p2 = tab.delta[k2 * D + k], p3 = tab.delta[k3 * D + k];
    const v = 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u);
    if (v === 0) continue;
    const j = dofJoint(tab.dofs[k]);
    if (!touched.has(j)) { out[j] = [...joints[j]] as Euler; touched.add(j); }
    out[j][dofAxis(tab.dofs[k])] += v;
  }
  return out;
}

export { COUPLING_GROUPS, JOINTS };
