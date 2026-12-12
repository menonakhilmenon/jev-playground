// Tiny standalone "engine" for judge fixtures and probes: builds JointTraces from a few hand-placed targets
// (hips position, torso lean, wrist and ankle targets) with 2-bone IK, so bone lengths stay exact.
// Proportions mirror src/humanoid/skeleton.ts (hips 0.95 m, ankle 0.08 m) but this is NOT the production FK and is
// never imported by the judge itself.
import type { HumanoidClip, JointName, JointSample, JointTrace, PoseKey, RootTransform, Vec3 } from '../types.js';
import { JOINTS } from '../types.js';
import { add, dot, len, scale, sub } from './beats.js';

export const SYNTH_BONES = { upperArm: 0.29, foreArm: 0.255, thigh: 0.42, shin: 0.4 } as const;
export const STAND_HIPS: Vec3 = [0, 0.95, 0];

/** Body-local targets (character frame: +X = character's left, +Z = forward). */
export interface SynthPose {
  hips: Vec3;
  /** Torso pitch, degrees; + leans forward. */
  lean?: number;
  lWrist: Vec3;
  rWrist: Vec3;
  lAnkle: Vec3;
  rAnkle: Vec3;
  /** Shifts every joint down by this (m) — for broken fixtures (sinking into the floor). */
  sink?: number;
}

export interface SynthKey { tMs: number; beatIndex: number; pose: SynthPose; root?: Partial<RootTransform>; kind?: PoseKey['kind'] }

export const REST: SynthPose = {
  hips: STAND_HIPS,
  lWrist: [0.22, 0.89, 0],
  rWrist: [-0.22, 0.89, 0],
  lAnkle: [0.095, 0.08, 0],
  rAnkle: [-0.095, 0.08, 0],
};

const norm = (v: Vec3): Vec3 => {
  const l = len(v);
  return l > 1e-9 ? scale(v, 1 / l) : [0, 1, 0];
};

/** 2-bone IK: returns [mid, end]; the end is clamped to reach, so bone lengths are exact. */
export function ik2(a: Vec3, target: Vec3, l1: number, l2: number, pole: Vec3): [Vec3, Vec3] {
  const v = sub(target, a);
  const d = Math.min(l1 + l2 - 1e-4, Math.max(Math.abs(l1 - l2) + 1e-4, len(v)));
  const dir = norm(v);
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  let p = sub(pole, scale(dir, dot(pole, dir)));
  if (len(p) < 1e-6) p = Math.abs(dir[1]) < 0.9 ? sub([0, 1, 0], scale(dir, dir[1])) : [0, 0, 1];
  const mid = add(add(a, scale(dir, along)), scale(norm(p), h));
  return [mid, add(a, scale(dir, d))];
}

/** Body-local joint positions for a pose. */
export function poseJoints(pose: SynthPose): Record<JointName, Vec3> {
  const L = ((pose.lean ?? 0) * Math.PI) / 180;
  const up: Vec3 = [0, Math.cos(L), Math.sin(L)];
  const side: Vec3 = [1, 0, 0];
  const h = pose.hips;
  const at = (u: number, s = 0): Vec3 => add(add(h, scale(up, u)), scale(side, s));
  const chest = at(0.3);
  const lSh = at(0.48, 0.185);
  const rSh = at(0.48, -0.185);
  const lHip: Vec3 = add(h, [0.095, -0.05, 0]);
  const rHip: Vec3 = add(h, [-0.095, -0.05, 0]);
  const [lEl, lWr] = ik2(lSh, pose.lWrist, SYNTH_BONES.upperArm, SYNTH_BONES.foreArm, [0.6, -0.3, -1]);
  const [rEl, rWr] = ik2(rSh, pose.rWrist, SYNTH_BONES.upperArm, SYNTH_BONES.foreArm, [-0.6, -0.3, -1]);
  const [lKn, lAn] = ik2(lHip, pose.lAnkle, SYNTH_BONES.thigh, SYNTH_BONES.shin, [0.15, 0.3, 1]);
  const [rKn, rAn] = ik2(rHip, pose.rAnkle, SYNTH_BONES.thigh, SYNTH_BONES.shin, [-0.15, 0.3, 1]);
  const j: Record<JointName, Vec3> = {
    hips: h, spine: at(0.12), chest, neck: at(0.52), head: at(0.6),
    l_shoulder: lSh, l_elbow: lEl, l_wrist: lWr,
    r_shoulder: rSh, r_elbow: rEl, r_wrist: rWr,
    l_hip: lHip, l_knee: lKn, l_ankle: lAn,
    r_hip: rHip, r_knee: rKn, r_ankle: rAn,
  };
  if (pose.sink) for (const k of JOINTS) j[k] = [j[k][0], j[k][1] - pose.sink, j[k][2]];
  return j;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const smooth = (t: number) => t * t * (3 - 2 * t);

function mixPose(a: SynthPose, b: SynthPose, t: number): SynthPose {
  return {
    hips: lerp3(a.hips, b.hips, t),
    lean: lerp(a.lean ?? 0, b.lean ?? 0, t),
    lWrist: lerp3(a.lWrist, b.lWrist, t),
    rWrist: lerp3(a.rWrist, b.rWrist, t),
    lAnkle: lerp3(a.lAnkle, b.lAnkle, t),
    rAnkle: lerp3(a.rAnkle, b.rAnkle, t),
    sink: lerp(a.sink ?? 0, b.sink ?? 0, t),
  };
}

const ROOT0: RootTransform = { x: 0, y: 0, z: 0, yaw: 0 };

function toWorld(local: Record<JointName, Vec3>, root: RootTransform): Record<JointName, Vec3> {
  const r = (root.yaw * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const out = {} as Record<JointName, Vec3>;
  for (const j of JOINTS) {
    const [x, y, z] = local[j];
    out[j] = [root.x + x * c + z * s, root.y + y, root.z - x * s + z * c];
  }
  return out;
}

/** Samples keys (smoothstep between consecutive keys) at `fps` into a trace + a stub clip (joint Eulers are zero). */
export function synthesize(id: string, prompt: string, keys: SynthKey[], fps = 30): { clip: HumanoidClip; trace: JointTrace } {
  const ks = [...keys].sort((a, b) => a.tMs - b.tMs);
  const durationMs = ks[ks.length - 1].tMs;
  const rootOf = (k: SynthKey): RootTransform => ({ ...ROOT0, ...k.root });
  const zeros = Object.fromEntries(JOINTS.map((j) => [j, [0, 0, 0]])) as Record<JointName, [number, number, number]>;
  const clip: HumanoidClip = {
    id,
    prompt,
    durationMs,
    keys: ks.map((k) => ({ tMs: k.tMs, beatIndex: k.beatIndex, joints: zeros, root: rootOf(k), easing: 'ease_in_out', kind: k.kind ?? (k.beatIndex < 0 ? 'rest' : 'pose') })),
  };
  const n = Math.max(2, Math.ceil((durationMs / 1000) * fps) + 1);
  const samples: JointSample[] = [];
  for (let i = 0; i < n; i++) {
    const t = (durationMs * i) / (n - 1);
    let k = 0;
    while (k < ks.length - 2 && ks[k + 1].tMs <= t) k++;
    const a = ks[k];
    const b = ks[Math.min(k + 1, ks.length - 1)];
    const u = b.tMs > a.tMs ? smooth(Math.min(1, Math.max(0, (t - a.tMs) / (b.tMs - a.tMs)))) : 1;
    const ra = rootOf(a);
    const rb = rootOf(b);
    const root: RootTransform = { x: lerp(ra.x, rb.x, u), y: lerp(ra.y, rb.y, u), z: lerp(ra.z, rb.z, u), yaw: lerp(ra.yaw, rb.yaw, u) };
    samples.push({ t, root, world: toWorld(poseJoints(mixPose(a.pose, b.pose, u)), root) });
  }
  return { clip, trace: { clipId: id, samples } };
}

// ---------------- canned poses ----------------

export const POSES = {
  rest: REST,
  waveUp: { ...REST, rWrist: [-0.4, 1.72, 0.08] as Vec3 },
  waveOut: { ...REST, rWrist: [-0.52, 1.66, 0.08] as Vec3 },
  crouch: { ...REST, hips: [0, 0.55, -0.12] as Vec3, lean: 30, lWrist: [0.2, 0.85, 0.4] as Vec3, rWrist: [-0.2, 0.85, 0.4] as Vec3 },
  sitKneesUp: { ...REST, hips: [0, 0.12, -0.4] as Vec3, lean: -5, lWrist: [0.22, 0.05, -0.55] as Vec3, rWrist: [-0.22, 0.05, -0.55] as Vec3 },
  squat: { ...REST, hips: [0, 0.5, -0.1] as Vec3, lean: 35, lWrist: [0.2, 0.85, 0.45] as Vec3, rWrist: [-0.2, 0.85, 0.45] as Vec3 },
} satisfies Record<string, SynthPose>;
