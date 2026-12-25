// One-handed tool work (docs/handtool.md): "vacuum the floor" (and "vacuum the carpet", "hoover") and "hammer a nail"
// (and "hammer nails into a board", "build a birdhouse") are staged for the whole clip, solved per frame, with the tool
// drawn in the hand (props.ts HANDTOOL_HAND: an upright vacuum by its handle bar, a claw hammer by its grip) and, for
// the hammer, a workbench with a board and a nail that sinks with each blow (props.ts WORKBENCH).
//
// Why (audit 1223g, out/audit-1223g; out/vachammer/before seeds 5501-5506): tool.ts stages two-handed shaft tools
// (a broom, a mop, a rake, a shovel, a roller, the oars); nothing held a one-handed tool or struck anything. The router
// staged "vacuum the floor" as a lean with one or both arms held out (reach_forward): no handle, no push-pull, no
// vacuum and no travel. "hammer a nail" was one arm raised overhead (raise_overhead) or a shrug, and a reach with the
// other: no repeated strikes, no hammer, no nail.
//
// Why a sibling of tool.ts and not tool.ts itself: tool.ts's solve is two palms on a shaft at a fixed heading. Here one
// hand holds the tool rigidly (its pose is the hand's), the vacuum's run turns round at the end of its lane, and the
// hammer's head must land on a point. The body is chores.ts's / phone.ts's: door.ts's standing body model
// (solveDoorFrame: fall.solveBody with the feet planted or stepping, the trunk leaning / turning, the heading turning
// with the steps) and table.ts's hand solve (solveGoal: a point of the held tool on its target with the hand's full
// orientation given, the elbow's swivel searched once per hold, the miss fed back):
//   - vacuum: the hand on the handle bar, the nozzle on the floor (the tool point in the hand is the nozzle's contact:
//     the solve lands it on the floor, the hand where the handle's length puts it); long push / pull strokes (~0.6 m
//     of floor each, ~1.3 s a cycle) with a lunge (the pelvis forward over the bent front knee, the back heel up, the
//     trunk leaning into the push), a step pair along the lane on each pull, the strokes fanned a little left / right,
//     a three-step 180 deg turn onto the next lane at its end and two more strokes back; the free arm hangs;
//   - hammer: standing at a workbench, the free hand pinches the nail upright on the board, two small taps from the
//     wrist set it, the free hand pulls back onto the board, then 5-7 full blows from the elbow and the wrist (the
//     wrist cocked on the backswing, uncocking late into the blow), the face on the nail's head at each contact with a
//     small rebound; the nail sinks with each blow until it is nearly flush.
// No mocap; ordinary timings (vacuum strokes ~0.8 Hz; hammer blows ~1.3 Hz, the downswing ~0.2 s, the face at ~5 m/s:
// self-paced nailing runs at ~1-2 Hz, Petrič et al. 2017, Front. Comput. Neurosci. 11:45). Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir } from './fall.js';
import { addHead, feetOf, footSpot, pelvisOf, solveDoorFrame, type DFrame, type Step } from './door.js';
import { HandLine, Track, bestGrip, byPalm, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, handFrame as handFrameOf, type HandPt } from './groom.js';
import { CHORE_HAND, HANDTOOL_HAND, WORKBENCH, type PrepFood, type PrepSeatLike } from './props.js';
import { isPrepKind, prepOf, prepRoutine, type PrepKind } from './prep.js';
import { isStrollKind, strollOf, strollRoutine, type StrollEvents, type StrollKind } from './stroll.js';
import type { StrollPropLike } from './props.js';
import { isWalkStyleKind, walkStyleOf, walkStyleRoutine, type WalkStyleEvents, type WalkStyleKind } from './walkstyle.js';
import { isOutdoorKind, outdoorOf, outdoorRoutine, type OutdoorEvents, type OutdoorKind } from './outdoor.js';
import { craftOf, craftRoutine, isCraftKind, type CraftEvents, type CraftKind } from './craft.js';
import type { CraftSeatLike } from './craftprops.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks; env HUMANOID_TOOL_V2=0; one kind alone: HUMANOID_VACUUM=0 / HUMANOID_HAMMER=0). */
export const HANDTOOL_STAGING = { on: ENV.HUMANOID_TOOL_V2 !== '0', vacuum: ENV.HUMANOID_VACUUM !== '0', hammer: ENV.HUMANOID_HAMMER !== '0' };

/** The kinds (chop / knead / saw: prep.ts, docs/prep.md; cart / stroller / dog: stroll.ts, docs/stroll.md; pancake / canvas / pool: craft.ts, docs/craft.md; riding on this run). */
export type HandToolKind = 'vacuum' | 'hammer' | PrepKind | StrollKind | WalkStyleKind | OutdoorKind | CraftKind;
export interface HandToolSpec {
  kind: HandToolKind;
  /** The tool hand. */
  side: 'l' | 'r';
  /** chop: the food drawn (prep.ts). */
  food?: PrepFood;
  /** walkstyle.ts: a hobble (the limp's hand on the thigh throughout); the side named in the words (the limp's injured leg). */
  hobble?: boolean; named?: boolean;
  /** outdoor.ts: rain in the words (the umbrella), the phone in one hand (the texting walk). */
  rain?: boolean; one?: boolean;
}

// ---------- words ----------
/** Look-alikes (removed before matching): a vacuum seal / pack / tube, in a vacuum, a power vacuum, the Hoover Dam; hammer it home / out a deal, hammered (drunk), MC Hammer, the hammer throw, hammer curls / toe / time, a sledge / jack hammer; nail it / the interview. */
const NOT_HT: RegExp[] = [
  /\bvacuum[- ]?(?:seal\w*|pack\w*|sealer|tubes?|pumps?|chambers?|flasks?|bottles?|cleaner salesm[ae]n)\b/,
  /\b(?:in|into|like|from|of) (?:a |the )?(?:total |complete |perfect )?vacuum\b/,
  /\b(?:power|political|leadership|moral|emotional) vacuum\b/,
  /\bvacuum (?:of|in) (?:space|power|leadership)\b/,
  /\bhoover dam\b|\b(?:j\.? ?edgar|herbert|president) hoover\b/,
  /\bhammer(?:s|ed|ing)? (?:it|that|this|the (?:point|message|lesson)) home\b|\bhammer(?:s|ed|ing)? (?:\w+ )?home (?:the|a|that|this)\b/,
  /\bhammer(?:s|ed|ing)? out\b/,
  /\b(?:get|gets|getting|got|gotten|was|were|is|be|being|totally|so|completely|absolutely) hammered\b|\bhammered (?:drunk|again|last night|at (?:the|a) (?:party|bar|pub))\b/,
  /\bm\.?c\.? hammer\b|\bhammer (?:time|dance|pants)\b|\bcan'?t touch this\b/,
  /\bhammer[- ]?(?:throw\w*|curls?|toes?|heads? shark|sharks?|strength curls?)\b/,
  /\b(?:sledge|jack|sledge-|jack-)hammer\w*\b/,
  /\bnail(?:s|ed|ing)? (?:it|that|this|the (?:interview|audition|test|exam|landing|routine|shot|pitch|presentation|performance|dance|move|jump|trick|part|role|look))\b/,
  /\bnail(?:s|ed|ing)? (?:\w+ )?(?:polish|art|salon|file|clippers?|biting)\b|\b(?:finger|toe)nails?\b|\bpaint(?:s|ed|ing)? (?:\w+ )?nails\b/,
];
const VAC_W = /\b(?:vacuum(?:s|ed|ing)?|hoover(?:s|ed|ing)?)\b/;
const HAM_W = /\bhammer(?:s|ed|ing)?\b/;
/** A hammer swung at something (or alone): a nail, a board, wood, a post, a frame; with / swing / use a hammer. */
const HAM_OBJ = /\bhammer(?:s|ed|ing)?\b[^.;]{0,30}\b(?:nails?|boards?|planks?|wood|timber|posts?|stakes?|pegs?|frames?|shelf|shelves|fence|deck|roof|birdhouse|tacks?|hooks?|bench|table|box)\b|\b(?:with|swing\w*|use\w*|pick\w* up|grab\w*|hold\w*|wield\w*) (?:a|the|his|her|their|your|my) hammer\b|^\W*hammer(?:ing)?\W*$|\bhammer(?:s|ing)? away\b/;
const NAIL_V = /\bnail(?:s|ed|ing)? (?:\w+ )?(?:boards?|planks?|wood|pieces of wood|frames?|shelf|shelves|signs?|fence|deck|together|into (?:a |the )?(?:board|wall|wood|plank))\b|\b(?:drive|drives|driving|drove|pound|pounds|pounding|pounded|bang|bangs|banging|banged|knock|knocks|knocking|knocked) (?:in |a |the |some )?(?:\w+ )?nails?\b/;
const BIRD_W = /\b(?:build\w*|built|mak\w*|made|nail\w* together) (?:a |the )?(?:bird ?house|birdhouse|nest ?box|wooden box|crate|doghouse)\b/;
/** Moving / seated / riding prompts: left to the router. */
const NOT_HT_CTX = /\b(?:sit(?:s|ting)?|seated|run(?:s|ning)?|jump\w*|danc\w*|robot\w*)\b/;

/** The one-handed tool work a prompt names, or undefined. */
export function handToolOf(text: string, hand?: string): HandToolSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim() || NOT_HT_CTX.test(s0)) return undefined;
  let s = s0;
  for (const re of NOT_HT) s = s.replace(new RegExp(re.source, 'g'), ' ');
  const hits: [HandToolKind, number][] = [];
  const at = (re: RegExp) => { const m = s.match(re); return m ? m.index ?? 0 : -1; };
  { const i = at(VAC_W); if (i >= 0) hits.push(['vacuum', i]); }
  { const i = HAM_OBJ.test(s) ? at(HAM_W) : NAIL_V.test(s) ? at(NAIL_V) : BIRD_W.test(s) ? at(BIRD_W) : -1; if (i >= 0) hits.push(['hammer', i]); }
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b/.test(s0) || hand === 'left' ? 'l' : 'r';
  return { kind: hits[0][0], side };
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface HandToolBeat { beatIndex: number; budgetMs?: number }
export interface HandToolRun { spec: HandToolSpec; beats: HandToolBeat[] }

/** The run: every beat of the clip (the prompt names the work; it is the whole clip, as a chore). */
export function handToolRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): HandToolRun | undefined {
  if (!d.plan || !d.beats.length) return undefined;
  const hand = d.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right');
  const hd = /\bleft\b/.test((d.prompt ?? '').toLowerCase()) ? hand : undefined;
  const spec0 = HANDTOOL_STAGING.on ? handToolOf(d.prompt, hd) : undefined;
  if (spec0 && ((spec0.kind === 'vacuum' && !HANDTOOL_STAGING.vacuum) || (spec0.kind === 'hammer' && !HANDTOOL_STAGING.hammer))) return undefined;
  // none of the vacuum / hammer words: the kitchen prep and the saw (prep.ts; each its own switch)
  // (then a cart / a stroller / a dog walked: stroll.ts; each its own switch)
  // (the stroll's hand, the leash's: also as the beats' phrases name it, "a leash in the left hand")
  const phr = (d.plan.beats ?? []).map((b) => b.phrase ?? '').join(' ').toLowerCase();
  const sd = hd ?? (/\bleft hand\b/.test(phr) && !/\bright hand\b/.test(phr) ? 'left' : undefined);
  // (then a walking style: a tightrope, a runway, a limp, a zombie: walkstyle.ts; each its own switch)
  // (then an outdoor prop: an umbrella, a kite, a snowman, texting on a walk: outdoor.ts; each its own switch)
  // (then hand work at a waist-high surface: pancakes in a pan, a canvas on an easel, pool: craft.ts; each its own switch)
  const spec: HandToolSpec | undefined = spec0 ?? (prepOf(d.prompt, hd) as HandToolSpec | undefined) ?? (strollOf(d.prompt, sd) as HandToolSpec | undefined) ?? (walkStyleOf(d.prompt) as HandToolSpec | undefined) ?? (outdoorOf(d.prompt, hd) as HandToolSpec | undefined) ?? (craftOf(d.prompt, hd) as HandToolSpec | undefined);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function handToolParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Vacuum (ms, m, deg): a push (the handle forward, the lunge) and a pull per cycle; the hand's grip (the body frame:
 * out to its side, up, ahead of the pelvis) at the stroke's near / far ends, the lunge's pelvis travel and dip, the
 * trunk's lean; 4-5 strokes down the lane, a step pair of `stride` on each pull but the last, the turn (three step
 * pairs of 60 deg round a pivot `lane / 2` to the free side), 2 strokes back. Hammer: the taps (small, from the wrist)
 * and the blows (from the elbow and the wrist): the elbow's swing up `a` and the wrist's cock `b` (deg), the backswing,
 * the pause at the top, the downswing (ms) and its profile (the swing angle goes as 1 - u^p: fastest at contact); the
 * rebound (deg, ms); the nail's sink per tap (m).
 */
export const HANDTOOL = {
  blendIn: 450,
  vacuum: { push: [620, 700] as const, pull: [560, 640] as const, near: { y: 0.93, z: 0.1 }, far: { y: 0.86, z: 0.4 }, side: 0.2, lunge: 0.2, dip: 0.05, lean: [10, 22] as const, fan: 9, strokesA: [4, 5] as const, strokesB: 2, stride: 0.32, lead: 0.2, lane: 0.5, turnStep: 540, end: 700 },
  hammer: {
    reach: 750, ready: 380,
    tap: { a: 12, b: 8, back: 280, top: 50, down: 190, p: 1.4, sink: 0.006, n: 2 },
    blow: { a: [36, 42] as const, b: [30, 36] as const, back: 320, top: 70, down: 200, p: 1.5, n: [5, 7] as const },
    rebound: { a: 6, up: 70, settle: 2.5, ms: 190 },
    release: 460, wait: 260, end: 700, lean: 22, leanSet: 33,
  },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const cosE = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(x));
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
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
const v3 = (a: readonly number[]) => V(a[0], a[1], a[2]);

/**
 * The hand's world axes (palm n, fingers f, thumb side z) that carry two hand-terms directions onto two world ones
 * (uH -> uW, vH -> vW; vH square to uH, vW made square to uW). The hand-terms -> world map is a rotation for the left
 * hand and a reflection for the right (handFrame: n = -k X), so the third axis follows its handedness.
 */
export function handAxesFor(s: 'l' | 'r', uH: readonly number[], uW: Vector3, vH: readonly number[], vW: Vector3): { n: Vector3; f: Vector3; z: Vector3 } {
  const u1 = v3(uH).normalize(), v1 = ortho(v3(vH), u1), w1 = new Vector3().crossVectors(u1, v1);
  const u2 = uW.clone().normalize(), v2 = ortho(vW, u2), w2 = new Vector3().crossVectors(u2, v2).multiplyScalar(k_(s));
  // M e = u2 (u1 . e) + v2 (v1 . e) + w2 (w1 . e)
  const col = (e: Vector3) => u2.clone().multiplyScalar(u1.dot(e)).addScaledVector(v2, v1.dot(e)).addScaledVector(w2, w1.dot(e));
  return { n: col(V(1, 0, 0)), f: col(V(0, 1, 0)), z: col(V(0, 0, 1)) };
}
/** A hand point (hand terms) under the axes. */
const handAt = (o: Vector3, A: { n: Vector3; f: Vector3; z: Vector3 }, e: readonly number[]) => o.clone().addScaledVector(A.n, e[0]).addScaledVector(A.f, e[1]).addScaledVector(A.z, e[2]);

// ---------- the routine ----------
export interface HandToolKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold' }
export interface HandToolHeldRec { object: 'vacuum' | 'hammer' | 'chef_knife' | 'handsaw' | StrollKind | OutdoorKind | CraftKind; side: 'l' | 'r'; t0: number; t1: number; /** stroll.ts: the prop's rows (run frame) and scenery (props.ts StrollPropLike). */ stroll?: StrollPropLike }
export interface HandToolEvents {
  /** Vacuum: each push [t0, t1] and its planned nozzle travel (m); the step pairs [t0, t1]; the turn. */
  pushes: [number, number][]; strokeLen: number[]; steps: [number, number][]; turn?: [number, number];
  /** Hammer: each contact (ms, tap / blow), the downswings [t0, t1], the nail's exposed length (m) after it. */
  strikes: { t: number; kind: 'tap' | 'blow'; out: number }[]; down: [number, number][];
  /** Hammer: the free hand on the nail [t0, t1]. */
  pinch?: [number, number];
  /** stroll.ts: the walks, the pick, the peek, the tip, the pull, the sniff, the pats. */
  stroll?: StrollEvents;
  /** walkstyle.ts: the walks, the wire, the wobbles, the pose and turn, the thigh, the drags. */
  walkstyle?: WalkStyleEvents;
  /** outdoor.ts: the walks, the umbrella's open / close / glances, the kite's tugs, the snowman's roll and stack, the texting's taps. */
  outdoor?: OutdoorEvents;
  /** craft.ts: the pancake's tosses and plating, the canvas's dips / strokes / steps / look, pool's strokes, shot and balls. */
  craft?: CraftEvents;
}
export interface HandToolRoutine {
  keys: HandToolKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The workbench (run frame: origin under the start pelvis) and the nail (props.ts WORKBENCH): its spot and its exposed length over time ([tMs, m]). */
  seat?: { kind: string; h: number; /** walkstyle.ts: the tightrope's wire length (m). */ len?: number; nail?: { x: number; z: number; path: [number, number][] }; /** prep.ts: the counter's / the bench's work (seat frame, run times). */ prep?: PrepSeatLike; /** craft.ts: the cooker's / the easel's / the pool table's record (seat frame, run times). */ craft?: CraftSeatLike };
  held: HandToolHeldRec[];
  events: HandToolEvents;
  /** Per key: the tool hand's effector miss (m) where it holds its target (NaN = moving). */
  err: number[];
}
export interface HandToolInput { run: HandToolRun; from: JointPose; rest: JointPose; seed?: number }

export function handToolRoutine(inp: HandToolInput): HandToolRoutine {
  if (isPrepKind(inp.run.spec.kind)) return prepRoutine(inp);
  if (isStrollKind(inp.run.spec.kind)) return strollRoutine(inp);
  if (isWalkStyleKind(inp.run.spec.kind)) return walkStyleRoutine(inp);
  if (isOutdoorKind(inp.run.spec.kind)) return outdoorRoutine(inp);
  if (isCraftKind(inp.run.spec.kind)) return craftRoutine(inp);
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 6131);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const s = spec.side, k = k_(s), fs = other(s);
  /** The side's outward sign on +X (the left hand's +1). */
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  const lean = new Track(0), twist = new Track(0), pitch = new Track(0), lw = new Track(0.75);
  const lookPts: { t: number; p: Vector3 }[] = [];
  const steps: Step[] = [];
  const held: HandToolHeldRec[] = [];
  const ev: HandToolEvents = { pushes: [], strokeLen: [], steps: [], strikes: [], down: [] };
  /** Extra key times (contacts): sampled exactly. */
  const extraT: number[] = [];
  let seat: HandToolRoutine['seat'];
  let total = 0;
  /** Vacuum: per-frame body extras (heading, lunge, dip), filled by its program. */
  let yawAt: (t: number) => number = () => 0;
  let lungeAt: (t: number) => number = () => 0;
  let hyAt: (t: number) => number = () => C.hyStand;

  if (spec.kind === 'vacuum') {
    // ---- an upright vacuum: push / pull strokes with a lunge, stepping down the lane, a turn, strokes back ----
    const P = HANDTOOL.vacuum, VH = HANDTOOL_HAND.vacuum;
    const nozzle: HandPt = VH.nozzle as unknown as HandPt;
    const L = VH.len;
    const ext = new Track(0), fanT = new Track(0);
    const yawK: [number, number][] = [[0, 0]];
    const front: 'l' | 'r' = fs, back: 'l' | 'r' = s;
    let cx = 0, cz = 0, cy = 0;
    /** The stance centre after the steps so far (heading cy), the feet's spots there. */
    const stepTo = (t0: number, dur: number, c: { x: number; z: number; yaw: number }, gap = 330) => {
      steps.push({ s: front, t0, t1: t0 + dur, to: footSpot(C, front, c, P.lead) });
      steps.push({ s: back, t0: t0 + gap, t1: t0 + gap + dur, to: footSpot(C, back, c, 0) });
      ev.steps.push([Math.round(t0), Math.round(t0 + gap + dur)]);
    };
    // the front foot forward into the stagger while the hand takes the handle
    steps.push({ s: front, t0: 120, t1: 560, to: footSpot(C, front, { x: 0, z: 0, yaw: 0 }, P.lead) });
    /** The grip's nominal spot (heading frame of the body: out to the tool side, up, ahead of the pelvis) at extension e. */
    const gripLocal = (e: number) => V(k * P.side, lerp(P.near.y, P.far.y, e), lerp(P.near.z, P.far.z, e) + P.lunge * e);
    let t = HANDTOOL.blendIn + 150;
    const nA = Math.round(rr(P.strokesA)), nB = P.strokesB;
    const stroke = (i: number, stepAfter: boolean) => {
      const tp = rr(P.push), tr = rr(P.pull);
      const fan = (i % 2 === 0 ? 1 : -1) * P.fan * (0.6 + 0.4 * R());
      fanT.to(t - 200, t + 150, fan);
      ext.to(t, t + tp, 1);
      ev.pushes.push([Math.round(t), Math.round(t + tp)]);
      // the floor the nozzle covers: the far grip's reach minus the near one's
      const reach = (e: number) => gripLocal(e).z + Math.sqrt(L * L - gripLocal(e).y ** 2);
      ev.strokeLen.push(r3(reach(1) - reach(0)));
      lean.to(t, t + tp, P.lean[1]);
      t += tp;
      ext.to(t + 40, t + 40 + tr, 0);
      lean.to(t + 40, t + 40 + tr, P.lean[0]);
      if (stepAfter) {
        const fw = yawV(cy, V(0, 0, P.stride));
        cx += fw.x; cz += fw.z;
        stepTo(t + 60, 430, { x: cx, z: cz, yaw: cy });
      }
      t += 40 + tr;
    };
    for (let i = 0; i < nA; i++) stroke(i, i < nA - 1);
    // the turn: three step pairs of 60 deg round a pivot half a lane to the free side
    {
      const t0 = t + 80;
      // (the free side is +X for the right hand: k = -1)
      const piv = V(cx, 0, cz).add(yawV(cy, V(-k * P.lane / 2, 0, 0)));
      const off = V(cx - piv.x, 0, cz - piv.z);
      ext.to(t0 - 100, t0 + 200, 0.25);
      for (let q = 1; q <= 3; q++) {
        const yaw = cy + -k * 60 * q;
        const c = V(piv.x, 0, piv.z).add(yawV(-k * 60 * q, off));
        stepTo(t0 + (q - 1) * P.turnStep, 400, { x: c.x, z: c.z, yaw }, 260);
        yawK.push([t0 + (q - 1) * P.turnStep, yawK[yawK.length - 1][1]], [t0 + (q - 1) * P.turnStep + 660, yaw]);
        if (q === 3) { cx = c.x; cz = c.z; }
      }
      cy += -k * 180;
      const t1 = t0 + 2 * P.turnStep + 660;
      ev.turn = [Math.round(t0), Math.round(t1)];
      t = t1 + 60;
      ext.to(t1 - 200, t, 0);
    }
    for (let i = 0; i < nB; i++) stroke(nA + i, i < nB - 1);
    total = Math.round(t + P.end);
    fanT.to(t, t + 300, 0);
    yawK.sort((a, b) => a[0] - b[0]);
    const yawF = (tt: number) => { let v = yawK[0][1]; for (let i = 1; i < yawK.length; i++) { const [ta, va] = yawK[i - 1], [tb, vb] = yawK[i]; if (tt <= ta) break; v = tt >= tb ? vb : va + (vb - va) * ss((tt - ta) / Math.max(1, tb - ta)); } return v; };
    yawAt = yawF;
    lungeAt = (tt) => P.lunge * ext.at(tt) * 0.7;
    hyAt = (tt) => C.hyStand - 0.015 * ss(tt / 500) - P.dip * ext.at(tt);
    lean.to(0, 500, P.lean[0]);
    // the feet / pelvis (pre-lunge) tracks: the nozzle's plan is relative to them
    const feet0 = feetOf(C, steps), pel0 = pelvisOf(C, feet0);
    /** The grip (world) at t and the nozzle's spot: the handle's length from the grip, on the floor, straight ahead (fanned). */
    const plan = (tt: number) => {
      const yaw = yawF(tt), e = ext.at(tt);
      const base = V(pel0.x(tt), 0, pel0.z(tt));
      const gl = gripLocal(e);
      const G = base.clone().add(yawV(yaw, V(gl.x, 0, gl.z))).setY(gl.y);
      const r = Math.sqrt(Math.max(0.01, L * L - gl.y * gl.y));
      const dir = yawV(yaw + fanT.at(tt), V(0, 0, 1));
      const H = V(G.x + dir.x * r, 0, G.z + dir.z * r);
      return { G, H, yaw };
    };
    const vacG: GoalFn = (tt) => {
      const { G, H, yaw } = plan(tt);
      const D = H.clone().sub(G).normalize();
      // the palm toward the body's middle (level, square to the handle): the bar upright in the fist, the thumb on top
      const inward = yawV(yaw, V(-k, 0, 0));
      const A = handAxesFor(s, VH.u, D, [1, 0, 0], inward);
      return { side: s, pt: H.clone().setY(0), e: nozzle, fingers: A.f, palm: A.n, sw: 30 };
    };
    lines[s].hold('vac', total, vacG);
    held.push({ object: 'vacuum', side: s, t0: HANDTOOL.blendIn, t1: -1 });
    for (let q = 0; q <= total; q += 250) lookPts.push({ t: q, p: plan(q).H.clone().add(V(0, 0.05, 0)) });
    pitch.to(0, 500, 6);
    lw.to(0, 1, 0.6);
  } else {
    // ---- a claw hammer at a workbench: the nail pinched upright, two setting taps, the hand off, the blows ----
    const P = HANDTOOL.hammer, HH = HANDTOOL_HAND.hammer, WB = WORKBENCH;
    const top = WB.top + WB.board.t;
    const nx = k * WB.nail.x, nz = WB.nail.z;
    const path: [number, number][] = [[0, WB.nail.out0]];
    seat = { kind: 'workbench', h: WB.top, nail: { x: nx, z: nz, path } };
    lean.to(0, 600, P.leanSet);
    twist.to(0, 600, -k * 4);
    pitch.to(0, 600, 8);
    lw.to(0, 1, 0.85);
    const eF: HandPt = HH.face as unknown as HandPt;
    // the strike plane: from the tool shoulder toward the nail, the swing about its level normal
    const sh = V(k * 0.2, 1.38, 0.1);
    const d = V(nx - sh.x, 0, nz - sh.z).normalize();
    const U0 = d.clone().multiplyScalar(Math.cos(4 * DEG)).add(V(0, -Math.sin(4 * DEG), 0)).normalize();
    const V0 = ortho(V(0, -1, 0), U0);
    const ax = new Vector3().crossVectors(U0, V0).normalize();
    const A0 = handAxesFor(s, HH.u, U0, HH.v, V0);
    /** The forearm's line at contact: the hand ~25 deg in ulnar deviation from it (toward the thumb side). */
    const FA = A0.f.clone().multiplyScalar(Math.cos(25 * DEG)).addScaledVector(A0.z, Math.sin(25 * DEG)).normalize();
    /** The face on the nail's head (exposed `out`): the swing up `a` from the elbow, the wrist cocked `b`. */
    const hamGoal = (out: number, a: number, b: number): Goal => {
      const Pn = V(nx, top + out, nz);
      const W0 = Pn.clone().sub(handAt(V(0, 0, 0), A0, eF));
      const E0 = W0.clone().addScaledVector(FA, -0.255);
      const W = E0.clone().add(rotAbout(W0.clone().sub(E0), ax, -a));
      const ab = a + b;
      const n = rotAbout(A0.n, ax, -ab), f = rotAbout(A0.f, ax, -ab), z = rotAbout(A0.z, ax, -ab);
      return { side: s, pt: handAt(W, { n, f, z }, eF), e: eF, fingers: f, palm: n, sw: 30 };
    };
    // the strike program: [t0, t1, out, a(u), b(u)] segments
    interface Seg { t0: number; t1: number; out: number; /** The nail sinking under the face: from `from` to `out` over its first 18 ms. */ from?: number; a: (u: number) => number; b: (u: number) => number }
    const segs: Seg[] = [];
    let out: number = WB.nail.out0;
    let aNow = 24, bNow = 0;
    const hs = lines[s], hf = lines[fs];
    // reach: the hammer up over the nail, the free hand to the nail
    const pinchPt: HandPt = [...CHORE_HAND.pinch] as HandPt;
    const pinchG = (o: () => number): GoalFn => () => byPalm(fs, V(nx, top + o() - 0.017, nz), pinchPt, V(k * 0.3, -0.6, 0.75), V(k * 1, 0, 0), 25);
    const restG: GoalFn = () => byPalm(fs, V(nx - k * 0.13, top + 0.012, nz - 0.06), PALM_PT, V(k * 0.35, -0.12, 1), V(0, -1, 0.05), 25);
    hf.hold('rest0', 1, () => byPalm(fs, V(nx - k * 0.2, top + 0.15, nz - 0.12), pinchPt, V(k * 0.5, -0.5, 0.6), V(k, -0.2, -0.2), 25));
    hf.move('pinch', P.reach, pinchG(() => out));
    const outAt = (tt: number) => { let v = path[0][1]; for (const [ta, va] of path) if (tt >= ta) v = va; return v; };
    hs.hold('ready', P.ready, () => hamGoal(WB.nail.out0, 24, 0));
    let t = Math.max(P.reach + 120, hs.t);
    lookPts.push({ t: 0, p: V(nx, top + 0.02, nz) });
    const strike = (kind: 'tap' | 'blow', A: number, B: number, back: number, topMs: number, down: number, p: number, sink: number) => {
      const a0 = aNow, b0 = bNow;
      segs.push({ t0: t, t1: t + back, out, a: (u) => lerp(a0, A, cosE(u)), b: (u) => lerp(b0, B, ss((u - 0.15) / 0.85)) });
      t += back;
      segs.push({ t0: t, t1: t + topMs, out, a: () => A, b: () => B });
      t += topMs;
      ev.down.push([Math.round(t), Math.round(t + down)]);
      segs.push({ t0: t, t1: t + down, out, a: (u) => A * (1 - Math.pow(u, p)), b: (u) => B * (1 - Math.pow(u, p + 1)) });
      t += down;
      const tc = t;
      extraT.push(Math.round(tc));
      const o0 = out, o1 = Math.max(WB.nail.flush, out - sink);
      path.push([Math.round(tc), r3(out)], [Math.round(tc + 18), r3(o1)]);
      ev.strikes.push({ t: Math.round(tc), kind, out: r3(o1) });
      out = o1;
      const R0 = HANDTOOL.hammer.rebound;
      const ra = kind === 'tap' ? R0.a * 0.5 : R0.a;
      // the rebound: the face rides the nail down, springs up a little and settles just above its head
      segs.push({ t0: t, t1: t + R0.ms, out, from: o0, a: (u) => { const ms = u * R0.ms; return ms < 22 ? 0 : ms < 22 + R0.up ? ra * Math.sin((Math.PI / 2) * (ms - 22) / R0.up) : lerp(ra, R0.settle, ss((ms - 22 - R0.up) / (R0.ms - 22 - R0.up))); }, b: (u) => 2 * Math.sin(Math.PI * clamp01(u * 1.5)) });
      t += R0.ms;
      aNow = R0.settle; bNow = 0;
    };
    // (from the ready hover down to the first tap's start)
    segs.push({ t0: t, t1: t + 200, out, a: (u) => lerp(24, 6, cosE(u)), b: () => 0 });
    t += 200; aNow = 6;
    const T = P.tap;
    for (let i = 0; i < T.n; i++) strike('tap', T.a, T.b, T.back, T.top, T.down, T.p, T.sink);
    // the free hand lets go and pulls back onto the board; the hammer waits
    const tRel = t;
    hf.hold('pinch', Math.max(1, tRel - hf.t), pinchG(() => outAt(tRel)));
    hf.move('rest', P.release, restG, 60);
    ev.pinch = [Math.round(P.reach), Math.round(tRel)];
    // (leaning in to hold the nail, back up a little and turned toward the hammer once the hand is off it)
    lean.to(tRel, tRel + P.release, P.lean);
    twist.to(tRel, tRel + P.release, k * 6);
    segs.push({ t0: t, t1: t + P.release + P.wait - 200, out, a: () => aNow, b: () => 0 });
    t += P.release + P.wait - 200;
    const B = P.blow, n = Math.min(B.n[1], B.n[0] + Math.floor(R() * (B.n[1] - B.n[0] + 1)));
    const A = rr(B.a), Bc = rr(B.b);
    // the blows drive the nail to ~2 mm proud: the first ones a little further (the friction grows as it goes in)
    const rest0 = out - WB.nail.flush;
    const wts = Array.from({ length: n }, (_, i) => 1.25 - (0.5 * i) / Math.max(1, n - 1));
    const wsum = wts.reduce((a, b) => a + b, 0);
    for (let i = 0; i < n; i++) strike('blow', A + (R() - 0.5) * 3, Bc + (R() - 0.5) * 3, B.back, B.top, B.down, B.p, (rest0 * wts[i]) / wsum + (i === n - 1 ? 1e-4 : 0));
    // a last look, the hammer resting on the nail's head
    segs.push({ t0: t, t1: t + 300, out, a: (u) => lerp(aNow, 4, cosE(u)), b: () => 0 });
    t += 300;
    total = Math.round(t + P.end);
    segs.push({ t0: t, t1: total + 1, out, a: () => 4, b: () => 0 });
    const t0s = segs[0].t0;
    const strikeG: GoalFn = (tt) => {
      let g = segs[segs.length - 1];
      for (const x of segs) if (tt >= x.t0 && tt < x.t1) { g = x; break; }
      const u = clamp01((tt - g.t0) / Math.max(1, g.t1 - g.t0));
      const o = g.from === undefined ? g.out : lerp(g.from, g.out, clamp01((tt - g.t0) / 18));
      return hamGoal(o, g.a(u), g.b(u));
    };
    if (t0s > hs.t) hs.hold('ready', t0s - hs.t, () => hamGoal(WB.nail.out0, 24, 0));
    hs.move('strike', 1, strikeG);
    hs.hold('strike', total - hs.t, strikeG);
    if (hf.t < total) hf.hold('rest', total - hf.t, restG);
    held.push({ object: 'hammer', side: s, t0: 0, t1: -1 });
    path.push([total, r3(out)]);
  }

  // ---------- frames ----------
  total = Math.max(total, 1500);
  const keys: HandToolKey[] = [];
  const errs: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  lookPts.sort((a, b) => a.t - b.t);
  const lookAtT = (t: number): Vector3 | undefined => {
    if (!lookPts.length) return undefined;
    let i = 0;
    for (let q = 0; q < lookPts.length; q++) if (lookPts[q].t <= t) i = q;
    const a = lookPts[i], b = lookPts[i + 1];
    if (b) return a.p.clone().lerp(b.p, clamp01((t - a.t) / Math.max(1, b.t - a.t)));
    return a.p.clone();
  };
  const feet = feetOf(C, steps), pel = pelvisOf(C, feet);
  const times = new Set<number>();
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 0; i <= nF; i++) times.add(Math.round(Math.min(total, i * FRAME_MS)));
  for (const x of extraT) if (x > 0 && x < total) times.add(x);
  const ts = [...times].sort((a, b) => a - b);
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  for (const [i, tt] of ts.entries()) {
    const yaw = yawAt(tt);
    const lv = lean.at(tt);
    const lg = yawV(yaw, V(0, 0, lungeAt(tt)));
    const look = lookAtT(tt);
    const F: DFrame = { px: pel.x(tt) + lg.x, pz: pel.z(tt) + lg.z - 0.0022 * lv, hy: hyAt(tt), yaw, lean: lv, twist: twist.at(tt), legs: feet.at(tt), arms: { l: REST, r: REST }, ...(look ? { look: { pt: look, w: lw.at(tt) } } : {}) };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    // the arms are solved in the root's own frame (no heading), the goals turned into it (phone.ts)
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    for (const sd of [s, fs] as const) {
      if (!lines[sd].segs.length) continue;
      if (sd === fs) g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        const key = `${sd}:${name.includes('@') ? name.split('@')[1] : name}`;
        let c = grips.get(key);
        if (!c) { c = bestGrip(j, rootL, loc(goal)); grips.set(key, c); }
        return gripped(goal, c);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal), moving = at0.moving;
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      // a long tool (the tool point far from the wrist): an orientation past the wrist's range swings the point off its
      // target; the hand's turn is eased toward the one it reached and the arm solved again (a few rounds), so the
      // point lands and the tool tips only as far as the arm can turn it
      if (sd === s && r.err > 0.004) {
        let gl = goal;
        for (let it = 0; it < 5 && r.err > 0.004; it++) {
          const hf = handFrameOf(fkFull({ ...j, ...r.arm } as JointPose, rootL), sd);
          gl = { ...gl, fingers: gl.fingers.clone().lerp(hf.fingers, 0.85).normalize(), palm: gl.palm.clone().lerp(hf.palm, 0.85).normalize() };
          const r2 = solveGoal(j, rootL, gl, r.arm[`${sd}_wrist`] as Euler);
          if (r2.err < r.err) r = r2; else break;
        }
      }
      for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (sd === s && !moving) e = Math.round(r.err * 10000) / 10000;
    }
    addHead(j, { pitch: pitch.at(tt) });
    let out = j;
    if (tt < HANDTOOL.blendIn) {
      out = { ...j } as JointPose;
      const w = ss(tt / HANDTOOL.blendIn);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: tt, joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    errs.push(e);
  }
  return { keys, durationMs: Math.round(total), beatMs, ...(seat ? { seat } : {}), held, events: ev, err: errs };
}

/** A staged one-handed tool run of the clip (clip.handtool, compile.ts; absolute ms): its window, kind and tool hand, its events; dyn = it steps (the judge's moving support). */
export interface ClipHandTool {
  kind: HandToolKind; side: 'l' | 'r'; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  pushes?: [number, number][]; steps?: [number, number][]; turn?: [number, number];
  strikes?: { t: number; kind: 'tap' | 'blow' }[];
  /** Hammer: the downswings into each contact (the judge's fast window). */
  fast?: [number, number][];
  /** prep.ts chop: the strokes' contacts, the runs, the sweep; knead: the cycles' push / fold / turn; saw: the strokes (push, pull, length along the blade) and the offcut's drop. */
  chops?: number[]; runs?: [number, number][]; sweep?: [number, number];
  kneads?: { push: [number, number]; fold: [number, number]; turn: [number, number] }[];
  saws?: { push: [number, number]; pull: [number, number]; len: number }[]; drop?: number;
  /** stroll.ts (absolute ms): the walks [t0, t1, m], the cart's arc and pick, the stroller's peek and kerb tip, the dog's pull, tug, sniff, sit and pats. */
  stroll?: StrollEvents;
  /** walkstyle.ts (absolute ms): the walks, the tightrope's wire and wobbles, the runway's pose and turn, the limp's thigh, the zombie's drags. */
  walkstyle?: WalkStyleEvents;
  /** outdoor.ts (absolute ms): the walks, the umbrella's open / close / glances / shake, the kite's tugs and let-out, the snowman's roll, stack, sticks, carrot and admire, the texting's taps. */
  outdoor?: OutdoorEvents;
  /** craft.ts (absolute ms): the pancake's grip, swirl, tosses and plating; the canvas's dips, strokes, steps, look and sighting; pool's getting down, bridge, practice strokes, shot, the balls' collision and pocket, the stand. */
  craft?: CraftEvents;
  /** A foot sliding on purpose ([side, t0, t1]: the zombie's dragged foot; the judge's foot_sliding lets it slide). */
  slides?: ['l' | 'r', number, number][];
}
