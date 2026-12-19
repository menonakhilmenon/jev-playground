// The actor's typed edit space (docs/critic.md). Small, composable edits over a generated clip:
//   decision / move-card ops (pose, legs, footwork, energy, circle, timing, secondary) change the decision or the
//   anchored card copy it carries and recompile through the engine, so leg IK, the beat grid and anatomy stay intact;
//   clip ops (lag, amplitude, sharpness, via, shift) act on the compiled clip baked to 30 fps keys.
// Every result is projected into the anatomical ranges (anatomy/feasible.ts) and checked for Tier 1 hard fails by the
// caller (validateClip). Pure apart from the custom-pose registry the engine already uses.
import type { BeatDecision, BodyPart, Euler, HumanoidClip, JointName, PoseKey, SequenceDecision } from '../types.js';
import { compileClipDetailed, composePose, type CompileOptions, type CompiledClip, type DanceGrid } from '../compile.js';
import { PART_JOINTS, registerCustomPose } from '../poses.js';
import { makeCustomPose, solvePart, guardArm } from '../custom-pose.js';
import { jointsToParams, paramsToJoints, getParam, setParam, type PoseParams } from '../imagekeys/bins.js';
import { projectFeasible } from '../anatomy/feasible.js';
import { handPlacementOf, placeHand, type HandPlacement } from '../anatomy/reach.js';
import { Vector3 } from 'three';
import { CIRCLE_CARRIERS } from '../types.js';
import { legFrameOf, reachable, solveLegs, PULSE } from '../anatomy/footwork.js';
import { planAnchor, type MoveCard, type PlanAnchor } from '../anchor/types.js';
import { sampleClip } from '../sample.js';
import { hardFails } from '../anchor/stage.js';
import type { JointPose } from '../skeleton.js';
import { SECONDARY_DEFAULTS, SECONDARY_PRESETS, type SecondaryDecision, type SecondarySetting } from '../secondary/params.js';
import { CLIP_OPS, type DecisionCriticField, type EditOp, type PoseParamName, type PoseTarget } from './types.js';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Limits that keep every edit small (the loop composes several over rounds). */
export const EDIT_LIMITS = {
  poseDeg: 25,
  legWidth: [0.7, 1.3] as const,
  legDepth: 0.12,
  turnout: 20,
  footScale: [0.5, 2] as const,
  heel: 12,
  lagMs: 160,
  amplitude: [0.6, 1.6] as const,
  sharpness: 1.5,
  viaDeg: 30,
  shiftMs: 120,
  timeScale: [0.7, 1.4] as const,
  // structural (absolute targets, docs/structural.md)
  reachFwd: [0.12, 0.5] as const,
  reachHeight: [-0.15, 0.62] as const,
  reachSide: [-0.12, 0.35] as const,
  circleRadius: [0.04, 0.26] as const,
  circleHeight: [0.3, 0.5] as const,
  circleTilt: 30,
  gallopDip: [0, 0.08] as const,
  gallopHop: [0, 0.06] as const,
  gallopLift: [0, 0.14] as const,
  gallopPump: [0, 0.06] as const,
};
/** Absolute ranges of the semantic pose params a keypose edit may set (deg). */
const KEYPOSE_RANGE: Record<PoseParamName, [number, number]> = {
  upper_raise: [0, 180], upper_out: [-60, 180], fore_raise: [-90, 180], fore_out: [-180, 180],
  lean: [-30, 45], side: [-30, 30], twist: [-40, 40], pitch: [-45, 60], yaw: [-80, 80],
};

/** Clamp an op into the limits (the director's numbers are suggestions). */
export function clampOp(op: EditOp): EditOp {
  const L = EDIT_LIMITS;
  switch (op.op) {
    case 'pose': return { ...op, delta: clamp(op.delta, -L.poseDeg, L.poseDeg) };
    case 'legs': return { ...op, ...(op.width !== undefined ? { width: clamp(op.width, ...L.legWidth) } : {}), ...(op.depth !== undefined ? { depth: clamp(op.depth, -L.legDepth, L.legDepth) } : {}), ...(op.turnout !== undefined ? { turnout: clamp(op.turnout, -L.turnout, L.turnout) } : {}) };
    case 'footwork': return { op: 'footwork', ...(op.dip !== undefined ? { dip: clamp(op.dip, ...L.footScale) } : {}), ...(op.lift !== undefined ? { lift: clamp(op.lift, ...L.footScale) } : {}), ...(op.shift !== undefined ? { shift: clamp(op.shift, ...L.footScale) } : {}), ...(op.heel !== undefined ? { heel: clamp(op.heel, -L.heel, L.heel) } : {}) };
    case 'lag': return { ...op, ms: clamp(op.ms, -L.lagMs, L.lagMs) };
    case 'amplitude': return { ...op, scale: clamp(op.scale, ...L.amplitude) };
    case 'sharpness': return { ...op, amount: clamp(op.amount, -0.6, L.sharpness) };
    case 'via': return { ...op, delta: clamp(op.delta, -L.viaDeg, L.viaDeg), widthMs: clamp(op.widthMs, 120, 1200) };
    case 'shift': return { ...op, ms: clamp(op.ms, -L.shiftMs, L.shiftMs) };
    case 'timing': return { ...op, ...(op.moveScale !== undefined ? { moveScale: clamp(op.moveScale, ...L.timeScale) } : {}), ...(op.holdScale !== undefined ? { holdScale: clamp(op.holdScale, ...L.timeScale) } : {}) };
    case 'keypose': return { ...op, params: Object.fromEntries(Object.entries(op.params).filter(([k, v]) => k in KEYPOSE_RANGE && Number.isFinite(v)).map(([k, v]) => [k, Math.round(clamp(v as number, ...KEYPOSE_RANGE[k as PoseParamName]) * 10) / 10])) };
    case 'reach': return { ...op, ...(op.fwd !== undefined ? { fwd: r3(clamp(op.fwd, ...L.reachFwd)) } : {}), ...(op.height !== undefined ? { height: r3(clamp(op.height, ...L.reachHeight)) } : {}), ...(op.side !== undefined ? { side: r3(clamp(op.side, ...L.reachSide)) } : {}) };
    case 'cycle': return { op: 'cycle', ...(op.radius !== undefined ? { radius: r3(clamp(op.radius, ...L.circleRadius)) } : {}), ...(op.height !== undefined ? { height: r3(clamp(op.height, ...L.circleHeight)) } : {}), ...(op.tilt !== undefined ? { tilt: Math.round(clamp(op.tilt, -L.circleTilt, L.circleTilt)) } : {}), ...(op.carrier && (CIRCLE_CARRIERS as readonly string[]).includes(op.carrier) ? { carrier: op.carrier } : {}), ...(op.lead !== undefined ? { lead: r3(((op.lead % 1) + 1) % 1) } : {}) };
    case 'gallop': return { op: 'gallop', ...(op.dip !== undefined ? { dip: r3(clamp(op.dip, ...L.gallopDip)) } : {}), ...(op.hop !== undefined ? { hop: r3(clamp(op.hop, ...L.gallopHop)) } : {}), ...(op.lift !== undefined ? { lift: r3(clamp(op.lift, ...L.gallopLift)) } : {}), ...(op.pump !== undefined ? { pump: r3(clamp(op.pump, ...L.gallopPump)) } : {}), ...(op.pattern && /^[LlRrBb\-\s]+$/.test(op.pattern) && op.pattern.trim() ? { pattern: op.pattern.trim().slice(0, 32) } : {}) };
    default: return op;
  }
}

// ---------------- labels ----------------

const PARAM_WORDS: Record<PoseParamName, [string, string]> = {
  upper_raise: ['raise the upper arm', 'lower the upper arm'], upper_out: ['swing the upper arm out', 'bring the upper arm in'],
  fore_raise: ['raise the forearm', 'lower the forearm'], fore_out: ['turn the forearm out', 'turn the forearm in'],
  lean: ['lean forward', 'lean back'], side: ['bend toward the right', 'bend toward the left'], twist: ['twist toward the left', 'twist toward the right'],
  pitch: ['tip the head down', 'lift the head'], yaw: ['turn the head left', 'turn the head right'],
};
const tgt = (t: PoseTarget) => (t.key ? (t.key === '*' ? 'every key pose' : t.key) : t.beat !== undefined ? `beat ${t.beat + 1}` : 'pose');
const pct = (x: number) => `${x >= 1 ? '+' : ''}${Math.round((x - 1) * 100)}%`;
const cm = (m: number) => `${Math.round(m * 100)} cm`;
const win = (a?: number, b?: number) => (a !== undefined && b !== undefined ? ` ${(a / 1000).toFixed(1)}-${(b / 1000).toFixed(1)}s` : '');

export function describeOp(op: EditOp): string {
  switch (op.op) {
    case 'pose': return `${tgt(op.target)} ${op.part.replace('_', ' ')}: ${PARAM_WORDS[op.param][op.delta >= 0 ? 0 : 1]} ${Math.abs(Math.round(op.delta))}°`;
    case 'legs': return `${tgt(op.target)} legs:${op.width !== undefined ? ` stance width ${pct(op.width)}` : ''}${op.depth ? ` ${op.depth > 0 ? 'lower' : 'higher'} ${Math.abs(Math.round(op.depth * 100))} cm` : ''}${op.turnout ? ` turn-out ${op.turnout > 0 ? '+' : ''}${Math.round(op.turnout)}°` : ''}`;
    case 'footwork': return `footwork:${op.dip !== undefined ? ` bounce ${pct(op.dip)}` : ''}${op.lift !== undefined ? ` lift ${pct(op.lift)}` : ''}${op.shift !== undefined ? ` weight shift ${pct(op.shift)}` : ''}${op.heel ? ` heel ${op.heel > 0 ? '+' : ''}${Math.round(op.heel)}°` : ''}`;
    case 'energy': return `dance energy ${op.level}`;
    case 'circle': return `lasso circle${op.size ? ` ${op.size}` : ''}${op.counts ? ` ${op.counts} counts per loop` : ''}`;
    case 'timing': return op.cycleCounts ? `${op.cycleCounts} counts per cycle` : `beat ${(op.beat ?? 0) + 1} timing${op.moveScale ? ` move ${pct(op.moveScale)}` : ''}${op.holdScale ? ` hold ${pct(op.holdScale)}` : ''}`;
    case 'lag': return `${op.part.replace('_', ' ')} ${op.ms >= 0 ? 'follows' : 'leads'} by ${Math.abs(Math.round(op.ms))} ms${win(op.t0, op.t1)}`;
    case 'amplitude': return `${op.part.replace('_', ' ')} motion ${pct(op.scale)}${win(op.t0, op.t1)}`;
    case 'sharpness': return `${op.part === 'upper' ? 'upper body' : op.part.replace('_', ' ')} hits ${op.amount >= 0 ? 'sharper' : 'softer'} (${op.amount.toFixed(2)})${win(op.t0, op.t1)}`;
    case 'via': return `${op.part.replace('_', ' ')} path: ${PARAM_WORDS[op.param][op.delta >= 0 ? 0 : 1]} ${Math.abs(Math.round(op.delta))}° at ${(op.t / 1000).toFixed(2)}s`;
    case 'shift': return `timing ${op.ms >= 0 ? 'later' : 'earlier'} by ${Math.abs(Math.round(op.ms))} ms${win(op.t0, op.t1)}`;
    case 'keypose': return `${tgt(op.target)} ${op.part.replace('_', ' ')}: rewrite to ${Object.entries(op.params).map(([k, v]) => `${k} ${Math.round(v as number)}°`).join(', ')}`;
    case 'reach': return `${tgt(op.target)} ${op.arm === 'both' ? 'hands' : `${op.arm.replace('_', ' ')} hand`} placed${op.fwd !== undefined ? ` ${cm(op.fwd)} in front of the torso centre` : ''}${op.height !== undefined ? ` ${cm(op.height)} above the hips` : ''}${op.side !== undefined ? ` ${op.side < 0 ? `crossed ${cm(-op.side)}` : `${cm(op.side)} to the side`}` : ''}`;
    case 'cycle': return `lasso loop:${op.radius !== undefined ? ` radius ${cm(op.radius)}` : ''}${op.height !== undefined ? ` centre ${cm(op.height)} above the shoulder` : ''}${op.tilt !== undefined ? ` tilt ${op.tilt}°` : ''}${op.carrier ? ` carried by the ${op.carrier === 'mixed' ? 'shoulder + elbow' : op.carrier}` : ''}${op.lead !== undefined ? ` phase +${op.lead.toFixed(2)}` : ''}`;
    case 'gallop': return `gallop:${op.dip !== undefined ? ` dip ${cm(op.dip)}` : ''}${op.hop !== undefined ? ` hop ${cm(op.hop)}` : ''}${op.lift !== undefined ? ` foot lift ${cm(op.lift)}` : ''}${op.pump !== undefined ? ` hand pump ${cm(op.pump)}` : ''}${op.pattern ? ` pattern "${op.pattern}"` : ''}`;
    case 'secondary': return `follow-through (${op.scope}) ${op.knob === 'preset' ? `preset ${SECONDARY_PRESETS[Math.round(clamp(op.value, 0, 3))]}` : `${op.knob} ${op.knob === 'lag' ? `${Math.round(op.value)} ms` : op.value.toFixed(2)}`}`;
  }
}

// ---------------- pose helpers ----------------

const PARAM_PATH: Record<string, Record<PoseParamName, string | undefined>> = {
  left_arm: { upper_raise: 'leftArm.upperElev', upper_out: 'leftArm.upperAz', fore_raise: 'leftArm.foreElev', fore_out: 'leftArm.foreAz' } as Record<PoseParamName, string>,
  right_arm: { upper_raise: 'rightArm.upperElev', upper_out: 'rightArm.upperAz', fore_raise: 'rightArm.foreElev', fore_out: 'rightArm.foreAz' } as Record<PoseParamName, string>,
  spine: { lean: 'spine.lean', side: 'spine.side', twist: 'spine.twist' } as Record<PoseParamName, string>,
  head: { pitch: 'head.pitch', yaw: 'head.yaw' } as Record<PoseParamName, string>,
};
export function paramPath(part: string, param: PoseParamName): string | undefined {
  return PARAM_PATH[part]?.[param];
}

/** A part's joints with one semantic parameter nudged, in the context of the whole pose; projected. */
export function nudgePart(full: JointPose, part: 'left_arm' | 'right_arm' | 'spine' | 'head', param: PoseParamName, delta: number): Partial<Record<JointName, Euler>> | undefined {
  const path = paramPath(part, param);
  if (!path) return undefined;
  const p: PoseParams = jointsToParams(full);
  const v = getParam(p, path);
  const isElev = /Elev$/.test(path);
  setParam(p, path, isElev ? clamp(v + delta, 0, 180) : v + delta);
  if (part === 'left_arm' || part === 'right_arm') return solvePart(part, p, full);
  // spine / head: paramsToJoints writes them independently of the arms
  const j = paramsToJoints(p);
  const out: Partial<Record<JointName, Euler>> = {};
  for (const n of PART_JOINTS[part]) out[n] = j[n];
  const proj = projectFeasible({ ...full, ...out } as JointPose);
  return Object.fromEntries(PART_JOINTS[part].map((n) => [n, proj[n]]));
}

/** Leg joints for a stance edit (leg space, two-bone IK; planted feet stay flat). */
export function editLegs(full: JointPose, e: { width?: number; depth?: number; turnout?: number }): Partial<Record<JointName, Euler>> {
  const f = legFrameOf(full);
  const w = e.width ?? 1;
  for (const s of ['l', 'r'] as const) {
    f[s].pos.x *= w;
    f[s].pos.z *= w;
    if (e.turnout) f[s].yaw += e.turnout;
  }
  if (e.depth) f.hips.y -= e.depth;
  const r = reachable(f);
  const { joints } = solveLegs(r);
  const proj = projectFeasible({ ...full, ...joints } as JointPose);
  return Object.fromEntries(PART_JOINTS.legs.map((n) => [n, proj[n]]));
}

/** A part rewritten to absolute semantic targets (the keypose edit), solved in the pose's context and projected. */
export function rewritePart(full: JointPose, part: 'left_arm' | 'right_arm' | 'spine' | 'head', params: Partial<Record<PoseParamName, number>>): Partial<Record<JointName, Euler>> | undefined {
  const p: PoseParams = jointsToParams(full);
  let any = false;
  for (const [k, v] of Object.entries(params)) {
    const path = paramPath(part, k as PoseParamName);
    if (!path || !Number.isFinite(v)) continue;
    setParam(p, path, v as number);
    any = true;
  }
  if (!any) return undefined;
  if (part === 'left_arm' || part === 'right_arm') return solvePart(part, p, full);
  const j = paramsToJoints(p);
  const proj = projectFeasible({ ...full, ...Object.fromEntries(PART_JOINTS[part].map((n) => [n, j[n]])) } as JointPose);
  return Object.fromEntries(PART_JOINTS[part].map((n) => [n, proj[n]]));
}

/** One arm placed by IK at a torso-relative hand target (unset fields keep the pose's current placement). */
export function reachPart(full: JointPose, arm: 'left_arm' | 'right_arm', e: { fwd?: number; height?: number; side?: number }): Partial<Record<JointName, Euler>> | undefined {
  const cur = handPlacementOf(full, arm);
  const h: HandPlacement = { fwd: e.fwd ?? cur.fwd, height: e.height ?? cur.height, side: e.side ?? cur.side };
  // the left hand crosses over the right: when both cross, the left wrist sits 1.5 cm further forward
  if (h.side < 0 && arm === 'left_arm') h.fwd += 0.015;
  const wrist = full[arm === 'left_arm' ? 'l_wrist' : 'r_wrist'];
  const r = placeHand(full, arm, h, { pole: REACH_POLE, wrist });
  if (r.err > 0.05) return undefined; // out of reach even with the swivel: not this edit
  return r.joints;
}
/** Elbow direction preferred by a hand placement (left convention): out, down and back. */
const REACH_POLE = new Vector3(1, -0.6, -0.5);

/** The full joints a beat stages (its poses composed; custom poses registered). */
export function beatJoints(b: BeatDecision, poses: Partial<Record<BodyPart, string>> = b.poses): JointPose {
  for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  return composePose({ ...b.poses, ...poses }).joints;
}

// ---------------- decision / card ops ----------------

function cardOf(d: SequenceDecision): { anchor: PlanAnchor; card: MoveCard } | undefined {
  const a = planAnchor(d.plan);
  return a ? { anchor: a, card: a.card } : undefined;
}

/** Beats (and side A / B) that stage a card key. */
function keyUsers(d: SequenceDecision, anchor: PlanAnchor, key: string): Array<{ b: BeatDecision; side: 'A' | 'B' }> {
  const out: Array<{ b: BeatDecision; side: 'A' | 'B' }> = [];
  for (const b of d.beats) {
    const ba = anchor.beats[b.beatIndex];
    if (!ba) continue;
    if (ba.key === key) out.push({ b, side: 'A' });
    if (ba.cycle === key && b.alternate) out.push({ b, side: 'B' });
  }
  return out;
}

function setPart(b: BeatDecision, side: 'A' | 'B', part: BodyPart, joints: Partial<Record<JointName, Euler>>, label: string) {
  const cp = makeCustomPose(part, joints, label, 'custom');
  registerCustomPose(cp);
  b.customPoses = [...(b.customPoses ?? []).filter((x) => x.name !== cp.name), cp];
  if (side === 'A') { b.poses[part] = cp.name; b.active = { ...(b.active ?? {}), [part]: true }; }
  else if (b.alternate) b.alternate.poses = { ...b.alternate.poses, [part]: cp.name };
}

/** Full joints of a card key pose as staged in a decision (its first user), or undefined. */
export function keyPoseJoints(d: SequenceDecision, key: string): JointPose | undefined {
  const c = cardOf(d);
  if (!c) return undefined;
  const u = keyUsers(d, c.anchor, key)[0];
  return u ? stagedJoints(u.b, u.side) : undefined;
}

/** Full joints of a key pose as staged (A: the beat's poses; B: with the alternate's overrides). */
function stagedJoints(b: BeatDecision, side: 'A' | 'B'): JointPose {
  return side === 'A' ? beatJoints(b) : beatJoints(b, { ...b.poses, ...(b.alternate?.poses ?? {}) });
}

function editPoseTarget(d: SequenceDecision, target: PoseTarget, part: BodyPart, make: (full: JointPose) => Partial<Record<JointName, Euler>> | undefined): boolean {
  const c = cardOf(d);
  if (target.key && c) {
    const keys = target.key === '*' ? c.card.keyPoses.map((k) => k.id) : [target.key];
    let any = false;
    for (const key of keys) {
      const kp = c.card.keyPoses.find((k) => k.id === key);
      const users = keyUsers(d, c.anchor, key);
      if (!kp || !users.length) continue;
      // the circling arm ignores its pose: nothing to edit there
      if (users.some((u) => u.side === 'B' && u.b.alternate?.circle?.arm === part) && users.every((u) => u.b.alternate?.circle?.arm === part)) continue;
      const full = stagedJoints(users[0].b, users[0].side);
      const joints = make(full);
      if (!joints) continue;
      kp.joints = { ...(kp.joints ?? {}), [part]: joints };
      for (const u of users) setPart(u.b, u.side, part, joints, `${c.card.id} ${key}`);
      any = true;
    }
    return any;
  }
  if (target.beat !== undefined) {
    const b = d.beats.find((x) => x.beatIndex === target.beat);
    if (!b) return false;
    const joints = make(beatJoints(b));
    if (!joints) return false;
    setPart(b, 'A', part, joints, `critic b${b.beatIndex}`);
    return true;
  }
  return false;
}

/** Apply the decision / card ops to a copy of the decision. Unknown or inapplicable ops are skipped (reported). */
export function applyDecisionOps(decision: SequenceDecision, ops: EditOp[]): { decision: SequenceDecision; skipped: string[] } {
  const d = clone(decision);
  const skipped: string[] = [];
  const c = cardOf(d);
  for (const op0 of ops) {
    const op = clampOp(op0);
    let ok = true;
    switch (op.op) {
      case 'pose':
        ok = editPoseTarget(d, op.target, op.part, (full) => nudgePart(full, op.part, op.param, op.delta));
        break;
      case 'legs':
        ok = editPoseTarget(d, op.target, 'legs', (full) => editLegs(full, op));
        break;
      case 'footwork': {
        if (c && (c.card.class === 'dance' || c.card.dance) && c.card.rhythm?.bpm) {
          const dance = (c.card.dance ??= {});
          const fw = (dance.footwork ??= { ...PULSE });
          if (op.dip !== undefined) fw.dip = Math.round((fw.dip ?? 0.02) * op.dip * 1000) / 1000;
          if (op.lift !== undefined) fw.lift = Math.round((fw.lift ?? 0.03) * op.lift * 1000) / 1000;
          if (op.shift !== undefined) fw.shift = Math.round((fw.shift ?? 0.04) * op.shift * 1000) / 1000;
          if (op.heel !== undefined) fw.heel = clamp((fw.heel ?? 0) + op.heel, 0, 25);
        } else {
          // acting cycles: the knee bounce of a pose-pair cycle
          const bs = d.beats.filter((b) => b.alternate);
          if (!bs.length || op.dip === undefined) ok = false;
          for (const b of bs) b.alternate!.bounce = clamp((b.alternate!.bounce ?? 0) * op.dip!, 0, 30);
        }
        break;
      }
      case 'energy': {
        const bs = c ? d.beats.filter((b) => c.anchor.beats[b.beatIndex]?.key) : d.beats.filter((b) => b.dance?.bpm);
        if (!bs.length) ok = false;
        for (const b of bs) b.dance = { ...(b.dance ?? {}), energy: op.level };
        break;
      }
      case 'circle': {
        const bs = d.beats.filter((b) => b.alternate?.circle);
        if (!bs.length) { ok = false; break; }
        if (op.size) for (const b of bs) b.alternate!.circle = { ...b.alternate!.circle!, size: op.size };
        if (op.counts && c) c.card.dance = { ...(c.card.dance ?? {}), circleCounts: op.counts };
        break;
      }
      case 'timing': {
        if (op.cycleCounts && c) c.card.dance = { ...(c.card.dance ?? {}), cycleCounts: op.cycleCounts };
        else if (op.beat !== undefined) {
          const b = d.beats.find((x) => x.beatIndex === op.beat);
          if (!b) { ok = false; break; }
          const t = b.timing ?? {};
          b.timing = { ...(t.moveMs !== undefined || op.moveScale ? { moveMs: Math.round((t.moveMs ?? 650) * (op.moveScale ?? 1)) } : {}), ...(t.holdMs !== undefined || op.holdScale ? { holdMs: Math.round((t.holdMs ?? 600) * (op.holdScale ?? 1)) } : {}) };
        } else ok = false;
        break;
      }
      case 'keypose':
        ok = Object.keys(op.params).length > 0 && editPoseTarget(d, op.target, op.part, (full) => rewritePart(full, op.part, op.params));
        break;
      case 'reach': {
        const arms = op.arm === 'both' ? (['left_arm', 'right_arm'] as const) : [op.arm];
        ok = false;
        for (const arm of arms) ok = editPoseTarget(d, op.target, arm, (full) => reachPart(full, arm, op)) || ok;
        break;
      }
      case 'cycle': {
        const bs = d.beats.filter((b) => b.alternate?.circle);
        if (!bs.length) { ok = false; break; }
        const { op: _o, ...shape } = op;
        for (const b of bs) b.alternate!.circle = { ...b.alternate!.circle!, ...shape };
        if (c) for (const cy of c.card.cycles) if (cy.circle) cy.circle = { ...cy.circle, ...shape };
        break;
      }
      case 'gallop': {
        if (!c || !(c.card.class === 'dance' || c.card.dance) || !c.card.rhythm?.bpm) { ok = false; break; }
        const dance = (c.card.dance ??= {});
        const { op: _o, ...g } = op;
        dance.footwork = { ...(dance.footwork ?? { ...PULSE }), ...g };
        if (op.pattern) dance.legs = 'pattern';
        break;
      }
      case 'secondary': {
        const dd = d as SequenceDecision & { secondary?: SecondaryDecision };
        const sec: SecondaryDecision = { ...(dd.secondary ?? {}) };
        const cur = sec[op.scope] ?? SECONDARY_DEFAULTS[op.scope];
        const base: Exclude<SecondarySetting, string> = typeof cur === 'string' ? { preset: cur } : { ...cur };
        if (op.knob === 'preset') sec[op.scope] = { ...base, preset: SECONDARY_PRESETS[Math.round(clamp(op.value, 0, 3))] };
        else sec[op.scope] = { ...base, [op.knob]: clamp(op.value, 0, op.knob === 'lag' ? 120 : op.knob === 'accentPop' ? 8 : 2.5) };
        dd.secondary = sec;
        break;
      }
      default:
        break; // clip ops: applyClipOps
    }
    if (!ok) skipped.push(describeOp(op));
  }
  return { decision: d, skipped };
}

export function criticField(d: SequenceDecision): DecisionCriticField {
  const x = d as SequenceDecision & { critic?: DecisionCriticField };
  return (x.critic ??= { clipOps: [] });
}
export function decisionClipOps(d: SequenceDecision): EditOp[] {
  return (d as SequenceDecision & { critic?: DecisionCriticField }).critic?.clipOps ?? [];
}

// ---------------- clip ops ----------------

export const isClipOp = (op: EditOp) => CLIP_OPS.includes(op.op);

const PART_SETS: Record<string, JointName[]> = {
  head: PART_JOINTS.head, spine: PART_JOINTS.spine, left_arm: PART_JOINTS.left_arm, right_arm: PART_JOINTS.right_arm,
  upper: [...PART_JOINTS.head, ...PART_JOINTS.spine, ...PART_JOINTS.left_arm, ...PART_JOINTS.right_arm],
};

interface Track { t: number[]; keys: PoseKey[] }

/** Clip baked to 30 fps linear keys (the layers baked in), keeping the dance grid. */
export function bake(clip: HumanoidClip, fps = 30): HumanoidClip & { dance?: DanceGrid[]; baked?: boolean } {
  const n = Math.floor((clip.durationMs / 1000) * fps + 1e-6) + 1;
  const keys: PoseKey[] = [];
  for (let k = 0; k < n; k++) {
    const t = Math.min(clip.durationMs, Math.round((k * 1000) / fps));
    if (keys.length && t <= keys[keys.length - 1].tMs) continue;
    const s = sampleClip(clip, t);
    keys.push({ tMs: t, beatIndex: s.beatIndex ?? -1, joints: clone(s.joints), root: { ...s.root }, easing: 'linear', kind: 'pose' });
  }
  if (keys[keys.length - 1].tMs < clip.durationMs) {
    const s = sampleClip(clip, clip.durationMs);
    keys.push({ tMs: clip.durationMs, beatIndex: s.beatIndex ?? -1, joints: clone(s.joints), root: { ...s.root }, easing: 'linear', kind: 'pose' });
  }
  const dance = (clip as CompiledClip).dance;
  return { id: clip.id, prompt: clip.prompt, durationMs: keys[keys.length - 1].tMs, keys, baked: true, ...(dance ? { dance } : {}) };
}

/** Linear interpolation of a baked track at t (per joint Euler, root). */
function at(tr: Track, t: number, j: JointName): Euler {
  const T = tr.t;
  if (t <= T[0]) return tr.keys[0].joints[j];
  if (t >= T[T.length - 1]) return tr.keys[T.length - 1].joints[j];
  let lo = 0, hi = T.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
  const u = (t - T[lo]) / (T[hi] - T[lo] || 1);
  const a = tr.keys[lo].joints[j], b = tr.keys[hi].joints[j];
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

/** Window envelope: 1 inside [t0, t1], cosine ramps of `ramp` ms outside. */
function envelope(t: number, t0: number, t1: number, ramp = 150): number {
  if (t >= t0 && t <= t1) return 1;
  const d = t < t0 ? t0 - t : t - t1;
  return d >= ramp ? 0 : 0.5 * (1 + Math.cos((Math.PI * d) / ramp));
}

export interface ClipOpContext { grid?: DanceGrid }

/** Apply clip ops to a (baked) clip; returns a new baked clip with every key projected into anatomy. */
export function applyClipOps(clip0: HumanoidClip, ops: EditOp[], ctx: ClipOpContext = {}): HumanoidClip {
  const grid = ctx.grid ?? (clip0 as CompiledClip).dance?.[0];
  let clip = (clip0 as { baked?: boolean }).baked ? clone(clip0) : bake(clip0);
  for (const op0 of ops.filter(isClipOp)) {
    const op = clampOp(op0);
    const src: Track = { t: clip.keys.map((k) => k.tMs), keys: clone(clip.keys) };
    const D = clip.durationMs;
    const t0 = 't0' in op && op.t0 !== undefined ? op.t0 : 0, t1 = 't1' in op && op.t1 !== undefined ? op.t1 : D;
    switch (op.op) {
      case 'lag':
      case 'shift': {
        const joints = op.op === 'shift' ? (Object.keys(src.keys[0].joints) as JointName[]) : PART_SETS[op.part];
        for (const k of clip.keys) {
          const e = envelope(k.tMs, t0, t1);
          if (!e) continue;
          for (const j of joints) k.joints[j] = at(src, k.tMs - op.ms * e, j);
        }
        break;
      }
      case 'amplitude': {
        const W = grid ? grid.countMs : 500;
        const joints = PART_SETS[op.part];
        for (const [i, k] of clip.keys.entries()) {
          const e = envelope(k.tMs, t0, t1);
          if (!e) continue;
          const s = op.scale * e + (1 - e);
          for (const j of joints) {
            const near = src.keys.filter((x) => Math.abs(x.tMs - k.tMs) <= W / 2);
            const m: Euler = [0, 1, 2].map((a) => near.reduce((acc, x) => acc + x.joints[j][a], 0) / near.length) as Euler;
            const x = src.keys[i].joints[j];
            k.joints[j] = [m[0] + s * (x[0] - m[0]), m[1] + s * (x[1] - m[1]), m[2] + s * (x[2] - m[2])];
          }
        }
        break;
      }
      case 'sharpness': {
        if (!grid) break;
        const g = 1 + op.amount;
        const joints = PART_SETS[op.part];
        for (const k of clip.keys) {
          const e = envelope(k.tMs, t0, t1);
          if (!e) continue;
          const c = (k.tMs - grid.t0Ms) / grid.countMs;
          const c0 = Math.floor(c), u = c - c0;
          const w = 1 - (1 - u) ** g; // g > 1: arrive earlier, then hold
          const tw = grid.t0Ms + (c0 + (u + (w - u) * e)) * grid.countMs;
          for (const j of joints) k.joints[j] = at(src, tw, j);
        }
        break;
      }
      case 'via': {
        const path = paramPath(op.part, op.param);
        if (!path) break;
        const side = op.part;
        for (const k of clip.keys) {
          const e = Math.exp(-(((k.tMs - op.t) / (op.widthMs / 2)) ** 2));
          if (e < 0.02) continue;
          const full = k.joints as JointPose;
          const p = jointsToParams(full);
          setParam(p, path, getParam(p, path) + op.delta * e);
          const j = paramsToJoints(p);
          let arm: Partial<Record<JointName, Euler>> = Object.fromEntries(PART_JOINTS[side].map((n) => [n, j[n]]));
          arm = guardArm(side, arm, full);
          for (const n of PART_JOINTS[side]) k.joints[n] = arm[n]!;
        }
        break;
      }
    }
    clip = { ...clip };
  }
  for (const k of clip.keys) k.joints = projectFeasible(k.joints as JointPose) as Record<JointName, Euler>;
  return clip;
}

// ---------------- compile + validate ----------------

/** Compile a decision and replay its accepted clip ops (decision.critic.clipOps). */
export function compileWithEdits(d: SequenceDecision, extraClipOps: EditOp[] = [], opts: CompileOptions = {}): HumanoidClip {
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  const clip = compileClipDetailed(d, opts).clip;
  const ops = [...decisionClipOps(d), ...extraClipOps];
  if (!ops.length) return clip;
  const out = applyClipOps(clip, ops);
  return { ...out, id: `${clip.id}~c${hashOps(ops)}` };
}

export function hashOps(ops: EditOp[]): string {
  const s = JSON.stringify(ops);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

/** Tier 1 hard fails of a clip (the acceptance condition is: no more than before, and 0 for a new edit). */
export function validateClip(clip: HumanoidClip, d: SequenceDecision): string[] {
  return hardFails(clip, d);
}

/** Apply a proposal: decision ops, recompile, then clip ops (the decision records them for replay). */
export function applyProposal(base: SequenceDecision, ops: EditOp[]): { decision: SequenceDecision; clip: HumanoidClip; skipped: string[] } {
  const decOps = ops.filter((o) => !isClipOp(o));
  const clipOps = ops.filter(isClipOp).map(clampOp);
  const { decision, skipped } = applyDecisionOps(base, decOps);
  if (clipOps.length) {
    const cr = criticField(decision);
    cr.clipOps = [...cr.clipOps, ...clipOps];
  }
  const clip = compileWithEdits(decision);
  return { decision, clip, skipped };
}
