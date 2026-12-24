// Fencing, bowling and climbing a rope (docs/fencebowl.md): "fence with a sword" / "sword fight" / "fencing", "go
// bowling" / "bowl a strike" and "climb a rope" are staged for the whole clip, solved per frame.
//
// Why (audit 1223g, out/fencebowl/before seeds 6001-6006): the beats' picks could not act these out. "fence with a
// sword" got point_forward / swing_back arms on stand_wide / lunge_right legs (a good lunge on one seed, but no sword
// and the back arm swung down behind: it read as a punch). "go bowling" got twist_left then a lunge_right with
// reach_forward / swing_back arms (the end lunge right, but no approach, the arm at shoulder height, no ball). "climb a
// rope" got raise_overhead then a crouch: one arm up, never off the floor, no rope.
//
// The body is solved per frame on door.ts's standing model (solveDoorFrame: fall.solveBody with the feet planted,
// stepping, sliding or lifted onto a rope; both legs re-solved onto their plants), the head aimed first
// (handlook.aimHead), then the hands through table.ts's grip solve (solveGoal / bestGrip on per-hold goals, or a
// per-frame goal):
//   - fence: a foil in the sword hand (props.ts FENCE_HAND: a French grip, the blade on from the forearm). En garde:
//     side-on (the pelvis open 45 deg, the chest 67 deg), the front foot pointing down the line, the back foot at 75 deg
//     to it, the knees bent, the sword arm forward with the elbow a little bent and the blade at the opponent's chest,
//     the back arm up with the hand behind the head. Then advance, advance (the front foot first, the back foot after:
//     the feet never cross), a lunge (the sword arm extends first, the front foot kicks out heel first to a long
//     stance, the back leg straightens, the back arm flings down along the back leg), the recovery to en garde, a
//     retreat (the back foot first), a parry (a small wrist / forearm deflection of the blade to the inside, 150 ms)
//     and a riposte (the arm straight with a short lunge), en garde again, then the sword lowered;
//   - bowl: a bowling ball with finger holes (props.ts ball 'bowling', r 10.8 cm) held at the chest in both hands; a
//     4-step approach (the ball-side foot first): the pushaway on step 1 (the ball out and down, the free hand off it),
//     the pendulum from the shoulder (the arm straight: down past the leg on step 2, up behind to the backswing's top at
//     about shoulder height on step 3, down again on step 4), the slide on step 4 (the slide foot slides 0.4 m, the
//     knee bends deep, the trunk leans in, the back leg sweeps behind and across with its toe on the floor, the free arm
//     out to the side), the release low past the slide foot's ankle, the follow-through up to the head; the ball rolls
//     down a lane (ball.ts flight: the drop, the roll) into ten pins that scatter on the strike; back up, a fist pump;
//   - rope: a rope hanging from above the frame (props.ts ROPE_PROPS), the hands up onto it, a hop with the arms
//     pulling, the legs into a J-hook (the rope down the inside of the hook leg's shin and under its foot, the other
//     foot on top pinching it), then 4 cycles: the legs stand up on the lock (the body up 0.37-0.41 m) while the lower
//     hand reaches over the top one (hand over hand, one rise above it: the hands keep their place on the body), the
//     knees drawn up with the hands holding (the feet slide up the rope), the lock again; at the top a look down, then
//     down hand under hand: the lock loosened (the feet down the rope, the hips staying), the body down until the top
//     hand is at full reach, the top hand off and back on under the lower one, again; the feet down onto the floor, the
//     hands off. The hands are on fixed points of the rope while they hold (pinned).
// No mocap; ordinary timings (a lunge ~350 ms foot to floor; a 4-step approach ~2 s with a ~0.7 s downswing; a J-hook
// cycle ~1.2 s). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, OFFSETS, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf, flight } from './ball.js';
import type { ArmDir, LegPlant } from './fall.js';
import { addHead, solveDoorFrame, type DFrame } from './door.js';
import { HandLine, Track, bestGrip, byDir, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, handInHead, handPoint, type HandPt } from './groom.js';
import { aimHead } from './handlook.js';
import { ankleFrom, solveLeg } from './gait.js';
import { slerpEuler } from './motionlib/adapt.js';
import { projectFeasible } from './anatomy/feasible.js';
import { BOWL_PROPS, FENCE_HAND, ROPE_PROPS } from './props.js';
import { cricketOf } from './sport.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the beats' picks; env HUMANOID_FENCE=0 / HUMANOID_BOWL=0 / HUMANOID_ROPE=0). */
export const FENCE_STAGING = { on: env?.HUMANOID_FENCE !== '0' };
export const BOWL_STAGING = { on: env?.HUMANOID_BOWL !== '0' };
export const ROPE_STAGING = { on: env?.HUMANOID_ROPE !== '0' };

export type FwKind = 'fence' | 'bowl' | 'rope';
export interface FwSpec {
  kind: FwKind;
  /** fence: the sword hand (its foot leads); bowl: the ball hand (its foot steps first, the other slides); rope: the hand that grips highest first (the other leg hooks). */
  side: 'l' | 'r';
  /** The side was named by the words. */
  named?: boolean;
}

// ---------- words ----------
const BLADE = '(?:swords?|foils?|[eé]p[eé]es?|sabres?|sabers?|rapiers?|blades?)';
/** Fencing / a sword fight: "fence with a sword", "fencing", "sword fight", "swordfighting", "duel with swords", "en garde"; not "fencing in the yard". */
const FENCE_W = new RegExp(`\\bfencing\\b(?!\\s+(?:in|off|wire|posts?|panels?|contractors?|materials?|the|a|an|around|round)\\b)|\\bfenc(?:e|es|ed)\\s+with\\s+(?:a\\s+|an\\s+|the\\s+|his\\s+|her\\s+|their\\s+|your\\s+|my\\s+)?${BLADE}\\b|\\bsword\\s*-?\\s*fight\\w*|\\bsword\\s*-?\\s*play\\b|\\bswordsman\\w*|\\b(?:duel|duels|dueled|duelled|dueling|duelling|fight|fights|fighting|fought|spar|spars|sparring)\\s+with\\s+(?:a\\s+|an\\s+|the\\s+)?${BLADE}\\b|\\ben\\s+garde\\b|\\b(?:lunge|lunges|lunging|thrust|thrusts|thrusting)\\s+with\\s+(?:a\\s+|the\\s+)?${BLADE}\\b`);
const NOT_FENCE = /\bsword\s+swallow\w*|\bswallow\w*\s+(?:a\s+)?swords?\b|\bswords\s+(?:card|game|suit)|\b(?:play|plays|playing)\s+swords\b|\bfence\s+(?:in|off)\b|\bon\s+the\s+fence\b|\bover\s+the\s+fence\b|\bfence\s+(?:post|panel|line)\b|\bfencing\s+(?:in|off)\b|\bstolen\s+goods\b/;
/** Ten-pin bowling: "go bowling", "bowl a strike", "bowling ball", "ten pin"; not "bowl me over", "a bowl of soup", "Super Bowl", cricket or lawn bowls. */
const BOWL_W = /\b(?:go|goes|going|went|gone)\s+(?:ten[- ]?pin\s+)?bowling\b|\bbowl(?:s|ed|ing)?\s+(?:a\s+|another\s+|the\s+)?(?:strike|spare|frame|game|turkey|perfect\s+game)\b|\bbowling\s+(?:ball|alley|lane|game|strike|shot|night)s?\b|\bten[- ]?pin\b|\b(?:throw|throws|throwing|threw|roll|rolls|rolling|rolled)\s+(?:a\s+|the\s+)?bowling\s+ball\b|\bbowling\b(?!\s+(?:green|over|pin\s+shirt|shirt))/;
const NOT_BOWL = /\bcricket\b|\bbowl(?:s|ed|ing)?\s+(?:me|him|her|them|us|you|everyone|everybody|people)\s+over\b|\bbowled\s+over\b|\bsuper\s*-?\s*bowl\b|\bbowls?\s+of\b|\blawn\s+bowl\w*|\bbowling\s+green\b|\bbowler\s+hat\b|\b(?:fruit|salad|soup|cereal|fish|mixing|punch|dog|sugar)\s+bowls?\b/;
/** Climbing a rope: "climb a rope", "climb up the rope", "rope climb", "shimmy up a rope"; not "learn the ropes", "on the ropes", "jump rope". */
const ROPE_W = /\bclimb(?:s|ed|ing)?\s+(?:up\s+)?(?:a|the|this|that)\s+(?:(?:gym|long|thick|hanging|climbing|heavy|big|tall)\s+)?rope\b|\brope[- ]?climb\w*|\b(?:shimm(?:y|ies|ied|ying)|haul\w*|pull\w*)\s+(?:yourself\s+|himself\s+|herself\s+|themselves\s+|myself\s+)?up\s+(?:a|the)\s+rope\b|\bclimb(?:s|ed|ing)?\s+(?:up\s+)?(?:a|the)\s+rope\s+(?:hand\s+over\s+hand|to\s+the\s+top)\b/;
const NOT_ROPE = /\bthe\s+ropes\b|\bjump(?:s|ing|ed)?\s+(?:a\s+|the\s+)?rope\b|\bskip(?:s|ping|ped)?\s+(?:a\s+|the\s+)?rope\b|\btight\s*-?rope\b|\bropes?\s+(?:in|off|course)\b|\bladders?\b/;
/** Moving / seated / lying prompts: left to the router. */
const NOT_STAGE = /\bwalk\w*|\brun(?:s|ning)?\b|\bran\b|\bjog\w*|\bdanc\w*|\bsit(?:s|ting)?\b|\bseated\b|\blie down\b|\blying\b|\bdriv\w*|\bcycl\w*|\bbik\w*|\bswim\w*|\bfalls?\b|\bfell\b|\bcrawl\w*|\bwatch\w*\b/;

/** The staging a prompt names, or undefined. */
export function fwOf(text: string): FwSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim() || NOT_STAGE.test(s)) return undefined;
  const hits: [FwKind, number][] = [];
  if (FENCE_STAGING.on && !NOT_FENCE.test(s)) { const i = s.search(FENCE_W); if (i >= 0) hits.push(['fence', i]); }
  // (a cricket delivery, "fast bowling" / "bowl a bouncer", is sport.ts's: swing.ts stages it)
  if (BOWL_STAGING.on && !NOT_BOWL.test(s) && !cricketOf(s)) { const i = s.search(BOWL_W); if (i >= 0) hits.push(['bowl', i]); }
  if (ROPE_STAGING.on && !NOT_ROPE.test(s)) { const i = s.search(ROPE_W); if (i >= 0) hits.push(['rope', i]); }
  if (!hits.length) return undefined;
  hits.sort((x, y) => x[1] - y[1]);
  const spec: FwSpec = { kind: hits[0][0], side: 'r' };
  const m = s.match(/\b(left|right)\s+(?:hand|arm)\b/) ?? s.match(/\b(left|right)[- ]handed\b/) ?? s.match(/\bwith\s+(?:the|your|his|her|their|my)\s+(left|right)\b/);
  if (m) { spec.side = m[1] === 'left' ? 'l' : 'r'; spec.named = true; }
  return spec;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }
export interface FwBeat { beatIndex: number; budgetMs?: number }
export interface FwRun { spec: FwSpec; beats: FwBeat[] }

/** The run: every beat of the clip (the prompt names the act; it is the whole clip). */
export function fwRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): FwRun | undefined {
  if (!d.plan || !d.beats.length) return undefined;
  const spec = fwOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function fwParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, deg).
 *   fence: en garde: the feet 0.56-0.62 m apart along the line (the back foot turned out 75 deg: at 90 its ankle runs
 *     out of roll in the lunge and the planted foot slides), the pelvis open 45 deg with the chest twisted 22 deg
 *     more, the knees bent (the pelvis 9-11 cm down); an advance / retreat 0.18-0.22 m a foot; the lunge: the front
 *     foot out 0.55-0.63 m more (the feet ~1.15 m apart), the front knee ~105 deg, the back leg straight (its ankle
 *     0.80 m from its hip); a parry's hand 8 cm to the inside in 150 ms;
 *   bowl: the approach's four steps 0.40 / 0.60 / 0.65 / 0.65 m, the slide 0.36-0.44 m, the slide knee down (the
 *     pelvis 33-37 cm under standing), the trunk 45 deg forward at the release; the pendulum's top 95 deg behind the
 *     vertical; a ball of r 10.8 cm; the foul line 0.12 m past the slide's end, the pins 18.29 m further;
 *   rope: the rope 0.30 m ahead of the start's pelvis; the hands a rise apart on it; a cycle's rise 0.37-0.41 m; 4
 *     cycles (the feet ~2 m up); the descent's top hand at 0.62 m over the shoulder, the hands 0.30 m apart.
 */
export const FENCE = { stance: [0.56, 0.62] as const, open: 45, twist: 22, dip: [0.09, 0.11] as const, step: [0.18, 0.22] as const, lunge: [0.55, 0.63] as const, parry: 0.08 };
export const BOWL = { steps: [0.4, 0.6, 0.65, 0.65] as const, slide: [0.36, 0.44] as const, dip: [0.33, 0.37] as const, lean: 45, top: -95, foul: 0.12 };
export const ROPE = { z: 0.3, gap: 0.3, rise: [0.37, 0.41] as const, cycles: [4, 4] as const, reach: 0.62, back: 0.27 };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
/** An arm's joints projected into the human ranges (a blend of two feasible arms can twist past them). */
function feasibleArm(j: JointPose, sd: 'l' | 'r'): JointPose {
  const p = projectFeasible({ ...j });
  const out = { ...j } as JointPose;
  for (const nm of ARM_J[sd]) out[nm] = p[nm];
  return out;
}
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
/** Monotone cubic through (t, v) keys (Fritsch-Carlson; flat beyond the ends). */
function curve(keys: readonly (readonly [number, number])[]): (x: number) => number {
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
type Root = { x: number; y: number; z: number; yaw: number };

// ---------- frames of the posed body ----------
interface Fr { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
const frameOf = (g: FkResult, j: 'chest' | 'hips' | 'head'): Fr => ({ o: g.pos[j].clone(), r: V(1, 0, 0).applyQuaternion(g.rot[j]), u: V(0, 1, 0).applyQuaternion(g.rot[j]), f: V(0, 0, 1).applyQuaternion(g.rot[j]) });
function fnGoal(s: 'l' | 'r', pt: Vector3, e: HandPt, f: Vector3, n: Vector3, sw = 20): Goal {
  const F = f.clone().normalize();
  return { side: s, pt, e, fingers: F, palm: ortho(n, F), sw };
}
/** The hand as it is (the arm at rest from the body solve). */
function asIs(g: FkResult, s: 'l' | 'r'): Goal {
  const q = g.rot[`${s}_wrist`];
  const palm = V(-k_(s), 0, 0).applyQuaternion(q), fingers = V(0, -1, 0).applyQuaternion(q);
  const pt = g.pos[`${s}_wrist`].clone().addScaledVector(fingers, PALM_PT[1]).add(V(0, 0, PALM_PT[2]).applyQuaternion(q));
  return { side: s, pt, e: PALM_PT, fingers, palm, sw: 20 };
}

// ---------- the routine ----------
export interface FwKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold' }
/** The bowling ball's drawn path (run frame [tMs, x, y, z]). */
export interface FwBall { type: string; r: number; path: [number, number, number, number][] }
export interface FwEvents {
  /** fence: the en garde holds, the advances / retreats [t0, t1], the lunges [kick, land, recovered], the parry and the riposte. */
  guard: [number, number][]; advances: [number, number][]; retreats: [number, number][]; lunges: [number, number, number][]; parry?: [number, number]; riposte?: [number, number];
  /** bowl: the approach's steps [t0, t1], the pushaway, the backswing's top, the slide [t0, t1], the release, the strike (the ball at the pins). */
  steps: [number, number][]; pushaway?: number; top?: number; slide?: [number, number]; release?: number; strike?: number;
  /** rope: the hang (feet off the floor) [t0, t1], the cycles' stand-ups [t0, t1], the top. */
  hang?: [number, number]; cycles: [number, number][]; topAt?: number;
}
export interface FwRoutine {
  keys: FwKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  ball?: FwBall;
  /** bowl: the lane (its foul line's centre, run frame) and the pins' strike; rope: the rope's spot. */
  lane?: { x: number; z: number; strike: number; ballX: number };
  rope?: { x: number; z: number };
  events: FwEvents;
  /** The judge's windows: moving support (steps), the slide / the hang (air: no grounding / sliding check), the fast downswing. */
  dyn: boolean; air: [number, number][]; fast: [number, number][];
  err: number[]; pen: number[];
}
export interface FwInput { run: FwRun; from: JointPose; rest: JointPose; seed?: number }

interface FStep { s: 'l' | 'r'; t0: number; t1: number; to: { x: number; z: number; yaw: number }; arc: number; pivot?: boolean; /** extra pitch over the step (deg; + heel up, - toe up) */ pitch?: (u: number) => number; /** the step's easing (default smoothstep) */ ease?: (u: number) => number }
interface Add { lean?: number; dip?: number; hp?: number; hy?: number; twist?: number; roll?: number; px?: number; pz?: number }

/** The program a kind gives the frame loop. */
interface Ctx2 {
  C: ReturnType<typeof ctxOf>;
  R: () => number;
  rr: (a: readonly [number, number]) => number;
  lines: Record<'l' | 'r', HandLine>;
  go: (sd: 'l' | 'r', t0: number, name: string, dur: number, fn: GoalFn, holdMs?: number) => void;
  holdTo: (sd: 'l' | 'r', t1: number) => void;
  restG: (sd: 'l' | 'r') => GoalFn;
  cur: Record<'l' | 'r', { name: string; fn: GoalFn }>;
  /** The pelvis (run frame, absolute), its drop under standing, its heading (deg, + left); the trunk. */
  px: Track; pz: Track; dip: Track; yaw: Track; lean: Track; roll: Track; twist: Track; hp: Track; hy: Track; lw: Track;
  adds: ((t: number) => Add)[];
  steps: FStep[];
  lift: Record<'l' | 'r', Track>; fpitch: Record<'l' | 'r', Track>;
  /** The look point (run frame) per time. */
  look: (t: number) => Vector3;
  /** The hand solved first (its goal may be the other's reference). */
  first: 'l' | 'r';
  ev: FwEvents;
}

export function fwRoutine(inp: FwInput): FwRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 6871);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  const restG = (sd: 'l' | 'r'): GoalFn => (_t, g) => asIs(g, sd);
  const cur: Record<'l' | 'r', { name: string; fn: GoalFn }> = { l: { name: 'rest', fn: restG('l') }, r: { name: 'rest', fn: restG('r') } };
  const holdTo = (sd: 'l' | 'r', t1: number) => { const L = lines[sd]; if (t1 > L.t) L.hold(cur[sd].name, t1 - L.t, cur[sd].fn); };
  const go = (sd: 'l' | 'r', t0: number, name: string, dur: number, fn: GoalFn, holdMs = 0) => { holdTo(sd, t0); lines[sd].move(name, dur, fn, holdMs); cur[sd] = { name, fn }; };
  lines.l.hold('rest', 1, restG('l'));
  lines.r.hold('rest', 1, restG('r'));
  const X: Ctx2 = {
    C, R, rr, lines, go, holdTo, restG, cur,
    px: new Track(0), pz: new Track(0), dip: new Track(0), yaw: new Track(0), lean: new Track(0), roll: new Track(0), twist: new Track(0), hp: new Track(0), hy: new Track(0), lw: new Track(0),
    adds: [], steps: [], lift: { l: new Track(0), r: new Track(0) }, fpitch: { l: new Track(0), r: new Track(0) },
    look: () => V(0, 1.45, 3), first: spec.side,
    ev: { guard: [], advances: [], retreats: [], lunges: [], steps: [], cycles: [] },
  };
  let prog: { total: number; dyn: boolean; air: [number, number][]; fast: [number, number][]; post?: (keys: FwKey[], gs: FkResult[]) => Partial<Pick<FwRoutine, 'ball' | 'lane' | 'rope'>> };
  if (spec.kind === 'fence') prog = fenceProg(X, spec);
  else if (spec.kind === 'bowl') prog = bowlProg(X, spec);
  else prog = ropeProg(X, spec);
  const total = Math.round(prog.total);
  for (const sd of ['l', 'r'] as const) holdTo(sd, total + 50);

  // ---------- frames ----------
  const keys: FwKey[] = [];
  const errs: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const init = { l: { x: C.foot.l.x, z: C.foot.l.z, yaw: 0 }, r: { x: C.foot.r.x, z: C.foot.r.z, yaw: 0 } };
  const by = { l: X.steps.filter((x) => x.s === 'l').sort((a, b) => a.t0 - b.t0), r: X.steps.filter((x) => x.s === 'r').sort((a, b) => a.t0 - b.t0) };
  const footAt = (sd: 'l' | 'r', tt: number): LegPlant => {
    let c = init[sd];
    let arc = 0, piv = 0, extra = 0;
    for (const st of by[sd]) {
      if (tt >= st.t1) { c = st.to; continue; }
      if (tt > st.t0) {
        const u = (tt - st.t0) / (st.t1 - st.t0), w = (st.ease ?? ss)(clamp01(u));
        // (the foot turns while it is up: a turn on the floor would swing the ankle round its contact)
        c = { x: lerp(c.x, st.to.x, w), z: lerp(c.z, st.to.z, w), yaw: lerp(c.yaw, st.to.yaw, st.pivot ? w : ss(clamp01(u) / 0.7)) };
        arc = st.arc * Math.sin(Math.PI * clamp01(u)) ** 0.8;
        if (st.pivot) piv = -10 * Math.sin(Math.PI * clamp01(u));
        if (st.pitch) extra = st.pitch(clamp01(u));
      }
      break;
    }
    return { kind: 'plant', x: c.x, z: c.z, pitch: X.fpitch[sd].at(tt) + piv + extra + (arc > 0 && !extra ? 6 * arc / 0.05 : 0), yaw: c.yaw, lift: X.lift[sd].at(tt) + arc };
  };
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const toLocal = (root: Root, p: Vector3) => yawV(-root.yaw, V(p.x - root.x, 0, p.z - root.z)).setY(p.y - root.y);
  const first: 'l' | 'r' = X.first, second = other(first);
  for (let i = 0; i <= nF; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const A: Add = {};
    for (const f of X.adds) { const a = f(tt); for (const key of Object.keys(a) as (keyof Add)[]) A[key] = (A[key] ?? 0) + (a[key] ?? 0); }
    const fl = footAt('l', tt), fr = footAt('r', tt);
    const F: DFrame = { px: X.px.at(tt) + (A.px ?? 0), pz: X.pz.at(tt) + (A.pz ?? 0), hy: C.hyStand - X.dip.at(tt) - (A.dip ?? 0), yaw: X.yaw.at(tt), lean: X.lean.at(tt) + (A.lean ?? 0), roll: X.roll.at(tt) + (A.roll ?? 0), twist: X.twist.at(tt) + (A.twist ?? 0), legs: { l: fl, r: fr }, arms: { l: REST, r: REST } };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    // both legs re-solved onto their plants (door.ts's soft model lets a planted foot drift; a lifted one is exact too)
    for (const [sd, pl] of [['l', fl], ['r', fr]] as const) {
      const a = ankleFrom({ x: pl.x, z: pl.z, yaw: pl.yaw ?? 0 }, pl.pitch);
      a.pos.y += pl.lift ?? 0;
      solveLeg(j, root, sd, a.pos, a.q);
    }
    const lp = X.look(tt);
    const lwt = X.lw.at(tt);
    if (lwt > 0.001) {
      const a = aimHead(j, toLocal(root, lp));
      j.neck = slerpEuler(j.neck, a.neck, lwt);
      j.head = slerpEuler(j.head, a.head, lwt);
    }
    addHead(j, { pitch: X.hp.at(tt) + (A.hp ?? 0), yaw: X.hy.at(tt) + (A.hy ?? 0) });
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    for (const sd of [first, second] as const) {
      if (sd === second) g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        if (name.startsWith('!')) return goal;
        const key = `${sd}:${name.includes('@') ? name.split('@')[1] : name}`;
        let c = grips.get(key);
        if (!c) { c = bestGrip(j, rootL, loc(goal)); grips.set(key, c); }
        return gripped(goal, c);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal), moving = at0.moving;
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (!moving) e = Math.max(Number.isNaN(e) ? 0 : e, Math.round(r.err * 10000) / 10000);
    }
    let out = j;
    if (tt < 300) {
      out = { ...j } as JointPose;
      const w = ss(tt / 300);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: Math.round(tt), joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === nF ? 'pose' : 'hold' });
    errs.push(e);
  }
  // an arm whose solution flips between two frames is eased across the flip (react.ts), outside the fast windows
  const inFast = (t: number) => prog.fast.some(([a, b]) => t >= a - 60 && t <= b + 60);
  for (const sd of ['l', 'r'] as const) {
    const pos = keys.map((key) => { const g = fkFull(key.joints, key.root); return { s: g.pos[`${sd}_shoulder`].clone(), e: g.pos[`${sd}_elbow`].clone(), w: g.pos[`${sd}_wrist`].clone() }; });
    for (let i = 1; i < keys.length; i++) {
      const a0 = pos[i - 1], a1 = pos[i];
      const up = a1.e.clone().sub(a1.s).angleTo(a0.e.clone().sub(a0.s)) / DEG, fo = a1.w.clone().sub(a1.e).angleTo(a0.w.clone().sub(a0.e)) / DEG;
      const jump = a1.w.distanceTo(a0.w);
      if ((Math.max(up, fo) < 26 && jump < 0.12) || inFast(keys[i].tMs)) continue;
      const wide = jump > 0.07 ? 2 : 0;
      const a = Math.max(0, i - 4 - wide), z = Math.min(keys.length - 1, i + 3 + wide);
      const ka = keys[a], kz = keys[z];
      for (let q = a + 1; q < z; q++) {
        const u = ss((keys[q].tMs - ka.tMs) / Math.max(1, kz.tMs - ka.tMs));
        const jj = { ...keys[q].joints } as JointPose;
        for (const nm of ARM_J[sd]) jj[nm] = slerpE(ka.joints[nm], kz.joints[nm], u);
        keys[q] = { ...keys[q], joints: feasibleArm(jj, sd) };
      }
      i = z;
    }
  }
  // a one-frame spike of an arm's solution (a branch flip and back) is replaced by its neighbours' blend
  for (const sd of ['l', 'r'] as const) for (let pass = 0; pass < 3; pass++) {
    const pos = keys.map((key) => { const g = fkFull(key.joints, key.root); return { e: g.pos[`${sd}_elbow`].clone(), w: g.pos[`${sd}_wrist`].clone() }; });
    let n = 0;
    for (let i = 1; i + 1 < keys.length; i++) {
      const spike = (k: 'e' | 'w') => { const m = pos[i - 1][k].clone().add(pos[i + 1][k]).multiplyScalar(0.5); const dev = pos[i][k].distanceTo(m); return dev > 0.05 && dev > 0.7 * pos[i - 1][k].distanceTo(pos[i + 1][k]); };
      if (!spike('e') && !spike('w')) continue;
      const jj = { ...keys[i].joints } as JointPose;
      for (const nm of ARM_J[sd]) jj[nm] = slerpE(keys[i - 1].joints[nm], keys[i + 1].joints[nm], 0.5);
      keys[i] = { ...keys[i], joints: feasibleArm(jj, sd) };
      const g = fkFull(keys[i].joints, keys[i].root);
      pos[i] = { e: g.pos[`${sd}_elbow`].clone(), w: g.pos[`${sd}_wrist`].clone() };
      n++;
    }
    if (!n) break;
  }
  const gs = keys.map((k) => fkFull(k.joints, k.root));
  const extra = prog.post?.(keys, gs) ?? {};
  const pens = gs.map((g) => Math.round(Math.max(handInHead(g, 'l'), handInHead(g, 'r')) * 10000) / 10000);
  return { keys, durationMs: total, beatMs, ...extra, events: X.ev, dyn: prog.dyn, air: prog.air, fast: prog.fast, err: errs, pen: pens };
}

// ---------- fencing ----------
/** The foil's blade direction asked of a hand goal (byDir: the prop's axis in the hand along d, the thumb toward `thumb`). */
function foilGoal(s: 'l' | 'r', pt: Vector3, d: Vector3, thumb: Vector3, sw = 20): Goal {
  return byDir(s, pt, FENCE_HAND.grip, FENCE_HAND.u, d, thumb.clone().negate(), sw);
}

function fenceProg(X: Ctx2, spec: FwSpec) {
  const P = FENCE;
  const { C, rr } = X;
  const f = spec.side, b = other(f);
  const kf = k_(f);
  X.first = f;
  const W = rr(P.stance), dip = rr(P.dip), L = rr(P.lunge);
  const st1 = rr(P.step), st2 = rr(P.step), st3 = rr(P.step);
  // the line: +z through the middle of the start's feet; the front foot ahead on it, the back foot behind, turned out
  const fx0 = C.foot[f].x * 0.35, bx0 = C.foot[b].x * 0.3;
  const zf0 = W * 0.48, zb0 = -W * 0.52;
  const yawB = -kf * 75, open = -kf * P.open, tw = -kf * P.twist;
  const T = { set: 250, setE: 1150 };
  // into en garde: the back foot back and turned out, the front foot a little ahead
  X.steps.push({ s: b, t0: T.set, t1: T.set + 520, to: { x: bx0, z: zb0, yaw: yawB }, arc: 0.05 });
  X.steps.push({ s: f, t0: T.set + 380, t1: T.set + 800, to: { x: fx0, z: zf0, yaw: 0 }, arc: 0.04 });
  X.yaw.to(T.set - 100, T.set + 550, open);
  X.twist.to(T.set, T.setE, tw);
  X.dip.to(T.set + 200, T.setE, dip);
  X.lean.to(T.set, T.setE, 3);
  const mid = (zf: number, zb: number) => (zf + zb) / 2 - 0.02;
  X.px.to(T.set, T.setE, (fx0 + bx0) / 2);
  X.pz.to(T.set + 100, T.setE, mid(zf0, zb0));
  // the gaze down the line at the opponent's mask
  X.look = () => V(0, 1.6, 4.2);
  X.lw.to(0, 500, 1);
  // ---- the hands ----
  const target = (z: number) => V(0, 1.3, z);
  /** En garde: the sword hand forward of its shoulder at the lower chest, the elbow a little bent, the blade at the opponent's chest. */
  const guardPt = (g: FkResult, inside = 0) => { const sh = g.pos[`${f}_shoulder`]; return V(sh.x * 0.4 - kf * inside, sh.y - 0.24, sh.z + 0.36); };
  const guardG = (inside = 0, tip = 0): GoalFn => (_t, g) => {
    const p = guardPt(g, inside);
    const d = target(p.z + 2.2).sub(p).normalize().add(V(-kf * tip * 0.6, tip, 0)).normalize();
    return foilGoal(f, p, d, V(0, 1, 0).addScaledVector(V(-kf, 0, 0), 0.25), 30);
  };
  /** The thrust: the arm straight at shoulder height, the blade along it at the opponent's chest. */
  const thrustG = (reach = 0.6): GoalFn => (_t, g) => {
    const sh = g.pos[`${f}_shoulder`];
    const p = sh.clone().addScaledVector(V(0, -0.1, 1).normalize(), reach);
    p.x = sh.x * 0.5;
    return foilGoal(f, p, V(0, -0.04, 1).normalize(), V(0, 1, 0).addScaledVector(V(-kf, 0, 0), 0.25), 30);
  };
  /** The sword lowered: the arm down in front, the blade's tip toward the floor ahead. */
  const lowG: GoalFn = (_t, g) => {
    const sh = g.pos[`${f}_shoulder`];
    const p = V(sh.x * 0.9, sh.y - 0.6, sh.z + 0.2);
    return foilGoal(f, p, V(0, -0.75, 1).normalize(), V(0, 1, 0), 20);
  };
  /** The back arm's elbow swivel: down / behind (a swivel that turns the elbow up loses the hand mid-move: the shoulder's rotation runs out). */
  const BSW = -90;
  /** The back arm up: the upper arm out and back near shoulder height, the elbow bent, the hand up behind the head, relaxed. */
  const upG: GoalFn = (_t, g) => {
    const Cf = frameOf(g, 'chest');
    const sh = g.pos[`${b}_shoulder`];
    const out = Cf.r.clone().multiplyScalar(k_(b));
    const p = sh.clone().addScaledVector(out, 0.1).addScaledVector(Cf.f, -0.13).add(V(0, 0.34, 0));
    return fnGoal(b, p, PALM_PT, V(0, 1, 0).addScaledVector(out, -0.15), Cf.f.clone().addScaledVector(out, -0.35), BSW);
  };
  /** The back arm hanging by the side (straight down, the palm in): where its moves to and from rest start. */
  const hangG: GoalFn = (_t, g) => {
    const Cf = frameOf(g, 'chest');
    const sh = g.pos[`${b}_shoulder`];
    const out = Cf.r.clone().multiplyScalar(k_(b));
    const d = V(0, -1, 0).addScaledVector(out, 0.12).normalize();
    return fnGoal(b, sh.clone().addScaledVector(d, 0.5), PALM_PT, d, out.clone().negate(), BSW);
  };
  /** The back arm on its way between up and flung: out to the side and back at shoulder height. */
  const midG: GoalFn = (_t, g) => {
    const Cf = frameOf(g, 'chest');
    const sh = g.pos[`${b}_shoulder`];
    const out = Cf.r.clone().multiplyScalar(k_(b));
    const d = out.clone().addScaledVector(Cf.f, -0.25).add(V(0, -0.1, 0)).normalize();
    const pal = Cf.f.clone().multiplyScalar(0.7).addScaledVector(out, -0.3).add(V(0, 0.3, 0));
    return fnGoal(b, sh.clone().addScaledVector(d, 0.5), PALM_PT, d, pal, BSW);
  };
  /** The back arm flung down and back along the back leg (straight, the palm toward the leg). */
  const flingG: GoalFn = (_t, g) => {
    const sh = g.pos[`${b}_shoulder`];
    const leg = g.pos[`${b}_ankle`].clone().sub(g.pos[`${b}_hip`]).normalize();
    const p = sh.clone().addScaledVector(leg, 0.6);
    const Cr = frameOf(g, 'chest').r.multiplyScalar(k_(b));
    return fnGoal(b, p, PALM_PT, leg, Cr.clone().negate().add(V(0, 0.3, 0)), BSW);
  };
  const T1 = T.set + 450;
  X.go(f, 1, 'low', 260, lowG);
  X.go(f, T1, 'guard', 650, guardG());
  X.go(b, 1, '!hang', 400, hangG); X.go(b, T1 + 100, '!mid', 380, midG); X.go(b, T1 + 480, '!up', 380, upG);
  // the moves (ms); en garde reached by setE
  let t = T.setE + 500;
  X.ev.guard.push([Math.round(T.setE), Math.round(t)]);
  let zf = zf0, zb = zb0;
  /** An advance: the front foot first (lifted toe up, set down heel first), the back foot after, the pelvis along. */
  const advance = (d: number) => {
    const a0 = t, a1 = a0 + 260, b0 = a0 + 230, b1 = b0 + 250;
    X.steps.push({ s: f, t0: a0, t1: a1, to: { x: fx0, z: zf + d, yaw: 0 }, arc: 0.05, pitch: (u) => -12 * Math.sin(Math.PI * u) });
    X.steps.push({ s: b, t0: b0, t1: b1, to: { x: bx0, z: zb + d, yaw: yawB }, arc: 0.045 });
    zf += d; zb += d;
    X.pz.to(a0 + 40, b1, mid(zf, zb));
    X.ev.advances.push([Math.round(a0), Math.round(b1)]);
    t = b1 + 140;
  };
  /** A retreat: the back foot first, the front foot after. */
  const retreat = (d: number) => {
    const a0 = t, a1 = a0 + 250, b0 = a0 + 220, b1 = b0 + 260;
    X.steps.push({ s: b, t0: a0, t1: a1, to: { x: bx0, z: zb - d, yaw: yawB }, arc: 0.045 });
    X.steps.push({ s: f, t0: b0, t1: b1, to: { x: fx0, z: zf - d, yaw: 0 }, arc: 0.045, pitch: (u) => 8 * Math.sin(Math.PI * u) });
    zf -= d; zb -= d;
    X.pz.to(a0 + 40, b1, mid(zf, zb));
    X.ev.retreats.push([Math.round(a0), Math.round(b1)]);
    t = b1 + 140;
  };
  /** The pelvis of a lunge: the back leg straight (its ankle 0.80 m from its hip), the front knee ~100 deg (its ankle 0.64 m from its hip). */
  const lungePelvis = (zF: number, zB: number) => {
    const back = ankleFrom({ x: bx0, z: zB, yaw: yawB }, 0).pos, front = ankleFrom({ x: fx0, z: zF, yaw: 0 }, 0).pos;
    const yawR = open * DEG;
    const hipOff = (s: 'l' | 'r') => { const o = V(...OFFSETS[`${s}_hip`]); return V(o.x * Math.cos(yawR) + o.z * Math.sin(yawR), o.y, -o.x * Math.sin(yawR) + o.z * Math.cos(yawR)); };
    let best = { z: (zF + zB) / 2, y: C.hyStand - 0.2, v: Infinity };
    const pxL = (fx0 + bx0) / 2;
    for (let z = zB + 0.2; z <= zF - 0.1; z += 0.01) for (let y = C.hyStand - 0.45; y <= C.hyStand; y += 0.005) {
      const hb = V(pxL, y, z).add(hipOff(b)), hf = V(pxL, y, z).add(hipOff(f));
      const db = hb.distanceTo(back), df = hf.distanceTo(front);
      const v = (db - 0.8) ** 2 * 4 + (df - 0.64) ** 2 + (Math.max(0, db - 0.81) * 20) ** 2;
      if (v < best.v) best = { z, y, v };
    }
    return { pz: best.z, dip: C.hyStand - best.y };
  };
  /** A lunge (the arm first, the front foot kicked out heel first, the back leg straightened, the back arm flung down) and the recovery to en garde. */
  const lunge = (d: number, name: string, hold = 260, riposte = false) => {
    const a0 = t;
    X.go(f, a0, name, riposte ? 160 : 220, thrustG(), 0);
    const k0 = a0 + (riposte ? 80 : 130), k1 = k0 + (riposte ? 280 : 340);
    const LP = lungePelvis(zf + d, zb);
    X.steps.push({ s: f, t0: k0, t1: k1, to: { x: fx0, z: zf + d, yaw: 0 }, arc: riposte ? 0.06 : 0.1, pitch: (u) => -22 * Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 0.7, ease: (u) => 1 - (1 - ss(u)) ** 1.6 });
    X.pz.to(k0 + 20, k1 + 40, LP.pz);
    X.dip.to(k0 + 20, k1 + 60, LP.dip);
    X.lean.to(k0, k1, riposte ? 8 : 12);
    X.twist.to(k0, k1, tw * 1.25);
    // (by way of out to the side: straight from over the head down past the shoulder would fold the elbow through itself)
    if (!riposte) { X.go(b, k0 - 40, '!mid', 170, midG); X.go(b, k0 + 130, '!fling', 230, flingG); }
    const h1 = k1 + hold;
    // the recovery: the front foot pushed back, the pelvis back over the middle, the arm back to guard, the back arm up
    const r0 = h1, r1 = r0 + 420;
    X.steps.push({ s: f, t0: r0 + 40, t1: r1, to: { x: fx0, z: zf, yaw: 0 }, arc: 0.05, pitch: (u) => -10 * Math.sin(Math.PI * u) });
    X.pz.to(r0, r1 + 40, mid(zf, zb));
    X.dip.to(r0, r1 + 60, dip);
    X.lean.to(r0, r1, 3);
    X.twist.to(r0, r1, tw);
    X.go(f, r0 + 60, 'guard', 380, guardG());
    if (!riposte) { X.go(b, r0 + 20, '!mid', 200, midG); X.go(b, r0 + 220, '!up', 260, upG); }
    X.ev.lunges.push([Math.round(k0), Math.round(k1), Math.round(r1)]);
    t = r1 + 160;
    return [a0, k1] as [number, number];
  };
  advance(st1);
  advance(st2);
  lunge(L, 'thrust');
  const g0 = t;
  retreat(st3);
  X.ev.guard.push([Math.round(g0), Math.round(t)]);
  // the parry (to the inside: the hand 8 cm across, the tip up and in), held a moment, then the riposte
  const p0 = t + 60, p1 = p0 + 150;
  X.go(f, p0, 'parry@guard', p1 - p0, guardG(P.parry, 0.32), 130);
  X.adds.push((tt) => (tt > p0 && tt < p1 + 250 ? { twist: tw * 0.12 * Math.sin(Math.PI * (tt - p0) / 400) } : {}));
  X.ev.parry = [Math.round(p0), Math.round(p1)];
  t = p1 + 130;
  const rp = lunge(L * 0.45, 'riposte@thrust', 200, true);
  X.ev.riposte = rp;
  X.ev.guard.push([Math.round(t), Math.round(t + 500)]);
  // the end: the sword lowered, the back arm down, the stance eased up
  const e0 = t + 500;
  X.go(f, e0, 'low', 700, lowG);
  X.go(b, e0 + 80, '!mid', 350, midG); X.go(b, e0 + 430, '!hang', 400, hangG); X.go(b, e0 + 830, 'rest', 200, X.restG(b));
  X.dip.to(e0, e0 + 700, 0.03);
  X.twist.to(e0, e0 + 800, tw * 0.5);
  return { total: e0 + 1100, dyn: true, air: [] as [number, number][], fast: X.ev.lunges.map(([k0, k1]) => [k0 - 150, k1 + 40] as [number, number]) };
}

// ---------- bowling ----------
/** The ball's centre in the ball hand (hand terms): out of the palm by its radius, on the fingers' roots. */
const BALL_E: HandPt = [BOWL_PROPS.r + 0.012, 0.085, 0.0];

function bowlProg(X: Ctx2, spec: FwSpec) {
  const P = BOWL;
  const { C, rr, R } = X;
  const s = spec.side, fs = other(s);
  const ks = k_(s), kf = k_(fs);
  X.first = s;
  const slideL = rr(P.slide), dipF = rr(P.dip);
  // ---- the approach (run frame, +z down the lane): the ball-side foot first; step 4 is the slide foot's ----
  const xs = C.foot[s].x, xf = C.foot[fs].x;
  const st = P.steps.map((d) => d * (0.97 + 0.06 * R()));
  const z1 = st[0], z2 = z1 + st[1], z3 = z2 + st[2], z4 = z3 + st[3];
  const S = { s1: [1700, 2150], s2: [2120, 2600], s3: [2560, 2990], s4: [2950, 3320] } as const;
  const slide: [number, number] = [3320, 3760];
  X.steps.push({ s, t0: S.s1[0], t1: S.s1[1], to: { x: xs, z: z1, yaw: 0 }, arc: 0.05 });
  X.steps.push({ s: fs, t0: S.s2[0], t1: S.s2[1], to: { x: xf, z: z2, yaw: 0 }, arc: 0.06 });
  X.steps.push({ s, t0: S.s3[0], t1: S.s3[1], to: { x: xs * 0.9, z: z3, yaw: 0 }, arc: 0.06 });
  // step 4: the slide foot in under the body's middle, onto the floor, then sliding (ease-out: it stops on the release)
  const xSl = xf * 0.35;
  X.steps.push({ s: fs, t0: S.s4[0], t1: S.s4[1], to: { x: xSl, z: z4, yaw: 0 }, arc: 0.05, pitch: (u) => (u < 0.6 ? 10 * Math.sin(Math.PI * u / 0.6) : 0) });
  X.steps.push({ s: fs, t0: slide[0], t1: slide[1], to: { x: xSl, z: z4 + slideL, yaw: 0 }, arc: 0, pitch: () => 0, ease: (u) => 1 - (1 - u) ** 2 });
  // the back leg: off its toe and swept behind and across (the toe on the floor, past the slide foot's line)
  const zStop = z4 + slideL;
  const sweep = { x: xSl - ks * 0.2, z: zStop - 0.95 };
  X.steps.push({ s, t0: S.s4[0] + 120, t1: slide[1] + 60, to: { x: sweep.x, z: sweep.z, yaw: ks * 12 }, arc: 0.04, pitch: (u) => 18 + 40 * ss(u / 0.6), ease: (u) => ss(u) });
  X.fpitch[s].to(slide[1] - 250, slide[1] + 60, 58);
  X.ev.steps = [S.s1, S.s2, S.s3, S.s4].map((w) => [w[0], w[1]] as [number, number]);
  X.ev.slide = slide;
  // ---- the pelvis: along the steps, down into the slide, back up at the end ----
  const pzK: [number, number][] = [[0, 0], [S.s1[0], 0], [S.s1[1], z1 * 0.55], [S.s2[1], (z1 + z2) / 2 + 0.05], [S.s3[1], (z2 + z3) / 2 + 0.07], [S.s4[1], (z3 + z4) / 2 + 0.1], [slide[1], zStop - 0.34], [slide[1] + 900, zStop - 0.3]];
  const pzC = curve(pzK);
  X.adds.push((t) => ({ pz: pzC(t) }));
  X.px.to(S.s4[0], slide[1], xSl * 0.4 - ks * 0.02);
  X.dip.to(400, 1200, 0.04).to(S.s2[0], S.s3[1], 0.09).to(S.s3[1], slide[1], dipF);
  X.lean.to(400, 1200, 10).to(S.s1[0], S.s2[1], 18).to(S.s2[1], S.s3[1], 30).to(S.s3[1], slide[1], P.lean);
  // (the shoulders open a little in the backswing, square at the release)
  X.twist.to(S.s2[0], S.s3[1], ks * 12).to(S.s3[1] + 150, slide[1], 0);
  X.roll.to(S.s3[1], slide[1], -kf * 4);
  // the finish held, then up: the back foot forward beside the slide foot, the pelvis up, the trunk upright
  const tRel = slide[1] - 60;
  const up0 = tRel + 1250, up1 = up0 + 900;
  X.steps.push({ s, t0: up0 + 150, t1: up1, to: { x: xSl - ks * 0.2 + ks * 0.38, z: zStop - 0.05, yaw: 0 }, arc: 0.05 });
  X.fpitch[s].to(up0 + 150, up0 + 300, 0);
  X.dip.to(up0, up1, 0.02);
  X.lean.to(up0, up1, 4);
  X.roll.to(up0, up1, 0);
  X.adds.push((t) => (t > up0 ? { pz: (ss((t - up0) / (up1 - up0)) * (zStop - 0.08 - (zStop - 0.3))) } : {}));
  X.px.to(up0, up1, xSl * 0.4 + ks * 0.18);
  // ---- the ball arm: a pendulum from the shoulder (the angle from straight down, + forward; the ball centre's radius) ----
  const thK: [number, number][] = [[0, 40], [S.s1[0], 40], [S.s1[1], 48], [S.s2[1] - 40, 2], [S.s3[1], P.top], [S.s4[1] + 60, -48], [tRel, 3], [tRel + 650, 150], [up0, 150], [up0 + 700, 30]];
  const rhoK: [number, number][] = [[0, 0.34], [S.s1[0], 0.34], [S.s1[1], 0.56], [S.s2[1], 0.62], [up0, 0.62], [up0 + 700, 0.5]];
  const th = curve(thK), rho = curve(rhoK);
  const pendG = (sd: 'l' | 'r'): GoalFn => (t, g) => {
    const sh = g.pos[`${sd}_shoulder`];
    const a = th(t) * DEG, rr2 = rho(t);
    const d = V(0, -Math.cos(a), Math.sin(a));
    // (the swing plane: down the lane through the shoulder, in toward the slide foot at the bottom)
    const p = sh.clone().addScaledVector(d, rr2).add(V(-ks * 0.03 * Math.cos(a) ** 2, 0, 0));
    const palm = ortho(V(0, 0.6, 1), d);
    return fnGoal(sd, p, BALL_E, d, palm, 20);
  };
  X.go(s, 150, 'pend@pend', 700, pendG(s));
  // the free hand: on the ball's side (from the chest hold to the pushaway), then out to the side for balance
  const ballC = (g: FkResult) => handPoint(g, s, BALL_E);
  const supG: GoalFn = (_t, g) => {
    const c = ballC(g);
    const side = V(kf, 0, 0);
    return fnGoal(fs, c.clone().addScaledVector(side, BOWL_PROPS.r + 0.015).add(V(0, 0.01, -0.02)), PALM_PT, V(-kf * 0.3, 0.4, 1), side.clone().negate(), 30);
  };
  const outG = (down: number, fwd: number): GoalFn => (_t, g) => {
    const sh = g.pos[`${fs}_shoulder`];
    const out = V(kf, 0, 0);
    const d = out.clone().multiplyScalar(Math.cos(down * DEG)).add(V(0, -Math.sin(down * DEG), 0)).add(V(0, 0, fwd)).normalize();
    return fnGoal(fs, sh.clone().addScaledVector(d, 0.58), PALM_PT, d, V(0, -1, 0), 30);
  };
  X.go(fs, 250, 'sup@sup', 650, supG);
  X.go(fs, S.s1[1] - 30, 'out1', 500, outG(55, 0.25));
  X.go(fs, S.s3[0], 'out2', 700, outG(15, 0.1));
  X.go(fs, up0 + 200, 'rest', 800, X.restG(fs));
  // the eyes on the target arrows / the pins, then on the ball rolling away
  X.look = (t) => (t < tRel ? V(0, 0, z4 + 5) : V(0, 0.1, z4 + 5 + Math.min(14, (t - tRel) / 1000 * 5)));
  X.lw.to(0, 500, 1);
  X.ev.pushaway = S.s1[1];
  X.ev.top = S.s3[1];
  X.ev.release = tRel;
  const foul = zStop + P.foul;
  // a fist pump when the pins go down
  let total = up1 + 400;
  const post = (keys: FwKey[], gs: FkResult[]) => {
    // the ball: in the hand to the release (its centre from the solved hand), then its flight (ball.ts: the drop, the roll)
    const path: [number, number, number, number][] = [];
    const iRel = keys.findIndex((k) => k.tMs >= tRel);
    for (let i = 0; i <= iRel; i++) { const c = handPoint(gs[i], s, BALL_E); path.push([keys[i].tMs, r3(c.x), r3(c.y), r3(c.z)]); }
    const p0 = handPoint(gs[iRel], s, BALL_E), pPrev = handPoint(gs[Math.max(0, iRel - 2)], s, BALL_E);
    const dt = (keys[iRel].tMs - keys[Math.max(0, iRel - 2)].tMs) / 1000;
    const v0 = p0.clone().sub(pPrev).divideScalar(Math.max(1e-3, dt));
    // (down the lane: what the hand gave it forward, none across; it is set down, not lofted)
    const vz = Math.max(5.5, Math.min(8, v0.z));
    const v = V(0, Math.min(0, v0.y), vz);
    const pinZ = foul + BOWL_PROPS.pinsAt;
    let strike = -1;
    for (let tt = FRAME_MS; tt < 9000; tt += FRAME_MS) {
      const q = flight(p0, v, tt / 1000, BOWL_PROPS.r, 0.15).p;
      const tm = Math.round(keys[iRel].tMs + tt);
      if (strike < 0 && q.z >= pinZ - 0.15) strike = tm;
      path.push([tm, r3(q.x), r3(q.y), r3(Math.min(q.z, pinZ + 1.2))]);
      if (q.z > pinZ + 1.2) break;
    }
    X.ev.strike = strike;
    return { ball: { type: 'bowling', r: BOWL_PROPS.r, path }, lane: { x: 0, z: foul, strike, ballX: r3(p0.x) } };
  };
  // (the strike is ~2.5-3 s after the release: the clip runs on to the pins and a fist pump)
  const tStrikeEst = tRel + (foul + BOWL_PROPS.pinsAt - zStop) / 6.2 * 1000;
  const fp0 = Math.max(up1 + 100, tStrikeEst + 150);
  const pumpG: GoalFn = (_t, g) => {
    const sh = g.pos[`${s}_shoulder`];
    return fnGoal(s, sh.clone().add(V(ks * 0.1, -0.12, 0.28)), PALM_PT, V(0, 1, 0.3), V(-ks, 0, 0.3), 40);
  };
  X.go(s, up0 + 700, 'rest', 700, X.restG(s));
  X.go(s, fp0, 'pump', 280, pumpG, 120);
  X.go(s, fp0 + 400, 'pump2', 220, (t, g) => { const q = pumpG(t, g); return { ...q, pt: q.pt.clone().add(V(0, -0.16, 0.05)) }; }, 60);
  X.go(s, fp0 + 700, 'rest', 600, X.restG(s));
  X.hp.to(fp0 - 100, fp0 + 300, -8).to(fp0 + 700, fp0 + 1100, 0);
  total = Math.max(total, fp0 + 1400);
  return { total, dyn: true, air: [slide] as [number, number][], fast: [[S.s3[1] - 100, tRel + 700]] as [number, number][], post };
}

// ---------- the rope ----------
/** A hand on the rope (hand terms: the fist's channel through its middle, along the prop's axis like a bat's handle). */
const ROPE_E: HandPt = [0.022, 0.068, 0.0];
const ROPE_U = [0, 0.35, 1] as const;

function ropeProg(X: Ctx2, spec: FwSpec) {
  const P = ROPE;
  const { C, rr, R } = X;
  const hi = spec.side, lo = other(hi);
  // the hook leg is the lower hand's (the rope down the inside of its shin, under its foot); the other foot on top
  const hook = lo, top = hi;
  X.first = hi;
  const N = R() < 0.5 ? P.cycles[0] : P.cycles[1];
  const rise = rr(P.rise);
  const RZ = P.z;
  const g0 = fkFull(C.rest, { x: 0, y: C.hyStand - OFFSETS.hips[1], z: 0, yaw: 0 });
  const S0 = (g0.pos.l_shoulder.y + g0.pos.r_shoulder.y) / 2;
  const ropePt = (y: number, sd: 'l' | 'r') => V(0, y, RZ).add(V(k_(sd) * 0.004, 0, 0));
  /** A grip on the rope at height y (the fist round it, the thumb side up); the same grip searched once per side. */
  const RSW = 30;
  const gripG = (sd: 'l' | 'r', y: number): GoalFn => () => byDir(sd, ropePt(y, sd), ROPE_E, ROPE_U, V(0, 1, 0), V(-k_(sd) * 0.6, 0, 1), RSW);
  const nameOf = (sd: 'l' | 'r', i: number) => `rope${i}@rope`;
  /** A regrip: off the rope beside it (past the other hand), then onto it at toY. */
  const regrip = (sd: 'l' | 'r', t0: number, dur: number, fromY: number, toY: number, i: number) => {
    const viaG: GoalFn = () => byDir(sd, V(k_(sd) * 0.12, (fromY + toY) / 2, RZ - 0.06), ROPE_E, ROPE_U, V(0, 1, 0), V(-k_(sd) * 0.6, 0, 1), RSW);
    X.go(sd, t0, `via${i}@rope`, dur * 0.5, viaG);
    X.go(sd, t0 + dur * 0.5, nameOf(sd, i), dur * 0.5, gripG(sd, toY));
  };
  // the eyes: up at the top hand, a look down at the top, ahead at the end
  const lookY = new Track(S0 + 0.3), lDown = new Track(0), lEnd = new Track(0);
  X.look = (tt) => V(0, lookY.at(tt), RZ + 0.4).lerp(V(0.5, 0, RZ + 1.6), lDown.at(tt)).lerp(V(0, 1.5, 3), lEnd.at(tt));
  // ---- the set-up: reach up, grab (hi hand highest), a dip and a hop with the arms pulling, the legs into the hook ----
  let hHi = S0 + 0.52, hLo = hHi - P.gap;
  let gi = 0;
  X.go(hi, 300, nameOf(hi, gi++), 700, gripG(hi, hHi));
  X.go(lo, 520, nameOf(lo, gi++), 680, gripG(lo, hLo));
  lookY.to(200, 1000, hHi + 0.1);
  X.lw.to(0, 400, 1);
  X.pz.to(300, 1100, 0.05);
  X.lean.to(300, 1100, 4);
  X.dip.to(1200, 1450, 0.07);
  const tOff = 1560;
  // the hang: the body up (the arms pulling, a hop), the pelvis behind the rope
  const pzH = RZ - P.back;
  X.pz.to(1450, 1800, pzH);
  // the feet off the floor, the knees drawn up, into the lock
  const lock = (t0: number, t1: number, h: number) => {
    X.lift[hook].to(t0, t1, h);
    X.lift[top].to(t0 + 30, t1 + 30, h + 0.075);
  };
  const footSpots = () => {
    X.steps.push({ s: hook, t0: tOff - 20, t1: tOff + 380, to: { x: -k_(top) * 0.055, z: RZ - 0.1, yaw: k_(top) * 22 }, arc: 0 });
    X.steps.push({ s: top, t0: tOff + 20, t1: tOff + 420, to: { x: k_(top) * 0.03, z: RZ - 0.08, yaw: -k_(top) * 16 }, arc: 0 });
  };
  footSpots();
  let hF = 0.45;
  lock(tOff - 40, tOff + 420, hF);
  for (const sd of ['l', 'r'] as const) X.fpitch[sd].to(tOff, tOff + 400, 18);
  // ---- the cycles: stand up on the lock while the lower hand goes over the top one; the knees up; lock ----
  /** The hips joint's height above the lock's feet with the legs bent (tucked) / stood up. */
  const TUCK = 0.46, STAND = 0.8;
  // (the hips over the feet: at the lock the pelvis is TUCK over them)
  const hy0 = C.hyStand;
  const hipsAt = (h: number) => h + TUCK + 0.08;
  const dipOf = (hipY: number) => hy0 - hipY;
  X.dip.to(1450, tOff + 450, dipOf(hipsAt(hF)));
  let t = tOff + 520;
  X.ev.hang = [1400, 0];
  for (let c = 0; c < N; c++) {
    // stand up: the hips rise `rise` with the feet locked; the arms bend (the hands stay)
    const s0 = t, s1 = s0 + 420;
    X.dip.to(s0, s1, dipOf(hipsAt(hF) + rise));
    X.lean.to(s0, s1, 2);
    X.hp.to(s0, s1, -6);
    // the lower hand over the top one (hand over hand), off the rope a third of the way up (it never grips below the shoulder)
    const mover = c % 2 === 0 ? lo : hi;
    // (one rise over the top hand: the hands keep their place on the body cycle after cycle)
    const nh = Math.max(hHi, hLo) + rise;
    regrip(mover, s0 - 80, 380, mover === lo ? hLo : hHi, nh, gi++);
    lookY.to(s0, s0 + 500, nh);
    if (mover === lo) hLo = nh; else hHi = nh;
    X.ev.cycles.push([Math.round(s0), Math.round(s1)]);
    // the knees up: the feet slide up the rope (the hands hold), lock
    const k0 = s1 + 180, k1 = k0 + 380;
    hF += rise;
    lock(k0, k1, hF);
    X.dip.to(k0, k1, dipOf(hipsAt(hF) + 0.02));
    X.lean.to(k0, k1, 6);
    X.hp.to(k0, k1, 0);
    t = k1 + 80;
  }
  // ---- the top: a look down ----
  X.ev.topAt = Math.round(t);
  const d0 = t + 650;
  lDown.to(t, t + 280, 1).to(d0 - 250, d0, 0);
  // ---- down hand under hand: the lock loose (the rope sliding through it), the body down until the top hand is at
  // full reach, then the top hand off and onto the rope under the lower one (the hands stay between the shoulder and
  // full reach) ----
  let td = d0;
  // (the legs a little straighter while sliding)
  const LEG = 0.15;
  // (the hips stay: the feet let go down the rope, the legs straighter)
  let hip = hipsAt(hF) + 0.02;
  let hb = hF - LEG + 0.02;
  X.lift[hook].to(td - 100, td + 250, hb);
  X.lift[top].to(td - 80, td + 270, hb + 0.075);
  td += 270;
  let mv = 0;
  for (let guard = 0; guard < 12 && hb > 0.3; guard++) {
    const topH = Math.max(hHi, hLo);
    // the shoulders' height with the hips at `hip` (upright): the top hand at REACH over them
    const hipTo = topH - ROPE.reach - S0 + C.hyStand;
    const dz = Math.max(0, Math.min(hip - hipTo, hb - 0.22));
    if (dz > 0.02) {
      const m0 = td, m1 = m0 + 120 + dz * 900;
      hb -= dz; hip -= dz;
      X.lift[hook].to(m0, m1, hb);
      X.lift[top].to(m0 + 20, m1 + 20, hb + 0.075);
      X.dip.to(m0, m1, dipOf(hip));
      td = m1 + 30;
    }
    if (hb <= 0.3) break;
    const upper = hHi > hLo ? hi : lo;
    const nh = Math.min(hHi, hLo) - P.gap;
    regrip(upper, td, 300, upper === hi ? hHi : hLo, nh, gi++);
    lookY.to(td, td + 300, Math.max(hHi, hLo) - 0.1);
    if (upper === hi) hHi = nh; else hLo = nh;
    td += 320;
    mv++;
  }
  // the upper hand off first (the body still drops a little onto the feet)
  const upperEnd = hHi > hLo ? hi : lo;
  X.go(upperEnd, td, 'rest', 650, X.restG(upperEnd));
  // ---- the feet down onto the floor, the hands off ----
  const f0 = td + 150, f1 = f0 + 380;
  X.lift[hook].to(f0, f1, 0);
  X.lift[top].to(f0, f1, 0);
  X.fpitch.l.to(f0, f1, 0); X.fpitch.r.to(f0, f1, 0);
  X.steps.push({ s: hook, t0: f0, t1: f1, to: { x: C.foot[hook].x, z: pzH - 0.02 + C.foot[hook].z, yaw: 0 }, arc: 0 });
  X.steps.push({ s: top, t0: f0 + 30, t1: f1 + 30, to: { x: C.foot[top].x, z: pzH - 0.02 + C.foot[top].z, yaw: 0 }, arc: 0 });
  X.dip.to(f0, f1, 0.06).to(f1 + 80, f1 + 500, 0);
  X.pz.to(f0, f1 + 200, pzH - 0.02);
  X.lean.to(f0, f1 + 300, 0);
  X.ev.hang[1] = Math.round(f1);
  X.go(other(upperEnd), f1 + 200, 'rest', 750, X.restG(other(upperEnd)));
  lEnd.to(f0, f1 + 300, 1);
  const total = f1 + 1000;
  void mv;
  // (the judge: the hang [the hop, the feet down] is carried by the hands; before and after it the body stands)
  return { total, dyn: false, air: [] as [number, number][], fast: [] as [number, number][], post: () => ({ rope: { x: 0, z: RZ } }) };
}

/** A staged fencing / bowling / rope window of the clip (compile.ts clip.fencebowl). */
export interface ClipFw {
  kind: FwKind; side: 'l' | 'r'; t0: number; t1: number;
  /** The judge: the slide / the hang (no grounding / sliding check), moving support (steps: no balance check), the fast downswing / lunges. */
  air: [number, number][]; dyn: boolean; fast: [number, number][];
  /** rope: the hang [t0, t1] (the hands carry the body: no grounding / balance check). */
  hang?: [number, number];
  guard?: [number, number][]; advances?: [number, number][]; retreats?: [number, number][]; lunges?: [number, number, number][]; parry?: [number, number]; riposte?: [number, number];
  steps?: [number, number][]; pushaway?: number; top?: number; slide?: [number, number]; release?: number; strike?: number;
  cycles?: [number, number][]; topAt?: number;
}
