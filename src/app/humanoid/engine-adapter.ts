/// <reference types="vite/client" />
// The ONE place the humanoid demo page touches the System 0 engine.
//
// Real engine (expected exports, picked up automatically once the files exist):
//   src/humanoid/rig.ts     -> buildMannequin(opts?) => Rig {root: Group, ...} ; applyPose(rig, joints, root) ; optional highlight(rig, part|null)
//   src/humanoid/compile.ts -> compileClip(decision) => HumanoidClip   (only used by the in-browser mock backend)
//   src/humanoid/sample.ts -> sampleClip(clip, tMs) => { joints, root } ; beatTimes(clip)
// Each module is loaded with import.meta.glob, so a missing file resolves to `{}` at build time and the
// placeholder below is used instead. Rig and sampler are swapped independently.
import * as THREE from 'three';
import { BODY_PARTS, JOINTS, type BodyPart, type Euler, type HumanoidClip, type JointName, type PoseKey, type RootTransform, type SequenceDecision } from '../../humanoid/types';

/** `eyes` = [yaw, pitch] deg relative to the head (the liveliness gaze layer; absent = straight ahead). */
export interface SampledPose { joints: Record<JointName, Euler>; root: RootTransform; eyes?: [number, number]; shoulders?: [number, number] }
export interface BeatSpan { beatIndex: number; startMs: number; endMs: number }

export interface Mannequin {
  readonly object: THREE.Object3D;
  readonly engine: { rig: 'real' | 'placeholder'; sampler: 'real' | 'placeholder' };
  apply(pose: SampledPose): void;
  /** Tint the meshes of one body part (null clears). */
  highlight(part: BodyPart | null): void;
}

interface RigModule {
  buildMannequin(opts?: { castShadow?: boolean }): unknown;
  applyPose(rig: unknown, joints: Record<JointName, Euler>, root: RootTransform, eyes?: [number, number], shoulders?: [number, number]): void;
  highlight?(rig: unknown, part: BodyPart | null): void;
}
interface SampleModule {
  sampleClip(clip: HumanoidClip, tMs: number): SampledPose;
  beatTimes(clip: HumanoidClip): unknown;
}
interface CompileModule { compileClip(decision: SequenceDecision): HumanoidClip }

const rigMod = Object.values(import.meta.glob<RigModule>('../../humanoid/rig.ts', { eager: true }))[0];
const sampleMod = Object.values(import.meta.glob<SampleModule>('../../humanoid/sample.ts', { eager: true }))[0];
const compileMod = Object.values(import.meta.glob<CompileModule>('../../humanoid/compile.ts', { eager: true }))[0];
const realRig = typeof rigMod?.buildMannequin === 'function' && typeof rigMod.applyPose === 'function' ? rigMod : undefined;
const realSampler = typeof sampleMod?.sampleClip === 'function' ? sampleMod : undefined;

export const JOINT_PART: Record<JointName, BodyPart> = {
  hips: 'spine', spine: 'spine', chest: 'spine', neck: 'head', head: 'head',
  l_shoulder: 'left_arm', l_elbow: 'left_arm', l_wrist: 'left_arm',
  r_shoulder: 'right_arm', r_elbow: 'right_arm', r_wrist: 'right_arm',
  l_hip: 'legs', l_knee: 'legs', l_ankle: 'legs', r_hip: 'legs', r_knee: 'legs', r_ankle: 'legs',
};

/** Map a free-form name (part, joint, "left arm", "torso"...) to a body part. */
export function partFromName(name: string | undefined): BodyPart | null {
  if (!name) return null;
  const n = name.toLowerCase().replace(/[\s-]+/g, '_');
  if ((BODY_PARTS as readonly string[]).includes(n)) return n as BodyPart;
  if ((JOINTS as readonly string[]).includes(n)) return JOINT_PART[n as JointName];
  if (/left_?(arm|hand|elbow|wrist|shoulder)/.test(n)) return 'left_arm';
  if (/right_?(arm|hand|elbow|wrist|shoulder)/.test(n)) return 'right_arm';
  if (/leg|knee|foot|feet|ankle|hip(?!s)|stance/.test(n)) return 'legs';
  if (/head|neck|face|gaze/.test(n)) return 'head';
  if (/spine|torso|chest|back|hips|waist|posture/.test(n)) return 'spine';
  return null;
}

// ------------------------------------------------------------------------------------------------
// Public API used by the page
// ------------------------------------------------------------------------------------------------
export function engineInfo(): { rig: 'real' | 'placeholder'; sampler: 'real' | 'placeholder' } {
  return { rig: realRig ? 'real' : 'placeholder', sampler: realSampler ? 'real' : 'placeholder' };
}

export function createMannequin(): Mannequin {
  const engine = engineInfo();
  if (realRig) {
    const rig = realRig.buildMannequin({ castShadow: true });
    const object = rigObject(rig);
    const tint = makeTinter(object);
    return {
      object, engine,
      apply: (p) => realRig.applyPose(rig, p.joints, p.root, p.eyes, p.shoulders),
      highlight: (part) => (realRig.highlight ? realRig.highlight(rig, part) : tint(part)),
    };
  }
  return placeholderMannequin(engine);
}

export function sampleClip(clip: HumanoidClip, tMs: number): SampledPose {
  return realSampler ? realSampler.sampleClip(clip, tMs) : placeholderSample(clip, tMs);
}

/** Real System 0 compiler if present (mock backend uses it so mock clips match the real rig's joint conventions). */
export function compileWithEngine(decision: SequenceDecision): HumanoidClip | undefined {
  try { return compileMod?.compileClip?.(decision); } catch (err) { console.warn('compileClip failed, using mock compiler', err); return undefined; }
}

export function beatSpans(clip: HumanoidClip): BeatSpan[] {
  if (realSampler?.beatTimes) {
    const norm = normalizeBeatTimes(realSampler.beatTimes(clip), clip);
    if (norm.length) return norm;
  }
  return placeholderBeatSpans(clip);
}

// ------------------------------------------------------------------------------------------------
// Helpers that also work with the real rig
// ------------------------------------------------------------------------------------------------
function rigObject(rig: unknown): THREE.Object3D {
  if (rig instanceof THREE.Object3D) return rig;
  const r = rig as Record<string, unknown>;
  for (const k of ['root', 'object', 'group', 'scene', 'mesh', 'model']) if (r?.[k] instanceof THREE.Object3D) return r[k] as THREE.Object3D;
  throw new Error('engine-adapter: buildMannequin() did not return an Object3D (or {root|object|group})');
}

/** Generic highlight: tint every mesh whose userData.part, or nearest ancestor joint name, maps to the part. */
function makeTinter(root: THREE.Object3D): (part: BodyPart | null) => void {
  const original = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const partOf = (o: THREE.Object3D): BodyPart | null => {
    for (let cur: THREE.Object3D | null = o; cur; cur = cur.parent) {
      const p = (cur.userData?.part as string | undefined) ?? cur.name;
      const hit = partFromName(p);
      if (hit) return hit;
      if (cur === root) break;
    }
    return null;
  };
  return (part) => {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (original.has(m)) { m.material = original.get(m)!; original.delete(m); }
      if (part && partOf(m) === part) {
        original.set(m, m.material);
        const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((mat) => {
          const c = mat.clone() as THREE.MeshStandardMaterial;
          if (c.emissive) { c.emissive.set(HIGHLIGHT); c.emissiveIntensity = 0.85; }
          if (c.color) c.color.lerp(new THREE.Color(HIGHLIGHT), 0.55);
          return c;
        });
        m.material = Array.isArray(m.material) ? mats : mats[0]!;
      }
    });
  };
}

const HIGHLIGHT = 0xff5a3c;

function normalizeBeatTimes(raw: unknown, clip: HumanoidClip): BeatSpan[] {
  if (!Array.isArray(raw) || !raw.length) return [];
  if (typeof raw[0] === 'number') {
    const nums = raw as number[];
    const nBeats = new Set(clip.keys.filter((k) => k.beatIndex >= 0).map((k) => k.beatIndex)).size;
    const bounds = nums.length === nBeats + 1 ? nums : [...nums, clip.durationMs];
    return bounds.slice(0, -1).map((s, i) => ({ beatIndex: i, startMs: s, endMs: bounds[i + 1]! }));
  }
  return (raw as Record<string, number>[]).map((o, i) => ({
    beatIndex: o.beatIndex ?? o.index ?? o.beat ?? i,
    startMs: o.startMs ?? o.start ?? o.t0 ?? o.from ?? 0,
    endMs: o.endMs ?? o.end ?? o.t1 ?? o.to ?? clip.durationMs,
  }));
}

// ------------------------------------------------------------------------------------------------
// PLACEHOLDER: replace with src/humanoid/rig.ts + sample.ts
// (Only used while those modules do not exist. Simple primitive figure, linear joint interpolation.)
// ------------------------------------------------------------------------------------------------
const DEG = Math.PI / 180;
const ZERO: Euler = [0, 0, 0];

function placeholderMannequin(engine: Mannequin['engine']): Mannequin {
  const root = new THREE.Group();
  root.name = 'mannequin';
  const skin = new THREE.MeshStandardMaterial({ color: 0xc9d1de, roughness: 0.55, metalness: 0.05 });
  const joint = new THREE.MeshStandardMaterial({ color: 0x8792a6, roughness: 0.5, metalness: 0.1 });
  const accent = new THREE.MeshStandardMaterial({ color: 0x338ced, roughness: 0.4 });
  const bones = {} as Record<JointName, THREE.Object3D>;
  const mk = (name: JointName, parent: THREE.Object3D, x: number, y: number, z = 0) => {
    const o = new THREE.Group();
    o.name = name;
    o.userData.part = JOINT_PART[name];
    o.position.set(x, y, z);
    parent.add(o);
    bones[name] = o;
    return o;
  };
  const mesh = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, y = 0, z = 0, scale?: [number, number, number]) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(0, y, z);
    if (scale) m.scale.set(...scale);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const limb = (parent: THREE.Object3D, len: number, r: number) => mesh(parent, new THREE.CapsuleGeometry(r, Math.max(0.01, len - 2 * r), 6, 14), skin, -len / 2);
  const ball = (parent: THREE.Object3D, r: number) => mesh(parent, new THREE.SphereGeometry(r, 18, 12), joint);

  const hips = mk('hips', root, 0, 0.95);
  mesh(hips, new THREE.CapsuleGeometry(0.11, 0.1, 6, 16), skin, -0.01, 0, [1.25, 1, 0.8]).rotation.z = Math.PI / 2;
  const spine = mk('spine', hips, 0, 0.1);
  mesh(spine, new THREE.CapsuleGeometry(0.1, 0.08, 6, 16), skin, 0.08, 0, [1.15, 1, 0.75]);
  const chest = mk('chest', spine, 0, 0.2);
  mesh(chest, new THREE.CapsuleGeometry(0.14, 0.12, 6, 16), skin, 0.1, 0, [1.2, 1, 0.72]);
  mesh(chest, new THREE.BoxGeometry(0.06, 0.06, 0.02), accent, 0.12, 0.11); // chest badge shows facing
  const neck = mk('neck', chest, 0, 0.24);
  mesh(neck, new THREE.CylinderGeometry(0.04, 0.05, 0.1, 12), joint, 0.03);
  const head = mk('head', neck, 0, 0.09);
  mesh(head, new THREE.SphereGeometry(0.105, 24, 18), skin, 0.1, 0, [0.92, 1.1, 1]);
  mesh(head, new THREE.BoxGeometry(0.12, 0.035, 0.03), accent, 0.12, 0.09); // visor shows gaze
  for (const side of [1, -1] as const) {
    const p = side > 0 ? 'l' : 'r';
    const sh = mk(`${p}_shoulder`, chest, 0.2 * side, 0.18);
    ball(sh, 0.055); limb(sh, 0.28, 0.045);
    const el = mk(`${p}_elbow`, sh, 0, -0.28);
    ball(el, 0.042); limb(el, 0.25, 0.038);
    const wr = mk(`${p}_wrist`, el, 0, -0.25);
    mesh(wr, new THREE.SphereGeometry(0.05, 14, 10), skin, -0.05, 0, [0.8, 1.15, 0.55]);
    const hp = mk(`${p}_hip`, hips, 0.1 * side, -0.05);
    ball(hp, 0.065); limb(hp, 0.43, 0.06);
    const kn = mk(`${p}_knee`, hp, 0, -0.43);
    ball(kn, 0.055); limb(kn, 0.41, 0.05);
    const an = mk(`${p}_ankle`, kn, 0, -0.41);
    mesh(an, new THREE.BoxGeometry(0.09, 0.06, 0.22), skin, -0.03, 0.05);
  }
  const tint = makeTinter(root);
  return {
    object: root, engine,
    apply({ joints, root: rt }) {
      for (const j of JOINTS) {
        const e = joints[j] ?? ZERO;
        bones[j].rotation.set(e[0] * DEG, e[1] * DEG, e[2] * DEG, 'XYZ');
      }
      root.position.set(rt.x, rt.y, rt.z);
      root.rotation.y = rt.yaw * DEG;
    },
    highlight: tint,
  };
}

function bezier(x1: number, y1: number, x2: number, y2: number): (u: number) => number {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (t: number) => ((ax * t + bx) * t + cx) * t;
  return (u) => {
    let lo = 0, hi = 1, t = u;
    for (let i = 0; i < 24; i++) { const x = X(t); if (Math.abs(x - u) < 1e-4) break; if (x < u) lo = t; else hi = t; t = (lo + hi) / 2; }
    return ((ay * t + by) * t + cy) * t;
  };
}

export function easingFn(name: string): (u: number) => number {
  const m = /cubic-bezier\(([^)]+)\)/.exec(name);
  if (m) { const [a, b, c, d] = m[1]!.split(',').map(Number); return bezier(a!, b!, c!, d!); }
  switch (name.replace(/-/g, '_')) {
    case 'ease_in_out': return bezier(0.42, 0, 0.58, 1);
    case 'ease_out': return bezier(0, 0, 0.58, 1);
    case 'ease_in': return bezier(0.42, 0, 1, 1);
    case 'anticipate_overshoot': return bezier(0.36, -0.3, 0.3, 1.3);
    default: return (u) => u;
  }
}

function placeholderSample(clip: HumanoidClip, tMs: number): SampledPose {
  const keys = clip.keys;
  if (!keys.length) return { joints: Object.fromEntries(JOINTS.map((j) => [j, ZERO])) as Record<JointName, Euler>, root: { x: 0, y: 0, z: 0, yaw: 0 } };
  let i = 0;
  while (i < keys.length - 1 && keys[i + 1]!.tMs <= tMs) i++;
  const a = keys[i]!, b: PoseKey = keys[Math.min(i + 1, keys.length - 1)]!;
  const span = b.tMs - a.tMs;
  const u = span > 0 ? easingFn(a.easing)(Math.max(0, Math.min(1, (tMs - a.tMs) / span))) : 0;
  const lerp = (x: number, y: number) => x + (y - x) * u;
  const joints = {} as Record<JointName, Euler>;
  for (const j of JOINTS) {
    const ja = a.joints[j] ?? ZERO, jb = b.joints[j] ?? ZERO;
    joints[j] = [lerp(ja[0], jb[0]), lerp(ja[1], jb[1]), lerp(ja[2], jb[2])];
  }
  const root = { x: lerp(a.root.x, b.root.x), y: lerp(a.root.y, b.root.y), z: lerp(a.root.z, b.root.z), yaw: lerp(a.root.yaw, b.root.yaw) };
  return { joints, root };
}

function placeholderBeatSpans(clip: HumanoidClip): BeatSpan[] {
  const last = new Map<number, number>();
  for (const k of clip.keys) if (k.beatIndex >= 0) last.set(k.beatIndex, Math.max(last.get(k.beatIndex) ?? 0, k.tMs));
  const idx = [...last.keys()].sort((a, b) => a - b);
  let prev = 0;
  return idx.map((b) => { const s = { beatIndex: b, startMs: prev, endMs: last.get(b)! }; prev = s.endMs; return s; });
}
