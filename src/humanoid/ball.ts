// Ball play with a visible ball (docs/ball.md): "catch a ball", "dribble a basketball", "shoot a basketball" / "shoot
// a free throw", "bounce a ball" and "kick a football" are staged for the whole clip, solved per frame, with the ball
// drawn on a real path (props.ts heldLayer 'ball'); "throw a ball" keeps its motion and gains the ball leaving the hand
// (compile.ts throwBallOf).
//
// Why: there was never a ball (audit 1223e, out/ball/before, seeds 4401-4406). "catch a ball" was arms up and wide in a
// squat, then crossed at the chest, or a bow and the arms straight forward: nothing tracked a ball. "kick a football"
// mostly kicked, but after a long head-down lean (look_down + lean_forward held ~1 s) and with an arm thrown out to the
// side. "dribble a basketball" was a crouch with a hand pumping in the air, "shoot a basketball" a jump_tuck with both
// arms overhead, "bounce a ball" a hand cycle with no ball under it.
//
// The ball's path comes first (ballistic flights at g = 9.81 with floor bounces: the vertical speed times the ball's
// restitution, the horizontal speed kept), then the body: the stance and trunk from parameter tracks, the hands solved
// onto the ball's surface each frame (floorreach.solveArm on the palm, corrected for its miss, inside the joints'
// ranges), the head aimed at what the eyes follow (handlook.aimHead). Legs and pelvis go through fall.ts solveBody, as
// in hop.ts.
//   - catch: the ball is thrown from ~7 m in front; the eyes and head track it from the release; the hands come up into
//     a ready position, then reach out to the point where its flight will be ~7 cm short of the catch point, meet it
//     there (contact = that predicted point), give with it (the elbows bend, the ball is drawn in to the chest along
//     its incoming direction), the knees bend; a ball arriving off to one side brings a side step to it, one in the
//     middle a small step forward on some seeds;
//   - dribble: a low athletic stance (feet wide, knees bent, trunk ~20 deg forward), the dribbling hand on top of the
//     ball pushing it down at ~2 Hz (in contact ~36% of the cycle: the ball rises into the palm, is ridden up and pushed
//     back down with a wrist flick), the ball bouncing off the floor in front of the hand's foot; the other arm guards;
//     on some seeds a crossover bounce in front to the other hand and back; the gaze between the ball and ahead;
//   - shoot: the ball at the waist in both hands, the eyes on the rim; a dip (knees ~11 cm down, the ball dropped a
//     little), the legs extending while the ball is lifted to the set point above the forehead (the shooting hand under
//     it, the guide hand on its side), up onto the toes, the shooting arm extending to the release with the wrist
//     flicking through (fingers down) and held in the follow-through; the ball flies a 52 deg arc through a hoop
//     (props.ts 'hoop', the rim at 3.05 m, 3.6 m away or the free-throw 4.2 m) and drops through the net to bounce;
//   - bounce: both hands push the ball down from the waist, it bounces and is caught in both hands and drawn up, three
//     or four times at ~1 Hz;
//   - kick: the ball on the floor ahead; two approach steps, the plant foot beside the ball, the kicking leg's
//     backswing (the knee folds, the ankle up behind), the swing through to the ball (instep contact) and the
//     follow-through up, then the foot down ahead and the other foot up beside it; the ball leaves at ~11 m/s; the eyes
//     on the ball (the head partly down, never a long hold) then after it; the arm opposite the kicking leg out for
//     balance, the other one swinging.
// Numbers: restitution of a basketball ~0.78 (FIBA bounce test: 1.8 m drop to 1.2-1.4 m), a football ~0.65; dribble
// 1.8-2.3 Hz; free-throw release ~50-55 deg; the kick's approach / plant / backswing timing from typical instep-kick
// biomechanics. No mocap. Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { JOINTS } from './types.js';
import { ANKLE_HEIGHT, DEG, OFFSETS, eulerToQuat, fkFull, quatToEuler, type JointPose } from './skeleton.js';
import { ankleFrom } from './gait.js';
import { solveBody, type ArmDir, type Body, type FallKey, type LegPlant } from './fall.js';
import { solveArm } from './floorreach.js';
import { aimHead } from './handlook.js';
import { PALM_PT, handPoint } from './groom.js';
import { projectFeasible } from './anatomy/feasible.js';
import { slerpEuler } from './motionlib/adapt.js';
import { sampleClip } from './sample.js';
import type { HumanoidClip } from './types.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_BALL=0). */
export const BALL_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_BALL !== '0' };

export type BallKind = 'catch' | 'dribble' | 'shoot' | 'bounce' | 'kick';
export type BallType = 'basketball' | 'football' | 'ball' | 'small';
export interface BallSpec {
  kind: BallKind;
  /** The working hand (dribble, shoot) / the kicking foot (kick). */
  side: 'l' | 'r';
  ball: BallType;
  /** A free throw (the hoop 4.2 m away). */
  freeThrow?: boolean;
}

/** Ball radius (m) and restitution (the vertical speed kept by a bounce). */
export const BALL = {
  r: { basketball: 0.12, football: 0.11, ball: 0.1, small: 0.045 } as Record<BallType, number>,
  e: { basketball: 0.78, football: 0.65, ball: 0.72, small: 0.55 } as Record<BallType, number>,
};
/** The hoop: the rim's height (m), its distance ahead of the shooter (m; a free throw's), the rim radius. */
export const HOOP = { rim: 3.05, dist: 3.6, freeThrow: 4.2, r: 0.23 } as const;
const G = 9.81;

// ---------- words ----------
const BALLW = '(?:basket|foot|soccer |volley|base|soft|beach |tennis |rugby |kick|bouncy |rubber |dodge|play|net)?balls?';
const DET = '(?:a|an|the|his|her|their|my|your|that|this|some)';
const CATCH_W = new RegExp(`\\b(?:catch(?:es|ing)?|caught)\\b(?:\\s+[\\w']+){0,3}?\\s+${BALLW}\\b|\\bplay(?:s|ing)? catch\\b|\\b${BALLW}\\b[^.;]{0,30}\\b(?:and )?(?:catch(?:es|ing)?|caught) it\\b`);
const DRIBBLE_W = /\bdribbl(?:e|es|ed|ing)\b(?!\s+(?:down|out|from|of|on|onto|over)\b)/;
const SHOOT_W = new RegExp(`\\bshoot(?:s|ing)?\\s+(?:${DET}\\s+)?(?:basketball|hoops?|baskets?|free[- ]throws?|jump ?shots?|jumper|three[- ]pointers?|three|lay-?up)\\b|\\bshoot(?:s|ing)?\\s+(?:${DET}\\s+)?(?:basket)?ball\\b(?:[^.;]{0,25}\\b(?:hoop|basket|net)\\b)?|\\bfree[- ]throws?\\b|\\bjump ?shot\\b|\\bmake (?:a|the) basket\\b|\\bshoot(?:s|ing)? (?:at|into|for) (?:the |a )?(?:hoop|basket)\\b`);
const BOUNCE_W = new RegExp(`\\bbounc(?:e|es|ed|ing)\\s+${DET}\\s+(?:\\w+\\s+)?(?:basket|foot|bouncy |rubber |tennis )?ball\\b`);
const KICK_W = new RegExp(`\\bkick(?:s|ed|ing)?\\s+${DET}\\s+(?:\\w+\\s+)?(?:foot|soccer |rugby |kick)?ball\\b|\\bkick(?:s|ed|ing)?\\s+(?:a\\s+)?(?:penalty|goal)\\b|\\bpenalty kick\\b|\\bscore (?:a|the) goal\\b`);
/** Idioms with ball words (left alone). */
const NOT_BALL = /\bhav(?:e|ing) (?:a|such a|the time of (?:my|your|his|her|their) life,? a) ball\b|\bon the ball\b|\bball(?:'s| is) in (?:your|my|his|her|their|our) court\b|\bdrop(?:s|ped|ping)? the ball\b|\bkick(?:s|ed|ing)? the bucket\b|\bset the ball rolling\b|\bget the ball rolling\b|\bfoot ?ball (?:game|match) on (?:tv|the tv)\b|\bwatch\w* (?:a |the )?(?:foot|basket)ball\b/;
const FOOTBALL_W = /\bfoot ?ball\b|\bsoccer\b/;

/** The ball play a prompt names, or undefined. */
export function ballOf(text: string, hand?: string): BallSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (NOT_BALL.test(s)) return undefined;
  const W: [BallKind, RegExp][] = [['catch', CATCH_W], ['dribble', DRIBBLE_W], ['shoot', SHOOT_W], ['bounce', BOUNCE_W], ['kick', KICK_W]];
  let best: { kind: BallKind; at: number } | undefined;
  for (const [kind, re] of W) {
    const m = re.exec(s);
    if (m && (!best || m.index < best.at)) best = { kind, at: m.index };
  }
  if (!best) return undefined;
  const kind = best.kind;
  // a football dribbled with the feet is not this (left alone)
  if (kind === 'dribble' && FOOTBALL_W.test(s)) return undefined;
  const limb = kind === 'kick' ? 'foot|leg' : 'hand|arm';
  const named = new RegExp(`\\bleft (?:${limb})\\b|\\bleft[- ](?:footed|handed)\\b`).test(s) ? 'l' : new RegExp(`\\bright (?:${limb})\\b|\\bright[- ](?:footed|handed)\\b`).test(s) ? 'r' : undefined;
  const ball: BallType = kind === 'kick' ? 'football' : kind === 'dribble' || kind === 'shoot' ? 'basketball' : /\bbasketball\b/.test(s) ? 'basketball' : FOOTBALL_W.test(s) ? 'football' : 'ball';
  return { kind, side: named ?? (hand === 'left' ? 'l' : 'r'), ball, ...(kind === 'shoot' && /\bfree[- ]throws?\b/.test(s) ? { freeThrow: true } : {}) };
}

/** A thrown ball (compile.ts adds the ball leaving the hand to the throw's own motion): the prompt throws a ball. */
const THROW_BALL_W = new RegExp(`\\b(?:throw(?:s|ing)?|threw|toss(?:es|ed|ing)?|pitch(?:es|ed|ing)?|lob(?:s|bed|bing)?|hurl(?:s|ed|ing)?|chuck(?:s|ed|ing)?)\\s+(?:${DET}\\s+)?(?:\\w+\\s+)?(?:base|soft|tennis |foot|basket|rubber |bouncy )?ball\\b`);
export function throwsBall(text: string): boolean {
  if (!BALL_STAGING.on) return false;
  const s = (text ?? '').toLowerCase();
  return !NOT_BALL.test(s) && THROW_BALL_W.test(s) && !ballOf(s);
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }
export interface BallBeat { beatIndex: number; budgetMs?: number }
export interface BallRun { spec: BallSpec; beats: BallBeat[] }

/** The ball run: every beat of the clip (the prompt names the play; the ball is there for the whole clip). */
export function ballRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): BallRun | undefined {
  if (!BALL_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const hand = beats.map((b) => b.hand ?? d.plan.script?.beats[b.beatIndex]?.dominantHand).find((h) => h === 'left' || h === 'right');
  let spec = ballOf(d.prompt, hand);
  if (!spec) return undefined;
  // the foot / hand the script's words name ("kicks the ball with the left foot")
  if (!/\b(?:left|right)\b/.test(d.prompt.toLowerCase())) {
    const words = [...(d.plan.script?.beats.map((b) => b.action) ?? []), ...d.plan.beats.map((b) => b.phrase)].join(' ; ').toLowerCase();
    const m = spec.kind === 'kick' ? words.match(/\b(left|right) (?:foot|leg)\b/) : words.match(/\b(left|right) hand\b/);
    if (m) spec = { ...spec, side: m[1] === 'left' ? 'l' : 'r' };
  }
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function ballParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- the ball's flight ----------
/** The ball after `dt` s of flight from p with velocity v: gravity, floor bounces (the floor at y = r), then rolling. */
export function flight(p0: Vector3, v0: Vector3, dt: number, r: number, e: number): { p: Vector3; v: Vector3; bounces: number[] } {
  const p = p0.clone(), v = v0.clone();
  const bounces: number[] = [];
  let t = 0;
  for (let guard = 0; guard < 40 && t < dt - 1e-9; guard++) {
    const left = dt - t;
    const rolling = p.y <= r + 1e-6 && Math.abs(v.y) < 1e-6;
    if (rolling) {
      // rolling: the horizontal speed decays at 0.6 m/s^2
      const sp = Math.hypot(v.x, v.z);
      if (sp < 1e-4) break;
      const tt = Math.min(left, sp / 0.6);
      const k = (sp * tt - 0.3 * tt * tt) / sp;
      p.x += v.x * k; p.z += v.z * k;
      const f = Math.max(0, sp - 0.6 * tt) / sp;
      v.x *= f; v.z *= f;
      t += tt;
      if (tt >= left) break;
      continue;
    }
    // time to the floor
    const h = p.y - r;
    const disc = v.y * v.y + 2 * G * Math.max(0, h);
    const th = (v.y + Math.sqrt(disc)) / G;
    if (th >= left) {
      p.addScaledVector(v, left); p.y -= 0.5 * G * left * left; v.y -= G * left;
      break;
    }
    p.addScaledVector(v, th); p.y = r;
    const vy = v.y - G * th;
    t += th;
    bounces.push(t);
    v.y = -vy * e;
    // a bounce off the floor keeps most of the speed along it
    v.x *= 0.92; v.z *= 0.92;
    if (v.y < 0.35) v.y = 0;
  }
  return { p, v, bounces };
}

/** The launch velocity from A that reaches B after T s with exactly one floor bounce (horizontal speed kept). */
export function bounceTo(A: Vector3, B: Vector3, T: number, r: number, e: number): Vector3 {
  const vx = (B.x - A.x) / T, vz = (B.z - A.z) / T;
  // (the bounce keeps 0.92 of the horizontal speed: the launch is a little faster so the ball still gets there)
  const f = (vy: number) => {
    const fl = flight(A, new Vector3(vx, vy, vz), T, r, e);
    return fl.p.y - B.y;
  };
  let lo = -25, hi = 4;
  if (f(hi) < 0 && f(lo) < 0) return new Vector3(vx, lo, vz);
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    // more speed down -> a harder bounce -> higher at T
    if (f(m) > 0) lo = m; else hi = m;
  }
  const vy = (lo + hi) / 2;
  // the horizontal miss of the bounce's 0.92, made up over the flight
  const fl = flight(A, new Vector3(vx, vy, vz), T, r, e);
  const v = new Vector3(vx + (B.x - fl.p.x) / T, vy, vz + (B.z - fl.p.z) / T);
  return v;
}

// ---------- geometry ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const HIPS_Y = OFFSETS.hips[1];
const REACH = 0.812;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
/** Bump 0 -> 1 -> 0 over [a, b] (peak at the middle). */
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
/** Ease from 0 to 1 over [a, b]. */
const ramp = (t: number, a: number, b: number) => ss((t - a) / Math.max(1, b - a));

/** Monotone cubic through (t, v) keys (Fritsch-Carlson; flat beyond the ends; flat at the keys' turning points). */
function track(keys: readonly (readonly [number, number])[]): (x: number) => number {
  const ks = [...keys].sort((a, b) => a[0] - b[0]).filter((k, i, a) => i === 0 || k[0] - a[i - 1][0] > 1e-6);
  const n = ks.length;
  const xs = ks.map((k) => k[0]), ys = ks.map((k) => k[1]);
  if (n === 1) return () => ys[0];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m: number[] = [0];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(0);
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
/** Hermite point from (a, va) to (b, vb) over T s at u in [0, 1] (velocities in m/s). */
function hermV(a: Vector3, va: Vector3, b: Vector3, vb: Vector3, T: number, u: number): Vector3 {
  const s = clamp01(u), s2 = s * s, s3 = s2 * s;
  return a.clone().multiplyScalar(2 * s3 - 3 * s2 + 1).addScaledVector(va, (s3 - 2 * s2 + s) * T).addScaledVector(b, -2 * s3 + 3 * s2).addScaledVector(vb, (s3 - s2) * T);
}

// ---------- the body ----------
/** A hand goal (run frame): the palm centre on `pt`, the palm normal / fingers so, the elbow swivel. */
export interface Goal { pt: Vector3; palm: Vector3; fingers: Vector3; sw: number }
function blendGoal(a: Goal, b: Goal, u: number): Goal {
  if (u <= 0) return a;
  if (u >= 1) return b;
  const fingers = a.fingers.clone().lerp(b.fingers, u).normalize();
  return { pt: a.pt.clone().lerp(b.pt, u), palm: ortho(a.palm.clone().lerp(b.palm, u), fingers), fingers, sw: lerp(a.sw, b.sw, u) };
}
type Arm = Goal | ArmDir;
const isDir = (a: Arm): a is ArmDir => (a as ArmDir).kind === 'dir';

interface Stance {
  px: number; pz: number; hy: number;
  /** Trunk pitch (deg, + forward) and roll. */
  lean: number; roll?: number;
  legs: { l: LegPlant; r: LegPlant };
}
interface Frame {
  stance: Stance;
  arms: { l: Arm; r: Arm };
  /** What the eyes follow (run frame) and how much the head turns to it. */
  look?: { pt: Vector3; w: number };
}

const REST_ARM: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const plantAt = (x: number, z: number, pitch = 0, lift = 0): LegPlant => ({ kind: 'plant', x, z, pitch, yaw: 0, lift });
/** A free ankle at world point A with the foot at pitch p: as a plant with lift. */
function footAt(A: Vector3, pitch: number): LegPlant {
  const a0 = ankleFrom({ x: 0, z: 0, yaw: 0 }, pitch).pos;
  return { kind: 'plant', x: A.x - a0.x, z: A.z - a0.z, pitch, yaw: 0, lift: A.y - a0.y };
}
/** Lowest ankle height for a foot at pitch p (the sole's toe / heel at the floor). */
const ankleMin = (p: number) => Math.max(ANKLE_HEIGHT * Math.cos(p * DEG) + 0.17 * Math.sin(p * DEG), ANKLE_HEIGHT * Math.cos(p * DEG) - 0.05 * Math.sin(p * DEG));
const trunkOf = (lean: number, roll = 0) => ({ pelvis: [lean * 0.45, 0, roll] as Euler, spine: [lean * 0.32, 0, -roll * 0.5] as Euler, chest: [lean * 0.23, 0, -roll * 0.3] as Euler });
function hipsOf(px: number, py: number, pz: number, pelvis: Euler): { l: Vector3; r: Vector3 } {
  const q = eulerToQuat(pelvis);
  const H = V(px, py, pz);
  return { l: H.clone().add(V(...OFFSETS.l_hip).applyQuaternion(q)), r: H.clone().add(V(...OFFSETS.r_hip).applyQuaternion(q)) };
}
/** A planted foot's pitch so its ankle is within REACH of the hip (at least p0: the heel comes up, the toe stays). */
function reachPitch(lg: LegPlant, hip: Vector3, p0: number): number {
  for (let p = Math.max(0, p0); p <= 58; p += 0.5) {
    const a = ankleFrom({ x: lg.x, z: lg.z, yaw: 0 }, p).pos;
    a.y += lg.lift ?? 0;
    if (a.distanceTo(hip) <= REACH) return p;
  }
  return 58;
}
/** A walking step of a foot from a to b over u in [0, 1]: the toe-off, the swing's arc, the heel strike. */
function stepFoot(a: { x: number; z: number }, b: { x: number; z: number }, u: number, arc = 0.07): LegPlant {
  const w = ss(u);
  return plantAt(lerp(a.x, b.x, w), lerp(a.z, b.z, w), 22 * (1 - ss(u / 0.35)) * (u < 0.5 ? 1 : 0), arc * Math.sin(Math.PI * clamp01(u)) ** 0.8);
}
/** A left-convention arm raised `ab` deg out, `fw` deg forward, the elbow bent `el` deg. */
function armOut(ab: number, fw: number, el: number): ArmDir {
  const a = ab * DEG, f = fw * DEG;
  const up = V(Math.sin(a) * Math.cos(f), -Math.cos(a) * Math.cos(f), Math.sin(f) * 0.9 + 0.05).normalize();
  const fwd = V(0.05, 0.25, 1).normalize();
  const axis = new Vector3().crossVectors(up, fwd);
  if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
  const fore = up.clone().applyAxisAngle(axis.normalize(), el * DEG);
  return { kind: 'dir', upper: [up.x, up.y, up.z], fore: [fore.x, fore.y, fore.z] };
}
/** A left-convention arm swung `a` deg forward (+) / back (-), the elbow bent `el`. */
function armSwing(a: number, el: number, out = 0.16): ArmDir {
  const r = a * DEG, r2 = (a + el) * DEG;
  const up = V(out, -Math.cos(r), Math.sin(r)).normalize();
  const fore = V(out * 0.6, -Math.cos(r2), Math.sin(r2)).normalize();
  return { kind: 'dir', upper: [up.x, up.y, up.z], fore: [fore.x, fore.y, fore.z] };
}
type Dir = [number, number, number];
function turnDir(a: Dir, b: Dir, u: number): Dir {
  const x = V(...a).normalize(), y = V(...b).normalize();
  const ang = x.angleTo(y);
  if (ang < 1e-4) return [y.x, y.y, y.z];
  let axis = new Vector3().crossVectors(x, y);
  if (axis.lengthSq() < 1e-8) axis = V(1, 0, 0);
  const r = x.applyAxisAngle(axis.normalize(), ang * u);
  return [r.x, r.y, r.z];
}
const blendArm = (p: ArmDir, q: ArmDir, u: number): ArmDir => (u <= 0 ? p : u >= 1 ? q : { kind: 'dir', upper: turnDir(p.upper, q.upper, u), fore: turnDir(p.fore, q.fore, u) });

const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };

/** The arm onto a goal (local points: the root's x / z taken off): solveArm on the palm, corrected for its miss, projected feasible. */
function solveHand(j: JointPose, rootY: number, s: 'l' | 'r', g: Goal, wrist0?: Euler): { arm: Partial<Record<JointName, Euler>>; err: number } {
  const r0 = { x: 0, y: rootY, z: 0, yaw: 0 };
  const fingers = g.fingers.clone().normalize();
  const palm = ortho(g.palm, fingers);
  const tgt = g.pt.clone();
  let arm: Partial<Record<JointName, Euler>> = {};
  let err = Infinity;
  for (let it = 0; it < 4; it++) {
    const r = solveArm(j, r0, { side: s, point: tgt, at: 'palm', fingers, palm, ...(wrist0 ? { wrist0 } : {}) }, [g.sw]);
    const pj = projectFeasible({ ...j, ...r.arm } as JointPose);
    const cand = Object.fromEntries(ARM_J[s].map((n) => [n, pj[n]])) as Partial<Record<JointName, Euler>>;
    const gg = fkFull({ ...j, ...cand } as JointPose, r0);
    const miss = g.pt.clone().sub(handPoint(gg, s, PALM_PT));
    if (miss.length() < err) { err = miss.length(); arm = cand; }
    if (err < 0.002) break;
    tgt.addScaledVector(miss, 0.9);
  }
  return { arm, err };
}

interface Ctx { rest: JointPose; foot: { l: { x: number; z: number }; r: { x: number; z: number } }; hyStand: number }
function ctxOf(rest: JointPose): Ctx {
  const f = fkFull(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const g = -Math.min(f.pos.l_ankle.y, f.pos.r_ankle.y) + ANKLE_HEIGHT;
  return { rest, foot: { l: { x: f.pos.l_ankle.x - f.pos.hips.x, z: f.pos.l_ankle.z - f.pos.hips.z }, r: { x: f.pos.r_ankle.x - f.pos.hips.x, z: f.pos.r_ankle.z - f.pos.hips.z } }, hyStand: HIPS_Y + g };
}

interface Solved { joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; err: { l: number; r: number } }
/** One frame: the stance through solveBody (planted feet kept reachable), the hands onto their goals, the head on the look. */
function solveFrame(C: Ctx, F: Frame, wrist0: { l?: Euler; r?: Euler }): Solved {
  const st = F.stance;
  const tr = trunkOf(st.lean, st.roll ?? 0);
  const hp = hipsOf(st.px, st.hy, st.pz, tr.pelvis);
  const legs = { l: { ...st.legs.l }, r: { ...st.legs.r } };
  // a planted foot (no lift) rolls up onto its toe as far as the pelvis needs (no stretch past the leg's reach)
  for (const s of ['l', 'r'] as const) if (!(legs[s].lift ?? 0)) legs[s].pitch = reachPitch(legs[s], hp[s], legs[s].pitch);
  const B: Body = { px: st.px, pz: st.pz, hy: st.hy, yaw: 0, ...tr, neck: [0, 0, 0], head: [0, 0, 0], legs, arms: { l: isDir(F.arms.l) ? F.arms.l : REST_ARM, r: isDir(F.arms.r) ? F.arms.r : REST_ARM }, ground: 'lift' };
  const fr = solveBody(B, C.rest, undefined, 'lift');
  const j = { ...fr.joints } as JointPose;
  const root = fr.root;
  const err = { l: NaN, r: NaN };
  for (const s of ['l', 'r'] as const) {
    const a = F.arms[s];
    if (isDir(a)) continue;
    const g: Goal = { ...a, pt: V(a.pt.x - root.x, a.pt.y, a.pt.z - root.z) };
    const r = solveHand(j, root.y, s, g, wrist0[s]);
    Object.assign(j, r.arm);
    err[s] = r.err;
  }
  if (F.look && F.look.w > 0.001) {
    const tl = F.look.pt.clone().sub(V(root.x, root.y, root.z));
    const a = aimHead(j, tl);
    j.neck = slerpEuler(j.neck, a.neck, F.look.w);
    j.head = slerpEuler(j.head, a.head, F.look.w);
  }
  return { joints: j, root, err };
}

// ---------- hand grips on the ball ----------
/** Both palms on the ball's sides: `back` deg behind its middle, `up` (rad-ish) above it, the fingers toward `fingers`. */
function twoHands(c: Vector3, r: number, back: number, up: number, fingers: Vector3, sw = 25): { l: Goal; r: Goal } {
  const mk = (s: 'l' | 'r'): Goal => {
    const k = sx(s), a = back * DEG;
    const d = V(k * Math.cos(a), up, -Math.sin(a)).normalize();
    const n = d.clone().negate();
    return { pt: c.clone().addScaledVector(d, r + 0.004), palm: n, fingers: ortho(fingers.clone(), n), sw };
  };
  return { l: mk('l'), r: mk('r') };
}
/** One palm on the ball from direction d (centre -> palm), the fingers toward f. */
function oneHand(c: Vector3, r: number, d: Vector3, f: Vector3, sw: number): Goal {
  const dd = d.clone().normalize();
  const n = dd.clone().negate();
  return { pt: c.clone().addScaledVector(dd, r + 0.004), palm: n, fingers: ortho(f.clone(), n), sw };
}
/** A hand hanging at the side (the rest arm as a goal). */
function restGoal(s: 'l' | 'r', st: { px: number; pz: number; hy: number }): Goal {
  const k = sx(s);
  return { pt: V(st.px + k * 0.2, st.hy - 0.125, st.pz + 0.01), palm: V(-k, 0, 0.1), fingers: V(0, -1, 0.05), sw: -40 };
}

// ---------- the routine ----------
export interface BallRoutine {
  keys: FallKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The ball's centre per key time (run frame): [tMs, x, y, z]. */
  path: [number, number, number, number][];
  /** The ball is shown from this time (ms; a catch: its throw; a held ball: once the hands hold it). */
  shownFrom: number;
  r: number;
  ball: BallType;
  /** Contacts (ms): who touches the ball ('l' / 'r' / 'both' hands, 'lfoot' / 'rfoot'). */
  contacts: [number, number, string][];
  /** Floor bounces (ms). */
  bounces: number[];
  /** Events (ms): the release (dribble: the last push; shoot: the shot), the catch and its predicted point (run frame), the kick's contact. */
  events: { release?: number; catch?: { t: number; at: [number, number, number] }; kick?: number; hoop?: number };
  /** The hoop (shoot): in the run's frame. */
  hoop?: { x: number; z: number; h: number };
  /** Windows (ms) the judge treats as a dynamic support (stepping, kicking, rising on the toes). */
  dyn: boolean;
  /** Per key: the hand goals' miss (m; NaN where a hand has none). */
  err: [number, number][];
  /** Per key: the hands that are on the ball. */
  on: string[];
}
export interface BallInput { run: BallRun; from: JointPose; rest: JointPose; seed?: number }

interface Prog {
  dur: number;
  ball: (t: number) => Vector3;
  frame: (t: number) => Frame;
  shownFrom: number;
  contacts: [number, number, string][];
  bounces: number[];
  events: BallRoutine['events'];
  hoop?: BallRoutine['hoop'];
  dyn: boolean;
  /** Beat phases (ms): the lead-in's end, the play's end. */
  inEnd: number; moveEnd: number;
}

// ---------- catch ----------
function catchProg(C: Ctx, spec: BallSpec, seed: number, budget: number): Prog {
  const R = rng(seed * 31 + 7);
  const r = BALL.r[spec.ball];
  const variant = (['chest', 'high', 'side', 'chest', 'low', 'side'] as const)[seed % 6];
  const side = R() < 0.5 ? 1 : -1;
  const cx = variant === 'side' ? side * (0.2 + 0.06 * R()) : (R() - 0.5) * 0.12;
  const cy = variant === 'high' ? 1.5 + 0.05 * R() : variant === 'low' ? 0.98 + 0.04 * R() : 1.2 + 0.08 * R();
  const tL = 650, Tf = 1.05 + 0.1 * R();
  const tc = tL + Tf * 1000;
  const hold = Math.max(900, Math.min(1600, budget * 0.35));
  const dur = tc + 330 + hold;
  const stepSide: 'l' | 'r' | undefined = variant === 'side' ? (cx > 0 ? 'l' : 'r') : undefined;
  const stepFwd: 'l' | 'r' | undefined = !stepSide && (variant === 'chest' || variant === 'low') && R() < 0.6 ? (R() < 0.5 ? 'l' : 'r') : undefined;
  const stepT: [number, number] = [tc - 620, tc - 260];
  const stepD = stepSide ? { x: sx(stepSide) * 0.17, z: 0.03 } : stepFwd ? { x: 0, z: 0.2 } : { x: 0, z: 0 };
  // the catch point (run frame): in front of the chest, where the body will be at the catch
  const pxAt = (t: number) => (stepSide || stepFwd ? (stepD.x * 0.5) * ramp(t, stepT[0], stepT[1] + 80) : 0);
  const pzAt = (t: number) => (stepSide || stepFwd ? (stepD.z * 0.45) * ramp(t, stepT[0], stepT[1] + 80) : 0);
  const Cp = V(cx, cy, 0.46 + pzAt(tc));
  const P0 = V(cx * 0.3, 1.65, 7.2);
  const vIn = Cp.clone().sub(P0).divideScalar(Tf).add(V(0, (G * Tf) / 2, 0));
  const fly = (t: number) => { const u = (t - tL) / 1000; return P0.clone().addScaledVector(vIn, u).add(V(0, -0.5 * G * u * u, 0)); };
  const velAt = (t: number) => vIn.clone().add(V(0, -G * (t - tL) / 1000, 0));
  // the hands meet it 7 cm short of the catch point (the predicted point of contact)
  const vC = velAt(tc);
  const meetD = 0.07 / vC.length();
  const tm = tc - meetD * 1000;
  const M = fly(tm);
  // the give: drawn in to the chest along its way in, slowing to a stop
  const H = V(cx * 0.25 + pxAt(dur), variant === 'low' ? 1.0 : 1.1, 0.27 + pzAt(dur));
  const Tg = 0.34;
  const vG = velAt(tm).multiplyScalar(0.4);
  if (vG.length() * Tg > 1.4 * M.distanceTo(H)) vG.setLength((1.4 * M.distanceTo(H)) / Tg);
  const ball = (t: number) => {
    if (t <= tm) return t < tL ? P0.clone() : fly(t);
    if (t <= tm + Tg * 1000) return hermV(M, vG, H, V(0, 0, 0), Tg, (t - tm) / (Tg * 1000));
    return H.clone().add(V(0, 0.004 * Math.sin((t - tm) / 500), 0));
  };
  const fingersAt = (y: number) => (y < 1.08 ? V(0, -0.55, 0.85) : y > 1.42 ? V(0, 0.9, 0.3) : V(0, 0.65, 0.75));
  const dip = variant === 'low' ? 0.13 : variant === 'high' ? 0.03 : 0.065;
  const hyAt = (t: number) => C.hyStand - 0.025 * ramp(t, 200, 700) - dip * ss((t - (tm - 120)) / 300) * (1 - 0.75 * ramp(t, tm + 450, tm + 1100));
  const leanAt = (t: number) => 3 * ramp(t, 200, 700) + (variant === 'low' ? 14 : 4) * bump(t, tm - 500, tm + 700) - 3 * bump(t, tm, tm + 600);
  const frame = (t: number): Frame => {
    const px = pxAt(t), pz = pzAt(t), hy = hyAt(t);
    const st0 = { px, pz, hy };
    const legs = { l: plantAt(C.foot.l.x - 0.02 * ramp(t, 150, 600), C.foot.l.z), r: plantAt(C.foot.r.x + 0.02 * ramp(t, 150, 600), C.foot.r.z) };
    const sf = stepSide ?? stepFwd;
    if (sf) {
      const a = { x: legs[sf].x, z: legs[sf].z }, b = { x: a.x + stepD.x, z: a.z + stepD.z };
      legs[sf] = stepFoot(a, b, (t - stepT[0]) / (stepT[1] - stepT[0]), 0.05);
    }
    // hands: at the sides, up into the ready position (palms forward at the chest), out to meet the ball, with it
    const ready = twoHands(V(px + cx * 0.3, Math.min(1.3, Math.max(1.08, cy - 0.05)), pz + 0.3), 0.13, 35, 0.0, fingersAt(Math.max(1.1, cy - 0.05)), -35);
    const at = twoHands(t >= tm ? ball(t) : M, r, 22, 0.08, fingersAt(t >= tm ? ball(t).y : M.y), t >= tm ? lerp(-15, -40, ramp(t, tm, tm + 340)) : -15);
    const arms = {} as { l: Arm; r: Arm };
    for (const s of ['l', 'r'] as const) {
      const g0 = blendGoal(restGoal(s, st0), ready[s], ramp(t, 250, 850));
      arms[s] = t >= tm ? at[s] : blendGoal(g0, at[s], ramp(t, tm - 560, tm - 60));
    }
    // the eyes: on the thrower, then the ball all the way into the hands, then up again
    const look = t < tL - 150 ? { pt: P0.clone(), w: 0.9 } : t < tm + 600 ? { pt: ball(t), w: 1 } : { pt: ball(t).lerp(V(0, 1.55, 4), ramp(t, tm + 600, tm + 1100)), w: 1 };
    return { stance: { px, pz, hy, lean: leanAt(t), legs }, arms, look };
  };
  return {
    dur, ball, frame, shownFrom: tL - 1, contacts: [[tm, dur, 'both']], bounces: [], events: { catch: { t: tm, at: [M.x, M.y, M.z] } },
    dyn: !!(stepSide || stepFwd), inEnd: tL, moveEnd: tm + Tg * 1000,
  };
}

// ---------- dribble ----------
function dribbleProg(C: Ctx, spec: BallSpec, seed: number, budget: number): Prog {
  const R = rng(seed * 17 + 3);
  const r = BALL.r.basketball, e = BALL.e.basketball;
  const P = 470 + 70 * R();
  const Tc = P * 0.36, Tf = P - Tc;
  const n = Math.max(7, Math.min(11, Math.round(((budget || 4200) * 0.85) / P)));
  const cross = R() < 0.6;
  const s0 = spec.side;
  const low = 0.14;
  const hyD = C.hyStand - low;
  const tIn = 750;
  const W = 0.2;
  const spot = (s: 'l' | 'r') => V(sx(s) * 0.34, 0.66, 0.4);
  // the dribbles: release i at rel[i] from hand side[i], caught at catchT[i] by side[i + 1]
  const sides: ('l' | 'r')[] = [];
  let cs = s0;
  for (let i = 0; i < n; i++) {
    sides.push(cs);
    if (cross && (i === Math.floor(n / 2) - 1 || (n >= 9 && i === n - 3))) cs = other(cs);
  }
  const hold0 = V(sx(s0) * 0.06, 0.92, 0.32);
  const rel: number[] = [], vRel: Vector3[] = [], cat: number[] = [], vCat: Vector3[] = [];
  const relP: Vector3[] = [], catP: Vector3[] = [];
  const bounces: number[] = [];
  let t = tIn + 260;
  for (let i = 0; i < n; i++) {
    const A = spot(sides[i]);
    const crossing = i + 1 < n && sides[i + 1] !== sides[i];
    const T = (crossing ? Tf * 1.12 : Tf) / 1000;
    const B = i + 1 < n ? spot(sides[i + 1]) : spot(sides[i]);
    const v = bounceTo(A, B, T, r, e);
    rel.push(t); relP.push(A); vRel.push(v);
    const fl = flight(A, v, T, r, e);
    bounces.push(...fl.bounces.map((b) => t + b * 1000));
    cat.push(t + T * 1000); catP.push(fl.p); vCat.push(fl.v);
    t += T * 1000 + Tc;
  }
  // the last catch: drawn up into both hands, the stance rising
  const tEnd0 = cat[n - 1];
  const hold1 = V(sx(sides[n - 1]) * 0.05, 0.98, 0.3);
  const Tup = 0.45;
  const dur = tEnd0 + Tup * 1000 + 650;
  const firstT = 0.26;
  const ball = (tt: number): Vector3 => {
    if (tt <= rel[0] - firstT * 1000) return hold0.clone();
    if (tt <= rel[0]) return hermV(hold0, V(0, 0, 0), relP[0], vRel[0], firstT, (tt - (rel[0] - firstT * 1000)) / (firstT * 1000));
    for (let i = 0; i < n; i++) {
      if (tt <= cat[i]) return flight(relP[i], vRel[i], (tt - rel[i]) / 1000, r, e).p;
      if (i + 1 < n && tt <= rel[i + 1]) return hermV(catP[i], vCat[i], relP[i + 1], vRel[i + 1], Tc / 1000, (tt - cat[i]) / Tc);
    }
    if (tt <= tEnd0 + Tup * 1000) return hermV(catP[n - 1], vCat[n - 1], hold1, V(0, 0, 0), Tup, (tt - tEnd0) / (Tup * 1000));
    return hold1.clone();
  };
  /** Which hand dribbles at tt (the one whose release / catch window holds tt). */
  const contacts: [number, number, string][] = [[0, rel[0], 'both']];
  for (let i = 0; i + 1 < n; i++) contacts.push([cat[i], rel[i + 1], sides[i + 1]]);
  contacts.push([tEnd0, dur, sides[n - 1]]);
  const onBall = (tt: number) => contacts.find(([a, b]) => tt >= a && tt <= b);
  const top = (c: Vector3, push: number, s: 'l' | 'r') => oneHand(c, r, V(sx(s) * 0.12, 1, -0.32), V(sx(s) * 0.1, lerp(0.3, -0.45, push), 1), 35);
  const guard = (s: 'l' | 'r', st: { px: number; pz: number; hy: number }): Goal => ({ pt: V(st.px + sx(s) * 0.3, st.hy + 0.2, st.pz + 0.34), palm: V(-sx(s) * 0.35, 0.1, 1), fingers: V(sx(s) * 0.1, 1, 0.15), sw: 40 });
  const frame = (tt: number): Frame => {
    const dn = ramp(tt, 80, tIn) * (1 - ramp(tt, tEnd0 + 50, tEnd0 + 650));
    const hy = lerp(C.hyStand, hyD, dn) - 0.008 * dn * Math.cos((2 * Math.PI * (tt - rel[0])) / P);
    const px = 0, pz = 0.02 * dn;
    const st0 = { px, pz, hy };
    const legs = { l: plantAt(C.foot.l.x + W * 0.5 * ramp(tt, 0, 450), C.foot.l.z + (s0 === 'l' ? -0.06 : 0.08) * ramp(tt, 0, 450)), r: plantAt(C.foot.r.x - W * 0.5 * ramp(tt, 0, 450), C.foot.r.z + (s0 === 'r' ? -0.06 : 0.08) * ramp(tt, 0, 450)) };
    // the feet move out into the stance as a quick shuffle (lifted a little), and back at the end
    for (const s of ['l', 'r'] as const) {
      const u0 = (tt - (s === 'l' ? 0 : 160)) / 300;
      if (u0 > 0 && u0 < 1) legs[s].lift = 0.035 * Math.sin(Math.PI * u0);
    }
    const c = ball(tt);
    const arms = {} as { l: Arm; r: Arm };
    const on = onBall(tt);
    for (const s of ['l', 'r'] as const) {
      // the start: both hands on the ball's sides, then the dribbling hand on top
      if (tt < rel[0] - firstT * 1000 + 60 || (on && on[2] === 'both')) {
        const both = twoHands(c, r, 15, 0.1, V(0, 0.4, 1), -25)[s];
        const g = blendGoal(blendGoal(restGoal(s, st0), both, ramp(tt, 0, 420)), s === s0 ? top(c, ramp(tt, rel[0] - 180, rel[0]), s) : guard(s, st0), ramp(tt, rel[0] - firstT * 1000, rel[0] - 120));
        arms[s] = g;
        continue;
      }
      if (tt > tEnd0) {
        // the last catch: the dribbling hand stays on, the other comes back to the ball's side; then both hold
        const g = s === sides[n - 1] ? blendGoal(top(c, 0, s), twoHands(c, r, 15, 0.1, V(0, 0.4, 1), -25)[s], ramp(tt, tEnd0 + 120, tEnd0 + 420)) : blendGoal(guard(s, st0), twoHands(c, r, 15, 0.1, V(0, 0.4, 1), -25)[s], ramp(tt, tEnd0 + 60, tEnd0 + 380));
        arms[s] = g;
        continue;
      }
      // in contact: on top of the ball (riding it up, pushing it down with the wrist flicking)
      if (on && on[2] === s) { arms[s] = top(c, ramp(tt, on[0], on[1]), s); continue; }
      // in the flight: the hand that released it follows through down a little and comes back up to meet it (or, the
      // crossover's, goes to guard while the other comes from guard to meet it)
      const i = rel.findIndex((x, k) => tt >= x && tt <= cat[k]);
      if (i < 0) { arms[s] = guard(s, st0); continue; }
      const u = (tt - rel[i]) / (cat[i] - rel[i]);
      const nextS = i + 1 < n ? sides[i + 1] : sides[i];
      const hv = relP[i].clone().lerp(catP[i], u).add(V(0, -0.08 * Math.sin(Math.PI * Math.min(1, u * 1.15)), 0));
      if (s === sides[i] && s === nextS) arms[s] = top(hv, lerp(1, 0, ss(u)), s);
      else if (s === sides[i]) arms[s] = blendGoal(top(relP[i].clone().add(V(0, -0.05, 0)), 1, s), guard(s, st0), ramp(u, 0.05, 0.9));
      else if (s === nextS) arms[s] = blendGoal(guard(s, st0), top(catP[i].clone().add(V(0, 0.02, 0)), 0, s), ramp(u, 0.1, 0.85));
      else arms[s] = guard(s, st0);
    }
    const ahead = V(0, 1.3, 3.5);
    const look = { pt: ahead.clone().lerp(c, tt < rel[0] + 900 ? 0.8 : 0.45 + 0.15 * Math.sin(tt / 700)), w: 1 };
    return { stance: { px, pz, hy, lean: 20 * dn + 2, legs }, arms, look };
  };
  contacts[0] = [420, rel[0] - firstT * 1000 + 60, 'both'];
  contacts.splice(1, 0, [rel[0] - firstT * 1000 + 60, rel[0], s0]);
  return { dur, ball, frame, shownFrom: 380, contacts, bounces, events: { release: rel[n - 1] }, dyn: false, inEnd: rel[0], moveEnd: tEnd0 };
}

// ---------- bounce (two hands) ----------
function bounceProg(C: Ctx, spec: BallSpec, seed: number, budget: number): Prog {
  const R = rng(seed * 23 + 11);
  const r = BALL.r[spec.ball], e = BALL.e[spec.ball];
  const n = (budget || 3500) > 3200 || R() < 0.5 ? 4 : 3;
  const H = V(0, 1.1, 0.3);
  const Rl = V(0, 0.92, 0.34), K = V(0, 1.0, 0.33);
  const Tp = 0.24, Ta = 0.26, Tf = 0.6 + 0.06 * R(), Th = 0.12;
  const t0 = 650;
  const rel: number[] = [], vRel: Vector3[] = [], cat: number[] = [], vCat: Vector3[] = [], catP: Vector3[] = [];
  const bounces: number[] = [];
  let t = t0;
  for (let i = 0; i < n; i++) {
    t += Tp * 1000;
    const v = bounceTo(Rl, K, Tf, r, e);
    rel.push(t); vRel.push(v);
    const fl = flight(Rl, v, Tf, r, e);
    bounces.push(...fl.bounces.map((b) => t + b * 1000));
    t += Tf * 1000;
    cat.push(t); catP.push(fl.p); vCat.push(fl.v);
    t += (Ta + Th) * 1000;
  }
  const dur = t + 500;
  const ball = (tt: number): Vector3 => {
    for (let i = 0; i < n; i++) {
      const p0 = rel[i] - Tp * 1000;
      if (tt <= p0) return H.clone();
      if (tt <= rel[i]) return hermV(H, V(0, 0, 0), Rl, vRel[i], Tp, (tt - p0) / (Tp * 1000));
      if (tt <= cat[i]) return flight(Rl, vRel[i], (tt - rel[i]) / 1000, r, e).p;
      if (tt <= cat[i] + Ta * 1000) return hermV(catP[i], vCat[i], H, V(0, 0, 0), Ta, (tt - cat[i]) / (Ta * 1000));
    }
    return H.clone();
  };
  const contacts: [number, number, string][] = [[420, rel[0], 'both']];
  for (let i = 0; i < n; i++) contacts.push([cat[i], i + 1 < n ? rel[i + 1] : dur, 'both']);
  const grip = (c: Vector3, push: number) => twoHands(c, r, 10, lerp(0.2, 0.5, push), V(0, lerp(0.35, -0.2, push), 1), -30);
  const frame = (tt: number): Frame => {
    const px = 0, pz = 0;
    const push = rel.reduce((a, x) => a + bump(tt, x - Tp * 1000 - 60, x + 160), 0);
    const hy = C.hyStand - 0.035 * ramp(tt, 100, 500) - 0.035 * push;
    const st0 = { px, pz, hy };
    const legs = { l: plantAt(C.foot.l.x + 0.04 * ramp(tt, 0, 400), C.foot.l.z), r: plantAt(C.foot.r.x - 0.04 * ramp(tt, 0, 400), C.foot.r.z) };
    const c = ball(tt);
    const on = contacts.find(([a, b]) => tt >= a && tt <= b);
    const arms = {} as { l: Arm; r: Arm };
    for (const s of ['l', 'r'] as const) {
      const i = rel.findIndex((x, k) => tt > x && tt < cat[k]);
      let g: Goal;
      if (on || i < 0) {
        const pu = rel.reduce((a, x) => a + (tt >= x - Tp * 1000 && tt <= x ? ramp(tt, x - Tp * 1000, x) : 0), 0);
        g = grip(c, pu)[s];
      } else {
        // in the flight: the hands follow it down a little, open, and wait for it
        const u = (tt - rel[i]) / (cat[i] - rel[i]);
        const hv = Rl.clone().lerp(K, ss(u)).add(V(0, -0.1 * Math.sin(Math.PI * Math.min(1, u * 1.3)), 0));
        const g0 = grip(hv, lerp(1, 0, ss(u)))[s];
        g = { ...g0, pt: g0.pt.clone().add(V(sx(s) * 0.03 * Math.sin(Math.PI * u), 0, 0)) };
      }
      arms[s] = tt < 420 ? blendGoal(restGoal(s, st0), g, ramp(tt, 0, 420)) : g;
    }
    return { stance: { px, pz, hy, lean: 6 * ramp(tt, 100, 500) + 6 * push, legs }, arms, look: { pt: c.clone().lerp(V(0, 0.15, 0.45), 0.35), w: 1 } };
  };
  return { dur, ball, frame, shownFrom: 380, contacts, bounces, events: { release: rel[n - 1], catch: { t: cat[0], at: [K.x, K.y, K.z] } }, dyn: false, inEnd: t0, moveEnd: cat[n - 1] };
}

// ---------- shoot ----------
function shootProg(C: Ctx, spec: BallSpec, seed: number): Prog {
  const R = rng(seed * 41 + 5);
  const r = BALL.r.basketball, e = BALL.e.basketball;
  const s = spec.side, k = sx(s), g = other(s);
  const D = spec.freeThrow ? HOOP.freeThrow : HOOP.dist + 0.3 * (R() - 0.5);
  const rim = V(0, HOOP.rim, D);
  const tD0 = 950, tD1 = 1300, tS = 1640, tR = 1760;
  const dip = 0.11 + 0.02 * R();
  const H0 = V(k * 0.07, 1.02, 0.3), H1 = V(k * 0.08, 0.94, 0.3);
  const S = V(k * 0.13, 1.84, 0.17);
  // the release: the shooting arm nearly straight at ~62 deg up, the ball just beyond the palm
  const rise = 0.035;
  const sh = V(k * 0.185, 1.43 + rise, -0.01);
  const Rp = sh.clone().add(V(-k * 0.03, 0.6 * Math.sin(62 * DEG), 0.6 * Math.cos(62 * DEG)));
  // launch at 52 deg to the rim centre
  let Rb = Rp.clone().add(V(0, 0.07, 0.1));
  let vL = new Vector3();
  for (let it = 0; it < 3; it++) {
    const dz = Math.hypot(rim.z - Rb.z, rim.x - Rb.x), dy = rim.y + 0.02 - Rb.y;
    const T = Math.sqrt((2 * (Math.tan(52 * DEG) * dz - dy)) / G);
    vL = V((rim.x - Rb.x) / T, dy / T + (G * T) / 2, (rim.z - Rb.z) / T);
    Rb = Rp.clone().addScaledVector(vL.clone().normalize(), r + 0.01);
  }
  const Tfl = (rim.z - Rb.z) / vL.z;
  const tHoop = tR + Tfl * 1000;
  // through the net: it slows and drops, then bounces under the hoop
  const atRim = Rb.clone().addScaledVector(vL, Tfl).add(V(0, -0.5 * G * Tfl * Tfl, 0));
  const vRim = vL.clone().add(V(0, -G * Tfl, 0));
  const netT = 0.18;
  const below = atRim.clone().add(V(0, -0.42, 0.02));
  const vNet = V(vRim.x * 0.1, -2.2, 0.15);
  const ball = (t: number): Vector3 => {
    if (t <= tD0) return H0.clone();
    if (t <= tD1) return H0.clone().lerp(H1, ss((t - tD0) / (tD1 - tD0)));
    if (t <= tS) return hermV(H1, V(0, 0, 0), S, V(0, 1.2, 0.3), (tS - tD1) / 1000, (t - tD1) / (tS - tD1));
    if (t <= tR) return hermV(S, V(0, 1.2, 0.3), Rb, vL, (tR - tS) / 1000, (t - tS) / (tR - tS));
    if (t <= tHoop) { const u = (t - tR) / 1000; return Rb.clone().addScaledVector(vL, u).add(V(0, -0.5 * G * u * u, 0)); }
    if (t <= tHoop + netT * 1000) return hermV(atRim, vRim.clone().multiplyScalar(0.5), below, vNet, netT, (t - tHoop) / (netT * 1000));
    return flight(below, vNet, (t - tHoop - netT * 1000) / 1000, r, e).p;
  };
  const fl = flight(below, vNet, 6, r, e);
  const bounces = fl.bounces.map((b) => tHoop + netT * 1000 + b * 1000);
  const dur = tR + 1900;
  const flickT = 140;
  const frame = (t: number): Frame => {
    const dn = ss((t - tD0) / (tD1 - tD0)) * (1 - ss((t - tD1) / (tS - tD1)));
    const toes = ss((t - (tS - 120)) / 200) * (1 - ss((t - (tR + 250)) / 300));
    const hy = C.hyStand - 0.02 * ramp(t, 100, 600) * (1 - ramp(t, tD0, tD1)) - dip * dn + rise * toes;
    const px = 0, pz = 0;
    const st0 = { px, pz, hy };
    const legs = { l: plantAt(C.foot.l.x + 0.035 * ramp(t, 0, 500), C.foot.l.z + (s === 'l' ? 0.07 : -0.02) * ramp(t, 0, 500), 26 * toes), r: plantAt(C.foot.r.x - 0.035 * ramp(t, 0, 500), C.foot.r.z + (s === 'r' ? 0.07 : -0.02) * ramp(t, 0, 500), 26 * toes) };
    const c = ball(t);
    const arms = {} as { l: Arm; r: Arm };
    // the shooting hand: on the ball's side at the waist -> under / behind it at the set (the wrist cocked back) -> behind it
    // pushing to the release -> the flick (the fingers down) held in the follow-through -> down
    const waist = (sd: 'l' | 'r') => twoHands(c, r, 15, sd === s ? -0.35 : 0.1, V(0, 0.45, 1), -30)[sd];
    const under = oneHand(c, r, V(k * 0.18, -0.85, -0.55), V(-k * 0.05, 0.55, -0.85), 60);
    const behind = oneHand(c, r, vL.clone().normalize().negate().add(V(0, -0.15, 0)), V(0, 0.85, 0.25), 50);
    const followPt = sh.clone().add(V(-k * 0.03, 0.63 * Math.sin(58 * DEG), 0.63 * Math.cos(58 * DEG)));
    const flick: Goal = { pt: followPt, palm: V(0, -0.75, 0.65), fingers: V(0, -0.65, 0.75), sw: 40 };
    const gw = (sd: 'l' | 'r') => blendGoal(restGoal(sd, st0), waist(sd), ramp(t, 0, 420));
    let shoot: Goal;
    if (t <= tD1) shoot = gw(s);
    else if (t <= tS) shoot = blendGoal(waist(s), under, ramp(t, tD1, tS - 60));
    else if (t <= tR) shoot = blendGoal(under, behind, ramp(t, tS - 40, tR));
    else {
      const release: Goal = { pt: Rb.clone().addScaledVector(vL.clone().normalize(), -(r + 0.004)), palm: vL.clone().normalize(), fingers: V(0, 0.85, 0.25), sw: 50 };
      shoot = blendGoal(blendGoal(release, flick, ramp(t, tR, tR + flickT)), restGoal(s, st0), ramp(t, tR + 900, tR + 1500));
    }
    arms[s] = shoot;
    // the guide hand: on the ball's side, off it just before the release, then down
    const side = oneHand(c, r, V(sx(g), 0.12, -0.1), V(0, 1, 0.15), 30);
    let guide: Goal;
    if (t <= tD1) guide = gw(g);
    else if (t <= tR - 40) guide = blendGoal(waist(g), side, ramp(t, tD1, tS - 40));
    else {
      const off = oneHand(ball(tR - 40), r, V(sx(g), 0.12, -0.1), V(0, 1, 0.15), 30);
      off.pt.add(V(sx(g) * 0.06, -0.02, -0.02));
      guide = blendGoal(off, restGoal(g, st0), ramp(t, tR + 250, tR + 1000));
    }
    arms[g] = guide;
    const look = { pt: t < tR + 200 ? rim.clone() : rim.clone().lerp(c, 0.3 * ramp(t, tHoop - 100, tHoop + 300)), w: 0.95 };
    return { stance: { px, pz, hy, lean: 4 * ramp(t, 100, 600) + 8 * dn - 3 * toes, legs }, arms, look };
  };
  return {
    dur, ball, frame, shownFrom: 380, contacts: [[420, tR - 40, 'both'], [tR - 40, tR, s]], bounces, events: { release: tR, hoop: tHoop },
    hoop: { x: rim.x, z: rim.z, h: HOOP.rim }, dyn: true, inEnd: tD0, moveEnd: tR + 400,
  };
}

// ---------- kick ----------
/** The instep's touch point (ankle frame: a little down and forward along the foot). */
const INSTEP: [number, number, number] = [0, -0.015, 0.1];
function kickProg(C: Ctx, spec: BallSpec, seed: number): Prog {
  const R = rng(seed * 53 + 9);
  const r = BALL.r.football, e = BALL.e.football;
  const s = spec.side, p = other(s), ks = sx(s), kp = sx(p);
  const sp = 0.92 + 0.12 * R();
  const T = (x: number) => x / sp;
  const t1a = T(420), t1b = T(820), t2a = T(860), t2b = T(1260), tOff = T(1290), tBack = T(1440), tc = T(1560), tFol = T(1720), tDn = T(1860), tLand = T(2040), t3a = T(2160), t3b = T(2540);
  const S1 = { x: C.foot[s].x + ks * 0.01, z: 0.5 };
  const Pl = { x: kp * 0.13, z: 1.18 };
  const L = { x: ks * 0.06, z: Pl.z + 0.5 };
  const F2 = { x: L.x + kp * 0.19, z: L.z };
  const dur = t3b + 900;
  // the pelvis: forward with the steps, slowing over the plant (behind it at the contact), on again with the landing
  const pzT = track([[0, 0], [t1a, 0], [t1b, 0.27], [t2b, 0.84], [tc, 1.0], [tFol, 1.12], [tLand, 1.38], [t3b, L.z - 0.01], [dur, L.z]]);
  const pxT = track([[0, 0], [t1a, 0], [(t1a + t1b) / 2, kp * 0.035], [t1b, 0], [(t2a + t2b) / 2, ks * 0.03], [t2b, kp * 0.04], [tc, Pl.x - kp * 0.05], [tFol, Pl.x - kp * 0.06], [tLand, (Pl.x + L.x) / 2], [t3b, (L.x + F2.x) / 2], [dur, (L.x + F2.x) / 2]]);
  const hyT = track([[0, C.hyStand], [t1a, C.hyStand], [(t1a + t1b) / 2, C.hyStand - 0.012], [t1b, C.hyStand - 0.02], [t2b, C.hyStand - 0.04], [tc, C.hyStand - 0.075], [tFol, C.hyStand - 0.05], [tLand, C.hyStand - 0.045], [t3b, C.hyStand - 0.005], [dur, C.hyStand]]);
  const leanT = track([[0, 0], [t1a, 4], [t2b, 7], [tBack, 3], [tc, -4], [tFol, -7], [tLand, 2], [t3b, 1], [dur, 0]]);
  // the kicking ankle (world) from the toe-off through the backswing, the contact, the follow-through, down
  const hipAt = (t: number) => hipsOf(pxT(t), hyT(t), pzT(t), trunkOf(leanT(t)).pelvis)[s];
  const A0 = ankleFrom({ x: S1.x, z: S1.z, yaw: 0 }, 30).pos;
  const hb = hipAt(tBack), hf = hipAt(tFol);
  const Ab = hb.clone().add(V(ks * 0.0, -0.44, -0.34));
  const Ac = V(Pl.x - kp * 0.25, 0.19, Pl.z - 0.02);
  const Af = hf.clone().add(V(-ks * 0.02, -0.4, 0.56));
  const Ad = V(L.x, 0.26, L.z - 0.08);
  const Al = ankleFrom({ x: L.x, z: L.z, yaw: 0 }, 0).pos;
  const kx = track([[tOff, A0.x], [tBack, Ab.x], [tc, Ac.x], [tFol, Af.x], [tDn, Ad.x], [tLand, Al.x]]);
  const ky = track([[tOff, A0.y], [tBack, Ab.y], [tc, Ac.y], [tFol, Af.y], [tDn, Ad.y], [tLand, Al.y]]);
  const kz = track([[tOff, A0.z], [tBack, Ab.z], [tc, Ac.z], [tFol, Af.z], [tDn, Ad.z], [tLand, Al.z]]);
  const kpitch = track([[tOff, 30], [tBack, 72], [tc, 58], [tFol, 38], [tDn, 8], [tLand, 0]]);
  // the ball: at rest where the instep meets it (set from the solved frame at the contact: post), then off
  let B = V(Ac.x, r, Ac.z + 0.13);
  const vK = V(-ks * 0.5 + (R() - 0.5) * 0.6, 2.4 + R() * 1.2, 10.5 + R() * 1.5);
  const ball = (t: number): Vector3 => (t <= tc ? B.clone() : flight(B, vK, (t - tc) / 1000, r, e).p);
  const frame = (t: number): Frame => {
    const px = pxT(t), pz = pzT(t), hy = hyT(t);
    const legs = {} as { l: LegPlant; r: LegPlant };
    // the kicking foot: step 1, then from its toe-off the swing
    if (t < t1a) legs[s] = plantAt(C.foot[s].x, C.foot[s].z);
    else if (t <= t1b) legs[s] = stepFoot(C.foot[s], S1, (t - t1a) / (t1b - t1a));
    else if (t < tOff) legs[s] = plantAt(S1.x, S1.z, 30 * ramp(t, t2b - 120, tOff));
    else if (t < tLand) {
      const A = V(kx(t), ky(t), kz(t));
      const pitch = kpitch(t);
      const hip = hipAt(t);
      const d = A.clone().sub(hip);
      if (d.length() > REACH) A.copy(hip.clone().add(d.setLength(REACH)));
      A.y = Math.max(A.y, ankleMin(pitch) + 0.006);
      legs[s] = footAt(A, pitch);
    } else legs[s] = plantAt(L.x, L.z);
    // the plant foot: step 2 beside the ball (a long last stride), then up next to the kicking foot
    if (t < t2a) legs[p] = plantAt(C.foot[p].x, C.foot[p].z);
    else if (t <= t2b) legs[p] = stepFoot(C.foot[p], Pl, (t - t2a) / (t2b - t2a), 0.08);
    else if (t < t3a) legs[p] = plantAt(Pl.x, Pl.z, 14 * ramp(t, tLand, t3a));
    else if (t <= t3b) legs[p] = stepFoot(Pl, F2, (t - t3a) / (t3b - t3a), 0.06);
    else legs[p] = plantAt(F2.x, F2.z);
    // arms: a walking swing on the approach; then the plant side's arm out for balance, the kicking side's swinging back
    // with the backswing and through with the kick
    const walk = (sd: 'l' | 'r') => {
      const ph = sd === s ? 1 : -1;
      const a = t < t1a ? 0 : t < t1b ? ph * 14 * Math.sin((Math.PI * (t - t1a)) / (t1b - t1a)) : t < t2b ? -ph * 18 * Math.sin((Math.PI * (t - t2a)) / (t2b - t2a)) : 0;
      return armSwing(a, 12 + Math.abs(a) * 0.4);
    };
    const wk = ramp(t, t2a + 120, tBack) * (1 - ramp(t, tLand - 60, t3b + 200));
    const outArm = armOut(lerp(45, 60, ramp(t, tBack, tc)), lerp(15, 30, ramp(t, tc, tFol)), 35);
    const kArm = t < tc ? blendArm(armSwing(12, 25, 0.25), armSwing(30, 40, 0.1), ramp(t, tBack, tc)) : blendArm(armSwing(30, 40, 0.1), armSwing(-28, 25, 0.22), ramp(t, tc, tFol + 120));
    const arms = { [p]: blendArm(walk(p), outArm, wk), [s]: blendArm(walk(s), kArm, wk) } as { l: Arm; r: Arm };
    // eyes on the ball (the head partly down: the eyes do the rest), down a little more at the contact, then after it
    const c = ball(t);
    const look = t <= tc + 60 ? { pt: c.clone(), w: lerp(0.45, 0.8, ramp(t, t2a, tc)) } : { pt: c.clone(), w: lerp(0.8, 0.35, ramp(t, tc + 150, tc + 900)) };
    return { stance: { px, pz, hy, lean: leanT(t), legs }, arms, look };
  };
  {
    // the ball is where the instep meets it at the contact: its centre a radius off the instep along the foot's top
    // normal (on the floor)
    const sv = solveFrame(C, frame(tc), {});
    const g = fkFull(sv.joints, sv.root);
    const q = g.rot[`${s}_ankle`];
    const inst = V(...INSTEP).applyQuaternion(q).add(g.pos[`${s}_ankle`]);
    const nUp = V(0, 1, 0).applyQuaternion(q);
    const cpt = inst.addScaledVector(nUp, r);
    B = V(cpt.x, r, cpt.z);
  }
  const bounces = flight(B, vK, 4, r, e).bounces.map((b) => tc + b * 1000).filter((b) => b <= dur);
  return {
    dur, ball, frame, shownFrom: -1, contacts: [[tc - 15, tc + 15, `${s}foot`]], bounces, events: { kick: tc }, dyn: true, inEnd: t2a, moveEnd: tFol,
  };
}

/** Plans and solves the ball run's frames. Pure. */
export function ballRoutine(inp: BallInput): BallRoutine {
  const { run, rest } = inp;
  const seed = inp.seed ?? 0;
  const C = ctxOf(rest);
  const budget = run.beats.reduce((a, b) => a + (b.budgetMs ?? 0), 0);
  const sp = run.spec;
  const P = sp.kind === 'catch' ? catchProg(C, sp, seed, budget) : sp.kind === 'dribble' ? dribbleProg(C, sp, seed, budget) : sp.kind === 'bounce' ? bounceProg(C, sp, seed, budget) : sp.kind === 'shoot' ? shootProg(C, sp, seed) : kickProg(C, sp, seed);
  const n = Math.max(1, Math.round(P.dur / FRAME_MS));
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
  const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const keys: FallKey[] = [];
  const err: [number, number][] = [];
  const on: string[] = [];
  const path: [number, number, number, number][] = [];
  const wrist0: { l?: Euler; r?: Euler } = {};
  const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
  const solved: { tt: number; sv: Solved }[] = [];
  for (let i = 1; i <= n; i++) {
    const tt = (P.dur * i) / n;
    const sv = solveFrame(C, P.frame(tt), wrist0);
    for (const s of ['l', 'r'] as const) if (!Number.isNaN(sv.err[s])) wrist0[s] = sv.joints[`${s}_wrist`]; else delete wrist0[s];
    solved.push({ tt, sv });
  }
  // (the ball's path after the frames: the kick's ball is placed from the solved contact frame)
  path.push([0, ...P.ball(0).toArray().map(r3)] as [number, number, number, number]);
  for (const { tt, sv } of solved) {
    let j = sv.joints;
    // the first frames blend the upper body out of the run's start pose
    const wIn = tt < 300 ? ss(tt / 300) : 1;
    if (wIn < 1) {
      const j2 = { ...j } as JointPose;
      for (const nm of UPPER) j2[nm] = slerpE(inp.from[nm], j[nm], wIn);
      j = j2;
    }
    keys.push({ tMs: Math.round(tt), joints: j, root: { ...sv.root }, beatIndex: beatAt(tt), kind: tt >= P.dur - 1e-6 ? 'pose' : 'hold' });
    err.push([sv.err.l, sv.err.r]);
    const c = P.contacts.find(([a, b]) => tt >= a && tt <= b);
    on.push(c ? c[2] : '');
    path.push([Math.round(tt), ...P.ball(tt).toArray().map(r3)] as [number, number, number, number]);
  }
  // the ball exactly at its events (the floor at a bounce, the foot at the kick, the hand at a release / catch): the path
  // is drawn linearly between its samples, which would cut the corners there
  const ev = [...P.bounces, P.events.kick, P.events.release, P.events.catch?.t, P.events.hoop].filter((x): x is number => x !== undefined && x > 0 && x < P.dur);
  for (const te of ev) {
    const tr = Math.round(te);
    if (path.some((q) => q[0] === tr)) continue;
    path.push([tr, ...P.ball(te).toArray().map(r3)] as [number, number, number, number]);
  }
  path.sort((a, b) => a[0] - b[0]);
  for (const [bi, w] of beatMs) beatMs.set(bi, [Math.round(w[0]), Math.round(w[1])]);
  void JOINTS;
  return {
    keys, durationMs: Math.round(P.dur), beatMs, path, shownFrom: Math.round(P.shownFrom), r: BALL.r[sp.ball], ball: sp.ball,
    contacts: P.contacts.map(([a, b, w]) => [Math.round(a), Math.round(b), w] as [number, number, string]), bounces: P.bounces.map(Math.round),
    events: P.events, ...(P.hoop ? { hoop: P.hoop } : {}), dyn: P.dyn, err, on,
  };
}

/** A staged ball run (clip.ball, compile.ts): its window, the judge's dynamic flag, the contacts and bounces (absolute ms). */
export interface ClipBall { kind: string; t0: number; t1: number; air: [number, number][]; dyn: boolean; r: number; contacts: [number, number, string][]; bounces: number[]; events: BallRoutine['events'] }

// ---------- a thrown ball (the throw's own motion, compile.ts) ----------
/** A palm's centre and normal on a sampled pose (world). */
function palmOf(clip: HumanoidClip, s: 'l' | 'r', t: number): { p: Vector3; n: Vector3 } {
  const sm = sampleClip(clip, t);
  const g = fkFull(sm.joints, sm.root);
  return { p: handPoint(g, s, PALM_PT), n: V(s === 'l' ? -1 : 1, 0, 0).applyQuaternion(g.rot[`${s}_wrist`]).normalize() };
}
/**
 * The ball of a thrown-ball clip (the throw's motion is not changed): in the throwing hand's palm from the start to the
 * release (the palm's peak speed), then a ballistic flight from the palm with its velocity, bouncing on the floor.
 */
export function throwBall(clip: HumanoidClip, s: 'l' | 'r'): { held: { object: 'ball'; kind: 'ball'; side: 'l' | 'r'; t0: number; t1: number; ball: { type: BallType; r: number; path: [number, number, number, number][] } }; win: ClipBall } | undefined {
  const type: BallType = 'small';
  const r = BALL.r[type], e = BALL.e[type];
  const dur = clip.durationMs;
  if (!(dur > 300)) return undefined;
  const dt = 1000 / 60;
  let best = { t: 0, v: 0 };
  for (let t = dt; t < dur - dt; t += dt) {
    const sm = sampleClip(clip, t);
    const fw = V(0, 0, 1).applyQuaternion(fkFull(sm.joints, sm.root).rot.hips);
    fw.y = 0; fw.normalize();
    const vv = palmOf(clip, s, t + dt / 2).p.sub(palmOf(clip, s, t - dt / 2).p).divideScalar(dt / 1000);
    // forward and not down (a sidearm / frisbee throw's hand sweeps down across the body after the release)
    const v = vv.dot(fw) + 0.6 * Math.min(0, vv.y);
    if (v > best.v) best = { t, v };
  }
  if (best.v < 2.5) return undefined;
  const tr = best.t;
  const a = palmOf(clip, s, tr - dt / 2).p, b = palmOf(clip, s, tr + dt / 2).p;
  const v0 = b.clone().sub(a).divideScalar(dt / 1000);
  const at = palmOf(clip, s, tr);
  const c0 = at.p.clone().addScaledVector(at.n, r + 0.004);
  const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
  const path: [number, number, number, number][] = [];
  const end = dur + 1500;
  const bounces: number[] = [];
  for (let t = 0; t <= end + 1e-6; t += FRAME_MS) {
    let c: Vector3;
    if (t < tr) { const h = palmOf(clip, s, t); c = h.p.addScaledVector(h.n, r + 0.004); }
    else c = flight(c0, v0, (t - tr) / 1000, r, e).p;
    path.push([Math.round(t), r3(c.x), r3(c.y), r3(c.z)]);
  }
  bounces.push(...flight(c0, v0, (end - tr) / 1000, r, e).bounces.map((x) => Math.round(tr + x * 1000)));
  // (exactly on the floor at each bounce, and at the hand at the release)
  for (const tb of [tr, ...bounces]) {
    if (path.some((q) => q[0] === Math.round(tb))) continue;
    const c = flight(c0, v0, (tb - tr) / 1000, r, e).p;
    path.push([Math.round(tb), r3(c.x), r3(c.y), r3(c.z)]);
  }
  path.sort((a2, b2) => a2[0] - b2[0]);
  return {
    held: { object: 'ball', kind: 'ball', side: s, t0: 0, t1: -1, ball: { type, r, path } },
    win: { kind: 'throw', t0: 0, t1: dur, air: [], dyn: false, r, contacts: [[0, Math.round(tr), s]], bounces, events: { release: Math.round(tr) } },
  };
}

// (the per-frame body solve, shared with greet.ts: the stance through solveBody, the hands onto goals, the head on a look)
export { blendGoal, ctxOf, plantAt, restGoal, solveFrame, solveHand, stepFoot, armSwing, blendArm, REST_ARM };
export type { Arm, Ctx, Frame, Solved, Stance };
