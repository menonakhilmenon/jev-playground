// Foot lock (docs/gen-bench.md "Footfalls"): planted feet stay on their spots outside the planned gaits of a generic clip.
//
// Why: a generic clip moves between library poses by blending joint angles. When the legs pose changes on a standing
// beat (stand -> stand_wide, a crouch, a squat, a sit, march legs held in place), the blend moves the ankles over the
// floor: a planted foot glided 5-20 cm (a widening stance 13-16 cm, a crouch 5-6 cm). That was most of the generic
// foot_sliding fails (43 of 48 over the quality2 / held-out runs were on `stay` beats, not on walks).
//
// What: from the clip as sampled (keys + layers), each foot low on the floor is locked where it touched down (the leg
// re-solved by two-bone IK onto the spot). When the pose carries the foot further than STEP_TRIG_M from its spot, the
// foot steps there: it lifts (an arc STEP_LIFT_M high), travels to where the pose settles and is set down, one foot at a
// time, the pelvis shifting part of the way over the standing foot meanwhile (and lowering when the step is out of the
// leg's reach). A step longer than STEP_MAX_M (a lunge out) is the pose's own: the foot is handed back to the pose over a
// few frames. A foot the pose lifts is free (kicks, knee lifts); so are both feet with the hips below LOW_HIPS_M (a sit,
// a kneel). Windows the compile stages its own footwork in are skipped: gaits, real-motion legs, and every beat with a
// staging of its feet (jumps, hops, kicks, spins, throws, floor reaches, kneels, pushes, carries, exercises, stomps).
//
// The plan is precomputed per clip at 30 Hz (a pure function of the clip, cached) and applied at sampling time, so
// the judge, the renderer and the browser see the same motion. Clips without `footlock` sample exactly as before.
// Pure; browser-safe.
import { Vector3 } from 'three';
import type { JointName, RootTransform } from './types.js';
import { OFFSETS, fkFull, type JointPose } from './skeleton.js';
import { solveLeg } from './gait.js';
import { centerOfMass } from './judge/beats.js';
import { JOINTS } from './types.js';

/** false = no foot lock (env HUMANOID_FOOTLOCK=0, read at call time): generic clips compile and sample as before. */
export const footLockOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_FOOTLOCK !== '0';

/** The clip's foot-lock spec (compile.ts): windows (ms) whose feet the compile planned itself. */
export interface FootLockSpec { skip: [number, number][] }

const FRAME_MS = 1000 / 30;
/** An ankle within this of the clip's standing ankle height is on the floor (the judge's plantedTolM). */
const PLANTED_M = 0.02;
const PLANTED_OUT_M = 0.035;
/** Hips below this (m): down on the floor (the judge's balanceLowHipsM). */
const LOW_HIPS_M = 0.45;
/** Drift of the pose's foot from its spot that makes the foot step (m). */
export const STEP_TRIG_M = 0.03;
/** The pose's foot is still travelling above this speed (m/s): the step goes to where it settles. */
const SETTLE_MS = 0.08;
/** Step duration (frames): at least, at most of the look-ahead. */
const STEP_MIN_FR = 9;
const STEP_LOOK_FR = 18;
/** Swing foot lift (m) for a short / a long step. */
export const STEP_LIFT_M = 0.05;
/** During a step the body's centre of mass goes to within this of the standing foot's middle (m), shifting from this
 *  many frames before the lift to this many after the landing. */
const SHIFT_NEAR_M = 0.04;
const SHIFT_PRE_FR = 6;
const SHIFT_POST_FR = 8;
/** Frames at the end of a planted run that hand the foot back to the pose. */
const RELEASE_FR = 3;
const RELEASE_MAX_FR = 12;
/** The standing foot's most ankle height over standing while the other foot steps (m). */
const STAND_FLAT_M = 0.012;
/** A step longer than this (a lunge out) is the pose's own: the foot is handed to the pose instead (m). */
const STEP_MAX_M = 0.4;
/** The leg's reach (m): a stepping foot's target beyond it from the shifted hip lowers the pelvis (the standing knee bends). */
const REACH_M = 0.97 * (Math.abs(OFFSETS.l_knee[1]) + Math.abs(OFFSETS.l_ankle[1]));
const DROP_MAX_M = 0.18;
const DROP_SMOOTH_FR = 4;

interface FootTrack { x: Float64Array; y: Float64Array; z: Float64Array; on: Uint8Array }
export interface FootLockPlan { n: number; l: FootTrack; r: FootTrack; sx: Float64Array; sz: Float64Array; sy: Float64Array; steps: { foot: 'l' | 'r'; t0: number; t1: number; from: [number, number]; to: [number, number] }[] }

interface Sample { joints: Record<JointName, [number, number, number]>; root: RootTransform }

const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** The plan: per frame, each foot's locked ankle target (on = locked or stepping) and the pelvis shift. Pure. */
export function planFootLock(durationMs: number, spec: FootLockSpec, sample: (tMs: number) => Sample): FootLockPlan {
  const n = Math.max(2, Math.ceil(durationMs / FRAME_MS) + 1);
  const P = { l: [] as Vector3[], r: [] as Vector3[] };
  const roots: RootTransform[] = [];
  const com: [number, number][] = [];
  const hip = { l: [] as Vector3[], r: [] as Vector3[] };
  const hipsY: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = sample(Math.min(durationMs, i * FRAME_MS));
    const f = fkFull(s.joints as JointPose, s.root);
    P.l.push(f.pos.l_ankle.clone());
    P.r.push(f.pos.r_ankle.clone());
    roots.push(s.root);
    hipsY.push(f.pos.hips.y);
    hip.l.push(f.pos.l_hip.clone());
    hip.r.push(f.pos.r_hip.clone());
    const world = {} as Record<JointName, [number, number, number]>;
    for (const j of JOINTS) world[j] = [f.pos[j].x, f.pos[j].y, f.pos[j].z];
    const c = centerOfMass({ t: 0, world } as never);
    com.push([c[0], c[2]]);
  }
  const stand = Math.min(P.l[0].y, P.r[0].y);
  const skip = (i: number) => spec.skip.some(([a, b]) => i * FRAME_MS >= a - FRAME_MS && i * FRAME_MS <= b + FRAME_MS);
  const planted = { l: new Uint8Array(n), r: new Uint8Array(n) };
  // (hysteresis: a planted foot stays planted until it is PLANTED_OUT_M up, so a pose that raises it a little does not
  // hand a foot held back by the lock to the pose in one frame)
  // (down on the floor, the hips below LOW_HIPS_M: a sit / kneel, not a standing stance; its feet are the pose's)
  for (const s of ['l', 'r'] as const) for (let i = 0; i < n; i++) planted[s][i] = !skip(i) && hipsY[i] >= LOW_HIPS_M && (P[s][i].y <= stand + PLANTED_M || (i > 0 && planted[s][i - 1] === 1 && P[s][i].y <= stand + PLANTED_OUT_M)) ? 1 : 0;
  const mk = (): FootTrack => ({ x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n), on: new Uint8Array(n) });
  const T = { l: mk(), r: mk() };
  const steps: FootLockPlan['steps'] = [];
  type St = { ax: number; az: number; step?: { s0: number; e: number; fx: number; fz: number; gx: number; gz: number; lift: number } } | null;
  const st: Record<'l' | 'r', St> = { l: null, r: null };
  /** The last step's landing (frame): the next step waits until the weight has come back over both feet. */
  let lastEnd = -1e9;
  const runEnd = (s: 'l' | 'r', i: number) => { let k = i; while (k + 1 < n && planted[s][k + 1]) k++; return k; };
  const drift = (s: 'l' | 'r', i: number) => { const a = st[s]; return a ? Math.hypot(P[s][i].x - a.ax, P[s][i].z - a.az) : 0; };
  for (let i = 0; i < n; i++) {
    // the foot that has drifted further steps first
    const order: ('l' | 'r')[] = drift('l', i) >= drift('r', i) ? ['l', 'r'] : ['r', 'l'];
    for (const s of order) {
      const o = s === 'l' ? 'r' : 'l';
      const p = P[s][i];
      const tr = T[s];
      if (!planted[s][i]) { st[s] = null; tr.x[i] = p.x; tr.y[i] = p.y; tr.z[i] = p.z; continue; }
      if (!st[s]) st[s] = { ax: p.x, az: p.z };
      const a = st[s]!;
      // (a step needs the other foot on the floor to stand on: on one foot the planted one stays put)
      if (!a.step && drift(s, i) > STEP_TRIG_M && st[o] && !st[o]!.step && i >= lastEnd + SHIFT_PRE_FR + SHIFT_POST_FR) {
        // step to where the pose's foot settles (within the planted run and the look-ahead)
        const end = runEnd(s, i);
        let k = i;
        while (k < end && k < i + STEP_LOOK_FR && Math.hypot(P[s][k + 1].x - P[s][k].x, P[s][k + 1].z - P[s][k].z) / (FRAME_MS / 1000) > SETTLE_MS) k++;
        const e = Math.min(end, Math.max(k, i + STEP_MIN_FR));
        const d = Math.hypot(P[s][e].x - a.ax, P[s][e].z - a.az);
        if (d > STEP_MAX_M) {
          // (the rest of the planted run follows the pose: released over the last frames below)
          for (let k = i; k <= end; k++) planted[s][k] = 0;
          st[s] = null; tr.x[i] = p.x; tr.y[i] = p.y; tr.z[i] = p.z;
          continue;
        }
        if (e - i >= 4) {
          a.step = { s0: i, e, fx: a.ax, fz: a.az, gx: P[s][e].x, gz: P[s][e].z, lift: Math.min(0.08, STEP_LIFT_M + 0.15 * Math.max(0, d - 0.1)) };
          lastEnd = e;
          steps.push({ foot: s, t0: Math.round(i * FRAME_MS), t1: Math.round(e * FRAME_MS), from: [a.ax, a.az], to: [P[s][e].x, P[s][e].z] });
        }
      }
      tr.on[i] = 1;
      if (a.step) {
        const { s0, e, fx, fz, gx, gz, lift } = a.step;
        const u = (i - s0) / (e - s0);
        // (lifted first, set down early: the last fifth of the step is the weight coming back onto it)
        const h = ss((u - 0.1) / 0.62);
        tr.x[i] = fx + (gx - fx) * h;
        tr.z[i] = fz + (gz - fz) * h;
        tr.y[i] = p.y + lift * Math.sin(Math.PI * Math.min(1, u / 0.8));
        if (i >= e) { a.ax = gx; a.az = gz; a.step = undefined; }
        continue;
      }
      tr.x[i] = a.ax; tr.y[i] = p.y; tr.z[i] = a.az;
    }
  }
  // hand the foot back to the pose over the last frames of a planted run (no jump at the lift-off)
  for (const s of ['l', 'r'] as const) {
    const tr = T[s];
    for (let i = 1; i < n; i++) {
      if (!(tr.on[i - 1] && !tr.on[i])) continue;
      // (longer for a foot held far from the pose's: at most ~2 cm a frame)
      const gap = Math.hypot(tr.x[i - 1] - P[s][i - 1].x, tr.z[i - 1] - P[s][i - 1].z);
      const nr = Math.max(RELEASE_FR, Math.min(RELEASE_MAX_FR, Math.ceil(gap / 0.02)));
      for (let k = 1; k <= nr && i - k >= 0 && tr.on[i - k]; k++) {
        const w = k / (nr + 1);
        const j = i - k, p = P[s][j];
        tr.x[j] = p.x + (tr.x[j] - p.x) * w;
        tr.z[j] = p.z + (tr.z[j] - p.z) * w;
      }
    }
  }
  // the standing foot flat on the floor while the other steps (a pose that raises it a little, within the hysteresis,
  // had both feet off the floor mid-step)
  for (const stp of steps) {
    const o = T[stp.foot === 'l' ? 'r' : 'l'];
    for (let i = Math.round(stp.t0 / FRAME_MS); i <= Math.min(n - 1, Math.round(stp.t1 / FRAME_MS)); i++) if (o.on[i]) o.y[i] = Math.min(o.y[i], stand + STAND_FLAT_M);
  }
  // the pelvis over the standing foot while the other steps: the centre of mass to within SHIFT_NEAR_M of the standing
  // foot's middle, eased in before the lift, held through the swing, eased out after the landing
  const sx = new Float64Array(n), sz = new Float64Array(n);
  for (const stp of steps) {
    const i0 = Math.round(stp.t0 / FRAME_MS), i1 = Math.round(stp.t1 / FRAME_MS);
    const os = stp.foot === 'l' ? 'r' : 'l';
    const o = T[os];
    // (inside the standing foot's locked run: the shift is back to 0 before that foot is handed to the pose)
    let r0 = i0, r1 = i0;
    while (r0 > 0 && o.on[r0 - 1]) r0--;
    while (r1 + 1 < n && o.on[r1 + 1]) r1++;
    const a = Math.max(0, r0, i0 - SHIFT_PRE_FR), b = Math.min(n - 1, r1, i1 + SHIFT_POST_FR);
    const up = i0 + 0.12 * (i1 - i0), down = Math.max(up, Math.min(i1, b - SHIFT_POST_FR / 2));
    for (let i = a; i <= b; i++) {
      const w = i < up ? ss((i - a) / Math.max(1, up - a)) : i > down ? ss((b - i) / Math.max(1, b - down)) : 1;
      const yaw = roots[i].yaw * Math.PI / 180;
      if (!o.on[i]) continue;
      const fx = o.x[i] + 0.05 * Math.sin(yaw), fz = o.z[i] + 0.05 * Math.cos(yaw);
      const dx = fx - com[i][0] - sx[i], dz = fz - com[i][1] - sz[i];
      const d = Math.hypot(dx, dz);
      if (d <= SHIFT_NEAR_M) continue;
      const k = w * (1 - SHIFT_NEAR_M / d);
      sx[i] += k * dx;
      sz[i] += k * dz;
    }
  }
  // the pelvis lowers where the stepping foot's spot is out of the leg's reach from the shifted hip (a wide step out
  // with the weight over the other foot bends the standing knee), smoothed
  const need = new Float64Array(n);
  for (const stp of steps) {
    const i0 = Math.round(stp.t0 / FRAME_MS), i1 = Math.round(stp.t1 / FRAME_MS);
    const tr = T[stp.foot];
    for (let i = Math.max(0, i0 - SHIFT_PRE_FR); i <= Math.min(n - 1, i1 + SHIFT_POST_FR); i++) {
      const hp = hip[stp.foot][i];
      const fx = tr.on[i] ? tr.x[i] : P[stp.foot][i].x, fy = tr.on[i] ? tr.y[i] : P[stp.foot][i].y, fz = tr.on[i] ? tr.z[i] : P[stp.foot][i].z;
      const h = Math.hypot(hp.x + sx[i] - fx, hp.z + sz[i] - fz);
      const v = hp.y - fy;
      need[i] = Math.max(need[i], Math.min(DROP_MAX_M, v - Math.sqrt(Math.max(0, REACH_M * REACH_M - h * h))));
    }
  }
  const sy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let k = Math.max(0, i - DROP_SMOOTH_FR); k <= Math.min(n - 1, i + DROP_SMOOTH_FR); k++) m = Math.max(m, need[k] * (1 - Math.abs(k - i) / (DROP_SMOOTH_FR + 1)));
    sy[i] = -m;
  }
  return { n, l: T.l, r: T.r, sx, sy, sz, steps };
}

const _v = new Vector3();
/** The sample with the plan applied at tMs: the pelvis shift, then each locked foot's leg re-solved onto its spot. */
export function applyFootLock<S extends Sample>(plan: FootLockPlan, s: S, tMs: number): S {
  const f = Math.max(0, Math.min(plan.n - 1, tMs / FRAME_MS));
  const i = Math.min(plan.n - 2, Math.floor(f)), w = f - i;
  const onL = plan.l.on[i] || plan.l.on[i + 1], onR = plan.r.on[i] || plan.r.on[i + 1];
  const L = (a: Float64Array) => a[i] + (a[i + 1] - a[i]) * w;
  const moved = Math.abs(L(plan.sx)) + Math.abs(L(plan.sy)) + Math.abs(L(plan.sz)) > 1e-6;
  if (!onL && !onR && !moved) return s;
  const joints = { ...s.joints } as JointPose;
  const fk0 = fkFull(joints, s.root);
  const root = { ...s.root, x: s.root.x + L(plan.sx), y: s.root.y + L(plan.sy), z: s.root.z + L(plan.sz) };
  for (const [side, tr, on] of [['l', plan.l, onL], ['r', plan.r, onR]] as const) {
    // (a free foot under a shifted / lowered pelvis stays where the pose has it)
    if (!on) { if (moved) solveLeg(joints, root, side, fk0.pos[`${side}_ankle`].clone(), fk0.rot[`${side}_ankle`]); continue; }
    // a frame that is not locked (the run's edge) takes the pose's own foot
    const own = fk0.pos[`${side}_ankle`];
    const g = (a: Float64Array, k: number, ownV: number) => ((side === 'l' ? plan.l : plan.r).on[k] ? a[k] : ownV);
    const x = g(tr.x, i, own.x) + (g(tr.x, i + 1, own.x) - g(tr.x, i, own.x)) * w;
    const y = g(tr.y, i, own.y) + (g(tr.y, i + 1, own.y) - g(tr.y, i, own.y)) * w;
    const z = g(tr.z, i, own.z) + (g(tr.z, i + 1, own.z) - g(tr.z, i, own.z)) * w;
    solveLeg(joints, root, side, _v.set(x, y, z).clone(), fk0.rot[`${side}_ankle`]);
  }
  return { ...s, joints, root };
}
