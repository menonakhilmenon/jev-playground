// Swimming (docs/swim.md): "swim freestyle" / "front crawl" / "swim" / "swim laps", "swim breaststroke", "swim
// backstroke", "doggy paddle" and "tread water" are staged in a pool instead of the beats' picks.
//
// Why: the pose library is all standing poses and the compiler grounds the feet on the floor, so the router staged
// "swim freestyle" upright with one arm raised (raise_overhead / swing_back on stand / march legs) or bent forward with
// the arms out to the sides; "swim backstroke" was a lean back with both arms overhead, "tread water" a march in place
// (audit 2026-12-23e, out/swim/before, seeds 4101-4106). There was no water, no horizontal body and no stroke cycle.
//
// The whole clip is staged here, solved per frame and played raw (a real-motion window, like tool.ts's rowing): the
// swimmer is in the water from the start, the clip's opening rest keys are replaced. A pool prop (props.ts POOL) is
// drawn under the body with its waterline at POOL.water; the body floats at it. Per frame the solve sets the pelvis'
// position and orientation (prone / supine / inclined / upright, the body roll about its long axis), the trunk's twist,
// the head (turned to breathe), each arm by its wrist's path in the chest frame (a two-bone solve with an elbow pole:
// poses.leftArm, the right arm mirrored) and each leg by its knee / ankle targets in the pelvis frame (chair.aimLeg),
// then the anatomy projection (anatomy/feasible.ts). Cycle numbers are typical values from the swimming-biomechanics
// literature (stroke rates, body roll, kick counts), no mocap:
//   - freestyle: prone, ~6 deg off horizontal with the hips ~14 cm under the surface; alternating arms (entry ahead of
//     the shoulder, extension, catch with a high elbow, pull under the chest, push past the hip, exit by the thigh,
//     recovery over the water with the elbow high), 1.0-1.15 s per arm cycle; body roll ~40 deg to the pulling side
//     (the shoulders a quarter more than the hips); the head turned with the roll to breathe every 2 or 3 strokes; a
//     six-beat flutter kick; ~1 m/s;
//   - breaststroke: glide, out-sweep, in-sweep under the chin with the head and shoulders up to breathe, the hands
//     shot forward, the frog kick (heels to the seat with the knees apart, a whip out and together), the glide;
//     1.7-1.95 s a cycle, the speed surging after the kick;
//   - backstroke: supine, head still; alternating straight-arm recovery over the water (thumb out, little finger in)
//     and a bent-arm pull at the side, body roll ~35 deg, flutter kick; 1.25-1.4 s per arm cycle;
//   - doggy paddle: inclined ~38 deg with the head up and forward, short alternating paddles under the chin, a bent-knee
//     flutter, slow travel;
//   - tread water: upright, the head out of the water, sculling hands (figure-of-eight, palms down) and an eggbeater
//     kick (the knees wide, the shins circling alternately), no travel.
// Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, OFFSETS, fkFull, quatToEuler, type JointPose } from './skeleton.js';
import { leftArm, mirrorJoints } from './poses.js';
import { aimLeg } from './chair.js';
import { jointViolations, projectFeasible } from './anatomy/feasible.js';
import { POOL } from './props.js';

/** false = the old behaviour (the beats' picks, on the floor; env HUMANOID_SWIM=0). */
export const SWIM_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SWIM !== '0' };

export type SwimStroke = 'free' | 'breast' | 'back' | 'dog' | 'tread';
export interface SwimSpec { stroke: SwimStroke; /** "swim laps" / "across the pool": a longer, faster swim. */ laps: boolean }

// ---------- words ----------
/** Look-alike phrases: not swimming. */
const NOT_SWIM: RegExp[] = [
  /\b(?:head|room|eyes?|vision|world|mind|brain|thoughts?|screen|letters|words|page)\b[^.;]{0,20}\bswim\w*/g,
  /\bswim(?:s|ming)? (?:in|with) (?!(?:the|a|an|his|her|their|my|your|our|this|that|circles|place|water|pools?|lakes?|seas?|oceans?|rivers?|ponds?)\b)\w+/g,
  /\bswim(?:s|ming)? (?:in|with) (?:the |a |an |his |her |their |my |your )?(?:paperwork|debt|money|cash|work|emails?|data|thoughts?|ideas|tears|sweat|sauce|gravy|butter|oil|clothes|shirt|jacket|sweater|coat|dress|jeans|pants|trousers|details|information|requests|orders|offers|options|problems)\b/g,
  /\bsink or swim\b/g,
  /\bswimmingly\b/g,
  /\bswim(?:s|ming)? (?:against|with) the (?:tide|current) of\b/g,
  /\bswimming (?:pool|costume|trunks|cap|goggles|suit|lesson|class|coach|team)s?\b(?![^.;]{0,30}\bswim)/g,
  /\btread(?:s|ing)? water\b[^.;]{0,12}\b(?:financially|at work|in (?:his|her|their|my|your) (?:job|career|life)|until)\b/g,
];
const FREE_W = /\bfree ?-?style\b|\bfront ?-?crawl\b|\baustralian crawl\b|\bcrawl stroke\b/;
const BREAST_W = /\bbreast ?-?stroke\b|\bfrog (?:kick|stroke)\b/;
const BACK_W = /\bback ?-?stroke\b|\bswim\w* on (?:his |her |their |your |my |the )?back\b/;
const DOG_W = /\bdog(?:gy|gie)?[- ]?paddl\w*\b/;
const TREAD_W = /\btread(?:s|ing|ed)? water\b|\btrod water\b/;
const SWIM_W = /\bswim(?:s|ming)?\b|\bswam\b|\bgo(?:es|ing)? for a swim\b|\bdoes? (?:a few |some )?laps\b/;
const LAPS_W = /\blaps?\b|\blengths?\b|\bacross (?:the |a )?(?:pool|lake|river|lane)\b|\bto the (?:other )?(?:end|side|wall)\b|\bthe length of\b/;

/** The swim a prompt names, or undefined. */
export function swimOf(text: string): SwimSpec | undefined {
  let s = (text ?? '').toLowerCase();
  for (const re of NOT_SWIM) s = s.replace(re, ' ');
  const laps = LAPS_W.test(s);
  if (TREAD_W.test(s)) return { stroke: 'tread', laps: false };
  if (DOG_W.test(s)) return { stroke: 'dog', laps };
  if (BREAST_W.test(s)) return { stroke: 'breast', laps };
  if (BACK_W.test(s)) return { stroke: 'back', laps };
  if (FREE_W.test(s) || SWIM_W.test(s)) return { stroke: 'free', laps };
  return undefined;
}

interface BeatLike { beatIndex: number; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface SwimBeat { beatIndex: number; budgetMs?: number }
export interface SwimRun { spec: SwimSpec; beats: SwimBeat[] }

/** The swim run: every beat of the clip (the swimmer is in the water from the start to the end). */
export function swimRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): SwimRun | undefined {
  if (!SWIM_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec = swimOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex).map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) }));
  return { spec, beats };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function swimParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/** Swim time (ms) of a run: the beats' budgets x1.3 within [min, max] (laps: longer). */
const SPAN: [number, number] = [8000, 10500];
const LAPS_SPAN: [number, number] = [10000, 12500];
/** Stroke numbers: cycle (s, one full arm cycle; breaststroke the whole stroke), speed (m/s), body roll (deg), tilt (deg off horizontal, the head higher), the hips' depth under the waterline (m). */
export const FREE = { cycle: [1.05, 1.2] as const, speed: 1.0, roll: 40, shoulderShare: 0.25, tilt: 6, depth: 0.14, kicks: 6, breathTurn: 92, breathRoll: 14, breathLift: 0.03 } as const;
export const BREAST = { cycle: [1.7, 1.95] as const, speed: 0.72, surge: 0.7, tilt: 5, lift: 18, depth: 0.15 } as const;
export const BACK = { cycle: [1.25, 1.4] as const, speed: 0.85, roll: 35, tilt: 5, depth: 0.12, kicks: 6 } as const;
export const DOG = { cycle: [0.7, 0.82] as const, speed: 0.35, incline: 32, kick: [1.5, 1.8] as const } as const;
export const TREAD = { scull: [0.8, 0.95] as const, egg: [0.95, 1.1] as const, lean: 8, head: 0.01 } as const;
/** Laps: faster. */
const LAPS_SPEED = 1.15;

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const HIPS_Y = OFFSETS.hips[1];
const L1 = Math.abs(OFFSETS.l_elbow[1]), L2 = Math.abs(OFFSETS.l_wrist[1]);
const FRAME_MS = 1000 / 30;
const TAU = Math.PI * 2;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const frac = (x: number) => x - Math.floor(x);
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
/** A bump of half-width 1 (cos^2), 0 outside. */
const bump = (x: number) => (Math.abs(x) >= 1 ? 0 : Math.cos((Math.PI / 2) * x) ** 2);
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

type Vec = [number, number, number];
interface CP { u: number; p: Vec }
/** A closed Catmull-Rom path through control points at phases u (0 first, ascending, < 1): the point at phase u (wraps). */
export function loopPath(cps: readonly CP[]): (u: number) => Vector3 {
  const n = cps.length;
  const P = (i: number) => { const k = ((i % n) + n) % n; return V(...cps[k].p); };
  const U = (i: number) => cps[((i % n) + n) % n].u + Math.floor(i / n);
  return (u0: number) => {
    const u = frac(u0);
    let i = 0;
    while (i < n - 1 && u >= cps[i + 1].u) i++;
    const ua = U(i), ub = U(i + 1);
    const s = (u - ua) / (ub - ua);
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const m1 = p2.clone().sub(p0).multiplyScalar((ub - ua) / (U(i + 1) - U(i - 1)));
    const m2 = p3.clone().sub(p1).multiplyScalar((ub - ua) / (U(i + 2) - U(i)));
    const s2 = s * s, s3 = s2 * s;
    return p1.multiplyScalar(2 * s3 - 3 * s2 + 1).add(m1.multiplyScalar(s3 - 2 * s2 + s)).add(p2.multiplyScalar(-2 * s3 + 3 * s2)).add(m2.multiplyScalar(s3 - s2));
  };
}
/** A scalar closed path (same knots). */
const loopScalar = (cps: readonly { u: number; v: number }[]) => { const f = loopPath(cps.map((c) => ({ u: c.u, p: [c.v, 0, 0] as Vec }))); return (u: number) => f(u).x; };

/** An arm frame: the wrist's target (left-arm convention, chest frame, from the shoulder: +x out, +y up the spine, +z the front), the elbow's pole, the wrist. */
interface ArmT { w: Vector3; pole: Vector3; wrist: Euler }
/** A leg frame: knee / ankle targets (left-leg convention, pelvis frame, from the hip joint), the ankle's point (deg). */
interface LegT { knee: Vector3; ankle: Vector3; point: number }
/** A frame of the swim. */
interface Pose {
  /** The hips joint (the run's frame: x left, y up, z the way the swimmer travels). */
  P: Vector3;
  /** The pelvis' orientation. */
  q: Quaternion;
  spine: Euler; chest: Euler; neck: Euler; head: Euler;
  arms: Record<'l' | 'r', ArmT>;
  legs: Record<'l' | 'r', LegT>;
  /** Float the body so this joint is at this height (instead of P.y). */
  float?: { joint: JointName; y: number };
}

/** The pelvis orientation: pitched `pitch` deg forward from upright (90 = prone, the head the way of travel), rolled `roll` deg about the long axis (+ = the right side up), supine turned over. */
export function bodyQ(pitch: number, roll: number, supine = false, yaw = 0): Quaternion {
  const q = new Quaternion().setFromAxisAngle(V(0, 1, 0), yaw * DEG);
  q.multiply(new Quaternion().setFromAxisAngle(V(1, 0, 0), pitch * DEG));
  if (supine) q.multiply(new Quaternion().setFromAxisAngle(V(0, 1, 0), Math.PI));
  q.multiply(new Quaternion().setFromAxisAngle(V(0, 1, 0), (supine ? 1 : -1) * roll * DEG));
  return q;
}

/** Upper-arm / forearm directions reaching the wrist target w from the shoulder, the elbow toward the pole. */
function armDirs(w: Vector3, pole: Vector3): { upper: Vec; fore: Vec; hint: Vec } {
  const d = Math.max(0.12, Math.min(L1 + L2 - 1e-3, w.length()));
  const u = w.clone().normalize();
  const ca = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
  const a = Math.acos(ca);
  let v = pole.clone().addScaledVector(u, -pole.dot(u));
  if (v.lengthSq() < 1e-8) v = V(1, 0, 0).addScaledVector(u, -u.x);
  v.normalize();
  const E = u.clone().multiplyScalar(L1 * Math.cos(a)).addScaledVector(v, L1 * Math.sin(a));
  const fore = u.clone().multiplyScalar(d).sub(E).normalize();
  const up = E.normalize();
  return { upper: [up.x, up.y, up.z], fore: [fore.x, fore.y, fore.z], hint: [-v.x, -v.y, -v.z] };
}

/** The elbow swivels tried about the shoulder-wrist line (deg, from the path's pole): the one in the joints' ranges nearest the last frame's wins. */
const SWIVELS = [-80, -60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60, 80];
/** The previous frame's swivel per arm: it changes by at most a few degrees a frame. */
export type ElbowMemo = Partial<Record<'l' | 'r', number>>;

/** Solves a frame into joints and a root. */
function solve(pose: Pose, rest: JointPose, memo: ElbowMemo = {}): { joints: JointPose; root: { x: number; y: number; z: number; yaw: number } } {
  const j = { ...rest } as JointPose;
  j.hips = quatToEuler(pose.q);
  j.spine = pose.spine; j.chest = pose.chest; j.neck = pose.neck; j.head = pose.head;
  const root = { x: pose.P.x, y: pose.P.y - HIPS_Y, z: pose.P.z, yaw: 0 };
  const f = fkFull(j, root);
  for (const s of ['l', 'r'] as const) {
    const lg = pose.legs[s], m = s === 'l' ? 1 : -1;
    const hip = f.pos[`${s}_hip`], qh = f.rot.hips;
    const k = V(m * lg.knee.x, lg.knee.y, lg.knee.z).applyQuaternion(qh).add(hip);
    const a = V(m * lg.ankle.x, lg.ankle.y, lg.ankle.z).applyQuaternion(qh).add(hip);
    aimLeg(j, root, s, k, a, lg.point);
  }
  for (const s of ['l', 'r'] as const) {
    const ar = pose.arms[s];
    const axis = ar.w.clone().normalize();
    let best: { L: Partial<JointPose>; sw: number; v: number } | undefined;
    const prev = memo[s];
    // (the swivel moves at most 6 deg a frame from the last one: the elbow never flips)
    const cands = prev === undefined ? SWIVELS : [-6, -3, 0, 3, 6].map((d) => Math.max(-80, Math.min(80, prev + d)));
    for (const sw of cands) {
      const d = armDirs(ar.w, ar.pole.clone().applyAxisAngle(axis, sw * DEG));
      const L = leftArm(d.upper, d.fore, ar.wrist, d.hint) as Partial<JointPose>;
      const v = jointViolations(L).reduce((x, y) => x + y.excess, 0) + Math.abs(sw) * 0.01 + (prev !== undefined ? Math.abs(sw - prev) * 0.004 : 0);
      if (!best || v < best.v) best = { L, sw, v };
    }
    memo[s] = best!.sw;
    Object.assign(j, s === 'l' ? best!.L : (mirrorJoints(best!.L) as Partial<JointPose>));
  }
  const out = projectFeasible(j);
  if (pose.float) {
    const g = fkFull(out, root);
    root.y += pose.float.y - g.pos[pose.float.joint].y;
  }
  return { joints: out, root };
}

export interface SwimKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
/** The pool (the run's frame): its centre, its waterline (h), width (w) and length (len). */
export interface SwimSeat { kind: 'pool'; x: number; z: number; yaw: number; h: number; t0: number; t1: number; w: number; len: number }
export interface SwimRoutine {
  keys: SwimKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** Arm entries (ms): each hand going in ahead (freestyle / backstroke / doggy paddle), the breaststroke's out-sweep, a sculling cycle. */
  strokesMs: number[];
  /** Breaths (ms): the mouth turned / lifted out of the water (freestyle, breaststroke); empty when the face stays out. */
  breathsMs: number[];
  /** Kicks per second per leg. */
  kickHz: number;
  /** The waterline (m). */
  water: number;
  seat: SwimSeat;
  /** Forward travel over the run (m). */
  travel: number;
}
export interface SwimInput { run: SwimRun; rest: JointPose; seed?: number }

/** The run's swim time (ms). */
export function swimSpanMs(run: SwimRun): number {
  const span = run.spec.laps ? LAPS_SPAN : SPAN;
  const budget = run.beats.reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
  return Math.round(Math.max(span[0], Math.min(span[1], budget * 1.3)));
}

// ---------- the arm paths (left-arm convention, the chest frame, from the shoulder) ----------
// prone (freestyle): +y ahead (the way of travel), +z down (the belly side), +x out
const FREE_ARM: CP[] = [
  { u: 0.0, p: [0.05, 0.5, 0.13] }, // entry: in ahead of the shoulder, fingertips first
  { u: 0.11, p: [0.07, 0.53, 0.19] }, // extension forward under the surface
  { u: 0.24, p: [0.08, 0.37, 0.38] }, // catch: the hand down, the elbow high
  { u: 0.38, p: [-0.07, 0.08, 0.42] }, // pull under the chest
  { u: 0.51, p: [0.0, -0.3, 0.34] }, // push past the waist
  { u: 0.61, p: [0.08, -0.48, 0.12] }, // exit by the thigh
  { u: 0.71, p: [0.21, -0.28, -0.04] }, // recovery: the elbow out first, the hand trailing low (the roll lifts the side)
  { u: 0.82, p: [0.3, 0.06, -0.08] }, // the hand passing the shoulder, the elbow high
  { u: 0.92, p: [0.16, 0.36, 0.0] }, // reaching ahead for the entry
];
const FREE_POLE: CP[] = [
  { u: 0.0, p: [0.7, 0.1, -0.7] }, { u: 0.24, p: [0.9, 0.0, -0.45] }, { u: 0.42, p: [0.8, -0.1, -0.6] }, { u: 0.6, p: [0.4, 0.0, -0.9] }, { u: 0.78, p: [0.5, 0.0, -0.85] },
];
// prone (breaststroke): the whole stroke, both arms together
const BREAST_ARM: CP[] = [
  { u: 0.0, p: [-0.12, 0.52, 0.06] }, // the glide: streamlined ahead
  { u: 0.16, p: [0.06, 0.51, 0.09] }, // the out-sweep begins
  { u: 0.29, p: [0.25, 0.43, 0.15] }, // the hands wide
  { u: 0.39, p: [0.24, 0.22, 0.33] }, // the catch / in-sweep: down, the elbows high
  { u: 0.47, p: [-0.05, 0.1, 0.3] }, // the hands together under the chin
  { u: 0.57, p: [-0.11, 0.32, 0.16] }, // shot forward
  { u: 0.68, p: [-0.12, 0.52, 0.06] }, // streamlined again
  { u: 0.85, p: [-0.12, 0.525, 0.06] }, // the glide
];
const BREAST_POLE: CP[] = [{ u: 0.0, p: [1, 0, -0.3] }, { u: 0.39, p: [0.8, 0.0, -0.6] }, { u: 0.5, p: [1, -0.2, 0.2] }, { u: 0.7, p: [1, 0, -0.3] }];
// supine (backstroke): +y toward the head (the way of travel), +z the front (up, out of the water), +x out
const BACK_ARM: CP[] = [
  { u: 0.0, p: [0.15, 0.52, -0.09] }, // entry overhead, little finger first, just under the surface
  { u: 0.1, p: [0.26, 0.42, -0.22] }, // the catch: deeper and out
  { u: 0.25, p: [0.3, 0.08, -0.22] }, // the pull: the elbow bent, the hand out at the shoulder
  { u: 0.38, p: [0.2, -0.3, -0.18] }, // the push toward the feet
  { u: 0.48, p: [0.08, -0.52, -0.06] }, // the finish by the thigh
  { u: 0.56, p: [0.06, -0.5, 0.13] }, // out of the water, thumb first
  { u: 0.7, p: [0.06, -0.2, 0.5] }, // straight up
  { u: 0.85, p: [0.09, 0.3, 0.44] }, // over the shoulder
];
const BACK_POLE: CP[] = [{ u: 0.0, p: [0.6, 0, -0.8] }, { u: 0.25, p: [0.3, 0, -1] }, { u: 0.48, p: [0.6, 0, -0.6] }, { u: 0.7, p: [1, 0, 0] }];

export function swimRoutine(inp: SwimInput): SwimRoutine {
  const { run, rest } = inp;
  const stroke = run.spec.stroke;
  const R = rng((inp.seed ?? 0) * 7919 + 911);
  const total = swimSpanMs(run);
  const W = POOL.water;
  const vk = run.spec.laps ? LAPS_SPEED : 1;
  const strokes: number[] = [];
  const breaths: number[] = [];
  let kickHz = 0;
  /** Travel at time t (s) along +z. */
  let travelAt: (ts: number) => number = () => 0;
  let program: (ts: number) => Pose;
  const flat = (): Euler => [0, 0, 0];

  if (stroke === 'free' || stroke === 'back') {
    const cfg = stroke === 'free' ? FREE : BACK;
    const Tc = lerp(cfg.cycle[0], cfg.cycle[1], R());
    const phi0 = 0.1 + 0.2 * R();
    const arm = loopPath(stroke === 'free' ? FREE_ARM : BACK_ARM);
    const pole = loopPath(stroke === 'free' ? FREE_POLE : BACK_POLE);
    const speed = cfg.speed * vk;
    travelAt = (ts) => speed * ts + 0.04 * Math.sin(TAU * 2 * (ts / Tc + phi0)) / (TAU * 2 / Tc);
    // the kick: six beats a cycle (three per leg), the legs opposite
    const fk = cfg.kicks / 2 / Tc;
    kickHz = fk;
    // breaths (freestyle): every 2 strokes on one side, or every 3 alternating, at the recovering arm's side
    const every = R() < 0.5 ? 2 : 3;
    const breathEv: { c: number; s: 'l' | 'r' }[] = [];
    if (stroke === 'free') {
      // the right arm recovers around phi = k + 0.3, the left around k + 0.8
      for (let k = -1; k < total / 1000 / Tc + 2; k++) {
        if (every === 2) breathEv.push({ c: k + 0.3, s: 'r' });
        else breathEv.push({ c: 1.5 * k + 0.3, s: k % 2 === 0 ? 'r' : 'l' });
      }
      for (const e of breathEv) { const tm = ((e.c - phi0) * Tc) * 1000; if (tm >= 0 && tm <= total) breaths.push(Math.round(tm)); }
    }
    for (let k = 0; k < total / 1000 / Tc + 1; k++) for (const off of [0, 0.5]) { const tm = (k + off - phi0) * Tc * 1000; if (tm >= 0 && tm <= total) strokes.push(Math.round(tm)); }
    program = (ts) => {
      const phi = ts / Tc + phi0;
      const uL = frac(phi), uR = frac(phi + 0.5);
      // the roll: the right side up while the right arm recovers (phi ~ 0.3), the left while the left does (~0.8)
      let roll = cfg.roll * Math.cos(TAU * (phi - 0.3));
      let turn = 0;
      for (const e of breathEv) {
        const b = bump((phi - e.c) / 0.34);
        if (b > 0) { turn += (e.s === 'r' ? -1 : 1) * FREE.breathTurn * b; roll += (e.s === 'r' ? 1 : -1) * FREE.breathRoll * b; }
      }
      const sh = stroke === 'free' ? FREE.shoulderShare : 0.2;
      const pitch = 90 - cfg.tilt;
      const q = bodyQ(pitch, roll * (1 - sh), stroke === 'back');
      // the trunk twists the rest of the roll into the shoulders (about the long axis)
      const tw = (stroke === 'back' ? 1 : -1) * roll * sh;
      const legs = {} as Record<'l' | 'r', LegT>;
      for (const s of ['l', 'r'] as const) {
        const th = TAU * fk * ts + (s === 'l' ? 0 : Math.PI);
        // hip flexion (+ = toward the belly: the down-kick prone, the up-kick supine), the knee bending at the end of the up-beat
        // (supine the knee bends the foot down: a shallower bend, the thigh carried higher)
        const a = ((stroke === 'back' ? 9 : 5) + 12 * Math.sin(th)) * DEG;
        const b = ((stroke === 'back' ? 4 : 5) + (stroke === 'back' ? 16 : 20) * (0.5 + 0.5 * Math.cos(th + Math.PI / 2 + 0.6))) * DEG;
        const c = a - b;
        const knee = V(0.01, -Math.cos(a), Math.sin(a)).multiplyScalar(0.42);
        legs[s] = { knee, ankle: knee.clone().add(V(0.005, -Math.cos(c), Math.sin(c)).multiplyScalar(0.4)), point: 44 + 4 * Math.sin(th) };
      }
      const armOf = (u: number): ArmT => ({ w: arm(u), pole: pole(u).normalize(), wrist: stroke === 'free' ? [lerp(-10, 12, ss((u - 0.1) / 0.2) * (1 - ss((u - 0.6) / 0.1))), 0, 0] : [0, 0, 0] });
      // (a breath lifts the head a little out of the bow wave)
      const bob = 0.012 * Math.sin(TAU * 2 * phi) + (stroke === 'free' ? FREE.breathLift * Math.abs(turn) / FREE.breathTurn : 0);
      return {
        P: V(0.01 * Math.sin(TAU * phi), W - cfg.depth + bob, travelAt(ts)),
        q,
        spine: [0, tw * 0.5, 0], chest: [stroke === 'free' ? -3 : 2, tw * 0.5, 0],
        neck: [stroke === 'free' ? -8 : 10, turn * 0.55, 0], head: [stroke === 'free' ? -4 : 4, turn * 0.45, 0],
        arms: { l: armOf(uL), r: armOf(uR) },
        legs,
      };
    };
  } else if (stroke === 'breast') {
    const Tc = lerp(BREAST.cycle[0], BREAST.cycle[1], R());
    const phi0 = 0.7 + 0.1 * R();
    const arm = loopPath(BREAST_ARM);
    const pole = loopPath(BREAST_POLE);
    const speed = BREAST.speed * vk;
    // the speed surges after the kick (u ~ 0.8) and drops in the recovery (u ~ 0.3)
    travelAt = (ts) => speed * ts + speed * BREAST.surge * Math.sin(TAU * (ts / Tc + phi0 - 0.8)) / (TAU / Tc);
    kickHz = 1 / Tc;
    for (let k = 0; k < total / 1000 / Tc + 1; k++) {
      const a = (k + 0.16 - phi0) * Tc * 1000, b = (k + 0.45 - phi0) * Tc * 1000;
      if (a >= 0 && a <= total) strokes.push(Math.round(a));
      if (b >= 0 && b <= total) breaths.push(Math.round(b));
    }
    // the frog kick (pelvis frame, prone: +z down): straight, drawn up (the heels to the seat, the knees apart), the whip out and together
    const knee = loopPath([
      { u: 0.0, p: [0.01, -0.42, 0.0] }, { u: 0.4, p: [0.02, -0.42, 0.02] }, { u: 0.55, p: [0.11, -0.33, 0.2] }, { u: 0.61, p: [0.13, -0.34, 0.2] },
      { u: 0.7, p: [0.15, -0.39, 0.09] }, { u: 0.8, p: [0.01, -0.42, 0.0] },
    ]);
    const ankle = loopPath([
      { u: 0.0, p: [0.0, -0.82, 0.02] }, { u: 0.4, p: [0.02, -0.8, 0.0] }, { u: 0.55, p: [0.2, -0.3, -0.18] }, { u: 0.61, p: [0.27, -0.27, -0.16] },
      { u: 0.7, p: [0.38, -0.66, 0.0] }, { u: 0.8, p: [0.0, -0.82, 0.02] },
    ]);
    const point = loopScalar([{ u: 0.0, v: 42 }, { u: 0.43, v: 30 }, { u: 0.55, v: -18 }, { u: 0.66, v: -10 }, { u: 0.8, v: 44 }]);
    program = (ts) => {
      const u = frac(ts / Tc + phi0);
      // the head and shoulders rise in the in-sweep to breathe, back down as the hands shoot forward
      const lift = bump((u - 0.45) / 0.17);
      const pitch = 90 - (BREAST.tilt + BREAST.lift * lift);
      const ar: ArmT = { w: arm(u), pole: pole(u).normalize(), wrist: [0, 0, 0] };
      const lg: LegT = { knee: knee(u), ankle: ankle(u), point: point(u) };
      return {
        P: V(0, W - BREAST.depth - 0.06 * lift + 0.04 * bump((u - 0.62) / 0.12), travelAt(ts)),
        q: bodyQ(pitch, 0),
        spine: [-4 * lift, 0, 0], chest: [-6 * lift, 0, 0], neck: [-6 - 24 * lift, 0, 0], head: [-4 - 10 * lift, 0, 0],
        arms: { l: ar, r: { ...ar } },
        legs: { l: lg, r: { ...lg } },
      };
    };
  } else if (stroke === 'dog') {
    const Tc = lerp(DOG.cycle[0], DOG.cycle[1], R());
    const fk = lerp(DOG.kick[0], DOG.kick[1], R());
    kickHz = fk;
    const phi0 = R();
    const speed = DOG.speed * vk;
    travelAt = (ts) => speed * ts + 0.015 * Math.sin(TAU * 2 * (ts / Tc + phi0)) / (TAU * 2 / Tc);
    for (let k = 0; k < total / 1000 / Tc + 1; k++) for (const off of [0, 0.5]) { const tm = (k + off - phi0) * Tc * 1000; if (tm >= 0 && tm <= total) strokes.push(Math.round(tm)); }
    program = (ts) => {
      const phi = ts / Tc + phi0;
      const armOf = (u: number): ArmT => {
        // a short paddle under the chin: reach ahead near the surface, press down and back, up and ahead again
        const th = TAU * u;
        return { w: V(-0.03 + 0.02 * Math.sin(th), 0.3 + 0.12 * Math.cos(th), 0.24 + 0.1 * Math.sin(th)), pole: V(1, -0.3, 0.5).normalize(), wrist: [10 * Math.sin(th), 0, 0] };
      };
      const legs = {} as Record<'l' | 'r', LegT>;
      for (const s of ['l', 'r'] as const) {
        const th = TAU * fk * ts + (s === 'l' ? 0 : Math.PI);
        const a = (28 + 16 * Math.sin(th)) * DEG;
        const b = (50 + 26 * Math.sin(th + 1.3)) * DEG;
        const c = a - b;
        const knee = V(0.03, -Math.cos(a), Math.sin(a)).multiplyScalar(0.42);
        legs[s] = { knee, ankle: knee.clone().add(V(0.01, -Math.cos(c), Math.sin(c)).multiplyScalar(0.4)), point: 20 + 10 * Math.sin(th) };
      }
      const roll = 6 * Math.sin(TAU * phi);
      return {
        P: V(0, W - 0.5, travelAt(ts)),
        q: bodyQ(90 - DOG.incline, roll),
        spine: [-6, 0, 0], chest: [-6, 0, 0], neck: [-32, 4 * Math.sin(TAU * phi * 0.25), 0], head: [-22, 0, 0],
        arms: { l: armOf(frac(phi)), r: armOf(frac(phi + 0.5)) },
        legs,
        float: { joint: 'head', y: W - 0.01 + 0.01 * Math.sin(TAU * 2 * phi) },
      };
    };
  } else {
    // tread water: upright, the head out, sculling hands, an eggbeater kick
    const Ts = lerp(TREAD.scull[0], TREAD.scull[1], R());
    const Te = lerp(TREAD.egg[0], TREAD.egg[1], R());
    kickHz = 1 / Te;
    const ph = R();
    for (let k = 0; k < total / 1000 / Ts + 1; k++) { const tm = (k - ph) * Ts * 1000; if (tm >= 0 && tm <= total) strokes.push(Math.round(tm)); }
    program = (ts) => {
      const th = TAU * (ts / Ts + ph);
      // the hands scull out and in, palms down, in a flat figure of eight in front of the waist
      const armOf = (k: number): ArmT => ({
        w: V(0.14 + 0.13 * Math.sin(th), -0.27 + 0.03 * Math.sin(2 * th), 0.3 + 0.04 * Math.cos(2 * th) * k),
        pole: V(1, 0.35, -0.6).normalize(),
        wrist: [0, 0, 0],
      });
      const legs = {} as Record<'l' | 'r', LegT>;
      for (const s of ['l', 'r'] as const) {
        const ps = TAU * (ts / Te + ph) + (s === 'l' ? 0 : Math.PI);
        const knee = V(0.6, -0.2, 0.75).normalize().multiplyScalar(0.42);
        legs[s] = { knee, ankle: knee.clone().add(V(0.2 + 0.17 * Math.cos(ps), -0.9, -0.22 + 0.2 * Math.sin(ps)).normalize().multiplyScalar(0.4)), point: 5 + 10 * Math.sin(ps) };
      }
      const tsec = ts;
      return {
        P: V(0.01 * Math.sin(TAU * tsec / 3.1), W - 0.62, 0.015 * Math.sin(TAU * tsec / 2.3)),
        q: bodyQ(TREAD.lean + 2 * Math.sin(TAU * tsec / 2.3), 2.5 * Math.sin(TAU * tsec / 3.1), false, 6 * Math.sin(TAU * tsec / 7.3)),
        spine: [2, 0, 0], chest: [2, 0, 0], neck: [-6, 14 * Math.sin(TAU * tsec / 5.7), 0], head: [-4, 10 * Math.sin(TAU * tsec / 5.7), 0],
        arms: { l: armOf(1), r: armOf(-1) },
        legs,
        float: { joint: 'head', y: W + TREAD.head + 0.015 * Math.sin(2 * th) },
      };
    };
  }

  // ---- frames (30 fps) ----
  const ts: number[] = [];
  for (let i = 0; i <= Math.ceil(total / FRAME_MS); i++) ts.push(Math.min(total, Math.round(i * FRAME_MS)));
  const times = ts.filter((x, i, a) => i === 0 || x > a[i - 1]);
  const beatMs = new Map<number, [number, number]>();
  {
    const sum = run.beats.reduce((s, b) => s + (b.budgetMs ?? 1300), 0);
    let a = 0;
    for (const b of run.beats) { const z = a + (total * (b.budgetMs ?? 1300)) / sum; beatMs.set(b.beatIndex, [Math.round(a), Math.round(z)]); a = z; }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const keys: SwimKey[] = [];
  const memo: ElbowMemo = {};
  for (const [ki, tt] of times.entries()) {
    const { joints, root } = solve(program(tt / 1000), rest, memo);
    const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
    keys.push({ tMs: tt, joints, root: { x: r4(root.x), y: r4(root.y), z: r4(root.z), yaw: 0 }, beatIndex: beatAt(tt), kind: ki === times.length - 1 ? 'pose' : 'hold' });
  }
  const travel = travelAt(total / 1000) - travelAt(0);
  const z0 = travelAt(0);
  // the pool: a lane around the swim, from behind the start to past the finish
  const back = 1.8, ahead = 2.6;
  const len = Math.round((Math.max(6, travel + back + ahead)) * 100) / 100;
  const seat: SwimSeat = { kind: 'pool', x: 0, z: Math.round((z0 - back + len / 2) * 1000) / 1000, yaw: 0, h: W, t0: 0, t1: -1, w: POOL.width, len };
  if (stroke === 'tread') seat.z = 0;
  return { keys, durationMs: total, beatMs, strokesMs: strokes.sort((a, b) => a - b), breathsMs: breaths.sort((a, b) => a - b), kickHz: Math.round(kickHz * 100) / 100, water: W, seat, travel: Math.round(travel * 100) / 100 };
}
