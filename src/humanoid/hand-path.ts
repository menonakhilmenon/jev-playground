// Hand paths (docs/gen-bench.md "Hand paths"): an arm move's hand travels a planned, nearly straight path, the arm
// solved along it, instead of each arm joint's rotation being interpolated on its own.
//
// Joint-space interpolation swings the hand on an arc: a shoulder that adducts and depresses at once, under a trunk that
// turns into the move ahead of the arm, carries the hand sideways at shoulder height first and drops it last (a chop
// that slices sideways). Real reaching and striking is planned in hand space: the path is nearly straight with a
// bell-shaped speed (Morasso 1981; Flash & Hogan 1985); in the motionlib and CMU / Bandai takes the hand's path
// relative to the hips is 1.07-1.09 x its chord, its largest deviation 0.12 (strikes) - 0.17 (gestures) of it.
//
// Plan (per clip, cached; HandPathSpec on a generic clip, compile.ts): the keys as they play (overlap lag and part
// timing, no layers) sampled every GRID_MS; each wrist in the body's root frame (the root's position on the floor and
// its heading: the trunk's turn is part of the path, the walk's travel and a turn of the whole body are not). Its
// strokes (speed peaks, the timing metric's edges; chord >= MIN_CHORD, outside `off` windows) are replanned: the hand
// moves along the chord with the keyed stroke's timing (onset, peak time, end, so the effort easing, overshoot and
// settle are kept) and its peak speed (speedKeep: the shorter path does not play slower), with kappa of the keyed path's deviation from it left in (kappa =
// the planned deviation for its speed over the keyed one's, at most 1; a stroke is a strike only on the script's strike
// and load beats, every other one a gesture, which is left as keyed unless it bows further than real ones do). The arm reaches it with the elbow's flexion set
// for the distance and the shoulder swung by the least rotation onto the direction: the keyed swivel, twist and hand
// orientation are carried along, and a stroke's ends are the keys exactly. Where the solved arm would go into the
// torso or head, or past its joint ranges, further than the keyed arm does, closer to the shoulder than the keyed path
// comes, or would turn the upper arm or forearm faster than the keyed arm, the stroke keeps more of the keyed path
// (kappa raised in steps to 1: the path bends around the body).
//
// Apply (sample.ts): the plan's per-time correction (a chest-frame swing of the upper arm and an elbow flexion delta,
// interpolated between grid times) is put on the sampled arm, so every reader of the key path (the layers' chain
// sampler too) sees the same arm. Pure, deterministic, browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName, RootTransform } from './types.js';
import { OFFSETS, eulerToQuat, fkFull, quatToEuler, type JointPose } from './skeleton.js';
import { maxViolation } from './anatomy/feasible.js';
import { armDepth } from './idle.js';

/** On a clip: the windows (ms) where the keys play as they are (dance, cycles, gaits, real motion, hands at the floor). */
export interface HandPathSpec {
  off: [number, number][];
  /** The windows (ms) of the script's strike and load beats (beat-effort.ts): only a stroke inside one is a strike. */
  strike?: [number, number][];
}

export const HAND_PATH = {
  /** Plan grid (ms). */
  gridMs: 10,
  /** Shortest chord (m) replanned. */
  minChord: 0.15,
  /** A stroke's speed peak (m/s) to count; its edges at this share of the peak or a minimum under half of it. */
  minPeak: 0.3, edge: 0.15,
  /**
   * The planned path's largest deviation from the chord (over the chord) for a stroke on a strike or load beat, slow
   * (peak <= slowV m/s) and fast (>= fastV), between by the peak: a fast one set so the clip as played (the layers and
   * the overlap lag add their own curve) matches the real strikes' p50 (world frame 0.12); a slow one only past the
   * real p90 (0.37). Other beats' strokes are left as keyed: their p50 is already about real (0.18, real 0.17), and
   * straightening a slow arm's swing folds the elbow into the body (the pairwise judge preferred the keyed swing 20 / 1).
   */
  devGesture: 0.37, devStrike: 0.06, slowV: 1.5, fastV: 3,
  /** Kappa steps when the planned arm meets the body or its ranges. */
  kappaSteps: 4,
  /** Allowed: torso / head depth past the keyed arm's (m), joint-range excess past the keyed arm's (deg). */
  depthSlack: 0.005, depthFloor: 0.02, violSlack: 2,
  /** The planned reach stays at least this share of the keyed stroke's shortest shoulder-wrist distance (gesture, strike). */
  reachKeep: [0.9, 0.6] as [number, number],
  /** A grid step's turn of the solved upper arm / forearm: at most this x the keyed arm's, or turnFloor deg. */
  turnShare: 2, turnFloor: 6,
  /**
   * The planned wrist (m/s, root frame) at most vMax, the solved elbow (world) at most elbowMax, or the keyed one's
   * speed (the layers on top add up to ~1 m/s: at 4.4 the judge's 5 m/s line was crossed on 15 of 300 tune clips).
   */
  vMax: 3.4, elbowMax: 4,
};

/** HUMANOID_HAND_PATH=1 turns it on (off by default: docs/gen-bench.md "Hand paths"). */
export const handPathOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_HAND_PATH === '1';

type Side = 'l' | 'r';
type Sampler = (tMs: number) => { joints: Record<JointName, Euler>; root: RootTransform };

/** Per side: grid start, and per grid time the swing quaternion (x, y, z, w) and elbow delta (deg); empty = no stroke. */
export interface HandPathPlan { t0: number; n: number; arms: Partial<Record<Side, { q: Float64Array; dx: Float64Array; i0: number; i1: number }>>; strokes: { side: Side; t0: number; t1: number; kappa: number; dev: number }[] }

const UPPER = Math.abs(OFFSETS.l_elbow[1]);
const FORE = Math.abs(OFFSETS.l_wrist[1]);
const REACH_MAX = UPPER + FORE - 0.012, REACH_MIN = 0.12;
const DEG = Math.PI / 180;

const interior = (d: number) => Math.acos(Math.max(-1, Math.min(1, (UPPER * UPPER + FORE * FORE - d * d) / (2 * UPPER * FORE))));

/** Wrist relative to the shoulder in the chest frame, for the arm's local shoulder and elbow rotations. */
function armWrist(side: Side, sh: Quaternion, el: Quaternion, out: Vector3): Vector3 {
  const e = OFFSETS[`${side}_elbow` as JointName], w = OFFSETS[`${side}_wrist` as JointName];
  out.set(w[0], w[1], w[2]).applyQuaternion(el).add(new Vector3(e[0], e[1], e[2]));
  return out.applyQuaternion(sh);
}

/** The arm's correction toward a chest-frame wrist target: the swing and the elbow delta. */
function solveArm(side: Side, shE: Euler, elE: Euler, target: Vector3): { q: Quaternion; dx: number } {
  const sh = eulerToQuat(shE, new Quaternion());
  const w0 = armWrist(side, sh, eulerToQuat(elE, new Quaternion()), new Vector3());
  const d0 = Math.max(REACH_MIN, Math.min(REACH_MAX, w0.length()));
  const d1 = Math.max(REACH_MIN, Math.min(REACH_MAX, target.length()));
  // elbow: x = -flexion; the interior angle at the elbow is 180 - flexion
  const flex0 = -elE[0];
  const flex1 = Math.max(0, Math.min(150, flex0 - (interior(d1) - interior(d0)) / DEG));
  const dx = flex0 - flex1;
  const w1 = armWrist(side, sh, eulerToQuat([elE[0] + dx, elE[1], elE[2]], new Quaternion()), new Vector3());
  const q = new Quaternion().setFromUnitVectors(w1.normalize(), target.clone().normalize());
  return { q, dx };
}

/** The upper arm's and the forearm's directions (chest frame) of a pose's arm. */
function armSegs(side: Side, j: Record<JointName, Euler>): { u: Vector3; f: Vector3 } {
  const sh = eulerToQuat(j[`${side}_shoulder` as JointName], new Quaternion()), el = eulerToQuat(j[`${side}_elbow` as JointName], new Quaternion());
  const e = OFFSETS[`${side}_elbow` as JointName], w = OFFSETS[`${side}_wrist` as JointName];
  return { u: new Vector3(e[0], e[1], e[2]).applyQuaternion(sh).normalize(), f: new Vector3(w[0], w[1], w[2]).applyQuaternion(el).applyQuaternion(sh).normalize() };
}

/** The arm with a correction applied. */
function applyArm(j: Record<JointName, Euler>, side: Side, q: Quaternion, dx: number): void {
  const s = `${side}_shoulder` as JointName, e = `${side}_elbow` as JointName;
  j[s] = quatToEuler(q.clone().multiply(eulerToQuat(j[s], new Quaternion())));
  j[e] = [j[e][0] + dx, j[e][1], j[e][2]];
}

function gauss(xs: Float64Array, sigma: number): Float64Array {
  const n = xs.length, out = new Float64Array(n), R = Math.ceil(3 * sigma);
  const w = Array.from({ length: 2 * R + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * sigma * sigma)));
  for (let i = 0; i < n; i++) { let a = 0, b = 0; for (let k = -R; k <= R; k++) { const m = Math.min(n - 1, Math.max(0, i + k)); a += w[k + R] * xs[m]; b += w[k + R]; } out[i] = a / b; }
  return out;
}

/** Strokes of a speed track: [onset, end] index pairs (judge/timing.ts strokesOf's rule). */
function strokes(v: Float64Array): [number, number][] {
  const n = v.length, out: [number, number][] = [];
  for (let i = 1; i < n - 1; i++) {
    if (!(v[i] >= v[i - 1] && v[i] > v[i + 1] && v[i] >= HAND_PATH.minPeak)) continue;
    const vp = v[i], E = HAND_PATH.edge;
    let on = i; while (on > 0 && v[on - 1] < v[on] + 1e-9 && v[on] > E * vp) on--;
    while (on > 0 && v[on] > E * vp && !(v[on - 1] >= v[on] && v[on] < 0.5 * vp)) on--;
    let end = i; while (end < n - 1 && v[end] > E * vp && !(v[end + 1] >= v[end] && v[end] < 0.5 * vp)) end++;
    let big = true;
    for (let k = on; k <= end; k++) if (v[k] > vp || (v[k] === vp && k < i)) { big = false; break; }
    if (big) out.push([on, end]);
  }
  return out;
}

/**
 * Progress along a replanned stroke (0 -> 1 per grid step) that keeps the keyed stroke's peak speed: the keyed path
 * is longer than its chord, so its own arc-length share would play the straight path slower (tune strikes 3.2 -> 2.7
 * m/s). The keyed per-step distances raised to a power p >= 1 (bisected) and normalised: the same onset, peak time and
 * ends, a sharper bell whose peak over the chord equals the keyed peak (at most HAND_PATH.vMax).
 */
function speedKeep(cum: Float64Array, chord: number, stepMax: number): Float64Array {
  const n = cum.length, d = new Float64Array(n);
  let dk = 0;
  for (let i = 1; i < n; i++) { d[i] = Math.max(0, cum[i] - cum[i - 1]); dk = Math.max(dk, d[i]); }
  const dmax = Math.min(dk, Math.max(stepMax, 0));
  const peakAt = (p: number) => { let sum = 0, mx = 0; for (let i = 1; i < n; i++) { const w = (d[i] / (dk || 1)) ** p; sum += w; mx = Math.max(mx, w); } return sum > 0 ? (chord * mx) / sum : 0; };
  let lo = 1, hi = 1;
  if (peakAt(1) < dmax) { hi = 6; for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (peakAt(m) < dmax) lo = m; else hi = m; } }
  const p = hi;
  const out = new Float64Array(n);
  let sum = 0;
  for (let i = 1; i < n; i++) { sum += (d[i] / (dk || 1)) ** p; out[i] = sum; }
  for (let i = 1; i < n; i++) out[i] = sum > 0 ? out[i] / sum : i / (n - 1);
  return out;
}

/** The plan of a clip (sampler: the keys as they play, without the hand path). */
export function planHandPath(durationMs: number, spec: HandPathSpec, sample: Sampler): HandPathPlan {
  const G = HAND_PATH.gridMs;
  const n = Math.max(2, Math.floor(durationMs / G) + 1);
  const plan: HandPathPlan = { t0: 0, n, arms: {}, strokes: [] };
  const frames = Array.from({ length: n }, (_, i) => sample(Math.min(durationMs, i * G)));
  const fks = frames.map((f) => fkFull(f.joints, f.root));
  const inOff = (a: number, b: number) => spec.off.some(([x, y]) => a < y && b > x);
  for (const side of ['l', 'r'] as const) {
    const W = `${side}_wrist` as JointName, S = `${side}_shoulder` as JointName;
    // the wrist in the root frame
    const P = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    for (let i = 0; i < n; i++) {
      const r = frames[i].root, w = fks[i].pos[W];
      const yw = -r.yaw * DEG, dx = w.x - r.x, dz = w.z - r.z;
      P[0][i] = dx * Math.cos(yw) + dz * Math.sin(yw); P[1][i] = w.y; P[2][i] = -dx * Math.sin(yw) + dz * Math.cos(yw);
    }
    const Ps = P.map((c) => gauss(c, 1.5));
    const v = new Float64Array(n);
    for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); v[i] = Math.hypot(Ps[0][b] - Ps[0][a], Ps[1][b] - Ps[1][a], Ps[2][b] - Ps[2][a]) / (((b - a) * G) / 1000); }
    let q: Float64Array | undefined, dxs: Float64Array | undefined, i0 = n, i1 = -1;
    for (const [on, end] of strokes(v)) {
      if (end - on < 3 || inOff(on * G, end * G)) continue;
      const at = (i: number) => new Vector3(P[0][i], P[1][i], P[2][i]);
      const A = at(on), B = at(end), C = B.clone().sub(A), chord = C.length();
      if (chord < HAND_PATH.minChord) continue;
      const cum = new Float64Array(end - on + 1);
      for (let i = on + 1; i <= end; i++) cum[i - on] = cum[i - on - 1] + at(i).distanceTo(at(i - 1));
      const len = cum[end - on];
      if (!(len > 0)) continue;
      const u = C.clone().divideScalar(chord);
      let dev = 0, vp = 0;
      for (let i = on; i <= end; i++) { const d = at(i).sub(A); dev = Math.max(dev, d.sub(u.clone().multiplyScalar(d.dot(u))).length()); vp = Math.max(vp, v[i]); }
      dev /= chord;
      // only the script's strike and load beats (beat-effort.ts); the planned bow by the stroke's speed
      const tA = on * G, tB = end * G;
      const struck = (spec.strike ?? []).some(([x, y]) => tA < y && tB > x);
      if (!struck) continue;
      const f = Math.max(0, Math.min(1, (vp - HAND_PATH.slowV) / (HAND_PATH.fastV - HAND_PATH.slowV)));
      const devReal = HAND_PATH.devGesture + (HAND_PATH.devStrike - HAND_PATH.devGesture) * f;
      if (dev <= devReal) continue;
      const k0 = devReal / dev;
      const sig = speedKeep(cum, chord, (HAND_PATH.vMax * G) / 1000);
      const reachKeep = HAND_PATH.reachKeep[0] + (HAND_PATH.reachKeep[1] - HAND_PATH.reachKeep[0]) * f;
      let minReach = Infinity;
      for (let i = on; i <= end; i++) minReach = Math.min(minReach, fks[i].pos[W].distanceTo(fks[i].pos[S]));
      let done: { q: Quaternion; dx: number }[] | undefined, kappa = 1;
      for (let step = 0; step < HAND_PATH.kappaSteps && !done; step++) {
        kappa = k0 + ((1 - k0) * step) / HAND_PATH.kappaSteps;
        const res: { q: Quaternion; dx: number }[] = [];
        let ok = true;
        let prev: { a: Vector3; b: Vector3; u: Vector3; v: Vector3 } | undefined;
        let prevEl: [Vector3, Vector3] | undefined;
        let prevT: Vector3 | undefined;
        for (let i = on; i <= end && ok; i++) {
          const s = cum[i - on] / len;
          const line = A.clone().addScaledVector(C, s);
          const tgt = A.clone().addScaledVector(C, sig[i - on]).addScaledVector(at(i).sub(line), kappa);
          // the planned hand no faster than vMax (or the keyed hand)
          if (prevT && tgt.distanceTo(prevT) > Math.max((HAND_PATH.vMax * G) / 1000, 1.05 * at(i).distanceTo(at(i - 1)))) { ok = false; break; }
          prevT = tgt;
          // root frame -> world -> the shoulder, chest frame
          const r = frames[i].root, yw = r.yaw * DEG;
          const wx = r.x + tgt.x * Math.cos(yw) + tgt.z * Math.sin(yw), wz = r.z - tgt.x * Math.sin(yw) + tgt.z * Math.cos(yw);
          const tc = new Vector3(wx, tgt.y, wz).sub(fks[i].pos[S]).applyQuaternion(fks[i].rot.chest.clone().invert());
          const J = frames[i].joints;
          // not through the shoulder: a line closer to it than the keyed path folds the elbow shut and spins the arm
          if (tc.length() < reachKeep * minReach) { ok = false; break; }
          const sol = solveArm(side, J[S], J[`${side}_elbow` as JointName], tc);
          const J2 = { ...J };
          applyArm(J2, side, sol.q, sol.dx);
          const arm = (x: Record<JointName, Euler>) => ({ [S]: x[S], [`${side}_elbow`]: x[`${side}_elbow` as JointName] }) as Partial<JointPose>;
          const d0 = armDepth(J, r, side), d1 = armDepth(J2, r, side);
          // no faster turn of the upper arm or the forearm than the keyed arm makes (or HAND_PATH.turnFloor deg a step)
          const seg = armSegs(side, J), seg2 = armSegs(side, J2);
          if (prev) {
            const lim = (x: Vector3, y: Vector3) => Math.max(HAND_PATH.turnFloor * DEG, HAND_PATH.turnShare * x.angleTo(y));
            if (seg2.u.angleTo(prev.u) > lim(seg.u, prev.a) || seg2.f.angleTo(prev.v) > lim(seg.f, prev.b)) ok = false;
          }
          // the elbow (world) no faster than elbowMax (or the keyed elbow)
          const cq = fks[i].rot.chest, sp = fks[i].pos[S];
          const el = seg2.u.clone().multiplyScalar(UPPER).applyQuaternion(cq).add(sp), elK = fks[i].pos[`${side}_elbow` as JointName];
          if (prevEl && el.distanceTo(prevEl[0]) > Math.max((HAND_PATH.elbowMax * G) / 1000, 1.05 * elK.distanceTo(prevEl[1]))) ok = false;
          prevEl = [el, elK];
          prev = { a: seg.u, b: seg.f, u: seg2.u, v: seg2.f };
          if (d1 > Math.max(HAND_PATH.depthFloor, d0 + HAND_PATH.depthSlack) && d1 > d0) ok = false;
          else if (maxViolation(arm(J2)) > maxViolation(arm(J)) + HAND_PATH.violSlack) ok = false;
          res.push(sol);
        }
        if (ok) done = res;
      }
      if (!done) continue;
      q ??= new Float64Array(4 * n).map((_, k) => (k % 4 === 3 ? 1 : 0));
      dxs ??= new Float64Array(n);
      done.forEach((sol, k) => { const i = on + k; q![4 * i] = sol.q.x; q![4 * i + 1] = sol.q.y; q![4 * i + 2] = sol.q.z; q![4 * i + 3] = sol.q.w; dxs![i] = sol.dx; });
      i0 = Math.min(i0, on); i1 = Math.max(i1, end);
      plan.strokes.push({ side, t0: on * G, t1: end * G, kappa: Math.round(kappa * 1000) / 1000, dev: Math.round(dev * 1000) / 1000 });
    }
    if (q && dxs) plan.arms[side] = { q, dx: dxs, i0, i1 };
  }
  return plan;
}

const _qa = new Quaternion(), _qb = new Quaternion();
/** Put the plan's correction at t on the sampled arm joints (in place); joints of an arm not given are left alone. */
export function applyHandPath(plan: HandPathPlan, joints: Record<JointName, Euler>, tMs: number): void {
  const G = HAND_PATH.gridMs;
  for (const side of ['l', 'r'] as const) {
    const a = plan.arms[side];
    if (!a || !joints[`${side}_shoulder` as JointName] || !joints[`${side}_elbow` as JointName]) continue;
    const f = Math.max(0, Math.min(plan.n - 1, tMs / G));
    const i = Math.min(plan.n - 2, Math.floor(f)), u = f - i;
    if (i + 1 < a.i0 || i > a.i1) continue;
    _qa.set(a.q[4 * i], a.q[4 * i + 1], a.q[4 * i + 2], a.q[4 * i + 3]);
    _qb.set(a.q[4 * i + 4], a.q[4 * i + 5], a.q[4 * i + 6], a.q[4 * i + 7]);
    const dx = a.dx[i] + (a.dx[i + 1] - a.dx[i]) * u;
    if (_qa.w === 1 && _qb.w === 1 && dx === 0) continue;
    applyArm(joints, side, _qa.slerp(_qb, u), dx);
  }
}
