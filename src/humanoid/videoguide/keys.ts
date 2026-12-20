// Video-guided motion, step 3: dense per-frame motion -> keyframes (code-only), and clip assembly.
//   - holds: stretches where the body is nearly still (mean joint speed < HOLD_SPEED for >= HOLD_MIN_MS) give a key at
//     their start and end;
//   - peaks: a greedy Douglas-Peucker in time over the whole-body joint trajectory (world positions, root travel
//     included): the frame worst reproduced by easing between the current keys becomes a key, snapped to the nearest
//     local speed minimum within SNAP_MS (an extreme / direction reversal), until every frame is within tolM;
//   - easing per segment: a cubic-bezier fitted to the observed progress between the two keys (so a key the motion
//     passes through does not stop dead, and a settle eases in);
//   - optional beat alignment: key times within tolMs of a beat grid snap onto it (music videos; off by default).
// The clip is an ordinary CompiledClip: the engine's sampler adds the in-betweens, overlap lag and idle layer, and
// the anatomy projection (generated clips are projected at sample time). Direct playback (variant D) keeps every frame.
// Pure.
import { JOINTS, type BodyPart, type Euler, type JointName, type RootTransform } from '../types.js';
import { fk } from '../skeleton.js';
import { keyEasing, overlapDelays, OVERLAP_LAG } from '../sample.js';
import { idleSeed } from '../idle.js';
import { hashString, type CompiledClip, type CompiledPoseKey } from '../compile.js';
import type { MotionFrame, VideoMotion } from './motion.js';

export const HOLD_SPEED = 0.15; // m/s, fastest joint
export const HOLD_MIN_MS = 200;
export const SNAP_MS = 90;
export const KEY_TOL_M = 0.10; // worst joint
/** Key budget: MediaPipe jitter never lets a worst-joint tolerance converge, so keys are also capped per second
 *  (3/s costs +0.2 deg vs every frame on the GT set; docs/video-guided.md). */
export const MAX_KEYS_PER_SEC = 3;
export const MIN_KEY_GAP_MS = 250;
export const PEAK_WIN_MS = 400;
export const PEAK_DROP = 0.4;

export function poseVector(f: Pick<MotionFrame, 'joints' | 'root'>): number[] {
  const w = fk(f.joints, f.root);
  return JOINTS.flatMap((j) => w[j]);
}

/** Largest joint distance (m) between two pose vectors (a single moving limb is not diluted by the still body). */
const dist = (a: number[], b: number[]) => {
  let m = 0;
  for (let i = 0; i < a.length; i += 3) m = Math.max(m, Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]));
  return m;
};

/** Fastest-joint speed (m/s) per frame, lightly smoothed. */
export function speedCurve(vecs: number[][], tMs: number[]): number[] {
  const n = vecs.length;
  const raw = vecs.map((v, i) => {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const dt = (tMs[b] - tMs[a]) / 1000;
    return dt > 0 ? dist(vecs[a], vecs[b]) / dt : 0;
  });
  return raw.map((_, i) => {
    let s = 0, c = 0;
    for (let k = -2; k <= 2; k++) if (raw[i + k] !== undefined) (s += raw[i + k]), c++;
    return s / c;
  });
}

export interface KeyPick { index: number; tMs: number; kind: 'pose' | 'hold' }
export interface KeyOptions { tolM?: number; holdSpeed?: number; holdMinMs?: number; snapMs?: number; minGapMs?: number; maxKeys?: number; maxKeysPerSec?: number }

const DEFAULT_EASE = 'ease_in_out';

/** Joint-space vector (Euler degrees + root position in cm), the space the engine interpolates in. */
export function jointVector(f: Pick<MotionFrame, 'joints' | 'root'>): number[] {
  return [...JOINTS.flatMap((j) => f.joints[j]), 100 * f.root.x, 100 * f.root.y, 100 * f.root.z, f.root.yaw];
}

function frameAt(fa: MotionFrame, fb: MotionFrame, u: number): Pick<MotionFrame, 'joints' | 'root'> {
  const joints = {} as Record<JointName, Euler>;
  for (const j of JOINTS) joints[j] = fa.joints[j].map((x, i) => x + (fb.joints[j][i] - x) * u) as Euler;
  const r = fa.root, q = fb.root;
  return { joints, root: { x: r.x + (q.x - r.x) * u, y: r.y + (q.y - r.y) * u, z: r.z + (q.z - r.z) * u, yaw: r.yaw + (q.yaw - r.yaw) * u } };
}

/** Reproduction error (worst joint, m) of frame k when the engine eases (joint space) from key a to key b. */
function segErr(fr: MotionFrame[], vecs: number[][], a: number, b: number, k: number, easing = DEFAULT_EASE): number {
  const u = keyEasing(easing)((fr[k].tMs - fr[a].tMs) / Math.max(1, fr[b].tMs - fr[a].tMs));
  return dist(poseVector(frameAt(fr[a], fr[b], u)), vecs[k]);
}

/** Code-only key selection (holds + peaks), returned in time order. */
export function selectKeys(motion: VideoMotion, opts: KeyOptions = {}): KeyPick[] {
  const fr = motion.frames;
  const n = fr.length;
  if (n <= 2) return fr.map((f, i) => ({ index: i, tMs: f.tMs, kind: 'pose' }));
  const tMs = fr.map((f) => f.tMs);
  const vecs = fr.map(poseVector);
  const speed = speedCurve(vecs, tMs);
  const tol = opts.tolM ?? KEY_TOL_M;
  const minGap = opts.minGapMs ?? MIN_KEY_GAP_MS;
  const kinds = new Map<number, KeyPick['kind']>([[0, 'pose'], [n - 1, 'pose']]);
  // holds
  const hs = opts.holdSpeed ?? HOLD_SPEED;
  for (let i = 0; i < n; ) {
    if (speed[i] >= hs) { i++; continue; }
    let j = i;
    while (j < n && speed[j] < hs) j++;
    if (tMs[j - 1] - tMs[i] >= (opts.holdMinMs ?? HOLD_MIN_MS)) {
      if (!kinds.has(i)) kinds.set(i, 'pose');
      kinds.set(j - 1, 'hold');
    }
    i = j;
  }
  // local speed minima (extremes) for snapping
  const minima = new Set<number>();
  for (let i = 1; i < n - 1; i++) if (speed[i] <= speed[i - 1] && speed[i] < speed[i + 1]) minima.add(i);
  // peaks: clear stops of the motion (a speed minimum below PEAK_DROP x the fastest speed within +-PEAK_WIN_MS)
  const tooCloseTo = (c: number) => [...kinds.keys()].some((x) => Math.abs(tMs[x] - tMs[c]) < minGap);
  for (const m of [...minima].sort((a, b) => speed[a] - speed[b])) {
    let mx = 0;
    for (let k = 0; k < n; k++) if (Math.abs(tMs[k] - tMs[m]) <= PEAK_WIN_MS) mx = Math.max(mx, speed[k]);
    if (mx > 2 * hs && speed[m] < PEAK_DROP * mx && !kinds.has(m) && !tooCloseTo(m)) kinds.set(m, 'pose');
  }
  const snap = (k: number) => {
    let best = k, bs = Infinity;
    for (const m of minima) if (Math.abs(tMs[m] - tMs[k]) <= (opts.snapMs ?? SNAP_MS) && speed[m] < bs) (best = m), (bs = speed[m]);
    return best;
  };
  const spanS = (tMs[n - 1] - tMs[0]) / 1000;
  const maxKeys = opts.maxKeys ?? Math.max(4, Math.min(Math.ceil(n / 2), Math.round((opts.maxKeysPerSec ?? MAX_KEYS_PER_SEC) * spanS)));
  // greedy refinement: add the worst-fit frame (snapped to a nearby speed minimum) until every segment is within tol;
  // frames closer than minGap to an existing key are never keys (the engine wants beats of a sensible length)
  for (let guard = 0; guard < n && kinds.size < maxKeys; guard++) {
    const keys = [...kinds.keys()].sort((a, b) => a - b);
    const tooClose = (c: number) => keys.some((x) => Math.abs(tMs[x] - tMs[c]) < minGap);
    let worst = -1, we = tol;
    for (let s = 0; s + 1 < keys.length; s++) {
      const a = keys[s], b = keys[s + 1];
      for (let k = a + 1; k < b; k++) {
        if (tooClose(k)) continue;
        const e = segErr(fr, vecs, a, b, k);
        if (e > we) (we = e), (worst = k);
      }
    }
    if (worst < 0) break;
    const k = snap(worst);
    kinds.set(kinds.has(k) || tooClose(k) ? worst : k, 'pose');
  }
  return [...kinds.entries()].sort((a, b) => a[0] - b[0]).map(([index, kind]) => ({ index, tMs: tMs[index], kind }));
}

const BEZ = [0, 0.2, 0.42, 0.6, 0.8, 1];
const BEZ_Y = [-0.1, 0, 0.3, 0.7, 1, 1.1];
let bezGrid: string[] | undefined;
function bezierGrid(): string[] {
  if (bezGrid) return bezGrid;
  const out: string[] = [];
  for (const x1 of BEZ) for (const y1 of BEZ_Y) for (const x2 of BEZ) for (const y2 of BEZ_Y) out.push(`cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`);
  return (bezGrid = out);
}

/**
 * Best easing (named or a cubic-bezier from a coarse grid) for the observed progress from key a to key b: progress
 * u(t) is each frame's projection onto the a->b step in joint space, fitted in least squares.
 */
export function fitEasing(motion: VideoMotion, a: number, b: number): { easing: string; err: number } {
  const fr = motion.frames;
  if (b - a < 2) return { easing: 'linear', err: 0 };
  const qa = jointVector(fr[a]), qb = jointVector(fr[b]);
  const d = qb.map((x, i) => x - qa[i]);
  const dd = d.reduce((s, x) => s + x * x, 0);
  if (dd < 1e-6) return { easing: DEFAULT_EASE, err: 0 };
  const xs: number[] = [], us: number[] = [];
  for (let k = a + 1; k < b; k++) {
    const q = jointVector(fr[k]);
    xs.push((fr[k].tMs - fr[a].tMs) / Math.max(1, fr[b].tMs - fr[a].tMs));
    us.push(Math.max(-0.2, Math.min(1.2, q.reduce((s, x, i) => s + (x - qa[i]) * d[i], 0) / dd)));
  }
  let best = { easing: DEFAULT_EASE, err: Infinity };
  for (const e of ['linear', 'ease_in_out', 'ease_out', 'ease_in', ...bezierGrid()]) {
    const f = keyEasing(e);
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += (f(xs[i]) - us[i]) ** 2;
    if (s < best.err - 1e-9) best = { easing: e, err: s };
  }
  return { easing: best.easing, err: Math.sqrt(best.err / xs.length) };
}

/** Snap key times within tolMs of a beat (period beatMs, phase phaseMs) onto it, keeping order and a 40 ms gap. */
export function alignToBeats(times: number[], beatMs: number, phaseMs = 0, tolMs = 60): number[] {
  const out = times.map((t) => {
    const k = Math.round((t - phaseMs) / beatMs);
    const g = phaseMs + k * beatMs;
    return Math.abs(g - t) <= tolMs ? g : t;
  });
  for (let i = 1; i < out.length; i++) if (out[i] < out[i - 1] + 40) out[i] = Math.max(times[i], out[i - 1] + 40);
  return out;
}

export interface ClipOptions {
  /** Engine overlap-lag strength (default the engine's OVERLAP_LAG). */
  overlap?: number;
  /** Idle layer strength. Default 0: the video already carries the life, and the engine's idle (weight shifts,
   *  posture) added ~10 deg of thigh / trunk error on the GT set (docs/video-guided.md). */
  idle?: number;
  /** Fit a per-segment easing to the video (default false = ease_in_out everywhere: the fitted cubic-beziers
   *  break velocity continuity at keys and cut realism v1 from 0.35 to 0.12 on the public videos). */
  fitEasing?: boolean;
  /** Override key times (e.g. beat-aligned or decision-model timing), same length as keys. */
  times?: number[];
  /** Override key poses (e.g. decision-model fill-in), same length as keys. */
  poses?: Array<{ joints: Record<JointName, Euler>; root?: RootTransform }>;
  /** Per-key easing override. */
  easings?: string[];
  /** Beat structure for the checks: 'one' (default; the whole take is one beat, as for direct playback D, so
   *  Tier 1 judges every video variant alike) or 'keys' (one beat per key segment, stricter). */
  beats?: 'one' | 'keys';
}

const copyJ = (j: Record<JointName, Euler>) => Object.fromEntries(JOINTS.map((n) => [n, [...j[n]] as Euler])) as Record<JointName, Euler>;

/** Keys -> clip (variants A/B/C). Starts at the first key's time = 0. */
export function keysToClip(prompt: string, motion: VideoMotion, keys: KeyPick[], opts: ClipOptions = {}): CompiledClip {
  const fr = motion.frames;
  const t0 = keys[0]?.tMs ?? 0;
  const times = opts.times ?? keys.map((k) => k.tMs - t0);
  const out: CompiledPoseKey[] = keys.map((k, i) => {
    const pose = opts.poses?.[i];
    const f = fr[k.index];
    const next = keys[i + 1];
    const easing = opts.easings?.[i] ?? (next ? (opts.fitEasing !== true ? DEFAULT_EASE : fitEasing(motion, k.index, next.index).easing) : 'linear');
    return {
      tMs: Math.round(times[i]), beatIndex: i === 0 ? -1 : opts.beats === 'keys' ? i - 1 : 0, joints: copyJ(pose?.joints ?? f.joints), root: { ...(pose?.root ?? f.root) },
      easing, kind: i === 0 ? 'rest' : k.kind,
    };
  });
  for (let i = 1; i < out.length; i++) if (out[i].tMs <= out[i - 1].tMs) out[i].tMs = out[i - 1].tMs + 1;
  const gaps = out.slice(1).map((k, i) => k.tMs - out[i].tMs).sort((a, b) => a - b);
  const med = gaps.length ? gaps[gaps.length >> 1] : 400;
  const lagMs = overlapDelays(Math.min(700, Math.max(300, med)), opts.overlap ?? OVERLAP_LAG);
  const maxLag = Math.max(0, ...Object.values(lagMs));
  const last = out[out.length - 1];
  if (maxLag > 0) out.push({ ...last, tMs: last.tMs + Math.round(maxLag) + 60, joints: copyJ(last.joints), root: { ...last.root }, kind: 'hold', easing: 'linear' });
  const durationMs = out[out.length - 1].tMs;
  const idle = opts.idle ?? 0;
  const id = 'vgclip_' + hashString(JSON.stringify({ p: prompt, k: out.map((k) => [k.tMs, k.joints, k.root, k.easing]), ...(opts.beats === 'keys' ? { b: 'keys' } : {}) }));
  return { id, prompt, durationMs, keys: out, ...(maxLag ? { lagMs } : {}), ...(idle > 0 ? { idle: { strength: idle, seed: idleSeed(id) } } : {}) };
}

/** Direct playback (variant D): every cleaned, retargeted frame as a linear key; sampled as recorded (no projection). */
export function denseClip(prompt: string, motion: VideoMotion): CompiledClip {
  const fr = motion.frames;
  const t0 = fr[0].tMs;
  const keys: CompiledPoseKey[] = fr.map((f, i) => ({ tMs: Math.round(f.tMs - t0), beatIndex: i === 0 ? -1 : 0, joints: copyJ(f.joints), root: { ...f.root }, easing: 'linear', kind: i === 0 ? 'rest' : 'pose' }));
  for (let i = 1; i < keys.length; i++) if (keys[i].tMs <= keys[i - 1].tMs) keys[i].tMs = keys[i - 1].tMs + 1;
  const id = 'vgdense_' + hashString(JSON.stringify({ p: prompt, n: keys.length, k: keys.filter((_, i) => i % 7 === 0).map((k) => [k.tMs, k.joints.r_shoulder, k.root]) }));
  return { id, prompt, durationMs: keys[keys.length - 1].tMs, keys, recorded: true };
}

/** Parts of a key pose to take from another pose (helper for fill-in merges). */
export type PartSource = Partial<Record<BodyPart, 'video' | 'fill' | 'prior'>>;
