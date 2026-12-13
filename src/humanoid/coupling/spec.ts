// Joint-angle coupling, compile time (docs/coupling.md): the clip's CouplingSpec (which DOFs the decisions pinned, where
// the layer is gated off) and approach (b), the overlap delays from the mocap onset lags. Pure, browser-safe.
import { BODY_PARTS, JOINTS, type BodyPart, type JointName, type LeadPart } from '../types.js';
import { getPose } from '../poses.js';
import type { JointPose } from '../skeleton.js';
import { LEAD_DRIVER_JOINT, OVERLAP_CHAIN, OVERLAP_EDGES, type RealWindow } from '../sample.js';
import { couplingModel, PIN_DEG, type CouplingSpec } from './layer.js';
import type { CouplingModel, Dof } from './model.js';
import type { ResolvedCoupling } from './params.js';

/** DOFs a set of part poses pins: set away from rest (> PIN_DEG) or driven by a pose cycle. */
export function pinnedDofs(poses: Partial<Record<BodyPart, string>>, rest: JointPose): Set<Dof> {
  const out = new Set<Dof>();
  for (const part of BODY_PARTS) {
    const name = poses[part];
    if (!name) continue;
    const p = getPose(part, name);
    if (!p) continue;
    for (const [j, e] of Object.entries(p.joints) as [JointName, [number, number, number]][]) {
      for (const a of [0, 1, 2] as const) if (Math.abs(e[a] - (rest[j]?.[a] ?? 0)) > PIN_DEG) out.add(`${j}.${a}` as Dof);
    }
    for (const c of p.cycle ?? []) out.add(`${c.joint}.${c.axis}` as Dof);
  }
  return out;
}

const ARM_JOINTS: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };

export function couplingSpecOf(
  r: ResolvedCoupling | undefined,
  beats: { beatIndex: number; poses: Partial<Record<BodyPart, string>>; alternate?: { poses?: Partial<Record<BodyPart, string>> } }[] | 'all',
  rest: JointPose,
  gates: { dance?: [number, number][]; real?: RealWindow[]; cycleLimbs?: ['l' | 'r', number, number][] },
  timelinePoses?: Partial<Record<BodyPart, string>>[],
): CouplingSpec | undefined {
  if (!r || Object.values(r.gains).every((g) => !(g > 0))) return undefined;
  const pinned: Record<string, Dof[]> = {};
  if (beats === 'all') {
    const all = new Set<Dof>();
    for (const p of timelinePoses ?? []) for (const d of pinnedDofs(p, rest)) all.add(d);
    pinned['*'] = [...all].sort();
  } else {
    for (const b of beats) {
      const s = pinnedDofs(b.poses, rest);
      if (b.alternate?.poses) for (const d of pinnedDofs(b.alternate.poses, rest)) s.add(d);
      pinned[String(b.beatIndex)] = [...s].sort();
    }
  }
  const whole: [number, number][] = [...(gates.dance ?? []).map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number])];
  const jointGates: CouplingSpec['jointGates'] = [];
  for (const w of gates.real ?? []) {
    if (w.joints === 'all') whole.push([Math.round(w.t0 - w.fade), Math.round(w.t1 + w.fade)]);
    else jointGates.push({ joints: [...w.joints], t0: Math.round(w.t0 - w.fade), t1: Math.round(w.t1 + w.fade) });
  }
  for (const [s, a, b] of gates.cycleLimbs ?? []) jointGates.push({ joints: ARM_JOINTS[s], t0: Math.round(a), t1: Math.round(b) });
  return { gains: { ...r.gains }, mode: r.mode, pinned, gates: whole, ...(jointGates.length ? { jointGates } : {}) };
}

// ---------------- (b) timing ----------------
/**
 * Per-edge delays (ms) from the mocap movement-onset lags (model.timing, median child onset - parent onset, floored at
 * 0: a child that leads its parent, like the head before the chest, moves with it). Same tree as OVERLAP_EDGES.
 */
export function mocapEdgesMs(model: CouplingModel = couplingModel()): Partial<Record<JointName, [JointName, number]>> {
  const out: Partial<Record<JointName, [JointName, number]>> = {};
  for (const [j, [p]] of Object.entries(OVERLAP_EDGES) as [JointName, [JointName, number]][]) {
    const t = model.timing.find((x) => x.parent === p && x.child === j);
    const ms = t?.onsetMedianMs;
    out[j] = [p, Number.isFinite(ms) ? Math.max(0, ms!) : 0];
  }
  return out;
}

/**
 * Overlap delays (ms) from the mocap timing model for a movement led by `driver` (the lead part moves first, every
 * other joint trails by its path length along the chain, as sample.ts overlapChain). Empty when there is no transition.
 */
export function mocapOverlapDelays(refMs: number, driver: LeadPart = 'hips', model?: CouplingModel): Partial<Record<JointName, number>> {
  if (!(refMs > 0)) return {};
  const edges = mocapEdgesMs(model);
  const toRoot = (j: JointName): [JointName, number][] => {
    const out: [JointName, number][] = [[j, 0]];
    let cur = j, d = 0;
    for (let e = edges[cur]; e; e = edges[cur]) { d += e[1]; cur = e[0]; out.push([cur, d]); }
    return out;
  };
  const from = toRoot(LEAD_DRIVER_JOINT[driver]);
  const out: Partial<Record<JointName, number>> = {};
  for (const j of JOINTS) {
    if (!(j in OVERLAP_CHAIN)) continue; // hips and legs stay locked (the feet)
    const to = toRoot(j);
    let best = 0;
    for (const [a, da] of from) { const hit = to.find(([b]) => b === a); if (hit) { best = da + hit[1]; break; } }
    const ms = Math.round(best);
    if (ms > 0) out[j] = ms;
  }
  return out;
}
