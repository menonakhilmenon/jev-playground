// Hand tasks at a desk, a table or a counter (docs/table.md): typing on a keyboard / working at a computer, writing
// with a pen / signing a paper, eating with a fork (and a knife) or soup with a spoon, drinking from a cup / a mug / a
// glass, and stirring a pot on a stove are staged for the whole clip, the hands solved per frame onto the things they
// work on (props.ts TABLE_PROPS / TABLE_HAND: the keyboard, the paper, the plate, the pot, the mouth).
//
// Why (audit 1223f, out/audit-1223f, out/table/before): nothing put the body at a desk or a stove. "type on a keyboard"
// played a standing forward bend with the arms hanging (look_down / lean_forward / reach_forward picks); "cook stirring
// a pot" bent down and then held a hand at the chin (a custom pose) or both arms straight out, never a circle; "eat
// with a fork" reached down and (one seed) never came up to the mouth; "drink from a cup" brought a hand near the mouth
// with nothing in it and the head tipping down. The router can only pick held poses, so no pick taps, stirs or bites.
//
// The seated tasks (type, write, eat, soup) start seated on the chair staging's body model (chair.ts seatedParams /
// chairPose: the pelvis on a 44 cm seat, the thighs level, the shins vertical) at a desk / table drawn in front of the
// seat; the standing ones (stir, drink) stand on the rest legs with the trunk leaning a little. Each frame the hands are
// solved (floorreach.solveArm, projectFeasible) onto a point of a hand prop (the tines, the ladle's bowl, the cup's rim,
// the pen's tip) or the palm, with the wrist carried on from the previous frame; the head aims at what the eyes are on.
// Numbers: typing ~6-8 keystrokes/s in bursts; stirring ~1 rev/s; a bite cycle ~3 s with ~1.5 s of chewing; a sip with
// the head back 15-25 deg. Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, clampEuler, fkFull, groundOffset, type FkResult, type JointPose } from './skeleton.js';
import { lookAt, solveArm } from './floorreach.js';
import { anatomicalBlend, projectFeasible } from './anatomy/feasible.js';
import { slerpEuler } from './motionlib/adapt.js';
import { chairPose, chairRoot, namesChairSit, seatedParams, type ChairP } from './chair.js';
import { handPoint, PALM_PT, type HandPt } from './groom.js';
import { TABLE_HAND, TABLE_PROPS, utensilPoint } from './props.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_TABLE=0). */
export const TABLE_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_TABLE !== '0' };
/** false = the old behaviour for video games (the beats' picks; env HUMANOID_GAMEPAD=0). */
export const GAMEPAD_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_GAMEPAD !== '0' };

export type TableKind = 'type' | 'write' | 'eat' | 'soup' | 'drink' | 'stir' | 'game';
export type Vessel = 'cup' | 'mug' | 'glass';
export interface TableSpec {
  kind: TableKind;
  /** The working hand (the fork, the ladle, the pen, the cup; typing: the mouse hand). */
  side: 'l' | 'r';
  /** Drinking: the vessel; hot = a mug in both hands, blown on first; gulps = a long drink (a glass of water). */
  vessel?: Vessel; hot?: boolean; gulps?: boolean;
  /** Typing: a mouse episode ("work at the computer"). Writing: a signature (else lines of writing). */
  mouse?: boolean; sign?: boolean;
}

// ---------- words ----------
const TYPE_W = /\btyp(?:e|es|ed|ing)\b(?!\s+(?:of|is|was|for)\b)|\bkeyboard\b|\b(?:work|works|working|worked|sit|sits|sitting)\s+(?:\w+\s+){0,2}?(?:at|on)\s+(?:the |a |your |his |her |their |my )?(?:computer|laptop|pc|desk|keyboard)\b|\b(?:use|uses|using)\s+(?:a |the |your |his |her |their |my )?(?:computer|laptop|keyboard)\b|\bcod(?:e|es|ing) (?:on|at)\b|\b(?:answer|write|writes|writing|send|sends)s? (?:an |some )?e-?mails?\b/;
const NOT_TYPE = /\b(?:blood|what|which|this|that|my|your|his|her|their|personality|font) type\b|\btype of\b|\bstereotyp\w*|\bprototyp\w*|\btypical\w*/;
const WRITE_W = /\b(?:write|writes|writing|wrote)\s+(?:\w+\s+){0,3}?(?:with a pen|with a pencil|a letter|a note|notes|on (?:a |the )?(?:paper|page|notepad)|in (?:a |the |your |his |her )?(?:notebook|journal|diary)|down)\b|\bwith a (?:pen|pencil)\b|\bsign(?:s|ing|ed)?\s+(?:a |the |your |his |her |their |some )?(?:paper|papers|document|documents|contract|form|letter|check|cheque|autograph)\b|\bsign (?:your|his|her|their|my) name\b|\btake notes\b|\btakes notes\b|\btaking notes\b/;
const EAT_W = /\beat(?:s|ing)?\b|\bate\b|\bdin(?:e|es|ing)\b|\bhav(?:e|es|ing) (?:dinner|lunch|breakfast|a meal|supper)\b|\b(?:a |his |her |their |your )?(?:fork|forkful)\b/;
const NOT_EAT = /\beat(?:s|ing)? (?:your|his|her|their|my|one's) words\b|\beat(?:s|ing)? (?:my|your) dust\b|\beat(?:s|ing)? humble pie\b|\beat(?:s|ing)? (?:away|into|up the)\b|\beat(?:s|ing)? (?:him|her|them|me) (?:alive|up)\b|\bwhat'?s eating\b|\bate (?:him|her|them) up\b/;
const SOUP_W = /\bsoup\b|\bcereal\b|\bbroth\b|\bstew\b|\bporridge\b|\boatmeal\b|\bwith a spoon\b|\bspoonful\b/;
const DRINK_W = /\bdrink(?:s|ing)?\b(?!\s+in\b)|\bdrank\b|\bsip(?:s|ping|ped)?\b|\bgulp\w*|\bchug(?:s|ging)?\b|\bswig\b|\b(?:a |some |his |her |their |your )?(?:coffee|tea|cocoa)\b/;
const NOT_DRINK = /\bdrink(?:s|ing)? (?:it )?in the\b|\bdrink(?:s|ing)? to (?:that|you)\b|\bdrinking problem\b/;
const STIR_W = /\bstir(?:s|ring|red)?\b(?!\s+(?:up|crazy)\b)|\bcook(?:s|ing|ed)?\b(?!\s+(?:up|the books)\b)|\bsimmer\w*|\bsaut[eé]\w*|\bon the stove\b/;
const NOT_STIR = /\bstir(?:s|ring|red)? (?:up|crazy|things up)\b|\bcook(?:s|ing|ed)? up\b|\bcook(?:s|ing|ed)? the books\b|\bstir(?:s|ring)? (?:\w+ )?(?:coffee|tea|drink)\b/;
// video games with a controller: "play video games", "game on the console", "play the xbox", "with a game controller"
const GAME_W = /\bvideo ?-?games?\b|\bplay(?:s|ing|ed)?\s+(?:on\s+)?(?:the\s+|a\s+|some\s+|his\s+|her\s+|their\s+|your\s+|my\s+)?(?:xbox|playstation|ps[2-5]|nintendo|switch|wii|console|fortnite|minecraft|mario\s+kart|call\s+of\s+duty|fifa|gta)\b|\bgam(?:e|es|ing|ed)\s+on\s+(?:the\s+|a\s+|his\s+|her\s+|their\s+|your\s+|my\s+)?(?:console|xbox|playstation|ps[2-5]|switch|tv)\b|\b(?:game|gaming|xbox|playstation|ps[2-5])\s+(?:controller|pad)s?\b|\bgame-?pads?\b|\bjoy-?pads?\b|\b(?:with|holding|hold|holds|using|use)\s+(?:a|the|his|her|their|your|my)\s+controller\b|\bconsole\s+games?\b/;
/** Not a seated controller game: the idioms, a board / card / ball game, a game designer, an arcade cabinet. */
const NOT_GAME = /\bgame\s+over\b|\bgame\s+of\s+(?:life|thrones|chess|cards|tag|catch)\b|\b(?:board|card|ball|drinking|waiting|blame|name)\s+games?\b|\bvideo\s+game\s+(?:character|designer|developer|music)\b|\barcade\b|\bvr\b|\bvirtual\s+reality\b|\bnintendo\s+switch\s+off\b/;
/** Not at a desk / table / counter at all (moving, an explicit standing desk or a seat sequence chair.ts stages). */
const NOT_TABLE = /\bwalk\w*|\brun(?:s|ning)?\b|\bjump\w*|\bdanc\w*|\bstand(?:s|ing)? up\b|\bgets? up\b|\bstanding\b|\bthen (?:stand|rise|leave)\w*/;

/** The table task a prompt names, or undefined (look-alikes: "type of person", "cook up a plan", "eat your words", "drink in the view", "stir up trouble"). */
export function tableOf(text: string, hand?: string): TableSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim() || NOT_TABLE.test(s)) return undefined;
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b/.test(s) || hand === 'left' ? 'l' : 'r';
  const hits: [TableKind, number][] = [];
  const at = (re: RegExp) => { const m = s.match(re); return m ? m.index ?? 0 : -1; };
  const add = (k: TableKind, i: number) => { if (i >= 0) hits.push([k, i]); };
  if (!NOT_TYPE.test(s)) add('type', at(TYPE_W));
  add('write', at(WRITE_W));
  if (!NOT_EAT.test(s)) add(SOUP_W.test(s) && !/\bfork\b/.test(s) ? 'soup' : 'eat', at(EAT_W) >= 0 ? at(EAT_W) : SOUP_W.test(s) && /\b(?:spoon|sip|slurp)\w*/.test(s) ? at(SOUP_W) : -1);
  if (!NOT_DRINK.test(s)) add('drink', at(DRINK_W));
  if (!NOT_STIR.test(s)) add('stir', at(STIR_W));
  if (GAMEPAD_STAGING.on && !NOT_GAME.test(s)) add('game', at(GAME_W));
  if (!hits.length) return undefined;
  // a pen beats the keyboard ("write a letter with a pen"), else the earliest words
  hits.sort((a, b) => a[1] - b[1]);
  let kind = hits.find((h) => h[0] === 'game') ? 'game' : hits.find((h) => h[0] === 'write') && /\bpen\b|\bpencil\b|\bsign\w*|\bpaper\b|\bnotebook\b|\bletter\b/.test(s) ? 'write' : hits[0][0];
  // "write an email" types
  if (kind === 'write' && /\be-?mails?\b|\bon (?:the |a )?(?:computer|laptop|keyboard)\b/.test(s)) kind = 'type';
  // eating soup is a spoon; "drink soup" too
  if (kind === 'drink' && SOUP_W.test(s) && !/\b(?:cup|mug|glass)\b/.test(s)) kind = 'soup';
  // "cook" alone with eating / drinking words is the meal
  if (kind === 'stir' && !/\bstir\w*|\bpot\b|\bpan\b|\bstove\b|\bsimmer\w*|\bsaut\w*/.test(s) && hits.some((h) => h[0] !== 'stir')) kind = hits.find((h) => h[0] !== 'stir')![0];
  // cooking pancakes is the pan flip at the cooker (craft.ts, docs/craft.md; HUMANOID_PANCAKE=0 keeps it the stir)
  if (kind === 'stir' && (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_PANCAKE !== '0' && /\b(?:pancakes?|crepes?|crêpes?|flapjacks?|hotcakes?)\b/.test(s) && !/\bstir\w*|\bpot\b|\bsoup\b|\bsauce\b|\bbatter\b/.test(s)) return undefined;
  // a seat sequence (sit down, then ...) with no task words chair.ts does not stage stays there
  if ((kind === 'type' || kind === 'write') && namesChairSit(s) && /\bsit(?:s|ting)? down\b|\btakes? a seat\b/.test(s)) return undefined;
  const spec: TableSpec = { kind, side };
  if (kind === 'drink') {
    const glass = /\bglass\b|\bwater\b|\bjuice\b|\bmilk\b|\blemonade\b|\bsoda\b|\bbeer\b|\bwine\b/.test(s);
    const hot = !glass && /\bhot\b|\bcoffee\b|\btea\b|\bcocoa\b|\bsteaming\b|\bmug\b/.test(s);
    spec.vessel = glass ? 'glass' : hot ? 'mug' : 'cup';
    if (hot) spec.hot = true;
    if (/\bglass of water\b|\bgulp\w*|\bchug\w*|\bthirst\w*|\bdown (?:a|the) \w+\b|\bin one go\b/.test(s)) spec.gulps = true;
  }
  if (kind === 'type' && /\bwork\w*|\bcomputer\b|\bbrows\w*|\bmouse\b|\bclick\w*|\bonline\b|\binternet\b|\bpc\b/.test(s)) spec.mouse = true;
  if (kind === 'write' && /\bsign\w*/.test(s)) spec.sign = true;
  return spec;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }
export interface TableBeat { beatIndex: number; budgetMs?: number }
export interface TableRun { spec: TableSpec; beats: TableBeat[]; tempo?: string }

/** The table run: every beat of the clip (the prompt names the task; it is the whole clip, as a gym / hop run). */
export function tableRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): TableRun | undefined {
  if (!TABLE_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const hand = d.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right');
  const spec = tableOf(d.prompt, /\bleft\b/.test((d.prompt ?? '').toLowerCase()) ? hand : undefined);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })), tempo: beats[0].tempo };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function tableParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

/** The seated tasks (at a desk / table, on a chair). */
export const seatedKind = (k: TableKind) => k === 'type' || k === 'write' || k === 'eat' || k === 'soup' || k === 'game';
/** The seat prop of a task (props.ts seatObject). */
export const seatKindOf = (spec: TableSpec) => (spec.kind === 'game' ? 'gaming' : spec.kind === 'type' ? 'computer' : spec.kind === 'write' ? 'writing' : spec.kind === 'eat' ? 'dining' : spec.kind === 'soup' ? 'dining_soup' : 'stove');

// ---------- numbers ----------
/**
 * Timing and amplitudes (ms, Hz, m, deg). Typing: keystrokes at 6-8 /s in 1.2-2.8 s bursts, a 7 mm dip of the hand a
 * stroke; glances at the keys every 2.5-4.5 s. Stirring: 1 rev/s, the ladle's bowl on a 5.5 cm circle; a taste with a
 * blow. Eating: a bite ~3 s (down, scoop, up, bite, back, chew ~1.5 s). Drinking: a sip with the neck and head back ~14 deg
 * (~21 deg measured with the lean) and the cup ~35 deg more in the head's frame; a glass of water gulped with the head back ~26 deg.
 */
export const TABLE = {
  blendIn: 550,
  type: { span: [9000, 12500] as const, rate: [6.2, 8.0] as const, burst: [1200, 2800] as const, pause: [350, 1100] as const, dip: 0.007, tapMs: 110, glanceEvery: [2500, 4500] as const, glance: [500, 800] as const, lean: 14, mouse: { reach: 420, use: 1700, hz: 1.4, amp: 0.018 } },
  write: { span: [8500, 12000] as const, loopHz: 4.2, loop: 0.0045, line: 2300, ret: 420, lineGap: 0.03, width: 0.13, lean: 17, sign: { loopHz: 3.2, loop: 0.008, ms: 1900 } },
  eat: { bites: [3, 5] as const, down: 480, cut: 1000, cutHz: 2.8, scoop: 260, up: 620, bite: 380, out: 240, back: 520, chew: [900, 1300] as const, chewHz: 1.7, lean: 8 },
  soup: { sips: [3, 5] as const, dip: 450, scoop: 220, up: 720, sip: 420, back: 520, pause: [700, 1100] as const, lean: 9 },
  drink: { hold: [900, 1400] as const, up: 650, sip: [850, 1150] as const, down: 600, headBack: 14, tilt: 34, blow: 900, gulp: { ms: 2600, headBack: 26, tilt: [40, 72] as const, hz: 1.3 } },
  stir: { span: [9000, 11500] as const, hz: 1.0, r: 0.055, handR: 0.6, depth: 0.05, lean: 11, taste: { out: 380, up: 680, blow: 750, sip: 520, back: 1000 } },
  game: { span: [12500, 13500] as const, lean: 9, rate: [5.5, 7.0] as const, burst: [700, 1600] as const, pause: [250, 700] as const, mash: [8.0, 9.5] as const, press: 120, dip: 0.007, tilt: [18, 26] as const, turnMs: [900, 1300] as const, trunk: 0.38, excite: { lean: 22, up: 0.05 }, pump: { n: 2, ms: 330, drop: 0.17 }, drop: 36 },
};
/**
 * The video-game set (seat frame, m: +X the player's left, +Z the way they face) and the controller (pad frame: +X its
 * left as held, +Y its top face, +Z away from the player; the origin its middle): the TV on a low stand in front of the
 * sofa (the screen's centre, size, the stand); the pad's body, its two grips (centres, radii), the sticks (their
 * tops), the face buttons; the palm on each grip; mirrored in props.ts. The pad is held in front of the belly
 * (chest frame `at`), its top tipped `tip` toward the eyes.
 */
export const GAME = {
  tv: { z: 1.75, y: 0.9, w: 0.98, h: 0.56, stand: 0.46 },
  pad: { w: 0.15, t: 0.028, d: 0.062, grip: { x: 0.052, y: -0.014, z: -0.034, r: 0.023, l: 0.045 }, stick: { x: 0.03, y: 0.019, z: 0.004 }, palm: { x: 0.068, y: -0.022, z: -0.036 } },
  at: [0, -0.13, 0.28] as const, tip: 0.72,
} as const;

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };

// ---------- hand goals ----------
/** A hand goal (character frame of the run): the hand point `e` (hand terms) on `pt`, the fingers / palm so, the elbow swivel. */
export interface Goal { side: 'l' | 'r'; pt: Vector3; e: HandPt; fingers: Vector3; palm: Vector3; sw: number; /** A held prop's axis (world): the grip may roll about it (bestGrip). */ axis?: Vector3; /** The axis may tip this far (deg) from the asked direction (bestGrip searches a cone). */ cone?: number; /** Other effector points the same grip must also reach (world offsets from pt: a grip shared along a path). */ also?: Vector3[] }
/** The palm normal of a hand whose fingers and thumb side point so (groom.ts palmFrom). */
function palmFrom(s: 'l' | 'r', fingers: Vector3, thumb: Vector3): Vector3 {
  return s === 'l' ? new Vector3().crossVectors(fingers, thumb).normalize() : new Vector3().crossVectors(thumb, fingers).normalize();
}
function thumbOf(s: 'l' | 'r', palm: Vector3, fingers: Vector3): Vector3 {
  return new Vector3().crossVectors(palm, fingers).multiplyScalar(k_(s)).normalize();
}
/** A goal from the thumb-side axis (a held prop's axis) and a hint for the fingers. */
function byAxis(s: 'l' | 'r', pt: Vector3, e: HandPt, thumb: Vector3, hint: Vector3, sw = 20): Goal {
  const t = thumb.clone().normalize();
  const fingers = ortho(hint, t);
  return { side: s, pt, e, fingers, palm: palmFrom(s, fingers, t), sw };
}
/**
 * A goal for a held prop: the hand-terms direction `u` (the prop's axis in the hand, props.ts TABLE_HAND) along the
 * world direction `d`, the fingers near `hint` (the grip then rolls about `d`, bestGrip).
 */
export function byDir(s: 'l' | 'r', pt: Vector3, e: HandPt, u: readonly number[], d: Vector3, hint: Vector3, sw = 20): Goal {
  const D = d.clone().normalize();
  const F0 = ortho(hint, D), N0 = palmFrom(s, F0, D);
  const uu = V(u[0], u[1], u[2]).normalize();
  const w0 = N0.clone().multiplyScalar(uu.x).addScaledVector(F0, uu.y).addScaledVector(D, uu.z).normalize();
  const q = new Quaternion().setFromUnitVectors(w0, D);
  return { side: s, pt, e, fingers: F0.clone().applyQuaternion(q).normalize(), palm: N0.clone().applyQuaternion(q).normalize(), sw, axis: D };
}
/** A hand-terms direction from a to b (a prop's axis). */
const dirOf = (a: readonly number[], b: readonly number[]) => [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
/** The goal's prop axis (and the hand with it) tipped `tilt` deg toward the azimuth `az` (deg) about it. */
function tilted(g: Goal, tilt: number, az: number): Goal {
  if (!g.axis || Math.abs(tilt) < 1e-6) return g;
  const p1 = ortho(Math.abs(g.axis.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0), g.axis), p2 = new Vector3().crossVectors(g.axis, p1);
  const ax = p1.multiplyScalar(Math.cos(az * DEG)).addScaledVector(p2, Math.sin(az * DEG)).normalize();
  const q = new Quaternion().setFromAxisAngle(ax, tilt * DEG);
  return { ...g, fingers: g.fingers.clone().applyQuaternion(q), palm: g.palm.clone().applyQuaternion(q), axis: g.axis.clone().applyQuaternion(q) };
}
/** A searched grip: the axis tipped (a cone goal), rolled about it, the elbow's swivel. */
export interface Grip { roll: number; sw: number; tilt: number; az: number }
const gripped = (g: Goal, c: Grip): Goal => ({ ...rolled(tilted(g, c.tilt, c.az), c.roll), sw: c.sw });
/** The goal's grip rolled `deg` about its prop's axis. */
function rolled(g: Goal, deg: number): Goal {
  if (!g.axis || Math.abs(deg) < 1e-6) return g;
  const q = new Quaternion().setFromAxisAngle(g.axis, deg * DEG);
  return { ...g, fingers: g.fingers.clone().applyQuaternion(q), palm: g.palm.clone().applyQuaternion(q) };
}
/** A goal from the fingers and the palm normal (a palm flat on something). */
function byPalm(s: 'l' | 'r', pt: Vector3, e: HandPt, fingers: Vector3, palm: Vector3, sw = 20): Goal {
  const f = fingers.clone().normalize();
  return { side: s, pt, e, fingers: f, palm: ortho(palm, f), sw };
}
function blendGoal(a: Goal, b: Goal, u: number): Goal {
  if (u <= 0) return a;
  if (u >= 1) return b;
  const fingers = a.fingers.clone().lerp(b.fingers, u).normalize();
  const palm = ortho(a.palm.clone().lerp(b.palm, u), fingers);
  return { side: a.side, pt: a.pt.clone().lerp(b.pt, u), e: [lerp(a.e[0], b.e[0], u), lerp(a.e[1], b.e[1], u), lerp(a.e[2], b.e[2], u)], fingers, palm, sw: lerp(a.sw, b.sw, u) };
}
/** The arm onto a goal on a posed body (root-aware groom.solveGoal): solveArm on the palm, then the effector's miss fed back; projected feasible. */
export function solveGoal(j: JointPose, root: Root, goal: Goal, wrist0?: Euler): { arm: Partial<Record<JointName, Euler>>; err: number; clash: number } {
  const s = goal.side;
  const fingers = goal.fingers.clone().normalize();
  const palm = ortho(goal.palm, fingers);
  const thumb = thumbOf(s, palm, fingers);
  const off = (e: readonly number[]) => palm.clone().multiplyScalar(e[0]).addScaledVector(fingers, e[1]).addScaledVector(thumb, e[2]);
  const tgt = goal.pt.clone().sub(off(goal.e)).add(off(PALM_PT));
  let arm: Partial<Record<JointName, Euler>> = {};
  let err = Infinity, clash = 0;
  for (let it = 0; it < 4; it++) {
    const r = solveArm(j, root, { side: s, point: tgt, at: 'palm', fingers, palm, ...(wrist0 ? { wrist0 } : {}) }, [goal.sw]);
    const pj = projectFeasible({ ...j, ...r.arm } as JointPose);
    // (inside the rig's joint boxes too: the compiled keys are clamped to them)
    arm = Object.fromEntries(ARM_J[s].map((n) => [n, clampEuler(n, pj[n])]));
    for (const n of ARM_J[s]) pj[n] = arm[n] as Euler;
    const g = fkFull(pj, root);
    const miss = goal.pt.clone().sub(handPoint(g, s, goal.e));
    err = miss.length();
    clash = r.clash;
    if (err < 0.002) break;
    tgt.addScaledVector(miss, 0.85);
  }
  return { arm, err, clash };
}
/** The grip roll (about a held prop's axis) and the elbow swivel that best put the hand on a goal: on target, nothing through the body, the elbow down and a little out. */
export function bestGrip(j: JointPose, root: Root, goal: Goal, sws0 = [-140, -120, -100, -80, -60, -40, -20, 0, 20, 40, 60, 80, 100]): Grip {
  let best = { roll: 0, sw: goal.sw, tilt: 0, az: 0, v: Infinity };
  const cone = goal.axis && goal.cone ? goal.cone : 0;
  const rolls = goal.axis ? (cone ? [-120, -80, -40, 0, 40, 80, 120] : [-120, -90, -60, -30, 0, 30, 60, 90, 120]) : [0];
  const sws = cone ? [-140, -100, -60, -20, 20, 60, 100] : sws0;
  const tips: [number, number][] = [[0, 0]];
  if (cone) for (const tl of [cone / 2, cone]) for (let az = 0; az < 360; az += 60) tips.push([tl, az]);
  for (const [tilt, az] of tips) for (const roll of rolls) for (const sw of sws) {
    const gl = gripped(goal, { roll, sw, tilt, az });
    const r = solveGoal(j, root, gl);
    let errAlso = 0;
    for (const d of goal.also ?? []) errAlso = Math.max(errAlso, solveGoal(j, root, { ...gl, pt: gl.pt.clone().add(d) }).err);
    const g = fkFull({ ...j, ...r.arm } as JointPose, root);
    const s = goal.side;
    const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`];
    const out = (e.x - sh.x) * k_(s);
    const w = g.pos[`${s}_wrist`];
    // the wrist and the elbow clear of the torso (the judge's capsule: hips to a little above the chest, r 0.13)
    const top = g.pos.chest.clone().lerp(g.pos.neck, 0.4);
    const inT = (p: Vector3) => { const ab = top.clone().sub(g.pos.hips); const tt = Math.max(0, Math.min(1, p.clone().sub(g.pos.hips).dot(ab) / ab.lengthSq())); return Math.max(0, 0.16 - p.distanceTo(g.pos.hips.clone().addScaledVector(ab, tt))); };
    const v = (inT(w) + inT(e)) * 40 + Math.max(0, e.y - w.y + 0.03) * 3 + Math.max(r.err, errAlso) * 80 + Math.max(0, r.clash + 0.005) * 60 + Math.max(0, e.y - (sh.y - 0.06)) * 20 + Math.max(0, out - 0.1) * 3 + Math.max(0, -0.02 - out) * 12 + Math.abs(sw - 20) / 400 + Math.abs(roll) / 600;
    const vv = v + tilt / 300;
    if (vv < best.v) best = { roll, sw, tilt, az, v: vv };
  }
  return { roll: best.roll, sw: best.sw, tilt: best.tilt, az: best.az };
}

// ---------- the head frame ----------
interface Frame { o: Vector3; q: Quaternion }
const headF = (g: FkResult): Frame => ({ o: g.pos.head.clone(), q: g.rot.head.clone() });
const HP = (F: Frame, p: Vector3) => p.clone().applyQuaternion(F.q).add(F.o);
const HD = (F: Frame, d: Vector3) => d.clone().applyQuaternion(F.q).normalize();
/** The lips' centre in the head frame (face.ts ellipsoid: the front of the head 5.5 cm under its centre). */
export const MOUTH: [number, number, number] = [0, 0.045, 0.097];
export const mouthOf = (g: FkResult) => HP(headF(g), V(...MOUTH));

// ---------- tracks ----------
/** A parameter track: values at times, smoothstep between consecutive points. */
class Track {
  pts: [number, number][];
  constructor(v0: number) { this.pts = [[0, v0]]; }
  get last(): number { return this.pts[this.pts.length - 1][1]; }
  to(t0: number, t1: number, v: number): this {
    const lt = this.pts[this.pts.length - 1][0];
    const a = Math.max(t0, lt);
    if (a > lt) this.pts.push([a, this.last]);
    this.pts.push([Math.max(a + 1, t1), v]);
    return this;
  }
  at(t: number): number {
    const p = this.pts;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (t <= p[i][0]) { const [ta, va] = p[i - 1], [tb, vb] = p[i]; return va + (vb - va) * ss((t - ta) / (tb - ta)); }
    return p[p.length - 1][1];
  }
}
/** A hand's timeline: holds (a goal as a function of time on the posed body) and moves between them (smoothstep). */
type GoalFn = (t: number, g: FkResult) => Goal;
interface Seg { t0: number; t1: number; name: string; fn?: GoalFn; from?: { name: string; fn: GoalFn }; to?: { name: string; fn: GoalFn } }
class HandLine {
  segs: Seg[] = [];
  t = 0;
  hold(name: string, dur: number, fn: GoalFn): this { this.segs.push({ t0: this.t, t1: this.t + dur, fn, name }); this.t += dur; return this; }
  /** A move from the last hold's end to `to`'s start over `dur`, then `to` held for `holdMs`. */
  move(name: string, dur: number, to: GoalFn, holdMs = 0): this {
    const prev = this.segs[this.segs.length - 1];
    const pe = prev.t1;
    const from = prev.fn ? { name: prev.name, fn: ((_t, g) => prev.fn!(pe, g)) as GoalFn } : { name: prev.to!.name, fn: ((_t, g) => prev.to!.fn(pe, g)) as GoalFn };
    const t1 = this.t + dur;
    this.segs.push({ t0: this.t, t1, name: `${name}~`, from, to: { name, fn: (_t, g) => to(t1, g) } });
    this.t = t1;
    if (holdMs > 0) this.hold(name, holdMs, to);
    else this.segs.push({ t0: t1, t1: t1, fn: to, name });
    return this;
  }
  /** The goal at t on the posed body; `fix` puts a hold's searched grip (roll, swivel) on its goal. */
  at(t: number, g: FkResult, fix: (name: string, goal: Goal) => Goal): { goal: Goal; moving: boolean } {
    let s = this.segs[this.segs.length - 1];
    for (const x of this.segs) if (t >= x.t0 && t < x.t1) { s = x; break; }
    if (s.fn) return { goal: fix(s.name, s.fn(Math.min(t, s.t1), g)), moving: false };
    const u = ss((t - s.t0) / Math.max(1, s.t1 - s.t0));
    return { goal: blendGoal(fix(s.from!.name, s.from!.fn(t, g)), fix(s.to!.name, s.to!.fn(t, g)), u), moving: true };
  }
}

// ---------- the routine ----------
export interface TableKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold' }
export interface TableHeld { object: string; kind: 'table' | 'mlb'; side: 'l' | 'r'; t0: number; t1: number; /** The controller (the game): its frame per sample [tMs, centre, + forward, + up, the sticks' tips] (the run's frame; props.ts MlbPropLike). */ mlb?: { path: number[][] } }
export interface TableRoutine {
  keys: TableKey[];
  durationMs: number;
  /** Starts seated (the clip's opening rest keys are replaced). */
  startsDown: boolean;
  /** The furniture (run frame): its origin on the floor (the seat's centre; the stove's: under the cook), the seat top. */
  seat?: { kind: string; x: number; z: number; h: number };
  held: TableHeld[];
  beatMs: Map<number, [number, number]>;
  /** Events (ms from the run's start): keystrokes [t, side], stir revolutions, bites / sips at the mouth, glances at the keys, tastes. */
  taps: [number, 'l' | 'r'][];
  revs: number[];
  mouth: [number, number][];
  glances: [number, number][];
  /** The game: the turns' windows (the pad rolled), the excitement's, the ending (a fist pump / the head dropped). */
  game?: { tilts: [number, number][]; end?: 'win' | 'lose'; excite?: [number, number] };
  /** Per key: the working hand's effector error (m) where it is on its target (NaN = moving). */
  err: number[];
}
export interface TableInput { run: TableRun; from: JointPose; rest: JointPose; seed?: number }

interface Body {
  /** Seated: the chair parameters' trunk pitch (deg, + forward) added to the seated trunk; standing: the spine / chest lean (deg). */
  lean: number;
  /** Head offsets (deg) on top of the gaze (pitch + = down). */
  pitch: number; yaw: number; roll: number;
  /** The gaze target (run frame) and its weight (else the offsets alone). */
  look?: Vector3; lw: number;
  /** The trunk's roll (deg, + toward the left: a lean into a turn; the game). */
  troll?: number;
}

export function tableRoutine(inp: TableInput): TableRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 9341);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const budget = run.beats.reduce((s, b) => s + (b.budgetMs ?? 1500), 0);
  const spanOf = (r: readonly [number, number]) => Math.round(Math.max(r[0], Math.min(r[1], budget * 1.5)));
  const s = spec.side, k = k_(s), fs = other(s);
  const seated = seatedKind(spec.kind);
  // ---- the body model ----
  const g0 = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const restF = fkFull(rest, { x: 0, y: g0, z: 0, yaw: 0 });
  const SP = seated ? seatedParams(rest) : undefined;
  const T = TABLE_PROPS;
  const seat = seated ? { kind: seatKindOf(spec), x: SP!.seat.x, z: SP!.seat.z, h: SP!.seat.h } : { kind: seatKindOf(spec), x: restF.pos.hips.x, z: restF.pos.hips.z, h: 0 };
  const furniture = spec.kind === 'drink' ? undefined : seat;
  const top = T.desk.top, edge = seat.z + T.desk.near;
  /** The posed body (arms at rest / in the lap) at a body state, and its root. */
  const pose = (b: Body, t: number): { j: JointPose; root: Root } => {
    let j: JointPose, root: Root;
    if (SP) {
      const P: ChairP = { ...SP.P, feet: { l: { ...SP.P.feet.l }, r: { ...SP.P.feet.r } }, arms: { l: 'lap', r: 'lap' }, look: 'ahead', pitch: SP.P.pitch + b.lean };
      j = chairPose(P, { rest, glance: 'r', tMs: t, breath: 1 });
      root = chairRoot(P);
    } else {
      j = { ...rest } as JointPose;
      j.spine = clampEuler('spine', [j.spine[0] + 0.6 * b.lean, j.spine[1], j.spine[2]]);
      j.chest = clampEuler('chest', [j.chest[0] + 0.4 * b.lean - 0.6 * Math.sin((2 * Math.PI * t) / 3900), j.chest[1], j.chest[2]]);
      root = { x: 0, y: g0, z: 0, yaw: 0 };
    }
    if (b.troll) {
      j.spine = clampEuler('spine', [j.spine[0], j.spine[1], j.spine[2] - 0.55 * b.troll]);
      j.chest = clampEuler('chest', [j.chest[0], j.chest[1], j.chest[2] - 0.45 * b.troll]);
    }
    const base = b.look && b.lw > 0.001 ? lookAt(j, root, b.look) : { neck: [0, 0, 0] as Euler, head: [0, 0, 0] as Euler };
    const nk = slerpEuler([0, 0, 0], base.neck, b.look ? b.lw : 0), hd = slerpEuler([0, 0, 0], base.head, b.look ? b.lw : 0);
    j.neck = clampEuler('neck', [nk[0] + 0.45 * b.pitch, nk[1] + 0.4 * b.yaw, nk[2] + 0.4 * b.roll]);
    j.head = clampEuler('head', [hd[0] + 0.55 * b.pitch, hd[1] + 0.6 * b.yaw, hd[2] + 0.6 * b.roll]);
    return { j, root };
  };
  // ---- tracks the program fills ----
  const lean = new Track(0), pitch = new Track(0), yaw = new Track(0), roll = new Track(0), lw = new Track(1);
  /** The gaze target over time (piecewise: a target per window, blended by `lw` dips / the head's own smoothing). */
  const lookPts: { t: number; p: Vector3 }[] = [];
  const lookAtT = (t: number) => {
    let a = lookPts[0];
    for (const x of lookPts) if (x.t <= t) a = x; else break;
    const i = lookPts.indexOf(a);
    const b = lookPts[i + 1];
    // a gaze shift takes ~180 ms
    if (b && t > b.t - 180) return a.p.clone().lerp(b.p, ss((t - (b.t - 180)) / 180));
    return a.p.clone();
  };
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  const held: TableHeld[] = [];
  const taps: [number, 'l' | 'r'][] = [];
  const revs: number[] = [];
  const mouth: [number, number][] = [];
  const glances: [number, number][] = [];
  /** Extra per-frame hand offsets (a keystroke's dip, a mouse wiggle): world displacement of the goal point. */
  const offs: Record<'l' | 'r', ((t: number) => Vector3)[]> = { l: [], r: [] };
  let total = 0;
  /** Per frame on the posed body (before the hands): the props' records (the controller). */
  let propHook: ((t: number, g: FkResult) => void) | undefined;
  /** The trunk's roll track (the game). */
  const troll = new Track(0);
  const gameEv: { tilts: [number, number][]; end?: 'win' | 'lose'; excite?: [number, number] } = { tilts: [] };

  if (spec.kind === 'game') {
    ({ total, propHook } = gameProgram());
  } else if (spec.kind === 'type') {
    // ---- typing: both hands on the keys, strokes in bursts, the eyes on the screen with glances at the keys ----
    const P = TABLE.type, K = T.keyboard, M = T.monitor;
    total = spanOf(P.span);
    lean.to(0, 1, P.lean);
    const kz = edge + K.z, ky = top + K.h;
    const screen = V(0, top + M.y - 0.02, edge + M.z);
    const keysAt = V(0, ky, kz - 0.02);
    const keyGoal = (sd: 'l' | 'r', dx = 0, dz = 0): GoalFn => () => {
      const kk = k_(sd);
      return byPalm(sd, V(kk * 0.105 + dx, ky + 0.03, kz - 0.015 + dz), PALM_PT, V(-kk * 0.14, -0.3, 1), V(kk * 0.08, -1, 0.28), 30);
    };
    // the mouse episode (the working hand) in the middle third
    const mouseT0 = spec.mouse ? Math.round(total * lerp(0.42, 0.55, R())) : -1;
    const mouseEnd = spec.mouse ? mouseT0 + P.mouse.reach * 2 + P.mouse.use : -1;
    for (const sd of ['l', 'r'] as const) {
      if (spec.mouse && sd === s) {
        const mz = edge + T.mouse.z, mx = k * Math.abs(T.mouse.x);
        const mouseGoal: GoalFn = (t) => {
          const u = (t - mouseT0 - P.mouse.reach) / 1000;
          const w = V(P.mouse.amp * Math.sin(2 * Math.PI * P.mouse.hz * u), 0, 0.6 * P.mouse.amp * Math.sin(2 * Math.PI * P.mouse.hz * 0.7 * u + 1));
          return byPalm(sd, V(mx, top + 0.045, mz - 0.025).add(w), PALM_PT, V(-k * 0.05, -0.28, 1), V(0, -1, 0.2), 30);
        };
        lines[sd].hold('keys', mouseT0, keyGoal(sd)).move('mouse', P.mouse.reach, mouseGoal, P.mouse.use).move('keys', P.mouse.reach, keyGoal(sd), Math.max(0, total - mouseEnd));
      } else lines[sd].hold('keys', total, keyGoal(sd));
    }
    // keystrokes: bursts at 6-8 /s, the hands alternating (now and then the same hand twice), a 7 mm dip each
    let t = 400;
    let hand: 'l' | 'r' = R() < 0.5 ? 'l' : 'r';
    while (t < total - 500) {
      const burst = rr(P.burst), rate = rr(P.rate);
      const tEnd = Math.min(total - 400, t + burst);
      for (; t < tEnd; t += 1000 / rate * lerp(0.8, 1.2, R())) {
        if (R() < 0.72) hand = other(hand);
        const busy = spec.mouse && hand === s && t > mouseT0 - 150 && t < mouseEnd + 150;
        if (busy) { if (spec.mouse) hand = other(hand); }
        taps.push([Math.round(t), hand]);
      }
      t = tEnd + rr(P.pause);
    }
    // each hand's strokes: a dip, a key a little left / right / further (the hand travels over the keyboard slowly)
    for (const sd of ['l', 'r'] as const) {
      const mine = taps.filter((x) => x[1] === sd).map((x) => x[0]);
      const drift = { x: 1000 + R() * 5000, z: 1000 + R() * 5000 };
      offs[sd].push((tt) => {
        let d = 0;
        for (const t0 of mine) { if (t0 > tt) break; const u = (tt - t0) / P.tapMs; if (u < 1) d = Math.max(d, Math.sin(Math.PI * u)); }
        const busy = spec.mouse && sd === s && tt > mouseT0 && tt < mouseEnd;
        return busy ? V(0, 0, 0) : V(0.012 * Math.sin((2 * Math.PI * (tt + drift.x)) / 2300), -P.dip * d, 0.01 * Math.sin((2 * Math.PI * (tt + drift.z)) / 3100));
      });
    }
    // the gaze: the screen, glances down at the keys (not during the mouse)
    lookPts.push({ t: 0, p: screen });
    let gt = rr(P.glanceEvery) * 0.6;
    while (gt < total - 900) {
      if (!(spec.mouse && gt > mouseT0 - 400 && gt < mouseEnd)) {
        const d = rr(P.glance);
        lookPts.push({ t: gt, p: screen.clone().lerp(keysAt, 0.6) }, { t: gt + d, p: screen });
        glances.push([Math.round(gt), Math.round(gt + d)]);
      }
      gt += rr(P.glanceEvery);
    }
    // a small reading sway of the head
    yaw.to(0, 2600, 3).to(2600, 5600, -2.5).to(5600, 8800, 2).to(8800, total, 0);
  } else if (spec.kind === 'write') {
    // ---- writing: the pen's tip in small loops along the lines, the other hand holding the page; or a signature ----
    const P = TABLE.write, Pp = T.paper;
    lean.to(0, 1, P.lean);
    lw.to(0, 1, 0.75);
    const pz0 = edge + Pp.z, px0 = Pp.x;
    const py = top + 0.003;
    const penE = TABLE_HAND.pen.tip;
    const penGoal = (pt: Vector3): Goal => byPalm(s, pt, penE, V(-k * 0.38, -0.5, 0.78), V(-k * 0.55, -0.82, 0.1), 30);
    const pageGoal: GoalFn = () => byPalm(fs, V(px0 - k * 0.135, top + 0.024, pz0 + 0.03), PALM_PT, V(k * 0.35, -0.12, 1), V(0, -1, 0.05), 30);
    lines[fs].hold('page', 1, pageGoal);
    const rows: { t0: number; t1: number; z: number; sign: boolean }[] = [];
    const tipAt = (t: number): Vector3 => {
      for (const r of rows) {
        if (t < r.t0 || t > r.t1) continue;
        const u = (t - r.t0) / (r.t1 - r.t0);
        const hz = r.sign ? P.sign.loopHz : P.loopHz, a = r.sign ? P.sign.loop : P.loop;
        const ph = (2 * Math.PI * hz * (t - r.t0)) / 1000;
        // the words: a lift of the pen every ~0.6 s
        const word = r.sign ? 0 : Math.max(0, Math.sin((2 * Math.PI * (t - r.t0)) / 620) - 0.82) / 0.18;
        const width = r.sign ? 0.09 : P.width;
        return V(px0 + k * width / 2 - k * width * u + a * Math.cos(ph), py + 0.004 * word, r.z + a * 1.4 * Math.sin(ph) + (r.sign ? 0.006 * Math.sin(ph * 0.31) : 0));
      }
      return V(px0, py + 0.02, pz0);
    };
    const pen: GoalFn = (t) => penGoal(tipAt(t));
    let t = 700;
    const nLines = spec.sign ? 1 : Math.max(3, Math.min(4, Math.round((spanOf(P.span) - 1400) / (P.line + P.ret))));
    const L = spec.sign ? P.sign.ms : P.line;
    lines[s].hold('ready', 1, () => penGoal(V(px0 + k * 0.06, py + 0.025, pz0 + 0.05)));
    // read the page first (a signature)
    if (spec.sign) t += 900;
    for (let i = 0; i < nLines; i++) {
      const z = pz0 + 0.06 - i * P.lineGap;
      const st = { t0: t, t1: t + L, z, sign: !!spec.sign };
      rows.push(st);
      const start = V(px0 + k * (spec.sign ? 0.045 : P.width / 2) + (spec.sign ? P.sign.loop : P.loop), py, z);
      lines[s].move(`to${i}`, i === 0 ? t - (lines[s].t) : P.ret, () => penGoal(start), 0);
      lines[s].hold(`line${i}`, L, pen);
      t += L + P.ret;
    }
    t -= P.ret;
    // the pen up off the page at the end
    lines[s].move('up', 450, () => penGoal(V(px0 - k * 0.05, py + 0.04, pz0 + 0.02)));
    total = Math.round(t + 450 + (spec.sign ? 1300 : 700));
    lookPts.push({ t: 0, p: V(px0, py, pz0 + 0.02) });
    for (const r of rows) lookPts.push({ t: r.t0, p: V(px0, py, r.z) });
    if (spec.sign) { lookPts.push({ t: t + 450, p: V(0, 1.15, edge + 1.6) }); pitch.to(t + 300, t + 900, -3); }
    else pitch.to(0, 1, 2);
  } else if (spec.kind === 'eat' || spec.kind === 'soup') {
    // ---- eating: down to the plate (a cut now and then), a scoop, up to the mouth, a bite, back, chewing ----
    const soup = spec.kind === 'soup';
    const E = TABLE.eat, Sp = TABLE.soup;
    const lean0 = soup ? Sp.lean : E.lean;
    lean.to(0, 1, lean0);
    // the eyes on the plate, not craning down onto it
    lw.to(0, 1, 0.7);
    const plate = V(0, top + T.plate.h, edge + T.plate.z);
    const bowl = V(0, top + T.plate.h + T.bowl.h * 0.8 - 0.012, edge + T.bowl.z);
    const ut = soup ? 'spoon' : 'fork';
    const U = TABLE_HAND[ut], eff = utensilPoint(ut), uDir = dirOf(U.a, U.tip);
    const kn = TABLE_HAND.knife, knE = utensilPoint('knife'), knDir = dirOf(kn.a, kn.tip);
    // the utensil from the hand down to the food (the tines down, forward and in), level for a spoon, at the mouth (back into it)
    const atFood = (p: Vector3, level = 0): Goal => byDir(s, p, eff, uDir, V(-k * 0.35, lerp(soup ? -0.45 : -0.75, -0.12, level), 0.62), V(-k * 0.5, -0.5, 0.7), 30);
    const hover = (p: Vector3): Goal => atFood(p.clone().add(V(0, 0.07, -0.04)), 0.4);
    const atMouth = (g: FkResult, inside: number): Goal => {
      const F = headF(g);
      const m = HP(F, V(MOUTH[0], MOUTH[1] - 0.004, MOUTH[2] - inside));
      return { ...byDir(s, m, eff, uDir, HD(F, V(-k * 0.42, soup ? 0.02 : 0.2, -0.88)), HD(F, V(-k * 0.6, -0.6, -0.2)), 40), cone: 30 };
    };
    const knifeAt = (p: Vector3): Goal => byDir(fs, p, knE, knDir, V(k * 0.4, -0.55, 0.72), V(k * 0.5, -0.5, 0.7), 30);
    const knifeRest: GoalFn = () => knifeAt(plate.clone().add(V(-k * 0.095, 0.006, -0.02)));
    const restHand: GoalFn = () => byPalm(fs, V(-k * 0.2, top + 0.024, edge + 0.1), PALM_PT, V(k * 0.35, -0.1, 1), V(0, -1, 0.05), 20);
    const nN = Math.round(lerp((soup ? Sp.sips : E.bites)[0], (soup ? Sp.sips : E.bites)[1], clamp01(budget / 12000 + R() * 0.35)));
    const hs = lines[s], ho = lines[fs];
    const food = (i: number) => soup ? bowl.clone().add(V(0.02 * Math.cos(i * 2.1), 0, 0.02 * Math.sin(i * 2.1))) : plate.clone().add(V(0.04 * Math.cos(i * 2.4 + 0.5), 0.012, 0.035 * Math.sin(i * 2.4 + 0.5)));
    hs.hold('start', 300, () => hover(food(0)));
    ho.hold(soup ? 'rest' : 'knife', 300, soup ? restHand : knifeRest);
    lookPts.push({ t: 0, p: soup ? bowl : plate });
    for (let i = 0; i < nN; i++) {
      const fp = food(i);
      const cut = !soup && (i === 0 || i === 2);
      hs.move(`food${i}`, soup ? Sp.dip : E.down, () => atFood(fp));
      if (cut) {
        // the fork holds the piece down, the knife saws beside it (3 strokes)
        const t0 = hs.t;
        if (t0 > ho.t) ho.hold('knife', t0 - ho.t, knifeRest);
        const cutAt = fp.clone().add(V(-k * 0.035, -0.004, 0));
        ho.move('cut', 320, (tt) => knifeAt(cutAt.clone().add(V(0, 0, 0.018 * Math.sin((2 * Math.PI * E.cutHz * Math.max(0, tt - t0 - 320)) / 1000)))), E.cut - 320);
        hs.hold(`hold${i}`, E.cut, () => atFood(fp));
        ho.move('knife', 450, knifeRest);
      }
      // the scoop: toward the body and up a little, the utensil levelling
      const sc = fp.clone().add(V(0, soup ? 0.004 : 0.012, soup ? -0.035 : -0.028));
      hs.move(`scoop${i}`, soup ? Sp.scoop : E.scoop, () => atFood(sc, soup ? 1 : 0.35));
      // up to the mouth; the head comes forward and down a little to meet it
      const up0 = hs.t, upMs = soup ? Sp.up : E.up;
      hs.move(`mouth${i}`, upMs, (_t, g) => atMouth(g, -0.006));
      const inMs = soup ? Sp.sip : E.bite;
      hs.move(`bite${i}@mouth${i}`, 150, (_t, g) => atMouth(g, soup ? 0.0 : 0.018), Math.max(0, inMs - 150));
      mouth.push([Math.round(hs.t - inMs), Math.round(hs.t)]);
      hs.move(`out${i}@mouth${i}`, soup ? 180 : E.out, (_t, g) => atMouth(g, -0.045));
      pitch.to(up0 + upMs * 0.4, up0 + upMs, 7).to(hs.t, hs.t + 350, soup ? 0 : 2);
      lean.to(up0 + upMs * 0.35, up0 + upMs, lean0 + 6).to(hs.t, hs.t + 500, lean0);
      lookPts.push({ t: up0 + 60, p: V(0, top + 0.16, edge + 0.45) });
      const nf = food(i + 1);
      hs.move(`back${i}`, soup ? Sp.back : E.back, () => hover(nf));
      // chew (a fork) / a pause (soup): the head nods a little at ~1.7 Hz, the eyes back on the plate
      const ch = soup ? rr(Sp.pause) : rr(E.chew);
      lookPts.push({ t: hs.t - 250, p: soup ? bowl : plate });
      if (!soup) {
        const c0 = hs.t;
        for (let c = 0; c < Math.floor((ch / 1000) * E.chewHz); c++) {
          const a = c0 + (c * 1000) / E.chewHz;
          pitch.to(a, a + 300 / E.chewHz, 4).to(a + 300 / E.chewHz, a + 1000 / E.chewHz, 1.5);
          roll.to(a, a + 1000 / E.chewHz, (c % 2 ? -1 : 1) * 1.3);
        }
        roll.to(c0 + ch, c0 + ch + 200, 0);
      }
      hs.hold(`chew${i}`, ch, () => hover(nf));
    }
    total = Math.round(hs.t + 300);
    if (ho.t < total) ho.hold(soup ? 'rest' : 'knife', total - ho.t, soup ? restHand : knifeRest);
  } else if (spec.kind === 'drink') {
    // ---- drinking: the cup at the chest, up to the lips, the head back and the cup tipping, down; a mug in both hands ----
    const D = TABLE.drink, C = TABLE_HAND[spec.vessel ?? 'cup'];
    const two = !!spec.hot;
    lean.to(0, 1, 0);
    const UP = [0, 0, 1];
    /** The cup upright in front of the lower chest (the forearm level, the fingers forward and in). */
    const chestAt = V(k * (two ? 0.0 : 0.07), restF.pos.chest.y - 0.2, restF.pos.chest.z + 0.27);
    const hold: GoalFn = () => byDir(s, chestAt, C.c, UP, V(0, 1, 0), V(-k * (two ? 0.8 : 0.4), 0, 0.9), 20);
    /** The rim at the lips, the cup tipped `tilt` deg toward the face in the head's frame (the bottom coming up and away). */
    const atLips = (g: FkResult, tilt: number, gap = 0): Goal => {
      const F = headF(g);
      const a = tilt * DEG;
      const m = HP(F, V(MOUTH[0], MOUTH[1] - 0.008, MOUTH[2] + 0.004 + gap));
      return byDir(s, m, C.lip, UP, HD(F, V(0, Math.cos(a), -Math.sin(a))), HD(F, V(-k * (two ? 0.8 : 0.55), 0, 0.85)), 30);
    };
    const hs = lines[s];
    const sips = spec.gulps ? 1 : spec.hot ? 2 : Math.round(lerp(2, 3, R()));
    const ahead = V(0, restF.pos.head.y - 0.05, 3);
    hs.hold('hold', rr(D.hold) * 0.8, hold);
    lookPts.push({ t: 0, p: ahead });
    for (let i = 0; i < sips; i++) {
      const t = hs.t;
      const sipMs = spec.gulps ? D.gulp.ms : rr(D.sip);
      const back = spec.gulps ? D.gulp.headBack : D.headBack * lerp(0.9, 1.15, R());
      if (spec.hot && i === 0) {
        // a blow on the hot drink: the cup just under the lips, the head bending to it, the eyes on the cup
        hs.move('blow', D.up, (_t, g) => atLips(g, 4, 0.05), D.blow);
        pitch.to(t + D.up * 0.5, t + D.up, 7).to(t + D.up + D.blow - 200, t + D.up + D.blow, 0);
        lookPts.push({ t, p: chestAt.clone().add(V(0, 0.3, 0.05)) });
      }
      const tiltA = spec.gulps ? D.gulp.tilt[0] : D.tilt;
      hs.move(`lips${i}`, spec.hot && i === 0 ? 320 : D.up, (_t, g) => atLips(g, 8));
      const t1 = hs.t;
      // the sip: the head goes back, the cup tips with it (more and more in a gulp), small swallows
      hs.hold(`sip${i}`, sipMs, (tt, g) => {
        const u = clamp01((tt - t1) / sipMs);
        return atLips(g, spec.gulps ? lerp(D.gulp.tilt[0], D.gulp.tilt[1], ss(u / 0.8)) : lerp(8, tiltA, ss(u / 0.35)));
      });
      mouth.push([Math.round(t1), Math.round(t1 + sipMs)]);
      pitch.to(t1 - 150, t1 + Math.min(450, sipMs * 0.35), -back);
      if (spec.gulps) {
        for (let q = 0; q < Math.floor((sipMs / 1000) * D.gulp.hz) - 1; q++) {
          const a = t1 + 500 + (q * 1000) / D.gulp.hz;
          pitch.to(a, a + 180, -back + 3.5).to(a + 180, a + 520, -back - 1);
        }
      } else pitch.to(t1 + sipMs * 0.6, t1 + sipMs * 0.75, -back + 2.5).to(t1 + sipMs * 0.75, t1 + sipMs, -back);
      lookPts.push({ t: t1 - 250, p: V(0, restF.pos.head.y + 0.4, 2) });
      hs.move(`down${i}`, D.down, hold);
      pitch.to(hs.t - D.down, hs.t, 1);
      lookPts.push({ t: hs.t - D.down * 0.5, p: ahead });
      // an exhale after the gulp
      if (spec.gulps) pitch.to(hs.t, hs.t + 500, -4).to(hs.t + 500, hs.t + 1100, 1);
      hs.hold(`rest${i}`, rr(D.hold) * (spec.gulps ? 1.3 : 1), hold);
    }
    total = Math.round(hs.t);
    if (two) {
      // the other hand round the mug's far side, the palm to it (from the cup hand's posed frame)
      const mugFn: GoalFn = (_t, g) => {
        const q = g.rot[`${s}_wrist`], o = g.pos[`${s}_wrist`];
        const palmN = V(-k, 0, 0).applyQuaternion(q).normalize(), fing = V(0, -1, 0).applyQuaternion(q).normalize(), thumb = V(0, 0, 1).applyQuaternion(q).normalize();
        const c = o.clone().addScaledVector(palmN, C.c[0]).addScaledVector(fing, C.c[1]).addScaledVector(thumb, C.c[2]);
        const pt = c.clone().addScaledVector(palmN, C.r + 0.014).addScaledVector(fing, -0.012);
        return { side: fs, pt, e: PALM_PT, fingers: fing.clone(), palm: palmN.clone().negate(), sw: 30 };
      };
      // (its timeline follows the cup hand's: a grip at the chest, one at the lips)
      const up = (nm: string) => /^(?:blow|lips|sip)/.test(nm) ? 'mugUp' : 'mugDown';
      for (const sg of hs.segs) {
        if (sg.fn) { if (sg.t1 > sg.t0) lines[fs].hold(up(sg.name), sg.t1 - sg.t0, mugFn); else lines[fs].segs.push({ t0: sg.t0, t1: sg.t1, fn: mugFn, name: up(sg.name) }); }
        else { const L2 = lines[fs]; L2.segs.push({ t0: sg.t0, t1: sg.t1, name: `${up(sg.to!.name)}~`, from: { name: up(sg.from!.name), fn: mugFn }, to: { name: up(sg.to!.name), fn: mugFn } }); L2.t = sg.t1; }
      }
    }
    held.push({ object: spec.vessel ?? 'cup', kind: 'table', side: s, t0: 0, t1: -1 });
  } else {
    // ---- stirring: at the stove, the ladle's bowl circling in the pot, the other hand on the pot's handle; a taste ----
    const St = TABLE.stir, S = T.stove, Pt = T.pot;
    total = spanOf(St.span);
    lean.to(0, 1, St.lean);
    const c = V(seat.x + Pt.x, S.top + 0.006 + St.depth, seat.z + S.near + Pt.z);
    const Ld = TABLE_HAND.ladle, lE = utensilPoint('ladle'), lDir = dirOf(Ld.a, Ld.tip);
    const L = Math.hypot(lE[2] - 0, 0.0) - 0.0;
    /** The ladle's axis (from the bowl up to the hand): up, tipped toward the cook and the working side. */
    const dir0 = V(k * 0.3, 0.9, -0.3).normalize();
    const stirAt = (t: number): Goal => {
      const ph = (2 * Math.PI * St.hz * t) / 1000;
      const rv = V(Math.cos(ph) * k, 0, Math.sin(ph));
      const tip = c.clone().addScaledVector(rv, St.r);
      const hand = c.clone().addScaledVector(rv, St.r * St.handR).addScaledVector(dir0, L);
      return byDir(s, tip, lE, lDir, tip.clone().sub(hand), V(-k * 0.6, -0.1, 0.8), 30);
    };
    const handleAt = V(seat.x + Pt.x - k * (Pt.r + 0.1), S.top + 0.006 + Pt.h - 0.015, seat.z + S.near + Pt.z);
    // the fist round the pot's handle (the handle along the thumb side, toward the pot), the palm down and in
    lines[fs].hold('handle', total, () => byDir(fs, handleAt, [0.025, 0.075, 0.005], [0, 0, 1], V(k, 0, 0), V(0, -0.6, 0.8), 20));
    const hs = lines[s];
    const taste = total >= 8000;
    const t0 = Math.round(total * lerp(0.48, 0.58, R()));
    const Ta = St.taste;
    const lips = (g: FkResult, gap: number, sip = 0.022): Goal => {
      const F = headF(g);
      const m = HP(F, V(MOUTH[0], MOUTH[1] - 0.004, MOUTH[2] + gap));
      // the ladle from the hand (forward, down and to the working side) into the mouth; the blow's grip has to reach
      // the sip too (they share it)
      return { ...byDir(s, m, lE, lDir, HD(F, V(-k * 0.45, 0.4, -0.8)), HD(F, V(-k * 0.6, -0.3, -0.4)), 40), cone: 40, also: [HD(F, V(0, 0, 1)).multiplyScalar(sip - gap)] };
    };
    if (taste) {
      hs.hold('stir', t0, (t) => stirAt(t));
      const above = c.clone().add(V(0, 0.22, -0.06));
      hs.move('out', Ta.out, () => byDir(s, above, lE, lDir, dir0.clone().negate(), V(-k * 0.6, -0.1, 0.8), 30));
      const tb = hs.t;
      // up in front of the chin with the bowl toward the mouth, then close to blow on it
      hs.move('carry', Ta.up * 0.65, (_t, g) => lips(g, 0.2));
      hs.move('blow', Ta.up * 0.35, (_t, g) => lips(g, 0.07, 0.022), Ta.blow);
      hs.move('taste@blow', 200, (_t, g) => lips(g, 0.022), Ta.sip - 200);
      mouth.push([Math.round(hs.t - Ta.sip), Math.round(hs.t)]);
      // a small nod: it tastes right
      pitch.to(hs.t, hs.t + 220, 7).to(hs.t + 220, hs.t + 500, -2).to(hs.t + 500, hs.t + 800, 0);
      const back0 = hs.t;
      // down by the way it came: out over the pot, then back into the stir
      hs.move('away@carry', Ta.back * 0.3, (_t, g) => lips(g, 0.2));
      hs.move('down@out', Ta.back * 0.4, () => byDir(s, above, lE, lDir, dir0.clone().negate(), V(-k * 0.6, -0.1, 0.8), 30));
      hs.move('back@stir', Ta.back * 0.4, (t) => stirAt(t), Math.max(0, total - back0 - Ta.back));
      lookPts.push({ t: 0, p: c.clone() }, { t: tb, p: c.clone().add(V(0, 0.5, -0.1)) }, { t: back0 + 200, p: c.clone() });
      lean.to(tb, tb + Ta.up, 4).to(back0, back0 + Ta.back, St.lean);
      for (let t = 0; t < total; t += 1000 / St.hz) if (t < t0 || t > back0 + Ta.back) revs.push(Math.round(t));
    } else {
      hs.hold('stir', total, (t) => stirAt(t));
      lookPts.push({ t: 0, p: c.clone() });
      for (let t = 0; t < total; t += 1000 / St.hz) revs.push(Math.round(t));
    }
    // the eyes in the pot, not craning down into it
    lw.to(0, 1, 0.75);
    held.push({ object: 'ladle', kind: 'table', side: s, t0: 0, t1: -1 });
  }
  /** The video game (docs/twohand.md): seated on the sofa, the controller in both hands at the belly, the eyes on the TV. */
  function gameProgram(): { total: number; propHook: (t: number, g: FkResult) => void } {
    const Gm = TABLE.game, PD = GAME.pad;
    const tot = spanOf(Gm.span);
    lean.to(0, 1, Gm.lean);
    const tv = V(seat.x, GAME.tv.y, seat.z + GAME.tv.z);
    lookPts.push({ t: 0, p: tv.clone() });
    lw.to(0, 1, 0.92);
    /** The pad's roll (deg, + its left side down: a turn to the left), its raise / push toward the screen, the drop onto the lap (0-1). */
    const tilt = new Track(0), padUp = new Track(0), padFwd = new Track(0), lap = new Track(0);
    const win = R() < 0.55;
    gameEv.end = win ? 'win' : 'lose';
    // ---- the presses: the right thumb on the face buttons in bursts, the left on the stick with a few presses; mashing in the excitement ----
    const ex0 = Math.round(tot * lerp(0.44, 0.5, R())), ex1 = ex0 + Math.round(lerp(2200, 2600, R()));
    const end0 = tot - 2900;
    gameEv.excite = [ex0, ex1];
    const presses: Record<'l' | 'r', number[]> = { l: [], r: [] };
    let t = 350;
    while (t < end0 - 200) {
      const mash = t >= ex0 && t < ex1;
      const burst = mash ? ex1 - t : rr(Gm.burst), rate = mash ? rr(Gm.mash) : rr(Gm.rate);
      const tEnd = Math.min(end0 - 200, mash ? ex1 : t < ex0 ? Math.min(t + burst, ex0) : t + burst);
      for (; t < tEnd; t += (1000 / rate) * lerp(0.85, 1.15, R())) {
        const sd: 'l' | 'r' = mash ? (R() < 0.5 ? 'l' : 'r') : R() < 0.8 ? 'r' : 'l';
        presses[sd].push(Math.round(t));
        taps.push([Math.round(t), sd]);
      }
      // (a burst that runs into the excitement goes straight on into the mashing)
      t = !mash && tEnd === ex0 ? ex0 : Math.max(t, tEnd) + (mash ? 0 : rr(Gm.pause));
    }
    const pressAt = (sd: 'l' | 'r', tt: number) => { let d = 0; for (const p0 of presses[sd]) { if (p0 > tt) break; const u = (tt - p0) / Gm.press; if (u < 1) d = Math.max(d, Math.sin(Math.PI * u)); } return d; };
    // ---- the turns: the pad rolled into a bend (the trunk and the head with it), held, back ----
    const turnsAt: number[] = [];
    for (let a = 1500; a < end0 - 1500; a += lerp(1700, 2500, R())) if (a < ex0 - 1100 || a > ex1 + 300) turnsAt.push(a);
    let sgn = R() < 0.5 ? 1 : -1;
    for (const a of turnsAt) {
      const d = rr(Gm.turnMs), deg = sgn * rr(Gm.tilt);
      tilt.to(a, a + 260, deg).to(a + d - 240, a + d, 0);
      gameEv.tilts.push([Math.round(a), Math.round(a + d)]);
      sgn = R() < 0.75 ? -sgn : sgn;
    }
    // the excitement: lean in, the pad up and toward the screen, quick small tilts
    lean.to(ex0 - 400, ex0, Gm.excite.lean).to(ex1, ex1 + 500, Gm.lean);
    padUp.to(ex0 - 400, ex0, Gm.excite.up).to(ex1, ex1 + 500, 0);
    padFwd.to(ex0 - 400, ex0, 0.03).to(ex1, ex1 + 500, 0);
    pitch.to(ex0 - 400, ex0, -5).to(ex1, ex1 + 500, 0);
    for (let a = ex0 + 150, q = 0; a < ex1 - 400; a += 520, q++) tilt.to(a, a + 200, (q % 2 ? 1 : -1) * 9);
    tilt.to(ex1 - 300, ex1, 0);
    // ---- the end: a fist pump (the right hand off the pad), or the pad dropped on the lap and the head down ----
    const e0 = end0 + 400;
    const hs = lines.r, hl = lines.l;
    const padG = (sd: 'l' | 'r'): GoalFn => (tt, g) => {
      const F = padAt(g, tt);
      const kk = k_(sd);
      const tw = pressAt(sd, tt);
      const pt = F.p(kk * PD.palm.x, PD.palm.y - Gm.dip * tw, PD.palm.z + 0.002 * tw);
      return byPalm(sd, pt, PALM_PT, F.d(-kk * 0.3, 0.12, 1), F.d(-kk * 0.78, 0.5, 0.15), 20);
    };
    hl.hold('pad', tot, padG('l'));
    if (win) {
      const pump = new Track(0);
      const pumpG: GoalFn = (tt, g) => {
        const q = g.rot.chest;
        const o = g.pos.chest;
        const P_ = (x: number, y: number, z: number) => V(x, y, z).applyQuaternion(q).add(o);
        const D_ = (x: number, y: number, z: number) => V(x, y, z).applyQuaternion(q).normalize();
        return byPalm('r', P_(-0.22, 0.3 - Gm.pump.drop * pump.at(tt), 0.2), PALM_PT, D_(0.12, 1, 0.2), D_(1, 0, -0.15), 30);
      };
      hs.hold('pad', e0, padG('r'));
      hs.move('pump', 420, pumpG, Gm.pump.n * Gm.pump.ms * 2 + 400);
      for (let q = 0; q < Gm.pump.n; q++) { const a = e0 + 520 + q * Gm.pump.ms * 2; pump.to(a, a + Gm.pump.ms * 0.6, 1).to(a + Gm.pump.ms * 0.6, a + Gm.pump.ms * 2, 0); }
      hs.move('pad', 520, padG('r'), Math.max(1, tot - hs.t - 520));
      lean.to(e0, e0 + 400, -3).to(hs.t - 300, hs.t + 400, Gm.lean - 3);
      pitch.to(e0, e0 + 400, -6).to(hs.t - 300, hs.t + 300, 0);
      tilt.to(e0, e0 + 300, 0);
    } else {
      hs.hold('pad', tot, padG('r'));
      lap.to(e0, e0 + 650, 1);
      lean.to(e0, e0 + 700, -5);
      pitch.to(e0 + 150, e0 + 800, Gm.drop);
      lw.to(e0, e0 + 600, 0);
      // a slow shake of the head
      yaw.to(e0 + 900, e0 + 1250, 9).to(e0 + 1250, e0 + 1650, -9).to(e0 + 1650, e0 + 2000, 0);
    }
    // ---- the pad's frame on the posed body ----
    const padAt = (g: FkResult, tt: number) => {
      const q = g.rot.chest, o = g.pos.chest;
      const Cr = V(1, 0, 0).applyQuaternion(q), Cu = V(0, 1, 0).applyQuaternion(q), Cfw = V(0, 0, 1).applyQuaternion(q);
      const lp = ss(lap.at(tt));
      const c = o.clone().addScaledVector(Cu, GAME.at[1] + padUp.at(tt) - 0.12 * lp).addScaledVector(Cfw, GAME.at[2] + padFwd.at(tt) - 0.02 * lp).addScaledVector(Cr, GAME.at[0]);
      const u0 = Cu.clone().addScaledVector(Cfw, -GAME.tip * (1 - 0.7 * lp)).normalize();
      const f0 = ortho(Cfw, u0);
      // the roll into the turn about the pad's forward axis, a jiggle with the presses
      const jig = 2.2 * (pressAt('r', tt) - pressAt('l', tt));
      const rq = new Quaternion().setFromAxisAngle(f0, (-tilt.at(tt) + jig) * DEG);
      const u = u0.applyQuaternion(rq), f = f0, r = new Vector3().crossVectors(u, f).normalize();
      return { c, u, f, r, p: (x: number, y: number, z: number) => c.clone().addScaledVector(r, x).addScaledVector(u, y).addScaledVector(f, z), d: (x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(r, x).addScaledVector(u, y).addScaledVector(f, z).normalize() };
    };
    // the trunk's roll and the head's with the pad
    const tl = tilt;
    troll.pts = tl.pts.map(([x, v]) => [x, Gm.trunk * v] as [number, number]);
    roll.pts = tl.pts.map(([x, v]) => [x, -0.35 * v] as [number, number]);
    // the sticks: the left wanders and pushes into the turns, the right flicks with the presses
    const stick = (sd: 'l' | 'r', tt: number, F: ReturnType<typeof padAt>) => {
      const w = sd === 'l' ? 0.35 * Math.sin(tt / 210) + 0.25 * Math.sin(tt / 97 + 1) + tilt.at(tt) / 30 : 0.3 * Math.sin(tt / 140 + 2) * pressAt('r', tt) + 0.15 * Math.sin(tt / 330);
      const v = 0.25 * Math.cos(tt / (sd === 'l' ? 260 : 180));
      return F.d(-Math.max(-0.6, Math.min(0.6, w)), 1, Math.max(-0.5, Math.min(0.5, v)));
    };
    const path: number[][] = [];
    const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
    held.push({ object: 'gamepad', kind: 'mlb', side: 'l', t0: 0, t1: -1, mlb: { path } });
    const hook = (tt: number, g: FkResult) => {
      const F = padAt(g, tt);
      const pts = [F.c, F.c.clone().add(F.f), F.c.clone().add(F.u), F.c.clone().add(stick('l', tt, F)), F.c.clone().add(stick('r', tt, F))];
      if (!path.length || tt - path[path.length - 1][0] >= FRAME_MS - 1 || tt >= tot) path.push([Math.round(tt), ...pts.flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)])]);
    };
    return { total: tot, propHook: hook };
  }
  if (spec.kind === 'eat') held.push({ object: 'fork', kind: 'table', side: s, t0: 0, t1: -1 }, { object: 'knife', kind: 'table', side: fs, t0: 0, t1: -1 });
  if (spec.kind === 'soup') held.push({ object: 'spoon', kind: 'table', side: s, t0: 0, t1: -1 });
  if (spec.kind === 'write') held.push({ object: 'pen', kind: 'table', side: s, t0: 0, t1: -1 });

  // ---------- frames ----------
  total = Math.max(total, 1500);
  const keys: TableKey[] = [];
  const errs: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  lookPts.sort((a, b) => a.t - b.t);
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  for (let i = 0; i <= nF; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const look = lookPts.length ? lookAtT(tt) : undefined;
    const b: Body = { lean: lean.at(tt), pitch: pitch.at(tt), yaw: yaw.at(tt), roll: roll.at(tt), ...(look ? { look } : {}), lw: lw.at(tt), ...(propHook ? { troll: troll.at(tt) } : {}) };
    const { j, root } = pose(b, tt);
    let g = fkFull(j, root);
    propHook?.(tt, g);
    let e = NaN;
    // the working hand first (the other may hold the same thing: the mug's far side)
    for (const sd of [s, fs] as const) {
      if (!lines[sd].segs.length) continue;
      if (sd === fs) g = fkFull(j, root);
      // a hold's grip (the roll about the prop, the elbow's swivel) searched once on the body where it is first used
      const fix = (name: string, goal: Goal): Goal => {
        const key = `${sd}:${name.includes('@') ? name.split('@')[1] : name}`;
        let c = grips.get(key);
        if (!c) { c = bestGrip(j, root, goal); grips.set(key, c); }
        return gripped(goal, c);
      };
      const { goal: g1, moving } = lines[sd].at(tt, g, fix);
      const goal = { ...g1, pt: g1.pt.clone() };
      for (const o of offs[sd]) goal.pt.add(o(tt));
      // the wrist carried on from the previous frame (one branch), unless a fresh start lands it clearly better
      let r = solveGoal(j, root, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, root, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (sd === s && !moving) e = Math.round(r.err * 10000) / 10000;
    }
    let out = j;
    if (!seated && tt < TABLE.blendIn) {
      // out of the start pose into the task (the arms through their anatomical in-between)
      out = anatomicalBlend(inp.from, j, ss(tt / TABLE.blendIn));
    }
    keys.push({ tMs: Math.round(tt), joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === nF ? 'pose' : 'hold' });
    errs.push(e);
  }
  return { keys, durationMs: Math.round(total), startsDown: seated, ...(furniture ? { seat: furniture } : {}), held, beatMs, taps, revs, mouth, glances, err: errs, ...(spec.kind === 'game' ? { game: gameEv } : {}) };
}

/** A table task window of the clip (clip.table): the run [t0, t1] (ms), its kind and working hand, its events (ms). */
export interface ClipTable { kind: TableKind; side: 'l' | 'r'; t0: number; t1: number; taps?: number; mouth?: [number, number][]; /** The game: the turns, the excitement, the ending. */ tilts?: [number, number][]; excite?: [number, number]; end?: 'win' | 'lose' }
export { Track, HandLine, byPalm, gripped, headF, type GoalFn };
