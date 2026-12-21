// Video retargeting, step 0 (opt-in, docs/video-guided.md "Retargeting"): make MediaPipe's world landmarks agree with
// its image landmarks and with one skeleton, before the track is cleaned and retargeted.
//
// Diagnosis (scripts/videoguide-retarget.ts): the retarget copies MediaPipe's 3D bone directions exactly, and their
// image-plane part is good (2-13 deg on the GT renders), but their depth part is not:
//   - MediaPipe exaggerates depth: in a jumping jack the forearms point 40 deg toward the camera although the 2D arm has
//     its full length (it cannot be foreshortened that much);
//   - its 3D bone lengths change from frame to frame and between sides (a 0.18 m and a 0.23 m upper arm in one frame);
//   - standing people get 15-47 deg of knee bend (knee forward, ankle back) in its world landmarks.
// The fix is the foreshortening bound. With a per-frame weak-perspective scale s (MediaPipe's world landmarks fitted
// to its image landmarks) and one length L per bone for the whole clip, a bone whose image vector is r (metres, r/s)
// can point at most sqrt(L^2 - |r|^2) toward or away from the camera. Each limb bone keeps its image-plane direction
// from the image landmarks and MediaPipe's depth sign, with its depth capped by that bound (never raised: where the
// bound allows more depth than MediaPipe gave, MediaPipe's value stays, so its sign errors are not amplified).
// Positions are rebuilt down the tree from the hip centre with the clip's bone lengths. Face, hand and foot points
// keep MediaPipe's offsets from their parent joint.
// Pure (three.js math only).
import { Vector3 } from 'three';
import type { MpLandmark } from '../imagekeys/landmarks.js';
import { fitOrtho } from './reproject.js';
import type { FrameDet } from './track.js';

/** MediaPipe Pose indices used here. */
const I = {
  nose: 0, lEyeIn: 1, lEye: 2, lEyeOut: 3, rEyeIn: 4, rEye: 5, rEyeOut: 6, lEar: 7, rEar: 8, mouthL: 9, mouthR: 10,
  lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lPinky: 17, rPinky: 18, lIndex: 19, rIndex: 20, lThumb: 21, rThumb: 22,
  lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28, lHeel: 29, rHeel: 30, lFoot: 31, rFoot: 32,
} as const;

/** Virtual points: -1 = hip centre (the origin of MediaPipe's world landmarks), -2 = shoulder centre. */
const HIPC = -1, SHC = -2;

/** A capped bone: [parent, child, length key (left/right share one length)]. Tree order (parents first). */
const LIMBS: Array<[number, number, string]> = [
  [HIPC, SHC, 'trunk'],
  [I.lSh, I.lEl, 'upper_arm'], [I.rSh, I.rEl, 'upper_arm'], [I.lEl, I.lWr, 'forearm'], [I.rEl, I.rWr, 'forearm'],
  [I.lHip, I.lKn, 'thigh'], [I.rHip, I.rKn, 'thigh'], [I.lKn, I.lAn, 'shin'], [I.rKn, I.rAn, 'shin'],
];
/** Width bones: image-plane part from the image, depth from MediaPipe (they carry the facing yaw). */
const WIDTHS: Array<[number, number]> = [[SHC, I.lSh], [SHC, I.rSh], [HIPC, I.lHip], [HIPC, I.rHip]];
/** Rigid attachments: keep MediaPipe's 3D offset from the parent. */
const ATTACH: Array<[number, number[]]> = [
  [SHC, [I.nose, I.lEyeIn, I.lEye, I.lEyeOut, I.rEyeIn, I.rEye, I.rEyeOut, I.lEar, I.rEar, I.mouthL, I.mouthR]],
  [I.lWr, [I.lPinky, I.lIndex, I.lThumb]], [I.rWr, [I.rPinky, I.rIndex, I.rThumb]],
  [I.lAn, [I.lHeel, I.lFoot]], [I.rAn, [I.rHeel, I.rFoot]],
];
/** Points used to fit the per-frame scale (shoulders .. ankles). */
const FIT = [I.lSh, I.rSh, I.lEl, I.rEl, I.lWr, I.rWr, I.lHip, I.rHip, I.lKn, I.rKn, I.lAn, I.rAn];

export interface RefineOptions {
  /** Image landmarks below this visibility are not used (MediaPipe's 3D bone is kept). Default 0.5. */
  minVis?: number;
  /** Percentile of a bone's image length (/ s) over the clip that is taken as its true length. Default 0.95. */
  lengthPct?: number;
  /**
   * Where the clip bone lengths come from:
   *  - 'inplane' (default): the median, over frames where MediaPipe puts the bone within ~20 deg of the image plane, of
   *    its image length / s corrected by MediaPipe's own (small) foreshortening;
   *  - 'image': the `lengthPct` percentile of the image length / s over all frames (perspective inflates it);
   *  - 'world': MediaPipe's 3D median.
   */
  lengths?: 'inplane' | 'image' | 'world';
  /**
   * Level the clip: rotate all world landmarks about the camera's x axis so that the body axis (ankle centre ->
   * shoulder centre) of the frames where the person stands upright in the image is vertical (camera pitch and
   * MediaPipe's lean toward the camera look the same; a clip with fewer than 15 such frames is left as it is; the
   * correction is capped at 25 deg). Default false; on in the video default (VIDEO_RETARGET).
   */
  level?: boolean;
  /**
   * Stand the neck up: MediaPipe puts a person's ear centre 5-15 cm in front of the shoulder centre, which the
   * retarget reads as a neck bent 35-47 deg forward under a head tipped back. Each frame's face points are moved back
   * (along the trunk's forward axis, not rotated: the head keeps its orientation) by the clip's median forward offset
   * (clipNeckOffset, capped at 15 cm). Default false.
   */
  neck?: boolean;
  /**
   * Rebuild the limbs from the image landmarks with the foreshortening bound (the header). Default true. false keeps
   * the world landmarks as they are (only `level` applies): for 3D that already agrees with its image, such as the
   * rig lifter's (lifter.ts; LIFTER_RETARGET).
   */
  rebuild?: boolean;
  /**
   * Raise depth to the foreshortening bound (instead of only capping it) when the 3D source's own depth is at least
   * this fraction of the bone length (a confident sign): for 3D that shrinks ambiguous depth toward zero rather than
   * committing to a sign, such as the rig lifter's averaged regression. Unset = cap only (MediaPipe).
   */
  raiseAbove?: number;
}

/**
 * The clip's lean toward the camera (deg; + = the top of the body toward the camera): the median elevation of the
 * ankle-centre -> shoulder-centre axis over frames whose 2D trunk and legs are upright and straight. undefined with
 * fewer than `minFrames` such frames.
 */
export function clipLean(dets: FrameDet[], aspect: number, minFrames = 15, minVis = 0.5): number | undefined {
  const xs: number[] = [];
  for (const d of dets) {
    if (!d.world || !d.image || d.world.length < 33) continue;
    const img = d.image;
    if ([I.lSh, I.rSh, I.lHip, I.rHip, I.lKn, I.rKn, I.lAn, I.rAn].some((k) => (img[k].visibility ?? 1) < minVis)) continue;
    const p = (k: number) => imgOf(img, k, aspect);
    const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const sh = p(SHC), hip = p(HIPC);
    const an: [number, number] = [(p(I.lAn)[0] + p(I.rAn)[0]) / 2, (p(I.lAn)[1] + p(I.rAn)[1]) / 2];
    const upright = (a: [number, number], b: [number, number]) => Math.abs(Math.atan2(b[0] - a[0], b[1] - a[1])) < (15 * Math.PI) / 180;
    if (!upright(hip, sh) || !upright(an, hip)) continue;
    const straight = (h: number, k: number, a: number) => dist(p(h), p(a)) >= 0.97 * (dist(p(h), p(k)) + dist(p(k), p(a)));
    if (!straight(I.lHip, I.lKn, I.lAn) || !straight(I.rHip, I.rKn, I.rAn)) continue;
    const w = d.world.map(ours);
    const axis = pointOf(w, SHC).sub(w[I.lAn].clone().add(w[I.rAn]).multiplyScalar(0.5));
    xs.push((Math.atan2(axis.z, axis.y) * 180) / Math.PI);
  }
  if (xs.length < minFrames) return undefined;
  return percentile(xs, 0.5);
}

/** Rotate world landmarks about the camera x axis (deg; positive tips the top of the body away from the camera). */
export function pitchWorld(world: MpLandmark[], deg: number): MpLandmark[] {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  // ours (x, Y = -y, Z = -z): Y' = c Y + s Z, Z' = -s Y + c Z  (rotates +Z toward +Y)
  return world.map((l) => { const Y = -l.y, Z = -l.z; return { ...l, y: -(c * Y + s * Z), z: -(-s * Y + c * Z) }; });
}

/** Trunk frame of a landmark set (ours): x = right -> left shoulder, y = hip centre -> shoulder centre, z = forward. */
function trunkFrame(w: (k: number) => Vector3): { x: Vector3; y: Vector3; z: Vector3 } {
  const y = w(SHC).sub(w(HIPC)).normalize();
  const x = w(I.lSh).sub(w(I.rSh));
  x.sub(y.clone().multiplyScalar(x.dot(y))).normalize();
  return { x, y, z: new Vector3().crossVectors(x, y) };
}

/** The clip's median forward offset (m) of the ear centre from the shoulder centre, in the trunk frame. */
export function clipNeckOffset(dets: FrameDet[], minVis = 0.5): number | undefined {
  const xs: number[] = [];
  for (const d of dets) {
    if (!d.world || d.world.length < 33) continue;
    if ([I.lEar, I.rEar, I.lSh, I.rSh].some((k) => (d.world![k].visibility ?? 1) < minVis)) continue;
    const w = d.world.map(ours);
    const f = trunkFrame((k) => pointOf(w, k));
    const ear = w[I.lEar].clone().add(w[I.rEar]).multiplyScalar(0.5).sub(pointOf(w, SHC));
    xs.push(ear.dot(f.z));
  }
  return xs.length >= 5 ? percentile(xs, 0.5) : undefined;
}

export interface RefineInfo {
  /** Clip bone lengths (m, MediaPipe's metric scale). */
  lengths: Record<string, number>;
  /** Mean |depth| removed per capped bone (m), for diagnostics. */
  capped: Record<string, number>;
  /** The lean removed by `level` (deg), if any. */
  lean?: number;
  /** The forward offset of the face removed by `neck` (m). */
  neckBack?: number;
}

/** Our frame (x, -y, -z): +y up, +z toward the camera. */
const ours = (l: MpLandmark) => new Vector3(l.x, -l.y, -l.z);

function pointOf(w: Vector3[], k: number): Vector3 {
  if (k === HIPC) return w[I.lHip].clone().add(w[I.rHip]).multiplyScalar(0.5);
  if (k === SHC) return w[I.lSh].clone().add(w[I.rSh]).multiplyScalar(0.5);
  return w[k].clone();
}
function imgOf(img: MpLandmark[], k: number, aspect: number): [number, number] {
  const p = (j: number): [number, number] => [img[j].x * aspect, -img[j].y];
  if (k === HIPC) { const a = p(I.lHip), b = p(I.rHip); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
  if (k === SHC) { const a = p(I.lSh), b = p(I.rSh); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
  return p(k);
}
function visOf(img: MpLandmark[], k: number): number {
  const v = (j: number) => img[j].visibility ?? 1;
  if (k === HIPC) return Math.min(v(I.lHip), v(I.rHip));
  if (k === SHC) return Math.min(v(I.lSh), v(I.rSh));
  return v(k);
}

/** Per-frame weak-perspective scale (image-height units per metre) of MediaPipe's world landmarks. */
export function frameScale(d: FrameDet, aspect: number, minVis = 0.5): number | undefined {
  if (!d.world || !d.image || d.world.length < 33 || d.image.length < 33) return undefined;
  const w = FIT.map((k) => ours(d.world![k]));
  const t = FIT.map((k) => imgOf(d.image!, k, aspect));
  const vis = FIT.map((k) => visOf(d.image!, k));
  const f = fitOrtho(w, t, vis.map((x) => (x >= minVis ? x : 0)));
  return Number.isFinite(f.s) ? f.s : undefined;
}

const percentile = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))]; };

/** Clip bone lengths: the `pct` percentile of each bone's image length / s (left and right pooled), else MediaPipe's 3D median. */
export function clipLengths(dets: FrameDet[], aspect: number, scales: Array<number | undefined>, opts: RefineOptions = {}): Record<string, number> {
  const minVis = opts.minVis ?? 0.5;
  const img: Record<string, number[]> = {}, inpl: Record<string, number[]> = {}, w3: Record<string, number[]> = {};
  dets.forEach((d, i) => {
    if (!d.world || !d.image || d.world.length < 33) return;
    const w = d.world.map(ours);
    for (const [a, b, key] of LIMBS) {
      (w3[key] ??= []).push(pointOf(w, b).sub(pointOf(w, a)).length());
      const s = scales[i];
      if (!s || visOf(d.image, a) < minVis || visOf(d.image, b) < minVis) continue;
      const pa = imgOf(d.image, a, aspect), pb = imgOf(d.image, b, aspect);
      const r = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) / s;
      (img[key] ??= []).push(r);
      const mp = pointOf(w, b).sub(pointOf(w, a));
      const uz = Math.abs(mp.z) / Math.max(1e-9, mp.length());
      if (uz < 0.35) (inpl[key] ??= []).push(r / Math.sqrt(1 - uz * uz));
    }
  });
  const out: Record<string, number> = {};
  for (const key of Object.keys(w3)) {
    const mode = opts.lengths ?? 'inplane';
    const xs = img[key] ?? [], ys = inpl[key] ?? [];
    out[key] = mode === 'inplane' && ys.length >= 10 ? percentile(ys, 0.5) : mode !== 'world' && xs.length >= 10 ? percentile(xs, opts.lengthPct ?? 0.95) : percentile(w3[key], 0.5);
  }
  return out;
}

/**
 * Detections with world landmarks made consistent with the image landmarks (see the header). Frames without a
 * detection, or without a usable scale, are returned unchanged. Visibility values are kept.
 */
export function refineDetections(dets: FrameDet[], aspect: number, opts: RefineOptions = {}): { dets: FrameDet[]; info: RefineInfo } {
  const minVis = opts.minVis ?? 0.5;
  if (opts.rebuild === false) {
    const lean = opts.level ? clipLean(dets, aspect, 15, minVis) : undefined;
    if (lean === undefined) return { dets, info: { lengths: {}, capped: {} } };
    const deg = Math.max(-25, Math.min(25, lean));
    return { dets: dets.map((d) => (d.world ? { ...d, world: pitchWorld(d.world, deg) } : d)), info: { lengths: {}, capped: {}, lean: deg } };
  }
  const scales = dets.map((d) => frameScale(d, aspect, minVis));
  const L = clipLengths(dets, aspect, scales, opts);
  const capSum: Record<string, number> = {}, capN: Record<string, number> = {};
  const neckBack = opts.neck ? Math.max(0, Math.min(0.15, clipNeckOffset(dets, minVis) ?? 0)) : 0;
  const out = dets.map((d, i) => {
    const s = scales[i];
    if (!d.world || !d.image || !s) return d;
    const w = d.world.map(ours);
    const img = d.image;
    const P = new Map<number, Vector3>();
    const at = (k: number) => P.get(k)!;
    P.set(HIPC, new Vector3());
    const imageVec = (a: number, b: number) => { const pa = imgOf(img, a, aspect), pb = imgOf(img, b, aspect); return new Vector3((pb[0] - pa[0]) / s, (pb[1] - pa[1]) / s, 0); };
    const usable = (a: number, b: number) => visOf(img, a) >= minVis && visOf(img, b) >= minVis;
    const limb = (a: number, b: number, key: string) => {
      const mp = pointOf(w, b).sub(pointOf(w, a));
      const len = L[key] ?? mp.length();
      let dir: Vector3;
      if (!usable(a, b) || mp.lengthSq() < 1e-12) dir = mp.clone().normalize();
      else {
        const r = imageVec(a, b);
        const dzMp = (mp.z / mp.length()) * len; // MediaPipe's depth, at the clip's bone length
        const bound = Math.sqrt(Math.max(0, len * len - r.lengthSq()));
        const raise = opts.raiseAbove !== undefined && Math.abs(dzMp) >= opts.raiseAbove * len;
        const dz = Math.sign(dzMp) * (raise ? bound : Math.min(Math.abs(dzMp), bound));
        capSum[key] = (capSum[key] ?? 0) + Math.abs(dzMp) - Math.abs(dz);
        capN[key] = (capN[key] ?? 0) + 1;
        dir = new Vector3(r.x, r.y, dz);
        if (dir.lengthSq() < 1e-12) dir = mp.clone();
        dir.normalize();
      }
      P.set(b, at(a).clone().add(dir.multiplyScalar(len)));
    };
    const width = (a: number, b: number) => {
      const mp = pointOf(w, b).sub(pointOf(w, a));
      const v = usable(a, b) ? imageVec(a, b).setZ(mp.z) : mp;
      // keep MediaPipe's half-width (the facing yaw comes from its depth part)
      P.set(b, at(a).clone().add(v.lengthSq() > 1e-12 ? v.normalize().multiplyScalar(mp.length()) : mp));
    };
    width(HIPC, I.lHip);
    width(HIPC, I.rHip);
    limb(HIPC, SHC, 'trunk');
    width(SHC, I.lSh);
    width(SHC, I.rSh);
    for (const [a, b, key] of LIMBS.slice(1)) limb(a, b, key);
    for (const [parent, kids] of ATTACH) for (const k of kids) P.set(k, at(parent).clone().add(w[k].clone().sub(pointOf(w, parent))));
    if (neckBack > 0) {
      const back = trunkFrame((k) => at(k).clone()).z.multiplyScalar(-neckBack);
      for (const k of ATTACH[0][1]) at(k).add(back);
    }
    const world = d.world.map((l, k) => {
      const p = P.get(k) ?? w[k];
      return { x: p.x, y: -p.y, z: -p.z, visibility: l.visibility };
    });
    return { ...d, world };
  });
  const capped = Object.fromEntries(Object.keys(capSum).map((k) => [k, capSum[k] / capN[k]]));
  const info: RefineInfo = { lengths: L, capped, ...(opts.neck ? { neckBack } : {}) };
  if (!opts.level) return { dets: out, info };
  const lean = clipLean(out, aspect, 15, minVis);
  if (lean === undefined) return { dets: out, info };
  const deg = Math.max(-25, Math.min(25, lean));
  return { dets: out.map((d) => (d.world ? { ...d, world: pitchWorld(d.world, deg) } : d)), info: { ...info, lean: deg } };
}
