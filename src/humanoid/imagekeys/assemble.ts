// Image keys -> HumanoidClip. The extracted key poses become PoseKeys; the decision model's per-key choices set which
// body parts actually move (the others HOLD the previous key's joints, which also removes extraction jitter), the
// tempo (transition time via the engine's Fitts-style transitionMs), easing (incl. anticipation/overshoot), hold
// length and an optional hold oscillation (library cycles: wave / nod / shake). The engine's sampler adds the
// in-betweens, overlapping action (per-joint lag) and the idle layer exactly as for library clips.
// Pure; mirrors compileClipDetailed's timing rules without its library/level-change machinery.
import { BODY_PARTS, JOINTS, type BeatEasing, type BodyPart, type Euler, type Hold, type JointName, type RootTransform, type Tempo } from '../types.js';
import {
  ANTICIPATION_AMOUNT, ANTICIPATION_FRAC, BEAT_EASING_TO_KEY, CYCLE_RAMP, CYCLE_REPEATS, CYCLE_TEMPO, FINAL_SETTLE_MS, LEAD_IN_MS,
  OVERSHOOT_AMOUNT, OVERSHOOT_EASING, SETTLE_FRAC, blendJoints, clearArmPaths, composePose, cycleEnvelope, hashString, holdMs, transitionMs,
  type CompiledClip, type CompiledPoseKey,
} from '../compile.js';
import { DEFAULT_POSE, PART_JOINTS, getPose, type PoseCycle } from '../poses.js';
import { clampEuler, fk, groundOffset, type JointPose } from '../skeleton.js';
import { OVERLAP_LAG, overlapDelays } from '../sample.js';
import { IDLE_STRENGTH, idleSeed } from '../idle.js';

export const CYCLES = ['none', 'wave_left_hand', 'wave_right_hand', 'wave_both_hands', 'nod', 'shake_head'] as const;
export type CycleChoice = (typeof CYCLES)[number];

export interface KeySpec {
  description: string;
  joints: Record<JointName, Euler>;
  tempo: Tempo;
  easing: BeatEasing;
  hold: Hold;
  cycle: CycleChoice;
  /** P(body part moves at this key), from the decision model's predicates. Missing = 1. */
  changes?: Partial<Record<BodyPart, number>>;
}

export interface AssembleOptions {
  /** Parts with P(change) below this hold the previous key's joints. */
  changeThreshold?: number;
  overlap?: number;
  idle?: number;
}

/** Library oscillation for a cycle choice (amplitudes/periods from real mocap, see poses.ts). */
export function cycleSpec(c: CycleChoice): PoseCycle[] {
  const lib = (part: BodyPart, name: string) => getPose(part, name)?.cycle ?? [];
  switch (c) {
    case 'wave_left_hand': return lib('left_arm', 'wave');
    case 'wave_right_hand': return lib('right_arm', 'wave');
    case 'wave_both_hands': return [...lib('left_arm', 'wave'), ...lib('right_arm', 'wave')];
    case 'nod': return lib('head', 'nod');
    case 'shake_head': return lib('head', 'shake');
    default: return [];
  }
}

function addCycles(joints: JointPose, cycles: PoseCycle[], tMs: number, env: number): JointPose {
  const out = { ...joints };
  for (const c of cycles) {
    const e = [...out[c.joint]] as Euler;
    const w = Math.sin(2 * Math.PI * (tMs / c.periodMs + (c.phase ?? 0)));
    e[c.axis] += env * ((c.bias ?? 0) + c.amplitude * (c.shape === 'half' ? Math.max(0, w) : w));
    out[c.joint] = clampEuler(c.joint, e);
  }
  return out;
}

const ZERO: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };
const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
const rootFor = (j: JointPose): RootTransform => ({ ...ZERO, y: r3(groundOffset(j, ZERO)) });

/** Largest joint travel (m) between two grounded poses. */
export function poseDisplacement(a: JointPose, b: JointPose): number {
  const wa = fk(a, rootFor(a));
  const wb = fk(b, rootFor(b));
  let m = 0;
  for (const j of JOINTS) m = Math.max(m, Math.hypot(wa[j][0] - wb[j][0], wa[j][1] - wb[j][1], wa[j][2] - wb[j][2]));
  return m;
}

/** Target joints for a key: parts the decision model says do not move keep the previous key's joints. */
export function heldTarget(prev: JointPose, key: KeySpec, threshold = 0.5): { joints: JointPose; held: BodyPart[] } {
  const out = { ...key.joints } as JointPose;
  const held: BodyPart[] = [];
  for (const p of BODY_PARTS) {
    const pc = key.changes?.[p];
    if (pc !== undefined && pc < threshold) {
      held.push(p);
      for (const j of PART_JOINTS[p]) out[j] = [...prev[j]] as Euler;
    }
  }
  return { joints: out, held };
}

export function assembleClip(prompt: string, keys: KeySpec[], opts: AssembleOptions = {}): { clip: CompiledClip; held: BodyPart[][]; transitions: number[] } {
  const out: CompiledPoseKey[] = [];
  const push = (tMs: number, joints: JointPose, beatIndex: number, kind: CompiledPoseKey['kind'], easingIn: string | null, role?: CompiledPoseKey['role']) => {
    const prev = out[out.length - 1];
    if (prev && easingIn) prev.easing = easingIn;
    const tt = Math.round(tMs);
    if (prev && tt <= prev.tMs) return;
    out.push({ tMs: tt, beatIndex, joints, root: rootFor(joints), easing: 'linear', kind, ...(role ? { role } : {}) });
  };
  let cur = composePose(DEFAULT_POSE).joints;
  let t = 0;
  push(0, cur, -1, 'rest', null);
  push(LEAD_IN_MS, cur, -1, 'rest', 'linear');
  t = LEAD_IN_MS;
  const transitions: number[] = [];
  const held: BodyPart[][] = [];
  keys.forEach((k, b) => {
    const { joints: target, held: h } = heldTarget(cur, k, opts.changeThreshold ?? 0.5);
    held.push(h);
    const T = transitionMs(k.tempo, poseDisplacement(cur, target));
    transitions.push(T);
    const t0 = t;
    const overshoot = k.easing === 'anticipate_overshoot';
    if (overshoot) {
      push(t0 + T * ANTICIPATION_FRAC, blendJoints(cur, target, -ANTICIPATION_AMOUNT), b, 'anticipation', 'ease_in_out');
      push(t0 + T, blendJoints(cur, target, 1 + OVERSHOOT_AMOUNT), b, 'overshoot', OVERSHOOT_EASING);
      push(out[out.length - 1].tMs + Math.max(120, T * SETTLE_FRAC), target, b, 'pose', 'ease_in_out');
    } else {
      push(t0 + T, target, b, 'pose', BEAT_EASING_TO_KEY[k.easing] ?? 'ease_in_out');
    }
    t = out[out.length - 1].tMs;
    const cyc = cycleSpec(k.cycle).map((c) => ({ ...c, periodMs: c.periodMs * (CYCLE_TEMPO[k.tempo] ?? 1) }));
    if (cyc.length) {
      const maxP = Math.max(...cyc.map((c) => c.periodMs));
      const minP = Math.min(...cyc.map((c) => c.periodMs));
      const reps = CYCLE_REPEATS[k.hold] ?? CYCLE_REPEATS.none;
      const dur = Math.ceil(Math.max(holdMs(k.hold, k.tempo), reps * maxP) / maxP - 1e-9) * maxP;
      const ramp = Math.min(dur / 2, CYCLE_RAMP * maxP);
      const step = minP / 8;
      const hs = t;
      for (let i = 1; i * step < dur - step * 0.5; i++) push(hs + i * step, addCycles(target, cyc, i * step, cycleEnvelope(i * step, dur, ramp)), b, 'hold', 'linear', 'cycle');
      push(hs + dur, target, b, 'hold', 'ease_in_out', 'cycle');
    } else {
      const hold = holdMs(k.hold, k.tempo);
      if (hold > 0) push(t + hold, target, b, 'hold', 'linear');
    }
    t = out[out.length - 1].tMs;
    cur = target;
  });
  push(t + FINAL_SETTLE_MS, cur, Math.max(0, keys.length - 1), 'hold', 'ease_out', 'settle');
  out[out.length - 1].easing = 'linear';
  clearArmPaths(out);

  const med = transitions.length ? [...transitions].sort((a, b) => a - b)[transitions.length >> 1] : 0;
  const lagMs = overlapDelays(Math.min(700, Math.max(300, med)), opts.overlap ?? OVERLAP_LAG);
  const maxLag = Math.max(0, ...Object.values(lagMs));
  if (maxLag > 0) out[out.length - 1].tMs += maxLag + 60;
  const durationMs = out[out.length - 1].tMs;
  const idle = opts.idle ?? IDLE_STRENGTH;
  const id = 'ikclip_' + hashString(JSON.stringify({ p: prompt, k: out.map((k) => [k.tMs, k.joints, k.easing]) }));
  const clip: CompiledClip = { id, prompt, durationMs, keys: out, ...(maxLag ? { lagMs } : {}), ...(idle > 0 ? { idle: { strength: idle, seed: idleSeed(id) } } : {}) };
  return { clip, held, transitions };
}
