// Kitchen prep and sawing (docs/prep.md): "chop vegetables" (and "chop an onion", "dice carrots", "cut vegetables on a
// cutting board"), "knead dough" (and "knead bread dough", "make bread") and "saw a piece of wood" (and "saw wood",
// "cut a plank with a handsaw") are staged for the whole clip, solved per frame, with the work drawn in front (props.ts
// KITCHEN: a kitchen counter with a cutting board and the food, or the dough; handtool.ts's workbench with a plank
// over its edge) and the tool in the hand (props.ts PREP_HAND: a chef's knife, a handsaw).
//
// Why (audit 1224, out/audit-1224; out/kitchen/before seeds 7101-7106): nothing put a counter or a bench in front of the
// body or a knife or a saw in the hand, so the router picked a forward bend with one or both arms reaching low, held
// still: no board, no stroke, no food, no dough, no plank. "saw a piece of wood" was worse: the script writer read the
// bare "saw" as the past tense of "see" ("notices a piece of wood on the floor") and staged a 3 s glance down.
// (script.ts now tells the writer the verb is the cutting one: sawVerbOf below.)
//
// A sibling of handtool.ts (it rides on its run, clip.handtool and its compile segment; handtool.ts handToolRunOf asks
// prepOf when none of its own words match). The body is door.ts's standing model (solveDoorFrame: the feet planted,
// the trunk leaning / turning, the head aimed at the work) and the hands table.ts's grip solve (solveGoal: a point of
// the held tool on its target with the hand's full orientation, the elbow's swivel searched once per hold):
//   - chop: the knife's tip on the board beyond the food, the blade rocking on it (the heel lifting 5-6 cm, ~3.5 Hz)
//     and coming down through the food a slice further along each stroke; the free hand's fingertips on the food just
//     behind the blade, creeping back with the cut; three runs of strokes with a pause; at the end the free hand comes
//     off and the blade sweeps the slices aside;
//   - knead: both heels of the hands push the dough down and away (the trunk rocking in), the fingers take the far
//     edge and fold it back over, the hands at its sides give it a quarter turn; 5-7 cycles at ~0.8-0.9 Hz;
//   - saw: the plank on the bench, the cut line just past its edge under the tool shoulder; the free hand pins the plank,
//     the saw's teeth in the kerf at ~45 deg: three short starting strokes, then long push / pull strokes (~30 cm,
//     ~1.7 Hz) along the blade, the kerf deepening from the far corner; the offcut drops at the last stroke.
// No mocap; ordinary timings (rock-chopping ~3-4 strokes/s; kneading ~1 push a second; hand sawing ~100 strokes/min).
// Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir } from './fall.js';
import { addHead, feetOf, pelvisOf, solveDoorFrame, type DFrame } from './door.js';
import { HandLine, Track, bestGrip, byPalm, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, TIPS_PT, handFrame as handFrameOf, type HandPt } from './groom.js';
import { KITCHEN, PREP_HAND, kerfC, sawTooth, type PrepFood, type PrepSeatLike } from './props.js';
import { handAxesFor, type ClipHandTool, type HandToolEvents, type HandToolInput, type HandToolKey, type HandToolRoutine, type HandToolHeldRec } from './handtool.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks; env HUMANOID_CHOP=0 / HUMANOID_KNEAD=0 / HUMANOID_SAW=0; the saw one also turns off script.ts's verb note). */
export const PREP_STAGING = { chop: ENV.HUMANOID_CHOP !== '0', knead: ENV.HUMANOID_KNEAD !== '0', saw: ENV.HUMANOID_SAW !== '0' };

export type PrepKind = 'chop' | 'knead' | 'saw';
export interface PrepSpec { kind: PrepKind; side: 'l' | 'r'; food?: PrepFood }
export const isPrepKind = (k: string): k is PrepKind => k === 'chop' || k === 'knead' || k === 'saw';

// ---------- words ----------
const FOODS = 'vegetables?|veggies|veg|onions?|carrots?|celery|cucumbers?|peppers?|bell peppers?|tomato(?:es)?|potato(?:es)?|zucchinis?|courgettes?|garlic|herbs|parsley|cilantro|basil|lettuce|cabbage|leeks?|scallions?|green onions?|shallots?|mushrooms?|broccoli|cauliflower|eggplants?|aubergines?|radish(?:es)?|beets?|squash|salad|fruit|apples?|cheese|meat|chicken|ingredients|produce';
const DET = '(?:the |some |a |an |up |up the |up some |your |my |his |her |their |our |fresh |all the |a few |two |three |\\w+ )?';
const CHOP_W = new RegExp(`\\b(?:chop|chops|chopped|chopping|dice|dices|diced|dicing|slice|slices|sliced|slicing|mince|minces|minced|mincing|cut|cuts|cutting|julienne\\w*|prep|preps|prepping)\\s+(?:up\\s+)?${DET}(?:${DET})?(?:${FOODS})\\b|\\b(?:on|at|with) (?:a |the )?(?:cutting|chopping) board\\b|\\b(?:chop|chopping|dice|dicing|slice|slicing) (?:with|using) (?:a |the )?(?:chef'?s )?knife\\b`);
const NOT_CHOP = /\bchop[- ]chop\b|\bkarate[- ]chop\w*|\bchopsticks?\b|\b(?:pork|lamb|mutton|veal) chops?\b|\bchop(?:s|ped|ping)? (?:down|wood|logs?|firewood|trees?|the tree|kindling)\b|\bchop(?:s|ped|ping)? (?:it|that|this) up\b|\bcut(?:s|ting)? (?:the )?(?:cake|hair|grass|lawn|nails|ribbon|cord|deal|class|line|corner|losses)\b|\bslice of\b|\bcut (?:it )?out\b|\bpaper cut\b|\bdice (?:game|roll)|\broll(?:s|ing)? (?:the )?dice\b|\bmince (?:words|pie)/;
const KNEAD_W = /\bknead(?:s|ed|ing)?\s+(?:the |some |a |my |his |her |their |your |our |fresh )?(?:\w+ )?(?:dough|bread|loaf|pizza|pasta)\b|\bkneading (?:dough|bread)\b|\b(?:make|makes|making|bake|bakes|baking) (?:a |some |the |fresh |homemade )?(?:loaf of )?(?:bread|dough|pizza dough|sourdough|focaccia|a loaf)\b|^\W*knead(?:ing)?\W*$/;
const NOT_KNEAD = /\bknead(?:s|ed|ing)? (?:a |the |my |his |her |their |your )?(?:\w+ )?(?:muscles?|shoulders?|neck|back|calf|calves|thighs?|feet|foot|hands?|knots?|blanket|paws?|pillow|clay)\b|\bcat\w* knead|\bmake (?:some )?(?:bread|dough) (?:money|fast)\b|\bmake bank\b|\bbread ?(?:winner|crumbs?)\b/;
/** The cutting "saw": a saw / handsaw named, "sawing", or "saw" (imperative, at the start) before wood, a plank, a board, a log, a branch, a beam, "in half", "through" or "off". */
const WOOD = '(?:wood|wooden \\w+|planks?|boards?|logs?|branch(?:es)?|beams?|lumber|timber|two[- ]by[- ]fours?|2x4s?|posts?|pipes?|dowels?|sticks?|pieces? of (?:wood|timber|lumber|pipe|board)|lengths? of \\w+|firewood|plywood|a shelf|the shelf|it in half|in half|in two)';
const SAW_IMP = new RegExp(`^\\W*(?:(?:please|now|carefully|slowly|go|just)\\W+)*saw(?:s)?\\s+(?:through |off |up |down |into )?(?:a |an |the |some |this |that |your |my |his |her |their |one |two |thin |thick |long |short |old |big |small |wooden |rough |new )*${WOOD}\\b`);
const SAW_ING = new RegExp(`\\bsaw(?:ing|ed)?\\s+(?:through |off |up |into )?(?:a |an |the |some |this |that |your |my |his |her |their |thin |thick |long |short |old |big |small |wooden )*${WOOD}\\b`);
const SAW_TOOL = /\b(?:a |the |my |his |her |their |your )?hand ?saws?\b|\b(?:with|using|use|uses|grab\w*|pick\w* up|hold\w*) (?:a |the |my |his |her |their |your )saw\b|\bsawhorse\b|\bcut(?:s|ting)? (?:a |the |some |through )?(?:\w+ )?(?:wood|planks?|boards?|logs?|lumber|timber|branch(?:es)?|beams?)\b[^.;]{0,30}\bsaw\b/;
/** A subject before "saw" (the past tense of "see"), "saw the movie", a seesaw, a saw blade's mill, "sawing logs" (snoring). */
const NOT_SAW = /\b(?:i|he|she|they|we|you|it|who|someone|somebody|everyone|nobody|people|that|which|just|never|finally|once|then|and)\s+saw\b|\bsee[- ]?saw\w*|\bsaw(?:ing)? (?:logs|zzz)\b.*\b(?:sleep\w*|snor\w*|bed)\b|\b(?:chain ?saw|sawmill|jigsaw puzzle|table saw|circular saw|band saw|miter saw|power saw)\b/;
/** Moving / seated / dancing prompts: left to the router. */
const NOT_PREP_CTX = /\b(?:sit(?:s|ting)?|seated|run(?:s|ning)?|jump\w*|danc\w*|robot\w*|walk\w*)\b/;

/** The imperative "saw <wood>" ("saw a piece of wood", "saw the plank in half", "sawing a log"): the verb, not the past tense of "see". */
export function sawVerbOf(text: string): boolean {
  const s = (text ?? '').toLowerCase().trim();
  if (!s || NOT_SAW.test(s.replace(/\bhand ?saw\b/g, ' '))) return SAW_TOOL.test(s) && !/\b(?:i|he|she|they|we|you|it|who|someone) saw\b/.test(s) ? true : false;
  return SAW_IMP.test(s) || SAW_ING.test(s) || SAW_TOOL.test(s);
}

/** The food a chop prompt names (the drawn one; "vegetables" is a carrot). */
function foodOf(s: string): PrepFood {
  if (/\bonions?|shallots?|garlic\b/.test(s)) return 'onion';
  if (/\bcucumbers?\b/.test(s)) return 'cucumber';
  if (/\bzucchinis?|courgettes?|eggplants?|aubergines?\b/.test(s)) return 'zucchini';
  if (/\bcelery|leeks?|scallions?|green onions?\b/.test(s)) return 'celery';
  if (/\bpotato(?:es)?|beets?|radish\w*\b/.test(s)) return 'potato';
  if (/\bpeppers?\b/.test(s)) return 'pepper';
  if (/\btomato(?:es)?\b/.test(s)) return 'tomato';
  return 'carrot';
}

/** The prep work a prompt names, or undefined. */
export function prepOf(text: string, hand?: string): PrepSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim() || NOT_PREP_CTX.test(s0)) return undefined;
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b/.test(s0) || hand === 'left' ? 'l' : 'r';
  if (PREP_STAGING.saw && sawVerbOf(s0)) return { kind: 'saw', side };
  if (PREP_STAGING.knead && !NOT_KNEAD.test(s0) && KNEAD_W.test(s0)) return { kind: 'knead', side };
  if (PREP_STAGING.chop) {
    const s = s0.replace(new RegExp(NOT_CHOP.source, 'g'), ' ');
    if (CHOP_W.test(s)) return { kind: 'chop', side, food: foodOf(s) };
  }
  return undefined;
}

// ---------- numbers ----------
/**
 * chop (ms, m, deg): strokes per second, the three runs' stroke counts, the pause between runs; the cut's start (on the
 * tool side of the body's middle) and how far it travels across the food; the food's length and its axis's z; the tip
 * on the board `tip` beyond the food's axis; the blade's angle to the board at the bottom / top of a stroke (the heel's
 * lift ~ sin(up) x 20 cm), its forward slide on the way down; the guide hand's fingertips behind the blade; the sweep.
 * knead: the cycle's phases (push, reach, fold, side, turn, back), the cycles, the dough's centre z, the push's travel
 * forward, the turn of the hands; the trunk's lean (and its rock into the push), the dip. saw: the blade's angle down,
 * the stroke's push / pull, the full stroke's length and its middle along the blade (a = grip to the tooth in the kerf),
 * the starting strokes (short, at the heel), the full strokes, the trunk's lean and turn.
 */
export const PREP = {
  blendIn: 450,
  chop: { hz: [3.3, 3.8] as const, runs: [[9, 11], [9, 11], [8, 10]] as const, pause: 480, x0: 0.105, span: 0.11, len: 0.18, z: 0.42, tip: 0.135, down: 2.5, up: [15.5, 18] as const, slide: 0.008, guide: 0.018, start: 950, sweep: 800, end: 800, lean: 17, twist: 4 },
  knead: { push: 380, reach: 140, fold: 210, side: 90, turn: 190, back: 110, n: [5, 7] as const, z: 0.47, fwd: 0.075, turnDeg: 48, start: 900, end: 800, lean: 27, rock: 7, dip: 0.025 },
  saw: { beta: 47, push: [300, 330] as const, pull: [250, 280] as const, len: [0.28, 0.32] as const, mid: 0.2, start: { n: 3, len: 0.1, mid: 0.15, push: 330, pull: 300 }, n: [11, 13] as const, ready: 1000, end: 1100, lean: 24, twist: 9, rock: 4, rockZ: 0.06 },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = (yaw * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const DEGR = Math.PI / 180;
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const r4 = (x: number) => Math.round(x * 10000) / 10000 + 0;
const v3 = (a: readonly number[]) => V(a[0], a[1], a[2]);

/** Keyed vectors, a cubic Hermite through them (Catmull-Rom tangents over the uneven times; a `stop` key has none). */
class Keys {
  ts: number[] = []; vs: number[][] = []; stop: boolean[] = [];
  add(t: number, v: number[], stop = false): this {
    if (this.ts.length && t <= this.ts[this.ts.length - 1]) t = this.ts[this.ts.length - 1] + 1;
    this.ts.push(t); this.vs.push(v); this.stop.push(stop); return this;
  }
  get last(): number[] { return this.vs[this.vs.length - 1]; }
  get tEnd(): number { return this.ts[this.ts.length - 1]; }
  private tan(i: number): number[] {
    const n = this.ts.length;
    if (this.stop[i] || i === 0 || i === n - 1) return this.vs[i].map(() => 0);
    const a = this.vs[i - 1], b = this.vs[i + 1];
    return this.vs[i].map((_, j) => (b[j] - a[j]) / (this.ts[i + 1] - this.ts[i - 1]));
  }
  at(t: number): number[] {
    const T = this.ts, n = T.length;
    if (t <= T[0]) return [...this.vs[0]];
    if (t >= T[n - 1]) return [...this.vs[n - 1]];
    let i = 0;
    while (i < n - 2 && t > T[i + 1]) i++;
    const h = T[i + 1] - T[i], u = (t - T[i]) / h;
    const m0 = this.tan(i), m1 = this.tan(i + 1);
    const h00 = 2 * u ** 3 - 3 * u * u + 1, h10 = u ** 3 - 2 * u * u + u, h01 = -2 * u ** 3 + 3 * u * u, h11 = u ** 3 - u * u;
    return this.vs[i].map((p0, j) => h00 * p0 + h10 * h * m0[j] + h01 * this.vs[i + 1][j] + h11 * h * m1[j]);
  }
}
/** A hand goal from a keyed row [pt(3), fingers(3), palm(3), e(3)]. */
const rowGoal = (s: 'l' | 'r', r: number[], sw = 25): Goal => byPalm(s, V(r[0], r[1], r[2]), [r[9], r[10], r[11]] as HandPt, V(r[3], r[4], r[5]), V(r[6], r[7], r[8]), sw);
const row = (p: Vector3, f: Vector3, n: Vector3, e: readonly number[]) => [p.x, p.y, p.z, f.x, f.y, f.z, n.x, n.y, n.z, e[0], e[1], e[2]];

export interface PrepEvents extends HandToolEvents {
  /** chop: each stroke's contact (ms) and its blade angle at the top (deg); the runs [t0, t1]; the sweep [t0, t1]. */
  chops?: { t: number; up: number }[]; runs?: [number, number][]; sweep?: [number, number];
  /** knead: each cycle's push [t0, t1], fold [t0, t1], turn [t0, t1]. */
  kneads?: { push: [number, number]; fold: [number, number]; turn: [number, number] }[];
  /** saw: each stroke's push [t0, t1] and its planned length along the blade (m); the drop (ms). */
  saws?: { push: [number, number]; pull: [number, number]; len: number }[]; drop?: number;
}

/** The elbow's swivel that keeps it in the stroke plane x = px (root-local) with the hand on its goal (the saw: the shoulder, elbow and wrist in line). */
function planeGrip(j: JointPose, root: Root, goal: Goal, px: number, near?: number): Grip {
  let best = { sw: goal.sw, v: Infinity };
  const sws = near === undefined ? Array.from({ length: 25 }, (_, i) => -140 + 10 * i) : [-6, -3, 0, 3, 6].map((d) => near + d);
  for (const sw of sws) {
    const r = solveGoal(j, root, { ...goal, sw });
    const g = fkFull({ ...j, ...r.arm } as JointPose, root);
    const v = Math.abs(g.pos[`${goal.side}_elbow`].x - px) + Math.max(0, g.pos[`${goal.side}_elbow`].y - (g.pos[`${goal.side}_shoulder`].y - 0.15)) * 1.5 + r.err * 20 + Math.max(0, r.clash + 0.005) * 20 + (near === undefined ? 0 : Math.abs(sw - near) * 0.0004);
    if (v < best.v) best = { sw, v };
  }
  return { roll: 0, sw: best.sw, tilt: 0, az: 0 };
}

/** The routine for a prep kind (handtool.ts handToolRoutine hands it on). */
export function prepRoutine(inp: HandToolInput): HandToolRoutine {
  const { run, rest } = inp;
  const spec = run.spec as unknown as PrepSpec;
  const R = rng((inp.seed ?? 0) * 7919 + 4421);
  const rr = (a: readonly [number, number] | readonly number[]) => lerp(a[0], a[1], R());
  const ri = (a: readonly [number, number] | readonly number[]) => Math.min(a[1], a[0] + Math.floor(R() * (a[1] - a[0] + 1)));
  const s = spec.side, k = k_(s), fs = other(s);
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  const lean = new Track(0), twist = new Track(0), pitch = new Track(0), lw = new Track(0.85);
  /** Extra per-frame body terms (the trunk's rock, the pelvis forward, the dip). */
  let rockAt: (t: number) => { lean: number; pz: number; dy: number } = () => ({ lean: 0, pz: 0, dy: 0 });
  const lookPts: { t: number; p: Vector3 }[] = [];
  const held: HandToolHeldRec[] = [];
  const ev: PrepEvents = { pushes: [], strokeLen: [], steps: [], strikes: [], down: [] };
  const extraT: number[] = [];
  let prep: PrepSeatLike;
  let seatKind = 'kitchen', seatH: number = KITCHEN.top;
  let total = 0;
  const m: 1 | -1 = k as 1 | -1;
  /** saw: the stroke plane (x): the tool elbow's swivel is the one that keeps it in that plane. */
  let planeX: number | undefined;

  if (spec.kind === 'chop') {
    // ---- rock-chopping on a cutting board: the tip on the board, the blade rocking down through the food ----
    const P = PREP.chop, KH = PREP_HAND.knife, B = KITCHEN.board;
    const F = KITCHEN.food[spec.food ?? 'carrot'];
    const yB = KITCHEN.top + B.t;
    const fH = F.dome ? F.r * 0.8 : 2 * F.r;
    const zF = P.z, zT = P.z + P.tip;
    const hz = rr(P.hz), T = 1000 / hz;
    const runsN = P.runs.map((r) => ri(r));
    const N = runsN.reduce((a, b) => a + b, 0);
    const th = P.span / N;
    const xA = k * P.x0 + k * th;
    const cutAt = (i: number) => xA - k * th * i;
    const up = rr(P.up);
    lean.to(0, 600, P.lean); twist.to(0, 600, -k * P.twist); pitch.to(0, 600, 10);
    // the knife: [angle, slide, x] keyed at the contacts (down) and the tops (up)
    const kn = new Keys();
    kn.add(0, [up + 6, 0, cutAt(1) + k * 0.02]);
    let t = P.start;
    kn.add(t - 250, [up, 0, cutAt(1)], true);
    const cut: [number, number][] = [[0, xA]];
    const slices: [number, number, number][] = [];
    const chops: { t: number; up: number }[] = [];
    const runs: [number, number][] = [];
    /** The guide hand's x (behind the blade, creeping back with the cut): keyed with the knife. */
    const gx = new Keys();
    gx.add(0, [cutAt(1) - k * (P.guide + 0.03)]);
    let i = 0;
    for (const [ri0, n] of runsN.entries()) {
      const r0 = t;
      for (let q = 0; q < n; q++) {
        i++;
        const tc = t + 0.42 * T;
        const upI = up + (R() - 0.5) * 2.5;
        kn.add(tc, [P.down, P.slide, cutAt(i)]);
        extraT.push(Math.round(tc));
        chops.push({ t: Math.round(tc), up: r3(upI) });
        cut.push([Math.round(tc) - 8, r4(cutAt(i - 1))], [Math.round(tc), r4(cutAt(i))]);
        slices.push([Math.round(tc), r4(cutAt(i - 1)), r4(cutAt(i))]);
        const last = q === n - 1;
        const tTop = t + T;
        kn.add(tTop, [upI, 0, last ? cutAt(i) + k * 0.004 : cutAt(i + 1)], last);
        gx.add(tc + 0.3 * T, [cutAt(Math.min(N, i + 1)) - k * P.guide]);
        t = tTop;
      }
      runs.push([Math.round(r0), Math.round(t)]);
      if (ri0 < runsN.length - 1) {
        // the pause: the knife held up, the guide hand shuffles back a little (a re-grip)
        kn.add(t + P.pause - 60, [up + 3, 0, cutAt(i + 1) + k * 0.004], true);
        gx.add(t + P.pause * 0.6, [cutAt(i + 1) - k * (P.guide + 0.004)]);
        t += P.pause;
        kn.add(t - 1, [up, 0, cutAt(i + 1)], true);
      }
    }
    // the sweep: the free hand comes off, the blade low pushes the slices toward the tool side, then rests
    const tg = t + 80;
    const ts0 = t + 380, ts1 = ts0 + P.sweep;
    kn.add(ts0 - 120, [6, 0, cutAt(N) - k * 0.004], true);
    kn.add(ts0, [3, 0.004, cutAt(N) - k * 0.006]);
    kn.add(ts1, [3, 0.004, xA + k * 0.1], true);
    kn.add(ts1 + 350, [12, 0, xA + k * 0.1], true);
    total = Math.round(ts1 + 350 + P.end);
    ev.chops = chops; ev.runs = runs; ev.sweep = [Math.round(ts0), Math.round(ts1)];
    const sweep: [number, number][] = [];
    for (let q = ts0; q <= ts1 + 1; q += 50) sweep.push([Math.round(q), r4(kn.at(q)[2])]);
    prep = { kind: 'chop', m, food: spec.food ?? 'carrot', fz: zF, fx0: r4(xA), fx1: r4(xA - k * P.len), cut, slices, sweep };
    // the knife's goal: the tip on the board, the edge (heel to tip) at the angle down to it, the blade upright
    const eH = v3(KH.tip).sub(v3(KH.heel)).normalize();
    const knifeG: GoalFn = (tt) => {
      const [a, sl, x] = kn.at(tt);
      const E = V(0, -Math.sin(a * DEGR), Math.cos(a * DEGR));
      const A = handAxesFor(s, [eH.x, eH.y, eH.z], E, KH.v, V(0, -1, 0));
      return { side: s, pt: V(x, yB + 0.0012, zT + sl), e: KH.tip as unknown as HandPt, fingers: A.f, palm: A.n, sw: 30 };
    };
    lines[s].hold('knife', total + 1, knifeG);
    held.push({ object: 'chef_knife', side: s, t0: 0, t1: -1 });
    // the guide hand: the fingertips on the food just behind the blade, the fingers bent toward it, the palm down
    const guideRow = (x: number) => row(V(x, yB + fH + 0.003, zF), V(k * 0.55, -0.75, 0.25), V(k * 0.15, -0.55, -0.6), TIPS_PT);
    const guideG: GoalFn = (tt) => rowGoal(fs, guideRow(gx.at(tt)[0]), 25);
    const offG: GoalFn = () => byPalm(fs, V(-k * 0.24, KITCHEN.top + 0.012, KITCHEN.near + 0.12), PALM_PT, V(-k * 0.25, -0.1, 1), V(0, -1, 0.05), 25);
    const hf = lines[fs];
    hf.hold('rest0', 1, () => byPalm(fs, V(-k * 0.2, KITCHEN.top + 0.12, 0.3), PALM_PT, V(-k * 0.2, -0.5, 0.8), V(0, -0.8, -0.4), 25));
    hf.move('guide', P.start - 300, guideG);
    hf.hold('guide', Math.max(1, tg - hf.t), guideG);
    hf.move('off', 420, offG);
    hf.hold('off', Math.max(1, total - hf.t), offG);
    for (let q = 0; q <= total; q += 200) lookPts.push({ t: q, p: V(kn.at(q)[2] - k * 0.01, yB + 0.01, zF) });
  } else if (spec.kind === 'knead') {
    // ---- kneading: push down and away with the heels, fold the far half back, a quarter turn ----
    const P = PREP.knead, D = KITCHEN.dough;
    const top = KITCHEN.top, zD = P.z;
    const n = ri(P.n);
    seatKind = 'kitchen';
    const HEEL: HandPt = [0.006, 0.03, 0.005];
    const hk = { l: new Keys(), r: new Keys() };
    const dk = new Keys();
    /** The dough's height over the counter at flat f (the mesh: a sphere r scaled h (1 - f / 2)). */
    const hgt = (f: number, fold = 0) => 2 * D.r * D.h * (1 - 0.5 * f) * (1 + 0.12 * fold);
    /** A hand's row: a point in the dough's frame (turned by `yaw` about its centre, + = left), fingers, palm normal, the effector. */
    const at = (sd: 'l' | 'r', yaw: number, x: number, y: number, z: number, f: Vector3, nrm: Vector3, e: readonly number[]) => {
      const kk = k_(sd);
      const p = yawV(yaw, V(kk * x, 0, z)).add(V(0, y, zD));
      return row(p, yawV(yaw, V(kk * f.x, f.y, f.z)), yawV(yaw, V(kk * nrm.x, nrm.y, nrm.z)), e);
    };
    const pushA = (sd: 'l' | 'r') => at(sd, 0, 0.045, top + hgt(0) + 0.004, -0.035, V(0.22, 0.18, 1), V(0, -1, 0.28), HEEL);
    const pushB = (sd: 'l' | 'r') => at(sd, 0, 0.05, top + hgt(1) + 0.002, -0.035 + P.fwd, V(0.25, 0.1, 1), V(0, -1, 0.3), HEEL);
    const lift = (sd: 'l' | 'r') => at(sd, 0, 0.05, top + hgt(1) + 0.05, P.fwd + 0.02, V(0.15, -0.55, 0.8), V(0, -0.75, -0.55), TIPS_PT);
    const far = (sd: 'l' | 'r') => at(sd, 0, 0.045, top + 0.022, D.r * 1.55 + 0.02, V(0.1, -0.8, 0.55), V(0, -0.55, -0.8), TIPS_PT);
    const foldTop = (sd: 'l' | 'r') => at(sd, 0, 0.045, top + hgt(0.3) + 0.045, 0.03, V(0.1, -0.6, 0.45), V(0, -0.7, -0.6), TIPS_PT);
    const foldEnd = (sd: 'l' | 'r') => at(sd, 0, 0.045, top + hgt(0.3, 1) + 0.01, -0.02, V(0.1, -0.45, 0.85), V(0, -0.9, -0.4), TIPS_PT);
    const side = (sd: 'l' | 'r', yaw: number) => at(sd, yaw, D.r * 1.08 + 0.006, top + 0.04, 0, V(0.1, -0.35, 1), V(-1, -0.25, 0), PALM_PT);
    const hover = (sd: 'l' | 'r') => at(sd, 0, 0.09, top + 0.15, -0.045, V(0.2, -0.4, 1), V(0, -0.9, 0.3), PALM_PT);
    const restOn = (sd: 'l' | 'r') => at(sd, 0, 0.16, top + 0.012, -0.08, V(0.3, -0.1, 1), V(0, -1, 0.05), PALM_PT);
    lean.to(0, 700, P.lean); pitch.to(0, 700, 12);
    for (const sd of ['l', 'r'] as const) hk[sd].add(0, hover(sd), true);
    dk.add(0, [0, 0, 0, 0, 0], true);
    let t = P.start;
    for (const sd of ['l', 'r'] as const) hk[sd].add(t - 1, pushA(sd), true);
    let yaw = 0;
    const kneads: NonNullable<PrepEvents['kneads']> = [];
    const pushes: [number, number][] = [];
    for (let c = 0; c < n; c++) {
      const jit = 1 + (R() - 0.5) * 0.08;
      const tp = P.push * jit, tr = P.reach * jit, tf = P.fold * jit, tsd = P.side * jit, ttn = P.turn * jit, tb = P.back * jit;
      const t0 = t;
      // push
      for (const sd of ['l', 'r'] as const) hk[sd].add(t, pushA(sd), true);
      dk.add(t, [0, 0, 0, yaw, 0], true);
      t += tp;
      for (const sd of ['l', 'r'] as const) hk[sd].add(t, pushB(sd), true);
      dk.add(t, [1, 1, P.fwd * 0.45, yaw, 0], true);
      pushes.push([Math.round(t0), Math.round(t)]);
      extraT.push(Math.round(t));
      const tf0 = t;
      // reach over to the far edge, fold it back over the top
      t += tr * 0.45;
      for (const sd of ['l', 'r'] as const) hk[sd].add(t, lift(sd));
      t += tr * 0.55;
      for (const sd of ['l', 'r'] as const) hk[sd].add(t, far(sd), true);
      dk.add(t, [1, 1, P.fwd * 0.45, yaw, 0], true);
      t += tf * 0.5;
      for (const sd of ['l', 'r'] as const) hk[sd].add(t, foldTop(sd));
      dk.add(t, [0.55, 0.45, P.fwd * 0.2, yaw, 0.7]);
      t += tf * 0.5;
      for (const sd of ['l', 'r'] as const) hk[sd].add(t, foldEnd(sd), true);
      dk.add(t, [0.3, 0.05, 0, yaw, 1], true);
      const tf1 = t;
      // to the sides, the quarter turn (the dough turns 90 deg, the hands round it by turnDeg)
      t += tsd;
      for (const sd of ['l', 'r'] as const) hk[sd].add(t, side(sd, 0), true);
      const tt0 = t;
      t += ttn;
      for (const sd of ['l', 'r'] as const) hk[sd].add(t, side(sd, k * P.turnDeg), true);
      yaw += k * 90;
      dk.add(t, [0.2, 0, 0, yaw, 0.6], true);
      const tt1 = t;
      // back up onto the top (after the last turn: off the dough, the hands come to rest beside it)
      t += tb * 0.55;
      if (c < n - 1) for (const sd of ['l', 'r'] as const) hk[sd].add(t, at(sd, 0, 0.06, top + hgt(0.1) + 0.05, -0.03, V(0.2, 0, 1), V(0, -1, 0.15), HEEL));
      t += tb * 0.45;
      dk.add(t, [0, 0, 0, yaw, 0], true);
      kneads.push({ push: [Math.round(t0), Math.round(tf0)], fold: [Math.round(tf0), Math.round(tf1)], turn: [Math.round(tt0), Math.round(tt1)] });
    }
    for (const sd of ['l', 'r'] as const) { hk[sd].add(t + 120, at(sd, 0, 0.13, top + 0.07, -0.06, V(0.3, -0.3, 1), V(0, -1, 0.1), PALM_PT)); hk[sd].add(t + 650, restOn(sd), true); }
    total = Math.round(t + 650 + P.end);
    ev.kneads = kneads; ev.pushes = pushes;
    prep = { kind: 'knead', m, dough: { x: 0, z: zD, path: [] } };
    const dpath: number[][] = [];
    for (let q = 0; q <= total; q += 33) { const v = dk.at(q); dpath.push([q, r3(v[0]), r3(v[1]), r4(v[2]), Math.round(v[3] * 10) / 10, r3(v[4])]); }
    prep.dough!.path = dpath;
    for (const sd of ['l', 'r'] as const) lines[sd].hold('knead', total + 1, (tt) => rowGoal(sd, hk[sd].at(tt), 25));
    // the trunk rocks into each push (the shoulders over the hands), the hips dip a little
    rockAt = (tt) => {
      let w = 0;
      for (const [a, b] of pushes) { if (tt < a - 200) break; const u = (tt - a) / (b - a); w = Math.max(w, u < 0 ? 0 : u <= 1 ? ss(u) : 1 - ss((tt - b) / 420)); }
      return { lean: P.rock * w, pz: 0.03 * w, dy: -P.dip * w };
    };
    for (let q = 0; q <= total; q += 300) lookPts.push({ t: q, p: V(0, top + 0.04, zD + 0.02) });
  } else {
    // ---- a handsaw at the workbench: the free hand pins the plank, push / pull strokes through the overhang ----
    const P = PREP.saw, S = PREP_HAND.saw, PK = KITCHEN.plank;
    seatKind = 'workbench'; seatH = PK.top;
    const cutX = k * PK.cut;
    planeX = cutX;
    const z0 = PK.z - PK.d / 2, z1 = PK.z + PK.d / 2, yT = PK.top + PK.t, yB = PK.top;
    const D = V(0, -Math.sin(P.beta * DEGR), Math.cos(P.beta * DEGR));
    const Vw = ortho(V(0, -1, 0), D);
    const A = handAxesFor(s, S.u, D, S.v, Vw);
    /** The kerf's contact (the middle of the teeth line's chord through what is left of the plank) at depth p. */
    const contact = (p: number) => {
      const c = kerfC(p);
      const za = Math.max(z0, c - yT), zb = Math.min(z1, c - yB);
      const zm = (za + zb) / 2;
      return V(cutX, c - zm, zm);
    };
    // [a (the tooth in the kerf, m from the grip along the blade), p (the kerf's depth 0..1), lift (m, out of the kerf)]
    const sk = new Keys();
    sk.add(0, [0.3, 0, 0.12], true);
    let t = P.ready;
    const sm = P.start;
    sk.add(t - 1, [sm.mid + sm.len / 2, 0, 0.0], true);
    const saws: NonNullable<PrepEvents['saws']> = [];
    let p = 0;
    const nFull = ri(P.n);
    const nAll = sm.n + nFull;
    // the starting strokes take the kerf to ~8 %, the full ones the rest (a little less at the end: the last strokes are lighter)
    const dpS = 0.08 / sm.n;
    const wts = Array.from({ length: nFull }, (_, i) => 1.15 - (0.35 * i) / Math.max(1, nFull - 1));
    const wsum = wts.reduce((a, b) => a + b, 0);
    for (let i = 0; i < nAll; i++) {
      const start = i < sm.n;
      const L = start ? sm.len : rr(P.len) * (i === nAll - 1 ? 0.8 : 1);
      const mid = start ? sm.mid : P.mid + (R() - 0.5) * 0.02;
      const tp = start ? sm.push : rr(P.push), tl = start ? sm.pull : rr(P.pull);
      const dp = start ? dpS : (0.92 * wts[i - sm.n]) / wsum;
      const t0 = t;
      sk.add(t, [mid + L / 2, p, 0], true);
      t += tp;
      p = Math.min(1, p + dp);
      sk.add(t, [mid - L / 2, p, 0], true);
      const t1 = t;
      if (i === nAll - 1) { p = 1; break; }
      t += tl;
      saws.push({ push: [Math.round(t0), Math.round(t1)], pull: [Math.round(t1), Math.round(t)], len: r3(L) });
      ev.pushes.push([Math.round(t0), Math.round(t1)]); ev.strokeLen.push(r3(L));
      extraT.push(Math.round(t1));
    }
    {
      const last = sk.ts[sk.ts.length - 1];
      const L = sk.vs[sk.vs.length - 1];
      const prevA = sk.vs[sk.vs.length - 2][0];
      saws.push({ push: [Math.round(sk.ts[sk.ts.length - 2]), Math.round(last)], pull: [Math.round(last), Math.round(last)], len: r3(prevA - L[0]) });
      ev.pushes.push([Math.round(sk.ts[sk.ts.length - 2]), Math.round(last)]); ev.strokeLen.push(r3(prevA - L[0]));
    }
    const tDrop = Math.round(t + 20);
    ev.drop = tDrop; ev.saws = saws;
    // through: the saw eased back a little and lifted just out of the cut, held
    sk.add(t + 500, [0.2, 1, 0.035], true);
    sk.add(t + 900, [0.21, 1, 0.04], true);
    total = Math.round(t + 900 + P.end);
    const kerf: [number, number][] = [];
    for (let q = 0; q <= total; q += 40) kerf.push([q, r3(Math.min(1, sk.at(q)[1]))]);
    kerf.push([tDrop, 1]);
    kerf.sort((a, b) => a[0] - b[0]);
    prep = { kind: 'saw', m, plank: { z: PK.z, x0: r3(-k * PK.x0), x1: r3(k * PK.x1), cut: r3(cutX), edge: r3(k * PK.edge) }, kerf, drop: tDrop };
    const sawG: GoalFn = (tt) => {
      const [a, pp, lift] = sk.at(tt);
      const K = contact(Math.min(1, pp)).add(V(0, lift * 0.85, -lift * 0.3));
      return { side: s, pt: K, e: sawTooth(a) as HandPt, fingers: A.f, palm: A.n, sw: 30 };
    };
    lines[s].hold('saw', total + 1, sawG);
    held.push({ object: 'handsaw', side: s, t0: 0, t1: -1 });
    const pinG: GoalFn = () => byPalm(fs, V(-k * 0.12, yT + 0.002, PK.z - 0.01), PALM_PT, V(-k * 0.3, -0.08, 1), V(0, -1, 0.05), 25);
    const hf = lines[fs];
    hf.hold('rest0', 1, () => byPalm(fs, V(-k * 0.2, yT + 0.12, 0.32), PALM_PT, V(-k * 0.2, -0.5, 0.8), V(0, -0.8, -0.4), 25));
    hf.move('pin', P.ready - 250, pinG);
    hf.hold('pin', Math.max(1, total - hf.t), pinG);
    lean.to(0, 700, P.lean); twist.to(0, 700, k * P.twist); pitch.to(0, 700, 12);
    // the body rocks with the saw: forward (the pelvis and the shoulder, the trunk a little further over) as the hand
    // pushes out, back as it pulls in, so the shoulder adds to the arm's stroke
    const aB = P.mid + P.len[1] / 2, aF = P.mid - P.len[1] / 2;
    rockAt = (tt) => {
      const [a, pp, lift] = sk.at(tt);
      const w = clamp01((aB - a) / (aB - aF)) * (1 - clamp01(lift / 0.08)) * (pp > 0 || tt > P.ready ? 1 : 0);
      return { lean: P.rock * w, pz: P.rockZ * w, dy: -0.01 * w };
    };
    for (let q = 0; q <= total; q += 250) lookPts.push({ t: q, p: contact(Math.min(1, sk.at(q)[1])).add(V(0, 0.01, 0)) });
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
  const feet = feetOf(C, []), pel = pelvisOf(C, feet);
  const times = new Set<number>();
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 0; i <= nF; i++) times.add(Math.round(Math.min(total, i * FRAME_MS)));
  for (const x of extraT) if (x > 0 && x < total) times.add(x);
  const ts = [...times].sort((a, b) => a - b);
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  let swNow: number | undefined;
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  for (const [i, tt] of ts.entries()) {
    const rk = rockAt(tt);
    const lv = lean.at(tt) + rk.lean;
    const look = lookAtT(tt);
    const F: DFrame = { px: pel.x(tt), pz: pel.z(tt) + rk.pz - 0.0022 * lv, hy: C.hyStand - 0.015 * ss(tt / 500) + rk.dy, yaw: 0, lean: lv, twist: twist.at(tt), legs: feet.at(tt), arms: { l: REST, r: REST }, ...(look ? { look: { pt: look, w: lw.at(tt) } } : {}) };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    for (const sd of [s, fs] as const) {
      if (!lines[sd].segs.length) continue;
      if (sd === fs) g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        const key = `${sd}:${name.includes('@') ? name.split('@')[1] : name}`;
        let c = grips.get(key);
        if (!c) { c = sd === s && planeX !== undefined ? planeGrip(j, rootL, loc(goal), planeX - root.x) : bestGrip(j, rootL, loc(goal)); grips.set(key, c); }
        return gripped(goal, c);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal), moving = at0.moving;
      // (the saw: the swivel tracked frame to frame so the elbow stays in the stroke plane)
      if (sd === s && planeX !== undefined) { swNow = planeGrip(j, rootL, goal, planeX - root.x, swNow ?? goal.sw).sw; goal.sw = swNow; }
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      // a long tool (the tip / the tooth far from the wrist): the hand's turn eased toward the one it reached, solved again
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
    if (tt < PREP.blendIn) {
      out = { ...j } as JointPose;
      const w = ss(tt / PREP.blendIn);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: tt, joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    errs.push(e);
  }
  return { keys, durationMs: Math.round(total), beatMs, seat: { kind: seatKind, h: seatH, prep: prep! }, held, events: ev, err: errs };
}

/** clip.handtool's prep fields (compile.ts; absolute ms). */
export function prepClipEvents(ev: PrepEvents, sh: (x: number) => number): Partial<ClipHandTool> {
  const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
  return {
    ...(ev.chops ? { chops: ev.chops.map((c) => sh(c.t)) } : {}),
    ...(ev.runs ? { runs: ev.runs.map(w2) } : {}),
    ...(ev.sweep ? { sweep: w2(ev.sweep) } : {}),
    ...(ev.kneads ? { kneads: ev.kneads.map((c) => ({ push: w2(c.push), fold: w2(c.fold), turn: w2(c.turn) })) } : {}),
    ...(ev.saws ? { saws: ev.saws.map((c) => ({ push: w2(c.push), pull: w2(c.pull), len: c.len })) } : {}),
    ...(ev.drop !== undefined ? { drop: sh(ev.drop) } : {}),
  };
}
