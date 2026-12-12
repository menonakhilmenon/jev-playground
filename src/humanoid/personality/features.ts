// Style features of a clip (generated or real mocap), for the personality pass: they quantify the "bland" symptoms
// (identical posture, twinned arms, straight-line joint paths, fixed amplitude) and the distinctness of personalities.
// Every clip is resampled through the engine's sampler (clipSeries), so mocap and keyframed clips are measured alike.
// Deterministic, no IO.
import type { HumanoidClip, Vec3 } from '../types.js';
import { clipSeries, jointIndex } from '../quality/series.js';
import { bodyTracks } from '../quality/metrics.js';

export interface StyleFeatures {
  durationMs: number;
  /** Max over frames of (higher wrist y - its shoulder y), m. Real waves: -0.10..+0.13. */
  wristAboveShoulder: number;
  /** Mean forward lean of the chest->neck segment from vertical (deg, + = forward). */
  chestPitch: number;
  /** Mean head pitch: head->neck... measured as the neck->head segment lean (deg, + = forward / chin down). */
  headPitch: number;
  /** Mean absolute sideways tilt of the neck->head segment (deg). */
  headRoll: number;
  /** Std of the head's lateral body-frame position (m): how much the head travels side to side. */
  headSway: number;
  /** Mean |left - mirrored right| wrist offset from the shoulder, over frames where BOTH arms are raised/away (m); null if never. */
  twinDiff: number | null;
  /** Fraction of frames where both arms are away from rest. */
  bothArmsFrac: number;
  /** Max wrist distance from its rest position (m), the larger of both arms. */
  wristReach: number;
  /** Path length / chord length of each wrist's movement strokes (1 = straight line), mean over strokes; null if none. */
  arcRatio: number | null;
  /** Mean lateral deviation of a stroke from its chord, relative to the chord length; null if none. */
  arcBow: number | null;
  /** Mean body-frame speed of head + wrists (m/s). */
  meanSpeed: number;
  /** p95 body-frame speed of head + wrists (m/s). */
  peakSpeed: number;
  /** Std of the hips' lateral position (m): weight-shift sway. */
  hipSway: number;
  /** Min hips height relative to the clip's first frame (m, <= 0): dips/crouches. */
  hipDip: number;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const std = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};
const q = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
};
const deg = (r: number) => (r * 180) / Math.PI;

/** Wrist strokes: maximal runs where the wrist's body-frame speed stays above `thr`, at least `minFrames` long. */
function strokes(track: Vec3[], fps: number, thr = 0.25, minFrames = 6): [number, number][] {
  const out: [number, number][] = [];
  let s = -1;
  for (let i = 1; i <= track.length; i++) {
    const v = i < track.length ? len(sub(track[i], track[i - 1])) * fps : 0;
    if (v > thr && s < 0) s = i - 1;
    else if (v <= thr && s >= 0) {
      if (i - 1 - s >= minFrames) out.push([s, i - 1]);
      s = -1;
    }
  }
  return out;
}

export function styleFeatures(clip: HumanoidClip, fps = 30): StyleFeatures {
  const s = clipSeries(clip, fps);
  const bt = bodyTracks(s);
  const T = (n: Parameters<typeof jointIndex>[0]) => bt[jointIndex(n)];
  const lw = T('l_wrist'), rw = T('r_wrist'), ls = T('l_shoulder'), rs = T('r_shoulder');
  const hips = T('hips'), chest = T('chest'), neck = T('neck'), head = T('head');
  const n = lw.length;
  let wristAbove = -Infinity;
  const chestP: number[] = [], headP: number[] = [], headR: number[] = [];
  const twin: number[] = [];
  let both = 0;
  const lRest = sub(lw[0], ls[0]), rRest = sub(rw[0], rs[0]);
  let reach = 0;
  for (let i = 0; i < n; i++) {
    wristAbove = Math.max(wristAbove, lw[i][1] - ls[i][1], rw[i][1] - rs[i][1]);
    const cn = sub(neck[i], chest[i]);
    chestP.push(deg(Math.atan2(cn[2], cn[1])));
    const nh = sub(head[i], neck[i]);
    headP.push(deg(Math.atan2(nh[2], nh[1])));
    headR.push(Math.abs(deg(Math.atan2(nh[0], nh[1]))));
    const lo = sub(lw[i], ls[i]), ro = sub(rw[i], rs[i]);
    const la = len(sub(lo, lRest)), ra = len(sub(ro, rRest));
    reach = Math.max(reach, la, ra);
    if (la > 0.15 && ra > 0.15) {
      both++;
      twin.push(len([lo[0] + ro[0], lo[1] - ro[1], lo[2] - ro[2]])); // mirror x
    }
  }
  const arcR: number[] = [], arcB: number[] = [];
  for (const tr of [lw, rw]) {
    for (const [a, b] of strokes(tr, fps)) {
      const chord = sub(tr[b], tr[a]);
      const cl = len(chord);
      if (cl < 0.12) continue;
      let path = 0, dev = 0;
      for (let i = a + 1; i <= b; i++) path += len(sub(tr[i], tr[i - 1]));
      for (let i = a; i <= b; i++) {
        const p = sub(tr[i], tr[a]);
        const t = (p[0] * chord[0] + p[1] * chord[1] + p[2] * chord[2]) / (cl * cl);
        dev = Math.max(dev, len(sub(p, [chord[0] * t, chord[1] * t, chord[2] * t])));
      }
      arcR.push(path / cl);
      arcB.push(dev / cl);
    }
  }
  const sp: number[] = [];
  for (const tr of [head, lw, rw]) for (let i = 1; i < n; i++) sp.push(len(sub(tr[i], tr[i - 1])) * fps);
  return {
    durationMs: clip.durationMs,
    wristAboveShoulder: wristAbove,
    chestPitch: mean(chestP),
    headPitch: mean(headP),
    headRoll: mean(headR),
    headSway: std(head.map((p) => p[0])),
    twinDiff: twin.length ? mean(twin) : null,
    bothArmsFrac: n ? both / n : 0,
    wristReach: reach,
    arcRatio: arcR.length ? mean(arcR) : null,
    arcBow: arcB.length ? mean(arcB) : null,
    meanSpeed: mean(sp),
    peakSpeed: q(sp, 0.95),
    hipSway: std(hips.map((p) => p[0])),
    hipDip: Math.min(...hips.map((p) => p[1] - hips[0][1])),
  };
}

/** Features used for distinctness (name, scale used to normalise the difference). */
export const DISTINCT_FEATURES: [keyof StyleFeatures, number][] = [
  ['durationMs', 1500], ['wristAboveShoulder', 0.15], ['chestPitch', 5], ['headPitch', 6], ['headRoll', 4], ['headSway', 0.02],
  ['wristReach', 0.15], ['arcBow', 0.08], ['meanSpeed', 0.1], ['peakSpeed', 0.3], ['hipSway', 0.01], ['hipDip', 0.03], ['bothArmsFrac', 0.2],
];

/** Normalised RMS distance between two clips' style features (missing features skipped). */
export function styleDistance(a: StyleFeatures, b: StyleFeatures): number {
  const d: number[] = [];
  for (const [k, sc] of DISTINCT_FEATURES) {
    const x = a[k], y = b[k];
    if (typeof x === 'number' && typeof y === 'number') d.push(((x - y) / sc) ** 2);
  }
  return d.length ? Math.sqrt(mean(d)) : 0;
}
