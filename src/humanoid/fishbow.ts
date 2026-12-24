// Fishing and archery (docs/fishbow.md): "fish with a rod" (and "go fishing", "cast a fishing line", "reel in a fish")
// and "shoot a bow and arrow" (and "shoot an arrow", "draw a bow") are staged for the whole clip, solved per frame, with
// the implement drawn in the hands (props.ts ROD_HAND: a spinning rod with its reel, the line out to a bobber and the
// fish; BOW_HAND: a recurve bow whose string comes back with the draw hand, the arrows, a hip quiver) and the scenery
// (a pond in front of the angler; an archery target down the range).
//
// Why (audit 1223g, out/audit-1223g; out/fisharch/before seeds 5701-5706): "fish with a rod" was random arm poses
// (cross_chest, point_forward, beckon): no rod, no cast, no line, no reel. "shoot a bow and arrow" was the right idea
// (the bow arm out with point_forward, the other hand at the chest with cross_chest, swing_back) but no bow, the hand
// never came to the face, the body faced the target square on, nothing was released.
//
// Why a sibling of handtool.ts (and not swing.ts): swing.ts plays a few hand keys through minimum-jerk sweeps for a
// strike; here the work is held and slow with a few sharp events (a cast, a hook set, a release), both hands are on the
// implement at once (the rod hand on the handle, the free hand on the butt or the reel's crank; the bow hand on the
// grip, the draw hand on the string), and the second hand's target is a point of the first hand's implement as solved
// on that frame. That is handtool.ts's machinery: door.ts's standing body model (solveDoorFrame) and table.ts's goal
// solve (solveGoal: a point of the hand on its target with the hand's full orientation; HandLine holds and moves; a
// grip's elbow swivel searched once per hold).
//   - fishing: the rod held at the waist pointing out over the water (~10 o'clock), the free hand on the butt; the rod
//     goes back to ~1 o'clock (the hand by the ear; the free hand lets go of the butt for the strokes: a one-handed
//     overhead cast, the free hand in front of the belly), a pause, a sharp forward stroke that stops at ~10 o'clock, the line
//     let go on the way (~11 o'clock): the bobber flies out on a ballistic arc and lands 12-15 m out; the rod comes down
//     to the waiting angle, the free hand goes to the crank and turns it once (the bail); small rod twitches while the
//     line waits; the bite: two nibbles (the bobber dips, the tip with it), the take; a sharp lift (the hook set, the
//     trunk back); then the fight: the rod lowered while the crank turns fast, lifted while it turns slowly (pumping),
//     three times, the fish coming in on the line; it is lifted out of the water and hangs under the tip;
//   - archery: side-on to a target 12 m off the bow hand's side (the feet on its line, the chest square to the camera,
//     the head turned to the target), the bow held low; per arrow: the draw hand takes an arrow from the hip quiver,
//     lifts it out, nocks it on the string; the bow arm comes up with the hand on the string, the string is drawn to the
//     anchor under the chin on the draw side with the draw elbow up at the arrow's height, the aim held 1-1.8 s; the
//     release: the hand springs back past the ear, the arrow flies (~55 m/s) into the target, the bow arm drops a
//     little and the bow tips forward; the draw hand swings down and forward to the quiver; 2-3 arrows.
// An arm whose solution flips between two frames away from the fast windows (the elbow jumping round with the hand
// barely moving: the shoulder near its gimbal) is eased across the flip after the solve (a few frames slerped).
// No mocap; ordinary timings (a spinning overhead cast's forward stroke ~0.25 s; a reel's 5:1 gear at ~2 turns/s; an
// archer's draw ~0.8 s, the aim 1-2 s, the draw hand's release travel ~15 cm in ~90 ms). Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir } from './fall.js';
import { addHead, feetOf, footSpot, pelvisOf, solveDoorFrame, type DFrame, type Step } from './door.js';
import { HandLine, Track, bestGrip, byPalm, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { handFrame, handPoint, type HandPt } from './groom.js';
import { handAxesFor } from './handtool.js';
import { ARCHERY_TARGET, BOW_HAND, CHORE_HAND, POND, ROD_HAND, bowNock, bowPt, bowRest, chinOf, crankKnob, quiverAt, rodPt } from './props.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** FB_DEBUG=1: log the arm solves that miss their goals (the solver's error, the hold, the swivel). */
const FB_DEBUG = ENV.FB_DEBUG === '1';
/** false = the old behaviour (the beats' picks; env HUMANOID_FISH=0 / HUMANOID_ARCHERY=0). */
export const FISHBOW_STAGING = { fish: ENV.HUMANOID_FISH !== '0', archery: ENV.HUMANOID_ARCHERY !== '0' };

export type FishBowKind = 'fish' | 'archery';
export interface FishBowSpec {
  kind: FishBowKind;
  /** The rod hand / the draw (string) hand. */
  side: 'l' | 'r';
}

// ---------- words ----------
const DET = '(?:a |an |the |his |her |their |my |your |some |that |this )?';
/** Look-alikes (removed before matching): fishing for compliments / answers, fish out of water, fish something out, fishy, fish food / tanks / sticks; a bow (greeting), take a bow, a bow tie, a violin bow, Cupid (and his shuffle), arrow keys, straight as an arrow. */
const NOT_FB: RegExp[] = [
  /\bfish(?:es|ed|ing)? for (?!(?:a |the |some )?(?:fish|trout|bass|salmon|carp|pike|perch|cod|tuna|marlin|catfish|dinner|supper|food)\b)\w+/,
  /\bfish(?:es|ed|ing)? (?:\w+ )?out\b|\bout of water\b|\bfishy\b|\bfish (?:tank|bowl|food|sticks?|and chips|market|face|lips|eye|net stockings)\b|\b(?:like|as) a fish\b|\bfish (?:in|out of) (?:a |the )?(?:barrel|bowl)\b/,
  /\bcupid\w*\b|\barrow keys?\b|\b(?:straight|quick|fast) as an arrow\b|\barrows? (?:sign|shape|pointing)\b/,
  /\b(?:take|takes|taking|took) (?:a |another |his |her |their )?bows?\b|\bbow ?ties?\b|\bbow (?:to|before|down|deeply|low|politely|your head|his head|her head|their heads?)\b|\bbows? (?:and|then) (?:curtsy|curtsey|wave)\w*\b/,
  /\b(?:violin|cello|fiddle|viola|bass) bows?\b|\bbow(?:s|ing)? (?:the |a )?(?:violin|cello|fiddle|viola|strings)\b/,
];
const FISH_W = new RegExp([
  `\\b(?:go|goes|going|went|gone) (?:\\w+ )?fishing\\b`,
  `\\bfish(?:es|ed|ing)? (?:with|using) ${DET}(?:fishing )?(?:rod|pole|line|reel)\\b`,
  `\\bfishing (?:rod|pole|line|reel|trip)\\b`,
  `\\bcast(?:s|ing)? (?:out )?${DET}(?:fishing )?(?:line|lure|rod|bait|hook|reel)\\b`,
  `\\breel(?:s|ed|ing)? in ${DET}(?:big |huge |giant |little |small )?(?:fish|catch|trout|bass|salmon|marlin|carp|pike|tuna|perch|catfish)\\b`,
  `\\b(?:catch|catches|catching|caught) ${DET}(?:big |huge |little |small )?(?:fish|trout|bass|salmon|carp|pike|perch|catfish)\\b`,
  `\\bfly[- ]?fish(?:ing)?\\b`,
  `^\\W*(?:fish|fishing)\\W*$`,
  `\\bfish(?:es|ing)? (?:in|at|from|off|on) ${DET}(?:lake|river|pond|stream|pier|dock|sea|ocean|boat|bank|shore|jetty)\\b`,
  `\\bangl(?:e|es|ing) for\\b|\\bangler\\b`,
].join('|'));
const ARCH_W = new RegExp([
  `\\bbows? and arrows?\\b`,
  `\\b(?:shoot|shoots|shooting|shot|fire|fires|firing|fired|loose|looses|loosing|loosed|release|releases|releasing|released|nock|nocks|nocking|nocked) ${DET}(?:\\w+ )?arrows?\\b`,
  `\\bdraw(?:s|ing|n)? (?:back )?${DET}(?:long ?|recurve |compound |hunting )?bow(?:string)?\\b`,
  `\\bdraw(?:s|ing|n)? (?:back )?${DET}bow ?string\\b`,
  `\\barchery\\b|\\barchers?\\b`,
  `\\baim(?:s|ing|ed)? ${DET}(?:long ?|recurve |compound |hunting )?bow\\b`,
  `\\b(?:shoot|shoots|shooting) (?:with )?${DET}(?:long ?|recurve |compound |hunting )?bow\\b`,
].join('|'));
/** Moving / seated / riding prompts: left to the router. */
const NOT_FB_CTX = /\b(?:sit(?:s|ting)?|seated|run(?:s|ning)?|jump\w*|danc\w*|robot\w*|horse\w*|swim\w*|ski\w*|surf\w*|boat\w*|kayak\w*|canoe\w*)\b/;

/** The fishing / archery a prompt names, or undefined. */
export function fishBowOf(text: string, hand?: string): FishBowSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim() || NOT_FB_CTX.test(s0)) return undefined;
  let s = s0;
  for (const re of NOT_FB) s = s.replace(new RegExp(re.source, 'g'), ' ');
  const hits: [FishBowKind, number][] = [];
  const at = (re: RegExp) => { const m = s.match(re); return m ? m.index ?? 0 : -1; };
  { const i = at(FISH_W); if (i >= 0) hits.push(['fish', i]); }
  { const i = at(ARCH_W); if (i >= 0) hits.push(['archery', i]); }
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b/.test(s0) || hand === 'left' ? 'l' : 'r';
  return { kind: hits[0][0], side };
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface FishBowBeat { beatIndex: number; budgetMs?: number }
export interface FishBowRun { spec: FishBowSpec; beats: FishBowBeat[] }

/** The run: every beat of the clip (the prompt names the work; it is the whole clip). */
export function fishBowRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): FishBowRun | undefined {
  if ((!FISHBOW_STAGING.fish && !FISHBOW_STAGING.archery) || !d.plan || !d.beats.length) return undefined;
  const hand = d.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right');
  const spec = fishBowOf(d.prompt, /\bleft\b/.test((d.prompt ?? '').toLowerCase()) ? hand : undefined);
  if (!spec || (spec.kind === 'fish' && !FISHBOW_STAGING.fish) || (spec.kind === 'archery' && !FISHBOW_STAGING.archery)) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function fishBowParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Fishing (ms, m, deg): the rod's angle from the vertical in the sagittal plane (+ forward: 10 o'clock = +60, 1
 * o'clock = -30) and the grip's spot (body frame: out to the rod side, up, ahead) at the waiting pose, the set, the
 * back cast's top, the forward stop, the follow-through, the hook set, the pump's top / bottom and the lift-out; the
 * back cast's and the forward stroke's durations, the line let go at `relAt` on the way forward; the bobber's flight
 * (its elevation, the cast's reach), the wait and its twitches, the bite, the pumps (the crank's turns per second
 * lowering / lifting), the fish hanging under the tip. Archery: the target's distance, the stance's step, the bow held
 * low, the phases' durations (the pick, the lift out of the quiver, the nock, the raise, the draw, the aim, the release,
 * the follow-through), the release's travel, the bow arm's drop and the bow's forward tip, the arrow's speed.
 */
export const FISHBOW = {
  blendIn: 450,
  fish: {
    wait: { th: 52, g: [0.17, 1.08, 0.33] as const },
    set: { th: 38, g: [0.18, 1.18, 0.29] as const, ms: 420 },
    back: { th: -30, g: [0.24, 1.68, 0.15] as const, ms: 640, pause: 90 },
    fwd: { th: 60, g: [0.19, 1.4, 0.42] as const, ms: 260, relAt: 0.64 },
    follow: { th: 68, g: [0.18, 1.3, 0.45] as const, ms: 380 },
    hook: { th: 8, g: [0.18, 1.45, 0.22] as const, ms: 220 },
    pumpLow: { th: 42, g: [0.17, 1.13, 0.34] as const, ms: 650, rev: 2.2 },
    pumpHigh: { th: 14, g: [0.18, 1.42, 0.24] as const, ms: 900, rev: 0.35 },
    lift: { th: 36, g: [0.2, 1.34, 0.36] as const, ms: 800 },
    splay: 0.1, elev: 25, reach: [12, 15] as const, drop: 0.35, waitMs: [1700, 2200] as const, twitch: 700, hang: 1.0, pumps: 3, land: 2.2, end: 1100,
  },
  bow: {
    dist: 12, step: 0.14, low: [0.27, 1.02, 0.36] as const, lowTip: 22,
    pick: 520, pickHold: 60, lift: 300, nock: 380, nockHold: 120, raise: 480, draw: 720, aim: [1000, 1150] as const, aim2: [1400, 1800] as const,
    rel: 90, relHold: 300, follow: 280, followHold: 320, lower: 420, end: 500,
    drop2: 250, pre: 0.7, preOut: 0.08, relBack: 0.15, relUp: 0.025, relOut: 0.035, drop: 0.05, tip: 12, speed: 55, twist: 0,
  },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
/** A goal frozen at its first call (a hold's start: the next move blends from where it was, not from a moving implement). */
const frozen = (fn: GoalFn): GoalFn => { let c: Goal | undefined; return (t, g) => (c ??= fn(t, g)); };
const FRAME_MS = 1000 / 30;
/** The stance's step (ms: after the blend-in, the weight shifted first). */
const STEP = [560, 960] as const;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const rotAbout = (v: Vector3, axis: Vector3, deg: number) => v.clone().applyQuaternion(new Quaternion().setFromAxisAngle(axis.clone().normalize(), deg * DEG));
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
/** A hand-terms direction in the world on a posed body. */
function handDir(g: FkResult, s: 'l' | 'r', e: readonly number[]): Vector3 {
  const F = handFrame(g, s);
  return F.palm.multiplyScalar(e[0]).addScaledVector(F.fingers, e[1]).addScaledVector(F.thumb, e[2]).normalize();
}

// ---------- the routine ----------
export interface FishBowKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold' }
export interface FishBowHeldRec { object: 'rod' | 'bow' | 'arrow' | 'quiver'; side: 'l' | 'r'; t0: number; t1: number; fb: Record<string, unknown> }
export interface FishBowEvents {
  /** Fishing: the back cast's top, the forward stop, the line let go, the bobber's landing, the bite, the hook set, the pumps' crank windows, the lift-out. */
  back?: [number, number]; fwd?: [number, number]; rel?: number; land?: number; bite?: number; hook?: number; reel?: [number, number][]; liftOut?: number;
  /** Fishing: the planned rod angles at the back / forward stops (deg from vertical, + forward) and the cast's reach (m). */
  thBack?: number; thFwd?: number; reach?: number;
  /** Archery: per arrow the pick, the nock, the draw [t0, t1], the release, the hit. */
  arrows?: { pick: number; nock: number; draw: [number, number]; rel: number; hit: number }[];
  /** The fast windows (the forward stroke, the hook set, the releases). */
  fast: [number, number][];
}
export interface FishBowRoutine {
  keys: FishBowKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The scenery (run frame): the pond (its near shore's centre) / the target (its centre on the floor, facing the archer). */
  seats: { kind: 'pond' | 'archery_target'; x: number; z: number; yaw: number; h: number }[];
  held: FishBowHeldRec[];
  events: FishBowEvents;
  /** Per key: the main hand's effector miss (m) where it holds its target (NaN = moving). */
  err: number[];
}
export interface FishBowInput { run: FishBowRun; from: JointPose; rest: JointPose; seed?: number }

/** The elbow swivel for a hold whose elbow should be up and behind (the draw arm): on target, the elbow at / above the arrow's height and on its line behind the nock. */
function drawGrip(j: JointPose, root: Root, goal: Goal, line: Vector3): Grip {
  let best = { sw: goal.sw, v: Infinity };
  for (let sw = -160; sw <= 160; sw += 10) {
    const gl = { ...goal, sw };
    const r = solveGoal(j, root, gl);
    const g = fkFull({ ...j, ...r.arm } as JointPose, root);
    const s = goal.side;
    const e = g.pos[`${s}_elbow`];
    const back = e.clone().sub(goal.pt);
    const ang = Math.acos(Math.max(-1, Math.min(1, back.clone().normalize().dot(line.clone().negate())))) / DEG;
    const top = g.pos.chest.clone().lerp(g.pos.neck, 0.4);
    const inT = (p: Vector3) => { const ab = top.clone().sub(g.pos.hips); const tt = Math.max(0, Math.min(1, p.clone().sub(g.pos.hips).dot(ab) / ab.lengthSq())); return Math.max(0, 0.16 - p.distanceTo(g.pos.hips.clone().addScaledVector(ab, tt))); };
    const v = r.err * 120 + Math.max(0, r.clash + 0.005) * 60 + inT(e) * 40 + Math.max(0, goal.pt.y - 0.03 - e.y) * 8 + Math.max(0, e.y - goal.pt.y - 0.1) * 4 + ang / 60;
    if (v < best.v) best = { sw, v };
  }
  return { roll: 0, sw: best.sw, tilt: 0, az: 0 };
}

export function fishBowRoutine(inp: FishBowInput): FishBowRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 4243);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  const lean = new Track(0), twist = new Track(0), pitch = new Track(0), lw = new Track(0.8);
  const lookPts: { t: number; p: Vector3 }[] = [];
  const steps: Step[] = [];
  const held: FishBowHeldRec[] = [];
  const ev: FishBowEvents = { fast: [] };
  const seats: FishBowRoutine['seats'] = [];
  const extraT: number[] = [];
  /** Hold names whose grip is searched for a high, in-line elbow (the draw arm) and the arrow's line for it. */
  const drawHolds = new Map<string, Vector3>();
  /** Hold names that share another hold's searched grip (the draw arm: the nock, the pre-draw and the anchor). */
  const gripAlias = new Map<string, string>();
  /** Holds whose grip is searched on the first frame (the draw arm's anchor, before the arm gets there). */
  let seed: (sd: 'l' | 'r') => [string, GoalFn] | undefined = () => undefined;
  /** Hold names whose goal carries its own swivel (no grip search). */
  const ownSw = new Set<string>();
  let total = 0;
  /** The order the hands are solved in (the second hand's goals read the first's solved implement). */
  let order: ['l' | 'r', 'l' | 'r'] = [spec.side, other(spec.side)];
  /** After the frames: builds the line / the arrows' flights from the solved keys. */
  let post: (keys: FishBowKey[]) => void = () => {};

  if (spec.kind === 'fish') {
    // ---- a spinning rod: the overhead cast, the wait, the bite, the hook set, the pumps, the lift-out ----
    const P = FISHBOW.fish;
    const s = spec.side, fs = other(s), k = k_(s);
    const th = new Track(P.wait.th), gx = new Track(P.wait.g[0]), gy = new Track(P.wait.g[1]), gz = new Track(P.wait.g[2]);
    const sw = new Track(20);
    const load = new Track(0.06);
    /** The rod's axis at angle a (deg from vertical, + forward; splayed out to the rod side) and its "below" (the reel's side). */
    const axisOf = (a: number) => V(k * P.splay, Math.cos(a * DEG), Math.sin(a * DEG)).normalize();
    const belowOf = (a: number, D: Vector3) => ortho(V(0, -Math.sin(a * DEG), Math.cos(a * DEG)), D);
    const to = (t0: number, t1: number, p: { th: number; g: readonly number[] }) => { th.to(t0, t1, p.th); gx.to(t0, t1, p.g[0]); gy.to(t0, t1, p.g[1]); gz.to(t0, t1, p.g[2]); };
    const gripAt = (t: number) => V(k * gx.at(t), gy.at(t), gz.at(t));
    const rodG: GoalFn = (t) => {
      const a = th.at(t), D = axisOf(a), W = belowOf(a, D);
      const A = handAxesFor(s, ROD_HAND.u, D, ROD_HAND.w, W);
      return { side: s, pt: gripAt(t), e: [...ROD_HAND.grip] as HandPt, fingers: A.f, palm: A.n, sw: sw.at(t) };
    };
    ownSw.add('rod');
    const hs = lines[s], hf = lines[fs];
    // the reel's crank: its turn rate (rev/s) windows, integrated below
    const crankW: [number, number, number][] = [];
    let t = 0;
    // the free hand from the side to the butt; the rod lifted to the set, aiming
    const pinch: HandPt = [...CHORE_HAND.pinch] as HandPt;
    const buttG: GoalFn = (_t, g) => {
      const uW = handDir(g, s, ROD_HAND.u), nW = handDir(g, s, [1, 0, 0]);
      const A = handAxesFor(fs, ROD_HAND.u, uW, [1, 0, 0], nW.clone().negate());
      return { side: fs, pt: handPoint(g, s, rodPt(-0.2)), e: [0.028, 0.068, 0] as HandPt, fingers: A.f, palm: A.n, sw: 20 };
    };
    let phi = (_t: number) => 0;
    const crankG: GoalFn = (tt, g) => {
      const nW = handDir(g, s, [1, 0, 0]), wW = handDir(g, s, ROD_HAND.w);
      return byPalm(fs, handPoint(g, s, crankKnob(phi(tt))), pinch, wW, nW.clone().negate(), 20);
    };
    /** The free hand off the rod for the cast's strokes (a one-handed overhead cast): in front of the belly, relaxed. */
    const freeG: GoalFn = () => byPalm(fs, V(-k * 0.06, 1.06, 0.26), [0, 0.06, 0.005], V(k * 0.5, -0.4, 0.75), V(k * 0.3, 0.2, -0.2), 20);
    const restG: GoalFn = () => byPalm(fs, V(-k * 0.2, 0.95, 0.12), [0, 0.06, 0.005], V(0, -1, 0.2), V(k, 0, 0), 20);
    hf.hold('rest0', 280, restG);
    hf.move('butt', 520, buttG);
    // (the free-side foot a little forward: the caster's stagger)
    steps.push({ s: fs, t0: STEP[0], t1: STEP[1], to: footSpot(C, fs, { x: 0, z: 0, yaw: 0 }, 0.13) });
    t = 700;
    to(t, t + P.set.ms, P.set);
    t += P.set.ms + 120;
    // the back cast: the hand up by the ear, the rod to ~1 o'clock; the trunk back and turned to the rod side
    const tB0 = t, tB1 = t + P.back.ms;
    to(tB0, tB1, P.back);
    lean.to(tB0, tB1, -4); twist.to(tB0, tB1, k * 8);
    load.to(tB0, tB1, 0.14);
    ev.back = [Math.round(tB0), Math.round(tB1)];
    t = tB1 + P.back.pause;
    // the forward stroke: sharp, stopping at ~10 o'clock; the line let go on the way (~11 o'clock)
    const tF0 = t, tF1 = t + P.fwd.ms;
    to(tF0, tF1, P.fwd);
    lean.to(tF0, tF1, 9); twist.to(tF0, tF1, -k * 5);
    load.to(tF0, tF0 + P.fwd.ms * 0.6, 0.55).to(tF0 + P.fwd.ms * 0.6, tF1 + 60, 0.04);
    const tRel = Math.round(tF0 + P.fwd.ms * P.fwd.relAt);
    ev.fwd = [Math.round(tF0), Math.round(tF1)];
    ev.rel = tRel;
    ev.thBack = P.back.th; ev.thFwd = P.fwd.th;
    ev.fast.push([Math.round(tF0 - 40), Math.round(tF1 + 120)]);
    to(tF1, tF1 + P.follow.ms, P.follow);
    // the bobber's flight: a ballistic arc out to the reach (the time from the planned tip; the arc from the solved one)
    const reach = rr(P.reach), lx = k * 0.25 + (R() - 0.5) * 1.2;
    ev.reach = r3(reach);
    const tipPlan = gripAt(tRel).add(axisOf(th.at(tRel)).multiplyScalar(ROD_HAND.len));
    const dist0 = Math.hypot(lx - tipPlan.x, reach - tipPlan.z);
    const Tf = Math.sqrt((2 * (tipPlan.y + dist0 * Math.tan(P.elev * DEG))) / 9.81) * 1000;
    const tLand = Math.round(tRel + Tf);
    ev.land = tLand;
    // down to the waiting angle, the free hand from the butt to the crank, the bail closed (a turn)
    const tLow = Math.max(tF1 + P.follow.ms + 150, tLand - 250);
    to(tLow, tLow + 600, P.wait);
    lean.to(tF1 + 200, tLow + 600, 2); twist.to(tF1 + 200, tLow + 600, 0);
    hf.hold('butt', Math.max(1, tB0 - 60 - hf.t), buttG);
    hf.move('free', 380, freeG);
    hf.hold('free', Math.max(1, tLow - hf.t), freeG);
    hf.move('crank', 480, crankG);
    const tBail = tLow + 560;
    crankW.push([tBail, tBail + 520, 1.9]);
    load.to(tBail, tBail + 520, 0.1);
    // the wait: small twitches of the tip
    t = tBail + 700;
    const tW1 = t + rr(P.waitMs);
    const twitches: number[] = [];
    for (let tw = t + 250; tw + 380 < tW1; tw += P.twitch + (R() - 0.5) * 160) {
      twitches.push(tw);
      th.to(tw, tw + 110, P.wait.th - 5).to(tw + 110, tw + 380, P.wait.th);
      load.to(tw, tw + 110, 0.2).to(tw + 110, tw + 380, 0.1);
    }
    // the bite: two nibbles (the tip dips with the bobber), the take
    const tBite = Math.max(tW1, (twitches[twitches.length - 1] ?? t) + 420);
    ev.bite = Math.round(tBite);
    let tb = tBite;
    for (let q = 0; q < 2; q++) {
      th.to(tb, tb + 90, P.wait.th + 6).to(tb + 90, tb + 260, P.wait.th + 1);
      load.to(tb, tb + 90, 0.42).to(tb + 90, tb + 260, 0.12);
      tb += 300 + R() * 80;
    }
    th.to(tb, tb + 130, P.wait.th + 10);
    load.to(tb, tb + 130, 0.75);
    const nibbles = [tBite, tBite + 300];
    // the hook set: a sharp lift, the trunk back
    const tH = tb + 190;
    to(tH, tH + P.hook.ms, P.hook);
    lean.to(tH, tH + P.hook.ms, -8);
    load.to(tH, tH + P.hook.ms, 1.0);
    ev.hook = Math.round(tH);
    ev.fast.push([Math.round(tH - 30), Math.round(tH + P.hook.ms + 100)]);
    // the fight: lowered while reeling fast, lifted while reeling slowly (pumping)
    t = tH + P.hook.ms + 160;
    ev.reel = [];
    for (let q = 0; q < P.pumps; q++) {
      const lo = P.pumpLow, hi = P.pumpHigh;
      to(t, t + lo.ms, lo);
      load.to(t, t + lo.ms, 0.55);
      lean.to(t, t + lo.ms, -3);
      crankW.push([t + 60, t + lo.ms, lo.rev]);
      ev.reel.push([Math.round(t + 60), Math.round(t + lo.ms)]);
      t += lo.ms;
      if (q === P.pumps - 1) break;
      to(t, t + hi.ms, hi);
      load.to(t, t + hi.ms, 0.9);
      lean.to(t, t + hi.ms, -7);
      crankW.push([t, t + hi.ms, hi.rev]);
      t += hi.ms;
    }
    // the lift-out: the rod up, the fish out of the water swinging in under the tip
    const tL = t + 60;
    to(tL, tL + P.lift.ms, P.lift);
    load.to(tL, tL + P.lift.ms, 0.62);
    lean.to(tL, tL + P.lift.ms, -2);
    crankW.push([tL, tL + P.lift.ms * 0.6, 0.8]);
    ev.liftOut = Math.round(tL);
    total = Math.round(tL + P.lift.ms + P.end);
    // the crank's angle: the windows' rates eased in / out, integrated (5 ms steps)
    {
      const n = Math.ceil(total / 5) + 1;
      const acc = new Float64Array(n);
      const rate = (tt: number) => { let v = 0; for (const [a, b, r] of crankW) { const e = Math.min(80, (b - a) / 3); v += r * ss((tt - a) / e) * (1 - ss((tt - (b - e)) / e)); } return v; };
      for (let i = 1; i < n; i++) acc[i] = acc[i - 1] + rate(i * 5) * 0.005 * 360;
      phi = (tt: number) => { const x = Math.max(0, Math.min(n - 1.001, tt / 5)); const i = Math.floor(x); return acc[i] + (acc[i + 1] - acc[i]) * (x - i); };
    }
    // the swivels: searched on the standing body at each phase's grip, then eased between
    {
      const sv0 = solveDoorFrame(C, { px: 0, pz: 0, hy: C.hyStand, yaw: 0, lean: 0, legs: feetOf(C, []).at(0), arms: { l: REST, r: REST } }, {});
      const rootL: Root = { x: 0, y: sv0.root.y, z: 0, yaw: 0 };
      const swOf = (tt: number) => bestGrip(sv0.joints, rootL, { ...rodG(tt, fkFull(sv0.joints, rootL)), sw: 20 }).sw;
      const pts: [number, number][] = [[0, swOf(0)], [tB0, swOf(tB0)], [tB1, swOf(tB1)], [tF1, swOf(tF1)], [tH + P.hook.ms, swOf(tH + P.hook.ms)], [tL + P.lift.ms, swOf(tL + P.lift.ms)]];
      sw.pts = [[0, pts[0][1]]];
      for (let i = 1; i < pts.length; i++) sw.to(pts[i - 1][0], pts[i][0], pts[i][1]);
    }
    hs.hold('rod', total + 1, rodG);
    if (hf.t < total) hf.hold('crank', total - hf.t + 1, crankG);
    // the gaze: out at the landing spot, the bobber, the fish
    lookPts.push({ t: 0, p: V(lx * 0.5, 0.2, reach * 0.6) }, { t: tRel, p: V(lx, 0.6, reach) }, { t: tLand, p: V(lx, 0, reach) });
    pitch.to(0, 600, 3);
    // the pond in front (the near shore's centre on the floor)
    seats.push({ kind: 'pond', x: 0, z: 0, yaw: 0, h: 0 });
    // the line and the fish from the solved rod tip
    post = (keys) => {
      const tipOf = (key: FishBowKey) => handPoint(fkFull(key.joints, key.root), s, rodPt(ROD_HAND.len));
      const tips = keys.map((key) => ({ t: key.tMs, p: tipOf(key) }));
      const tipAt = (tt: number) => { let i = 0; while (i + 1 < tips.length && tips[i + 1].t <= tt) i++; const a = tips[i], b = tips[Math.min(tips.length - 1, i + 1)]; return a.p.clone().lerp(b.p, b.t > a.t ? clamp01((tt - a.t) / (b.t - a.t)) : 0); };
      const tip0 = tipAt(tRel);
      const land = V(lx, 0.01, reach);
      const T = (tLand - tRel) / 1000;
      const vz = (land.z - tip0.z) / T, vx = (land.x - tip0.x) / T, vy = (land.y - tip0.y + 0.5 * 9.81 * T * T) / T;
      const fishAt0 = V(lx, -0.02, reach);
      const shore = V(k * 0.15, -0.02, POND.near + P.land - 1.2);
      const reel0 = phi(tH), reel1 = phi(tL);
      const rows: number[][] = [];
      const loadRows: number[][] = [];
      const crankRows: number[][] = [];
      const hangOf = (tt: number) => tipAt(tt - 70).add(V(0, -P.hang, 0)).add(V(Math.sin(tt / 230) * 0.05, 0, Math.cos(tt / 310) * 0.04));
      let tw = 0;
      for (const { t: tt } of tips) {
        let p: Vector3, slack = 0;
        if (tt < tRel) { p = tipAt(tt - 110).add(V(0, -P.drop, 0)); p.y = Math.max(0.04, p.y); }
        else if (tt < tLand) { const u = (tt - tRel) / 1000; p = tip0.clone().add(V(vx * u, vy * u - 0.5 * 9.81 * u * u, vz * u)); slack = 0.03; }
        else if (tt < tH) {
          // on the water: bobbing; each twitch draws it in a little; the nibbles dip it, the take pulls it under
          while (tw < twitches.length && twitches[tw] + 110 <= tt) tw++;
          p = land.clone().add(V(0, 0.004 * Math.sin(tt / 260), -0.22 * tw));
          for (const nb of nibbles) if (tt >= nb && tt < nb + 260) p.y -= 0.035 * Math.sin((Math.PI * (tt - nb)) / 260);
          if (tt >= tb) { const u = clamp01((tt - tb) / 180); p.y -= 0.07 * u; p.x += 0.15 * u; }
          slack = tt < tBail + 520 ? lerp(0.45, 0.14, clamp01((tt - tLand) / (tBail + 520 - tLand))) : 0.1;
        } else if (tt < tL) {
          // the fish comes in with the line reeled, fighting side to side
          const u = clamp01((phi(tt) - reel0) / Math.max(1, reel1 - reel0));
          const ww = Math.sin((tt - tH) / 380) * 0.5 * (1 - u * 0.6);
          p = fishAt0.clone().add(V(0.15, -0.07, -0.22 * twitches.length)).lerp(shore, u).add(V(ww, 0.015 * Math.sin(tt / 70), 0));
          slack = 0;
        } else {
          // lifted out: from the water up under the tip, then hanging and swinging
          const u = ss((tt - tL) / (P.lift.ms * 0.85));
          const from = shore.clone();
          p = from.lerp(hangOf(tt), u);
          p.y += Math.sin(Math.PI * u) * 0.15;
          slack = 0;
        }
        rows.push([Math.round(tt), r3(p.x), r3(p.y), r3(p.z), r3(slack)]);
        loadRows.push([Math.round(tt), r3(load.at(tt))]);
        crankRows.push([Math.round(tt), Math.round(phi(tt) * 10) / 10]);
      }
      held.push({ object: 'rod', side: s, t0: 0, t1: -1, fb: { line: rows, load: loadRows, crank: crankRows, fish: Math.round(tH) } });
    };
  } else {
    // ---- a recurve bow: side-on, the arrow from the quiver, nocked, raised, drawn to the anchor, aimed, loosed ----
    const P = FISHBOW.bow;
    const d = spec.side, b = other(d), kb = k_(b), kd = k_(d);
    const T = V(kb, 0, 0);
    order = [b, d];
    const tgt = V(kb * P.dist, ARCHERY_TARGET.y, 0.05);
    seats.push({ kind: 'archery_target', x: kb * P.dist, z: 0.05, yaw: -kb * 90, h: ARCHERY_TARGET.y });
    // the bow-side foot out toward the target: the feet on its line, shoulder width
    steps.push({ s: b, t0: STEP[0], t1: STEP[1], to: { ...footSpot(C, b, { x: 0, z: 0, yaw: 0 }), x: footSpot(C, b, { x: 0, z: 0, yaw: 0 }).x + kb * P.step } });
    const hb = lines[b], hd = lines[d];
    const pinch: HandPt = [...CHORE_HAND.pinch] as HandPt;
    // the bow hand: low in front (the bow upright, tipped toward the target), up on the aim (the arrow from the anchor
    // level to the target), dropped and tipped forward after the release
    const bowGoal = (pt: Vector3, up: Vector3, face: Vector3, sw = 20): Goal => {
      const A = handAxesFor(b, BOW_HAND.u, up, BOW_HAND.face, face);
      const o = { side: b, pt, e: [...BOW_HAND.grip] as HandPt, fingers: A.f, palm: A.n, sw };
      return o;
    };
    const upLow = V(kb * Math.sin(P.lowTip * DEG), Math.cos(P.lowTip * DEG), 0);
    const lowG: GoalFn = () => bowGoal(V(kb * P.low[0], P.low[1], P.low[2]), upLow, ortho(T.clone().add(V(0, 0, 0.25)), upLow));
    const aimPt = (g: FkResult, aimUp: number) => {
      const N = chinOf(g, d);
      // the grip: the draw length out along the target line from the anchor, the rest at the anchor's height (+ the aim)
      const dir = T.clone().add(V(0, Math.tan(aimUp * DEG), 0)).normalize();
      return N.clone().addScaledVector(dir, BOW_HAND.draw).add(V(0, -BOW_HAND.rest, 0));
    };
    let aimUp = 1.5;
    const aimG: GoalFn = (_t, g) => bowGoal(aimPt(g, aimUp), V(0, 1, 0), T);
    const tipAxis = new Vector3().crossVectors(V(0, 1, 0), T).normalize();
    const followG: GoalFn = (_t, g) => bowGoal(aimPt(g, aimUp).add(V(0, -P.drop, 0)).addScaledVector(T, 0.02), rotAbout(V(0, 1, 0), tipAxis, P.tip), rotAbout(T, tipAxis, P.tip));
    // the draw hand: on the quiver's nocks, the arrow lifted out, the hook on the string at brace, at the anchor, the release
    const handOn = (pt: Vector3, fingers: Vector3, palm: Vector3, e: HandPt = [...BOW_HAND.hook] as HandPt): Goal => byPalm(d, pt, e, fingers, palm, 20);
    const quiverG: GoalFn = (_t, g) => { const q = quiverAt(g, d); return handOn(q.mouth.clone().addScaledVector(q.axis, 0.075), q.axis.clone().negate(), V(-kd, 0, 0.2), pinch); };
    const liftG: GoalFn = (_t, g) => { const q = quiverAt(g, d); return handOn(q.mouth.clone().addScaledVector(q.axis, 0.46).add(V(0, 0, 0.12)), V(0, -0.6, 0.8), V(-kd, 0, 0), pinch); };
    const stringG: GoalFn = (_t, g) => handOn(handPoint(g, b, bowNock()), T.clone().add(V(0, 0, 0.35)).normalize(), V(0, 0, -1));
    /** The pre-draw: the string drawn part way as the bow comes up (the full arm can't reach the string at brace on the aim). */
    const preG: GoalFn = (_t, g) => handOn(aimPt(g, aimUp).add(V(0, BOW_HAND.rest + BOW_HAND.nockUp, 0)).addScaledVector(T, -BOW_HAND.brace).lerp(chinOf(g, d), P.pre).add(V(0, 0, P.preOut)), T.clone().add(V(0, 0, 0.3)).normalize(), V(0, 0, -1));
    const anchorG: GoalFn = (tt, g) => handOn(chinOf(g, d).add(V(0, 0.0015 * Math.sin(tt / 170), 0.001 * Math.sin(tt / 230))), T, V(0, 0, -1));
    const relG: GoalFn = (_t, g) => handOn(chinOf(g, d).addScaledVector(T, -P.relBack).add(V(0, P.relUp, P.relOut)), T.clone().add(V(0, -0.15, 0.25)), V(0, -0.25, -1));
    /** The hand down out to the side (the way back from the ear to the quiver / the rest). */
    const dropG: GoalFn = (_t, g) => byPalm(d, chinOf(g, d).addScaledVector(T, -P.relBack - 0.04).add(V(0, -0.1, 0.3)), [0, 0.06, 0.005], V(0, -0.5, 0.8), V(-kd, 0, 0.2), 20);
    const restD: GoalFn = () => byPalm(d, V(kd * 0.2, 0.93, 0.1), [0, 0.06, 0.005], V(0, -1, 0.15), V(-kd, 0, 0), 20);
    drawHolds.set('anchor', T);
    drawHolds.set('rel', T);
    drawHolds.set('pre', T);
    drawHolds.set('string', T);
    // the schedule (both lines kept in step)
    const nArrows = R() < 0.5 ? 3 : 2;
    const arrows: NonNullable<FishBowEvents['arrows']> = [];
    hb.hold('low0', 250, () => bowGoal(V(kb * 0.22, 0.92, 0.12), upLow, ortho(T.clone().add(V(0, 0, 0.25)), upLow)));
    hb.move('low', 600, lowG);
    hd.hold('rest0', 300, restD);
    const holdTo = (L: HandLine, name: string, tt: number, fn: GoalFn) => { if (tt > L.t + 0.5) L.hold(name, tt - L.t, fn); };
    for (let i = 0; i < nArrows; i++) {
      const last = i === nArrows - 1;
      // the pick: the hand to the quiver, an arrow out, onto the string (the bow held low)
      if (i > 0) hd.move('drop', P.drop2, dropG);
      hd.move('quiver', i > 0 ? P.pick - 140 : P.pick, quiverG, P.pickHold);
      const pick = hd.t - P.pickHold * 0.5;
      hd.move('lift', P.lift, liftG);
      const out = hd.t;
      hd.move('string', P.nock, stringG);
      hd.hold('string', P.nockHold, frozen(stringG));
      const nock = hd.t - P.nockHold;
      holdTo(hb, 'low', hd.t, lowG);
      // the raise: the bow arm up with the hand on the string
      const tR = hd.t;
      aimUp = 1.5;
      hb.move('aim', P.raise, aimG);
      hd.move('pre', P.raise, preG);
      // the draw to the anchor
      const tD = hd.t;
      hd.move('anchor', P.draw, anchorG);
      const tA = hd.t;
      const aim = rr(nArrows === 3 ? P.aim : P.aim2);
      hd.hold('anchor', aim, anchorG);
      const tr = Math.round(hd.t);
      holdTo(hb, 'aim', tr, aimG);
      // the release: the hand back past the ear, the bow arm's follow-through
      hd.move('rel', P.rel, relG, P.relHold);
      hb.move('follow', P.follow, followG, P.followHold);
      ev.fast.push([tr - 35, tr + P.rel + 130]);
      extraT.push(tr);
      arrows.push({ pick: Math.round(pick), nock: Math.round(nock), draw: [Math.round(tD), Math.round(tA)], rel: tr, hit: tr });
      (arrows[i] as { out?: number }).out = Math.round(out);
      lookPts.push({ t: pick - 300, p: tgt.clone() }, { t: tR - 150, p: tgt.clone() });
      if (!last) hb.move('low', P.lower, lowG);
      void tR;
    }
    // the end: the bow lowered, the draw hand down
    const tEnd0 = Math.max(hb.t, hd.t) + (nArrows < 3 ? 200 : 0);
    holdTo(hb, 'follow', tEnd0, followG);
    holdTo(hd, 'rel', tEnd0, relG);
    if (nArrows < 3) {
      hb.move('low', 600, lowG);
      hd.move('drop', 350, dropG);
      hd.move('rest', 450, restD);
    }
    total = Math.round(Math.max(hb.t, hd.t) + P.end);
    holdTo(hb, nArrows < 3 ? 'low' : 'follow', total + 1, nArrows < 3 ? lowG : followG);
    holdTo(hd, nArrows < 3 ? 'rest' : 'rel', total + 1, nArrows < 3 ? restD : relG);
    ev.arrows = arrows;
    // the trunk turned a little toward the target, upright; the head on the target (the first look the bow on the way up)
    twist.to(300, 900, kb * P.twist);
    lean.to(0, 600, 1);
    lw.to(0, 500, 0.95);
    lookPts.push({ t: 0, p: tgt.clone() });
    // the arrows' flights from the solved release (the nock and the rest as solved), into the target
    post = (keys) => {
      const fkAt = (tt: number) => { let best = keys[0]; for (const key of keys) if (Math.abs(key.tMs - tt) < Math.abs(best.tMs - tt)) best = key; return fkFull(best.joints, best.root); };
      const draws: number[][] = [];
      const picks: number[] = [];
      for (const a of arrows) {
        const g = fkAt(a.rel);
        const N0 = handPoint(g, d, BOW_HAND.hook);
        const rest0 = handPoint(g, b, bowRest());
        const dir0 = rest0.clone().sub(N0).normalize();
        const v0 = dir0.clone().multiplyScalar(P.speed);
        const plane = P.dist - ARCHERY_TARGET.d / 2 + 0.1;
        const rows: number[][] = [];
        let hit = a.rel;
        for (let q = 0; q <= 60; q++) {
          const u = q * 0.01;
          const v = v0.clone().add(V(0, -9.81 * u, 0));
          const nk = N0.clone().addScaledVector(v0, u).add(V(0, -0.5 * 9.81 * u * u, 0));
          const tipX = (nk.x + v.clone().normalize().x * BOW_HAND.arrow) * kb;
          rows.push([Math.round(a.rel + u * 1000), r3(nk.x), r3(nk.y), r3(nk.z), r3(v.x / v.length()), r3(v.y / v.length()), r3(v.z / v.length())]);
          if (tipX >= plane) { hit = Math.round(a.rel + u * 1000); break; }
        }
        a.hit = hit;
        rows.push([total + 1000, ...rows[rows.length - 1].slice(1)]);
        held.push({ object: 'arrow', side: d, t0: a.pick, t1: -1, fb: { pick: a.pick, out: (a as { out?: number }).out, nock: a.nock, rel: a.rel, path: rows, bow: b } });
        draws.push([a.nock, a.rel]);
        picks.push(a.pick);
      }
      held.unshift({ object: 'bow', side: b, t0: 0, t1: -1, fb: { draw: draws, hand: d } }, { object: 'quiver', side: d, t0: 0, t1: -1, fb: { picks } });
    };
  }

  // ---------- frames ----------
  total = Math.max(total, 1500);
  const keys: FishBowKey[] = [];
  const errs: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, bb) => a + (bb.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const bb of run.beats) { const a = (acc / tot) * total; acc += bb.budgetMs ?? 1500; beatMs.set(bb.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [bb, [a, z]] of beatMs) if (tt >= a && tt < z) return bb; return run.beats[run.beats.length - 1].beatIndex; };
  lookPts.sort((a, b2) => a.t - b2.t);
  const lookAtT = (t: number): Vector3 | undefined => {
    if (!lookPts.length) return undefined;
    let i = 0;
    for (let q = 0; q < lookPts.length; q++) if (lookPts[q].t <= t) i = q;
    const a = lookPts[i], b2 = lookPts[i + 1];
    if (b2) return a.p.clone().lerp(b2.p, ss((t - a.t) / Math.max(1, b2.t - a.t)));
    return a.p.clone();
  };
  const feet = feetOf(C, steps);
  // the weight onto the standing foot before the step's lift, kept there until the foot is down
  const shift: [number, number, number][] = [];
  for (const st of steps) {
    const o = other(st.s), c = C.foot[o];
    shift.push([st.t0 - 260, 0, 0], [st.t0, c.x * 0.72, c.z * 0.72], [st.t0 + (st.t1 - st.t0) * 0.7, c.x * 0.66, c.z * 0.66]);
  }
  const pel = pelvisOf(C, feet, shift);
  const times = new Set<number>();
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 0; i <= nF; i++) times.add(Math.round(Math.min(total, i * FRAME_MS)));
  for (const x of extraT) if (x > 0 && x < total) times.add(x);
  const ts = [...times].sort((a, b2) => a - b2);
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b2: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b2), x));
  for (const [i, tt] of ts.entries()) {
    const lv = lean.at(tt);
    const look = lookAtT(tt);
    const F: DFrame = { px: pel.x(tt), pz: pel.z(tt) - 0.0022 * lv, hy: C.hyStand - 0.012 * ss(tt / 500), yaw: 0, lean: lv, twist: twist.at(tt), legs: feet.at(tt), arms: { l: REST, r: REST }, ...(look ? { look: { pt: look, w: lw.at(tt) } } : {}) };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: V(gl.pt.x - root.x, gl.pt.y, gl.pt.z - root.z) });
    for (const [oi, sd] of order.entries()) {
      if (!lines[sd].segs.length) continue;
      if (oi > 0) g = fkFull(j, root);
      if (i === 0) { const sg = seed(sd); if (sg) { const gl = loc(sg[1](0, g)); grips.set(`${sd}:${sg[0]}`, drawGrip(j, rootL, gl, drawHolds.get(sg[0]) ?? V(1, 0, 0))); } }
      const fix = (name: string, goal: Goal): Goal => {
        const nm0 = name.includes('@') ? name.split('@')[1] : name;
        const nm = gripAlias.get(nm0) ?? nm0;
        if (ownSw.has(nm)) return goal;
        const key = `${sd}:${nm}`;
        let c = grips.get(key);
        if (!c) { const dl = drawHolds.get(nm); c = dl && sd !== order[0] ? drawGrip(j, rootL, loc(goal), dl) : bestGrip(j, rootL, loc(goal)); grips.set(key, c); }
        return gripped(goal, c);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal), moving = at0.moving;
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      // a long implement (the rod's tip far from the wrist): an orientation past the wrist's range is eased toward the one reached (handtool.ts)
      if (r.err > 0.004) {
        let gl = goal;
        for (let it = 0; it < 5 && r.err > 0.004; it++) {
          const hf2 = handFrame(fkFull({ ...j, ...r.arm } as JointPose, rootL), sd);
          gl = { ...gl, fingers: gl.fingers.clone().lerp(hf2.fingers, 0.85).normalize(), palm: gl.palm.clone().lerp(hf2.palm, 0.85).normalize() };
          const r2 = solveGoal(j, rootL, gl, r.arm[`${sd}_wrist`] as Euler);
          if (r2.err < r.err) r = r2; else break;
        }
      }
      for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (oi === 0 && !moving) e = Math.round(r.err * 10000) / 10000;
      if (FB_DEBUG && Math.round(tt) % 100 < 34) console.log(`fb ${Math.round(tt)} ${sd} ${at0.goal.side} err ${(r.err * 100).toFixed(1)}cm ${moving ? 'move' : 'hold'} sw ${goal.sw.toFixed(0)} el ${r.arm[`${sd}_elbow`]?.[0].toFixed(0)} seg ${lines[sd].segs.find((x) => tt >= x.t0 && tt < x.t1)?.name ?? '-'}`);
    }
    addHead(j, { pitch: pitch.at(tt) });
    let out = j;
    if (tt < FISHBOW.blendIn) {
      out = { ...j } as JointPose;
      const w = ss(tt / FISHBOW.blendIn);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: tt, joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    errs.push(e);
  }
  // an arm whose solution flips between two frames (the elbow jumping round with the hand barely moving: the shoulder
  // near its gimbal) is eased across the flip: its joints slerped over the frames around it (the hand off its target by
  // a centimetre or two for ~0.2 s), never inside a fast window (a release, a stroke: the arm really moves)
  for (const sd of ['l', 'r'] as const) {
    const pos = keys.map((key) => { const g = fkFull(key.joints, key.root); return { e: g.pos[`${sd}_elbow`].clone(), w: g.pos[`${sd}_wrist`].clone() }; });
    for (let i = 1; i < keys.length; i++) {
      const tt = keys[i].tMs;
      if (ev.fast.some(([a, z]) => tt >= a - 40 && tt <= z + 40)) continue;
      const de = pos[i].e.distanceTo(pos[i - 1].e), dw = pos[i].w.distanceTo(pos[i - 1].w);
      if (de < 0.07 || de < 2.2 * dw) continue;
      const a = Math.max(0, i - 4), z = Math.min(keys.length - 1, i + 3);
      const ka = keys[a], kz = keys[z];
      for (let q = a + 1; q < z; q++) {
        const u = ss((keys[q].tMs - ka.tMs) / Math.max(1, kz.tMs - ka.tMs));
        const jj = { ...keys[q].joints } as JointPose;
        for (const nm of ARM_J[sd]) jj[nm] = slerpE(ka.joints[nm], kz.joints[nm], u);
        keys[q] = { ...keys[q], joints: jj };
      }
      i = z;
    }
  }
  post(keys);
  return { keys, durationMs: Math.round(total), beatMs, seats, held, events: ev, err: errs };
}

/** A staged fishing / archery run of the clip (clip.fishbow, compile.ts; absolute ms): its window, kind and main hand, its events; fast = the forward stroke, the hook set and the releases (the judge's fast windows). */
export interface ClipFishBow {
  kind: FishBowKind; side: 'l' | 'r'; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  fast: [number, number][];
  cast?: { back: [number, number]; fwd: [number, number]; rel: number; land: number; bite: number; hook: number; liftOut: number };
  arrows?: { pick: number; nock: number; draw: [number, number]; rel: number; hit: number }[];
}
export { bowPt };
