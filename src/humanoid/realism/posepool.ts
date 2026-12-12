// Pool of real mocap poses (bone directions, yaw removed) for the nearest-real-pose feature.
// Pure; serialisable to data/realism/pose-pool.json. Entries carry their source clip so real clips can be scored
// leave-one-clip-out (no leakage of a clip's own frames).
import type { JointSample, Vec3 } from '../types.js';
import { BONES, boneDirections } from '../mocap/stats.js';

export interface PosePool {
  bones: number;
  /** Source clip ids (mirrored copies share their source's id). */
  sources: string[];
  /** Per entry: index into sources. */
  src: number[];
  /** Flattened unit bone directions, entries x bones x 3. */
  dirs: number[];
}

export function poseDescriptor(s: JointSample): Vec3[] {
  return boneDirections(s.world, s.root.yaw);
}

const angleOf = (a: Vec3[], pool: PosePool, e: number) => {
  let sum = 0;
  const B = pool.bones;
  for (let b = 0; b < B; b++) {
    const o = (e * B + b) * 3;
    const d = Math.min(1, Math.max(-1, a[b][0] * pool.dirs[o] + a[b][1] * pool.dirs[o + 1] + a[b][2] * pool.dirs[o + 2]));
    sum += Math.acos(d);
  }
  return (sum / B) * (180 / Math.PI);
};

/** Mean bone-direction angle (deg) to the nearest pool pose (searched by summed cosine), skipping excludeSource. */
export function nearestPoseDistance(pool: PosePool, desc: Vec3[], excludeSource?: string): number {
  const ex = excludeSource !== undefined ? pool.sources.indexOf(excludeSource) : -1;
  const B = pool.bones;
  const n = pool.src.length;
  let best = -1, bestDot = -Infinity;
  for (let e = 0; e < n; e++) {
    if (pool.src[e] === ex) continue;
    let s = 0;
    const o = e * B * 3;
    for (let b = 0; b < B; b++) {
      const k = o + b * 3;
      s += desc[b][0] * pool.dirs[k] + desc[b][1] * pool.dirs[k + 1] + desc[b][2] * pool.dirs[k + 2];
    }
    if (s > bestDot) { bestDot = s; best = e; }
  }
  return best < 0 ? 0 : angleOf(desc, pool, best);
}

/** Builds a pool from per-source sample lists, keeping a frame only if it is > dedupeDeg from every kept frame of the same source. */
export function buildPosePool(items: Array<{ source: string; samples: JointSample[] }>, dedupeDeg = 4): PosePool {
  const pool: PosePool = { bones: BONES.length, sources: [], src: [], dirs: [] };
  for (const it of items) {
    let si = pool.sources.indexOf(it.source);
    if (si < 0) { si = pool.sources.length; pool.sources.push(it.source); }
    const tmp: PosePool = { bones: pool.bones, sources: [], src: [], dirs: [] };
    let kept = 0;
    for (const s of it.samples) {
      const d = poseDescriptor(s);
      let near = Infinity;
      for (let e = 0; e < kept && near > dedupeDeg; e++) near = Math.min(near, angleOf(d, tmp, e));
      if (near <= dedupeDeg) continue;
      kept++;
      for (const v of d) tmp.dirs.push(v[0], v[1], v[2]);
      pool.src.push(si);
      for (const v of d) pool.dirs.push(Math.round(v[0] * 100) / 100, Math.round(v[1] * 100) / 100, Math.round(v[2] * 100) / 100);
    }
  }
  return pool;
}
