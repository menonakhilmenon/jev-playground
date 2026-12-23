// One-foot hopping, skipping, hopscotch and balancing on one leg (docs/hop.md): "hop on one foot", "hop on your left
// foot", "hop forward on one leg", "hop three times on your right foot", "skip happily", "play hopscotch" and "balance
// on one leg" are staged per frame instead of the beats' picks.
//
// Why: the router picked jump_tuck legs on a hop root (a retrieved two-footed CMU hop, 49_02, or legcycle.ts's 'hop'
// cycle), so a one-foot hop played as a stand on one leg with the pelvis bobbing 6 cm: ~140 ms "flights" in which the
// stance foot barely left the floor (the stance knee straight, no take-off on the toes, no landing absorb), the arms
// at rest or a hand on the hip, no travel for "hop forward" (a step_forward root played a kick_right pose and one
// step), and a two-foot shuffle / a march in place for "skip" and half of the hopscotch runs (audit 2026-12-23e,
// out/hop/before, seeds 4201-4206).
//
// Here the whole clip is planned as foot contacts (where and when each foot is on the floor) and flights, and solved
// per frame on the fall pass's body model (fall.ts solveBody: each foot an ankle target with its pitch, gait.solveLeg
// two-bone legs with the knee forward, direction-pose arms, the anatomy projection). The pelvis follows a ballistic
// arc in the air (g = 9.81, the take-off speed g * flight / 2), and on the floor a Hermite curve that meets the
// flight's speeds with a dip (the stance knee absorbs the landing, then extends to push off); a planted foot rolls up
// onto its toe just as far as the pelvis' height needs (the toe stays put: no slide), so take-offs and landings are on
// the forefoot. In single support the pelvis is set over the stance foot so the centre of mass is over it.
//   - hop: on one foot (the named one, else by seed), the free leg tucked behind (thigh ~15 deg forward, knee ~90),
//     the arms out and bent, lifting at each take-off; ~2.1 hops/s (480 ms: 260 ms on the floor, 220 ms in the air);
//     the count the words name ("three times"), else 6-8 by the beats' time; forward ~0.4 m a hop when asked;
//   - skip: step-hop alternating (a step onto a foot, a hop on it, a step onto the other), the swing knee driven up in
//     front (thigh ~65 deg) during the hop, the opposite arm swinging forward, ~0.9 m/s;
//   - hopscotch: a chalk grid on the floor (props.ts 'hopscotch'): hop, hop, hop on one foot into squares 1-3, a
//     two-foot landing astride 4|5, a hop onto one foot into 6, both feet in 7|8, a jump turn, and back the same way;
//   - balance: the free knee raised in front (thigh ~70 deg, knee ~90), the arms out, a 3-5 s hold with small
//     corrections (the pelvis' sway, the arms' and the trunk's adjustments), then the foot back down.
// Cycle numbers: typical values for in-place one-leg hopping (2-2.5 Hz, flight 0.15-0.25 s) and children's skipping
// from the biomechanics literature; no mocap. Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { JOINTS } from './types.js';
import { ANKLE_HEIGHT, DEG, OFFSETS, eulerToQuat, fkFull, groundOffset, quatToEuler, type JointPose } from './skeleton.js';
import { ankleFrom } from './gait.js';
import { solveBody, type ArmDir, type Body, type FallKey, type LegPlant } from './fall.js';
import { HOPSCOTCH } from './props.js';

/** false = the old behaviour (the beats' picks / the leg cycle; env HUMANOID_HOP=0). */
export const HOP_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_HOP !== '0' };

export type HopKind = 'hop' | 'skip' | 'hopscotch' | 'balance';
export interface HopSpec {
  kind: HopKind;
  /** The stance foot the words name (hop / balance). */
  side?: 'l' | 'r';
  /** The count the words name ("three times"). */
  count?: number;
  /** Travel forward (hop: "forward", "across"; skip unless "in place"). */
  forward: boolean;
}

// ---------- words ----------
const SIDE_W = '(?:one|1|a single|(?:the|his|her|their|your|my) (?:left|right))';
/** One-foot hops: "hop on one foot", "hops three times on the left leg", "one-legged hops", "on one foot, hop". */
const HOP1_W = new RegExp(`\\bhop(?:s|ping|ped)?\\b(?:\\s+[\\w']+){0,5}?\\s+on\\s+${SIDE_W}\\s+(?:foot|leg)\\b|\\bone[- ](?:footed|legged) hop\\w*|\\bhop\\w* one[- ](?:footed|legged)\\b|\\bon one (?:foot|leg)\\b[^.;]{0,30}\\bhop(?:s|ping|ped)?\\b`);
const HOPSCOTCH_W = /\bhop ?-?scotch\b/;
/** Skipping (the step-hop): "skip happily", "skips along", "skipping down the street"; not "skip breakfast". */
const SKIP_W = /\bskip(?:s|ping|ped)?\b(?=\s*(?:$|[,.;!?]|\band\b|happily|merrily|joyfully|cheerfully|gleefully|playfully|lightly|along|around|about|forwards?|ahead|across|down (?:the|a)\b|up (?:the|a)\b|through|in (?:a )?circles?|in place|on the spot|like\b|with joy|toward|towards|away|off\b|back\b|home|over to|to the (?!end|next|part|good|chorus|bottom|top|finish|ending|point|conclusion|section|chapter|last|final|credits)))/;
const NOT_SKIP = /\bskip(?:s|ping|ped)? (?:a |the )?rope\b|\bskipping rope\b|\bskip(?:s|ping|ped)? (?:stones?|rocks?)\b/;
const BALANCE_W = new RegExp(`\\b(?:balanc\\w*|stand(?:s|ing)?|stood|pos(?:e|es|ing)|holds?|holding)\\b(?:\\s+[\\w']+){0,3}?\\s+on\\s+${SIDE_W}\\s+(?:foot|leg)\\b|\\bone[- ]legged (?:stand|balance)\\b|\\bflamingo (?:stand|pose)\\b|\\bstand like a flamingo\\b`);
const FORWARD_W = /\bforwards?\b|\bacross\b|\balong\b|\bahead\b|\baround the (?:room|yard|park)\b|\bdown the (?:street|road|hall|path|sidewalk)\b|\bto the (?:other side|door|wall|end of)\b|\bthrough the\b/;
const IN_PLACE_W = /\bin place\b|\bon the spot\b|\bin one place\b|\bstationary\b|\bwithout (?:moving|travel\w*)\b/;
const NUM: Record<string, number> = { once: 1, one: 1, twice: 2, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, 'a couple of': 2, 'a few': 3 };

/** The hop / skip / hopscotch / balance a prompt names, or undefined. */
export function hopOf(text: string): HopSpec | undefined {
  const s = (text ?? '').toLowerCase();
  const sideOf = (): 'l' | 'r' | undefined => {
    const m = s.match(/\b(?:on|onto) (?:the |his |her |their |your |my )?(left|right) (?:foot|leg)\b/) ?? s.match(/\b(left|right)[- ](?:footed|legged)\b/);
    return m ? (m[1] === 'left' ? 'l' : 'r') : undefined;
  };
  const count = (): number | undefined => {
    const m = s.match(/\b(once|twice|one|two|three|four|five|six|seven|eight|nine|ten|a couple of|a few|\d+)(?: (?:more )?times?\b| hops?\b)/) ?? s.match(/\b(once|twice)\b/);
    if (!m) return undefined;
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
    return n ? Math.max(1, Math.min(12, n)) : undefined;
  };
  const side = sideOf();
  if (HOPSCOTCH_W.test(s)) return { kind: 'hopscotch', forward: true, ...(side ? { side } : {}) };
  if (HOP1_W.test(s)) {
    const c = count();
    return { kind: 'hop', forward: FORWARD_W.test(s) && !IN_PLACE_W.test(s), ...(side ? { side } : {}), ...(c ? { count: c } : {}) };
  }
  if (SKIP_W.test(s) && !NOT_SKIP.test(s)) {
    const c = count();
    return { kind: 'skip', forward: !IN_PLACE_W.test(s), ...(c ? { count: c } : {}) };
  }
  if (BALANCE_W.test(s)) return { kind: 'balance', forward: false, ...(side ? { side } : {}) };
  return undefined;
}

interface BeatLike { beatIndex: number; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string }[] } }
export interface HopBeat { beatIndex: number; budgetMs?: number }
export interface HopRun { spec: HopSpec; beats: HopBeat[]; tempo?: string }

/** The hop run: every beat of the clip (the prompt names the move; it is the whole clip, as a swim). */
export function hopRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): HopRun | undefined {
  if (!HOP_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec0 = hopOf(d.prompt);
  if (!spec0) return undefined;
  // the foot: the prompt's, else the one the script's words name ("hops several times on the left foot")
  let spec = spec0;
  if (!spec.side && (spec.kind === 'hop' || spec.kind === 'balance' || spec.kind === 'hopscotch')) {
    const words = [...(d.plan.script?.beats.map((b) => b.action) ?? []), ...d.plan.beats.map((b) => b.phrase)].join(' ; ').toLowerCase();
    const m = words.match(/\b(?:on|onto) (?:the |his |her |their |your |my )?(left|right) (?:foot|leg)\b/);
    if (m) spec = { ...spec, side: m[1] === 'left' ? 'l' : 'r' };
  }
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })), tempo: beats[0].tempo };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function hopParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
const G = 9.81;
/** Hop (ms): one hop's floor time and flight; the free foot tucked behind (ankle from the hip: forward, down, m; foot pitch deg). */
export const HOP = { ground: 260, flight: 230, dip: 0.05, step: 0.4, tuck: { fwd: -0.27, down: 0.51, pitch: 95 }, leadIn: 900, leadOut: 800 } as const;
/** Skip (ms): the floor time between two flights (two contacts: the landing, then the step onto the other foot), the hop's flight, speed (m/s), the swing knee (ankle from the hip). */
export const SKIP = { ground: 250, flight: 190, dip: 0.035, speed: 0.95, knee: { fwd: 0.16, down: 0.52, pitch: 45 }, leadIn: 420, leadOut: 700 } as const;
/** Hopscotch: square size (m), the grid's start ahead of the toes (m), a double landing's floor time (ms) and dip (m). */
export const SCOTCH = { square: HOPSCOTCH.square, start: 0.08, ground: 270, double: 380, flight: 230, dipDouble: 0.075, wide: 0.17, turnFlight: 340 } as const;
/** Balance: the raised knee in front (ankle from the hip), the hold (ms). */
export const BALANCE = { knee: { fwd: 0.3, down: 0.46, pitch: 35 }, hold: [3000, 5000] as const, leadIn: 900, leadOut: 800 } as const;
const TEMPO_K: Record<string, number> = { snappy: 0.95, normal: 1, slow: 1.06 };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const HIPS_Y = OFFSETS.hips[1];
/** Hip joint to ankle with the knee ~15 deg bent (the longest a stance leg gets: take-off / touch-down). */
const REACH = 0.812;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
type Dir = [number, number, number];
const yawRot = (yaw: number, v: Vector3): Vector3 => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };

/** Monotone cubic through (t, v) keys (Fritsch-Carlson; flat beyond the ends). */
function track(keys: readonly (readonly [number, number])[]): (x: number) => number {
  const ks = [...keys].sort((a, b) => a[0] - b[0]).filter((k, i, a) => i === 0 || k[0] - a[i - 1][0] > 1e-6);
  const n = ks.length;
  const xs = ks.map((k) => k[0]), ys = ks.map((k) => k[1]);
  if (n === 1) return () => ys[0];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m: number[] = [d[0]];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  m[0] = 0; m[n - 1] = 0;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

// ---------- the plan: contacts, flights, the pelvis ----------
/** A foot on the floor over [t0, t1] (ms) at (x, z) (its flat-foot ankle point) facing yaw. */
interface Contact { side: 'l' | 'r'; t0: number; t1: number; x: number; z: number; yaw: number; /** toe-off at the end / a toe-first landing at the start */ off: boolean; on: boolean }
/** How a foot travels between two contacts: in a flight with the body (the stance foot of a hop), tucked behind, the knee driven up in front, a short step. */
type FreeStyle = 'flight' | 'tuck' | 'knee' | 'raise' | 'step';
interface Free { side: 'l' | 'r'; a: Contact; b: Contact; style: FreeStyle }
/** A vertical segment of the pelvis (hips joint height): ballistic in the air, Hermite + dip on the floor. */
interface VSeg { t0: number; t1: number; air: boolean; y0: number; v0: number; y1: number; v1: number; low?: number }

interface Plan {
  dur: number;
  contacts: Contact[];
  frees: Free[];
  vsegs: VSeg[];
  /** Pelvis xz / yaw keys. */
  px: [number, number][]; pz: [number, number][]; yaw: [number, number][];
  /** Flights (ms). */
  air: [number, number][];
  /** Single-support windows (ms) with their stance side, for the arms / trunk. */
  arms: (t: number) => { l: ArmDir; r: ArmDir };
  trunk: (t: number) => { pelvis: Euler; spine: Euler; chest: Euler; neck: Euler; head: Euler };
  /** The run's phases for the beats (ms): lead-in end, the move's end. */
  inEnd: number; moveEnd: number;
  seat?: { kind: 'hopscotch'; x: number; z: number; yaw: number };
}

interface Ctx {
  rest: JointPose;
  /** Rest feet (flat-foot ankle points) relative to the pelvis, and the standing hips height. */
  foot: { l: { x: number; z: number }; r: { x: number; z: number } };
  hyStand: number;
  /** Hips height with the stance leg at REACH straight over a flat foot. */
  hyExt: number;
  /** Pelvis offset from a single stance foot (left foot; mirror x for the right) that sets the CoM over it: tuck / knee. */
  bal: { tuck: { dx: number; dz: number }; knee: { dx: number; dz: number } };
}

/** Hermite position on [0, 1] from (y0, v0) to (y1, v1) over T (s). */
const herm = (s: number, y0: number, v0: number, y1: number, v1: number, T: number) => {
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * y0 + (s3 - 2 * s2 + s) * T * v0 + (-2 * s3 + 3 * s2) * y1 + (s3 - s2) * T * v1;
};
function vAt(segs: VSeg[], t: number): number {
  const g = segs.find((x) => t >= x.t0 && t <= x.t1) ?? (t < segs[0].t0 ? segs[0] : segs[segs.length - 1]);
  const T = (g.t1 - g.t0) / 1000;
  const tt = Math.max(0, Math.min(T, (t - g.t0) / 1000));
  if (g.air) return g.y0 + g.v0 * tt - 0.5 * G * tt * tt;
  const s = T > 0 ? tt / T : 0;
  const base = herm(s, g.y0, g.v0, g.y1, g.v1, T);
  if (g.low === undefined) return base;
  const mid = herm(0.5, g.y0, g.v0, g.y1, g.v1, T);
  const D = Math.max(0, mid - g.low);
  return base - D * Math.sin(Math.PI * s) ** 2;
}

// ---------- arms ----------
/** A left-convention arm: raised `ab` deg out from hanging, `fw` deg forward, the elbow bent `el` deg (the forearm forward / up). */
function armOut(ab: number, fw: number, el: number): ArmDir {
  const a = ab * DEG, f = fw * DEG;
  const up = V(Math.sin(a) * Math.cos(f), -Math.cos(a) * Math.cos(f), Math.sin(f) * 0.9 + 0.05).normalize();
  // the forearm turns from the upper arm toward forward-up by the elbow angle
  const fwd = V(0.05, 0.25, 1).normalize();
  const axis = new Vector3().crossVectors(up, fwd);
  if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
  const fore = up.clone().applyAxisAngle(axis.normalize(), el * DEG);
  return { kind: 'dir', upper: [up.x, up.y, up.z], fore: [fore.x, fore.y, fore.z] };
}
/** A left-convention arm swung `a` deg forward (+) / back (-) from hanging, the elbow bent `el` (the forearm forward). */
function armSwing(a: number, el: number, out = 0.16): ArmDir {
  const r = a * DEG;
  const up = V(out, -Math.cos(r), Math.sin(r)).normalize();
  const r2 = (a + el) * DEG;
  const fore = V(out * 0.6, -Math.cos(r2), Math.sin(r2)).normalize();
  return { kind: 'dir', upper: [up.x, up.y, up.z], fore: [fore.x, fore.y, fore.z] };
}
const REST_ARM: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
function turnDir(a: Dir, b: Dir, u: number): Dir {
  const x = V(...a).normalize(), y = V(...b).normalize();
  const ang = x.angleTo(y);
  if (ang < 1e-4) return [y.x, y.y, y.z];
  let axis = new Vector3().crossVectors(x, y);
  if (axis.lengthSq() < 1e-8) axis = V(1, 0, 0);
  const r = x.applyAxisAngle(axis.normalize(), ang * u);
  return [r.x, r.y, r.z];
}
const blendArm = (p: ArmDir, q: ArmDir, u: number): ArmDir => ({ kind: 'dir', upper: turnDir(p.upper, q.upper, u), fore: turnDir(p.fore, q.fore, u) });

// ---------- the solve ----------
/** `p` -> `q` by w in the floor plane only (the height stays q's: the toe-off / touch-down keeps the body's vertical speed, the horizontal one eases to rest). */
const hlerp = (p: Vector3, q: Vector3, w: number) => V(lerp(p.x, q.x, w), q.y, lerp(p.z, q.z, w));
/** The flat-foot ankle point -> the plant at pitch p (the toe stays put). */
const plantAt = (c: { x: number; z: number; yaw: number }, pitch: number, lift = 0): LegPlant => ({ kind: 'plant', x: c.x, z: c.z, pitch, yaw: c.yaw, lift });
/** A free ankle at world point A with the foot at pitch p: as a plant with lift. */
function footAt(A: Vector3, pitch: number, yaw: number): LegPlant {
  const a0 = ankleFrom({ x: 0, z: 0, yaw }, pitch).pos;
  return { kind: 'plant', x: A.x - a0.x, z: A.z - a0.z, pitch, yaw, lift: A.y - a0.y };
}
/** Lowest ankle height for a foot at pitch p (the sole's toe / heel at the floor). */
const ankleMin = (p: number) => Math.max(ANKLE_HEIGHT * Math.cos(p * DEG) + 0.17 * Math.sin(p * DEG), ANKLE_HEIGHT * Math.cos(p * DEG) - 0.05 * Math.sin(p * DEG));

/** World hip joints for a pelvis placement. */
function hipsOf(px: number, py: number, pz: number, yaw: number, pelvis: Euler): { l: Vector3; r: Vector3 } {
  const q = eulerToQuat(pelvis);
  const H = V(px, py, pz);
  const at = (s: 'l' | 'r') => H.clone().add(yawRot(yaw, V(...OFFSETS[`${s}_hip`]).applyQuaternion(q)));
  return { l: at('l'), r: at('r') };
}

/** The pitch (deg) a planted foot needs so its ankle is within REACH of the hip (at least `p0`). */
function reachPitch(c: { x: number; z: number; yaw: number }, hip: Vector3, p0: number): number {
  for (let p = Math.max(0, p0); p <= 58; p += 0.5) if (ankleFrom(c, p).pos.distanceTo(hip) <= REACH) return p;
  return 58;
}

function centerOf(j: JointPose, root: { x: number; y: number; z: number; yaw: number }): Vector3 {
  const f = fkFull(j, root);
  const c = new Vector3();
  let w = 0;
  for (const n of JOINTS) { const k = COMW[n]; c.addScaledVector(f.pos[n], k); w += k; }
  return c.multiplyScalar(1 / w);
}
/** judge/beats.ts COM_WEIGHTS (copied: the judge module is not a dependency of the staging). */
const COMW: Record<JointName, number> = {
  hips: 0.14, spine: 0.1, chest: 0.16, neck: 0.03, head: 0.08,
  l_shoulder: 0.03, l_elbow: 0.025, l_wrist: 0.015, r_shoulder: 0.03, r_elbow: 0.025, r_wrist: 0.015,
  l_hip: 0.1, l_knee: 0.05, l_ankle: 0.015, r_hip: 0.1, r_knee: 0.05, r_ankle: 0.015,
};

function ctxOf(rest: JointPose): Ctx {
  const g = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const f = fkFull(rest, { x: 0, y: g, z: 0, yaw: 0 });
  const foot = { l: { x: f.pos.l_ankle.x - f.pos.hips.x, z: f.pos.l_ankle.z - f.pos.hips.z }, r: { x: f.pos.r_ankle.x - f.pos.hips.x, z: f.pos.r_ankle.z - f.pos.hips.z } };
  const hyStand = g + HIPS_Y;
  const hyExt = ANKLE_HEIGHT + REACH - OFFSETS.l_hip[1];
  const C: Ctx = { rest, foot, hyStand, hyExt, bal: { tuck: { dx: 0, dz: 0 }, knee: { dx: 0, dz: 0 } } };
  // the CoM over the left stance foot: the pelvis' offset from it, with the right leg tucked / the knee raised
  for (const kind of ['tuck', 'knee'] as const) {
    const free = kind === 'tuck' ? HOP.tuck : BALANCE.knee;
    let dx = -0.06, dz = 0.0;
    for (let it = 0; it < 4; it++) {
      const st = { x: 0.09, z: 0, yaw: 0 };
      const B = baseBody(C, st.x + dx, hyStand - 0.012, st.z + dz, 0);
      B.legs.l = plantAt(st, 0);
      const hp = hipsOf(B.px, B.hy, B.pz, 0, B.pelvis);
      B.legs.r = footAt(hp.r.clone().add(V(0.01, -free.down, free.fwd)), free.pitch, 0);
      B.arms = { l: armOut(40, 10, 40), r: armOut(40, 10, 40) };
      const fr = solveBody(B, rest, undefined, 'lift');
      const com = centerOf(fr.joints, fr.root);
      // the support's centre: the foot's middle (ankle + 5 cm forward)
      dx -= com.x - st.x;
      dz -= com.z - (st.z + 0.05);
    }
    C.bal[kind] = { dx, dz };
  }
  return C;
}

function baseBody(C: Ctx, px: number, hy: number, pz: number, yaw: number): Body {
  return {
    px, pz, hy, yaw, pelvis: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0],
    legs: { l: plantAt({ x: px + C.foot.l.x, z: pz + C.foot.l.z, yaw }, 0), r: plantAt({ x: px + C.foot.r.x, z: pz + C.foot.r.z, yaw }, 0) },
    arms: { l: REST_ARM, r: REST_ARM }, ground: 'lift',
  };
}

/** The free foot's target (world ankle, pitch) relative to the hip for a style. */
function freeRel(style: FreeStyle): { fwd: number; down: number; pitch: number } {
  if (style === 'tuck') return HOP.tuck;
  if (style === 'knee') return SKIP.knee;
  if (style === 'raise') return BALANCE.knee;
  return { fwd: 0.05, down: 0.7, pitch: 12 };
}

interface Solved { joints: JointPose; root: { x: number; y: number; z: number; yaw: number } }

/** Solves frame t of a plan. */
function solveAt(C: Ctx, P: Plan, fx: { px: (t: number) => number; pz: (t: number) => number; yaw: (t: number) => number }, t: number, freeKnee: { l: number; r: number }): Solved {
  const yaw = fx.yaw(t);
  const B = baseBody(C, fx.px(t), vAt(P.vsegs, t), fx.pz(t), yaw);
  Object.assign(B, P.trunk(t));
  const hp = hipsOf(B.px, B.hy, B.pz, yaw, B.pelvis);
  for (const s of ['l', 'r'] as const) {
    const c = P.contacts.find((k) => k.side === s && t >= k.t0 && t <= k.t1);
    if (c) {
      // the landing on the toe / the toe-off: a designed roll, at least what the pelvis' height needs
      const on = c.on ? 14 * (1 - ss((t - c.t0) / 60)) : 0;
      const off = c.off ? 18 * ss(1 - (c.t1 - t) / 80) : 0;
      B.legs[s] = plantAt(c, reachPitch(c, hp[s], Math.max(on, off)));
      continue;
    }
    const fr = P.frees.find((k) => k.side === s && t > k.a.t1 && t < k.b.t0);
    if (!fr) { B.legs[s] = plantAt({ x: B.px + C.foot[s].x, z: B.pz + C.foot[s].z, yaw }, 0); continue; }
    const hip = hp[s];
    const a = fr.a, b = fr.b;
    const pA = reachPitch(a, hipAt(C, P, fx, a.t1)[s], a.off ? 18 : 0);
    const pB = reachPitch(b, hipAt(C, P, fx, b.t0)[s], b.on ? 14 : 0);
    const A0 = ankleFrom(a, pA).pos, B0 = ankleFrom(b, pB).pos;
    const u = (t - a.t1) / (b.t0 - a.t1);
    let A: Vector3, pitch: number;
    if (fr.style === 'flight') {
      // with the body: the take-off leg's shape relative to the hip turning into the landing's, a small tuck
      const ha = hipAt(C, P, fx, a.t1)[s], hb = hipAt(C, P, fx, b.t0)[s];
      const ra = A0.clone().sub(ha), rb = B0.clone().sub(hb);
      A = hip.clone().add(ra.lerp(rb, ss(u))).add(V(0, 0.035 * Math.sin(Math.PI * u), 0));
      // the toe peels off the floor (and meets it) without sliding: along the floor from / to its contact point over the
      // first / last ~50 ms (a foot that jumped to the pelvis' forward speed at the take-off spiked its acceleration)
      const T = b.t0 - a.t1, e0 = ss((t - a.t1) / Math.min(50, T * 0.25)), e1 = ss((b.t0 - t) / Math.min(50, T * 0.25));
      A = hlerp(A0, A, e0);
      A = hlerp(B0, A, e1);
      pitch = lerp(pA, pB, ss(u)) + 8 * Math.sin(Math.PI * u);
    } else {
      // up into the style's place by the hip, held (with a small pump), down to the next contact
      const R = freeRel(fr.style);
      const pump = freeKnee[s];
      const M = hip.clone().add(yawRot(yaw, V(sx(s) * -0.01, -R.down + 0.02 * pump, R.fwd + 0.03 * pump)));
      const span = b.t0 - a.t1;
      // (a skip's knee drive: up over the first half, down over the second, no hold)
      const up = fr.style === 'knee' ? span * 0.5 : Math.min(fr.style === 'tuck' ? 260 : 320, span * 0.45), dn = fr.style === 'step' || fr.style === 'knee' ? span * 0.5 : Math.min(260, span * 0.45);
      const ta = t - a.t1, tb = b.t0 - t;
      const wu = ss(ta / up), wd = ss(tb / dn);
      // a foot leaving / meeting the floor with a flight moves with the body (hip-relative: a double landing's free foot
      // touches down with the stance foot, not before it); from / to a contact on the floor it moves in the world (the
      // toe-off does not slide along with the pelvis)
      const riseRel = P.air.some(([x]) => Math.abs(x - a.t1) < 5), dropRel = P.air.some(([, y]) => Math.abs(y - b.t0) < 5);
      const ha = hipAt(C, P, fx, a.t1)[s], hb = hipAt(C, P, fx, b.t0)[s];
      const A1 = riseRel ? hip.clone().add(A0.clone().sub(ha).lerp(M.clone().sub(hip), wu)) : A0.clone().lerp(M, wu);
      A = dropRel ? hip.clone().add(B0.clone().sub(hb).lerp(A1.clone().sub(hip), wd)) : B0.clone().lerp(A1, wd);
      // (as a flight's stance foot, so both feet of a two-foot landing touch down together)
      const pe = 50;
      if (riseRel) A = hlerp(A0, A, ss((t - a.t1) / pe));
      if (dropRel) A = hlerp(B0, A, ss((b.t0 - t) / pe));
      pitch = lerp(pB, lerp(pA, R.pitch, wu), wd);
      if (fr.style === 'step') { A.y += 0.06 * Math.sin(Math.PI * clamp01(ta / span)); pitch = lerp(pA, pB, ss(ta / span)); }
    }
    // reachable, and the sole above the floor
    const d = A.clone().sub(hip);
    if (d.length() > REACH) A = hip.clone().add(d.setLength(REACH));
    A.y = Math.max(A.y, ankleMin(pitch) + 0.004);
    B.legs[s] = footAt(A, pitch, yaw);
  }
  const arms = P.arms(t);
  B.arms = arms;
  return solveBody(B, C.rest, undefined, 'lift');
}
function hipAt(C: Ctx, P: Plan, fx: { px: (t: number) => number; pz: (t: number) => number; yaw: (t: number) => number }, t: number) {
  const tr = P.trunk(t);
  return hipsOf(fx.px(t), vAt(P.vsegs, t), fx.pz(t), fx.yaw(t), tr.pelvis);
}

// ---------- the plans ----------
interface Opts { seed: number; tk: number; budget: number }

/** Upright trunk with a forward lean, the head pitched down `look` deg. */
const trunkLean = (lean: number, look = 0, roll = 0) => ({ pelvis: [lean * 0.5, 0, roll] as Euler, spine: [lean * 0.3, 0, -roll * 0.5] as Euler, chest: [lean * 0.2, 0, -roll * 0.3] as Euler, neck: [look * 0.5 - lean * 0.4, 0, 0] as Euler, head: [look * 0.5 - lean * 0.3, 0, 0] as Euler });

/**
 * One-foot hops on `side`: the weight onto it, the free foot up behind, `n` hops (forward `step` m each), the foot
 * back down. Also the single-foot hops of hopscotch use the same contact / flight plumbing (plan below).
 */
function hopPlan(C: Ctx, side: 'l' | 'r', n: number, forward: boolean, o: Opts): Plan {
  const f = other(side);
  const rnd = rng(o.seed * 7 + 3);
  const TG = HOP.ground * o.tk * (0.97 + 0.06 * rnd()), TF = HOP.flight * (0.97 + 0.06 * rnd());
  const step = forward ? HOP.step : 0;
  // the pelvis' offset from the stance foot (the left-foot solve, mirrored for the right)
  const bal = { dx: side === 'l' ? C.bal.tuck.dx : -C.bal.tuck.dx, dz: C.bal.tuck.dz };
  const v0 = (G * TF) / 2000;
  const yTo = C.hyExt + 0.05;
  const yMid = C.hyExt - HOP.dip;
  const y1 = C.hyExt - 0.012;
  const T0 = HOP.leadIn * o.tk;
  const st0 = { x: C.foot[side].x, z: C.foot[side].z };
  const contacts: Contact[] = [];
  const frees: Free[] = [];
  const vsegs: VSeg[] = [];
  const air: [number, number][] = [];
  const px: [number, number][] = [[0, 0]], pz: [number, number][] = [[0, 0]];
  // the free foot's standing contact (until it lifts), the stance foot's first contact
  const fStart: Contact = { side: f, t0: -1, t1: T0 * 0.45, x: C.foot[f].x, z: C.foot[f].z, yaw: 0, off: false, on: false };
  contacts.push(fStart);
  let t = T0 + TG * 0.9; // the first push (from standing on one leg)
  vsegs.push({ t0: 0, t1: T0 * 0.75, air: false, y0: C.hyStand, v0: 0, y1, v1: 0 });
  vsegs.push({ t0: T0 * 0.75, t1: t, air: false, y0: y1, v0: 0, y1: yTo, v1: v0, low: yMid + 0.01 });
  let c: Contact = { side, t0: -1, t1: t, x: st0.x, z: st0.z, yaw: 0, off: true, on: false };
  px.push([T0 * 0.45, st0.x + bal.dx], [t - TG * 0.5, st0.x + bal.dx]);
  pz.push([T0 * 0.45, st0.z + bal.dz], [t - TG * 0.5, st0.z + bal.dz]);
  // (travelling: the push already carries the pelvis forward at the take-off, as the flights do)
  if (forward) pz.push([t, st0.z + bal.dz + step * (TG * 0.5) / (TG + TF)]);
  for (let i = 0; i < n; i++) {
    const tl = t + TF;
    air.push([t, tl]);
    vsegs.push({ t0: t, t1: tl, air: true, y0: yTo, v0, y1: yTo, v1: -v0 });
    contacts.push(c);
    const last = i === n - 1;
    const nz = c.z + step;
    const nc: Contact = { side, t0: tl, t1: last ? tl + TG * 0.6 + 600 : tl + TG, x: st0.x, z: nz, yaw: 0, off: !last, on: true };
    frees.push({ side, a: c, b: nc, style: 'flight' });
    const mid = tl + TG * 0.5;
    px.push([mid, nc.x + bal.dx]);
    pz.push([mid, nc.z + bal.dz]);
    if (last) vsegs.push({ t0: tl, t1: tl + TG * 0.95, air: false, y0: yTo, v0: -v0, y1, v1: 0, low: yMid });
    else vsegs.push({ t0: tl, t1: tl + TG, air: false, y0: yTo, v0: -v0, y1: yTo, v1: v0, low: yMid });
    c = nc;
    t = nc.t1;
  }
  // the free foot comes down beside the stance foot, the pelvis back between the feet
  const tEnd = c.t0 + TG * 0.95;
  const T1 = tEnd + HOP.leadOut * o.tk;
  c.t1 = T1 + 400;
  contacts.push(c);
  const fEnd: Contact = { side: f, t0: tEnd + 330 * o.tk, t1: T1 + 400, x: c.x - C.foot[side].x + C.foot[f].x, z: c.z - C.foot[side].z + C.foot[f].z, yaw: 0, off: false, on: false };
  contacts.push(fEnd);
  frees.push({ side: f, a: fStart, b: fEnd, style: 'tuck' });
  vsegs.push({ t0: tEnd, t1: tEnd + 330 * o.tk, air: false, y0: y1, v0: 0, y1: y1 - 0.01, v1: 0 });
  vsegs.push({ t0: tEnd + 330 * o.tk, t1: T1, air: false, y0: y1 - 0.01, v0: 0, y1: C.hyStand, v1: 0 });
  const cx = c.x - C.foot[side].x, cz = c.z - C.foot[side].z;
  px.push([tEnd + 300, c.x + bal.dx], [T1 - 100, cx]);
  pz.push([tEnd + 300, c.z + bal.dz], [T1 - 100, cz]);
  const flightPhase = (tt: number) => { for (const [a, b] of air) if (tt >= a - 120 && tt <= b + 120) return Math.sin(Math.PI * clamp01((tt - a + 120) / (b - a + 240))); return 0; };
  const env = (tt: number) => ss((tt - 150) / 500) * (1 - ss((tt - tEnd - 150) / 500));
  // the arms out and bent, lifting with each take-off; asymmetric by seed (one a little more forward)
  const lean = (forward ? 9 : 5) + 2 * rnd(), aF = 4 + 8 * rnd();
  return {
    dur: T1, contacts, frees, vsegs, px, pz, yaw: [[0, 0]], air, inEnd: T0, moveEnd: tEnd,
    arms: (tt) => {
      const e = env(tt), up = flightPhase(tt);
      const a = (s: 'l' | 'r') => armOut(38 + 14 * up + (s === f ? 4 : 0), (s === f ? aF : 0) + 4 * up, 30 - 8 * up);
      return { l: blendArm(REST_ARM, a('l'), e), r: blendArm(REST_ARM, a('r'), e) };
    },
    trunk: (tt) => { const e = env(tt); return trunkLean(lean * e, 6 * e, 0); },
  };
}

/** Skipping: step-hop alternating, travelling (or on the spot). */
function skipPlan(C: Ctx, n: number, forward: boolean, o: Opts): Plan {
  const rnd = rng(o.seed * 11 + 5);
  const TG = SKIP.ground * o.tk * (0.97 + 0.06 * rnd()), TF = SKIP.flight * (0.96 + 0.08 * rnd());
  const v = forward ? SKIP.speed * (0.95 + 0.1 * rnd()) : 0;
  const first: 'l' | 'r' = o.seed % 2 ? 'r' : 'l';
  const v0 = (G * TF) / 2000;
  const yTo = C.hyExt + 0.045, yMid = C.hyExt - SKIP.dip;
  const T0 = SKIP.leadIn * o.tk;
  const contacts: Contact[] = [];
  const frees: Free[] = [];
  const vsegs: VSeg[] = [];
  const air: [number, number][] = [];
  // the pelvis' forward travel: speeding up over the lead-in, constant, slowing at the end
  const D = 300;
  const zOf = (t: number, tStop: number) => {
    const a = Math.min(t, T0), acc = (v * a * a) / (2 * T0);
    let z = acc + v * Math.max(0, t - T0);
    if (t > tStop) { const d = t - tStop; z -= d <= D ? (v * d * d) / (2 * D) : v * d - (v * D) / 2; }
    return z / 1000;
  };
  // support i: stance-1 [c_i, c_i + TG/2], flight [.. , + TF], stance-2 [.., + TG/2]
  const cs: number[] = [];
  for (let i = 0; i < n; i++) cs.push(T0 + i * (TG + TF));
  const tStop = cs[n - 1] + TG / 2 + TF + TG / 2;
  const T1 = tStop + SKIP.leadOut * o.tk;
  const zp = (t: number) => zOf(t, tStop);
  const sideOf = (i: number): 'l' | 'r' => (i % 2 ? other(first) : first);
  const latK = 0.45;
  const prev: Record<'l' | 'r', Contact> = {
    l: { side: 'l', t0: -1, t1: 0, x: C.foot.l.x, z: C.foot.l.z, yaw: 0, off: false, on: false },
    r: { side: 'r', t0: -1, t1: 0, x: C.foot.r.x, z: C.foot.r.z, yaw: 0, off: false, on: false },
  };
  // the first support foot stands from the start; the other leaves at T0
  prev[other(first)].t1 = T0 - 140;
  contacts.push(prev[other(first)]);
  const px: [number, number][] = [[0, 0]], pz: [number, number][] = [[0, 0]];
  for (let i = 0; i < n; i++) {
    const s = sideOf(i);
    const c0 = cs[i], ta = c0 + TG / 2, tb = ta + TF, te = tb + TG / 2;
    const x = C.foot[s].x * 0.9;
    const k1: Contact = i === 0 ? { ...prev[s], t0: -1, t1: ta, off: true } : { side: s, t0: c0, t1: ta, x, z: zp(c0 + TG / 4) + 0.04, yaw: 0, off: true, on: true };
    const k2: Contact = { side: s, t0: tb, t1: te, x, z: zp(tb + TG / 4) + 0.04, yaw: 0, off: i < n - 1, on: true };
    if (i > 0) frees.push({ side: s, a: prev[s], b: k1, style: 'knee' });
    contacts.push(k1, k2);
    frees.push({ side: s, a: k1, b: k2, style: 'flight' });
    air.push([ta, tb]);
    prev[s] = k2;
    px.push([c0 + TG / 4, x * latK], [tb + TG / 4, x * latK]);
  }
  // the last: the other foot comes down ahead, then the trailing foot steps up beside it
  const last = sideOf(n - 1), o2 = other(last);
  const zEnd = zp(T1);
  const kL: Contact = { side: o2, t0: tStop, t1: T1 + 400, x: C.foot[o2].x, z: zEnd + C.foot[o2].z, yaw: 0, off: false, on: true };
  frees.push({ side: o2, a: prev[o2], b: kL, style: 'knee' });
  contacts.push(kL);
  const kT: Contact = { side: last, t0: tStop + 420 * o.tk, t1: T1 + 400, x: C.foot[last].x, z: zEnd + C.foot[last].z, yaw: 0, off: false, on: false };
  prev[last].t1 = tStop;
  prev[last].off = true;
  frees.push({ side: last, a: prev[last], b: kT, style: 'step' });
  contacts.push(kT);
  px.push([tStop + 150, kL.x * latK], [T1 - 100, 0]);
  for (let t = 0; t <= T1; t += 50) pz.push([t, zp(t)]);
  // vertical: the lead-in push, the ground phases between flights, the last landing and the stand
  vsegs.push({ t0: 0, t1: T0 + TG / 2, air: false, y0: C.hyStand, v0: 0, y1: yTo, v1: v0, low: yMid + 0.01 });
  for (let i = 0; i < n; i++) {
    const [a, b] = air[i];
    vsegs.push({ t0: a, t1: b, air: true, y0: yTo, v0, y1: yTo, v1: -v0 });
    if (i < n - 1) vsegs.push({ t0: b, t1: air[i + 1][0], air: false, y0: yTo, v0: -v0, y1: yTo, v1: v0, low: yMid });
  }
  vsegs.push({ t0: air[n - 1][1], t1: tStop + 200, air: false, y0: yTo, v0: -v0, y1: C.hyExt - 0.03, v1: 0, low: yMid });
  vsegs.push({ t0: tStop + 200, t1: T1, air: false, y0: C.hyExt - 0.03, v0: 0, y1: C.hyStand, v1: 0 });
  const env = (t: number) => ss((t - 100) / 450) * (1 - ss((t - tStop) / 600));
  // the arm swing: opposite the driven knee (the left knee peaks in the right foot's hop -> the left arm back)
  const cyc = 2 * (TG + TF);
  const kneePeak = (s: 'l' | 'r') => { const i0 = sideOf(0) === s ? 1 : 0; return (air[i0] ? (air[i0][0] + air[i0][1]) / 2 : T0); };
  const ampl = 38 + 10 * rnd();
  return {
    dur: T1, contacts, frees, vsegs, px, pz, yaw: [[0, 0]], air, inEnd: T0, moveEnd: tStop,
    arms: (t) => {
      const e = env(t);
      const sw = (s: 'l' | 'r') => {
        // + forward when the other knee is up
        const ph = (2 * Math.PI * (t - kneePeak(other(s)))) / cyc;
        return armSwing(e * ampl * Math.cos(ph) + 6 * e, 30 + 45 * e, 0.16 + 0.06 * e);
      };
      return { l: sw('l'), r: sw('r') };
    },
    trunk: (t) => { const e = env(t); const bob = Math.sin((4 * Math.PI * (t - T0)) / cyc); const tr = trunkLean(e * (5 + 1.5 * bob), e * 2, 0); tr.head = [tr.head[0], e * 5 * Math.sin((2 * Math.PI * t) / cyc), e * 4 * Math.sin((2 * Math.PI * (t - 80)) / cyc)]; return tr; },
  };
}

/**
 * Hopscotch on a chalk grid ahead (squares 1-3 single, 4|5 double, 6 single, 7|8 double): hop, hop, hop on one foot,
 * land on both astride 4|5, jump onto one foot in 6, both feet in 7|8, a jump turn, and back the same way, out past 1.
 */
function hopscotchPlan(C: Ctx, side: 'l' | 'r', o: Opts): Plan {
  const f = other(side);
  const S = SCOTCH.square, z0 = SCOTCH.start + 0.17;
  const TG = SCOTCH.ground * o.tk, TD = SCOTCH.double * o.tk, TF = SCOTCH.flight, TT = SCOTCH.turnFlight;
  const v0 = (G * TF) / 2000, vT = (G * TT) / 2000;
  const yTo = C.hyExt + 0.05, yMid = C.hyExt - HOP.dip, y1 = C.hyExt - 0.012;
  const bal = { dx: side === 'l' ? C.bal.tuck.dx : -C.bal.tuck.dx, dz: C.bal.tuck.dz };
  // rows (square centres along z): 1, 2, 3 single, 4|5 double, 6 single, 7|8 double
  const rows: ('s' | 'd')[] = [...HOPSCOTCH.rows];
  const zc = rows.map((_, i) => z0 + S / 2 + i * S);
  // the route: out (rows 0..5), the turn in row 5 (both feet), back (rows 4..0), out past the start onto both feet
  type Stop = { row: number; kind: 's' | 'd'; yaw: number };
  const stops: Stop[] = [];
  for (let i = 0; i < rows.length; i++) stops.push({ row: i, kind: rows[i], yaw: 0 });
  stops.push({ row: 5, kind: 'd', yaw: 180 });
  for (let i = rows.length - 2; i >= 0; i--) stops.push({ row: i, kind: rows[i], yaw: 180 });
  stops.push({ row: -1, kind: 'd', yaw: 180 });
  const T0 = HOP.leadIn * o.tk;
  const contacts: Contact[] = [];
  const frees: Free[] = [];
  const vsegs: VSeg[] = [];
  const air: [number, number][] = [];
  const px: [number, number][] = [[0, 0]], pz: [number, number][] = [[0, 0]], yaw: [number, number][] = [[0, 0]];
  // the stance foot in a single square: on the grid's centre line (x 0), facing yaw (the foot's side mirrored when turned)
  const footX = (s: 'l' | 'r', kind: 's' | 'd', yw: number) => (kind === 's' ? 0 : (yw ? -1 : 1) * sx(s) * SCOTCH.wide);
  const zOff = (kind: 's' | 'd', yw: number) => (kind === 's' ? (yw ? -1 : 1) * bal.dz : 0);
  const xOff = (kind: 's' | 'd', yw: number) => (kind === 's' ? (yw ? -1 : 1) * bal.dx : 0);
  const zAt = (row: number) => (row < 0 ? zc[0] - S : zc[row]) - 0.05;
  // start: standing at the line, the weight onto the stance foot, the free foot up
  let curS: Record<'l' | 'r', Contact | undefined> = {
    l: { side: 'l', t0: -1, t1: 0, x: C.foot.l.x, z: C.foot.l.z, yaw: 0, off: false, on: false },
    r: { side: 'r', t0: -1, t1: 0, x: C.foot.r.x, z: C.foot.r.z, yaw: 0, off: false, on: false },
  };
  curS[f]!.t1 = T0 * 0.45;
  contacts.push(curS[f]!, curS[side]!);
  const fFirst = curS[f]!;
  curS[f] = undefined;
  let t = T0 + TG * 0.9;
  curS[side]!.t1 = t; curS[side]!.off = true;
  px.push([T0 * 0.45, curS[side]!.x + bal.dx], [t - TG * 0.5, curS[side]!.x + bal.dx]);
  pz.push([T0 * 0.45, curS[side]!.z + bal.dz], [t - TG * 0.5, curS[side]!.z + bal.dz], [t, curS[side]!.z + bal.dz + 0.1]);
  vsegs.push({ t0: 0, t1: T0 * 0.75, air: false, y0: C.hyStand, v0: 0, y1, v1: 0 });
  vsegs.push({ t0: T0 * 0.75, t1: t, air: false, y0: y1, v0: 0, y1: yTo, v1: v0, low: yMid + 0.01 });
  let prevKind: 's' | 'd' = 's';
  const turns: [number, number][] = [];
  let pendingFree: Contact | undefined = fFirst; // the free foot's last contact (for its tuck / landing)
  let tEnd = 0;
  for (let k = 0; k < stops.length; k++) {
    const st = stops[k];
    const turn = k > 0 && stops[k - 1].yaw !== st.yaw;
    const tf = turn ? TT : TF;
    const vv = turn ? vT : v0;
    const tl = t + tf;
    air.push([t, tl]);
    const lastStop = k === stops.length - 1;
    const tg = st.kind === 'd' ? TD : TG;
    const z = zAt(st.row);
    // vertical: the flight and this stop's floor time (to the next take-off, or the stand at the end)
    vsegs.push({ t0: t, t1: tl, air: true, y0: yTo, v0: vv, y1: yTo, v1: -vv });
    const nextTurn = !lastStop && stops[k + 1].yaw !== st.yaw;
    const vNext = nextTurn ? vT : v0;
    if (lastStop) vsegs.push({ t0: tl, t1: tl + tg, air: false, y0: yTo, v0: -vv, y1: C.hyExt - 0.03, v1: 0, low: C.hyExt - SCOTCH.dipDouble });
    else vsegs.push({ t0: tl, t1: tl + tg, air: false, y0: yTo, v0: -vv, y1: yTo, v1: vNext, low: st.kind === 'd' ? C.hyExt - SCOTCH.dipDouble : yMid });
    const t1 = lastStop ? tl + tg + 600 : tl + tg;
    const feet: ('l' | 'r')[] = st.kind === 'd' ? ['l', 'r'] : [side];
    for (const s of ['l', 'r'] as const) {
      const prevC = curS[s];
      if (feet.includes(s)) {
        // (out of the grid: the feet where the rest pose puts them, turned: the rest blend at the end does not move them)
        const k = st.yaw ? -1 : 1;
        const nc: Contact = { side: s, t0: tl, t1, x: st.row < 0 ? k * C.foot[s].x : footX(s, st.kind, st.yaw), z: st.row < 0 ? z + k * C.foot[s].z : z, yaw: st.yaw, off: !lastStop, on: true };
        contacts.push(nc);
        if (prevC) frees.push({ side: s, a: prevC, b: nc, style: 'flight' });
        else if (pendingFree && s === f) frees.push({ side: s, a: pendingFree, b: nc, style: 'tuck' });
        curS[s] = nc;
      } else if (prevC) {
        // leaving the floor for a single landing: this (free) foot tucks up
        pendingFree = prevC;
        curS[s] = undefined;
      }
    }
    const mid = tl + tg * 0.5;
    const sx0 = st.kind === 's' ? curS[side]!.x + xOff('s', st.yaw) : 0;
    px.push([mid, sx0]);
    pz.push([mid, z + (st.kind === 's' ? zOff('s', st.yaw) : 0.02 * (st.yaw ? -1 : 1))]);
    // a jump turn: the yaw from just before the take-off to just after the landing (< 720 deg/s)
    if (turn) turns.push([t, tl]);
    if (turn) yaw.push([t - 50, stops[k - 1].yaw], [(t + tl) / 2, (stops[k - 1].yaw + st.yaw) / 2], [tl + 50, st.yaw]);
    prevKind = st.kind;
    t = t1;
    tEnd = tl + tg;
  }
  void prevKind;
  const T1 = t;
  for (const s of ['l', 'r'] as const) if (curS[s]) curS[s]!.t1 = T1 + 400;
  px.push([T1 - 200, 0]);
  pz.push([T1 - 200, zAt(-1)]);
  vsegs.push({ t0: tEnd, t1: T1, air: false, y0: C.hyExt - 0.03, v0: 0, y1: C.hyStand, v1: 0 });
  const flightPhase = (tt: number) => { for (const [a, b] of air) if (tt >= a - 120 && tt <= b + 120) return Math.sin(Math.PI * clamp01((tt - a + 120) / (b - a + 240))); return 0; };
  const env = (tt: number) => ss((tt - 150) / 500) * (1 - ss((tt - tEnd - 100) / 500));
  // the jump turn pulls the arms in (out to the sides they would sweep round at ~7 m/s)
  const turnW = (tt: number) => Math.max(0, ...turns.map(([a, b]) => ss((tt - a + 220) / 180) * (1 - ss((tt - b - 40) / 180))));
  return {
    dur: T1, contacts, frees, vsegs, px, pz, yaw, air, inEnd: T0, moveEnd: tEnd,
    arms: (tt) => {
      const e = env(tt), up = flightPhase(tt);
      const a = (s: 'l' | 'r') => blendArm(armOut(40 + 14 * up, (s === f ? 8 : 0) + 4 * up, 30 - 8 * up), armOut(10, 20, 95), turnW(tt));
      return { l: blendArm(REST_ARM, a('l'), e), r: blendArm(REST_ARM, a('r'), e) };
    },
    trunk: (tt) => { const e = env(tt); return trunkLean(7 * e, 22 * e, 0); },
    seat: { kind: 'hopscotch', x: 0, z: SCOTCH.start + 0.17, yaw: 0 },
  };
}

/** Balancing on one leg: the weight over the stance foot, the free knee raised in front, a held stance with small corrections. */
function balancePlan(C: Ctx, side: 'l' | 'r', o: Opts): Plan {
  const f = other(side);
  const rnd = rng(o.seed * 13 + 1);
  const hold = Math.max(BALANCE.hold[0], Math.min(BALANCE.hold[1], o.budget ? o.budget * 0.6 : 3800));
  const T0 = BALANCE.leadIn * o.tk, TH = T0 + hold, T1 = TH + BALANCE.leadOut * o.tk;
  const bal = { dx: side === 'l' ? C.bal.knee.dx : -C.bal.knee.dx, dz: C.bal.knee.dz };
  const st: Contact = { side, t0: -1, t1: T1 + 400, x: C.foot[side].x, z: C.foot[side].z, yaw: 0, off: false, on: false };
  const fa: Contact = { side: f, t0: -1, t1: T0 * 0.45, x: C.foot[f].x, z: C.foot[f].z, yaw: 0, off: false, on: false };
  const fb: Contact = { side: f, t0: TH + 300, t1: T1 + 400, x: C.foot[f].x, z: C.foot[f].z, yaw: 0, off: false, on: false };
  const y1 = C.hyExt - 0.004;
  // the sway: a few slow sines (0.3-0.9 Hz), ~1 cm of the pelvis, the arms / trunk correcting against it
  const ph = [rnd(), rnd(), rnd(), rnd()].map((x) => x * 2 * Math.PI);
  const sway = (t: number) => ({ x: 0.007 * Math.sin(2 * Math.PI * 0.37 * t / 1000 + ph[0]) + 0.004 * Math.sin(2 * Math.PI * 0.83 * t / 1000 + ph[1]), z: 0.005 * Math.sin(2 * Math.PI * 0.29 * t / 1000 + ph[2]) + 0.003 * Math.sin(2 * Math.PI * 0.71 * t / 1000 + ph[3]) });
  const inHold = (t: number) => ss((t - T0 * 0.8) / 400) * (1 - ss((t - TH + 100) / 300));
  const px: [number, number][] = [[0, 0]], pz: [number, number][] = [[0, 0]];
  for (let t = T0 * 0.6; t <= TH + 100; t += 50) { const w = sway(t), h = inHold(t); px.push([t, st.x + bal.dx + h * w.x]); pz.push([t, st.z + bal.dz + h * w.z]); }
  px.push([T1 - 100, 0]); pz.push([T1 - 100, 0]);
  const env = (t: number) => ss((t - 100) / 600) * (1 - ss((t - TH) / 500));
  const vsegs: VSeg[] = [
    { t0: 0, t1: T0 * 0.75, air: false, y0: C.hyStand, v0: 0, y1, v1: 0 },
    { t0: T0 * 0.75, t1: TH + 300, air: false, y0: y1, v0: 0, y1, v1: 0 },
    { t0: TH + 300, t1: T1, air: false, y0: y1, v0: 0, y1: C.hyStand, v1: 0 },
  ];
  return {
    dur: T1, contacts: [st, fa, fb], frees: [{ side: f, a: fa, b: fb, style: 'raise' }], vsegs, px, pz, yaw: [[0, 0]], air: [], inEnd: T0, moveEnd: TH,
    arms: (t) => {
      const e = env(t), h = inHold(t), w = sway(t);
      // the arm on the side the body sways to comes up / out a little (the correction)
      const a = (s: 'l' | 'r') => armOut(52 + h * (sx(s) * w.x * 500 * (s === side ? 1 : -1) * 0.5 + 3 * Math.sin(t / 700 + (s === 'l' ? 0 : 2))), 10 - h * w.z * 300, 25);
      return { l: blendArm(REST_ARM, a('l'), e), r: blendArm(REST_ARM, a('r'), e) };
    },
    trunk: (t) => { const e = env(t), h = inHold(t), w = sway(t); return trunkLean(e * (2 - w.z * 120 * h), e * 4, -sx(side) * h * w.x * 90); },
  };
}

// ---------- the routine ----------
export interface HopRoutine {
  keys: FallKey[];
  durationMs: number;
  /** Flights (ms from the run's start). */
  air: [number, number][];
  beatMs: Map<number, [number, number]>;
  /** The chalk grid (hopscotch): in the run's frame. */
  seat?: { kind: 'hopscotch'; x: number; z: number; yaw: number };
}
export interface HopInput { run: HopRun; from: JointPose; rest: JointPose; seed?: number }

/** Default hop counts by the beats' time: ~2 hops a second over ~70% of it, 5-8. */
function defaultCount(kind: HopKind, budget: number): number {
  if (kind === 'skip') return Math.max(8, Math.min(12, Math.round((budget || 4500) / 450)));
  return Math.max(6, Math.min(9, Math.round(((budget || 3600) * 0.7) / 480)));
}

/** Plans and solves the hop run's frames. Pure. */
export function hopRoutine(inp: HopInput): HopRoutine {
  const { run, rest } = inp;
  const seed = inp.seed ?? 0;
  const C = ctxOf(rest);
  const budget = run.beats.reduce((a, b) => a + (b.budgetMs ?? 0), 0);
  const o: Opts = { seed, tk: TEMPO_K[String(run.tempo ?? 'normal')] ?? 1, budget };
  const sp = run.spec;
  const side: 'l' | 'r' = sp.side ?? (seed % 2 ? 'l' : 'r');
  const P = sp.kind === 'hop' ? hopPlan(C, side, sp.count ?? defaultCount('hop', budget), sp.forward, o)
    : sp.kind === 'skip' ? skipPlan(C, sp.count ? Math.max(2, sp.count) : defaultCount('skip', budget), sp.forward, o)
    : sp.kind === 'hopscotch' ? hopscotchPlan(C, side, o)
    : balancePlan(C, side, o);
  const fx = { px: track(P.px), pz: track(P.pz), yaw: track(P.yaw) };
  // the free knee's small pump with the hops (tuck) / a slow bob (balance)
  const pump = (t: number) => {
    if (sp.kind === 'balance') return Math.sin(t / 900) * 0.5;
    for (const [a, b] of P.air) if (t >= a - 150 && t <= b + 150) return Math.sin(Math.PI * clamp01((t - a + 150) / (b - a + 300)));
    return 0;
  };
  const keys: FallKey[] = [];
  const n = Math.max(1, Math.round(P.dur / FRAME_MS));
  // beats: the first beat the lead-in, the middle ones the move, the last one the finish (one beat: all of it)
  const beatMs = new Map<number, [number, number]>();
  const bs = run.beats;
  if (bs.length === 1) beatMs.set(bs[0].beatIndex, [0, P.dur]);
  else if (bs.length === 2) { beatMs.set(bs[0].beatIndex, [0, P.inEnd]); beatMs.set(bs[1].beatIndex, [P.inEnd, P.dur]); }
  else {
    beatMs.set(bs[0].beatIndex, [0, P.inEnd]);
    const mid = bs.slice(1, -1);
    mid.forEach((b, i) => beatMs.set(b.beatIndex, [P.inEnd + ((P.moveEnd - P.inEnd) * i) / mid.length, P.inEnd + ((P.moveEnd - P.inEnd) * (i + 1)) / mid.length]));
    beatMs.set(bs[bs.length - 1].beatIndex, [P.moveEnd, P.dur]);
  }
  const beatAt = (t: number) => { for (const [bi, [a, b]] of beatMs) if (t >= a - 1e-6 && t <= b + 1e-6) return bi; return bs[bs.length - 1].beatIndex; };
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
  const restG = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  for (let i = 1; i <= n; i++) {
    const tt = (P.dur * i) / n;
    const p = pump(tt);
    const fr = solveAt(C, P, fx, tt, { l: p, r: p });
    let j = fr.joints;
    // the first frames blend the upper body out of the run's start pose, the last ones into the rest pose
    const wIn = tt < 300 ? ss(tt / 300) : 1, wOut = tt > P.dur - 300 ? ss((P.dur - tt) / 300) : 1;
    if (wIn < 1 || wOut < 1) {
      const j2 = { ...j } as JointPose;
      for (const nm of UPPER) j2[nm] = wIn < 1 ? slerpE(inp.from[nm], j[nm], wIn) : slerpE(rest[nm], j[nm], wOut);
      if (wOut < 1) for (const nm of JOINTS) if (!UPPER.includes(nm)) j2[nm] = slerpE(rest[nm], j[nm], wOut);
      j = j2;
    }
    const root = { ...fr.root };
    if (wOut < 1) root.y = lerp(restG, root.y, wOut);
    keys.push({ tMs: Math.round(tt), joints: j, root, beatIndex: beatAt(tt), kind: i === n ? 'pose' : 'hold' });
  }
  for (const [bi, w] of beatMs) beatMs.set(bi, [Math.round(w[0]), Math.round(w[1])]);
  return { keys, durationMs: Math.round(P.dur), air: P.air.map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number]), beatMs, ...(P.seat ? { seat: P.seat } : {}) };
}
