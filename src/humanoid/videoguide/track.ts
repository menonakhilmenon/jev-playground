// Video-guided motion, step 1: per-frame MediaPipe detections -> a clean landmark track.
//   - missing detections and low-visibility landmarks are bridged from confident neighbours (short gaps only);
//   - front/back: MediaPipe can read a figure as its depth-mirrored, left/right-swapped twin (both project to the same
//     image; a faceless mannequin gives no cue). Per frame there are two hypotheses (as read / mirrored); a 2-state
//     Viterbi picks the sequence that is temporally consistent (a label swap between frames costs the landmark jump) and
//     agrees with the facing prior ('camera': the subject faces the camera, as in our ground-truth renders; 'auto': trust
//     MediaPipe's own reading, which uses the face on real people);
//   - visibility-weighted Gaussian smoothing (small sigma, so extremes and timing survive).
// Pure (three.js math only).
import { Vector3 } from 'three';
import { MP, fromMediaPipe, facingOf, swapSides, type BodyLandmarks, type MpLandmark } from '../imagekeys/landmarks.js';

export type LandmarkName = keyof BodyLandmarks;
export const LANDMARK_NAMES: LandmarkName[] = [
  'nose', 'lEar', 'rEar', 'lShoulder', 'rShoulder', 'lElbow', 'rElbow', 'lWrist', 'rWrist', 'lHand', 'rHand',
  'lHip', 'rHip', 'lKnee', 'rKnee', 'lAnkle', 'rAnkle', 'lToe', 'rToe',
];

/** One video frame's detection (MediaPipe world + normalized image landmarks), or null when no person was found. */
export interface FrameDet { tMs: number; world: MpLandmark[] | null; image: MpLandmark[] | null }

export interface TrackOptions {
  /** 'camera': the subject faces the camera (front / three-quarter shots); 'auto': keep MediaPipe's facing. Default 'auto'. */
  facing?: 'camera' | 'auto';
  /** Gaussian smoothing sigma in ms (default 80: best of 0/40/80/120 on the GT set short of flattening peaks). 0 = off. */
  smoothMs?: number;
  /** Landmarks below this visibility are treated as unreliable (default 0.5). */
  minVis?: number;
  /** Bridge unreliable stretches up to this long by interpolation (default 400 ms); longer ones keep MediaPipe's guess. */
  maxGapMs?: number;
  /** Choose the front/back reading on these detections instead (same frames; refine.ts passes the unrefined ones). */
  flipsFrom?: FrameDet[];
}

export interface TrackedFrame {
  tMs: number;
  landmarks: BodyLandmarks;
  /** 0..1 per landmark after cleanup (bridged landmarks get the lower of their two anchors x 0.8; missing frames 0). */
  conf: Record<LandmarkName, number>;
  /** The mirrored (depth-flipped, sides-swapped) reading was chosen. */
  flipped: boolean;
  /** No detection on this frame (filled from neighbours). */
  missing: boolean;
  /** Normalized image landmarks (33, MediaPipe order) as detected, for 2D cues (feet on the floor, framing). */
  image: MpLandmark[] | null;
}

/** MediaPipe visibility of each of our landmark definitions (hand = min of index/pinky knuckles). */
export function landmarkVisibility(world: MpLandmark[]): Record<LandmarkName, number> {
  const v = (i: number) => world[i]?.visibility ?? 1;
  return {
    nose: v(MP.nose), lEar: v(MP.lEar), rEar: v(MP.rEar), lShoulder: v(MP.lShoulder), rShoulder: v(MP.rShoulder),
    lElbow: v(MP.lElbow), rElbow: v(MP.rElbow), lWrist: v(MP.lWrist), rWrist: v(MP.rWrist),
    lHand: Math.min(v(MP.lIndex), v(MP.lPinky)), rHand: Math.min(v(MP.rIndex), v(MP.rPinky)),
    lHip: v(MP.lHip), rHip: v(MP.rHip), lKnee: v(MP.lKnee), rKnee: v(MP.rKnee), lAnkle: v(MP.lAnkle), rAnkle: v(MP.rAnkle),
    lToe: v(MP.lFootIndex), rToe: v(MP.rFootIndex),
  };
}

const SWAP: Partial<Record<LandmarkName, LandmarkName>> = {
  lEar: 'rEar', rEar: 'lEar', lShoulder: 'rShoulder', rShoulder: 'lShoulder', lElbow: 'rElbow', rElbow: 'lElbow',
  lWrist: 'rWrist', rWrist: 'lWrist', lHand: 'rHand', rHand: 'lHand', lHip: 'rHip', rHip: 'lHip', lKnee: 'rKnee', rKnee: 'lKnee',
  lAnkle: 'rAnkle', rAnkle: 'lAnkle', lToe: 'rToe', rToe: 'lToe',
};

/** The depth-mirrored, sides-swapped twin of a landmark set (projects to the same image). */
export function mirrored(l: BodyLandmarks): BodyLandmarks {
  const m = {} as Record<string, Vector3>;
  for (const k of LANDMARK_NAMES) m[k] = new Vector3(l[k].x, l[k].y, -l[k].z);
  return swapSides(m as unknown as BodyLandmarks);
}

function swapConf(c: Record<LandmarkName, number>): Record<LandmarkName, number> {
  const o = { ...c };
  for (const k of LANDMARK_NAMES) o[k] = c[SWAP[k] ?? k];
  return o;
}

const meanDist = (a: BodyLandmarks, b: BodyLandmarks) => LANDMARK_NAMES.reduce((s, k) => s + a[k].distanceTo(b[k]), 0) / LANDMARK_NAMES.length;

/**
 * 2-state Viterbi over (as read, mirrored). Unary: 'camera' facing prior (cost (1 - facing.z) / 2 per frame, i.e. 1 for
 * a figure read as facing away); 'auto' a small cost for departing from MediaPipe's reading. Pairwise: mean landmark
 * jump between consecutive frames (m) x 20, so a label swap mid-sequence (~0.2-0.4 m of jumps) costs far more than a
 * frame of wrong facing prior.
 */
export function chooseFlips(sets: BodyLandmarks[], facing: 'camera' | 'auto'): boolean[] {
  const n = sets.length;
  if (!n) return [];
  const hyp = sets.map((l) => [l, mirrored(l)] as const);
  const unary = (i: number, s: 0 | 1) => (facing === 'camera' ? (1 - facingOf(hyp[i][s]).z) / 2 : s === 1 ? 0.15 : 0);
  const W = 20;
  const cost: number[][] = [[unary(0, 0), unary(0, 1)]];
  const back: number[][] = [[0, 0]];
  for (let i = 1; i < n; i++) {
    const row = [0, 0], b = [0, 0];
    for (const s of [0, 1] as const) {
      let best = Infinity, arg = 0;
      for (const p of [0, 1] as const) {
        const c = cost[i - 1][p] + W * meanDist(hyp[i - 1][p], hyp[i][s]);
        if (c < best) (best = c), (arg = p);
      }
      row[s] = best + unary(i, s);
      b[s] = arg;
    }
    cost.push(row);
    back.push(b);
  }
  const out = new Array<boolean>(n);
  let s = cost[n - 1][0] <= cost[n - 1][1] ? 0 : 1;
  for (let i = n - 1; i >= 0; i--) {
    out[i] = s === 1;
    s = back[i][s];
  }
  return out;
}

/** Bridge unreliable samples of one channel (values + confidences) by linear interpolation across gaps <= maxGap frames. */
export function bridge(vals: Vector3[], conf: number[], minVis: number, maxGap: number): { vals: Vector3[]; conf: number[] } {
  const n = vals.length;
  const v = vals.map((x) => x.clone());
  const c = [...conf];
  let i = 0;
  while (i < n) {
    if (conf[i] >= minVis) { i++; continue; }
    let j = i;
    while (j < n && conf[j] < minVis) j++;
    const a = i - 1, b = j; // anchors (may be out of range)
    const len = j - i;
    if (len <= maxGap && (a >= 0 || b < n)) {
      for (let k = i; k < j; k++) {
        if (a >= 0 && b < n) v[k] = vals[a].clone().lerp(vals[b], (k - a) / (b - a));
        else v[k] = (a >= 0 ? vals[a] : vals[b]).clone();
        c[k] = 0.8 * Math.min(a >= 0 ? conf[a] : 1, b < n ? conf[b] : 1);
      }
    }
    i = j;
  }
  return { vals: v, conf: c };
}

/** Visibility-weighted Gaussian smoothing (sigma in frames). */
export function smoothChannel(vals: Vector3[], conf: number[], sigma: number): Vector3[] {
  if (sigma <= 0) return vals.map((x) => x.clone());
  const R = Math.ceil(3 * sigma);
  const g = Array.from({ length: 2 * R + 1 }, (_, k) => Math.exp(-((k - R) ** 2) / (2 * sigma * sigma)));
  return vals.map((_, i) => {
    const acc = new Vector3();
    let w = 0;
    for (let k = -R; k <= R; k++) {
      const j = i + k;
      if (j < 0 || j >= vals.length) continue;
      const wk = g[k + R] * Math.max(0.05, conf[j]);
      acc.addScaledVector(vals[j], wk);
      w += wk;
    }
    return w > 0 ? acc.multiplyScalar(1 / w) : vals[i].clone();
  });
}

/** Detections -> cleaned landmark track (one entry per input frame). Frames before the first detection copy it. */
export function cleanTrack(dets: FrameDet[], opts: TrackOptions = {}): TrackedFrame[] {
  const minVis = opts.minVis ?? 0.5;
  const n = dets.length;
  if (!n) return [];
  const dt = n > 1 ? (dets[n - 1].tMs - dets[0].tMs) / (n - 1) : 33;
  const found = dets.map((d) => !!d.world && d.world.length >= 33);
  if (!found.some(Boolean)) throw new Error('no pose detected in any frame');
  // raw sets; missing frames copy the nearest detection (conf 0, bridged below)
  const nearest = (i: number) => { for (let k = 0; k < n; k++) { if (i - k >= 0 && found[i - k]) return i - k; if (i + k < n && found[i + k]) return i + k; } return i; };
  const raw = dets.map((d, i) => fromMediaPipe(dets[found[i] ? i : nearest(i)].world!));
  const vis = dets.map((d, i) => {
    const v = landmarkVisibility(dets[found[i] ? i : nearest(i)].world!);
    if (!found[i]) for (const k of LANDMARK_NAMES) v[k] = 0;
    return v;
  });
  const flipSrc = opts.flipsFrom && opts.flipsFrom.length === n ? opts.flipsFrom.map((d, i) => fromMediaPipe((found[i] && d.world && d.world.length >= 33 ? d : dets[found[i] ? i : nearest(i)]).world!)) : raw;
  const flips = chooseFlips(flipSrc, opts.facing ?? 'auto');
  const sets = raw.map((l, i) => (flips[i] ? mirrored(l) : l));
  const confs = vis.map((v, i) => (flips[i] ? swapConf(v) : v));
  const maxGap = Math.max(0, Math.round((opts.maxGapMs ?? 400) / Math.max(1, dt)));
  const sigma = (opts.smoothMs ?? 80) / Math.max(1, dt);
  const outL = sets.map(() => ({}) as Record<LandmarkName, Vector3>);
  const outC = sets.map(() => ({}) as Record<LandmarkName, number>);
  for (const k of LANDMARK_NAMES) {
    const b = bridge(sets.map((s) => s[k]), confs.map((c) => c[k]), minVis, maxGap);
    const sm = smoothChannel(b.vals, b.conf, sigma);
    sm.forEach((p, i) => { outL[i][k] = p; outC[i][k] = b.conf[i]; });
  }
  return dets.map((d, i) => ({
    tMs: d.tMs, landmarks: outL[i] as unknown as BodyLandmarks, conf: outC[i], flipped: flips[i], missing: !found[i], image: d.image,
  }));
}
