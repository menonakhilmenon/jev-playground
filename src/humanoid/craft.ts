// Hand work at a waist-high surface (docs/craft.md): "flip pancakes in a frying pan" (and "flip a pancake", "make
// pancakes", "toss a pancake"), "paint on a canvas" (and "paint a picture", "paint on an easel", "paint like an
// artist") and "play pool" (and "shoot pool", "play billiards", "take a pool shot") are staged for the whole clip,
// solved per frame, with the furniture drawn as a seat (craftprops.ts: a cooker with a counter and a plate, an easel
// with its canvas and the paint on it, a pool table with its balls) and the things in the hands as a held record (a
// frying pan with its pancake, a brush and a palette, a cue).
//
// Why (audit 1225 batch 6, out/audit-1225/notes.md; out/craft/before seeds 8701-8706): no module knew these words, so
// the router picked a lean with one arm drifting forward (the pancake: a reach or a flick of the forearm in the air,
// no pan, nothing tossed), a lean with both arms reaching forward and held (the canvas: no easel, no brush, no strokes,
// no step back) and a lean or a twist with the arms low (pool: no table, no bend over it, no bridge hand, no cue,
// no stroke; foot_sliding / balance / feet_grounded failed on three seeds).
//
// Rides on handtool.ts's run, as prep.ts does: handToolRunOf asks craftOf after prep.ts's words and handToolRoutine
// hands the kind to craftRoutine. The body is door.ts's standing body model (solveDoorFrame: the feet planted or
// stepping, the pelvis's heading, the trunk leaning / turning, the head aimed at the work) and the hands table.ts's
// grip solve (solveGoal / bestGrip: a point of the hand or of the held thing on its goal with the hand's orientation,
// the elbow's swivel searched once per hold). The things in the hands are posed from the solved hands.
//   - pancake: the pan sits on the lit front burner; the cook takes its handle, lifts it and swirls it (the pancake
//     slides round behind the motion), then 2-3 tosses: a dip back, a flick of the wrist and forearm (the pan up and
//     forward, its far rim up), the pancake leaves on a ballistic arc (22-34 cm over the pan) turning half over about
//     the pan's cross axis, the eyes following it up and down, the pan back under it and dipping 3 cm to catch it; a
//     jiggle to settle; then the pan over the plate on the counter, tipped, the pancake slides out onto the plate, the
//     pan back on the burner.
//   - canvas: an easel ahead with a canvas, a palette in the free hand (palm up under it, the thumb through its hole),
//     a brush held like a pen. The brush is dipped into a paint blob on the palette (a little swirl), then strokes with
//     its tip on the canvas's plane leave the paint (a sky, hills); two steps back, a look with the head tilted, the
//     brush held up at arm's length (sizing the proportions), two steps in, more paint (a sun, flowers); a step back
//     to admire.
//   - pool: a pool table across the line of the shot; the player sights it with the cue in both hands, steps the
//     front foot forward, turns side-on and bends down until the chin is over the cue (the trunk ~65-70 deg forward,
//     the back leg straight, the front knee bent); the bridge hand goes flat on the cloth (the cue on the V of the
//     thumb), the back hand at the butt with the forearm hanging; 2-3 practice strokes from the elbow, a pause, the
//     stroke and a follow-through; the cue ball rolls into the object ball, which rolls into the far side pocket and
//     drops; the player stays down, then stands to watch.
// No mocap; ordinary numbers (a pancake toss ~0.5 s in the air; brush strokes ~0.3 m/s; a pool stroke ~1-2 m/s at
// contact, a cue 1.47 m, balls 57 mm). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir } from './fall.js';
import { addHead, feetOf, pelvisOf, solveDoorFrame, type DFrame, type Step } from './door.js';
import { HandLine, Track, bestGrip, byDir, byPalm, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, handFrame, handPoint, type HandPt } from './groom.js';
import { CRAFT_PROPS, canvasFrame, poolPockets, type CraftKind, type CraftSeatLike } from './craftprops.js';
import type { ClipHandTool, HandToolEvents, HandToolHeldRec, HandToolInput, HandToolKey, HandToolRoutine } from './handtool.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks): env HUMANOID_PANCAKE=0 / HUMANOID_CANVAS=0 / HUMANOID_POOL=0. */
export const CRAFT_STAGING = { pancake: ENV.HUMANOID_PANCAKE !== '0', canvas: ENV.HUMANOID_CANVAS !== '0', pool: ENV.HUMANOID_POOL !== '0' };
export type { CraftKind };
export const isCraftKind = (k: string): k is CraftKind => k === 'pancake' || k === 'canvas' || k === 'pool';
export interface CraftSpec { kind: CraftKind; side: 'l' | 'r' }

// ---------- words ----------
/** Look-alikes (removed before matching). */
const NOT_CRAFT: RegExp[] = [
  // pancake makeup / foundation, flat as a pancake, pancaked (crushed), a pancake stack / tortoise / lens / landing / collapse, pancake day / breakfast (the event), eating them (table.ts)
  /\bpancake[- ]?(?:make[- ]?up|foundation|powder|tortoises?|lens(?:es)?|landing|collapse|stack(?:ing)?|engine|ice|batter recipe|day|tuesday|breakfast|house|syrup|mix|recipe|emoji|costume)\b/,
  /\bflat (?:as|like) (?:a )?pancakes?\b|\bpancaked\b|\bpancake (?:a |the )?(?:car|tyre|tire)\b/,
  /\b(?:eat|eats|eating|ate|order|orders|ordering|ordered|buy|buys|buying|bought|serve|serves|serving|served|stack|stacks|stacking|stacked|share|shares|sharing)\s+(?:\w+\s+){0,2}?(?:pancakes?|crepes?|flapjacks?|hotcakes?)\b/,
  // painting walls / a fence / a house / a room / the nails / the face / a car (tool.ts's roller, celebrate.ts, makeup), spray / finger / body / war paint, paintball, paint the town red, watching paint dry, paint by numbers on a phone
  /\bpaint(?:s|ing|ed)?\s+(?:the |a |an |his |her |their |your |my |this |that |some |our )?(?:\w+ )?(?:walls?|ceilings?|rooms?|fences?|houses?|garages?|bedrooms?|kitchens?|hallways?|doors?|nails?|toenails?|fingernails?|face|faces|cars?|bikes?|boats?|decks?|shed|barn|floors?|trim|window frames?|furniture|chairs?|tables?|cabinets?|stairs?|steps?|murals?|graffiti|eggs?|easter eggs?|lips?|cheeks?|eyes?|body|bodies|skin|toes?|hair)\b/,
  /\b(?:spray|finger|body|face|war|house|wall|car|exterior|interior|latex|wet|fresh|spray[- ]can)[- ]?paint\w*\b|\bpaint ?ball\w*\b|\bpaint(?:s|ing|ed)? the town\b|\bpaint (?:dry|drying|thinner|stripper|job|jobs|can|cans|bucket|buckets|roller|rollers|sprayer|chips?|samples?|swatch\w*|colou?rs? (?:chart|card))\b|\bwatch(?:ing)? paint\b|\bpaint(?:s|ing|ed)? (?:yourself|himself|herself|themselves|myself) into\b|\bpaint(?:s|ing|ed)? over\b|\bpaint(?:s|ing|ed)? (?:a |the )?(?:rosy|grim|bleak|vivid|clear) picture\b|\bpaint(?:s|ing|ed)? (?:with|in) (?:a |the )?broad (?:brush|strokes?)\b/,
  // a swimming / car pool, pooling money / resources, a gene / talent / typing / betting / office / motor pool, a pool of blood / water / light, pool parties / noodles / floats / toys / covers / cleaners / boys / houses / sides / decks, pool volleyball / basketball / polo / tag / games in the water
  /\b(?:swimming|wading|kiddie|paddling|plunge|infinity|lap|hotel|public|outdoor|indoor|rooftop|backyard|olympic|heated|car|motor|gene|talent|typing|betting|office|tide|tidal|rock|reflecting|dead|labor|labour|steno) ?pools?\b|\bcarpool\w*\b|\bpool(?:s|ed|ing)? (?:your |our |their |his |her |my |the |all |some )?(?:money|resources|funds|cash|savings|efforts|talents?|ideas|knowledge|data|tips?|together)\b/,
  /\bpools? of (?:blood|water|light|sweat|tears|oil|candidates|talent|money|applicants|players)\b|\bpool (?:party|parties|noodles?|floats?|toys?|covers?|cleaners?|cleaning|boys?|girls?|house|houses|side|deck|decks|chairs?|lounger|loungers|volleyball|basketball|polo|tag|games?|day|days|water|ladder|lane|lanes|fence|filter|pump|heater|slide|slides|area)\b|\b(?:in|into|by|at|near|around|beside|across|from|out of) (?:the |a |our |your |his |her |their )?pools?\b(?!\s+(?:tables?|cues?|sticks?|halls?|rooms?|shots?|balls?)\b)/,
];
/** Moving / seated / riding / dancing / swimming contexts: left to the router (or swim.ts). */
const NOT_CRAFT_CTX = /\b(?:sit(?:s|ting)?|seated|run(?:s|ning)?|ran|jog\w*|sprint\w*|jump\w*|danc\w*|ride|rides|riding|rode|driv\w*|swim\w*|dive|dives|diving|walk\w*|robot\w*)\b/;
const FOOD = '(?:pancakes?|crepes?|crêpes?|flapjacks?|hotcakes?|griddle ?cakes?)';
const PANCAKE_W = [
  new RegExp(`\\b(?:flip|flips|flipping|flipped|toss|tosses|tossing|tossed|make|makes|making|made|cook|cooks|cooking|cooked|fry|fries|frying|fried|turn|turns|turning|turned)\\s+(?:\\w+\\s+){0,3}?${FOOD}\\b`),
  new RegExp(`\\b${FOOD}\\b[^.;]{0,40}\\b(?:frying ?pan|skillet|pan|griddle|stove|hob|flip\\w*|toss\\w*)\\b`),
  new RegExp(`\\b(?:pancake|crepe) (?:flip|flips|flipping|toss|tosses|tossing)\\b|^\\W*${FOOD}\\W*$`),
];
const ART = '(?:pictures?|portraits?|self[- ]portraits?|landscapes?|seascapes?|paintings?|masterpieces?|still lifes?|still life|sunsets?|sunrises?|mountains?|flowers?|trees?|scenes?|canvas(?:es)?|artworks?|art|abstracts?|abstract art|watercolou?rs?|oil paintings?|happy little trees|bowl of fruit|vase of flowers|the sky|a sky|the sea|the ocean|a lake|a meadow|a field)';
const CANVAS_W = [
  /\bpaint(?:s|ing|ed)?\s+(?:on|at|onto|across)\s+(?:a |an |the |his |her |their |your |my |this |that |some |blank |big |large |small |new |white )*(?:canvas(?:es)?|easel)\b/,
  new RegExp(`\\bpaint(?:s|ing|ed)?\\s+(?:a |an |the |some |his |her |their |your |my |this |that |another |one |two |three |beautiful |pretty |little |big |large |small |nice |lovely |new |quick |colou?rful |abstract |simple )*(?:\\w+ )?${ART}\\b`),
  /\bpaint(?:s|ing|ed)?\s+like\s+(?:an? |the )?(?:artist|painter|van gogh|picasso|bob ross|monet|da vinci|rembrandt|vermeer|matisse|cezanne|c[eé]zanne|renoir|dali|dal[ií]|frida kahlo|kahlo|pollock)\b/,
  /\b(?:at|on|with|in front of|before|behind) (?:an? |the |his |her |their |my |your )?easel\b/,
  /\bpaint(?:s|ing|ed)?\s+(?:with|using)\s+(?:a |an |the |his |her |their |my |your )?(?:paint ?brush(?:es)?|brush(?:es)?|oils|oil paints?|acrylics?|acrylic paints?|watercolou?rs?|gouache|tempera|a palette)\b/,
  /\b(?:oil|acrylic|watercolou?r|landscape|portrait|plein air)\s+paint(?:s|ing)?\b(?!\s+(?:set|kit|tube|tubes|supplies|class|lesson|course|for sale))/,
  /^\W*(?:paint|painting|paints)(?:\s+(?:something|for fun|a while|for a bit|away|carefully|slowly|like an artist|with (?:your |the |my |his |her |their )?(?:left|right) hand|left[- ]handed))?\W*$/,
  /\b(?:an?|the) (?:artist|painter) (?:paint\w*|at work|working)\b/,
];
const POOL_G = '(?:pool|billiards?|snooker|eight[- ]ball|8[- ]ball|nine[- ]ball|9[- ]ball|straight pool|bar pool)';
const POOL_W = [
  new RegExp(`\\b(?:play|plays|playing|played|shoot|shoots|shooting|shot|practi[cs]e|practi[cs]es|practi[cs]ing|practi[cs]ed)\\s+(?:a |some |a (?:game|round|frame|rack) of |(?:a )?(?:quick |friendly )?(?:game|round|frame|rack)s? of )?${POOL_G}\\b`),
  new RegExp(`\\b(?:take|takes|taking|took|make|makes|making|made|line|lines|lining|lined|sink|sinks|sinking|sank|play|plays|playing|hit|hits|hitting|attempt\\w*|try|tries|trying)\\s+(?:up\\s+)?(?:a |an |the |your |his |her |their |my |one |another )?(?:\\w+ )?(?:pool|billiards?|snooker|bank|cue|combo|corner[- ]pocket|side[- ]pocket) shots?\\b`),
  new RegExp(`\\b${POOL_G} (?:shots?|cue|cues|stick|break|game)\\b|\\b(?:at|on|over|around) (?:a |the )?(?:pool|billiards?|snooker) table\\b`),
  /\b(?:hit|hits|hitting|strike|strikes|striking|shoot|shoots|shooting|break|breaks|breaking)\s+(?:the |a )?(?:cue ball|eight ball|8[- ]ball|rack)\b|\b(?:with|holding|hold|grab|use|uses|using|chalk|chalks|chalking)\s+(?:a |the |your |his |her |their |my )?(?:pool )?cue(?: stick)?\b|\bsink (?:a |the )?(?:ball|shot) (?:in|into) (?:the |a )?(?:corner |side )?pocket\b/,
  new RegExp(`^\\W*${POOL_G}\\W*$`),
];

/** The craft a prompt names, or undefined. */
export function craftOf(text: string, hand?: string): CraftSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim() || NOT_CRAFT_CTX.test(s0)) return undefined;
  let s = s0;
  for (const re of NOT_CRAFT) s = s.replace(new RegExp(re.source, 'g'), ' ');
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b|\blefty\b/.test(s0) || hand === 'left' ? 'l' : 'r';
  const hits: [CraftKind, number][] = [];
  const first = (res: RegExp[]) => { let i = -1; for (const re of res) { const m = s.match(re); if (m && (i < 0 || (m.index ?? 0) < i)) i = m.index ?? 0; } return i; };
  if (CRAFT_STAGING.pancake) { const i = first(PANCAKE_W); if (i >= 0) hits.push(['pancake', i]); }
  if (CRAFT_STAGING.canvas) { const i = first(CANVAS_W); if (i >= 0) hits.push(['canvas', i]); }
  if (CRAFT_STAGING.pool) { const i = first(POOL_W); if (i >= 0) hits.push(['pool', i]); }
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  return { kind: hits[0][0], side };
}

// ---------- numbers ----------
/**
 * Per kind (ms, m, deg). pancake: the pan's spot over the burner when held (the lift over its rest), the swirl (its
 * radius, revolutions, rate, the tilt), the tosses (their count, the dip back, the flick (its time, the pan's rise and
 * forward travel, the far rim's lift), the pancake's height over the pan, the catch's dip and its recovery, the jiggle),
 * the plating (the pan's spot over the plate, its turn, its tip, the slide, the drop). canvas: the stroke speed, the
 * lift between strokes, the dip, the steps back, the look, the sighting. pool: the stance (the front foot's step, the
 * back foot's turn, the heading, the lean, the twist, the drop, the pelvis's shift back), the bridge (into the cloth from
 * the cushion), the cue (the grip to the bridge, the bridge to the tip), the strokes (practice: back / forward / pause;
 * the shot: back, the pause at the back, forward, the follow-through), the balls (the speeds, the deceleration).
 */
export const CRAFT = {
  blend: 450,
  pancake: {
    lift: 0.055, swirl: { r: 0.022, revs: 1.5, ms: 1150, tilt: 4 }, n: [2, 3] as const,
    dip: { back: 0.035, down: 0.022, ms: 300, tilt: -5 }, flick: { ms: 130, up: 0.07, fwd: 0.05, rim: 24 }, h: [0.22, 0.34] as const,
    catchDip: 0.032, catchMs: 130, recover: 330, jiggle: { ms: 520, amp: 0.012, hz: 3.2 },
    plate: { move: 750, off: 0.2, tip: 34, slide: 520, drop: 210, hold: 350, back: 850 }, lean: 13, end: 650,
  },
  canvas: {
    speed: [0.44, 0.5] as const, lift: 0.016, dip: { move: 420, swirl: 250, lift: 120 }, step: { back: 0.34, ms: 430, gap: 50 },
    toCanvas: 520, look: 720, sight: { reach: 0.52, hold: 560 }, lean: 7, end: 350,
  },
  pool: {
    sight: 950, down: 1350, front: { fwd: 0.3, out: 0.03, yaw: 8 }, back: { fwd: -0.06, out: 0.05, yaw: 42 }, yaw: 28, lean: 76, twist: 14, drop: 0.1, back0: 0.13,
    bridgeIn: 0.2, grip: 0.72, tipOut: 0.3, practice: { n: [2, 3] as const, back: 0.12, fwd: 0.004, backMs: 430, fwdMs: 390, pause: 170 },
    shot: { back: 0.15, backMs: 470, hang: 260, fwd: 0.12, fwdMs: 250, follow: 950 }, cue: { v: [1.25, 1.45] as const, a: 0.55 }, obj: { keep: 0.88, a: 0.45 }, stand: 1050, watch: 900, uprightButt: 0.93,
  },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const Y = V(0, 1, 0);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const r4 = (x: number) => Math.round(x * 10000) / 10000 + 0;
const P3 = (p: Vector3) => [r4(p.x), r4(p.y), r4(p.z)];
const G = 9.81;
/** A seeded LCG; the seed mixed first (murmur3's finaliser), so neighbouring seeds (8701, 8702, ...) do not draw alike. */
function rng(seed: number): () => number {
  let h = seed >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0; h = (h ^ (h >>> 16)) >>> 0;
  let s = h || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };
/** A fist round a handle / a cue: the shaft's axis 2.4 cm off the palm, 7 cm along the fingers (hand terms [n, f, z]); the shaft along the thumb side (z). */
const FIST: HandPt = [0.024, 0.07, 0];
/** perform.ts's marker grip (MARKER_TIP / MARKER_AXIS, props.ts TABLE_HAND.pen's): the marker's tip and its axis from its back to the tip (hand terms). */
const MARKER_TIP: HandPt = [0.022, 0.13, 0.008];
const MARKER_AXIS = ((a: number[]) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; })([0.027, 0.095, -0.052]);
/** The brush held like a pen: its bristle tip 10 cm on from the marker's. */
const BRUSH_TIP: HandPt = [MARKER_TIP[0] + 0.1 * MARKER_AXIS[0], MARKER_TIP[1] + 0.1 * MARKER_AXIS[1], MARKER_TIP[2] + 0.1 * MARKER_AXIS[2]];
/** The palette's thumb hole on the hand (palm up: just over the thumb's base) and its height over the palm. */
const HOLE_PT: HandPt = [0.016, 0.03, 0.04];
/** The bridge (an open bridge on the cloth: the cue rests in the V of the thumb and the index's knuckle): over the back of the hand. */
const BRIDGE_PT: HandPt = [-0.032, 0.075, 0.03];
const handDir = (g: FkResult, s: 'l' | 'r', d: readonly number[]) => { const F = handFrame(g, s); return V(0, 0, 0).addScaledVector(F.palm, d[0]).addScaledVector(F.fingers, d[1]).addScaledVector(F.thumb, d[2]).normalize(); };
/** A fist's goal: the shaft through FIST along `axis` (the thumb toward it), the fingers near `hint` (the grip may roll about the axis). */
const fistG = (s: 'l' | 'r', pt: Vector3, axis: Vector3, hint: Vector3, sw = 20): Goal => byDir(s, pt, FIST, [0, 0, 1], axis, hint, sw);
/** A pen grip's goal (the brush): the hand-terms axis along `d`, the tip on `pt` (rolls searched about it). */
function penG(s: 'l' | 'r', pt: Vector3, e: HandPt, d: Vector3, hint: Vector3, sw = 20): Goal {
  return byDir(s, pt, e, MARKER_AXIS, d, hint, sw);
}

/** A goal whose grip is not rolled about its prop's axis (the hint sets the hand's turn: consecutive goals blend without a roll flip). */
const fixedRoll = (g: Goal): Goal => ({ ...g, axis: undefined });
/** A parameter track whose moves may be given out of order: sorted by their start on first use (table.ts Track). */
class KTrack {
  private segs: [number, number, number][] = [];
  private tr?: Track;
  constructor(private v0: number) {}
  to(t0: number, t1: number, v: number): this { this.segs.push([t0, t1, v]); this.tr = undefined; return this; }
  at(t: number): number {
    if (!this.tr) { this.tr = new Track(this.v0); for (const [a, b, v] of [...this.segs].sort((x, y) => x[0] - y[0])) this.tr.to(a, b, v); }
    return this.tr.at(t);
  }
}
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

// ---------- the events ----------
export interface CraftEvents {
  kind: CraftKind;
  /** pancake: the grip and the release of the handle, the swirl, each toss (the flick's start, the release, the catch, the planned height over the pan, m), the plating [t0, t1] (the slide out, the landing on the plate). */
  grip?: number; release?: number; swirl?: [number, number];
  tosses?: { flick: number; release: number; catch: number; h: number }[];
  plate?: [number, number];
  /** canvas: the dips [t0, t1, colour], the strokes [t0, t1, colour], the steps back / in [t0, t1], the look (tilted head) and the sighting [t0, t1]. */
  dips?: [number, number, number][]; strokes?: [number, number, number][]; back?: [number, number][]; fwd?: [number, number][]; look?: [number, number][]; sight?: [number, number];
  /** pool: getting down [t0, t1] (the bridge on the cloth from its end), the practice strokes [t0 back, t1 forward end], the shot (its backswing's start, the contact, the follow-through's end), the balls (the cue ball reaching the object ball, the object ball's drop in the pocket), the stand [t0, t1], the bridge window (the hand on the cloth). */
  down?: [number, number]; practice?: [number, number][]; shot?: { back: number; hit: number; end: number }; collide?: number; pocket?: number; stand?: [number, number]; bridge?: [number, number];
}

/** The routine for a craft kind (handtool.ts handToolRoutine hands it on). */
export function craftRoutine(inp: HandToolInput): HandToolRoutine {
  const { run, rest } = inp;
  const spec = run.spec as unknown as CraftSpec;
  const kind = spec.kind;
  const R = rng((inp.seed ?? 0) * 7919 + 5813);
  const rr = (a: readonly [number, number] | readonly number[]) => lerp(a[0], a[1], R());
  const ri = (a: readonly [number, number] | readonly number[]) => Math.min(a[1], a[0] + Math.floor(R() * (a[1] - a[0] + 1)));
  const s = spec.side, k = k_(s), fs = other(s);
  const m: 1 | -1 = k as 1 | -1;
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  /** Per side: the arm on its line (1) or hanging at rest (0). */
  const lineW: Record<'l' | 'r', KTrack> = { l: new KTrack(1), r: new KTrack(1) };
  const lean = new KTrack(0), twist = new KTrack(0), roll = new KTrack(0), yawT = new KTrack(0), hyOff = new KTrack(0), pzOff = new KTrack(0), pxOff = new KTrack(0), pitchH = new KTrack(0), rollH = new KTrack(0), lw = new KTrack(0.85);
  let lookAt: (t: number) => Vector3 | undefined = () => undefined;
  const steps: Step[] = [];
  const extraT: number[] = [];
  const ev: CraftEvents = { kind };
  let total = 0;
  let order: ('l' | 'r')[] = [s, fs];
  /** Per key (after the solve, on the output pose): the held record's row (run frame). */
  let rowOf: (t: number, g: FkResult) => number[] = () => [];
  let np = 0;
  /** After the frames: the rows completed (the pancake's flight), the seat's record. */
  let finish: (rows: number[][]) => void = () => {};
  let seat: { kind: string; h: number; craft: CraftSeatLike } | undefined;
  /** The long tools (the brush): the hand's turn eased toward what the arm reached when the tool point misses. */
  const longTool = new Set<'l' | 'r'>();

  if (kind === 'pancake') {
    // ---- a frying pan on the burner: lift, swirl, toss and catch, plate it ----
    const P = CRAFT.pancake, PP = CRAFT_PROPS.pan, ST = CRAFT_PROPS.stove, PK = CRAFT_PROPS.pancake;
    const bc = V(m * ST.burner.x, ST.top + ST.burner.grate, ST.burner.z);
    const hd0 = V(m * 0.55, 0, -0.83).normalize();
    const yaw0 = Math.atan2(hd0.x, hd0.z) / DEG;
    // the pan's pose keys: [cx, cy, cz, pitch (+ = the far rim up), roll (+ = the tool-side rim up), yaw of the handle (deg)]
    const pk = new Keys();
    const rest0 = [bc.x, bc.y, bc.z, 0, 0, yaw0];
    const hold = [bc.x, bc.y + P.lift, bc.z - 0.02, 0, 0, yaw0];
    pk.add(0, rest0, true);
    const tGrip = 760;
    pk.add(tGrip, rest0, true);
    let t = tGrip + 420;
    pk.add(t, hold, true);
    // the swirl: a small horizontal circle (the pan tilted toward where it goes), the pancake sliding round behind it
    const sw0 = t;
    const SW = P.swirl;
    for (let q = 1; q <= 12; q++) {
      const u = q / 12, a = 2 * Math.PI * SW.revs * u, amp = Math.sin(Math.PI * u) ** 0.7;
      pk.add(sw0 + SW.ms * u, [hold[0] + SW.r * amp * Math.sin(a), hold[1], hold[2] + SW.r * amp * (Math.cos(a) - 1) * 0.5, SW.tilt * amp * Math.cos(a), SW.tilt * amp * Math.sin(a), yaw0], q === 12);
    }
    t = sw0 + SW.ms;
    ev.swirl = [Math.round(sw0), Math.round(t)];
    t += 220;
    pk.add(t, hold, true);
    const n = ri(P.n);
    const tosses: NonNullable<CraftEvents['tosses']> = [];
    /** Each toss: [release, catch, apex h]. */
    for (let i = 0; i < n; i++) {
      const D = P.dip, F = P.flick;
      const tf = t + D.ms;
      pk.add(tf, [hold[0], hold[1] - D.down, hold[2] - D.back, D.tilt, 0, yaw0], true);
      const tr = tf + F.ms;
      // the flick: up and forward, the far rim up (fastest at the release)
      pk.add(tf + F.ms * 0.55, [hold[0], hold[1] - D.down + F.up * 0.62, hold[2] - D.back + F.fwd * 0.6, F.rim * 0.7, 0, yaw0]);
      pk.add(tr, [hold[0], hold[1] - D.down + F.up, hold[2] - D.back + F.fwd, F.rim, 0, yaw0]);
      const h = rr(P.h);
      // the flight: up h over the release, down onto the pan back at its hold (planned): T from the heights
      const v0 = Math.sqrt(2 * G * h);
      const yR = hold[1] - D.down + F.up, yC = hold[1];
      const T = (v0 + Math.sqrt(Math.max(0, v0 * v0 - 2 * G * (yC - yR)))) / G * 1000;
      const tc = tr + T;
      // the pan back under it, level, waiting a little low; the catch's dip and recovery
      pk.add(tr + 240, [hold[0], hold[1] - 0.004, hold[2] + 0.01, -3, 0, yaw0]);
      pk.add(tc - 40, [hold[0], hold[1], hold[2], 0, 0, yaw0], true);
      pk.add(tc + P.catchMs, [hold[0], hold[1] - P.catchDip, hold[2] - 0.006, -2, 0, yaw0], true);
      pk.add(tc + P.catchMs + P.recover, hold, true);
      tosses.push({ flick: Math.round(tf), release: Math.round(tr), catch: Math.round(tc), h: r3(h) });
      extraT.push(Math.round(tr), Math.round(tc));
      t = tc + P.catchMs + P.recover;
      // the jiggle: the pan shaken back and forth a little to settle the pancake
      const J = P.jiggle, nJ = Math.round((J.ms / 1000) * J.hz * 2);
      for (let q = 1; q <= nJ; q++) pk.add(t + (J.ms * q) / nJ, [hold[0], hold[1], hold[2] + (q === nJ ? 0 : (q % 2 ? 1 : -1) * J.amp * (1 - q / (nJ + 1))), 0, 0, yaw0], q === nJ);
      t += J.ms + 120;
    }
    ev.tosses = tosses;
    // plating: the pan beside the plate on the counter (toward the tool side of it), rolled about its handle so its
    // free-side rim goes down over the plate; the pancake slides out across it
    const PL = P.plate, pl = V(-m * ST.plate.x, ST.top + ST.plate.h, ST.plate.z);
    // (toward the tool side: m x)
    const L0 = new Vector3().crossVectors(Y, yawV(yaw0, V(0, 0, 1))).normalize().multiplyScalar(-m);
    const oc = pl.clone().addScaledVector(L0, PL.off);
    const over = [oc.x, ST.top + 0.1, oc.z, 0, 0, yaw0];
    const tp0 = t + PL.move;
    pk.add(tp0, over, true);
    const tipped = [over[0], over[1] + 0.015, over[2], 0, PL.tip, yaw0];
    const tS0 = tp0 + 120, tS1 = tS0 + PL.slide, tOff = tS1, tLand = tOff + PL.drop;
    pk.add(tS0 + PL.slide * 0.6, tipped, true);
    pk.add(tLand + PL.hold, tipped, true);
    const tBack0 = tLand + PL.hold;
    pk.add(tBack0 + PL.back, hold, true);
    const tRest = tBack0 + PL.back + 380;
    pk.add(tRest, rest0, true);
    ev.plate = [Math.round(tS0), Math.round(tLand)];
    ev.grip = tGrip; ev.release = Math.round(tRest);
    total = Math.round(tRest + 400 + P.end);
    /** The pan's frame from its keys: the bottom's centre, up, toward the handle (h, level part), across (l). */
    const panFrame = (v: number[]) => {
      const H0 = yawV(v[5], V(0, 0, 1));
      const L0 = new Vector3().crossVectors(Y, H0).normalize();
      const U = Y.clone().applyAxisAngle(L0, v[3] * DEG), H = H0.clone().applyAxisAngle(L0, v[3] * DEG);
      // (the roll mirrored with the hand: + = the tool-side rim up for either)
      U.applyAxisAngle(H, -m * v[4] * DEG);
      const L = new Vector3().crossVectors(U, H).normalize();
      return { c: V(v[0], v[1], v[2]), U, H, L };
    };
    const rise = PP.rise * DEG;
    /** The fist on the handle for a pan frame: the point, the handle's axis toward the pan. */
    const fistOn = (F: ReturnType<typeof panFrame>) => {
      const hd = F.H.clone().multiplyScalar(Math.cos(rise)).addScaledVector(F.U, Math.sin(rise));
      const p = F.c.clone().addScaledVector(F.U, PP.depth - 0.004).addScaledVector(F.H, PP.r - 0.004).addScaledVector(hd, PP.grip);
      return { p, a: hd.clone().negate() };
    };
    const panG: GoalFn = (tt) => { const F = panFrame(pk.at(tt)); const f = fistOn(F); return fistG(s, f.p, f.a, F.U.clone().negate().addScaledVector(F.H, -0.3), 20); };
    const hT = lines[s];
    hT.hold('rest0', 1, () => byPalm(s, V(m * 0.22, 0.95, 0.12), PALM_PT, V(m * 0.1, -0.6, 0.8), V(-m * 0.9, -0.2, 0), 20));
    hT.move('pan', tGrip - 1, panG);
    // (the pan back on its burner, the hand keeps its handle)
    hT.hold('pan', Math.max(1, total - hT.t), panG);
    // the free hand rests on the counter's edge beside the cooker
    const hF = lines[fs];
    const counterG: GoalFn = () => byPalm(fs, V(-m * 0.47, ST.top + 0.012, ST.near + 0.08), PALM_PT, V(-m * 0.3, -0.05, 1), V(0, -1, 0.05), 20);
    hF.hold('rest0', 1, () => byPalm(fs, V(-m * 0.22, 0.95, 0.12), PALM_PT, V(-m * 0.1, -0.6, 0.8), V(m * 0.9, -0.2, 0), 20));
    hF.move('counter', 900, counterG);
    hF.hold('counter', Math.max(1, total - hF.t), counterG);
    lean.to(0, 700, P.lean); twist.to(0, 700, k * 6); pzOff.to(0, 700, -0.01);
    // the pancake: in the pan (its slide in the pan's plane), in the air, sliding out, on the plate
    const parityAt = (tt: number) => { let p = 1; for (const x of tosses) if (tt >= x.catch) p = -p; return p; };
    /** The pancake's slide in the pan (world, before projection onto the pan's plane): behind the swirl; out over the free-side rim when plating. */
    const slideAt = (tt: number, F: ReturnType<typeof panFrame>) => {
      const o = V(0, 0, 0);
      if (tt > sw0 && tt < sw0 + SW.ms + 400) {
        const u = clamp01((tt - sw0 - 120) / SW.ms), a = 2 * Math.PI * SW.revs * u - 1.1, amp = Math.sin(Math.PI * clamp01(u * 1.05)) ** 0.8;
        o.addScaledVector(F.H, -0.026 * amp * Math.sin(a)).addScaledVector(F.L, 0.026 * amp * Math.cos(a));
      }
      if (tt > tS0) {
        const u = clamp01((tt - tS0) / PL.slide);
        o.addScaledVector(F.L, -(PP.r + PK.r * 0.5) * u * u);
      }
      return o;
    };
    np = 6;
    const panOf = (tt: number, g: FkResult) => {
      const F = panFrame(pk.at(tt));
      // (the pan stays on the burner until the grip, follows the fist from then: its planned frame moved by the fist's miss)
      if (tt > tGrip && tt < tRest) { const f = fistOn(F); const d = handPoint(g, s, FIST).sub(f.p); if (d.length() < 0.05) F.c.add(d); }
      return F;
    };
    const panRows: { t: number; F: ReturnType<typeof panFrame> }[] = [];
    rowOf = (tt, g) => { const F = panOf(tt, g); panRows.push({ t: tt, F }); return [...P3(F.c), ...P3(F.c.clone().addScaledVector(F.U, 0.1)), ...P3(F.c.clone().addScaledVector(F.H, 0.1)), 0, 0, 0, 0, 0, 0, 0, 0, 0]; };
    finish = (rows) => {
      const bed = PP.t + PK.t / 2;
      const inPan = (F: ReturnType<typeof panFrame>, tt: number) => {
        const sl = slideAt(tt, F);
        const c = F.c.clone().addScaledVector(F.U, bed).add(sl.addScaledVector(F.U, -sl.dot(F.U)));
        const p = parityAt(tt);
        return { c, n: F.U.clone().multiplyScalar(p), x: F.L.clone() };
      };
      const plateRest = { c: pl.clone().add(V(0, PK.t / 2 + 0.001, 0)), n: V(0, 1, 0), x: V(1, 0, 0) };
      // the flights: from the pan's frame at the release to the planned catch (ballistic, a half turn about the pan's cross axis)
      const fl = tosses.map((x) => {
        const iR = panRows.findIndex((q) => q.t >= x.release), iC = panRows.findIndex((q) => q.t >= x.catch);
        const A = inPan(panRows[Math.max(0, iR)].F, x.release - 1), B = inPan(panRows[Math.max(0, iC)].F, x.catch + 1);
        const T = (x.catch - x.release) / 1000;
        const v0 = B.c.clone().sub(A.c).multiplyScalar(1 / T).add(V(0, 0.5 * G * T, 0));
        return { ...x, A, B, T, v0, axis: panRows[Math.max(0, iR)].F.L.clone() };
      });
      const offRow = panRows.find((q) => q.t >= tOff);
      const offP = offRow ? inPan(offRow.F, tOff) : plateRest;
      for (const [i, q] of panRows.entries()) {
        const tt = q.t;
        let st = inPan(q.F, tt);
        const f = fl.find((x) => tt > x.release && tt < x.catch);
        if (f) {
          const u = (tt - f.release) / 1000;
          const c = f.A.c.clone().addScaledVector(f.v0, u).add(V(0, -0.5 * G * u * u, 0));
          const ang = Math.PI * (u / f.T);
          const n0 = f.A.n.clone().applyAxisAngle(f.axis, ang), x0 = f.A.x.clone().applyAxisAngle(f.axis, ang);
          // (the last 60 ms: onto the pan's frame as it lands)
          const w = ss((u - (f.T - 0.06)) / 0.06);
          const B = inPan(q.F, f.catch + 1);
          st = { c, n: n0.lerp(B.n, w).normalize(), x: x0.lerp(B.x, w).normalize() };
        } else if (tt >= tOff) {
          const u = clamp01((tt - tOff) / PL.drop);
          const c = offP.c.clone().lerp(plateRest.c, ss(u)).add(V(0, 0.03 * Math.sin(Math.PI * u), 0));
          // (the parity holds: the face up stays up)
          const pN = plateRest.n.clone().multiplyScalar(parityAt(tt));
          st = u >= 1 ? { c: plateRest.c, n: pN, x: plateRest.x } : { c, n: offP.n.clone().lerp(pN, ss(u)).normalize(), x: offP.x.clone().lerp(plateRest.x, ss(u)).normalize() };
        }
        const r = rows[i];
        const xo = ortho(st.x, st.n);
        const vals = [...P3(st.c), ...P3(st.c.clone().addScaledVector(st.n, 0.05)), ...P3(st.c.clone().addScaledVector(xo, 0.05))];
        for (let j = 0; j < 9; j++) r[10 + j] = vals[j];
      }
    };
    // the look: the pan (its centre), the pancake in the air, the plate at the end
    lookAt = (tt) => {
      const F = panFrame(pk.at(tt));
      const f = tosses.find((x) => tt > x.release - 60 && tt < x.catch + 120);
      if (f) {
        const u = clamp01((tt - f.release) / (f.catch - f.release));
        const up = 4 * u * (1 - u) * f.h;
        return F.c.clone().add(V(0, 0.05 + up * 0.85, 0));
      }
      if (tt > tS0 - 200) return pl.clone().lerp(F.c, 0.4);
      return F.c.clone().add(V(0, 0.02, 0));
    };
    lw.to(0, 600, 0.9);
    seat = { kind: 'cooktop', h: ST.top, craft: { kind: 'pancake', m } };
  } else if (kind === 'canvas') {
    // ---- an easel: dip, strokes on the canvas, step back and look, sight with the brush, more paint, admire ----
    const P = CRAFT.canvas, E = CRAFT_PROPS.easel, CF = canvasFrame(m);
    const speed = rr(P.speed);
    longTool.add(s);
    order = [fs, s];
    /** The palette hand: palm up under it, the fingers forward and out, at the waist on the free side (body-relative). */
    const palG: GoalFn = (_t, g) => {
      const yaw = 0;
      const base = g.pos.hips.clone();
      const p = base.add(yawV(yaw, V(-m * 0.27, 0, 0.3))).setY(1.06);
      return byPalm(fs, p, PALM_PT, yawV(yaw, V(-m * 0.45, -0.05, 1)), V(-m * 0.15, 1, -0.3), 20);
    };
    /** The palette's frame on the posed free hand: the centre, its normal, its x (the long way, forward and out), z = x cross up. */
    const PLT = CRAFT_PROPS.palette;
    const palOf = (g: FkResult) => {
      const F = handFrame(g, fs);
      const up = F.palm.clone().normalize();
      const x = ortho(F.fingers.clone().addScaledVector(F.thumb, -0.25), up);
      const z = new Vector3().crossVectors(x, up).normalize();
      const hole = handPoint(g, fs, HOLE_PT);
      const c = hole.clone().addScaledVector(x, -PLT.hole[0]).addScaledVector(z, PLT.hole[1]);
      return { c, up, x, z };
    };
    const blobAt = (g: FkResult, col: number) => { const F = palOf(g); const [bx, by] = CRAFT_PROPS.blobs[col]; return F.c.clone().addScaledVector(F.x, bx).addScaledVector(F.z, -by).addScaledVector(F.up, PLT.t + 0.004); };
    const cpt = (u: number, v: number, off = 0) => CF.c.clone().addScaledVector(CF.u, u).addScaledVector(CF.v, v).addScaledVector(CF.n, off);
    /** The brush's axis on the canvas: into it, up a little, the tip toward the free side of the hand. */
    const Dc = CF.n.clone().negate().multiplyScalar(0.86).add(V(0, 0.3, 0)).add(V(-m * 0.3, 0, 0)).normalize();
    const hintC = V(0, 1, 0.2);
    // the brush tip's program: [u, v, off] on the canvas, or the palette (a flag)
    const bk = new Keys(), bd = new Keys();
    type Mode = { t0: number; t1: number; mode: 'canvas' | 'dip' | 'low' | 'sight'; col?: number };
    const modes: Mode[] = [];
    const ink: number[][] = [];
    const strokes: [number, number, number][] = [];
    const dips: [number, number, number][] = [];
    const hT = lines[s];
    let tt0 = 0;
    let curCol = -1;
    const colAt: [number, number][] = [[0, -1]];
    const strokeG: GoalFn = (tt) => { const [u, v, off] = bk.at(tt); return fixedRoll(penG(s, cpt(u, v, off), BRUSH_TIP, Dc, hintC, 20)); };
    const dipG = (col: number): GoalFn => (tt, g) => { const b = blobAt(g, col); const F = palOf(g); const D = F.up.clone().negate().multiplyScalar(0.75).add(V(-m * 0.55, 0, 0.15)).normalize(); const sw = bd.at(tt); return fixedRoll(penG(s, b.add(F.x.clone().multiplyScalar(sw[0])).add(F.z.clone().multiplyScalar(sw[1])).addScaledVector(F.up, sw[2]), BRUSH_TIP, D, V(0, 0, 1), 20)); };
    const lowG: GoalFn = (_t, g) => { const p = g.pos.hips.clone().add(V(m * 0.2, 0.05, 0.36)); return penG(s, p, BRUSH_TIP, V(-m * 0.15, -0.35, 1).normalize(), V(0, -1, 0.3), 20); };
    const sightG: GoalFn = (_t, g) => { const p = g.pos.hips.clone().add(V(m * 0.04, 0.62, P.sight.reach)); return penG(s, p, BRUSH_TIP, V(0, 1, 0.05).normalize(), V(0, 0, 1), 20); };
    // start: the brush low, ready
    hT.hold('low', 1, lowG);
    bk.add(0, [0, 0, 0.0], true);
    tt0 = 60;
    /** A dip into a colour, from wherever the brush is. */
    const dip = (col: number) => {
      const D = P.dip;
      // (the first from the brush's rest at the side: a longer reach)
      const mv = D.move + (dips.length ? 0 : 180);
      hT.move(`dip${col}`, mv, dipG(col));
      const a = hT.t;
      // the swirl in the blob: [dx, dz, lift] in the palette's plane
      bd.add(a - 1, [0, 0, 0.02], true);
      bd.add(a + 130, [0, 0, 0.0]);
      for (let q = 1; q <= 4; q++) bd.add(a + 130 + (D.swirl * q) / 4, [0.006 * Math.cos(q * 1.6), 0.006 * Math.sin(q * 1.6), 0.0], q === 4);
      bd.add(a + 130 + D.swirl + D.lift, [0, 0, 0.03], true);
      hT.hold(`dip${col}`, 130 + D.swirl + D.lift, dipG(col));
      dips.push([Math.round(a), Math.round(hT.t), col]);
      colAt.push([Math.round(a + 130), col]);
      curCol = col;
      modes.push({ t0: a - mv, t1: hT.t, mode: 'dip', col });
    };
    /** Strokes on the canvas (paths in its plane, u / v), the tip lifting between them. */
    const paint = (paths: [number, number][][]) => {
      const first = paths[0][0];
      // onto the canvas: the brush to just off the first stroke's start
      hT.move('canvas', P.toCanvas, strokeG);
      const tA = hT.t - P.toCanvas;
      bk.add(tA + 1, [first[0], first[1], P.lift + 0.02], true);
      bk.add(hT.t, [first[0], first[1], P.lift], true);
      let t = hT.t;
      for (const [pi, path] of paths.entries()) {
        // touch down
        t += 150;
        bk.add(t, [path[0][0], path[0][1], 0], true);
        const L: number[] = [0];
        for (let i = 1; i < path.length; i++) L.push(L[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
        const tot = L[L.length - 1], dur = (tot / speed) * 1000 + 80;
        const t0 = t;
        const nn = Math.max(3, Math.round(dur / 40));
        for (let q = 1; q <= nn; q++) {
          const uu = q / nn, w = ss(uu) * 0.35 + uu * 0.65, d = w * tot;
          let j = 0; while (j < L.length - 2 && L[j + 1] < d) j++;
          const f = (d - L[j]) / Math.max(1e-9, L[j + 1] - L[j]);
          bk.add(t0 + dur * uu, [lerp(path[j][0], path[j + 1][0], f), lerp(path[j][1], path[j + 1][1], f), 0], q === nn);
        }
        t = t0 + dur;
        strokes.push([Math.round(t0), Math.round(t), curCol]);
        // lift off, to the next stroke's start
        t += 110;
        const nx = paths[pi + 1]?.[0] ?? path[path.length - 1];
        bk.add(t, [path[path.length - 1][0], path[path.length - 1][1], P.lift], true);
        if (paths[pi + 1]) { t += 170; bk.add(t, [nx[0], nx[1], P.lift], true); }
      }
      hT.hold('canvas', Math.max(1, t - hT.t), strokeG);
      modes.push({ t0: tA, t1: t, mode: 'canvas' });
    };
    // the painting: a sky and hills, then a sun and flowers (u along +x, v up the canvas)
    const j = (a: number) => a + (R() - 0.5) * 0.012;
    const sky: [number, number][][] = [
      [[j(-0.12), j(0.22)], [-0.04, 0.235], [0.03, 0.215], [j(0.11), j(0.225)]],
      [[j(0.1), j(0.16)], [0.02, 0.172], [-0.05, 0.152], [j(-0.11), j(0.16)]],
    ];
    const hills: [number, number][][] = [
      [[j(-0.13), j(-0.06)], [-0.06, -0.015], [0.0, -0.045], [0.06, -0.005], [j(0.12), j(-0.04)]],
      [[j(-0.15), j(-0.14)], [-0.04, -0.115], [0.05, -0.13], [j(0.15), j(-0.105)]],
    ];
    const sunC = [m * -0.09 + j(0), j(0.05)];
    const sun: [number, number][][] = [Array.from({ length: 11 }, (_, i) => [sunC[0] + 0.033 * Math.cos((i / 10) * 2 * Math.PI + 0.3), sunC[1] + 0.033 * Math.sin((i / 10) * 2 * Math.PI + 0.3)] as [number, number])];
    const flowers: [number, number][][] = [[-0.09, -0.21], [-0.02, -0.225], [0.06, -0.205]].map(([u, v]) => [[j(u) - 0.008, j(v) - 0.006], [u + 0.01, v + 0.009]]);
    hT.t = tt0;
    hT.hold('low', 1, lowG);
    dip(0);
    paint(sky);
    dip(1);
    paint(hills.slice(0, 1));
    void flowers;
    // step back, look with the head tilted, size it up with the brush held up at arm's length, step back in
    const SP = P.step;
    const tb0 = hT.t + 120;
    hT.move('low', 540, lowG);
    const back = (t0: number, dz: number, lead: 'l' | 'r') => {
      const pz = steps.length ? steps[steps.length - 1].to.z - C.foot[steps[steps.length - 1].s].z : 0;
      const z1 = pz + dz;
      const a = { s: lead, t0: Math.round(t0), t1: Math.round(t0 + SP.ms), to: { x: C.foot[lead].x, z: C.foot[lead].z + z1, yaw: 0 } };
      const b = { s: other(lead), t0: Math.round(t0 + SP.ms + SP.gap), t1: Math.round(t0 + 2 * SP.ms + SP.gap), to: { x: C.foot[other(lead)].x, z: C.foot[other(lead)].z + z1, yaw: 0 } };
      steps.push(a, b);
      return t0 + 2 * SP.ms + SP.gap;
    };
    const tb1 = back(tb0, -SP.back, s);
    ev.back = [[Math.round(tb0), Math.round(tb1)]];
    // (the head tilts as the second foot lands)
    const tl0 = tb1 - 250, tl1 = tl0 + P.look;
    rollH.to(tl0, tl0 + 420, -m * 11); rollH.to(tl1 - 150, tl1 + 250, 0);
    pitchH.to(tl0, tl0 + 420, -4); pitchH.to(tl1 - 150, tl1 + 250, 0);
    hT.hold('low', Math.max(1, tl1 - 250 - hT.t), lowG);
    hT.move('sight', 420, sightG, P.sight.hold);
    const tsg = [Math.round(hT.t - P.sight.hold), Math.round(hT.t)] as [number, number];
    rollH.to(tsg[0], tsg[0] + 300, m * 4); rollH.to(tsg[1], tsg[1] + 300, 0);
    hT.move('low', 400, lowG);
    ev.look = [[Math.round(tl0), Math.round(tl1)]]; ev.sight = tsg;
    const tf0 = hT.t - 150;
    const tf1 = back(tf0, SP.back, fs);
    ev.fwd = [[Math.round(tf0), Math.round(tf1)]];
    // (the brush on its way to the palette as the second foot lands)
    hT.hold('low', Math.max(1, tf1 - 300 - hT.t), lowG);
    dip(2);
    paint(sun);
    // the brush lowered, a look at it with the head tilted the other way
    const ta0 = hT.t + 40;
    hT.move('low', 450, lowG);
    rollH.to(ta0 + 150, ta0 + 600, m * 9); pitchH.to(ta0 + 150, ta0 + 600, -3);
    ev.look.push([Math.round(ta0 + 150), Math.round(ta0 + 950)]);
    total = Math.round(ta0 + 950 + P.end);
    hT.hold('low', Math.max(1, total - hT.t), lowG);
    lines[fs].hold('palette', total + 1, palG);
    ev.dips = dips; ev.strokes = strokes;
    lean.to(0, 700, P.lean);
    // the look: the brush's tip on the canvas, the palette when dipping, the canvas's middle when stepping back
    const midC = cpt(0, 0.02);
    lookAt = (tt) => {
      const md = modes.find((x) => tt >= x.t0 && tt <= x.t1 + 80);
      if (md?.mode === 'canvas') { const [u, v] = bk.at(tt); return cpt(u * 0.8, v * 0.8); }
      if (md?.mode === 'dip') return undefined;
      return midC;
    };
    lw.to(0, 500, 0.85);
    np = 5;
    const colNow = (tt: number) => { let c = -1; for (const [a, cc] of colAt) if (tt >= a) c = cc; return c; };
    rowOf = (tt, g) => {
      const tip = handPoint(g, s, BRUSH_TIP), ax = handDir(g, s, MARKER_AXIS);
      const pal = palOf(g);
      // the paint: the bristle tip on the canvas while a stroke is on
      const st = strokes.find((x) => tt >= x[0] && tt <= x[1]);
      if (st) {
        const d = tip.clone().sub(CF.c);
        const off = d.dot(CF.n);
        if (off < 0.012) {
          if (!ink.length || ink[ink.length - 1][3] < 0 || tt - ink[ink.length - 1][0] > 70) { if (ink.length && ink[ink.length - 1][3] >= 0) ink.push([Math.round(tt) - 1, 0, 0, -1]); }
          ink.push([Math.round(tt), r4(d.dot(CF.u)), r4(d.dot(CF.v)), st[2]]);
        }
      } else if (ink.length && ink[ink.length - 1][3] >= 0) ink.push([Math.round(tt), 0, 0, -1]);
      return [...P3(tip), ...P3(tip.clone().addScaledVector(ax, -CRAFT_PROPS.brush.len)), ...P3(pal.c), ...P3(pal.c.clone().addScaledVector(pal.up, 0.1)), ...P3(pal.c.clone().addScaledVector(pal.x, 0.1)), colNow(tt)];
    };
    seat = { kind: 'easel', h: E.cy, craft: { kind: 'canvas', m, ink } };
  } else {
    // ---- pool: sight the shot, get down (the bridge on the cloth), practice strokes, the shot, stay down, stand ----
    const P = CRAFT.pool, TP = CRAFT_PROPS.pool;
    const nPr = ri(P.practice.n);
    // the stance's frame (the run frame): the front foot steps forward, the back foot turns out, the pelvis turns side-on
    const tD0 = P.sight, tD1 = tD0 + P.down;
    const fF = { x: C.foot[fs].x - m * P.front.out, z: C.foot[fs].z + P.front.fwd, yaw: m * P.front.yaw };
    const fB = { x: C.foot[s].x + m * P.back.out, z: C.foot[s].z + P.back.fwd, yaw: m * P.back.yaw };
    steps.push({ s: fs, t0: tD0, t1: tD0 + 520, to: fF }, { s, t0: tD0 + 330, t1: tD0 + 760, to: fB });
    yawT.to(tD0, tD1, m * P.yaw); lean.to(tD0 + 150, tD1, P.lean); twist.to(tD0 + 150, tD1, -m * P.twist); hyOff.to(tD0 + 200, tD1, -P.drop); pzOff.to(tD0 + 150, tD1, -P.back0);
    // the down stance, solved once without the arms: the chin's spot sets the cue's line, the shoulders the bridge
    const feet0 = feetOf(C, steps), pel0 = pelvisOf(C, feet0);
    const tq = tD1 + 400;
    const Fd: DFrame = { px: pel0.x(tq) + pxOff.at(tq), pz: pel0.z(tq) + pzOff.at(tq), hy: C.hyStand + hyOff.at(tq), yaw: yawT.at(tq), lean: lean.at(tq), twist: twist.at(tq), legs: feet0.at(tq), arms: { l: REST, r: REST } };
    const svd = solveDoorFrame(C, Fd, {});
    const gd = fkFull(svd.joints, svd.root);
    const headFwd = V(0, 0, 1).applyQuaternion(gd.rot.head);
    const chin = gd.pos.head.clone().addScaledVector(headFwd, 0.07).add(V(0, -0.09, 0));
    const xL = chin.x;
    const shF = gd.pos[`${fs}_shoulder`], shB = gd.pos[`${s}_shoulder`];
    // the bridge's spot along the line: within reach of the front shoulder, the grip within reach of the back one
    const cloth = TP.cloth;
    const yBr = cloth + 0.046;
    let zB = shF.z + 0.3, bestV = Infinity;
    for (let z = shF.z; z <= shF.z + 0.6; z += 0.01) {
      const b = V(xL, yBr, z), gq = b.clone().add(V(0, 0.07, -P.grip));
      const v = Math.max(b.distanceTo(shF) - 0.5, gq.distanceTo(shB) - 0.46, 0) * 10 + Math.abs(b.distanceTo(shF) - 0.48);
      if (v < bestV) { bestV = v; zB = z; }
    }
    const B0 = V(xL, yBr, zB);
    const zCB = zB + P.tipOut + 0.015 + TP.ball;
    const ballY = cloth + TP.ball;
    const dirC = V(0, ballY + 0.004 - yBr, zCB - TP.ball - 0.015 - zB).normalize();
    const zN = zB - P.bridgeIn;
    const table = { x: r3(xL), z: r3(zN + TP.d / 2) };
    const zOB = zCB + 0.31;
    const pocket = poolPockets(table.x, table.z)[4];
    // the cue's grip on the line (the back hand), the tip ahead of the bridge: s = how far forward of the address the hand is
    const Lgrip = P.grip;
    const gripAt = (sv: number) => B0.clone().addScaledVector(dirC, -Lgrip + sv);
    // the stroke program: s(t)
    const sk = new Keys();
    const tDown = tD1 + 250;
    sk.add(0, [0], true);
    sk.add(tDown, [0], true);
    let t = tDown + 300;
    sk.add(t, [0], true);
    const practice: [number, number][] = [];
    const PR = P.practice;
    for (let i = 0; i < nPr; i++) {
      const a = t;
      t += PR.backMs; sk.add(t, [-PR.back * (0.9 + 0.2 * R())], true);
      t += PR.fwdMs; sk.add(t, [PR.fwd], true);
      practice.push([Math.round(a), Math.round(t)]);
      t += PR.pause; sk.add(t, [PR.fwd], true);
    }
    const SH = P.shot;
    const tBk = t;
    t += SH.backMs; sk.add(t, [-SH.back], true);
    t += SH.hang; sk.add(t, [-SH.back], true);
    const tF0 = t;
    // the forward stroke: accelerating through the ball (contact where the tip reaches it)
    const nF = 8;
    for (let q = 1; q <= nF; q++) { const u = q / nF; sk.add(tF0 + SH.fwdMs * u, [-SH.back + (SH.back + SH.fwd) * (1 - Math.cos(Math.PI * u * 0.5))], q === nF); }
    // contact: s = 0.015 (the tip at the ball)
    let tHit = tF0 + SH.fwdMs;
    for (let tt = tF0; tt <= tF0 + SH.fwdMs; tt += 2) if (sk.at(tt)[0] >= 0.015) { tHit = tt; break; }
    const tEnd = tF0 + SH.fwdMs + SH.follow;
    sk.add(tEnd, [SH.fwd], true);
    ev.practice = practice; ev.shot = { back: Math.round(tBk), hit: Math.round(tHit), end: Math.round(tEnd) };
    extraT.push(Math.round(tHit));
    // the balls: the cue ball off the tip, into the object ball (it keeps a little), the object ball into the pocket
    const vC = rr(P.cue.v);
    const dC = zOB - zCB - 2 * TP.ball;
    const tCol = tHit + (1000 * (vC - Math.sqrt(Math.max(0.01, vC * vC - 2 * P.cue.a * dC)))) / P.cue.a;
    const vAt = vC - P.cue.a * (tCol - tHit) / 1000;
    const vO = vAt * P.obj.keep, vC2 = vAt * (1 - P.obj.keep) * 0.8;
    const dO = pocket.z - zOB - 0.01;
    const tPk = tCol + (1000 * (vO - Math.sqrt(Math.max(0.01, vO * vO - 2 * P.obj.a * dO)))) / P.obj.a;
    ev.collide = Math.round(tCol); ev.pocket = Math.round(tPk);
    const rollDeg = (d: number) => (d / TP.ball) * (180 / Math.PI);
    const cueBall: number[][] = [], objBall: number[][] = [];
    // (the run's end, here a guess: refined below)
    const tStand0 = Math.max(tEnd, tPk + 350), tStand1 = tStand0 + P.stand;
    total = Math.round(tStand1 + P.watch);
    for (let tt = 0; tt <= total + 1; tt += 20) {
      let zc = zCB;
      if (tt > tHit) {
        const u = Math.min(tt, tCol) - tHit;
        zc = zCB + (vC * u) / 1000 - 0.5 * P.cue.a * (u / 1000) ** 2;
        if (tt > tCol) { const w = (tt - tCol) / 1000, a2 = 0.9, tw = vC2 / a2; const ww = Math.min(w, tw); zc += vC2 * ww - 0.5 * a2 * ww * ww; }
      }
      cueBall.push([tt, r4(xL), r4(ballY), r4(zc), r3(rollDeg(zc - zCB) % 360)]);
      let zo = zOB, yo = ballY;
      if (tt > tCol) {
        const u = Math.min(tt, tPk) - tCol;
        zo = zOB + (vO * u) / 1000 - 0.5 * P.obj.a * (u / 1000) ** 2;
        if (tt > tPk) { const w = (tt - tPk) / 1000; zo = pocket.z + Math.min(0.02, w * 0.3); yo = ballY - Math.min(0.2, 0.5 * G * w * w); }
      }
      objBall.push([tt, r4(xL), r4(yo), r4(zo), r3(rollDeg(zo - zOB) % 360)]);
    }
    // a few balls standing about the table (clear of the line)
    const rack: number[][] = [[table.x - m * 0.55, table.z + 0.25, 2], [table.x + m * 0.42, table.z - 0.18, 5], [table.x - m * 0.8, table.z - 0.3, 6], [table.x + m * 0.78, table.z + 0.3, 7], [table.x - m * 0.25, table.z + 0.42, 4], [table.x + m * 0.2, table.z + 0.4, 8]];
    seat = { kind: 'pool_table', h: cloth, craft: { kind: 'pool', m, table, moving: [{ c: 0, path: cueBall }, { c: 3, path: objBall }], rack } };
    ev.down = [Math.round(tD0), Math.round(tDown)]; ev.stand = [Math.round(tStand0), Math.round(tStand1)];
    // the stand: back up, the cue in both hands at the waist again
    // (the feet step back together under the pelvis: the back foot, then the front one)
    steps.push({ s, t0: Math.round(tStand0 + 300), t1: Math.round(tStand0 + 760), to: { x: C.foot[s].x, z: C.foot[s].z + 0.05, yaw: m * 6 } }, { s: fs, t0: Math.round(tStand0 + 640), t1: Math.round(tStand0 + 1080), to: { x: C.foot[fs].x, z: C.foot[fs].z + 0.08, yaw: m * 4 } });
    yawT.to(tStand0, tStand1, m * 10); lean.to(tStand0, tStand1, 4); twist.to(tStand0, tStand1, 0); hyOff.to(tStand0 + 100, tStand1, 0); pzOff.to(tStand0, tStand1, 0);
    // the hands: before and after, the cue held along the line at the waist (the back hand at the butt, the front hand cradling the shaft)
    // (standing, the cue upright like a staff at the back hand's side, its butt by the foot; the front hand down)
    const cradleDir = V(m * 0.05, 1, 0.1).normalize();
    const cradleBack = (g: FkResult) => g.pos.hips.clone().add(V(m * 0.22, 0.04, 0.24));
    const backUpG: GoalFn = (_t, g) => fistG(s, cradleBack(g), cradleDir, V(-m * 0.2, 0, 1), 20);
    const frontUpG: GoalFn = (_t, g) => byPalm(fs, g.pos.hips.clone().add(V(-m * 0.22, -0.13, 0.03)), PALM_PT, V(0, -1, 0.12).normalize(), V(m, 0, 0.1).normalize(), 20);
    // down: the back hand on the line at s, the bridge flat on the cloth (its V at the bridge point)
    const backDownG: GoalFn = (tt) => fistG(s, gripAt(sk.at(tt)[0]), dirC, V(0, -1, 0), 20);
    const fingersB = V(-m * 0.28, 0, 1).normalize();
    const bridgeG: GoalFn = () => byPalm(fs, B0.clone(), BRIDGE_PT, fingersB, V(0, -1, 0), 20);
    const hB = lines[s], hFr = lines[fs];
    hB.hold('up', tD0 + 200, backUpG);
    hB.move('down', P.down - 200 + 250, backDownG);
    hB.hold('down', Math.max(1, tStand0 - hB.t), backDownG);
    hB.move('up', P.stand, backUpG);
    hB.hold('up', Math.max(1, total - hB.t), backUpG);
    hFr.hold('up', tD0 + 350, frontUpG);
    hFr.move('bridge', P.down - 350 + 150, bridgeG);
    const tBr = hFr.t;
    hFr.hold('bridge', Math.max(1, tStand0 + 80 - hFr.t), bridgeG);
    const tBr1 = hFr.t;
    hFr.move('up', P.stand - 80, frontUpG);
    hFr.hold('up', Math.max(1, total - hFr.t), frontUpG);
    ev.bridge = [Math.round(tBr), Math.round(tBr1)];
    // the look: along the line (the object ball), the balls as they roll, the pocket, then the cue ball
    lookAt = (tt) => {
      if (tt < tD0) return V(xL, cloth, zOB + 0.2);
      if (tt < tHit + 60) return V(xL, ballY, lerp(zCB, zOB, 0.6));
      const ob = objBall[Math.min(objBall.length - 1, Math.round(tt / 20))];
      if (tt < tStand1) return V(ob[1], ob[2], ob[3]);
      const cb = cueBall[Math.min(cueBall.length - 1, Math.round(tt / 20))];
      return V(cb[1], cb[2], lerp(cb[3], ob[3], 0.5));
    };
    lw.to(0, 500, 0.85);
    // the cue: in the back fist (along its axis while not on the bridge), through the bridge's V while on it
    np = 2;
    const wBr = (tt: number) => clamp01((tt - (tBr - 260)) / 260) * (1 - clamp01((tt - tBr1) / 220));
    rowOf = (tt, g) => {
      const gp = handPoint(g, s, FIST);
      const ax = handFrame(g, s).thumb.normalize();
      const br = handPoint(g, fs, BRIDGE_PT);
      const toB = br.clone().sub(gp).normalize();
      const d = ax.clone().lerp(toB, ss(wBr(tt))).normalize();
      // (the hand slides along the cue as it comes down: upright it holds it near the middle, the butt by the foot)
      const wd = ss(clamp01((tt - (tD0 + 200)) / (P.down + 50)) * (1 - clamp01((tt - tStand0) / P.stand)));
      const bl = lerp(P.uprightButt, TP.cue - Lgrip - P.tipOut, wd);
      const tip = gp.clone().addScaledVector(d, TP.cue - bl);
      const butt = gp.clone().addScaledVector(d, -bl);
      return [...P3(tip), ...P3(butt), 0];
    };
    extraT.push(Math.round(tCol), Math.round(tPk));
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
  const feet = feetOf(C, steps), pel = pelvisOf(C, feet);
  const times = new Set<number>();
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 0; i <= nF; i++) times.add(Math.round(Math.min(total, i * FRAME_MS)));
  for (const x of extraT) if (x > 0 && x < total) times.add(x);
  const ts = [...times].sort((a, b) => a - b);
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const rows: number[][] = [];
  for (const [i, tt] of ts.entries()) {
    const look = lookAt(tt);
    const F: DFrame = { px: pel.x(tt) + pxOff.at(tt), pz: pel.z(tt) + pzOff.at(tt), hy: C.hyStand - 0.012 * ss(tt / 500) + hyOff.at(tt), yaw: yawT.at(tt), lean: lean.at(tt), roll: roll.at(tt), twist: twist.at(tt), legs: feet.at(tt), arms: { l: REST, r: REST }, ...(look ? { look: { pt: look, w: lw.at(tt) } } : {}) };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    for (const sd of order) {
      if (!lines[sd].segs.length) continue;
      const w = lineW[sd].at(tt);
      if (w <= 0.001) { prevWrist[sd] = undefined; continue; }
      g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        const key = `${sd}:${name}`;
        let c = grips.get(key);
        if (!c) { c = bestGrip(j, rootL, loc(goal)); grips.set(key, c); }
        return gripped(goal, c);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal);
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      // a long tool (the brush's tip far from the wrist): the hand's turn eased toward the one it reached, solved again
      if (longTool.has(sd) && r.err > 0.004) {
        let gl = goal;
        for (let it = 0; it < 5 && r.err > 0.004; it++) {
          const hf = handFrame(fkFull({ ...j, ...r.arm } as JointPose, rootL), sd);
          gl = { ...gl, fingers: gl.fingers.clone().lerp(hf.fingers, 0.85).normalize(), palm: gl.palm.clone().lerp(hf.palm, 0.85).normalize() };
          const r2 = solveGoal(j, rootL, gl, r.arm[`${sd}_wrist`] as Euler);
          if (r2.err < r.err) r = r2; else break;
        }
      }
      for (const nm of ARM_J[sd]) j[nm] = w >= 0.999 ? (r.arm[nm] as Euler) : slerpE(j[nm], r.arm[nm] as Euler, ss(w));
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (sd === s && !at0.moving && w >= 0.999) e = Math.round(r.err * 10000) / 10000;
    }
    addHead(j, { pitch: pitchH.at(tt), roll: rollH.at(tt) });
    let out = j;
    if (tt < CRAFT.blend) {
      out = { ...j } as JointPose;
      const w = ss(tt / CRAFT.blend);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: tt, joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    errs.push(e);
    rows.push([Math.round(tt), ...rowOf(tt, fkFull(out, root))]);
  }
  finish(rows);
  const held: HandToolHeldRec[] = [{ object: kind, side: s, t0: 0, t1: -1, stroll: { kind, path: rows, np } }];
  const hev: HandToolEvents = { pushes: [], strokeLen: [], steps: steps.map((st) => [st.t0, st.t1] as [number, number]), strikes: [], down: [], craft: ev };
  return { keys, durationMs: Math.round(total), beatMs, ...(seat ? { seat } : {}), held, events: hev, err: errs };
}
/** The seat's craft record shifted into the clip (absolute ms). */
export function craftSeatShift(c: CraftSeatLike, sh: (x: number) => number): CraftSeatLike {
  const shP = (rows: readonly (readonly number[])[]) => rows.map((x) => [sh(x[0]), ...x.slice(1)]);
  return { ...c, ...(c.ink ? { ink: shP(c.ink) } : {}), ...(c.moving ? { moving: c.moving.map((mv) => ({ c: mv.c, path: shP(mv.path) })) } : {}) };
}

/** The run's events shifted into the clip (absolute ms). */
export function craftClipEvents(e: CraftEvents, sh: (x: number) => number): CraftEvents {
  const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
  const w3 = (x: readonly number[]) => [sh(x[0]), sh(x[1]), x[2]] as [number, number, number];
  return {
    kind: e.kind,
    ...(e.grip !== undefined ? { grip: sh(e.grip) } : {}), ...(e.release !== undefined ? { release: sh(e.release) } : {}), ...(e.swirl ? { swirl: w2(e.swirl) } : {}),
    ...(e.tosses ? { tosses: e.tosses.map((x) => ({ flick: sh(x.flick), release: sh(x.release), catch: sh(x.catch), h: x.h })) } : {}), ...(e.plate ? { plate: w2(e.plate) } : {}),
    ...(e.dips ? { dips: e.dips.map(w3) } : {}), ...(e.strokes ? { strokes: e.strokes.map(w3) } : {}), ...(e.back ? { back: e.back.map(w2) } : {}), ...(e.fwd ? { fwd: e.fwd.map(w2) } : {}), ...(e.look ? { look: e.look.map(w2) } : {}), ...(e.sight ? { sight: w2(e.sight) } : {}),
    ...(e.down ? { down: w2(e.down) } : {}), ...(e.practice ? { practice: e.practice.map(w2) } : {}), ...(e.shot ? { shot: { back: sh(e.shot.back), hit: sh(e.shot.hit), end: sh(e.shot.end) } } : {}),
    ...(e.collide !== undefined ? { collide: sh(e.collide) } : {}), ...(e.pocket !== undefined ? { pocket: sh(e.pocket) } : {}), ...(e.stand ? { stand: w2(e.stand) } : {}), ...(e.bridge ? { bridge: w2(e.bridge) } : {}),
  };
}
export type { ClipHandTool };
