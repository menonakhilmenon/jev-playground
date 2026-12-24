// Swinging an implement and throwing a disc (docs/swing.md): "swing a baseball bat" / "hit a home run" (a batting
// stance, the load, a level swing through the zone with the hips, then the trunk, then the arms, the rear foot
// pivoting, a two-hand finish over the front shoulder; a pitched ball for a hit), "play tennis" (a ready split-step, a
// forehand, a recovery, a backhand), "hit a forehand" / "hit a backhand", "hit a tennis serve" (the toss, the trophy
// pose, the racket drop, an upward hit, the follow-through), "swing a golf club" (address, takeaway, the top, the
// downswing, impact, the finish) and "throw a frisbee" (a backhand: the disc flat, the arm curled across the body with
// the trunk turned away, uncoiling to a flat release at chest height, the disc gliding off with spin).
//
// Why (audit 1223f, out/audit-1223f, out/swing/before): nothing held an implement or swung through. The router picked
// held poses: "swing a baseball bat" held an athletic crouch with the forearms crossed (cross_chest) or a two-hand
// clap at the shoulder then a lunge with one arm dropping; "play tennis" a ready crouch with small arm motions or one
// sideways reach; "throw a frisbee" the throw staging's overhand (a baseball throw). There was no bat, racket, club or
// disc, no rotation through a swing and no follow-through.
//
// Here the whole clip is a program of body tracks (the feet's steps, the rear foot's pivot on its ball, the pelvis's
// and the chest's world yaw, the trunk's pitch / side bend, the knees' drop, the gaze) and hand keys. The implement is
// rigid in its butt hand (props.ts SWING_HAND: the handle through the fist out of the thumb side, a racket's face in
// the palm's plane, the disc flat under the thumb); each hand key puts the grip at a point with the implement along an
// axis (chest frame or the stance's frame), solved once (table.ts solveGoal on the root's own frame, a search over the
// grip's roll about the handle, the elbow's swivel and a cone of tilts of the axis; costed by the grip's error, the
// axis's angle off the asked one and, for the butt hand, the other hand's reach to the handle) and played in joint
// space between the keys (a C1 Hermite: the shoulder on its quaternion, the elbow and the wrist in Euler space inside
// their boxes; a swing is an arc, never a chord). A fast phase (the downswing to the finish) is one minimum-jerk sweep
// over several keys passed at given times, so the hands keep moving through contact. The second hand is solved onto
// the drawn handle every frame (its palm opposite the first's), or onto the racket's throat in the ready position.
//
// The kinematic sequence: the pelvis's sweep starts first, the chest's ~30 ms later and longer, the hands' ~50 ms
// later and longer still, so the yaw-rate peaks come pelvis -> chest -> hands (Putnam 1993; baseball: Welch et al.
// 1995; golf: Cheetham et al. 2008). The trunk turns at most 45 deg against the pelvis (anatomy/limits.ts TRUNK) and
// the pelvis at most 45 deg against the root, so the root carries ROOT_SHARE of the pelvis's turn (< 720 deg/s).
// Numbers: bat tip ~30 m/s at contact (amateur; MLB 31-36 m/s), hands 7-10 m/s; a tennis forehand's racket head
// 25-30 m/s, a serve's 35-45 m/s; a 7-iron's head ~35 m/s; a backhand disc ~12-14 m/s with ~7 rev/s spin.
// Pure; browser-safe.
import { Euler as TEuler, Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, clampEuler, eulerToQuat, fkFull, groundOffset, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { solveLeg } from './gait.js';
import { projectFeasible } from './anatomy/feasible.js';
import { composeJoint } from './anatomy/swing.js';
import { twistRange } from './anatomy/limits.js';
import { leftArm, mirrorEuler } from './poses.js';
import { slerpEuler } from './motionlib/adapt.js';
import { byDir, solveGoal, type Goal } from './table.js';
import { PALM_PT, handPoint } from './groom.js';
import { bounceTo, flight } from './ball.js';
import { SWING_HAND, type SwingObject } from './props.js';
import { JOINTS } from './types.js';
import { sportOf, sportProg, type SportKind } from './sport.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_SWING=0). */
export const SWING_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SWING !== '0' };

/** SWING_DEBUG=1 logs each solved key (its error, the axis's angle off, the second hand's reach); 3 adds the arm's angles. */
const SWING_DEBUG = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.SWING_DEBUG ?? '';

export type SwingKind = 'bat' | 'golf' | 'rally' | 'forehand' | 'backhand' | 'serve' | 'frisbee' | SportKind;
export interface SwingSpec {
  kind: SwingKind;
  /** The dominant hand (the bat's top hand, the racket hand, the throwing hand). */
  side: 'l' | 'r';
  /** A ball is pitched / tossed / on the tee and hit (baseball: "hit a home run", "hit the ball"). */
  ball?: boolean;
  /** Hit far: the ball leaves high and long (a home run); the head follows it. */
  homer?: boolean;
  /** Backhand: one-handed (else two hands on the grip). */
  oneHand?: boolean;
  /** cricket: a short-pitched ball that rears up at the batter ("bowl a bouncer"). */
  bouncer?: boolean;
}

// ---------- words ----------
const DET = '(?:a |an |the |his |her |their |my |your |some |that |this )?';
const BAT_W = new RegExp(`\\bswing(?:s|ing)?\\s+${DET}(?:baseball |softball |wooden |metal |big |heavy )?bat\\b|\\bbaseball bat\\b|\\bsoftball bat\\b|\\bbatting (?:stance|practice|cage)\\b|\\b(?:take|takes|taking|took) (?:a |some )?(?:batting practice|cuts? at (?:the|a) (?:ball|pitch))\\b|\\bhom(?:e ?run|er)s?\\b|\\bgrand slam\\b|\\bat bat\\b|\\bstep(?:s|ping)? up to (?:the )?plate\\b|\\b(?:hit|hits|hitting|smash\\w*|crush\\w*|belt\\w*|swing(?:s|ing)? at) ${DET}(?:baseball|softball|pitch|fastball|curveball|line drive)\\b|\\bswing(?:s|ing)? (?:like|as) (?:a|the) (?:baseball player|batter|slugger)\\b|\\bbat(?:s)? (?:the|a) ball\\b`);
const GOLF_W = new RegExp(`\\bgolf(?:ing)?\\b(?!\\s+(?:clap|cart|course|ball\\s+(?:sized|size)))|\\btee(?:s|ing)? off\\b|\\b(?:drive|drives|driving|hit|hits|hitting) ${DET}(?:golf )?(?:ball )?(?:off the tee|down the fairway)\\b|\\bswing(?:s|ing)? ${DET}(?:golf )?(?:club|driver|iron|wedge)\\b`);
const NOT_GOLF = /\bgolf clap\b|\bpolite\w* clap\w*|\bmini[- ]?golf\b|\bputt(?:s|ing)?\b|\bgolf (?:cart|course|shirt|shoes|umbrella|ball sized)\b|\b(?:watch|watches|watching) (?:\w+ )?golf\b|\bgolf on (?:tv|television)\b/;
const TENNIS_W = /\btennis\b|\bracket\b|\bracquet\b|\bforehand\b|\bbackhand\b/;
const NOT_TENNIS = /\btable tennis\b|\bping[- ]?pong\b|\b(?:on|watch(?:es|ing)?) (?:\w+ )?(?:tv|television)\b|\b(?:watch|watches|watching) (?:\w+ )?tennis\b|\btennis (?:shoes|elbow|court|player|match on)\b|\bmake (?:a|such a) racket\b|\b(?:what|such) a racket\b|\bracket(?:eer\w*)\b|\bforehand(?:ed)? (?:knowledge|notice)\b|\bbackhand(?:ed)? (?:compliment|comment|remark|slap)\b|\bbackhand(?:s|ed)? (?:him|her|them|someone|somebody)\b|\b(?:badminton|squash|pickleball|frisbee|disc)\b/;
const SERVE_W = /\bserv(?:e|es|ed|ing)\b|\bserve\b|\baces?\b/;
const FRISBEE_W = /\bfrisbees?\b|\bflying discs?\b|\b(?:throw|throws|throwing|threw|toss\w*|fling\w*|flick\w*|huck\w*) (?:a |the )?discs?\b|\bdisc golf\b|\bultimate (?:frisbee|disc)\b/;
const NOT_FRISBEE = /\b(?:catch|catches|catching|caught) (?:a |the )?(?:frisbee|disc)\b(?![^.;]*\b(?:throw|throws|throwing|threw|toss\w*|then)\b)|\bfrisbee (?:dog|golf course)\b|\b(?:watch|watches|watching) (?:a |the )?(?:frisbee|disc)\b/;
/** Never: an idiom with "swing", a dance, watching. */
const NOT_SWING = /\bmood swings?\b|\bswing(?:s|ing)? by\b|\bswing dance\w*|\bswing (?:music|band|era|state|voter|vote|shift)\b|\bin full swing\b|\bget(?:s|ting)? into the swing\b|\btake(?:s|ing)? a swing at (?:it|this|that|the problem|the question|him|her|them|me)\b|\b(?:watch|watches|watching) (?:a |the )?(?:baseball|tennis|golf) (?:game|match|on)\b|\b(?:baseball|tennis|golf) (?:on (?:tv|television)|game on)\b/;

/** The swing / throw a prompt names, or undefined (look-alikes: "swing by later", "mood swings", "swing dance", "take a swing at it", "play tennis on TV"). */
export function swingOf(text: string): SwingSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim() || NOT_SWING.test(s)) return undefined;
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\blefty\b|\bsouthpaw\b|\bwith (?:the |your |his |her |their |my )?left (?:hand|arm)\b/.test(s) ? 'l' : 'r';
  // stick and ball sports (sport.ts, docs/sport.md): a hockey slapshot, a volleyball spike, a cricket delivery
  const sp = sportOf(s, side);
  if (sp) return sp;
  if (FRISBEE_W.test(s) && !NOT_FRISBEE.test(s)) return { kind: 'frisbee', side };
  if (GOLF_W.test(s) && !NOT_GOLF.test(s)) return { kind: 'golf', side, ...(/\bball\b|\btee\w*|\bdriv\w*|\bhit\w*|\bfairway\b|\bshot\b/.test(s) ? { ball: true } : {}) };
  if (BAT_W.test(s)) {
    const homer = /\bhom(?:e ?run|er)s?\b|\bgrand slam\b|\bout of the park\b/.test(s);
    const ball = homer || /\b(?:hit|hits|hitting|smash\w*|crush\w*|belt\w*|swing(?:s|ing)? at|bat(?:s)?) (?:a |an |the )?(?:ball|baseball|softball|pitch|fastball|curveball|line drive)\b|\bcuts? at\b/.test(s);
    return { kind: 'bat', side, ...(ball ? { ball: true } : {}), ...(homer ? { homer: true } : {}) };
  }
  if (TENNIS_W.test(s) && !NOT_TENNIS.test(s)) {
    if (/\bforehand\b/.test(s) && !/\bbackhand\b/.test(s)) return { kind: 'forehand', side, ball: true };
    if (/\bbackhand\b/.test(s) && !/\bforehand\b/.test(s)) return { kind: 'backhand', side, ball: true, ...(/\bone[- ]hand(?:ed)?\b|\bsingle[- ]hand(?:ed)?\b/.test(s) ? { oneHand: true } : {}) };
    if (SERVE_W.test(s)) return { kind: 'serve', side, ball: true };
    return { kind: 'rally', side, ball: true };
  }
  return undefined;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }
export interface SwingBeat { beatIndex: number; budgetMs?: number }
export interface SwingRun { spec: SwingSpec; beats: SwingBeat[]; tempo?: string }

/** The swing run: every beat of the clip (the prompt names the stroke; it is the whole clip, as a gym / table run). */
export function swingRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): SwingRun | undefined {
  if (!SWING_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec = swingOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })), tempo: beats[0].tempo };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function swingParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Timing (ms) and shares. ROOT_SHARE: the share of the pelvis's world turn the root carries (the rest is the hips
 * joint's, within +-45 deg). Fast phases are minimum-jerk sweeps: the pelvis's [p0, p1], the chest's [c0, c1], the hands'
 * [h0, h1] (ms after the launch), contact where the hands' sweep passes the contact key.
 */
export const SWING = {
  rootShare: 0.45,
  /** The chest's turn against the pelvis (deg): inside the trunk's 45. */
  maxSep: 43,
  /** How far (deg) an implement key's axis may tip toward what the arm can do (a contact key sets its own). */
  cone: 24,
  blendIn: 300,
  bat: { setup: 900, waggle: [700, 1100] as const, load: 380, stride: 0.13, pelvis: [-50, 270] as const, chest: [-24, 300] as const, hands: [36, 450] as const, contact: 178, finishHold: [900, 1200] as const, relax: 900, pitchMs: 480, pitchFrom: [17.5, 1.75, 0.55] as const, exit: { v: 44, up: 29, side: 6 } },
  golf: { setup: 1100, waggle: [700, 1000] as const, back: 900, pause: 90, pelvis: [-40, 380] as const, chest: [20, 480] as const, hands: [35, 520] as const, finishHold: [1100, 1400] as const, relax: 900, launch: { v: 38, up: 19 } },
  tennis: { setup: 550, split: { ms: 260, h: 0.04 }, turn: 540, swing: [380, 460] as const, recover: 650, readyHold: 350, serveToss: 800, serve: { prep: 520, rise: 720, drop: 230, up: 170, follow: 420 }, inMs: 1050, out: { v: 24, up: 6 }, serveOut: { v: 40, down: 7 } },
  frisbee: { setup: 600, aim: 650, windup: 520, throw: [330, 400] as const, release: 0.42, followHold: 650, watch: 900, relax: 700, disc: { v: 12.5, spin: 7, glide: 0.82, drag: 0.9 } },
} as const;

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
/** Minimum-jerk (quintic) 0..1: zero velocity and acceleration at both ends, peak speed 1.875x mean at the middle. */
export const mj = (x: number) => { const u = clamp01(x); return u * u * u * (10 - 15 * u + 6 * u * u); };
const G = 9.81;
type Root = { x: number; y: number; z: number; yaw: number };
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const otherSide = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
function rng(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------- scalar tracks ----------
/** A scalar over time: holds, minimum-jerk / smoothstep moves between values. */
export class Track {
  pts: { t: number; v: number; e: 'mj' | 'ss' }[];
  constructor(v0: number) { this.pts = [{ t: 0, v: v0, e: 'ss' }]; }
  get last(): number { return this.pts[this.pts.length - 1].v; }
  get end(): number { return this.pts[this.pts.length - 1].t; }
  /** Hold until t0, then move to v by t1. */
  to(t0: number, t1: number, v: number, e: 'mj' | 'ss' = 'ss'): this {
    const lt = this.end;
    const a = Math.max(t0, lt);
    if (a > lt) this.pts.push({ t: a, v: this.last, e: 'ss' });
    this.pts.push({ t: Math.max(a + 1, t1), v, e });
    return this;
  }
  at(t: number): number {
    const p = this.pts;
    if (t <= p[0].t) return p[0].v;
    for (let i = 1; i < p.length; i++) if (t <= p[i].t) { const a = p[i - 1], b = p[i]; const u = (t - a.t) / (b.t - a.t); return a.v + (b.v - a.v) * (b.e === 'mj' ? mj(u) : ss(u)); }
    return p[p.length - 1].v;
  }
}

// ---------- feet ----------
/** A foot's planned spot: the ankle's floor point, its yaw (deg, world), a pivot on the ball (yaw about the toe), the heel's lift (deg, about the toe), a swing lift (m). */
interface FootState { x: number; z: number; yaw: number; heel: number; pivot: number; lift: number }
interface FootStep { t0: number; t1: number; x: number; z: number; yaw: number; h: number; /** A running stride: the foot travels on a half-cosine (a lower peak speed than the walk's smoothstep). */ run?: boolean }
export class FootLine {
  steps: FootStep[] = [];
  heel = new Track(0);
  pivot = new Track(0);
  constructor(public x0: number, public z0: number, public yaw0: number) {}
  get lastSpot(): { x: number; z: number; yaw: number } { const s = this.steps[this.steps.length - 1]; return s ? { x: s.x, z: s.z, yaw: s.yaw } : { x: this.x0, z: this.z0, yaw: this.yaw0 }; }
  /** A step to (x, z, yaw) over [t0, t1], the foot lifted h at its middle (the foot only moves while it is off the floor). */
  step(t0: number, t1: number, x: number, z: number, yaw: number, h = 0.05, run = false): this { this.steps.push({ t0, t1, x, z, yaw, h, ...(run ? { run } : {}) }); return this; }
  at(t: number): FootState {
    let x = this.x0, z = this.z0, yaw = this.yaw0, lift = 0;
    for (const s of this.steps) {
      if (t <= s.t0) break;
      const u = clamp01((t - s.t0) / (s.t1 - s.t0));
      // (the foot leaves the floor first, travels while it is up, lands, then turns no more)
      const m = s.run ? (1 - Math.cos(Math.PI * u)) / 2 : ss((u - 0.12) / 0.76);
      x = lerp(x, s.x, m); z = lerp(z, s.z, m); yaw = lerp(yaw, s.yaw, m);
      if (u > 0 && u < 1) lift = Math.max(lift, s.h * Math.sin(Math.PI * u));
    }
    return { x, z, yaw, heel: this.heel.at(t), pivot: this.pivot.at(t), lift };
  }
  /** The windows the foot is off the floor (a step). */
  airs(): [number, number][] { return this.steps.map((s) => [s.t0, s.t1] as [number, number]); }
}
const footQ = (yaw: number, pitch: number) => new Quaternion().setFromAxisAngle(V(0, 1, 0), yaw * DEG).multiply(new Quaternion().setFromAxisAngle(V(1, 0, 0), pitch * DEG));
/** The ankle (world) of a foot state: flat, or up on its ball (heel about the toe; a pivot turns it about the toe). */
function ankleOf(f: FootState): { p: Vector3; q: Quaternion } {
  if (f.heel < 0.01 && Math.abs(f.pivot) < 0.01) return { p: V(f.x, -FOOT_HEEL[1] + f.lift, f.z), q: footQ(f.yaw, 0) };
  const toe = V(f.x, 0, f.z).add(V(...FOOT_TOE).applyQuaternion(footQ(f.yaw, 0))).setY(0);
  const q = footQ(f.yaw + f.pivot, f.heel);
  const p = toe.clone().sub(V(...FOOT_TOE).applyQuaternion(q));
  p.y += f.lift;
  return { p, q };
}

// ---------- joint-space interpolation ----------
/** A unit quaternion's rotation vector (axis x angle, rad) and back. */
function rotVec(q: Quaternion): Vector3 {
  const qq = q.w < 0 ? new Quaternion(-q.x, -q.y, -q.z, -q.w) : q;
  const w = Math.max(-1, Math.min(1, qq.w));
  const a = 2 * Math.acos(w), s = Math.sqrt(Math.max(0, 1 - w * w));
  return s < 1e-7 ? V(qq.x * 2, qq.y * 2, qq.z * 2) : V(qq.x, qq.y, qq.z).multiplyScalar(a / s);
}
function fromRotVec(v: Vector3): Quaternion {
  const a = v.length();
  if (a < 1e-9) return new Quaternion();
  return new Quaternion().setFromAxisAngle(v.clone().divideScalar(a), a);
}
const near = (a: Quaternion, b: Quaternion) => (a.dot(b) < 0 ? new Quaternion(-b.x, -b.y, -b.z, -b.w) : b.clone());

// ---------- hand keys ----------
/** A key's frame: 'chest' = the shoulders' centre and the chest's rotation (x left, y up, z ahead); 'stance' = the run's floor frame. */
export type KeyFrame = 'chest' | 'stance';
/** A hand key on the implement: the butt hand's grip at p, the implement along d (butt -> head), the butt hand's palm about n; a roll search of +-roll deg about d. */
export interface ImpKey { kind: 'imp'; frame: KeyFrame; p: Vector3; d: Vector3; n: Vector3; roll: number; label?: string; /** The axis may tip this far (deg) toward what the arm can do. */ cone?: number; /** Swept through at speed (contact): the path keeps its pace through the key (no flat tangent where a joint turns). */ through?: boolean; /** d in the stance's frame (a disc kept flat whatever the chest does). */ dWorld?: boolean }
/** A free-hand key: the palm at p, the fingers / the palm normal so. */
export interface HandKey { kind: 'hand'; frame: KeyFrame; p: Vector3; fingers: Vector3; palm: Vector3; label?: string }
type AnyKey = ImpKey | HandKey;
interface ArmMove { t0: number; t1: number; keys: AnyKey[]; ws?: number[]; prof: 'mj' | 'ss' }
/** An arm's line: a key held from t, then moves to keys (one sweep may pass several keys). */
export class ArmLine {
  first?: AnyKey;
  moves: ArmMove[] = [];
  t = 0;
  start(k: AnyKey): this { this.first = k; return this; }
  hold(dur: number): this { this.t += dur; return this; }
  holdTo(t: number): this { this.t = Math.max(this.t, t); return this; }
  /** A sweep from the current key through `keys` over [t0, t0 + dur] (ws: each key's share of the path). */
  move(t0: number, dur: number, keys: AnyKey[], prof: 'mj' | 'ss' = 'mj', ws?: number[]): this {
    const a = Math.max(t0, this.t);
    // ws given as the times (ms) each key is passed: the path shares the profile reaches then
    if (ws && ws.length === keys.length && ws[ws.length - 1] > 2) {
      const f = (x: number) => (prof === 'mj' ? mj(x) : ss(x));
      const sh = ws.map((x) => f((x - a) / dur));
      ws = sh.map((x, i) => Math.max(1e-3, x - (i ? sh[i - 1] : 0)));
    }
    this.moves.push({ t0: a, t1: a + dur, keys, prof, ...(ws ? { ws } : {}) });
    this.t = a + dur;
    return this;
  }
  /** Every key in order with the time it is passed. */
  timeline(): { k: AnyKey; t: number; edge: boolean; prof: 'mj' | 'ss'; single: boolean }[] {
    const out: { k: AnyKey; t: number; edge: boolean; prof: 'mj' | 'ss'; single: boolean }[] = [{ k: this.first!, t: 0, edge: true, prof: 'ss', single: true }];
    for (const m of this.moves) {
      // (a hold until the move starts: the last key again at the move's start)
      const last = out[out.length - 1];
      if (m.t0 > last.t + 1) out.push({ k: last.k, t: m.t0, edge: true, prof: m.prof, single: true });
      const ws = m.ws ?? m.keys.map(() => 1);
      const tot = ws.reduce((x, y) => x + y, 0);
      let acc = 0;
      m.keys.forEach((k, i) => {
        acc += ws[i];
        const target = acc / tot;
        // the time the profile passes this share
        let lo = 0, hi = 1;
        for (let it = 0; it < 40; it++) { const mid = (lo + hi) / 2; if ((m.prof === 'mj' ? mj(mid) : ss(mid)) < target) lo = mid; else hi = mid; }
        out.push({ k, t: m.t0 + (m.t1 - m.t0) * (i === m.keys.length - 1 ? 1 : (lo + hi) / 2), edge: i === m.keys.length - 1, prof: m.prof, single: m.keys.length === 1 });
      });
    }
    return out;
  }
  /** At t: the index of the segment's start key (into timeline()) and the fraction to the next, or the key held. */
  param(t: number): { i: number; u: number } {
    let base = 0;
    for (const m of this.moves) {
      if (t < m.t0) return { i: base, u: 0 };
      if (t <= m.t1) {
        const ws = m.ws ?? m.keys.map(() => 1);
        const tot = ws.reduce((x, y) => x + y, 0);
        const v = (m.prof === 'mj' ? mj((t - m.t0) / (m.t1 - m.t0)) : ss((t - m.t0) / (m.t1 - m.t0))) * tot;
        let acc = 0;
        for (let i = 0; i < ws.length; i++) {
          if (v <= acc + ws[i] || i === ws.length - 1) return { i: base + i, u: clamp01((v - acc) / ws[i]) };
          acc += ws[i];
        }
      }
      base += m.keys.length;
    }
    return { i: base, u: 0 };
  }
}

/** The second hand's mode over time: free (its own line), on the handle at `gap` m from the butt hand's grip (toward the head) / on the racket's throat. */
interface GripWin { t0: number; t1: number; gap: number; fade: number; /** The hand slides along the handle to gap2 over [ta, tb], in turn. */ slide?: [number, number, number][] }
const gapOf = (w: GripWin, t: number) => { let g = w.gap; for (const [a, b, g2] of w.slide ?? []) g = lerp(g, g2, ss((t - a) / Math.max(1, b - a))); return g; };
/** A window's pieces of constant gap (for the clip record). */
const gripPieces = (w: GripWin): [number, number, number][] => { const out: [number, number, number][] = []; let a = w.t0, g = w.gap; for (const [x, y, g2] of w.slide ?? []) { if (x > a) out.push([a, x, g]); a = y; g = g2; } out.push([a, w.t1, g]); return out; };

/**
 * table.solveGoal on a turned root: floorreach.solveArm mirrors the right arm's solve in x and keeps the root's yaw
 * (fine at yaw 0, wrong otherwise), so the goal is taken into the root's own frame and solved there.
 */
function solveAt(j: JointPose, root: Root, goal: Goal, wrist0?: Euler): ReturnType<typeof solveGoal> {
  if (Math.abs(root.yaw) < 1e-9 && Math.abs(root.x) < 1e-9 && Math.abs(root.z) < 1e-9) return solveGoal(j, root, goal, wrist0);
  const q = new Quaternion().setFromAxisAngle(V(0, 1, 0), -root.yaw * DEG);
  const o = V(root.x, 0, root.z);
  const P = (p: Vector3) => p.clone().sub(o).applyQuaternion(q);
  const D = (d: Vector3) => d.clone().applyQuaternion(q);
  return solveGoal(j, { x: 0, y: root.y, z: 0, yaw: 0 }, { ...goal, pt: P(goal.pt), fingers: D(goal.fingers), palm: D(goal.palm), ...(goal.axis ? { axis: D(goal.axis) } : {}), ...(goal.also ? { also: goal.also.map(D) } : {}) }, wrist0);
}

// ---------- the routine ----------
export interface SwingKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold' }
export interface SwingHeld { object: string; kind: string; side: 'l' | 'r'; t0: number; t1: number; ball?: { type: string; r: number; path: [number, number, number, number][] } }
export interface SwingStroke { kind: string; t: number; t0: number; t1: number }
export interface SwingRoutine {
  keys: SwingKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  held: SwingHeld[];
  /** The strokes / throws: their contact (release) times and their fast windows (ms from the run's start). */
  strokes: SwingStroke[];
  /** Feet off the floor (steps, a split step) and the fast windows (ms). */
  air: [number, number][];
  fast: [number, number][];
  /** The implement held (butt hand) and the second hand's grip windows (for the metrics: hands on the grip). */
  implement?: { object: SwingObject; side: 'l' | 'r'; grips: [number, number, number][] };
  /** Per key: the second hand's miss onto its grip (m; NaN = free). */
  gripErr: number[];
  /** Scenery (run frame) and the skates' blades per frame (sport.ts); the fast windows' own limits. */
  scenery?: SwingScenery[];
  skates?: { paths: number[][][] };
  limits?: { speed: number; bone: number };
}
export interface SwingInput { run: SwingRun; from: JointPose; rest: JointPose; seed?: number }

/** A program: what the routine solves. */
export interface Prog {
  total: number;
  /** World yaw of the root's turn reference (deg): the root carries ROOT_SHARE of the pelvis's turn about it. */
  yaw0: number;
  feet: Record<'l' | 'r', FootLine>;
  pelvis: { yaw: Track; pitch: Track; roll: Track; dx: Track; dz: Track; drop: Track };
  trunk: { yaw: Track; pitch: Track; roll: Track };
  look: (t: number, g?: FkResult) => Vector3;
  lookW: Track;
  object?: SwingObject;
  /** The implement's butt hand (draws the prop) and the other hand. */
  butt: 'l' | 'r';
  lines: Record<'l' | 'r', ArmLine>;
  grips: GripWin[];
  strokes: SwingStroke[];
  fast: [number, number][];
  air: [number, number][];
  /** After the solve: the balls / the disc (keys -> world FK at t). */
  extras?: (fkAt: (t: number) => FkResult, total: number) => SwingHeld[];
  /** The share of the pelvis's world turn the root carries (default SWING.rootShare; a bowler turning side-on needs more). */
  rootShare?: number;
  /** The root's floor point over time (a run-up, a jump's travel) instead of the feet's middle (dx / dz still add). */
  rootXZ?: (t: number) => { x: number; z: number };
  /** The root's height offset over time (m: a run's bob, a jump's crouch, push and flight); feetFly the part both feet ride (the flight). */
  fly?: (t: number) => number;
  feetFly?: (t: number) => number;
  /** The soles' height over the floor (m: skate blades). */
  sole?: number;
  /** Arms driven by bone directions instead of hand keys (sport.ts DirLine: a bowling arm over the top, an arm whip). */
  dirArms?: Partial<Record<'l' | 'r', (t: number, g: FkResult) => DirPose>>;
  /** Scenery (run frame): a net, a pitch with stumps, a goal; skates on a rink (the feet's blades). */
  scenery?: SwingScenery[];
  skates?: boolean;
  /** The fast windows' own limits (m/s, deg/s), else the swing's (judge/checks.ts). */
  limits?: { speed: number; bone: number };
}
/** An arm by its bones (chest frame: x left, y up, z ahead): the upper arm's direction and the forearm's (bent arm), or the elbow's flex with the twist at a share of its feasible range (a straight arm). */
export interface DirPose { u: Vector3; f?: Vector3; flex?: number; tw?: number; wrist?: Euler; /** u / f given in the world (converted to the chest's frame at t). */ world?: boolean }
export interface SwingScenery { kind: string; x: number; z: number; yaw: number; w?: number; len?: number; h?: number }

/** The implement's grip axis point and axis (world) from the butt hand's solved frame. */
export function implementFrame(g: FkResult, s: 'l' | 'r', object: SwingObject): { grip: Vector3; d: Vector3; n: Vector3; head: Vector3 } {
  const H = SWING_HAND[object];
  const o = handPoint(g, s, [0, 0, 0]);
  const grip = handPoint(g, s, H.grip);
  const d = handPoint(g, s, H.u).sub(o).normalize();
  const n = handPoint(g, s, [1, 0, 0]).sub(o).normalize();
  const head = grip.clone().addScaledVector(d, H.head);
  return { grip, d, n, head };
}

export function swingRoutine(inp: SwingInput): SwingRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 4241);
  const g0 = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const restF = fkFull(rest, { x: 0, y: g0, z: 0, yaw: 0 });
  const prog = spec.kind === 'bat' ? batProg(spec, R, restF) : spec.kind === 'golf' ? golfProg(spec, R, restF) : spec.kind === 'frisbee' ? frisbeeProg(spec, R, restF) : spec.kind === 'serve' ? serveProg(spec, R, restF) : spec.kind === 'slapshot' || spec.kind === 'spike' || spec.kind === 'cricket' ? sportProg(spec, R, restF) : tennisProg(spec, R, restF);
  const total = Math.round(prog.total);

  // ---------- the body (no arms) at t ----------
  const bodyAt = (t: number): { j: JointPose; root: Root; g: FkResult } => {
    const j = { ...rest } as JointPose;
    const fl = prog.feet.l.at(t), fr = prog.feet.r.at(t);
    // (the feet ride a flight and stand on their blades: sport.ts)
    const up = (prog.feetFly?.(t) ?? 0) + (prog.sole ?? 0);
    if (up) { fl.lift += up; fr.lift += up; }
    const P = prog.pelvis, T = prog.trunk;
    const pyaw = P.yaw.at(t);
    const rootYaw = prog.yaw0 + (prog.rootShare ?? SWING.rootShare) * (pyaw - prog.yaw0);
    const rxz = prog.rootXZ?.(t) ?? { x: (fl.x + fr.x) / 2, z: (fl.z + fr.z) / 2 };
    const root: Root = { x: rxz.x + P.dx.at(t), y: g0 - P.drop.at(t) + (prog.fly?.(t) ?? 0) + (prog.sole ?? 0), z: rxz.z + P.dz.at(t), yaw: rootYaw };
    j.hips = clampEuler('hips', [rest.hips[0] + P.pitch.at(t), rest.hips[1] + (pyaw - rootYaw), rest.hips[2] + P.roll.at(t)]);
    // (the trunk's twist against the pelvis stays inside its range: anatomy/limits.ts TRUNK, 45 deg)
    const sep = Math.max(-SWING.maxSep, Math.min(SWING.maxSep, T.yaw.at(t) - pyaw)), tp = T.pitch.at(t), tr = T.roll.at(t);
    j.spine = clampEuler('spine', [rest.spine[0] + tp * 0.55, rest.spine[1] + sep * 0.5, rest.spine[2] + tr * 0.5]);
    j.chest = clampEuler('chest', [rest.chest[0] + tp * 0.45, rest.chest[1] + sep * 0.5, rest.chest[2] + tr * 0.5]);
    for (const [s, f] of [['l', fl], ['r', fr]] as const) {
      const a = ankleOf(f);
      solveLeg(j, root, s, a.p, a.q, 4);
    }
    // the gaze (the eyes take part of it)
    const g1 = fkFull(j, root);
    const la = lookAt(j, root, prog.look(t, g1));
    const w = prog.lookW.at(t);
    j.neck = clampEuler('neck', slerpEuler(rest.neck, la.neck, w));
    j.head = clampEuler('head', slerpEuler(rest.head, la.head, w));
    return { j, root, g: fkFull(j, root) };
  };

  // ---------- the hand keys, solved once on the body at their times ----------
  const shoulderFrame = (g: FkResult) => ({ o: g.pos.l_shoulder.clone().add(g.pos.r_shoulder).multiplyScalar(0.5), q: g.rot.chest.clone() });
  const toWorld = (g: FkResult, frame: KeyFrame, p: Vector3, dir = false) => {
    if (frame === 'stance') return p.clone();
    const F = shoulderFrame(g);
    return dir ? p.clone().applyQuaternion(F.q) : p.clone().applyQuaternion(F.q).add(F.o);
  };
  const H = prog.object ? SWING_HAND[prog.object] : undefined;
  const butt = prog.butt, sec = otherSide(butt);
  /** The implement key's goal for the butt hand (world), rolled `roll` deg about its axis. */
  const impGoal = (g: FkResult, k: ImpKey, roll: number, sw: number): Goal => {
    const d = toWorld(g, k.dWorld ? 'stance' : k.frame, k.d, true).normalize();
    let n = toWorld(g, k.frame, k.n, true);
    n.addScaledVector(d, -n.dot(d)).normalize();
    n = n.applyAxisAngle(d, roll * DEG);
    const p = toWorld(g, k.frame, k.p);
    // byDir: the hand-terms axis u along d, the fingers hint making the palm n (palmFrom(F0, d) = n)
    const F0 = butt === 'l' ? d.clone().cross(n) : n.clone().cross(d);
    return byDir(butt, p, H!.grip, H!.u, d, F0, sw);
  };
  const handGoal = (g: FkResult, s: 'l' | 'r', k: HandKey, sw: number): Goal => {
    const fingers = toWorld(g, k.frame, k.fingers, true).normalize();
    const palm = toWorld(g, k.frame, k.palm, true);
    palm.addScaledVector(fingers, -palm.dot(fingers)).normalize();
    return { side: s, pt: toWorld(g, k.frame, k.p), e: PALM_PT, fingers, palm, sw };
  };
  /** The second hand on the handle (gap m from the butt grip), its palm opposite the butt hand's (rolled rho). */
  const secGoal = (g: FkResult, gap: number, rho: number, sw: number): Goal => {
    const F = implementFrame(g, butt, prog.object!);
    const n = F.n.clone().negate().applyAxisAngle(F.d, rho * DEG);
    const F0 = sec === 'l' ? F.d.clone().cross(n) : n.clone().cross(F.d);
    return byDir(sec, F.grip.clone().addScaledVector(F.d, gap), H!.grip, H!.u, F.d, F0, sw);
  };
  const SW = [-60, -35, -10, 15, 40, 65, 90];
  /** Torso clearance (the judge's capsule, r 0.13 + 3 cm) and the elbow not above the shoulder by much. */
  const bodyCost = (j: JointPose, root: Root, s: 'l' | 'r') => {
    const g = fkFull(j, root);
    const top = g.pos.chest.clone().lerp(g.pos.neck, 0.4);
    const ab = top.clone().sub(g.pos.hips);
    const inT = (p: Vector3) => { const tt = Math.max(0, Math.min(1, p.clone().sub(g.pos.hips).dot(ab) / ab.lengthSq())); return Math.max(0, 0.17 - p.distanceTo(g.pos.hips.clone().addScaledVector(ab, tt))); };
    const hc = g.pos.head.clone().addScaledVector(g.pos.head.clone().sub(g.pos.neck).normalize(), 0.1);
    const inH = (p: Vector3) => Math.max(0, 0.14 - p.distanceTo(hc));
    return (inT(g.pos[`${s}_wrist`]) + inT(g.pos[`${s}_elbow`]) + inH(g.pos[`${s}_wrist`]) + inH(g.pos[`${s}_elbow`])) * 60;
  };
  const armOf = (arm: Partial<Record<JointName, Euler>>, s: 'l' | 'r') => Object.fromEntries(ARM_J[s].map((n) => [n, arm[n] as Euler])) as Partial<Record<JointName, Euler>>;
  const armDist = (a: Partial<Record<JointName, Euler>>, b: Partial<Record<JointName, Euler>> | undefined, s: 'l' | 'r') => {
    if (!b) return 0;
    let d = 0;
    for (const n of ARM_J[s]) d += eulerToQuat(a[n] as Euler).angleTo(eulerToQuat(b[n] as Euler)) / DEG;
    return d;
  };
  type SolvedKey = { t: number; arm: Partial<Record<JointName, Euler>>; err: number; edge: boolean; prof: 'mj' | 'ss'; single: boolean; through: boolean };
  const solved: Record<'l' | 'r', SolvedKey[]> = { l: [], r: [] };
  const gapAt = (t: number) => { const w = prog.grips.find((x) => t >= x.t0 && t <= x.t1); return w ? gapOf(w, t) : undefined; };
  for (const s of ['l', 'r'] as const) {
    const line = prog.lines[s];
    if (!line.first) continue;
    let prev: Partial<Record<JointName, Euler>> | undefined;
    for (const { k, t, edge, prof: pf, single } of line.timeline()) {
      const b = bodyAt(t);
      type Cand = { arm: Partial<Record<JointName, Euler>>; err: number; ang: number; v: number; e2?: number };
      const cands: Cand[] = [];
      const rolls = k.kind === 'imp' ? (k.roll > 0 ? [-1, -0.66, -0.33, 0, 0.33, 0.66, 1].map((x) => x * k.roll) : [0]) : [0];
      // a key may let its axis tip (cone, deg) toward what the arm can do
      const tips: [number, number][] = [[0, 0]];
      const cone = k.kind === 'imp' ? (k.cone ?? SWING.cone) : 0;
      if (cone > 0) for (const tl of [cone / 2, cone]) for (let az = 0; az < 360; az += 60) tips.push([tl, az]);
      for (const [tilt, az] of tips) {
        let kk: AnyKey = k;
        if (k.kind === 'imp' && tilt > 0) {
          const dd = k.d.clone();
          const p1 = V(0, 1, 0).cross(dd).normalize(), p2 = dd.clone().cross(p1);
          const ax = p1.multiplyScalar(Math.cos(az * DEG)).addScaledVector(p2, Math.sin(az * DEG));
          kk = { ...k, d: dd.applyAxisAngle(ax, tilt * DEG) };
        }
        for (const roll of rolls) for (const sw of SW) {
          const goal = kk.kind === 'imp' ? impGoal(b.g, kk, roll, sw) : handGoal(b.g, s, kk, sw);
          const r = solveAt(b.j, b.root, goal);
          const arm = armOf(r.arm, s);
          const jj = { ...b.j, ...arm } as JointPose;
          const g2 = fkFull(jj, b.root);
          // the orientation the arm reached: the implement's axis (or the palm) against the asked one
          let ang: number;
          if (kk.kind === 'imp') ang = implementFrame(g2, s, prog.object!).d.angleTo(toWorld(b.g, kk.dWorld ? 'stance' : kk.frame, kk.d, true).normalize()) / DEG;
          else { const o = handPoint(g2, s, [0, 0, 0]); ang = handPoint(g2, s, [1, 0, 0]).sub(o).angleTo(goal.palm) / DEG * 0.4; }
          const v = r.err * 120 + ang * 0.05 + bodyCost(jj, b.root, s) + armDist(arm, prev, s) * 0.004 + Math.abs(roll) * 0.002 + tilt * 0.01 + Math.max(0, r.clash + 0.005) * 40;
          cands.push({ arm, err: r.err, ang, v });
        }
      }
      cands.sort((a, b2) => a.v - b2.v);
      // the other hand must reach the handle from this grip (the best few)
      const gap = k.kind === 'imp' && prog.object && s === butt ? gapAt(t) : undefined;
      if (gap !== undefined) {
        for (const c of cands.slice(0, 8)) {
          const jj = { ...b.j, ...c.arm } as JointPose;
          const g2 = fkFull(jj, b.root);
          let e2 = Infinity;
          for (const rho of [-30, 0, 30]) for (const sw2 of [-20, 20, 60]) { const r2 = solveAt(jj, b.root, secGoal(g2, gap, rho, sw2)); e2 = Math.min(e2, r2.err + bodyCost({ ...jj, ...armOf(r2.arm, sec) } as JointPose, b.root, sec) / 120); }
          c.v += e2 * 80;
          c.e2 = e2;
        }
        cands.splice(8);
        cands.sort((a, b2) => a.v - b2.v);
      }
      const best = cands[0];
      solved[s].push({ t, arm: best.arm, err: best.err, edge, prof: pf, single, through: k.kind === 'imp' && !!k.through });
      if (SWING_DEBUG) console.log(`[swing] ${s} ${k.label ?? k.kind} t=${Math.round(t)} err=${(best.err * 100).toFixed(1)}cm ang=${best.ang.toFixed(0)}deg e2=${best.e2 !== undefined ? (best.e2 * 100).toFixed(1) : '-'} chest=${(prog.trunk.yaw.at(t)).toFixed(0)} pelvis=${prog.pelvis.yaw.at(t).toFixed(0)} v=${best.v.toFixed(2)}${SWING_DEBUG === '3' ? ' ' + JSON.stringify(Object.values(best.arm).map((e) => (e as number[]).map(Math.round))) : ''}`);
      prev = best.arm;
    }
  }
  /** An arm's joints at t from its solved keys: a squad spline through them in the line's parameter. */
  const lineArm = (s: 'l' | 'r', t: number): Partial<Record<JointName, Euler>> | undefined => {
    const ks = solved[s];
    if (!ks.length) return undefined;
    let i = 0;
    while (i + 1 < ks.length && ks[i + 1].t <= t) i++;
    const out: Partial<Record<JointName, Euler>> = {};
    if (i + 1 >= ks.length || t <= ks[0].t) { for (const n of ARM_J[s]) out[n] = ks[Math.min(i, ks.length - 1)].arm[n]; return out; }
    const A = ks[i], B = ks[i + 1];
    const h = B.t - A.t;
    const tau = clamp01((t - A.t) / h);
    // (the shoulder, free on all three axes, on its quaternion; the elbow and the wrist in Euler space: the keys are
    // inside those joints' boxes and so is every blend of them, where a quaternion path can leave a box and flip at
    // its clamp)
    {
      const n = ARM_J[s][0];
      const q = (x: SolvedKey) => eulerToQuat(x.arm[n] as Euler);
      const qa = q(A), qb = near(qa, q(B));
      const D = rotVec(qa.clone().invert().multiply(qb));
      let r: Vector3;
      if (B.single) r = D.clone().multiplyScalar(B.prof === 'mj' ? mj(tau) : ss(tau));
      else {
        // the tangent at a key (in its own frame), from the neighbours; none at a move's ends
        const tan = (k: number): Vector3 => {
          const K = ks[k];
          if (K.edge || k === 0 || k + 1 >= ks.length) return V(0, 0, 0);
          const qk = q(K);
          const a = rotVec(qk.clone().invert().multiply(near(qk, q(ks[k + 1])))).divideScalar(ks[k + 1].t - K.t);
          const b = rotVec(near(qk, q(ks[k - 1])).invert().multiply(qk)).divideScalar(K.t - ks[k - 1].t);
          return a.dot(b) <= 0 && !K.through ? V(0, 0, 0) : a.add(b).multiplyScalar(0.5);
        };
        const t2 = tau * tau, t3 = t2 * tau;
        const h10 = t3 - 2 * t2 + tau, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
        r = (A.edge ? V(0, 0, 0) : tan(i)).multiplyScalar(h10 * h).addScaledVector(D, h01).addScaledVector(tan(i + 1), h11 * h);
      }
      out[n] = quatToEuler(qa.clone().multiply(fromRotVec(r)));
    }
    for (const n of ARM_J[s].slice(1)) {
      const e = (x: SolvedKey) => x.arm[n] as Euler;
      const ea = e(A), eb = e(B);
      const o: number[] = [0, 0, 0];
      if (B.single) {
        const w = B.prof === 'mj' ? mj(tau) : ss(tau);
        for (let c = 0; c < 3; c++) o[c] = ea[c] + (eb[c] - ea[c]) * w;
      } else {
        // a sweep through several keys: a cubic Hermite in time, the tangents from the neighbours (C1 through a key)
        const tan = (k: number, c: number): number => {
          const K = ks[k];
          if (K.edge || k === 0 || k + 1 >= ks.length) return 0;
          const a = (e(ks[k + 1])[c] - e(K)[c]) / (ks[k + 1].t - K.t), b = (e(K)[c] - e(ks[k - 1])[c]) / (K.t - ks[k - 1].t);
          // (a key at a turn of the path gets a flat tangent: no overshoot past it)
          return a * b <= 0 && !K.through ? 0 : (a + b) / 2;
        };
        const t2 = tau * tau, t3 = t2 * tau;
        const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + tau, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
        for (let c = 0; c < 3; c++) o[c] = h00 * ea[c] + h10 * h * (A.edge ? 0 : tan(i, c)) + h01 * eb[c] + h11 * h * tan(i + 1, c);
      }
      out[n] = o as Euler;
    }
    const pj = projectFeasible(out as JointPose);
    for (const n of ARM_J[s]) out[n] = clampEuler(n, pj[n] as Euler);
    return out;
  };

  /** An arm from its bones (Prog.dirArms): the shoulder's rotation that lays the upper arm along u with the elbow bent toward f (poses.ts leftArm, the right arm mirrored), or a straight arm with its twist inside the feasible range. */
  const dirArm = (s: 'l' | 'r', p: DirPose, g: FkResult): Partial<Record<JointName, Euler>> => {
    const qi = g.rot.chest.clone().invert();
    const loc = (v: Vector3) => (p.world ? v.clone().applyQuaternion(qi) : v.clone()).normalize();
    const mir = (v: Vector3) => (s === 'r' ? V(-v.x, v.y, v.z) : v);
    const u = mir(loc(p.u));
    let arm: Partial<Record<JointName, Euler>>;
    if (p.f) {
      const a = leftArm([u.x, u.y, u.z], (() => { const f = mir(loc(p.f!)); return [f.x, f.y, f.z] as [number, number, number]; })(), p.wrist ?? [0, 0, 0]);
      arm = { [`${s}_shoulder`]: a.l_shoulder, [`${s}_elbow`]: a.l_elbow, [`${s}_wrist`]: a.l_wrist };
    } else {
      const elev = Math.acos(Math.max(-1, Math.min(1, -u.y))) / DEG;
      const [lo, hi] = twistRange('shoulder', elev);
      arm = { [`${s}_shoulder`]: composeJoint('l_shoulder', u, lerp(lo + 8, hi - 8, p.tw ?? 0.5)), [`${s}_elbow`]: [-(p.flex ?? 6), 0, 0], [`${s}_wrist`]: p.wrist ?? [0, 0, 0] };
    }
    if (s === 'r') for (const n of ARM_J.r) arm[n] = mirrorEuler(arm[n] as Euler);
    const pj = projectFeasible(arm as JointPose);
    for (const n of ARM_J[s]) arm[n] = clampEuler(n, pj[n] as Euler);
    return arm;
  };

  // ---------- frames ----------
  const times = new Set<number>();
  for (let i = 0; i <= Math.ceil(total / FRAME_MS); i++) times.add(Math.min(total, Math.round(i * FRAME_MS)));
  // (denser through the fast windows: the judge's samples and the sheets see the sweep, not chords of it)
  for (const [a, b] of prog.fast) for (let x = a; x <= b; x += FRAME_MS / 2) times.add(Math.round(x));
  for (const st of prog.strokes) times.add(Math.round(st.t));
  const ts = [...times].filter((x) => x >= 0 && x <= total).sort((a, b) => a - b).filter((x, i, a) => i === 0 || x > a[i - 1]);
  const beatMs = new Map<number, [number, number]>();
  {
    const sum = run.beats.reduce((acc, b) => acc + (b.budgetMs ?? 1500), 0);
    let a = 0;
    for (const b of run.beats) { const z = a + (total * (b.budgetMs ?? 1500)) / sum; beatMs.set(b.beatIndex, [Math.round(a), Math.round(z)]); a = z; }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const keys: SwingKey[] = [];
  const gripErr: number[] = [];
  const rhoPrev = { v: 0 }, swPrev = { v: 20 };
  let wPrev: Euler | undefined;
  /** The second arm on the previous frame (its solve is kept continuous: a jump to another arm configuration is a pop). */
  let secPrev: Partial<Record<JointName, Euler>> | undefined;
  const fkCache = new Map<number, FkResult>();
  for (const [ki, tt] of ts.entries()) {
    const b = bodyAt(tt);
    const j = b.j;
    for (const s of ['l', 'r'] as const) {
      const a = prog.dirArms?.[s] ? dirArm(s, prog.dirArms[s]!(tt, b.g), b.g) : lineArm(s, tt);
      if (a) Object.assign(j, a);
    }
    // the second hand onto the handle
    let e2 = NaN;
    if (prog.object) {
      const w = prog.grips.find((x) => tt >= x.t0 - x.fade && tt <= x.t1 + x.fade);
      if (w) {
        const g = fkFull(j, b.root);
        let best: { arm: Partial<Record<JointName, Euler>>; err: number; v: number; rho: number; sw: number } | undefined;
        for (const dr of [0, -12, 12, -25, 25]) for (const dsw of [0, -15, 15, -30, 30]) {
          const rho = Math.max(-45, Math.min(45, rhoPrev.v + dr)), sw = Math.max(-60, Math.min(100, swPrev.v + dsw));
          const r = solveAt(j, b.root, secGoal(g, gapOf(w, tt), rho, sw), wPrev);
          const arm = armOf(r.arm, sec);
          const v = r.err * 120 + bodyCost({ ...j, ...arm } as JointPose, b.root, sec) + Math.abs(dr) * 0.01 + Math.abs(dsw) * 0.004 + Math.abs(rho) * 0.004 + armDist(arm, secPrev, sec) * 0.006;
          if (!best || v < best.v) best = { arm, err: r.err, v, rho, sw };
        }
        const u = Math.min(ss((tt - (w.t0 - w.fade)) / Math.max(1, w.fade)), 1 - ss((tt - w.t1) / Math.max(1, w.fade)));
        if (best!.err > 0.012 && u > 0.999) {
          // (stuck in a corner of the arm's range: a wider search, from scratch)
          for (let rho = -45; rho <= 45; rho += 15) for (let sw = -60; sw <= 100; sw += 20) {
            for (const w0 of [wPrev, undefined]) {
              const r = solveAt(j, b.root, secGoal(g, gapOf(w, tt), rho, sw), w0);
              const arm = armOf(r.arm, sec);
              const v = r.err * 120 + bodyCost({ ...j, ...arm } as JointPose, b.root, sec) + 0.3 + Math.abs(rho) * 0.004 + armDist(arm, secPrev, sec) * 0.006;
              if (v < best!.v) best = { arm, err: r.err, v, rho, sw };
            }
          }
        }
        rhoPrev.v = best!.rho; swPrev.v = best!.sw; wPrev = best!.arm[`${sec}_wrist`] as Euler; secPrev = best!.arm;
        const free = lineArm(sec, tt);
        for (const n of ARM_J[sec]) j[n] = free && u < 0.999 ? slerpEuler(free[n] as Euler, best!.arm[n] as Euler, u) : (best!.arm[n] as Euler);
        if (u > 0.999) e2 = best!.err;
      } else { wPrev = undefined; secPrev = undefined; }
    }
    gripErr.push(Number.isFinite(e2) ? Math.round(e2 * 1e4) / 1e4 : NaN);
    {
      // (the blends of solved arms stay inside the joints' ranges)
      const pj = projectFeasible(j);
      for (const s of ['l', 'r'] as const) for (const n of ARM_J[s]) j[n] = clampEuler(n, pj[n] as Euler);
    }
    let out = j;
    let root = b.root;
    if (tt < SWING.blendIn) {
      const u = ss(tt / SWING.blendIn);
      out = Object.fromEntries(JOINTS.map((n) => [n, slerpEuler(inp.from[n], j[n], u)])) as JointPose;
      root = { ...root, yaw: root.yaw * u };
    }
    fkCache.set(tt, fkFull(out, root));
    keys.push({ tMs: tt, joints: out, root: { x: Math.round(root.x * 1e4) / 1e4, y: Math.round(root.y * 1e4) / 1e4, z: Math.round(root.z * 1e4) / 1e4, yaw: Math.round(root.yaw * 1e3) / 1e3 }, beatIndex: beatAt(tt), kind: ki === ts.length - 1 ? 'pose' : 'hold' });
  }
  /** The solved pose at t (the nearest frame at or before it, slerped to the next). */
  const fkAt = (t: number): FkResult => {
    let i = 0;
    while (i + 1 < keys.length && keys[i + 1].tMs <= t) i++;
    const a = keys[i], b = keys[Math.min(keys.length - 1, i + 1)];
    if (b === a || t <= a.tMs) return fkCache.get(a.tMs)!;
    const u = (t - a.tMs) / (b.tMs - a.tMs);
    const jj = Object.fromEntries(JOINTS.map((n) => [n, slerpEuler(a.joints[n], b.joints[n], u)])) as JointPose;
    return fkFull(jj, { x: lerp(a.root.x, b.root.x, u), y: lerp(a.root.y, b.root.y, u), z: lerp(a.root.z, b.root.z, u), yaw: lerp(a.root.yaw, b.root.yaw, u) });
  };
  const held: SwingHeld[] = [];
  if (prog.object) held.push({ object: prog.object, kind: prog.object === 'frisbee' ? 'disc' : 'swing', side: butt, t0: 0, t1: -1 });
  if (prog.extras) {
    const ex = prog.extras(fkAt, total);
    for (const h of ex) {
      // (the disc's entry replaces the plain one: it carries its flight)
      const i = held.findIndex((x) => x.object === h.object && h.object !== 'ball');
      if (i >= 0) held[i] = h; else held.push(h);
    }
  }
  const air = [...prog.air, ...prog.feet.l.airs(), ...prog.feet.r.airs()].sort((a, b) => a[0] - b[0]).map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number]);
  // skates (sport.ts slapshot): each blade's row per frame from the solved feet (props.ts rideSeatPose 'iceskate': [t, x, z, yaw, y, pitch, roll])
  let skates: SwingRoutine['skates'];
  if (prog.skates) {
    const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0, r1 = (x: number) => Math.round(x * 10) / 10 + 0;
    const paths = (['l', 'r'] as const).map((s) => keys.map((k) => {
      const f = fkCache.get(k.tMs)!;
      const e = new TEuler().setFromQuaternion(f.rot[`${s}_ankle`], 'YXZ');
      const a = f.pos[`${s}_ankle`];
      return [k.tMs, r3(a.x), r3(a.z), r1(e.y / DEG), r3(a.y), r1(-e.x / DEG), r1(e.z / DEG)];
    }));
    skates = { paths };
  }
  return {
    ...(prog.scenery?.length ? { scenery: prog.scenery } : {}),
    ...(skates ? { skates } : {}),
    ...(prog.limits ? { limits: prog.limits } : {}),
    keys, durationMs: total, beatMs, held,
    strokes: prog.strokes.map((s) => ({ kind: s.kind, t: Math.round(s.t), t0: Math.round(s.t0), t1: Math.round(s.t1) })),
    air,
    fast: prog.fast.map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number]),
    ...(prog.object ? { implement: { object: prog.object, side: butt, grips: prog.grips.flatMap((w) => gripPieces(w).map(([a, b, g]) => [Math.round(a), Math.round(b), g] as [number, number, number])) } } : {}),
    gripErr,
  };
}

// ---------- shared pieces ----------
/** Neck + head turned / pitched so the eyes look at `target`: up to ~90 deg to the side (a batter's eyes on the pitcher, floorreach.lookAt stops at ~25). */
function lookAt(p: JointPose, root: Root, target: Vector3): Pick<JointPose, 'neck' | 'head'> {
  const j = { ...p, neck: [0, 0, 0], head: [0, 0, 0] } as JointPose;
  const f = fkFull(j, root);
  const eye = V(0, 0.1, 0.06).applyQuaternion(f.rot.head).add(f.pos.head);
  const d = target.clone().sub(eye).applyQuaternion(f.rot.neck.clone().invert()).normalize();
  const yaw = Math.max(-88, Math.min(88, Math.atan2(d.x, d.z) / DEG));
  const pitch = Math.max(-60, Math.min(60, Math.atan2(-d.y, Math.hypot(d.x, d.z)) / DEG)) * 0.85;
  return { neck: clampEuler('neck', [0.45 * pitch, 0.5 * yaw, 0]), head: clampEuler('head', [0.55 * pitch, 0.5 * yaw, 0]) };
}
/** Mirror a right-handed program's x for a left-hander (k = 1 right-handed, -1 left-handed). */
export const mx = (k: number) => (v: Vector3) => V(v.x * k, v.y, v.z);
export function newProg(restF: FkResult, total: number): Prog {
  const la = restF.pos.l_ankle, ra = restF.pos.r_ankle;
  return {
    total, yaw0: 0,
    feet: { l: new FootLine(la.x, la.z, 0), r: new FootLine(ra.x, ra.z, 0) },
    pelvis: { yaw: new Track(0), pitch: new Track(0), roll: new Track(0), dx: new Track(0), dz: new Track(0), drop: new Track(0) },
    trunk: { yaw: new Track(0), pitch: new Track(0), roll: new Track(0) },
    look: () => V(0, 1.6, 5), lookW: new Track(0.85),
    butt: 'l', lines: { l: new ArmLine(), r: new ArmLine() }, grips: [], strokes: [], fast: [], air: [],
  };
}
/** A relaxed arm hanging (palm in), as a free-hand key in the chest frame. */
export const hangKey = (s: 'l' | 'r', fwd = 0.06): HandKey => ({ kind: 'hand', frame: 'chest', p: V((s === 'l' ? 1 : -1) * 0.23, -0.6, fwd), fingers: V(0, -1, 0.1), palm: V(s === 'l' ? -1 : 1, 0, 0) });
export const imp = (frame: KeyFrame, p: Vector3, d: Vector3, n: Vector3, roll = 60, label?: string, dWorld = false): ImpKey => ({ kind: 'imp', frame, p, d: d.clone().normalize(), n: n.clone().normalize(), roll, ...(label ? { label } : {}), ...(dWorld ? { dWorld } : {}) });
export const hand = (frame: KeyFrame, p: Vector3, fingers: Vector3, palm: Vector3, label?: string): HandKey => ({ kind: 'hand', frame, p, fingers: fingers.clone().normalize(), palm: palm.clone().normalize(), ...(label ? { label } : {}) });
/** A ball path: [t, x, y, z] samples (ms, m) every frame plus the given exact times. */
export function pathOf(t0: number, t1: number, at: (t: number) => Vector3, exact: number[] = []): [number, number, number, number][] {
  const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
  const ts = new Set<number>();
  for (let t = t0; t <= t1 + 1e-6; t += FRAME_MS) ts.add(Math.round(t));
  for (const x of exact) if (x >= t0 && x <= t1) ts.add(Math.round(x));
  return [...ts].sort((a, b) => a - b).map((t) => { const p = at(t); return [t, r3(p.x), r3(p.y), r3(p.z)] as [number, number, number, number]; });
}

// ---------- baseball ----------
function batProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  const B = SWING.bat;
  const k = spec.side === 'r' ? 1 : -1, M = mx(k);
  const d = spec.side, nd = otherSide(d);
  const waggle = lerp(B.waggle[0], B.waggle[1], R());
  // the pitch arrives at contact: the load starts so; then the finish, the relax
  const L = B.setup + waggle + B.load;
  const contactT = L + B.contact;
  const finishT = L + B.hands[1];
  const hold = lerp(B.finishHold[0], B.finishHold[1], R());
  const total = finishT + hold + B.relax + 200;
  const P = newProg(restF, total);
  P.object = 'bat';
  P.butt = nd;
  P.yaw0 = k * 35;
  // the stance: side-on, the front (non-dominant) foot toward the pitcher (+X for a right-hander), the feet ~0.62 m apart
  const front = P.feet[nd], rear = P.feet[d];
  front.step(80, 480, k * 0.31, 0.0, k * 6, 0.05);
  rear.step(380, 780, -k * 0.31, -0.02, -k * 4, 0.05);
  // the stride: the front foot lifts and lands 13 cm toward the pitcher, opened ~35 deg, just before the launch
  front.step(L - 380, L - 50, k * (0.31 + B.stride), 0.04, k * 36, 0.045);
  // the rear foot: the heel up and the foot turned on its ball as the hips open
  rear.heel.to(L + 50, L + 250, 38, 'mj');
  rear.pivot.to(L + 90, L + 330, k * 72, 'mj');
  // (relaxing: the rear foot steps in under the body, flat)
  {
    const r0 = finishT + hold + 80, r1 = r0 + 420;
    rear.step(r0, r1, -k * 0.24, 0.02, k * 40, 0.04);
    rear.heel.to(r0, r1, 0);
    rear.pivot.to(r0, r1, 0);
  }
  const pv = P.pelvis, tr = P.trunk;
  // setup: into the stance (knees bent, a hip hinge), the pelvis and chest closed a little
  pv.drop.to(150, B.setup, 0.07).to(L - 380, L - 120, 0.085).to(L, L + 250, 0.055, 'mj').to(finishT + hold, finishT + hold + B.relax, 0.03);
  pv.pitch.to(150, B.setup, 10).to(L, L + 300, 4, 'mj');
  pv.dx.to(150, B.setup, -k * 0.01).to(L - 380, L - 80, -k * 0.045).to(L, L + 300, k * 0.075, 'mj').to(finishT + hold, finishT + hold + B.relax, k * 0.02);
  pv.dz.to(150, B.setup, -0.02);
  pv.yaw.to(150, B.setup, -k * 4).to(L - 380, L - 40, -k * 12).to(L + B.pelvis[0], L + B.pelvis[1], k * 80, 'mj').to(finishT + hold, finishT + hold + B.relax, k * 62);
  tr.yaw.to(150, B.setup, -k * 10).to(L - 380, L - 10, -k * 26).to(L + B.chest[0], L + B.chest[1], k * 114, 'mj').to(finishT + hold, finishT + hold + B.relax, k * 80);
  tr.pitch.to(150, B.setup, 12).to(L + 100, L + 360, 4, 'mj');
  // the side bend: the rear shoulder dips through contact (the trunk tilts away from the pitcher)
  tr.roll.to(L + 40, L + 220, k * 16, 'mj').to(L + 300, finishT + 200, k * 4).to(finishT + hold, finishT + hold + B.relax, 0);
  const pitcher = V(k * 17.5, 1.6, 0.5);
  let ballAt: ((t: number) => Vector3) | undefined;
  P.look = (t) => (ballAt && t > contactT + 60 && spec.homer ? ballAt(t) : t > contactT + 160 && !spec.ball ? V(k * 14, 2.4, 2.5) : pitcher);
  P.lookW.to(0, 600, 0.95);
  // the bat: the butt (non-dominant) hand's grip, the bat along d (knob -> barrel), the butt palm about n
  const L0 = P.lines[nd];
  const stance = imp('chest', M(V(-0.13, 0.0, 0.24)), M(V(-0.3, 0.88, -0.36)), M(V(-0.85, 0, -0.5)), 90, 'stance');
  const stanceB = imp('chest', M(V(-0.12, 0.03, 0.25)), M(V(-0.22, 0.9, -0.38)), M(V(-0.85, 0, -0.5)), 60, 'waggle');
  const load = imp('chest', M(V(-0.17, 0.04, 0.17)), M(V(-0.32, 0.84, -0.45)), M(V(-0.85, 0, -0.5)), 60, 'load');
  const slot = imp('chest', M(V(-0.2, -0.15, 0.18)), M(V(-0.75, 0.32, -0.58)), M(V(-0.5, -0.3, 0.8)), 60, 'slot');
  const contact = imp('stance', M(V(0.38, 1.0, 0.12)), M(V(0.06, -0.1, 1)), M(V(-0.45, -0.88, 0)), 50, 'contact');
  contact.cone = 14;
  contact.through = true;
  const ext = imp('stance', M(V(0.55, 1.04, 0.24)), M(V(0.72, 0.05, 0.69)), M(V(-0.3, -0.7, 0.6)), 50, 'extension');
  // the follow-through wraps the bat on round (its heading keeps turning the same way) up over the front shoulder
  const wrap1 = imp('chest', M(V(0.12, -0.15, 0.4)), M(V(0.6, 0.45, 0.65)), M(V(-0.2, -0.8, 0.5)), 70, 'wrap');
  const wrap2 = imp('chest', M(V(0.2, 0.08, 0.25)), M(V(0.65, 0.4, -0.65)), M(V(0.2, -0.9, 0.3)), 80, 'wrap high');
  const finish = imp('chest', M(V(0.2, 0.12, 0.16)), M(V(-0.45, -0.2, -0.87)), M(V(0.3, -0.9, 0.2)), 90, 'finish');
  const down = imp('chest', M(V(0.02, -0.42, 0.32)), M(V(0.15, -0.85, 0.5)), M(V(-0.95, 0, 0.2)), 90, 'relax');
  down.cone = 45;
  L0.start(hangKey(nd, 0.1)).hold(150);
  // (the hands come up onto the bat during the setup; the bat is in the butt hand from the start)
  L0.move(150, B.setup - 150, [stance], 'ss');
  // a waggle: the barrel circles a little over the rear shoulder
  L0.move(B.setup + 60, waggle * 0.45, [stanceB], 'ss').move(B.setup + 60 + waggle * 0.5, waggle * 0.45, [stance], 'ss');
  L0.move(L - B.load, B.load - 20, [load], 'ss');
  // the swing: one sweep through the slot, contact, extension to the finish
  L0.move(L + B.hands[0], B.hands[1] - B.hands[0], [slot, contact, wrap1, wrap2, finish], 'mj', [L + 124, contactT, L + 268, L + 350, finishT]);
  L0.move(finishT + hold, B.relax, [down], 'ss');
  // the other hand: from its hang onto the handle above the butt hand, on it to the end
  P.lines[d].start(hangKey(d, 0.1)).hold(150).move(150, B.setup - 300, [hangKey(d, 0.25)], 'ss');
  P.grips.push({ t0: B.setup - 150, t1: total + 1000, gap: SWING_HAND.bat.gap, fade: 280 });
  P.strokes.push({ kind: 'swing', t: contactT, t0: L, t1: finishT });
  P.fast.push([L - 20, finishT + 60]);
  if (spec.ball) {
    // the pitch: released ~0.48 s before contact from the mound, onto the bat's sweet spot at contact; then the hit
    P.extras = (fkAt) => {
      const F = implementFrame(fkAt(contactT), nd, 'bat');
      const C = F.grip.clone().addScaledVector(F.d, SWING_HAND.bat.sweet);
      const r = 0.037;
      const A = V(k * B.pitchFrom[0], B.pitchFrom[1], B.pitchFrom[2]);
      const T = B.pitchMs / 1000;
      const v0 = C.clone().sub(A).divideScalar(T).add(V(0, 0.5 * G * T, 0));
      const up = (spec.homer ? B.exit.up : 14) * DEG, side = B.exit.side * DEG;
      const vOut = V(k * Math.cos(up) * Math.cos(side), Math.sin(up), Math.cos(up) * Math.sin(side)).multiplyScalar(spec.homer ? B.exit.v : 33);
      const t0 = contactT - B.pitchMs;
      const at = (t: number): Vector3 => {
        if (t <= contactT) { const u = Math.max(0, t - t0) / 1000; return A.clone().addScaledVector(v0, u).add(V(0, -0.5 * G * u * u, 0)); }
        return flight(C, vOut, (t - contactT) / 1000, r, 0.5).p;
      };
      ballAt = at;
      return [{ object: 'ball', kind: 'ball', side: nd, t0: Math.round(t0), t1: -1, ball: { type: 'baseball', r, path: pathOf(Math.round(t0), total + 1500, at, [contactT]) } }];
    };
  }
  return P;
}

// ---------- golf ----------
function golfProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  const Gf = SWING.golf;
  const k = spec.side === 'r' ? 1 : -1, M = mx(k);
  const d = spec.side, nd = otherSide(d);
  const waggle = lerp(Gf.waggle[0], Gf.waggle[1], R());
  const B0 = Gf.setup + waggle;
  const top = B0 + Gf.back, D0 = top + Gf.pause;
  const impactT = D0 + 270;
  const finishT = D0 + Gf.hands[1];
  const hold = lerp(Gf.finishHold[0], Gf.finishHold[1], R());
  const total = finishT + hold + Gf.relax + 200;
  const P = newProg(restF, total);
  P.object = 'club';
  P.butt = nd;
  P.yaw0 = k * 18;
  // address: the feet shoulder-width, square to the target line (+X for a right-hander), the front foot flared
  P.feet[nd].step(80, 460, k * 0.2, 0, k * 10, 0.04);
  P.feet[d].step(360, 740, -k * 0.2, 0, -k * 3, 0.04);
  // the finish: up on the rear toe, the rear foot turned toward the target
  P.feet[d].heel.to(impactT - 20, finishT, 62, 'mj');
  P.feet[d].pivot.to(impactT, finishT + 80, k * 48, 'mj');
  {
    // (relaxing: the rear foot steps in, flat)
    const r0 = finishT + hold + 60, r1 = r0 + 420;
    P.feet[d].step(r0, r1, -k * 0.02, 0.14, k * 40, 0.04);
    P.feet[d].heel.to(r0, r1, 0);
    P.feet[d].pivot.to(r0, r1, 0);
  }
  const pv = P.pelvis, tr = P.trunk;
  pv.pitch.to(150, Gf.setup, 30).to(impactT + 60, finishT + 100, 6, 'mj').to(finishT + hold, finishT + hold + Gf.relax, 3);
  pv.drop.to(150, Gf.setup, 0.06).to(impactT, finishT, 0.05, 'mj');
  pv.dz.to(150, Gf.setup, -0.07).to(impactT, finishT, -0.01, 'mj');
  pv.dx.to(B0, top, -k * 0.035).to(D0, D0 + 260, k * 0.04, 'mj').to(finishT - 100, finishT + 100, k * 0.05);
  // the backswing: the shoulders turn ~90 deg, the hips ~45; the downswing starts with the hips
  // (the hips stop where the legs' hip rotation runs out against the planted lead foot: ~40 deg past its flare)
  pv.yaw.to(B0, top + 40, -k * 30).to(D0 + Gf.pelvis[0], D0 + Gf.pelvis[1], k * 50, 'mj').to(finishT + hold, finishT + hold + Gf.relax, k * 46);
  tr.yaw.to(B0 + 40, top, -k * 76).to(D0 + Gf.chest[0], D0 + Gf.chest[1], k * 95, 'mj').to(finishT + hold, finishT + hold + Gf.relax, k * 85);
  tr.pitch.to(150, Gf.setup, 10).to(impactT + 60, finishT + 100, -6, 'mj').to(finishT + hold, finishT + hold + Gf.relax, 0);
  tr.roll.to(B0, top, -k * 6).to(D0, impactT, k * 14, 'mj').to(impactT + 60, finishT + 150, k * 8).to(finishT + hold, finishT + hold + Gf.relax, 0);
  // the ball: on the floor ahead of the stance's middle, a little toward the front foot
  const ballP = V(k * 0.04, 0.0213, 0.72);
  let ballAt: ((t: number) => Vector3) | undefined;
  P.look = (t) => (t < impactT + 140 || !ballAt ? ballP.clone() : ballAt(t));
  P.lookW.to(0, Gf.setup, 0.9).to(impactT + 120, impactT + 500, 0.75);
  // the club: the lead (butt) hand's grip, the shaft from it to the head
  const Lc = SWING_HAND.club.head;
  const addressP = M(V(0.05, 0.79, 0.32));
  const toBall = ballP.clone().sub(addressP);
  const dAddr = toBall.clone().normalize();
  const addr = imp('stance', addressP, dAddr, M(V(-1, 0, 0)), 40, 'address');
  const addrB = imp('stance', addressP.clone().add(M(V(-0.02, 0.01, 0))), dAddr.clone().add(M(V(-0.08, 0.04, 0))).normalize(), M(V(-1, 0, 0)), 40, 'waggle');
  const take = imp('stance', M(V(-0.3, 0.84, 0.3)), M(V(-0.95, 0.12, 0.1)), M(V(-0.1, 0.1, -1)), 60, 'takeaway');
  const topK = imp('chest', M(V(-0.12, 0.2, 0.22)), M(V(0.3, -0.1, -0.95)), M(V(-0.7, 0.6, 0.2)), 90, 'top');
  const down = imp('stance', M(V(-0.24, 0.86, 0.3)), M(V(-0.75, 0.62, 0.15)), M(V(-0.2, 0.15, -1)), 60, 'downswing');
  const impactP = M(V(0.08, 0.79, 0.33));
  const impactK = imp('stance', impactP, ballP.clone().add(V(0, Lc * 0, 0)).sub(impactP).normalize(), M(V(-1, 0, 0)), 30, 'impact');
  impactK.through = true;
  const release = imp('stance', M(V(0.42, 0.88, 0.3)), M(V(0.85, 0.45, 0.2)), M(V(0.2, -0.3, -1)), 60, 'release');
  const finish = imp('chest', M(V(0.15, 0.16, 0.07)), M(V(-0.3, -0.35, -0.88)), M(V(0.5, -0.5, 0.6)), 90, 'finish');
  const unwind = imp('chest', M(V(0.12, -0.12, 0.38)), M(V(0.1, 0.6, -0.8)), M(V(-0.95, 0, 0.2)), 90, 'unwind');
  const relax = imp('chest', M(V(0.03, -0.38, 0.32)), M(V(0.1, -0.85, 0.5)), M(V(-0.95, 0, 0.2)), 90, 'relax');
  const L0 = P.lines[nd];
  L0.start(hangKey(nd, 0.1)).hold(150).move(150, Gf.setup - 150, [addr], 'ss');
  L0.move(Gf.setup + 60, waggle * 0.45, [addrB], 'ss').move(Gf.setup + 60 + waggle * 0.5, waggle * 0.45, [addr], 'ss');
  L0.move(B0, Gf.back, [take, topK], 'ss', [0.45, 0.55]);
  L0.move(D0 + Gf.hands[0], Gf.hands[1] - Gf.hands[0], [down, impactK, release, finish], 'mj', [D0 + 200, impactT, D0 + 340, finishT]);
  L0.move(finishT + hold, Gf.relax, [unwind, relax], 'ss', [0.45, 0.55]);
  P.lines[d].start(hangKey(d, 0.1)).hold(150).move(150, Gf.setup - 300, [hangKey(d, 0.12)], 'ss');
  P.grips.push({ t0: Gf.setup - 200, t1: total + 1000, gap: SWING_HAND.club.gap, fade: 300 });
  P.strokes.push({ kind: 'golf', t: impactT, t0: D0, t1: finishT });
  P.fast.push([D0 - 20, finishT + 60]);
  P.extras = (fkAt) => {
    const r = 0.0213;
    // the ball where the club's head bottoms out at impact; launched toward the target
    const F = implementFrame(fkAt(impactT), nd, 'club');
    const C = V(F.head.x, r, F.head.z);
    const up = Gf.launch.up * DEG;
    const v = V(k * Math.cos(up), Math.sin(up), 0.02).multiplyScalar(Gf.launch.v);
    const at = (t: number) => (t <= impactT ? C.clone() : flight(C, v, (t - impactT) / 1000, r, 0.4).p);
    ballAt = at;
    return [{ object: 'ball', kind: 'ball', side: nd, t0: 0, t1: -1, ball: { type: 'golf', r, path: pathOf(0, total + 1500, at, [impactT]) } }];
  };
  void spec.ball;
  return P;
}

// ---------- tennis: ready, forehand, backhand, a rally ----------
function tennisProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  const Tn = SWING.tennis;
  const k = spec.side === 'r' ? 1 : -1, M = mx(k);
  const d = spec.side, nd = otherSide(d);
  const strokes: ('fh' | 'bh')[] = spec.kind === 'forehand' ? ['fh', 'fh'] : spec.kind === 'backhand' ? ['bh', 'bh'] : ['fh', 'bh'];
  const twoBH = !spec.oneHand;
  // the timeline: setup into the ready position, then per stroke: a split step, the unit turn, the swing, the recovery
  const swingMs = strokes.map(() => lerp(Tn.swing[0], Tn.swing[1], R()));
  let t = Tn.setup;
  const plan: { kind: 'fh' | 'bh'; split: number; turn: number; L: number; contact: number; finish: number; back: number }[] = [];
  for (let i = 0; i < strokes.length; i++) {
    const split = t + Tn.readyHold;
    const turn = split + Tn.split.ms;
    const L = turn + Tn.turn;
    const contact = L + swingMs[i] * 0.42;
    const finish = L + swingMs[i];
    const back = finish + 240;
    plan.push({ kind: strokes[i], split, turn, L, contact, finish, back });
    t = back + Tn.recover;
  }
  const total = t + 450;
  const P = newProg(restF, total);
  P.object = 'racket';
  P.butt = d;
  P.yaw0 = 0;
  const F = P.feet;
  // ready: the feet wide, the knees bent, the racket in front with the other hand on its throat
  F.l.step(60, 420, 0.3, 0.02, 8, 0.04);
  F.r.step(260, 620, -0.3, 0.02, -8, 0.04);
  const pv = P.pelvis, tr = P.trunk;
  pv.drop.to(100, Tn.setup, 0.1);
  pv.pitch.to(100, Tn.setup, 14);
  tr.pitch.to(100, Tn.setup, 10);
  const ready = imp('chest', M(V(-0.1, -0.34, 0.3)), M(V(0.4, 0.35, 0.85)), M(V(-0.9, 0.1, 0.4)), 50, 'ready');
  const Lr = P.lines[d];
  Lr.start(hangKey(d, 0.1)).hold(100).move(100, Tn.setup - 100, [ready], 'ss');
  const Lf = P.lines[nd];
  Lf.start(hangKey(nd, 0.1)).hold(100).move(100, Tn.setup - 100, [hangKey(nd, 0.12)], 'ss');
  const throat = SWING_HAND.racket.throat;
  const offs: [number, number][] = [], slides: [number, number, number][] = [];
  const balls: { contact: number; strings: () => Vector3; dir: number }[] = [];
  let lookT: { t: number; p: () => Vector3 }[] = [{ t: 0, p: () => V(0, 1.0, 8) }];
  for (const [i, s] of plan.entries()) {
    const fh = s.kind === 'fh';
    const sg = fh ? 1 : -1;
    // the split step: a small hop as the opponent hits, landing a little wider
    P.air.push([s.split + 40, s.split + Tn.split.ms - 60]);
    pv.drop.to(s.split, s.split + 60, 0.07).to(s.split + 80, s.split + Tn.split.ms - 80, 0.03).to(s.split + Tn.split.ms - 60, s.split + Tn.split.ms + 60, 0.12);
    for (const side of ['l', 'r'] as const) {
      const sp = F[side].lastSpot;
      F[side].step(s.split + 30, s.split + Tn.split.ms - 40, sp.x * 1.06, sp.z, sp.yaw, Tn.split.h);
    }
    // the unit turn: the shoulders turn side-on, the outside foot steps back and open (forehand: the racket side)
    const outside = fh ? d : nd, inside = fh ? nd : d;
    const so = F[outside].lastSpot, si = F[inside].lastSpot;
    F[outside].step(s.turn + 20, s.turn + 320, so.x - k * sg * 0.06, so.z - 0.12, so.yaw - k * sg * 40, 0.045);
    // the front foot steps across toward the ball as the swing starts (a neutral stance)
    F[inside].step(s.L - 200, s.L + 40, si.x - k * sg * 0.06, si.z + 0.18, si.yaw - k * sg * 15, 0.045);
    pv.yaw.to(s.turn, s.turn + Tn.turn, -k * sg * 38).to(s.L, s.L + swingMs[i] * 0.55, k * sg * 22, 'mj').to(s.back, s.back + Tn.recover * 0.7, 0);
    tr.yaw.to(s.turn, s.turn + Tn.turn, -k * sg * 72).to(s.L + 20, s.L + 20 + swingMs[i] * 0.8, k * sg * (fh ? 46 : 30), 'mj').to(s.back, s.back + Tn.recover * 0.7, 0);
    pv.drop.to(s.turn + 100, s.L, 0.14).to(s.L, s.finish, 0.07, 'mj').to(s.back, s.back + Tn.recover * 0.6, 0.1);
    tr.roll.to(s.turn, s.L, k * sg * 4).to(s.L, s.contact, -k * sg * 2, 'mj').to(s.back, s.back + 400, 0);
    // the strokes' keys (a right-hander; the backhand mirrors the sides of the body)
    let back: ImpKey, drop: ImpKey, hit: ImpKey, ext: ImpKey, fin: ImpKey;
    if (fh) {
      back = imp('chest', M(V(-0.42, 0.02, -0.02)), M(V(-0.1, 0.75, -0.65)), M(V(0.2, 0.55, 0.8)), 60, 'fh back');
      drop = imp('stance', M(V(-0.5, 0.82, -0.18)), M(V(-0.35, -0.55, -0.76)), M(V(0.6, -0.5, 0.6)), 60, 'fh drop');
      hit = imp('stance', M(V(-0.32, 0.95, 0.38)), M(V(-0.93, 0.08, 0.36)), M(V(0.36, 0, 0.93)), 25, 'fh contact');
      hit.cone = 16;
      hit.through = true;
      ext = imp('stance', M(V(-0.02, 1.15, 0.62)), M(V(-0.55, 0.45, 0.7)), M(V(0.6, 0.3, 0.7)), 50, 'fh extension');
      fin = imp('chest', M(V(0.22, 0.12, 0.14)), M(V(-0.2, 0.35, -0.92)), M(V(0.9, 0.2, 0.3)), 80, 'fh finish');
    } else {
      back = imp('chest', M(V(0.2, -0.2, 0.25)), M(V(0.3, 0.55, -0.78)), M(V(-0.1, 0.8, 0.6)), 60, 'bh back');
      drop = imp('stance', M(V(0.22, 0.85, 0.0)), M(V(0.4, -0.5, -0.76)), M(V(-0.3, -0.8, 0.5)), 60, 'bh drop');
      hit = imp('stance', M(V(0.18, 0.95, 0.5)), M(V(0.85, 0.05, 0.5)), M(V(-0.5, 0, -0.85)), 25, 'bh contact');
      hit.cone = 16;
      hit.through = true;
      ext = imp('stance', M(V(0.05, 1.18, 0.62)), M(V(0.5, 0.5, 0.7)), M(V(-0.6, 0.3, -0.7)), 50, 'bh extension');
      // (two hands: wrapped over the back shoulder; one hand: the arm out high to the side, the racket up)
      fin = twoBH ? imp('chest', M(V(-0.14, 0.1, 0.28)), M(V(0.25, 0.35, -0.9)), M(V(-0.9, 0.2, 0.3)), 80, 'bh finish') : imp('chest', M(V(-0.48, 0.14, 0.16)), M(V(-0.15, 0.85, -0.5)), M(V(-0.9, 0.1, 0.4)), 80, 'bh finish');
    }
    Lr.move(s.turn, Tn.turn - 120, [back], 'ss');
    Lr.move(s.L - 120, 140, [drop], 'ss');
    Lr.move(s.L + 20, swingMs[i] - 20, [hit, ext, fin], 'mj', [s.contact, s.contact + swingMs[i] * 0.14, s.finish]);
    Lr.move(s.back, Tn.recover * 0.75, [ready], 'ss');
    // the free hand: on the throat through the turn (it takes the racket back), then out toward the ball (forehand) /
    // on the grip (a two-handed backhand); back on the throat in the ready position
    if (fh || !twoBH) {
      const outK = fh ? hand('chest', M(V(0.08, -0.08, 0.5)), M(V(0.2, 0.1, 1)), M(V(0, -1, 0))) : hand('chest', M(V(0.15, -0.2, 0.32)), M(V(0, -0.2, 1)), M(V(-1, 0, 0)));
      const inK = fh ? hand('chest', M(V(0.26, -0.12, 0.16)), M(V(0.3, 0.2, 0.9)), M(V(-0.3, -0.9, 0))) : hand('chest', M(V(0.35, -0.25, -0.1)), M(V(0.2, -0.3, -0.9)), M(V(-1, 0, 0)));
      Lf.move(s.turn + 160, Tn.turn - 220, [outK], 'ss');
      Lf.move(s.L + 40, swingMs[i] * 0.8, [inK], 'ss');
      Lf.move(s.back, Tn.recover * 0.7, [hangKey(nd, 0.12)], 'ss');
      offs.push([s.turn + 60, s.back + Tn.recover * 0.6]);
    } else {
      // both hands through the stroke, the other hand above the dominant one on the grip
      // (on the throat in the ready position, sliding down to the grip during the turn)
      // (on the throat in the ready position, down to the grip during the turn, back up as it recovers)
      slides.push([s.turn + 40, s.turn + 300, SWING_HAND.racket.gap], [s.back + 60, s.back + Tn.recover * 0.6, throat]);
    }
    P.strokes.push({ kind: fh ? 'forehand' : 'backhand', t: s.contact, t0: s.L, t1: s.finish });
    P.fast.push([s.L - 140, s.finish + 40]);
    // the back foot comes up on its ball and turns as the hips come through
    F[outside].heel.to(s.L, s.finish, 28, 'mj').to(s.back + 300, s.back + 600, 0);
    F[outside].pivot.to(s.L, s.finish, k * sg * 35, 'mj').to(s.back + 300, s.back + 600, 0);
    // the recovery: back to the ready stance, the front foot first
    F[inside].step(s.back + 60, s.back + 360, inside === 'l' ? 0.3 : -0.3, 0.02, inside === 'l' ? 8 : -8, 0.045);
    F[outside].step(s.back + 300, s.back + 600, outside === 'l' ? 0.3 : -0.3, 0.02, outside === 'l' ? 8 : -8, 0.045);
    balls.push({ contact: s.contact, strings: () => V(0, 0, 0), dir: sg });
    lookT.push({ t: s.split - 300, p: () => V(0, 1.0, 7) });
    lookT.push({ t: s.contact - 330, p: () => V(-k * sg * 0.85, 0.95, 0.75) });
    lookT.push({ t: s.contact + 140, p: () => V(0, 1.2, 9) });
  }
  // the ready position's throat grip after the last recovery
  {
    let a = Tn.setup - 220;
    for (const [x, y] of [...offs, [total + 1000, total + 1000] as [number, number]]) {
      P.grips.push({ t0: a, t1: x, gap: throat, fade: 220, slide: slides.filter(([u]) => u >= a && u < x) });
      a = y;
    }
  }
  lookT = lookT.sort((a, b) => a.t - b.t);
  let ballTrack: ((t: number) => Vector3 | undefined) | undefined;
  P.look = (tt) => {
    const b = ballTrack?.(tt);
    if (b) return b;
    let a = lookT[0];
    for (const x of lookT) if (x.t <= tt) a = x;
    return a.p();
  };
  P.lookW.to(0, Tn.setup, 0.9);
  P.extras = (fkAt) => {
    const r = 0.033;
    const segs: { t0: number; t1: number; contact: number; at: (t: number) => Vector3 }[] = [];
    for (const b of balls) {
      const Fr = implementFrame(fkAt(b.contact), d, 'racket');
      const C = Fr.grip.clone().addScaledVector(Fr.d, SWING_HAND.racket.sweet);
      // incoming: from the far side, one bounce ~3 m in front, to the strings at contact
      const A = V(-k * b.dir * 1.2, 1.1, 12);
      const T = Tn.inMs / 1000;
      const vIn = bounceTo(A, C, T, r, 0.75);
      const up = Tn.out.up * DEG;
      const vOut = V(k * b.dir * 0.12, Math.sin(up), Math.cos(up)).normalize().multiplyScalar(Tn.out.v);
      const t0 = b.contact - Tn.inMs, t1 = b.contact + 700;
      segs.push({ t0, t1, contact: b.contact, at: (t) => (t <= b.contact ? flight(A, vIn, (t - t0) / 1000, r, 0.75).p : flight(C, vOut, (t - b.contact) / 1000, r, 0.75).p) });
    }
    ballTrack = (t) => { const s = segs.find((x) => t >= x.t0 + 250 && t <= x.contact + 60); return s ? s.at(t) : undefined; };
    return segs.map((s) => ({ object: 'ball', kind: 'ball', side: d, t0: Math.round(s.t0), t1: Math.round(s.t1), ball: { type: 'tennis', r, path: pathOf(Math.round(s.t0), Math.round(s.t1), s.at) } }));
  };
  return P;
}

// ---------- tennis serve ----------
function serveProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  const S = SWING.tennis.serve;
  const k = spec.side === 'r' ? 1 : -1, M = mx(k);
  const d = spec.side, nd = otherSide(d);
  const T0 = 600 + S.prep + Math.round(R() * 120);
  const trophy = T0 + S.rise, dropT = trophy + S.drop, contact = dropT + S.up, follow = contact + S.follow;
  const release = T0 + Math.round(S.rise * 0.72);
  const total = follow + 1500;
  const P = newProg(restF, total);
  P.object = 'racket';
  P.butt = d;
  P.yaw0 = k * 22;
  const F = P.feet;
  // the stance: side-on to the target (+X for a right-hander), the front foot angled toward it, the back foot along the baseline
  F[nd].step(60, 420, k * 0.14, 0.04, k * 26, 0.04);
  F[d].step(300, 680, -k * 0.28, -0.1, k * 8, 0.04);
  // up on the toes into the hit, the back foot swinging through to land in front after it
  F[nd].heel.to(dropT - 60, contact, 26, 'mj').to(contact + 200, follow, 16).to(follow + 500, follow + 1000, 0);
  // (the front foot turns on its ball as the hips come round, and settles once the back foot has landed)
  F[nd].pivot.to(contact, follow, k * 28, 'mj').to(follow + 500, follow + 1000, 0);
  F[d].heel.to(dropT - 60, contact, 30, 'mj');
  F[d].step(contact + 40, contact + 420, k * 0.32, 0.18, k * 30, 0.08);
  F[d].heel.to(contact + 300, contact + 440, 0);
  P.air.push([contact + 40, contact + 420]);
  const pv = P.pelvis, tr = P.trunk;
  pv.drop.to(100, 600, 0.04).to(T0 + 150, trophy, 0.15).to(trophy + 40, contact, -0.035, 'mj').to(contact + 200, follow + 200, 0.06);
  // (forward over the front foot into the hit; back over the new base once the back foot has come through)
  pv.dx.to(T0, trophy, -k * 0.03).to(trophy, contact + 100, k * 0.09, 'mj').to(contact + 150, contact + 450, k * 0.04).to(follow + 300, follow + 900, 0);
  pv.pitch.to(T0, trophy, -4).to(trophy, contact, 6, 'mj').to(contact, follow, 16);
  pv.yaw.to(100, 600, -k * 10).to(T0, trophy, -k * 18).to(trophy + 40, contact + 60, k * 38, 'mj').to(contact + 60, follow, k * 66).to(follow + 400, follow + 1100, k * 40);
  tr.yaw.to(100, 600, -k * 15).to(T0, trophy, -k * 46).to(trophy + 60, contact + 40, k * 40, 'mj').to(contact + 40, follow, k * 100).to(follow + 400, follow + 1100, k * 55);
  tr.pitch.to(T0, trophy, -12).to(trophy + 40, contact, 4, 'mj').to(contact, follow, 26).to(follow + 400, follow + 1100, 8);
  tr.roll.to(T0, trophy, k * 16).to(trophy + 40, contact, -k * 18, 'mj').to(contact, follow, 0);
  const Lr = P.lines[d], Lf = P.lines[nd];
  const ready = imp('chest', M(V(-0.1, -0.4, 0.26)), M(V(0.72, 0.25, 0.64)), M(V(-0.6, 0.1, 0.8)), 60, 'ready');
  const down = imp('chest', M(V(-0.3, -0.56, -0.1)), M(V(0.05, -0.55, -0.83)), M(V(-0.9, 0.2, 0.3)), 60, 'down');
  const upB = imp('chest', M(V(-0.48, -0.12, -0.1)), M(V(-0.3, -0.5, -0.8)), M(V(0.8, 0, -0.3)), 60, 'swing up');
  const troph = imp('chest', M(V(-0.32, 0.2, -0.04)), M(V(0.15, 0.94, -0.3)), M(V(0.6, 0, 0.8)), 70, 'trophy');
  const dropK = imp('chest', M(V(-0.25, 0.2, -0.14)), M(V(0.12, -0.95, -0.25)), M(V(0.5, 0.2, 0.85)), 70, 'racket drop');
  // (the racket straight up at contact, whatever the trunk's arch: its axis in the world)
  const hit = imp('chest', M(V(-0.12, 0.58, 0.1)), M(V(0.12, 0.97, 0.2)), M(V(0.85, -0.2, 0.5)), 40, 'contact', true);
  hit.through = true;
  const pron = imp('chest', M(V(0.06, 0.2, 0.46)), M(V(0.5, -0.5, 0.7)), M(V(-0.4, -0.8, 0.4)), 60, 'pronation');
  const fol = imp('chest', M(V(0.16, -0.4, 0.28)), M(V(-0.3, -0.6, -0.75)), M(V(-0.8, 0.4, 0.4)), 80, 'follow-through');
  Lr.start(hangKey(d, 0.1)).hold(100).move(100, 500, [ready], 'ss');
  Lr.move(T0, S.rise * 0.42, [down], 'ss').move(T0 + S.rise * 0.42, S.rise * 0.58, [upB, troph], 'ss', [0.45, 0.55]);
  Lr.move(trophy + 20, S.drop + S.up + S.follow - 20, [dropK, hit, pron, fol], 'mj', [dropT, contact, contact + 70, follow]);
  Lr.move(follow + 450, 700, [ready], 'ss');
  // the toss arm: the ball held at the racket's throat, down with the racket, up straight (the release), held up at the
  // trophy, then pulled in to the chest as the racket swings up
  const ballHold = hand('chest', M(V(0.06, -0.38, 0.38)), M(V(0.2, 0.2, 1)), M(V(0, 1, 0)), 'ball');
  const lowK = hand('chest', M(V(0.2, -0.5, 0.3)), M(V(0.2, -0.6, 0.8)), M(V(0, 1, 0.3)), 'toss low');
  const upK = hand('chest', M(V(0.2, 0.55, 0.22)), M(V(0.1, 1, 0.2)), M(V(-0.2, 0.1, 1)), 'toss up');
  const tuck = hand('chest', M(V(0.04, -0.16, 0.3)), M(V(-0.5, 0.3, 0.8)), M(V(-0.6, -0.4, -0.7)), 'tuck');
  Lf.start(hangKey(nd, 0.1)).hold(100).move(100, 500, [ballHold], 'ss');
  Lf.move(T0 - 240, 220, [lowK], 'ss').move(T0, S.rise * 0.9, [upK], 'ss');
  Lf.move(dropT - 40, S.up + 260, [tuck], 'ss').move(follow + 300, 700, [hangKey(nd, 0.12)], 'ss');
  P.grips.push({ t0: 650, t1: T0 - 420, gap: SWING_HAND.racket.throat + 0.03, fade: 160 });
  P.grips.push({ t0: follow + 950, t1: total + 1000, gap: SWING_HAND.racket.throat, fade: 220 });
  P.strokes.push({ kind: 'serve', t: contact, t0: trophy, t1: follow });
  P.fast.push([trophy, follow + 40]);
  let ballAt: ((t: number) => Vector3) | undefined;
  P.look = (t, g) => (ballAt && t > release - 100 && t < contact + 80 ? ballAt(t) : t >= contact + 80 ? V(k * 12, 0.5, 0.5) : g ? V(k * 10, 1.2, 0) : V(k * 10, 1.2, 0));
  P.lookW.to(0, 600, 0.95);
  P.extras = (fkAt) => {
    const r = 0.033;
    const palmBall = (t: number) => { const g = fkAt(t); const o = handPoint(g, nd, [0, 0, 0]); const n = handPoint(g, nd, [1, 0, 0]).sub(o).normalize(); return handPoint(g, nd, PALM_PT).addScaledVector(n, r + 0.004); };
    const A = palmBall(release);
    const Fr = implementFrame(fkAt(contact), d, 'racket');
    const C = Fr.grip.clone().addScaledVector(Fr.d, SWING_HAND.racket.sweet);
    const T = (contact - release) / 1000;
    const v0 = C.clone().sub(A).divideScalar(T).add(V(0, 0.5 * G * T, 0));
    const dn = SWING.tennis.serveOut.down * DEG;
    const vOut = V(k * Math.cos(dn), -Math.sin(dn), 0.05).normalize().multiplyScalar(SWING.tennis.serveOut.v);
    const at = (t: number) => (t <= release ? palmBall(Math.max(600, t)) : t <= contact ? flight(A, v0, (t - release) / 1000, r, 0.75).p : flight(C, vOut, (t - contact) / 1000, r, 0.75).p);
    ballAt = at;
    return [{ object: 'ball', kind: 'ball', side: nd, t0: 600, t1: -1, ball: { type: 'tennis', r, path: pathOf(600, total + 1200, at, [release, contact]) } }];
  };
  return P;
}

// ---------- frisbee backhand ----------
function frisbeeProg(spec: SwingSpec, R: () => number, restF: FkResult): Prog {
  const Fz = SWING.frisbee;
  const k = spec.side === 'r' ? 1 : -1, M = mx(k);
  const d = spec.side, nd = otherSide(d);
  const W0 = Fz.setup + Fz.aim + Math.round(R() * 150);
  const W = W0 + Fz.windup;
  const thr = lerp(Fz.throw[0], Fz.throw[1], R());
  const end = W + thr;
  const total = end + Fz.followHold + Fz.watch + Fz.relax;
  const P = newProg(restF, total);
  P.object = 'frisbee';
  P.butt = d;
  P.yaw0 = 0;
  const F = P.feet;
  // side-on: the throwing shoulder toward the target (-X for a right-hander), the feet ~0.5 m apart
  F[nd].step(60, 420, k * 0.2, 0.02, k * 4, 0.04);
  F[d].step(260, 620, -k * 0.24, 0.0, -k * 10, 0.04);
  // the step toward the target with the throwing-side foot as the arm comes through
  F[d].step(W0 + 180, W + 60, -k * 0.5, 0.06, -k * 35, 0.06);
  F[nd].heel.to(W + 40, end, 24, 'mj');
  F[nd].pivot.to(W + 60, end + 60, -k * 30, 'mj');
  {
    // (relaxing: the back foot steps up beside the front one, flat)
    const r0 = end + Fz.followHold + Fz.watch - 260, r1 = r0 + 420;
    F[nd].step(r0, r1, -k * 0.16, 0.04, -k * 20, 0.04);
    F[nd].heel.to(r0, r1, 0);
    F[nd].pivot.to(r0, r1, 0);
  }
  const pv = P.pelvis, tr = P.trunk;
  pv.drop.to(100, Fz.setup, 0.05).to(W0, W, 0.1).to(W, end, 0.06, 'mj').to(end + Fz.followHold + Fz.watch, total - 100, 0.02);
  pv.dx.to(W0, W, k * 0.05).to(W, end + 80, -k * 0.16, 'mj').to(end + Fz.followHold + Fz.watch - 260, total - 100, 0);
  pv.pitch.to(100, Fz.setup, 6).to(W0, W, 14).to(W, end, 8, 'mj');
  // the trunk turned away (the chest toward the far side), then uncoiling hips first
  pv.yaw.to(W0, W - 60, k * 32).to(W - 60, W + thr * 0.7, -k * 40, 'mj').to(end + Fz.followHold + Fz.watch, total - 100, -k * 15);
  tr.yaw.to(W0, W - 10, k * 74).to(W - 10, end, -k * 52, 'mj').to(end + Fz.followHold + Fz.watch, total - 100, -k * 20);
  tr.pitch.to(100, Fz.setup, 6).to(W0, W, 16).to(W, end, 8, 'mj').to(end + Fz.followHold + Fz.watch, total - 100, 2);
  tr.roll.to(W0, W, -k * 6).to(W, end, k * 6, 'mj').to(end + Fz.followHold, total - 100, 0);
  // the disc: flat (its normal along the thumb, up) in the throwing hand, its centre out of the palm
  const up = V(0, 1, 0);
  const hold = imp('chest', M(V(-0.08, -0.42, 0.3)), up, M(V(0.4, 0, 0.9)), 40, 'hold', true);
  const curl = imp('chest', M(V(0.24, -0.36, 0.2)), up, M(V(0.75, 0, -0.65)), 50, 'curl', true);
  const pull = imp('chest', M(V(0.0, -0.26, 0.42)), up, M(V(0.95, 0, -0.3)), 40, 'pull', true);
  const rel = imp('stance', M(V(-0.32, 1.2, 0.4)), up, M(V(0.95, 0, 0.3)), 40, 'release');
  const fol = imp('stance', M(V(-0.74, 1.2, 0.08)), M(V(0, 0.7, -0.7)), M(V(0.6, -0.3, 0.7)), 60, 'follow-through');
  const relax = imp('chest', M(V(-0.24, -0.55, 0.1)), M(V(0, 1, 0)), M(V(0.7, 0, 0.7)), 60, 'relax');
  const L0 = P.lines[d];
  L0.start(hangKey(d, 0.1)).hold(100).move(100, Fz.setup - 100, [hold], 'ss');
  L0.move(W0, Fz.windup, [curl], 'ss');
  L0.move(W + 30, thr + 20, [pull, rel, fol], 'mj', [0.5, 0.45, 0.62]);
  L0.move(end + Fz.followHold + Fz.watch - 200, Fz.relax, [relax], 'ss');
  // the other arm: out for balance, swinging back the other way as the throw comes through
  const Lf = P.lines[nd];
  const bal = hand('chest', M(V(0.48, -0.2, 0.2)), M(V(1, -0.2, 0.3)), M(V(0, -1, 0)));
  const bal2 = hand('chest', M(V(0.42, -0.25, -0.22)), M(V(0.7, -0.3, -0.6)), M(V(0, -1, 0)));
  Lf.start(hangKey(nd, 0.1)).hold(W0).move(W0, Fz.windup, [bal], 'ss').move(W, thr + 80, [bal2], 'ss').move(end + Fz.followHold + Fz.watch - 200, Fz.relax, [hangKey(nd, 0.08)], 'ss');
  // the release: where the hand's sweep passes the release key
  const tl = L0.timeline();
  const relT = tl.find((x) => x.k === rel)!.t;
  P.strokes.push({ kind: 'frisbee', t: relT, t0: W, t1: end });
  P.fast.push([W - 20, end + 60]);
  let discAt: ((t: number) => Vector3) | undefined;
  const target = V(-k * 20, 1.2, 1);
  P.look = (t) => (discAt && t > relT + 40 ? discAt(t) : target);
  P.lookW.to(0, 400, 0.9);
  P.extras = (fkAt) => {
    const D = SWING_HAND.frisbee;
    const centre = (t: number) => handPoint(fkAt(t), d, D.c);
    const A = centre(relT);
    const v = centre(relT + 8).sub(centre(relT - 8)).divideScalar(0.016);
    const hv = V(v.x, 0, v.z);
    const dir = hv.lengthSq() > 1e-6 ? hv.normalize() : V(-k, 0, 0);
    const sp = Math.max(Fz.disc.v, v.length());
    const v0 = dir.clone().multiplyScalar(sp * Math.cos(4 * DEG)).add(V(0, sp * Math.sin(4 * DEG), 0));
    const at = (t: number): Vector3 => {
      if (t <= relT) return centre(t);
      // a flat glide: lift carries most of the weight while it is fast, drag slows it, then it lands and slides
      const T = (t - relT) / 1000;
      const sh = Math.max(0, sp * T - 0.5 * Fz.disc.drag * T * T);
      const vh = Math.max(0, sp - Fz.disc.drag * T);
      const lift = Fz.disc.glide * Math.min(1, (vh / sp) ** 2);
      const y = A.y + v0.y * T - 0.5 * G * (1 - lift) * T * T;
      const p = A.clone().addScaledVector(dir, Math.min(sh, sp * sp / (2 * Fz.disc.drag)));
      p.y = Math.max(0.016, y);
      return p;
    };
    discAt = at;
    return [{ object: 'frisbee', kind: 'disc', side: d, t0: 0, t1: Math.round(relT), ball: { type: 'frisbee', r: D.r, path: pathOf(Math.round(relT), total + 1500, at, [relT]) } }];
  };
  void spec;
  return P;
}
