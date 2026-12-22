// Known-answer clip transforms for the judge meta-benchmark (scripts/judge-bench.ts, docs/judges.md). Each one makes
// a clip measurably worse in ONE way, so a trustworthy judge must prefer the original:
//   naturalness: frozen segments, lockstep timing, jitter, foot sliding, teleporting root, slowed / sped, posed-only keys;
//   prompt:      mirrored / swapped arms (wrong hand), wrong pose for the prompt, a dropped beat.
// Pure and seeded. Generated clips are baked to 30 fps keys first (bakeClip) so a transform applies to exactly what
// is rendered (the sampler's lively / idle / style layers are folded into the keys).
import { JOINTS, type BodyPart, type Euler, type HumanoidClip, type JointName, type PoseKey, type SequenceDecision } from '../types.js';
import { sampleClip } from '../sample.js';
import { mirrorEuler, mirrorJointName } from '../poses.js';
import { compressClip, freezeClip, keyframeClip, mirrorClip, mulberry32, seedOf, syncClip } from '../realism/augment.js';

export { mirrorClip, mulberry32, seedOf };

const cloneJoints = (j: Record<JointName, Euler>) => Object.fromEntries(JOINTS.map((n) => [n, [...j[n]] as Euler])) as Record<JointName, Euler>;

/** Every sampler layer folded into dense linear keys (30 fps). Renders and samples like the source clip. */
export function bakeClip(clip: HumanoidClip, fps = 30, id = `${clip.id}~baked`): HumanoidClip {
  const n = Math.floor((clip.durationMs / 1000) * fps + 1e-6) + 1;
  const keys: PoseKey[] = [];
  for (let k = 0; k < n; k++) {
    const t = Math.min(clip.durationMs, Math.round((k * 1000) / fps));
    if (keys.length && t <= keys[keys.length - 1].tMs) continue;
    const s = sampleClip(clip, t);
    keys.push({ tMs: t, beatIndex: s.beatIndex ?? -1, joints: cloneJoints(s.joints), root: { ...s.root }, easing: 'linear', kind: 'pose' });
  }
  if (keys[keys.length - 1].tMs < clip.durationMs) {
    const s = sampleClip(clip, clip.durationMs);
    keys.push({ tMs: clip.durationMs, beatIndex: s.beatIndex ?? -1, joints: cloneJoints(s.joints), root: { ...s.root }, easing: 'linear', kind: 'pose' });
  }
  return { id, prompt: clip.prompt, durationMs: keys[keys.length - 1].tMs, keys };
}

/** [t0, t1] window of a (baked / mocap) clip, re-based to start at 0. */
export function trimClip(clip: HumanoidClip, t0: number, t1: number, id = `${clip.id}~${t0}-${t1}`): HumanoidClip {
  const keys = clip.keys.filter((k) => k.tMs >= t0 - 1e-6 && k.tMs <= t1 + 1e-6).map((k) => ({ ...k, joints: cloneJoints(k.joints), root: { ...k.root }, tMs: Math.round(k.tMs - t0) }));
  if (keys.length < 2) throw new Error(`trimClip: window ${t0}-${t1} of ${clip.id} has < 2 keys`);
  keys[0].tMs = 0;
  return { id, prompt: clip.prompt, durationMs: keys[keys.length - 1].tMs, keys };
}

function gauss(rng: () => number): number {
  const u = Math.max(1e-9, rng()), v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Per-key angle noise (deg, sigma) on every joint: high-frequency shake. Needs dense keys (bake first). */
export function jitterClip(clip: HumanoidClip, sigmaDeg = 3, seed = 1): HumanoidClip {
  const rng = mulberry32(seed);
  const keys = clip.keys.map((k, i) => {
    if (i === 0 || i === clip.keys.length - 1) return { ...k, joints: cloneJoints(k.joints), root: { ...k.root } };
    const joints = cloneJoints(k.joints);
    for (const j of JOINTS) for (let a = 0; a < 3; a++) joints[j][a] += sigmaDeg * gauss(rng);
    return { ...k, joints, root: { ...k.root }, easing: 'linear' };
  });
  return { ...stripLayers(clip), id: `${clip.id}~jitter`, keys };
}

/** The whole body glides (root drifts sideways and forward) while the legs keep their recorded / posed motion: foot sliding. */
export function footSlideClip(clip: HumanoidClip, ampM = 0.28, periodS = 2.4, driftMps = 0.1): HumanoidClip {
  const keys = clip.keys.map((k) => {
    const t = k.tMs / 1000;
    const yaw = (k.root.yaw * Math.PI) / 180;
    const side = ampM * Math.sin((2 * Math.PI * t) / periodS);
    const fwd = driftMps * t;
    // character's own right = (cos yaw, 0, -sin yaw); forward = (sin yaw, 0, cos yaw)
    const dx = side * Math.cos(yaw) + fwd * Math.sin(yaw);
    const dz = -side * Math.sin(yaw) + fwd * Math.cos(yaw);
    return { ...k, joints: cloneJoints(k.joints), root: { ...k.root, x: k.root.x + dx, z: k.root.z + dz } };
  });
  return { ...stripLayers(clip), id: `${clip.id}~footslide`, keys };
}

/** At `atFrac` of the clip the whole character pops `dx` metres sideways (a teleporting root). */
export function teleportClip(clip: HumanoidClip, atFrac = 0.5, dxM = 0.6): HumanoidClip {
  const at = clip.durationMs * atFrac;
  const keys = clip.keys.map((k) => {
    const yaw = (k.root.yaw * Math.PI) / 180;
    const on = k.tMs >= at ? 1 : 0;
    return { ...k, joints: cloneJoints(k.joints), root: { ...k.root, x: k.root.x + on * dxM * Math.cos(yaw), z: k.root.z - on * dxM * Math.sin(yaw) } };
  });
  return { ...stripLayers(clip), id: `${clip.id}~teleport`, keys };
}

const ARM: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
/** The arms trade motions (each mirrored onto the other side); torso, head and legs unchanged: the wrong hand does the gesture. */
export function swapArmsClip(clip: HumanoidClip): HumanoidClip {
  const keys = clip.keys.map((k) => {
    const joints = cloneJoints(k.joints);
    for (const j of ARM) joints[mirrorJointName(j)] = mirrorEuler(k.joints[j]);
    return { ...k, joints, root: { ...k.root } };
  });
  return { ...stripLayers(clip), id: `${clip.id}~swaparms`, keys };
}

/** Played at half speed (twice as long). */
export function slowClip(clip: HumanoidClip, factor = 2): HumanoidClip {
  return { ...stripLayers(clip), id: `${clip.id}~slow`, durationMs: Math.round(clip.durationMs * factor), keys: clip.keys.map((k) => ({ ...k, tMs: Math.round(k.tMs * factor) })) };
}
/** Played at double speed. */
export function fastClip(clip: HumanoidClip, factor = 2): HumanoidClip {
  return { ...compressClip(stripLayers(clip), factor), id: `${clip.id}~fast` };
}
/** 1-3 dead frozen holds (0.4-1.2 s) inserted. */
export function frozenClip(clip: HumanoidClip, seed = 1): HumanoidClip {
  return { ...freezeClip(stripLayers(clip), mulberry32(seed)).clip, id: `${clip.id}~frozen` };
}
/** Every joint re-timed onto one shared progress curve between extremes (no overlap / stagger). */
export function lockstepClip(clip: HumanoidClip, seed = 1): HumanoidClip {
  return { ...syncClip(stripLayers(clip), mulberry32(seed)), id: `${clip.id}~lockstep` };
}
/** Only its 4-8 extreme poses, re-interpolated with our easing curves (a posed-keyframe version of real motion). */
export function posedKeysClip(clip: HumanoidClip, seed = 1): HumanoidClip {
  return { ...keyframeClip(stripLayers(clip), mulberry32(seed)), id: `${clip.id}~posed` };
}

function stripLayers(clip: HumanoidClip): HumanoidClip {
  return { id: clip.id, prompt: clip.prompt, durationMs: clip.durationMs, keys: clip.keys };
}

// ---------------- decision-level breakage (generated clips) ----------------

const ARM_ACTIVE = new Set(['wave', 'raise_overhead', 'point_forward', 'point_side', 'point_back', 'reach_forward', 'fist_pump', 'salute', 'beckon', 'hand_to_ear', 'arm_out_side', 'swing_forward', 'swing_back', 'scratch_head']);
const ARM_CLOSED = new Set(['hand_on_hip', 'cross_chest', 'cover_face', 'shrug', 'clap', 'hand_to_mouth', 'hand_on_chin', 'hand_to_forehead']);
const LEG_SPECIAL = new Set(['crouch', 'squat', 'kneel_left', 'kneel_right', 'sit', 'jump_tuck', 'lunge_left', 'lunge_right', 'tiptoe', 'kick_right', 'march']);

/** Replacement that does not perform the requested pose; undefined when the part is at rest / neutral. */
export function wrongPoseFor(part: BodyPart, pose: string): string | undefined {
  if (part === 'left_arm' || part === 'right_arm') {
    if (ARM_ACTIVE.has(pose)) return 'cross_chest';
    if (ARM_CLOSED.has(pose)) return 'raise_overhead';
    return undefined;
  }
  if (part === 'spine') return pose === 'bow' || pose === 'slump' || pose === 'lean_forward' ? 'proud_chest' : undefined;
  if (part === 'legs') return LEG_SPECIAL.has(pose) ? 'stand' : undefined;
  return undefined;
}

/** The decision with every salient pose replaced by one that does not perform the request (undefined: nothing salient). */
export function wrongPoseDecision(d: SequenceDecision): SequenceDecision | undefined {
  let changed = 0;
  const beats = d.beats.map((b) => {
    const poses = { ...b.poses };
    for (const part of Object.keys(poses) as BodyPart[]) {
      const w = wrongPoseFor(part, poses[part]);
      if (w) { poses[part] = w; changed++; }
    }
    return { ...b, poses, segment: undefined, alternate: undefined, customPoses: undefined, cycles: undefined } as typeof b;
  });
  return changed ? { ...d, beats } : undefined;
}

/** The decision without beat k (indices renumbered). Needs >= 2 beats. */
export function dropBeatDecision(d: SequenceDecision, k: number): SequenceDecision | undefined {
  if (d.beats.length < 2 || k < 0 || k >= d.beats.length) return undefined;
  const keep = d.beats.filter((_, i) => i !== k);
  const planBeats = d.plan.beats.filter((_, i) => i !== k).map((b, i) => ({ ...b, index: i }));
  const script = d.plan.script ? { ...d.plan.script, beats: d.plan.script.beats.filter((_, i) => i !== k) } : undefined;
  const anchor = (d.plan as { anchor?: { beats?: unknown[] } }).anchor;
  return {
    ...d,
    plan: { ...d.plan, beats: planBeats, ...(script ? { script } : {}), ...(anchor?.beats ? { anchor: { ...anchor, beats: anchor.beats.filter((_, i) => i !== k) } } : {}) },
    beats: keep.map((b, i) => ({ ...b, beatIndex: i })),
  } as SequenceDecision;
}
