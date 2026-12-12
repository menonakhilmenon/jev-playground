// Clip transforms for the realism dataset and for reward sanity checks. Pure and seeded (deterministic).
//
// Hard negatives (from real mocap): keyframeClip, compressClip, freezeClip, syncClip.
// Positive augmentation: mirrorClip.
// Easy negatives: randomDecision (sampler over the pose library; no API calls).
// "Fixes" that a realism reward should pay for: bellEasing, staggerClip, microMotion.
import { Quaternion } from 'three';
import {
  BODY_PARTS, EASINGS, HOLDS, JOINTS, ROOT_MOVES, TEMPOS,
  type BeatEasing, type BodyPart, type Euler, type Hold, type HumanoidClip, type JointName, type PoseKey, type RootMove, type SequenceDecision, type Tempo,
} from '../types.js';
import { eulerToQuat, fk, groundOffset, quatToEuler } from '../skeleton.js';
import { mirrorEuler, mirrorJointName, posesFor } from '../poses.js';
import { sampleClip, sampleTrace } from '../sample.js';
import { makeDecision } from '../demo.js';
import type { JointTrace } from '../types.js';

// ---------------- RNG ----------------
export type Rng = () => number;
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
const pick = <T,>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length) % xs.length];
const uni = (rng: Rng, a: number, b: number) => a + (b - a) * rng();

/** Dense ~30 Hz trace of a clip (same sample count rule as the judge: >= 30/s). */
export function denseTrace(clip: HumanoidClip, hz = 30): JointTrace {
  return sampleTrace(clip, Math.max(2, Math.ceil((clip.durationMs / 1000) * hz) + 1));
}

const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const liftOf = (k: PoseKey) => k.root.y - groundOffset(k.joints, ZERO);
const cloneKey = (k: PoseKey): PoseKey => ({ ...k, joints: Object.fromEntries(JOINTS.map((j) => [j, [...k.joints[j]]])) as PoseKey['joints'], root: { ...k.root } });
function withJoints(k: PoseKey, joints: PoseKey['joints']): PoseKey {
  return { ...k, joints, root: { ...k.root, y: groundOffset(joints, ZERO) + liftOf(k) } };
}
function finish(id: string, src: HumanoidClip, keys: PoseKey[]): HumanoidClip {
  return { id, prompt: src.prompt, durationMs: keys[keys.length - 1].tMs, keys };
}

// ---------------- positive augmentation ----------------
export function mirrorClip(clip: HumanoidClip): HumanoidClip {
  const keys = clip.keys.map((k) => {
    const joints = {} as PoseKey['joints'];
    for (const j of JOINTS) joints[mirrorJointName(j)] = mirrorEuler(k.joints[j]);
    return { ...k, joints, root: { ...k.root, x: -k.root.x, yaw: -k.root.yaw } };
  });
  return { ...clip, id: clip.id + '~mirror', keys };
}

// ---------------- hard negatives ----------------
/** Body-frame positions of all joints per key (for extreme-pose selection). */
function keyVectors(clip: HumanoidClip): number[][] {
  return clip.keys.map((k) => {
    const w = fk(k.joints, k.root);
    return JOINTS.flatMap((j) => [w[j][0] - k.root.x, w[j][1], w[j][2] - k.root.z]);
  });
}

/** Indices of the K most "extreme" keys: greedy Douglas-Peucker on joint positions (first and last always kept). */
export function extremeKeys(clip: HumanoidClip, K: number): number[] {
  const P = keyVectors(clip);
  const n = P.length;
  const sel = new Set([0, n - 1]);
  while (sel.size < Math.min(K, n)) {
    const s = [...sel].sort((a, b) => a - b);
    let best = -1, bestD = -1;
    for (let q = 0; q < s.length - 1; q++) {
      const a = s[q], b = s[q + 1];
      for (let i = a + 1; i < b; i++) {
        const u = (i - a) / (b - a);
        let d = 0;
        for (let j = 0; j < P[i].length; j += 3) {
          const dx = P[i][j] - (P[a][j] + (P[b][j] - P[a][j]) * u);
          const dy = P[i][j + 1] - (P[a][j + 1] + (P[b][j + 1] - P[a][j + 1]) * u);
          const dz = P[i][j + 2] - (P[a][j + 2] + (P[b][j + 2] - P[a][j + 2]) * u);
          d = Math.max(d, Math.hypot(dx, dy, dz));
        }
        if (d > bestD) { bestD = d; best = i; }
      }
    }
    if (best < 0) break;
    sel.add(best);
  }
  return [...sel].sort((a, b) => a - b);
}

export const KEY_EASINGS = ['ease_in_out', 'linear', 'ease_out', 'cubic-bezier(0.35, 0, 0.3, 1)'];

/** Keys per clip for keyframing: 4-8, scaled up for clips longer than 6 s (one key per ~0.9 s). */
export function keyCountFor(durationMs: number, rng: Rng): number {
  const base = 4 + Math.floor(rng() * 5);
  return Math.max(base, Math.min(14, Math.round(durationMs / 900)));
}

/** "Keyframed" real clip: its 4-8 extreme poses re-interpolated with our easing functions, optional holds at keys. */
export function keyframeClip(clip: HumanoidClip, rng: Rng): HumanoidClip {
  const idx = extremeKeys(clip, keyCountFor(clip.durationMs, rng));
  const mainEase = pick(rng, KEY_EASINGS);
  const holds = rng() < 0.5;
  const keys: PoseKey[] = [];
  let shift = 0;
  for (const i of idx) {
    const k = cloneKey(clip.keys[i]);
    k.tMs = Math.round(k.tMs + shift);
    k.easing = rng() < 0.7 ? mainEase : pick(rng, KEY_EASINGS);
    keys.push(k);
    if (holds && i !== idx[idx.length - 1] && rng() < 0.5) {
      const h = Math.round(uni(rng, 200, 800));
      shift += h;
      keys.push({ ...cloneKey(k), tMs: k.tMs + h, kind: 'hold' });
      keys[keys.length - 2].easing = 'linear';
    }
  }
  return finish(clip.id + '~keyframe', clip, keys);
}

/** Real clip played `factor` times faster. */
export function compressClip(clip: HumanoidClip, factor = 2): HumanoidClip {
  const keys = clip.keys.map((k) => ({ ...cloneKey(k), tMs: Math.round(k.tMs / factor) }));
  const dedup = keys.filter((k, i) => i === 0 || k.tMs > keys[i - 1].tMs);
  return finish(clip.id + '~compress', clip, dedup);
}

/** Real clip with 1-3 exact frozen holds (0.4-1.2 s) inserted. Returns the inserted hold spans (ms, new timeline). */
export function freezeClip(clip: HumanoidClip, rng: Rng): { clip: HumanoidClip; holds: Array<[number, number]> } {
  const nHolds = 1 + Math.floor(rng() * 3);
  const n = clip.keys.length;
  const at = new Set<number>();
  while (at.size < Math.min(nHolds, n - 2)) at.add(1 + Math.floor(rng() * (n - 2)));
  const keys: PoseKey[] = [];
  const holds: Array<[number, number]> = [];
  let shift = 0;
  clip.keys.forEach((k0, i) => {
    const k = { ...cloneKey(k0), tMs: k0.tMs + shift };
    keys.push(k);
    if (at.has(i)) {
      const h = Math.round(uni(rng, 400, 1200));
      holds.push([k.tMs, k.tMs + h]);
      shift += h;
      keys.push({ ...cloneKey(k), tMs: k.tMs + h, kind: 'hold' });
    }
  });
  return { clip: finish(clip.id + '~freeze', clip, keys), holds };
}

/**
 * All-joints-synchronised retiming: between consecutive extreme keys every joint keeps its own real path, but is
 * re-timed so that all joints share one progress curve (the travel-weighted mean progress). Removes staggered onsets
 * and overlapping action while keeping real poses, paths and segment timing.
 */
export function syncClip(clip: HumanoidClip, rng: Rng): HumanoidClip {
  const idx = extremeKeys(clip, keyCountFor(clip.durationMs, rng));
  const keys = clip.keys.map(cloneKey);
  const Q = clip.keys.map((k) => Object.fromEntries(JOINTS.map((j) => [j, eulerToQuat(k.joints[j], new Quaternion())])) as Record<JointName, Quaternion>);
  for (let s = 0; s < idx.length - 1; s++) {
    const a = idx[s], b = idx[s + 1];
    if (b - a < 2) continue;
    const cum = {} as Record<JointName, number[]>;
    for (const j of JOINTS) {
      const c = [0];
      for (let f = a + 1; f <= b; f++) c.push(c[c.length - 1] + Q[f - 1][j].angleTo(Q[f][j]));
      cum[j] = c;
    }
    const total = (j: JointName) => cum[j][cum[j].length - 1];
    const W = JOINTS.reduce((acc, j) => acc + total(j), 0);
    if (W < 1e-6) continue;
    for (let f = a + 1; f < b; f++) {
      const U = JOINTS.reduce((acc, j) => acc + (total(j) > 1e-9 ? cum[j][f - a] / total(j) : 0) * total(j), 0) / W;
      const joints = {} as PoseKey['joints'];
      for (const j of JOINTS) {
        const tot = total(j);
        if (tot < (1 * Math.PI) / 180) { joints[j] = [...clip.keys[f].joints[j]] as Euler; continue; }
        const target = U * tot;
        const c = cum[j];
        let k = 0;
        while (k < c.length - 2 && c[k + 1] < target) k++;
        const seg = c[k + 1] - c[k];
        const u = seg > 1e-12 ? Math.min(1, Math.max(0, (target - c[k]) / seg)) : 0;
        joints[j] = quatToEuler(new Quaternion().slerpQuaternions(Q[a + k][j], Q[a + k + 1][j], u));
      }
      keys[f] = withJoints(keys[f], joints);
    }
  }
  return finish(clip.id + '~sync', clip, keys);
}

// ---------------- easy negatives: random decision sampler ----------------
export interface SamplerConfig {
  id: string;
  beats: [number, number];
  /** Probability a part changes pose on a beat. */
  change: number;
  tempo?: Tempo;
  easing?: BeatEasing;
  hold?: Hold;
  /** Probability of a root move other than stay. */
  move: number;
}

export const SAMPLER_CONFIGS: SamplerConfig[] = [
  { id: 'mixed', beats: [2, 5], change: 0.5, move: 0.2 },
  { id: 'busy', beats: [3, 6], change: 0.8, move: 0.3 },
  { id: 'calm', beats: [2, 4], change: 0.35, move: 0.1, tempo: 'slow' },
  { id: 'snappy-linear', beats: [2, 5], change: 0.6, move: 0.2, tempo: 'snappy', easing: 'linear' },
  { id: 'eased', beats: [2, 5], change: 0.5, move: 0.2, easing: 'ease_in_out' },
  { id: 'overshoot', beats: [2, 5], change: 0.5, move: 0.2, easing: 'anticipate_overshoot' },
  { id: 'no-holds', beats: [3, 6], change: 0.6, move: 0.2, hold: 'none' },
  { id: 'long-holds', beats: [2, 4], change: 0.5, move: 0.1, hold: 'long' },
  { id: 'travel', beats: [2, 5], change: 0.4, move: 0.7 },
  { id: 'single-beat', beats: [1, 2], change: 0.7, move: 0.1 },
];

export function randomDecision(cfg: SamplerConfig, rng: Rng, prompt = `random ${cfg.id}`): SequenceDecision {
  const nBeats = cfg.beats[0] + Math.floor(rng() * (cfg.beats[1] - cfg.beats[0] + 1));
  const cur: Record<BodyPart, string> = { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' };
  const specs = [];
  for (let b = 0; b < nBeats; b++) {
    let changed = false;
    for (const part of BODY_PARTS) {
      if (rng() < cfg.change * (part === 'legs' ? 0.5 : 1)) { cur[part] = pick(rng, posesFor(part)).name; changed = true; }
    }
    if (!changed) cur.right_arm = pick(rng, posesFor('right_arm')).name;
    specs.push({
      phrase: `beat ${b}`,
      ...cur,
      root: (rng() < cfg.move ? pick(rng, ROOT_MOVES.filter((m) => m !== 'stay')) : 'stay') as RootMove,
      tempo: cfg.tempo && rng() < 0.7 ? cfg.tempo : pick(rng, TEMPOS),
      easing: cfg.easing && rng() < 0.7 ? cfg.easing : pick(rng, EASINGS),
      hold: cfg.hold && rng() < 0.7 ? cfg.hold : pick(rng, HOLDS),
    });
  }
  return makeDecision(prompt, specs);
}

// ---------------- fixes (what a realism reward should pay for) ----------------
/** Re-keys a clip densely (30 Hz, linear) from a per-time pose function. */
export function rekey(clip: HumanoidClip, f: (tMs: number) => { joints: PoseKey['joints']; root: PoseKey['root'] }, hz = 30): HumanoidClip {
  const n = Math.max(2, Math.round((clip.durationMs / 1000) * hz) + 1);
  const keys: PoseKey[] = [];
  for (let i = 0; i < n; i++) {
    const t = Math.round((clip.durationMs * i) / (n - 1));
    const p = f(t);
    keys.push({ tMs: t, beatIndex: sampleClip(clip, t).beatIndex, joints: p.joints, root: p.root, easing: 'linear', kind: 'pose' });
  }
  return { id: clip.id, prompt: clip.prompt, durationMs: clip.durationMs, keys };
}

/** Replaces linear key-to-key interpolation with a bell-shaped ease-in-out (keeps overshoot curves). */
export function bellEasing(clip: HumanoidClip): HumanoidClip {
  return { ...clip, id: clip.id + '~bell', keys: clip.keys.map((k) => ({ ...k, easing: k.easing === 'linear' ? 'ease_in_out' : k.easing })) };
}

/** Default stagger (ms) per joint: proximal leads, distal trails (overlapping action). */
export const STAGGER_MS: Partial<Record<JointName, number>> = {
  spine: 30, chest: 60, neck: 90, head: 140, l_shoulder: 80, r_shoulder: 95, l_elbow: 130, r_elbow: 150, l_wrist: 180, r_wrist: 200,
  l_hip: 10, r_hip: 20, l_knee: 30, r_knee: 45, l_ankle: 50, r_ankle: 65,
};

/** Each joint follows the clip on its own delayed timeline (staggered onsets, follow-through). Extends the clip by the max delay. */
export function staggerClip(clip: HumanoidClip, delays: Partial<Record<JointName, number>> = STAGGER_MS): HumanoidClip {
  const maxD = Math.max(0, ...Object.values(delays).map((d) => d ?? 0));
  const ext: HumanoidClip = { ...clip, durationMs: clip.durationMs + maxD };
  const out = rekey(ext, (t) => {
    const base = sampleClip(clip, t);
    const joints = { ...base.joints };
    for (const j of JOINTS) if (delays[j]) joints[j] = sampleClip(clip, t - delays[j]!).joints[j];
    const lift = base.root.y - groundOffset(base.joints, ZERO);
    return { joints, root: { ...base.root, y: groundOffset(joints, ZERO) + lift } };
  });
  return { ...out, id: clip.id + '~stagger' };
}

const MICRO_DEG: Partial<Record<JointName, number>> = { spine: 1.2, chest: 1.0, neck: 1.5, head: 2.0, l_shoulder: 2.0, r_shoulder: 2.0, l_elbow: 2.5, r_elbow: 2.5, l_wrist: 2.5, r_wrist: 2.5, hips: 0.8 };

/** Adds slow idle micro-motion (breathing/sway, 0.15-0.7 Hz, a few degrees) to the upper body plus a small weight shift. */
export function microMotion(clip: HumanoidClip, seed = 1, scale = 1): HumanoidClip {
  const rng = mulberry32(seed);
  const waves = JOINTS.map(() => [0, 1, 2].map(() => ({ f: uni(rng, 0.15, 0.7), p: uni(rng, 0, Math.PI * 2), a: uni(rng, 0.5, 1) })));
  const sway = { f: uni(rng, 0.2, 0.4), p: uni(rng, 0, 6.28) };
  const out = rekey(clip, (t) => {
    const s = sampleClip(clip, t);
    const ts = t / 1000;
    const joints = { ...s.joints };
    JOINTS.forEach((j, ji) => {
      const amp = (MICRO_DEG[j] ?? 0) * scale;
      if (!amp) return;
      const e = [...joints[j]] as Euler;
      for (let ax = 0; ax < 3; ax++) {
        const w = waves[ji][ax];
        e[ax] += amp * w.a * Math.sin(2 * Math.PI * w.f * ts + w.p) * (ax === 0 ? 1 : 0.6);
      }
      joints[j] = e;
    });
    // weight shift: hips roll + opposite leg compensation keeps feet near their spots
    const roll = 2.5 * scale * Math.sin(2 * Math.PI * sway.f * ts + sway.p);
    joints.hips = [joints.hips[0], joints.hips[1], joints.hips[2] + roll];
    joints.l_hip = [joints.l_hip[0], joints.l_hip[1], joints.l_hip[2] - roll];
    joints.r_hip = [joints.r_hip[0], joints.r_hip[1], joints.r_hip[2] - roll];
    const lift = s.root.y - groundOffset(s.joints, ZERO);
    return { joints, root: { ...s.root, x: s.root.x + 0.015 * scale * Math.sin(2 * Math.PI * sway.f * ts + sway.p), y: groundOffset(joints, ZERO) + lift } };
  });
  return { ...out, id: clip.id + '~micro' };
}
