// Track frames: encoding, body-frame kinematics and segment analysis. Browser-safe (three's math only).
import { Quaternion } from 'three';
import { JOINTS, type BodyPart, type Euler, type HumanoidClip, type JointName, type RootTransform, type Vec3 } from '../types.js';
import { Vector3 } from 'three';
import { eulerToQuat, fk, fkFull, groundOffset, type FkResult } from '../skeleton.js';
import { sampleClip } from '../sample.js';
import { TRACK_FPS, type Contact } from './types.js';

export interface Frame { joints: Record<JointName, Euler>; root: RootTransform }

const NJ = JOINTS.length;
const r1 = (v: number) => Math.round(v * 10) / 10 + 0;
const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;

/** Frame -> [17 x 3 joint deg (0.1), root x, y, z (mm), yaw (0.1 deg)]. */
export function encodeFrame(f: Frame): number[] {
  const out: number[] = [];
  for (const j of JOINTS) out.push(r1(f.joints[j][0]), r1(f.joints[j][1]), r1(f.joints[j][2]));
  out.push(r3(f.root.x), r3(f.root.y), r3(f.root.z), r1(f.root.yaw));
  return out;
}

export function decodeFrame(a: number[]): Frame {
  const joints = {} as Record<JointName, Euler>;
  JOINTS.forEach((j, i) => { joints[j] = [a[3 * i], a[3 * i + 1], a[3 * i + 2]]; });
  return { joints, root: { x: a[3 * NJ], y: a[3 * NJ + 1], z: a[3 * NJ + 2], yaw: a[3 * NJ + 3] } };
}

/** A clip resampled at TRACK_FPS through the engine's sampler (mocap clips: exactly their 30 fps keys). */
export function clipFrames(clip: HumanoidClip, fps = TRACK_FPS): Frame[] {
  const n = Math.floor((clip.durationMs / 1000) * fps + 1e-6) + 1;
  const out: Frame[] = [];
  for (let k = 0; k < n; k++) {
    const s = sampleClip(clip, (k * 1000) / fps);
    out.push({ joints: s.joints, root: s.root });
  }
  return out;
}

/** World positions with the root's x/z and yaw removed (the character's own frame). */
export function bodyPositions(f: Frame): Record<JointName, Vec3> {
  const w = fk(f.joints, { x: 0, y: f.root.y, z: 0, yaw: 0 });
  return w;
}

const ACTIVITY_JOINTS: JointName[] = ['l_wrist', 'r_wrist', 'l_ankle', 'r_ankle', 'head', 'hips'];

/** Per-frame activity (m/s): body-frame speed of wrists/ankles/head/hips plus root speed, smoothed over 5 frames. */
export function activity(frames: Frame[], fps = TRACK_FPS): number[] {
  const pos = frames.map(bodyPositions);
  const raw = frames.map((f, k) => {
    if (k === 0) return 0;
    const a = pos[k - 1], b = pos[k];
    let s = 0;
    for (const j of ACTIVITY_JOINTS) s += Math.hypot(b[j][0] - a[j][0], b[j][1] - a[j][1], b[j][2] - a[j][2]);
    const fr = frames[k - 1].root;
    s += Math.hypot(f.root.x - fr.x, f.root.z - fr.z);
    return s * fps;
  });
  raw[0] = raw[1] ?? 0;
  return raw.map((_, k) => {
    let s = 0, n = 0;
    for (let d = -2; d <= 2; d++) { const v = raw[k + d]; if (v !== undefined) { s += v; n++; } }
    return s / n;
  });
}

/**
 * Cut a clip into atomic segments at activity minima with dynamic programming: cuts sit on local minima (or the clip
 * ends), segment lengths stay in [minS, maxS], and the cost prefers low activity at the cuts and lengths near 1.2-2.4 s.
 * Returns [startFrame, endFrame] pairs (inclusive end) that tile the clip.
 */
export function atomicCuts(act: number[], fps = TRACK_FPS, minS = 0.5, maxS = 3): Array<[number, number]> {
  const n = act.length;
  if (n < 2) return [];
  const cand: number[] = [0];
  for (let k = 3; k < n - 3; k++) {
    let isMin = true;
    for (let d = -4; d <= 4 && isMin; d++) if (d && act[k + d] !== undefined && act[k + d] < act[k]) isMin = false;
    if (isMin) cand.push(k);
  }
  cand.push(n - 1);
  const peak = Math.max(1e-3, ...act);
  const lenCost = (L: number) => (L < 1.2 ? (1.2 - L) * 1.5 : 0) + (L > 2.4 ? (L - 2.4) * 1.5 : 0);
  const best: number[] = cand.map(() => Infinity);
  const prev: number[] = cand.map(() => -1);
  best[0] = 0;
  for (let i = 1; i < cand.length; i++) {
    for (let p = i - 1; p >= 0; p--) {
      const L = (cand[i] - cand[p]) / fps;
      if (L > maxS) break;
      if (L < minS || best[p] === Infinity) continue;
      const c = best[p] + (i === cand.length - 1 ? 0 : (act[cand[i]] / peak) * 3) + lenCost(L);
      if (c < best[i]) { best[i] = c; prev[i] = p; }
    }
  }
  let i = cand.length - 1;
  if (best[i] === Infinity) {
    // no valid tiling (clip shorter than minS, or a gap > maxS between minima): fixed-length pieces
    const out: Array<[number, number]> = [];
    const step = Math.round(2 * fps);
    for (let a = 0; a < n - 1; a += step) out.push([a, Math.min(n - 1, a + step)]);
    return out;
  }
  const cuts: number[] = [];
  while (i >= 0) { cuts.push(cand[i]); i = prev[i]; }
  cuts.reverse();
  const out: Array<[number, number]> = [];
  for (let k = 0; k + 1 < cuts.length; k++) out.push([cuts[k], cuts[k + 1]]);
  return out;
}

// ---------------- descriptors ----------------

const qa = new Quaternion(), qb = new Quaternion();
function angleBetween(a: Euler, b: Euler): number {
  eulerToQuat(a, qa); eulerToQuat(b, qb);
  return (2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))) * 180) / Math.PI;
}
const PARTS_OF: Record<BodyPart, JointName[]> = {
  head: ['neck', 'head'], spine: ['spine', 'chest'], left_arm: ['l_shoulder', 'l_elbow'], right_arm: ['r_shoulder', 'r_elbow'],
  legs: ['l_hip', 'l_knee', 'r_hip', 'r_knee'],
};

export interface SegmentStats {
  parts: BodyPart[];
  hand: 'left' | 'right' | 'both' | 'none';
  cyclic: boolean;
  contact: Contact;
  travelM: number;
  turnDeg: number;
  energy: number;
  startsRest: boolean;
  endsRest: boolean;
  /** Automatic tags and a short description. */
  tags: string[];
  description: string;
  /** Mean activity (m/s), for idle detection. */
  meanAct: number;
}

const unwrap = (a: number, b: number) => { let d = b - a; while (d > 180) d -= 360; while (d < -180) d += 360; return d; };

/** Is a frame close to standing at rest (arms hanging, trunk upright, legs straight)? */
export function isRestLike(f: Frame): boolean {
  const p = bodyPositions(f);
  const armDown = (['l', 'r'] as const).every((s) => p[`${s}_wrist`][1] < p.hips[1] + 0.12 && Math.hypot(p[`${s}_wrist`][0] - p[`${s}_shoulder`][0], p[`${s}_wrist`][2] - p[`${s}_shoulder`][2]) < 0.3);
  const trunk = p.neck[1] - p.hips[1];
  const upright = trunk > 0.47;
  return armDown && upright && p.hips[1] > 0.85;
}

/** Head yaw relative to the chest (deg, + = left): the head's forward axis in the chest frame. */
function headYawOf(r: FkResult): number {
  const fwd = new Vector3(0, 0, 1).applyQuaternion(r.rot.head).applyQuaternion(r.rot.chest.clone().invert());
  return (Math.atan2(fwd.x, fwd.z) * 180) / Math.PI;
}

/** Direction reversals of a 1-D signal that each travel at least `minAmp` (hysteresis). */
export function reversals(xs: number[], minAmp: number): number {
  if (xs.length < 3) return 0;
  let n = 0, dir = 0, hi = xs[0], lo = xs[0];
  for (const x of xs) {
    if (dir === 0) {
      hi = Math.max(hi, x); lo = Math.min(lo, x);
      if (hi - x >= minAmp) { dir = -1; lo = x; } else if (x - lo >= minAmp) { dir = 1; hi = x; }
    } else if (dir > 0) {
      if (x > hi) hi = x;
      else if (hi - x >= minAmp) { n++; dir = -1; lo = x; }
    } else {
      if (x < lo) lo = x;
      else if (x - lo >= minAmp) { n++; dir = 1; hi = x; }
    }
  }
  return n;
}

/** Count oscillation peaks of a 1-D signal (prominence-gated local maxima). */
function peaks(xs: number[], minProm: number): number[] {
  const out: number[] = [];
  for (let k = 2; k < xs.length - 2; k++) {
    if (xs[k] >= xs[k - 1] && xs[k] >= xs[k + 1] && xs[k] > xs[k - 2] && xs[k] > xs[k + 2]) {
      const lo = Math.min(...xs.slice(Math.max(0, k - 10), k)), hi = Math.min(...xs.slice(k + 1, k + 11));
      if (xs[k] - Math.max(lo, hi) >= minProm) out.push(k);
    }
  }
  return out;
}

export function describeSegment(frames: Frame[], a: number, b: number, act: number[], fps = TRACK_FPS, upperOnly = false): SegmentStats {
  const seg = frames.slice(a, b + 1);
  const pos = seg.map(bodyPositions);
  const tags: string[] = [];
  // per-part angular range (deg) of its joints vs the segment's first frame, and wrist travel
  const range = (p: BodyPart) => Math.max(...PARTS_OF[p].map((j) => Math.max(...seg.map((f) => angleBetween(seg[0].joints[j], f.joints[j])))));
  const pathLen = (j: JointName) => pos.slice(1).reduce((s, q, k) => s + Math.hypot(q[j][0] - pos[k][j][0], q[j][1] - pos[k][j][1], q[j][2] - pos[k][j][2]), 0);
  const lw = pathLen('l_wrist'), rw = pathLen('r_wrist');
  const travel = Math.hypot(seg[seg.length - 1].root.x - seg[0].root.x, seg[seg.length - 1].root.z - seg[0].root.z);
  let pathRoot = 0;
  for (let k = 1; k < seg.length; k++) pathRoot += Math.hypot(seg[k].root.x - seg[k - 1].root.x, seg[k].root.z - seg[k - 1].root.z);
  let turn = 0;
  for (let k = 1; k < seg.length; k++) turn += unwrap(seg[k - 1].root.yaw, seg[k].root.yaw);
  const ankleLift = Math.max(...pos.map((q) => Math.max(q.l_ankle[1], q.r_ankle[1]) - Math.min(q.l_ankle[1], q.r_ankle[1])));
  const anklePath = Math.max(pathLen('l_ankle'), pathLen('r_ankle'));
  // arm geometry in the chest's own frame (independent of a bow or a lean): elevation of shoulder->wrist, and the
  // wrist's side-to-side position (for waving swings)
  const chestLocal = seg.map((f) => {
    const r = fkFull(f.joints, { x: 0, y: 0, z: 0, yaw: 0 });
    const inv = r.rot.chest.clone().invert();
    const arm = (s: 'l' | 'r') => r.pos[`${s}_wrist`].clone().sub(r.pos[`${s}_shoulder`]).applyQuaternion(inv);
    return { l: arm('l'), r: arm('r'), headYaw: headYawOf(r) };
  });
  const elev = (s: 'l' | 'r') => Math.max(...chestLocal.map((c) => (Math.asin(Math.max(-1, Math.min(1, c[s].y / (c[s].length() || 1)))) * 180) / Math.PI));
  // a wave done with the wrist barely moves the wrist joint: count wrist / elbow angle swings too
  const angSwings = (j: JointName) => Math.max(...[0, 1, 2].map((ax) => reversals(seg.map((f) => f.joints[j][ax]), 12)));
  const armSwings = (s: 'l' | 'r') => Math.max(reversals(chestLocal.map((c) => c[s].x), 0.05), angSwings(`${s}_wrist`), angSwings(`${s}_elbow`));
  const sw = { l: armSwings('l'), r: armSwings('r') };
  const parts: BodyPart[] = [];
  if (range('head') > 12) parts.push('head');
  if (range('spine') > 10 || Math.max(...seg.map((f) => angleBetween(seg[0].joints.hips, f.joints.hips))) > 12) parts.push('spine');
  // an arm that moves, or one held up (a raised hand is part of the action even when it is still)
  if (lw > 0.25 || range('left_arm') > 20 || elev('l') > -25) parts.push('left_arm');
  if (rw > 0.25 || range('right_arm') > 20 || elev('r') > -25) parts.push('right_arm');
  if (!upperOnly && (pathRoot > 0.25 || anklePath > 0.2 || range('legs') > 20)) parts.push('legs');
  const la = parts.includes('left_arm'), ra = parts.includes('right_arm');
  const hand = la && ra ? (lw > 2.2 * rw && elev('l') > elev('r') - 20 ? 'left' : rw > 2.2 * lw && elev('r') > elev('l') - 20 ? 'right' : elev('l') > elev('r') + 35 ? 'left' : elev('r') > elev('l') + 35 ? 'right' : 'both') : la ? 'left' : ra ? 'right' : 'none';
  const side: 'l' | 'r' = hand === 'left' ? 'l' : hand === 'right' ? 'r' : rw >= lw ? 'r' : 'l';
  // contact
  const hipsMin = Math.min(...pos.map((q) => q.hips[1]));
  const lift = Math.max(...seg.map((f) => f.root.y - groundOffset(f.joints, { x: 0, y: 0, z: 0, yaw: 0 })));
  const contact: Contact = upperOnly ? 'planted' : lift > 0.06 ? 'airborne' : hipsMin < 0.55 ? 'seated' : hipsMin < 0.78 ? 'low' : travel > 0.35 || (pathRoot > 0.9 && travel > 0.2) ? 'travel' : ankleLift > 0.06 ? 'stepping' : 'planted';
  const swings = sw[side];
  const handUp = elev(side) > -25;
  const cyclic = (contact === 'travel' && pathRoot > 0.9) || (swings >= 3 && handUp);
  const energy = act.slice(a, b + 1).reduce((s, v) => s + v, 0) / (b - a + 1);
  const meanAct = energy;
  // shape tags
  const trunkPitch = Math.max(...pos.map((q) => (Math.atan2(q.neck[2] - q.hips[2], q.neck[1] - q.hips[1]) * 180) / Math.PI));
  const headPitch = seg.map((f) => f.joints.neck[0] + f.joints.head[0]);
  const headYaw = chestLocal.map((c) => c.headYaw);
  const words: string[] = [];
  for (const s of ['l', 'r'] as const) {
    const side = s === 'l' ? 'left' : 'right';
    if (!parts.includes(`${side}_arm` as BodyPart)) continue;
    const e = elev(s);
    if (e < -55) continue;
    const lvl = e > 55 ? 'overhead' : e > 20 ? 'head height' : e > -15 ? 'shoulder height' : 'chest height';
    tags.push(`${side}_hand_${lvl.replace(' ', '_')}`);
    if (e > -15) tags.push(`raise_${side}_hand`);
    words.push(`${side} hand up to ${lvl}`);
  }
  if (hand === 'both') tags.push('both_hands');
  if (cyclic && contact !== 'travel' && (la || ra)) {
    tags.push('oscillating', 'wave_like');
    if (swings >= 5) words.push(`the ${side === 'l' ? 'left' : 'right'} hand swings back and forth ${Math.round(swings / 2)} times`);
  }
  if (trunkPitch > 45) { tags.push('bows', 'lean_forward'); words.push(trunkPitch > 65 ? 'bows deeply from the hips' : `bows forward about ${Math.round(trunkPitch / 5) * 5} deg`); }
  else if (trunkPitch > 28) { tags.push('lean_forward'); words.push(`leans forward about ${Math.round(trunkPitch / 5) * 5} deg`); }
  else if (trunkPitch < -12) { tags.push('lean_back'); words.push('leans back'); }
  const hpRange = Math.max(...headPitch) - Math.min(...headPitch);
  const hyRange = Math.max(...headYaw) - Math.min(...headYaw);
  if (peaks(headPitch, 6).length >= 2) tags.push('nods');
  if (peaks(headYaw, 8).length >= 2) tags.push('head_shake');
  if (hyRange > 40) { tags.push('looks_around'); words.push('turns the head to look around'); }
  else if (hpRange > 20) words.push('head dips');
  if (contact === 'travel') {
    const fwd = seg[seg.length - 1].root, s0 = seg[0].root;
    const yr = (s0.yaw * Math.PI) / 180;
    const dz = (fwd.x - s0.x) * Math.sin(yr) + (fwd.z - s0.z) * Math.cos(yr);
    const dx = (fwd.x - s0.x) * Math.cos(yr) - (fwd.z - s0.z) * Math.sin(yr);
    const dir = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'sideways left' : 'sideways right') : dz >= 0 ? 'forward' : 'backward';
    tags.push('walks', `walk_${dir.replace(' ', '_')}`);
    words.push(`travels ${travel.toFixed(1)} m ${dir}`);
  } else if (contact === 'stepping') { tags.push('steps'); words.push('steps / shifts the feet'); }
  else if (contact === 'seated') { tags.push('sits'); words.push('sits or rises from sitting'); }
  else if (contact === 'low') { tags.push('crouches'); words.push('bends the knees low'); }
  else if (contact === 'airborne') { tags.push('jumps'); words.push('leaves the floor'); }
  if (Math.abs(turn) > 45) { tags.push(turn > 0 ? 'turn_left' : 'turn_right'); words.push(`turns ${Math.round(Math.abs(turn))} deg ${turn > 0 ? 'left' : 'right'}`); }
  const startsRest = isRestLike(seg[0]), endsRest = isRestLike(seg[seg.length - 1]);
  if (!parts.length || (energy < 0.35 && !parts.some((p) => p === 'left_arm' || p === 'right_arm') && elev('l') < -25 && elev('r') < -25)) { tags.push('idle', 'weight_shift'); words.push('stands with small weight shifts'); }
  const ends = startsRest && endsRest ? 'from rest back to rest' : startsRest ? 'starts at rest' : endsRest ? 'ends at rest' : 'mid-action';
  const description = `${words.length ? words.join(', ') : 'little visible motion'}; ${ends}; ${((b - a) / fps).toFixed(1)} s`;
  return { parts, hand, cyclic, contact, travelM: r3(travel), turnDeg: Math.round(turn), energy: r3(energy), startsRest, endsRest, tags, description, meanAct };
}
