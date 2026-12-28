// Hand path metrics (docs/gen-bench.md "Hand paths"): the shape of the hand's path in the body, measured the same way
// on generated clips and on retargeted mocap takes. Node and browser safe.
//
// Real reaching and striking is planned in hand space: the hand's path is close to straight with a bell-shaped speed
// profile (Morasso 1981; Flash & Hogan 1985) and the elbow extends with it. Joint-space interpolation of the arm's
// rotations instead swings the hand on an arc (a chop that adducts and depresses the shoulder at once sweeps sideways
// at shoulder height, then drops).
//
// Frames: 60 Hz, every layer (sampleClip), FK. Two frames: 'body', each wrist relative to its own shoulder in the
// chest's frame (the arm's own path, without the trunk's turn), and 'world', the wrist relative to the hips' position on
// world axes (the path a viewer sees, the trunk's turn included); Gaussian-smoothed (sigma frames: 1 generated, 1.5
// mocap). A stroke is a
// peak of that point's speed (judge/timing.ts strokesOf) whose chord (start -> end) is at least MIN_CHORD. Per stroke:
//   chord     start -> end distance (m); dur (ms); peakMean: peak / mean speed (a minimum-jerk stroke 1.88)
//   ratio     path length over chord (1 = straight)
//   dev       largest distance of the path from the chord, over the chord
//   sync      for a stroke that moves both up / down and across (each >= SYNC_MIN of the chord): the vertical share of
//             the chord done when half the path is travelled, minus the horizontal share (0 = together, as on a
//             straight line; - = across first, then up / down: the sideways slice)
//   elbowLag  (strokes whose elbow angle changes >= ELBOW_MIN deg) the elbow's angular-speed peak against the wrist's
//             speed peak (ms; + = after); elbowShare: the share of the elbow's change done at the wrist's peak
import { Quaternion, Vector3 } from 'three';
import { HIPS_HEIGHT, fkFull } from '../skeleton.js';
import { sampleClip } from '../sample.js';
import type { HumanoidClip, JointName } from '../types.js';
import { strokesOf, type TimingTrack } from './timing.js';
import { quant } from './weight.js';

export const HANDPATH_FPS = 60;
const MS = 1000 / HANDPATH_FPS;
export const MIN_CHORD = 0.15;
const SYNC_MIN = 0.25;
const ELBOW_MIN = 20;

export interface HandStroke {
  side: 'l' | 'r'; on: number; pk: number; end: number;
  chord: number; dur: number; vPeak: number; peakMean: number; ratio: number; dev: number; sync: number; elbowLag: number; elbowShare: number;
}
export const HANDPATH_KEYS = ['chord', 'dur', 'vPeak', 'peakMean', 'ratio', 'dev', 'sync', 'absSync', 'elbowLag', 'elbowShare'] as const;
export type HandPathKey = (typeof HANDPATH_KEYS)[number];

export type HandFrame = 'body' | 'world';
export interface HandFrames { n: number; w: Record<'l' | 'r', [number, number, number][]>; ww: Record<'l' | 'r', [number, number, number][]>; elbow: Record<'l' | 'r', number[]>; hipsY: number[] }

/** The wrists relative to their shoulders in the chest frame, the elbow angles and the hips' height, at 60 Hz. */
export function handFrames(clip: HumanoidClip): HandFrames {
  const n = Math.floor((clip.durationMs / 1000) * HANDPATH_FPS) + 1;
  const out: HandFrames = { n, w: { l: [], r: [] }, ww: { l: [], r: [] }, elbow: { l: [], r: [] }, hipsY: [] };
  const q = new Quaternion();
  for (let i = 0; i < n; i++) {
    const s = sampleClip(clip, Math.min(clip.durationMs, i * MS));
    const f = fkFull(s.joints, s.root);
    q.copy(f.rot.chest).invert();
    for (const sd of ['l', 'r'] as const) {
      const S = f.pos[`${sd}_shoulder` as JointName], E = f.pos[`${sd}_elbow` as JointName], W = f.pos[`${sd}_wrist` as JointName];
      const v = W.clone().sub(S).applyQuaternion(q);
      out.w[sd].push([v.x, v.y, v.z]);
      out.ww[sd].push([W.x - f.pos.hips.x, W.y, W.z - f.pos.hips.z]);
      const a = S.clone().sub(E).normalize(), b = W.clone().sub(E).normalize();
      out.elbow[sd].push((Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180) / Math.PI);
    }
    out.hipsY.push(f.pos.hips.y);
  }
  return out;
}

function gauss(xs: ArrayLike<number>, sigma: number): Float64Array {
  const n = xs.length, out = new Float64Array(n);
  if (sigma <= 0) { for (let i = 0; i < n; i++) out[i] = xs[i]; return out; }
  const R = Math.ceil(3 * sigma);
  const w = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * sigma * sigma)));
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0;
    for (let k = -R; k <= R; k++) { const j = Math.min(n - 1, Math.max(0, i + k)); a += w[k + R] * xs[j]; b += w[k + R]; }
    out[i] = a / b;
  }
  return out;
}

/** The strokes of both hands (chord >= MIN_CHORD, standing). */
export function handStrokes(fr: HandFrames, sigma: number, frame: HandFrame = 'body'): HandStroke[] {
  const out: HandStroke[] = [];
  const n = fr.n;
  if (n < 5) return out;
  for (const sd of ['l', 'r'] as const) {
    const src = frame === 'world' ? fr.ww[sd] : fr.w[sd];
    const P = [0, 1, 2].map((a) => gauss(src.map((p) => p[a]), sigma));
    const el = gauss(fr.elbow[sd], sigma);
    const sp = new Float64Array(n), es = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dt = ((b - a) * MS) / 1000;
      sp[i] = Math.hypot(P[0][b] - P[0][a], P[1][b] - P[1][a], P[2][b] - P[2][a]) / dt;
      es[i] = Math.abs(el[b] - el[a]) / dt;
    }
    const T = { n, speed: { w: sp } } as unknown as TimingTrack;
    for (const st of strokesOf(T, 'w' as JointName, 0.3)) {
      const { on, pk, end } = st;
      if (fr.hipsY[pk] < 0.75 * HIPS_HEIGHT) continue;
      const at = (i: number) => new Vector3(P[0][i], P[1][i], P[2][i]);
      const A = at(on), B = at(end), C = B.clone().sub(A), chord = C.length();
      if (chord < MIN_CHORD) continue;
      const u = C.clone().divideScalar(chord);
      let len = 0, dev = 0, sum = 0;
      const cum: number[] = [0];
      for (let i = on + 1; i <= end; i++) { len += at(i).distanceTo(at(i - 1)); cum.push(len); }
      for (let i = on; i <= end; i++) {
        const d = at(i).sub(A);
        dev = Math.max(dev, d.clone().sub(u.clone().multiplyScalar(d.dot(u))).length());
        sum += sp[i];
      }
      // vertical against horizontal progress at half the path
      let sync = NaN;
      const dy = C.y, dh = Math.hypot(C.x, C.z);
      if (Math.abs(dy) >= SYNC_MIN * chord && dh >= SYNC_MIN * chord) {
        let h = 0; while (h < cum.length - 1 && cum[h] < 0.5 * len) h++;
        const M = at(on + h).sub(A);
        const hv = (M.x * C.x + M.z * C.z) / (dh * dh);
        sync = M.y / dy - hv;
      }
      // the elbow
      let elbowLag = NaN, elbowShare = NaN;
      const dEl = el[end] - el[on];
      if (Math.abs(dEl) >= ELBOW_MIN) {
        let b = on; for (let i = on; i <= end; i++) if (es[i] > es[b]) b = i;
        elbowLag = (b - pk) * MS;
        elbowShare = (el[pk] - el[on]) / dEl;
      }
      out.push({ side: sd, on: on * MS, pk: pk * MS, end: end * MS, chord, dur: (end - on) * MS, vPeak: sp[pk], peakMean: sp[pk] / (sum / (end - on + 1)), ratio: len / chord, dev: dev / chord, sync, elbowLag, elbowShare });
    }
  }
  return out;
}

/** Both frames' strokes of a clip. */
export function clipHandStrokes(clip: HumanoidClip, sigma = 1): Record<HandFrame, HandStroke[]> {
  const fr = handFrames(clip);
  return { body: handStrokes(fr, sigma, 'body'), world: handStrokes(fr, sigma, 'world') };
}

export interface HandPathSummary { n: number; p50: Record<HandPathKey, number>; p25: Record<HandPathKey, number>; p75: Record<HandPathKey, number>; p90: Record<HandPathKey, number> }
const valOf = (s: HandStroke, k: HandPathKey) => (k === 'absSync' ? Math.abs(s.sync) : s[k]);
export function summarizeHandStrokes(ss: HandStroke[]): HandPathSummary {
  const pick = (q: number) => Object.fromEntries(HANDPATH_KEYS.map((k) => [k, quant(ss.map((s) => valOf(s, k)).filter(Number.isFinite), q)])) as Record<HandPathKey, number>;
  return { n: ss.length, p50: pick(0.5), p25: pick(0.25), p75: pick(0.75), p90: pick(0.9) };
}
