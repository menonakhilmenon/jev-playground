// Putting on makeup, shivering from the cold and blowing a kiss (docs/selfcare.md): "put on makeup" (and "apply
// lipstick", "put on mascara", "do your makeup in the mirror"), "shiver from the cold" (and "shiver", "freezing cold",
// "shiver and rub your arms") and "blow a kiss" (and "blow a kiss to someone", "air kiss") are staged for the whole
// clip by mlb.ts's frame loop (mlbOf asks selfcareHits; the kinds makeup / shiver / kiss): each a Prog solved per
// frame on door.ts's standing body model, the hands through table.ts's goal solve, the held props recorded per frame
// off the final pose (Prog.post), the shoulders' lift per key (Prog.shoulders, a shrug channel).
//
// Why (audit batch 10; out/selfcare/before, seeds 8001-8006, scripts/selfcare-metrics.ts): these went to the generic
// pose-to-pose path, a 4-6 s clip of two or three library poses. "put on makeup" brought one hand up to the forehead or
// the side of the head (it read as scratching) with the other hand on the hip: no mirror, no applicator, no stroke;
// "shiver from the cold" slumped with the arms crossed and then stood still: no hug (0% of frames), no tremor (0 mm),
// no stamp, no rub; "blow a kiss" put a hand near the mouth (the fingertips never nearer the lips than 5 cm) and away,
// with no hold and no opening of the palm toward anyone.
//
//   - makeup (makeupProg): a small vanity table in front with a hand mirror lying on it and the applicator standing in
//     its holder: a lipstick in its cap ("lipstick", "lip gloss", the lips), a mascara wand in its tube ("mascara",
//     "eyeliner", the lashes) or a brush standing in its sleeve beside a powder pot (anything else: "put on makeup",
//     "blush", "powder"). Both hands reach to the table, the mirror is picked up by the free hand and the applicator pulled out
//     of its holder by the other (the brush dabbed in the pot and tapped); the mirror up in front of the face, the
//     head aimed at it and tilted toward it; strokes along the lips (upper lip from the middle out each way, the lower
//     lip across) / up through the lashes with a wiggle (one eye, then the other, the chin up) / up the cheekbones (twice on one
//     cheek, then the other), the applicator's tip a few mm off the face's surface (never inside the head); for a
//     lipstick the lips pressed (two small chin nods); both sides checked in the mirror (the head turned each way);
//     the applicator back into its holder (capped) and the mirror set down; the hands to rest.
//   - shiver (shiverProg): the shoulders hunched up (the shrug channel), the trunk curled, the head down, the knees
//     soft; the arms wrapped round the torso, each hand on the other upper arm (the hug's pose found at plan time on
//     the rest body), rubbing up and down it (the hands in opposition, ~2.4 Hz) with a small bounce in the knees; a
//     fast small tremor all through (9.5-12 Hz, ~8.5 Hz as the sway crosses: the trunk's roll and lean, the head's pitch as a jaw chatter, the
//     shoulders' lift); four stamps of the feet; the hands up to the mouth, cupped, blown into twice and rubbed
//     together; back to the hug and the rub.
//   - kiss (kissProg): the fingertips to the lips, a short hold with a "mwah" (the head pushes forward), then the hand
//     sweeps forward and up, the palm opening up toward the target, the trunk leaning and the eyes on it, held, a
//     pleased head tilt; a second kiss (the other hand to a target off to the side, or a two-handed one); "with both
//     hands" / "two-handed" makes the first kiss two-handed. An air kiss ("air kiss", "kiss on both cheeks", "mwah"):
//     the hands out in front as on a friend's shoulders, the body leaning in to one side with the head turned and a
//     "mwah", then to the other side (and once more on half the seeds), then back with a smile tilt.
// This module imports mlb.ts's machinery (HandKeys, Track, the goals) and perform.ts's grip tools: mlb.ts imports this
// one, so nothing of theirs is touched at the top level here (only inside functions). No mocap; ordinary timings.
// Pure; browser-safe.
import { Vector3 } from 'three';
import { DEG, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { footSpot } from './door.js';
import { bestGrip, gripped, solveGoal, type Goal, type Grip } from './table.js';
import { PALM_PT, TIPS_PT, handFrame, handPoint, type HandPt } from './groom.js';
import { HEAD_C, HEAD_R, headNormal } from './face.js';
import { HandKeys, Track, asIs, fnGoal, frameOf, type Ctx2, type FStep, type Fr, type GF, type MlbEvents, type MlbHeldRec, type MlbSpec, type Prog } from './mlb.js';
import { axisGoal, tuneKeys } from './perform.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the beats' picks; env HUMANOID_MAKEUP=0 / HUMANOID_SHIVER=0 / HUMANOID_KISS=0). */
export const MAKEUP_STAGING = { on: env?.HUMANOID_MAKEUP !== '0' };
export const SHIVER_STAGING = { on: env?.HUMANOID_SHIVER !== '0' };
export const KISS_STAGING = { on: env?.HUMANOID_KISS !== '0' };

export type SelfcareKind = 'makeup' | 'shiver' | 'kiss';
export type MakeupTool = 'lipstick' | 'mascara' | 'brush';
export type KissVariant = 'blow' | 'two' | 'air';
/** The held props' records (props.ts / selfcareprops.ts draw them). */
export type SelfcareObject = 'vanity' | 'handmirror' | 'lipstick' | 'mascara' | 'makeupbrush';

// ---------- words ----------
const POSS = String.raw`(?:your|his|her|their|my|one's|some|the|a|fresh|more|new)`;
const PRODUCT = String.raw`(?:make[- ]?up|lipstick|lip\s?gloss|lip\s?balm|lip\s?liner|mascara|eyeliner|eye\s?liner|eye\s?shadow|eyeshadow|blush|blusher|rouge|foundation|face\s+powder|powder|concealer|bronzer|highlighter)`;
const MK_VERB = String.raw`(?:put(?:s|ting)?|apply(?:ing)?|applies|applied|reappl\w*|wear(?:s|ing)?|wore|do(?:es|ing)?|did|touch(?:es|ing|ed)?\s+up|fix(?:es|ing|ed)?|redo(?:es|ing)?|dab(?:s|bing|bed)?|brush(?:es|ing|ed)?|swip(?:e|es|ing|ed))`;
/** Making up the face: a verb with a product ("put on makeup", "apply lipstick", "do your makeup in the mirror"), the lips / lashes painted. */
const MAKEUP_W = new RegExp([
  String.raw`\b${MK_VERB}\s+(?:on\s+)?(?:${POSS}\s+)?(?:[\w'-]+\s+)?${PRODUCT}\b`,
  String.raw`\b${PRODUCT}\s+(?:in|at|before|into|using)\s+(?:the|a|her|his|their|your|my)\s+(?:hand\s+)?(?:mirror|compact|vanity)\b`,
  String.raw`^\s*(?:lipstick|mascara|eyeliner|lip\s?gloss|makeup|make-up)\s*[.!]?\s*$`,
  String.raw`\b(?:paint|line|gloss)(?:s|ing|ed)?\s+(?:your|his|her|their|my)\s+(?:lips|lashes|eyelashes)\b`,
].join('|'));
/** Not making up the face: a makeup exam / class, making up a story / with someone, made up, removing makeup, applying for something, makeup on someone else. */
const NOT_MAKEUP = new RegExp([
  String.raw`\bmake[- ]?up\s+(?:exams?|tests?|class(?:es)?|lessons?|days?|games?|work|homework|sessions?|quiz\w*|assignments?|sex|dates?|periods?|matche?s?|races?|shifts?)\b`,
  String.raw`\bmak(?:e|es|ing)\s+up\s+(?:a|an|the|some|stories|excuses|lies|it|your\s+mind|for|with|ground|time|lost|words?|songs?|names?|games?|rules?)\b`,
  String.raw`\bmade\s+up\b|\bkiss\w*\s+and\s+make\s+up\b`,
  String.raw`\b(?:remov|tak|wip|wash|scrub|clean)\w*\s+(?:off\s+)?(?:${POSS}\s+)?(?:\w+\s+)?(?:make[- ]?up|lipstick|mascara)`,
  String.raw`\bapply\w*\s+(?:for|to)\b|\bfoundation\s+(?:of|for|stones?|walls?|work)\b|\b(?:lay|pour|build)\w*\s+(?:the\s+|a\s+)?foundation`,
  String.raw`\b(?:on|to)\s+(?:a|the|her|his|their|your|my)\s+(?:doll|mannequin|client|model|bride|daughter|son|friend|actor|actress|baby|sister|mom|mother)\b`,
  String.raw`\b(?:powder|powdered)\s+(?:snow|day|keg|room|sugar|milk)\b|\bbaby\s+powder\b|\bgun\s*powder\b`,
].join('|'));
/** Shivering from the cold: "shiver", "shiver from the cold", "freezing cold", "so cold", "teeth chattering", rubbing the arms / blowing into the hands to keep warm. */
const SHIVER_W = new RegExp([
  String.raw`\bshiver(?:s|ing|ed|y)?\b`,
  String.raw`\b(?:shudder|trembl|shak)\w*\s+(?:from|with|in)\s+(?:the\s+)?(?:cold|chill|frost)\b`,
  String.raw`\bfreezing\b`,
  String.raw`\b(?:so|very|really|bitterly|super|freezing|feel(?:s|ing)?|felt|be|is|am|are|being|get(?:s|ting)?|got|look(?:s|ing)?|stand(?:s|ing)?)\s+(?:so\s+|very\s+|really\s+|super\s+|bitterly\s+|terribly\s+)?(?:cold|chilly|frozen|frigid)\b(?!\s+(?:drinks?|water|beer|coffee|soda|feet|shoulder|turkey|case|calls?|war|brew|stare|truth|hard|cuts?|blood\w*|front|storage|open))`,
  String.raw`\bteeth\s+(?:are\s+)?chatter\w*|\bchatter\w*\s+(?:your|his|her|their|my)?\s*teeth`,
  String.raw`\b(?:rub(?:s|bing|bed)?|warm(?:s|ing|ed)?)\s+(?:up\s+)?(?:your|his|her|their|my)\s+(?:arms|hands)\s+(?:to\s+(?:keep|get|stay)\s+warm|for\s+warmth|in\s+the\s+cold|together\s+(?:for\s+warmth|in\s+the\s+cold))`,
  String.raw`\bblow(?:s|ing)?\s+(?:on|into)\s+(?:your|his|her|their|my)\s+(?:cupped\s+)?(?:cold\s+)?hands\b`,
].join('|'));
/** Not shivering from the cold: shivers down the spine, sending / giving shivers, "shiver me timbers", shivering with fear or excitement, freezing rain / a freezing point, a freezer, freezing in place. */
const NOT_SHIVER = new RegExp([
  String.raw`\bshivers?\s+(?:run(?:s|ning)?\s+)?(?:down|up)\s+(?:\w+\s+)?(?:spine|back)\b|\bsend(?:s|ing)?\s+(?:a\s+)?shivers?\b|\bgiv(?:e|es|ing)\s+(?:\w+\s+)?(?:the\s+)?shivers\b|\bshiver\s+me\s+timbers\b`,
  String.raw`\bshiver\w*\s+(?:with|in|from)\s+(?:fear|fright|terror|excitement|anticipation|disgust|pleasure|delight|horror|dread|joy|anger|rage)\b`,
  String.raw`\bfreezing\s+(?:point|rain|fog|drizzle|temperatures?|the\s+frame|in\s+place|time|up|over)\b|\bfreezer\b|\bstop\s+freezing\b|\bfreezing\s+(?:like|as)\s+a\s+statue\b`,
].join('|'));
/** Blowing a kiss: "blow a kiss (to someone)", "blow kisses", "throw / send a kiss", a flying kiss, an air kiss, "mwah", kisses on both cheeks. */
const KISS_W = new RegExp([
  String.raw`\b(?:blow|blows|blowing|blown|blew)\s+(?:(?!and\b|then\b|out\b|up\b)[\w'-]+\s+){0,2}?kiss(?:es)?\b`,
  String.raw`\b(?:throw|throws|threw|throwing|send|sends|sent|sending|toss|tosses|tossed|tossing)\s+(?:(?!and\b|then\b)[\w'-]+\s+){0,2}?kiss(?:es)?\b(?!\s+of\b)`,
  String.raw`\bair[- ]?kiss\w*|\bflying\s+kiss(?:es)?\b|\bmwah\b`,
  String.raw`\bkiss(?:es|ing|ed)?\s+(?:\w+\s+)?(?:on\s+)?(?:both|each)\s+cheeks?\b|\bcheek[- ]to[- ]cheek\b|\bcheek\s+kiss(?:es)?\b`,
  String.raw`\bkiss(?:es|ing|ed)?\s+(?:your|his|her|their|my)\s+(?:fingers|fingertips|hand|palm)\s+and\s+(?:blow|wave|send|toss|throw)\w*`,
].join('|'));
/** Not a blown kiss: a kiss of death / life. */
const NOT_KISS = /\bkiss\s+of\s+(?:death|life)\b/;
const AIR_W = /\bair[- ]?kiss\w*|\bcheeks?\b|\bmwah\b/;
const TWO_W = /\b(?:both|two)\s+hands\b|\btwo[- ]handed\b|\bwith\s+both\b/;
/** Prompts that walk, run, dance, sit or lie: left to the router. */
const NOT_STAGE = /\bwalk\w*|\brun(?:s|ning)?\b|\bjog\w*|\bdanc\w*|\bsit(?:s|ting)?\b|\bseated\b|\blie down\b|\blying\b|\bdriv\w*|\bswim\w*|\bskat\w*|\bski(?:s|ing)?\b/;
const LEFT_W = /\bleft\s+hand(?:ed)?\b|\bleft-handed\b|\bwith\s+(?:the|your|his|her|their|my)\s+left\b/;

/** The applicator the words name: a lipstick (the lips), a mascara wand (the lashes, an eyeliner), else a brush. */
export function toolOf(s: string): MakeupTool {
  if (/\blip(?:s|stick)?\b|\blip\s?(?:gloss|balm|liner)\b|\blipgloss\b/.test(s)) return 'lipstick';
  if (/\bmascara\b|\b(?:eye)?lash(?:es)?\b|\beye\s?liner\b|\beyeliner\b/.test(s)) return 'mascara';
  return 'brush';
}
/** The self-care kinds the words name ([kind, index of the words]: mlbOf sorts every staged kind by where it is named). */
export function selfcareHits(s: string): [SelfcareKind, number][] {
  const out: [SelfcareKind, number][] = [];
  if (NOT_STAGE.test(s)) return out;
  if (MAKEUP_STAGING.on && !NOT_MAKEUP.test(s)) { const i = s.search(MAKEUP_W); if (i >= 0) out.push(['makeup', i]); }
  if (SHIVER_STAGING.on && !NOT_SHIVER.test(s)) { const i = s.search(SHIVER_W); if (i >= 0) out.push(['shiver', i]); }
  if (KISS_STAGING.on && !NOT_KISS.test(s)) { const i = s.search(KISS_W); if (i >= 0) out.push(['kiss', i]); }
  return out;
}
/** The spec of a self-care kind: the applicator / kissing hand (the right unless the left is named). */
export function selfcareSpec(kind: SelfcareKind, s: string): MlbSpec {
  const side: 'l' | 'r' = LEFT_W.test(s) ? 'l' : 'r';
  if (kind === 'makeup') return { kind, side, tool: toolOf(s) };
  if (kind === 'kiss') return { kind, side, variant: AIR_W.test(s) ? 'air' : TWO_W.test(s) ? 'two' : 'blow' };
  return { kind, side };
}

// ---------- helpers ----------
type Side = 'l' | 'r';
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: Side) => (s === 'l' ? 1 : -1);
const other = (s: Side): Side => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
const P3 = (p: Vector3) => [r5(p.x), r5(p.y), r5(p.z)];
const at = (F: Fr, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Fr, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
const nrm = (a: readonly number[]) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
const local = (F: Fr, p: Vector3) => { const d = p.clone().sub(F.o); return V(d.dot(F.r), d.dot(F.u), d.dot(F.f)); };
const evOf = (): MlbEvents => ({ counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [] });
const span = (a: number, b: number): [number, number] => [Math.round(a), Math.round(b)];
/** A goal from the fingers and the thumb side (the palm from them: left palm = fingers x thumb, the right mirrored). */
function ftGoal(s: Side, pt: Vector3, e: HandPt, fingers: Vector3, thumb: Vector3, sw = 20): Goal {
  const F = fingers.clone().normalize();
  const palm = new Vector3().crossVectors(F, thumb).multiplyScalar(k_(s)).normalize();
  return fnGoal(s, pt, e, F, palm, sw);
}
/** A point on the head ellipsoid's front (head frame: x left, y up) and its outward normal; `off` off the surface. */
export function faceSurface(x: number, y: number, off = 0): { p: Vector3; n: Vector3 } {
  const qx = (x - HEAD_C[0]) / HEAD_R[0], qy = (y - HEAD_C[1]) / HEAD_R[1];
  const z = HEAD_C[2] + HEAD_R[2] * Math.sqrt(Math.max(0.02, 1 - qx * qx - qy * qy));
  const n = headNormal([x, y, z]);
  return { p: V(x, y, z).addScaledVector(n, off), n };
}
/** The mouth in the head frame (rig.ts draws it at [0, 0.055, 0.094], a 6 mm capsule: its front ~z 0.100). */
export const MOUTH: [number, number, number] = [0, 0.055, 0.1];
/** A time-varying ripple: two sines (8.5-11 Hz) under an envelope; r in [-1, 1]. */
const tremor = (hz: [number, number], ph: number) => (t: number) => 0.62 * Math.sin(2 * Math.PI * hz[0] * t / 1000 + ph) + 0.38 * Math.sin(2 * Math.PI * hz[1] * t / 1000 + 1.7 * ph);
type Tracks = { lean: Track; dip: Track; hp: Track; hy: Track; hr: Track; lw: Track; twist: Track; roll: Track; shx: Track; shz: Track };
const tracksOf = (lw0 = 0.6): Tracks => ({ lean: new Track(0), dip: new Track(0.012), hp: new Track(0), hy: new Track(0), hr: new Track(0), lw: new Track(lw0), twist: new Track(0), roll: new Track(0), shx: new Track(0), shz: new Track(0) });
/** The look: points in the run frame (or functions of time: the mirror) per phase, each reached 350 ms after its time. */
function lookOf(lk: { t: number; p: Vector3 | (() => Vector3) }[]): (t: number) => Vector3 {
  lk.sort((a, b) => a.t - b.t);
  const pAt = (i: number) => { const p = lk[i].p; return typeof p === 'function' ? p() : p.clone(); };
  return (tt) => {
    let i = 0;
    while (i < lk.length - 1 && lk[i + 1].t <= tt) i++;
    return i === 0 ? pAt(0) : pAt(i - 1).lerp(pAt(i), ss((tt - lk[i].t) / 350));
  };
}
const AUD = V(0, 1.55, 3.5);
/** Each held key's elbow swivel by table.ts's bestGrip on the rest body (the elbow down and a little out, clear of the trunk); keys sharing a goal share it. */
function gripKeys(X: Ctx2, hands: Record<Side, HandKeys>, sides: Side[] = ['l', 'r']): void {
  for (const sd of sides) {
    const done = new Map<GF, GF>();
    for (const k of hands[sd].k) {
      if (k.name === 'rest') continue;
      const hit = done.get(k.fn);
      if (hit) { k.fn = hit; continue; }
      const fn0 = k.fn;
      const sw = bestGrip(X.rest, X.root0, fn0(X.g0, k.t)).sw;
      const fn: GF = (g, t) => ({ ...fn0(g, t), sw });
      done.set(fn0, fn);
      k.fn = fn;
    }
  }
}
function progOf(T: Tracks, hands: Record<Side, HandKeys>, total: number, first: Side, ev: MlbEvents, extra: Partial<Prog> = {}): Prog {
  return {
    total,
    shx: (tt) => T.shx.at(tt), shz: (tt) => T.shz.at(tt), dip: (tt) => T.dip.at(tt), lean: (tt) => T.lean.at(tt), roll: (tt) => T.roll.at(tt), twist: (tt) => T.twist.at(tt), yaw: () => 0,
    hp: (tt) => T.hp.at(tt), hy: (tt) => T.hy.at(tt), hr: (tt) => T.hr.at(tt), lw: (tt) => T.lw.at(tt), look: () => AUD,
    steps: [], flights: [], fpitch: { l: new Track(0), r: new Track(0) }, hands, first, ev,
    // (no move here is fast: an arm whose solve flips branch between two frames, however far the wrist jumps, is eased over ~0.4 s)
    flips: { move: 0.5, half: 7 },
    ...extra,
  };
}

// ======================================================================================================
// ---------- makeup ----------
/**
 * The vanity and the makeup (m, ms; the run's frame: the start pelvis at the origin, facing +Z): the table (its top's
 * centre z, height, width, depth), the mirror lying on it on the free hand's side (its spot, the disc's radius, the
 * handle's length), the applicator's holder on the other side (its spot; per tool the holder's height and how deep the
 * tip sits in it), the brush's powder pot; the mirror held up (from the eyes: out to the free side, down, forward);
 * the applicator (hand terms: the pen grip's pinch and axis, perform.ts MARKER_TIP / MARKER_AXIS's; per tool its reach
 * past the pinch and behind it); the tip's offset off the face (the lips, the lashes, the cheek).
 */
export const MAKEUP = {
  table: { z: 0.4, h: 0.9, w: 0.56, d: 0.32 },
  mirror: { x: 0.14, z: 0.37, r: 0.058, handle: 0.085 },
  holder: { x: 0.12, z: 0.35 },
  pot: { x: 0.2, z: 0.44, r: 0.032, h: 0.018 },
  tools: {
    lipstick: { out: 0.034, back: 0.05, holderH: 0.05, depth: 0.012, off: 0.003, r: 0.0085 },
    mascara: { out: 0.088, back: 0.03, holderH: 0.1, depth: 0.014, off: 0.007, r: 0.0075 },
    brush: { out: 0.085, back: 0.075, holderH: 0.075, depth: 0.012, off: 0.004, r: 0.006 },
  },
  held: { side: 0.075, down: 0.075, fwd: 0.31 },
  lean: 15,
};
/** The pen grip (hand terms): the pinch and the axis from the applicator's back to its tip (perform.ts's marker grip). */
export const APP_AXIS = nrm([0.027, 0.095, -0.052]);
export const APP_PINCH: HandPt = [0.022 - APP_AXIS[0] * 0.03, 0.13 - APP_AXIS[1] * 0.03, 0.008 - APP_AXIS[2] * 0.03];
export const appPt = (tool: MakeupTool, d: number): HandPt => [APP_PINCH[0] + APP_AXIS[0] * d, APP_PINCH[1] + APP_AXIS[1] * d, APP_PINCH[2] + APP_AXIS[2] * d];
/** The hand mirror in the fist (hand terms): its handle's grip, its disc's centre (the handle along the thumb side), the disc's normal = -fingers, its up = the thumb side. */
export const MIRROR_GRIP: HandPt = [0.02, 0.07, 0.0];
export const MIRROR_C: HandPt = [0.02, 0.07, 0.11];

export function makeupProg(X: Ctx2, spec: MlbSpec, held: MlbHeldRec[]): Prog {
  const { rr } = X;
  const tool: MakeupTool = spec.tool ?? 'brush';
  const TL = MAKEUP.tools[tool];
  const s = spec.side, fs = other(s), k = k_(s);
  const ev = evOf();
  ev.variant = tool;
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const T = tracksOf(0.5);
  const lk: { t: number; p: Vector3 | (() => Vector3) }[] = [];
  const look = (t0: number, p: Vector3 | (() => Vector3)) => lk.push({ t: t0, p });
  const M = MAKEUP, tb = M.table;
  const TIP = appPt(tool, TL.out), BACK = appPt(tool, -TL.back);
  // the spots on the table (the holder on the applicator hand's side, the mirror on the free hand's)
  const holder = V(k * M.holder.x, tb.h, M.holder.z);
  const mSpot = V(-k * M.mirror.x, tb.h + 0.008, M.mirror.z);
  const pot = V(k * M.pot.x, tb.h, M.pot.z);
  // (each stands tip down in its holder: the lipstick in its cap, the wand in its tube, the brush in its sleeve)
  const dIn = V(0, -1, 0);
  const tipIn = holder.clone().setY(tb.h + TL.depth);
  const tipOut = tipIn.clone().setY(tipIn.y + TL.holderH + 0.03);
  // ---- the grips (searched once on the rest body) ----
  // (each family of applicator goals gets its grip once, on the rest body: its roll about the applicator's axis, the axis
  // tipped within a cone of the asked direction (the wrist's range is small), the elbow's swivel: table.ts bestGrip)
  const gripAt = (p: Vector3, d: Vector3, cone: number, hint = V(0, 0, 1)): Grip => bestGrip(X.rest, X.root0, { ...axisGoal(s, p, TIP, APP_AXIS, d, hint, 0, 20), axis: d.clone(), cone });
  const appAt = (p: Vector3, d: Vector3, gp: Grip, hint = V(0, 0, 1)): Goal => gripped({ ...axisGoal(s, p, TIP, APP_AXIS, d, hint, 0, gp.sw), axis: d.clone() }, gp);
  const gIn = gripAt(tipIn, dIn, 10);
  const inG: GF = () => appAt(tipIn, dIn, gIn);
  const preG: GF = () => appAt(tipIn.clone().add(V(0, 0.07, -0.02)), dIn, gIn);
  const outG: GF = () => appAt(tipOut, dIn, gIn);
  // the mirror: lying (the disc's face up, the handle toward the body), held up in front of the face facing the eyes
  const mirLie: GF = () => ftGoal(fs, mSpot.clone(), MIRROR_C, V(0, -1, 0), V(0, 0, 1), 20);
  const mirPre: GF = () => ftGoal(fs, mSpot.clone().add(V(0, 0.06, -0.01)), MIRROR_C, V(0, -1, 0), V(0, 0, 1), 20);
  const mirLift: GF = () => ftGoal(fs, mSpot.clone().add(V(-k * 0.02, 0.16, -0.06)), MIRROR_C, V(0, -0.6, 0.8), V(0, 0.8, 0.6), 20);
  const F0 = frameOf(X.g0, 'chest');
  const eye0 = local(F0, V(0, 0.1, 0.06).applyQuaternion(X.g0.rot.head).add(X.g0.pos.head));
  const mirC = (F: Fr, dx = 0, dy = 0) => at(F, eye0.x - k * (M.held.side + dx), eye0.y - M.held.down + dy, eye0.z + M.held.fwd);
  const mirN = (F: Fr, c: Vector3) => at(F, eye0.x, eye0.y, eye0.z).sub(c).normalize();
  const mirUpG = (dx = 0, dy = 0): GF => (g) => { const F = frameOf(g, 'chest'); const c = mirC(F, dx, dy); const n = mirN(F, c); return ftGoal(fs, c, MIRROR_C, n.clone().negate(), ortho(F.u, n), 20); };
  const mirUp = mirUpG();
  /** The mirror's centre on the posed free hand (the look follows it: posted each frame). */
  let mirNow = mirC(F0);
  // ---- the strokes (head frame: x left, y up) ----
  const H = (g: FkResult) => frameOf(g, 'head');
  /** The applicator's direction (head frame) at a face point with normal n: into the face from the applicator hand's side, from below. */
  const dirAt = (n: Vector3, side = 0.55, upw = 0.3) => n.clone().multiplyScalar(-0.72).add(V(-k * side, upw, 0)).normalize();
  const faceG = (path: (t: number) => [number, number, number], side = 0.55, upw = 0.3, gp?: Grip): GF => (g, t) => {
    const [x, y, off] = path(t);
    const f = faceSurface(x, y, TL.off + off);
    const Hf = H(g);
    const p = at(Hf, f.p.x, f.p.y, f.p.z);
    const dH = dirAt(f.n, side, upw);
    return appAt(p, dir(Hf, dH.x, dH.y, dH.z), gp ?? gF, dir(Hf, 0, 1, 0));
  };
  // the stroke grip: searched on the rest body at the first stroke's point
  const first0: [number, number] = tool === 'lipstick' ? [0, 0.06] : tool === 'mascara' ? [k * 0.034, 0.106] : [k * 0.05, 0.072];
  const sideOf = (far: boolean) => (far ? 0.1 : tool === 'mascara' ? 0.35 : 0.55), upOf = (far = false) => (tool === 'mascara' ? 0.1 : far ? 0.5 : 0.3);
  const gripFace = (x0: number, y0: number, far = false): Grip => {
    const f = faceSurface(x0, y0, TL.off);
    const Hf = frameOf(X.g0, 'head');
    const dH = dirAt(f.n, sideOf(far), upOf(far));
    return gripAt(at(Hf, f.p.x, f.p.y, f.p.z), dir(Hf, dH.x, dH.y, dH.z), 30, dir(Hf, 0, 1, 0));
  };
  const gF = gripFace(first0[0], first0[1]);
  /** The far side's grip (the far eye / cheek: the applicator turned across the face). */
  const gF2 = tool === 'lipstick' ? gF : gripFace(-first0[0], first0[1], true);
  /** On the way between the table and the face: the applicator in front of the chest, its tip forward and in (a neutral turn of the wrist). */
  const midPt = (F: Fr) => at(F, k * 0.05, 0.08, 0.34), midD = (F: Fr) => dir(F, -k * 0.45, 0.3, 0.85);
  const gM = gripAt(midPt(F0), midD(F0), 40, F0.f);
  const midG: GF = (g) => { const F = frameOf(g, 'chest'); return appAt(midPt(F), midD(F), gM, F.f); };
  /** A stroke plan: [t, x, y, off] samples (off: the tip's lift off the surface), linear between them. */
  const plan: [number, number, number, number][] = [];
  const pathAt = (t: number): [number, number, number] => {
    if (t <= plan[0][0]) return [plan[0][1], plan[0][2], plan[0][3]];
    for (let i = 1; i < plan.length; i++) if (t <= plan[i][0]) { const a = plan[i - 1], b = plan[i], u = ss((t - a[0]) / Math.max(1, b[0] - a[0])); return [lerp(a[1], b[1], u), lerp(a[2], b[2], u), lerp(a[3], b[3], u)]; }
    const z = plan[plan.length - 1];
    return [z[1], z[2], z[3]];
  };
  const restG = (sd: Side): GF => (g) => asIs(g, sd);
  for (const sd of ['l', 'r'] as const) hands[sd].add(0, 'rest', restG(sd)).add(250, 'rest', restG(sd));
  look(0, AUD);
  let t = 250;
  // ---- reach to the table: the mirror picked up, the applicator pulled out of its holder ----
  T.lean.to(t, t + 700, M.lean); T.dip.to(t, t + 700, 0.03); T.shz.to(t, t + 700, -0.025); T.hp.to(t, t + 600, 10);
  T.lw.to(t, t + 400, 0.9);
  look(t, V(0, tb.h, tb.z));
  hands[fs].add(t + 650, 'mirPre', mirPre).add(t + 950, 'mirLie', mirLie);
  hands[s].add(t + 600, 'pre', preG).add(t + 900, 'in', inG);
  const grabM = t + 1000, grabA = t + 950;
  hands[fs].add(grabM + 120, 'mirLie', mirLie);
  hands[s].add(grabA + 120, 'in', inG);
  ev.phases.reach = span(t, grabA + 120);
  t = grabA + 120;
  hands[s].add(t + 380, 'out', outG);
  ev.phases.uncap = span(t, t + 380);
  t += 380;
  if (tool === 'brush') {
    // the brush dabbed in the powder pot (two small circles), tapped off (two flicks)
    const dPot = V(0.12 * -k, -1, 0.15).normalize();
    const gP = gripAt(pot.clone().add(V(0, M.pot.h + 0.004, 0)), dPot, 25);
    const potG = (ph: (t: number) => [number, number]): GF => (_g, tt) => { const [dx, dz] = ph(tt); return appAt(pot.clone().add(V(dx, M.pot.h + 0.004, dz)), dPot, gP); };
    const p0 = t + 320, p1 = p0 + 600;
    const circ: (tt: number) => [number, number] = (tt) => { const a = clamp01((tt - p0) / (p1 - p0)) * 4 * Math.PI; return [0.012 * Math.sin(a), 0.012 * (1 - Math.cos(a)) * 0.5]; };
    hands[s].add(t + 200, 'potA', (g, tt) => { const x = potG(() => [0, 0])(g, tt); x.pt.y += 0.05; return x; }, false);
    hands[s].add(p0, 'pot', potG(circ)).add(p1, 'pot', potG(circ));
    hands[s].add(p1 + 260, 'tap0', (g, tt) => { const x = potG(() => [0, 0])(g, tt); x.pt.y += 0.045; return x; });
    hands[s].add(p1 + 440, 'tap1', (g, tt) => { const x = potG(() => [0, 0])(g, tt); x.pt.y += 0.034; return x; });
    hands[s].add(p1 + 620, 'tap2', (g, tt) => { const x = potG(() => [0, 0])(g, tt); x.pt.y += 0.05; return x; });
    look(t + 100, pot.clone());
    ev.phases.dab = span(t, p1 + 620);
    ev.pats = [Math.round(p1 + 440)];
    t = p1 + 620;
  }
  // ---- up: the mirror held in front of the face, the head to it; the applicator near the first stroke ----
  const grabEnd = Math.max(grabM + 120, t - 300);
  hands[fs].add(grabEnd + 350, 'mirLift', mirLift, false);
  const tUp = Math.max(t + 650, grabEnd + 900);
  hands[fs].add(tUp, 'mirror', mirUp);
  T.lean.to(t, tUp, 2); T.dip.to(t, tUp, 0.012); T.shz.to(t, tUp, 0); T.hp.to(t, tUp - 100, 0);
  look(tUp - 450, () => mirNow.clone());
  T.lw.to(tUp - 450, tUp, 1);
  // the head tilts toward the mirror (and, for the mascara, the chin up: the eyes up)
  T.hr.to(tUp - 300, tUp + 200, k * 6);
  if (tool === 'mascara') T.hp.to(tUp - 100, tUp + 300, -7);
  if (tool === 'lipstick') T.hp.to(tUp - 100, tUp + 300, -3);
  ev.phases.up = span(t, tUp);
  // ---- the strokes ----
  const tS = tUp + 200;
  plan.push([0, first0[0], first0[1], 0.035]);
  plan.push([tS, first0[0], first0[1], 0.035]);
  const go = (dt: number, x: number, y: number, off = 0) => { const z = plan[plan.length - 1]; plan.push([z[0] + dt, x, y, off]); };
  const strokes: [number, number][] = [];
  const stroke = (dt: number, x: number, y: number) => { const a = plan[plan.length - 1][0]; go(dt, x, y, 0); strokes.push([a, a + dt]); ev.counts.push(Math.round(a)); };
  const lift = (dt: number, x: number, y: number, off = 0.008) => go(dt, x, y, off);
  /** Mascara: a stroke up through the lashes with a side-to-side wiggle (x0, y0 the root, up to y1). */
  const wiggle = (dur: number, x0: number, y0: number, y1: number, outX: number) => {
    const a = plan[plan.length - 1][0];
    const n = 8;
    for (let q = 1; q <= n; q++) { const u = q / n; plan.push([a + u * dur, x0 + outX * u + (q % 2 ? 0.003 : -0.003), lerp(y0, y1, u), 0]); }
    strokes.push([a, a + dur]); ev.counts.push(Math.round(a));
  };
  let side1: [number, number] = [0, 0];
  if (tool === 'lipstick') {
    // the upper lip from the middle out to each corner, the lower lip across; the corners a little lower
    lift(300, 0.002, 0.061, 0.004);
    stroke(420, k * -0.024, 0.0565);
    lift(260, 0.002, 0.0615);
    stroke(420, k * 0.024, 0.0565);
    lift(300, k * 0.024, 0.0505);
    stroke(650, k * -0.024, 0.0505);
    lift(260, k * -0.02, 0.048, 0.03);
  } else if (tool === 'mascara') {
    // the near eye, then the far one (the eyes at x ±0.034, y 0.115: the lashes' root just under, ~y 0.104)
    for (const e of [k, -k]) {
      const x = e * 0.034;
      lift(e === k ? 250 : 420, x, 0.104, 0.006);
      wiggle(560, x, 0.104, 0.118, e * 0.006);
      lift(220, x + e * 0.002, 0.103, 0.006);
      wiggle(520, x + e * 0.002, 0.103, 0.117, e * 0.008);
    }
    lift(260, -k * 0.036, 0.1, 0.03);
  } else {
    // the brush up the near cheekbone twice, then the far one (from the apple of the cheek up and out)
    for (const e of [k, -k]) {
      for (let q = 0; q < 2; q++) {
        lift(q === 0 ? (e === k ? 260 : 640) : 220, e * 0.042, 0.064, 0.006);
        stroke(330, e * 0.068, 0.088);
      }
    }
    lift(260, -k * 0.06, 0.07, 0.03);
  }
  const tE = plan[plan.length - 1][0];
  // the far side's strokes: the head turns a little to bring the far side to the mirror (mascara / brush)
  if (tool !== 'lipstick') {
    const mid = strokes[strokes.length / 2 | 0][0];
    T.hy.to(tS, tS + 300, -k * 8).to(mid - 400, mid, k * 13);
    T.hy.to(tE - 100, tE + 200, 0);
    side1 = [tS, mid];
  }
  const strokeG = faceG(pathAt, sideOf(false), upOf());
  const strokeG2 = faceG(pathAt, sideOf(true), upOf(true), gF2);
  hands[s].add(Math.max(t + 250, tUp - 380), 'mid', midG, false);
  hands[s].add(tUp + 80, 'near', strokeG, false);
  if (tool === 'lipstick') hands[s].add(tS, 'stroke', strokeG).add(tE, 'stroke', strokeG);
  else {
    // the near side's strokes on its grip, the far side's on theirs (the turn of the hand in the lift between)
    const iFar = strokes.length / 2 | 0;
    const nEnd = strokes[iFar - 1][1], fBeg = strokes[iFar][0];
    hands[s].add(tS, 'stroke', strokeG).add(nEnd, 'stroke', strokeG);
    hands[s].add(fBeg, 'stroke2', strokeG2).add(tE, 'stroke2', strokeG2);
  }
  hands[fs].add(tE, 'mirror', mirUp);
  ev.pulls = strokes.map(([a, b]) => span(a, b));
  ev.phases.strokes = span(tS, tE);
  if (side1[1]) ev.phases.side1 = span(side1[0], side1[1]);
  t = tE;
  // ---- the lips pressed (a lipstick: two small chin nods, the lipstick away) ----
  const awayPt = (F: Fr) => at(F, k * 0.07, 0.15, 0.31), awayD = (F: Fr) => dir(F, -k * 0.4, 0.55, 0.75);
  const gA = gripAt(awayPt(F0), awayD(F0), 40, F0.f);
  const awayG: GF = (g) => { const F = frameOf(g, 'chest'); return appAt(awayPt(F), awayD(F), gA, F.f); };
  hands[s].add(t + 350, 'away', awayG);
  if (tool === 'lipstick') {
    const a = t + 250;
    T.hp.to(a, a + 150, 3).to(a + 150, a + 300, -3).to(a + 300, a + 450, 3).to(a + 450, a + 620, -2);
    ev.phases.press = span(a, a + 620);
    ev.rocks = [Math.round(a + 150), Math.round(a + 450)];
    t = a + 650;
  } else t += 400;
  hands[s].add(t, 'away', awayG);
  // ---- both sides checked in the mirror: the head turned each way (the mirror turned a little with it) ----
  const c0 = t, d1 = rr([340, 420]), d2 = rr([340, 420]);
  const yA = rr([28, 34]);
  T.hy.to(c0, c0 + 300, yA).to(c0 + 300 + d1, c0 + 600 + d1, -yA).to(c0 + 600 + d1 + d2, c0 + 850 + d1 + d2, 0);
  ev.focus.push(span(c0 + 300, c0 + 300 + d1), span(c0 + 600 + d1, c0 + 600 + d1 + d2));
  hands[fs].add(c0 + 300, 'mirA', mirUpG(0.012, 0.006)).add(c0 + 300 + d1, 'mirA', mirUpG(0.012, 0.006));
  hands[fs].add(c0 + 600 + d1, 'mirB', mirUpG(-0.012, 0.006)).add(c0 + 600 + d1 + d2, 'mirB', mirUpG(-0.012, 0.006));
  t = c0 + 850 + d1 + d2;
  hands[fs].add(t, 'mirror', mirUp);
  hands[s].add(t, 'away', awayG);
  ev.phases.check = span(c0, t);
  T.hr.to(t - 200, t + 200, 0); T.hp.to(t - 200, t + 200, 0);
  // ---- capped and set down: the applicator back into its holder, the mirror laid down; the hands to rest ----
  T.lean.to(t, t + 650, M.lean); T.dip.to(t, t + 650, 0.03); T.shz.to(t, t + 650, -0.025); T.hp.to(t + 100, t + 600, 10);
  look(t + 100, V(0, tb.h, tb.z));
  T.lw.to(t + 100, t + 500, 0.85);
  hands[s].add(t + 300, 'mid', midG, false).add(t + 650, 'out2', outG).add(t + 900, 'in2', inG);
  const capT = t + 900;
  hands[s].add(capT + 150, 'in2', inG).add(capT + 450, 'pre', preG);
  hands[fs].add(t + 450, 'mirLift', mirLift, false).add(t + 850, 'mirPre', mirPre, false).add(t + 1050, 'mirLie2', mirLie);
  const downT = t + 1050;
  hands[fs].add(downT + 120, 'mirLie2', mirLie).add(downT + 400, 'mirPre', mirPre);
  ev.phases.cap = span(t, capT + 150);
  ev.phases.down = span(t, downT + 120);
  const tR = Math.max(capT + 450, downT + 400);
  hands[s].add(tR + 550, 'rest', restG(s));
  hands[fs].add(tR + 600, 'rest', restG(fs));
  T.lean.to(tR - 150, tR + 500, 0); T.dip.to(tR - 150, tR + 500, 0.012); T.shz.to(tR - 150, tR + 500, 0); T.hp.to(tR - 150, tR + 450, 0);
  look(tR, AUD);
  T.lw.to(tR, tR + 400, 0.6);
  const total = tR + 900;
  ev.phases.rest = span(tR, total);
  // (the applicator's keys keep their grips' swivels; the mirror hand's are picked per key)
  gripKeys(X, hands, [fs]);
  // ---- the records: the vanity (static), the mirror (the free hand from its grab to its set-down), the applicator ----
  held.push({ object: 'vanity', kind: 'mlb', side: fs, t0: 0, t1: -1, path: [[0, ...P3(V(0, tb.h, tb.z)), ...P3(V(0, tb.h + 1, tb.z)), ...P3(V(0, tb.h, tb.z + 1)), ...P3(holder), ...P3(pot), ...P3(V(tool === 'brush' ? 1 : 0, TL.holderH, tool === 'lipstick' ? 1 : tool === 'mascara' ? 2 : 3))]] });
  const mpath: number[][] = [], apath: number[][] = [];
  const mLie = [...P3(mSpot), ...P3(mSpot.clone().add(V(0, 1, 0))), ...P3(mSpot.clone().add(V(0, 0, 1)))];
  const aIn = [...P3(tipIn.clone().addScaledVector(dIn, -(TL.out + TL.back))), ...P3(tipIn)];
  mpath.push([0, ...mLie]);
  apath.push([0, ...aIn]);
  const due = (path: number[][], tt: number) => tt - path[path.length - 1][0] >= FRAME_MS - 1;
  let mDone = false, aDone = false;
  const post = (tt: number, g: FkResult) => {
    const Fh = handFrame(g, fs);
    const mc = handPoint(g, fs, MIRROR_C);
    mirNow = mc.clone();
    // (the mirror lies on the table until its grab and again from its set-down; the applicator stands in its holder likewise)
    if (tt >= grabM && tt <= downT && due(mpath, tt)) {
      if (mpath.length === 1) mpath.push([Math.round(grabM - 1), ...mLie]);
      mpath.push([Math.round(tt), ...P3(mc), ...P3(mc.clone().sub(Fh.fingers)), ...P3(mc.clone().add(Fh.thumb))]);
    }
    if (tt > downT && !mDone) { mpath.push([Math.round(downT + 1), ...mLie]); mDone = true; }
    if (tt >= grabA && tt <= capT && due(apath, tt)) {
      if (apath.length === 1) apath.push([Math.round(grabA - 1), ...aIn]);
      apath.push([Math.round(tt), ...P3(handPoint(g, s, BACK)), ...P3(handPoint(g, s, TIP))]);
    }
    if (tt > capT && !aDone) { apath.push([Math.round(capT + 1), ...aIn]); aDone = true; }
  };
  held.push({ object: 'handmirror', kind: 'mlb', side: fs, t0: 0, t1: -1, path: mpath });
  held.push({ object: tool === 'brush' ? 'makeupbrush' : tool, kind: 'mlb', side: s, t0: 0, t1: -1, path: apath });
  return progOf(T, hands, total, fs, ev, { lookW: lookOf(lk), post });
}

// ======================================================================================================
// ---------- shiver ----------
/**
 * Shivering (m, deg, ms, Hz): the hunch (the shoulders' lift, the trunk's curl, the head down, the knees), the hug (where
 * on the other upper arm the palm rests, 0 = the shoulder, 1 = the elbow; its range while rubbing; the rub's rate), the
 * tremor (two rates; the trunk's roll / lean, the head's pitch, the shoulders' lift), the stamps, the blow into the hands.
 */
export const SHIVER = {
  hunch: { sh: 0.038, lean: 9, hp: 12, dip: 0.025 },
  hug: { u: 0.42, rub: [0.3, 0.6] as const, hz: [2.2, 2.6] as const, off: 0.062 },
  tremor: { hz: [9.6, 11.8] as [number, number], roll: 0.7, lean: 0.55, head: 1.4, sh: 0.004, twist: 0.5 },
  stamps: { n: 4, ms: 300, gap: 40, lift: 0.055 },
  blow: { n: 2, ms: 520, rub: 1000, rubHz: 3.6 },
};

/** The self-hug: where each upper arm lies (its elbow in the chest frame, the rest body) with each hand on the other upper arm. */
function hugPose(X: Ctx2): Record<Side, Vector3> {
  const F = frameOf(X.g0, 'chest');
  const el: Record<Side, Vector3> = { l: local(F, X.g0.pos.l_elbow), r: local(F, X.g0.pos.r_elbow) };
  for (let it = 0; it < 6; it++) {
    for (const sd of ['l', 'r'] as const) {
      const goal = hugGoalOn(X.g0, sd, SHIVER.hug.u, el);
      const r = solveGoal(X.rest, X.root0, goal);
      const g = fkFull({ ...X.rest, ...r.arm } as JointPose, X.root0);
      el[sd] = local(F, g.pos[`${sd}_elbow`]);
    }
  }
  return el;
}
/** The hand `sd` on the other upper arm at u (its line from the shoulder to the elbow kept in the chest frame): the palm on its front-outer side, the fingers round its outside toward the back. */
function hugGoalOn(g: FkResult, sd: Side, u: number, el: Record<Side, Vector3>): Goal {
  const o = other(sd), ko = k_(o);
  const F = frameOf(g, 'chest');
  const sh = g.pos[`${o}_shoulder`].clone();
  const e = at(F, el[o].x, el[o].y, el[o].z);
  const a = e.clone().sub(sh).normalize();
  const p = sh.clone().lerp(e, u);
  const n = ortho(F.r.clone().multiplyScalar(ko * 0.72).addScaledVector(F.f, 0.7), a);
  const fingers = ortho(F.r.clone().multiplyScalar(ko * 0.62).addScaledVector(F.f, -0.72).addScaledVector(a, 0.15), n);
  return fnGoal(sd, p.addScaledVector(n, SHIVER.hug.off), PALM_PT, fingers, n.clone().negate(), sd === 'l' ? 30 : 30);
}

export function shiverProg(X: Ctx2, spec: MlbSpec): Prog {
  const { rr, R, C } = X;
  const S = SHIVER;
  const ev = evOf();
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const T = tracksOf(0.3);
  const shT = new Track(0), env0 = new Track(0), bob = new Track(0);
  const steps: FStep[] = [];
  const el = hugPose(X);
  const s = spec.side, fs = other(s);
  const restG = (sd: Side): GF => (g) => asIs(g, sd);
  for (const sd of ['l', 'r'] as const) hands[sd].add(0, 'rest', restG(sd)).add(250, 'rest', restG(sd));
  /** The rub: each hand's place along the other upper arm over time (the hands in opposition). */
  const rubs: { a: number; b: number; hz: number; ph: number }[] = [];
  const uAt = (sd: Side, tt: number) => {
    for (const w of rubs) if (tt >= w.a && tt <= w.b) {
      const env = ss((tt - w.a) / 250) * ss((w.b - tt) / 250);
      const m = (S.hug.rub[0] + S.hug.rub[1]) / 2, A = (S.hug.rub[1] - S.hug.rub[0]) / 2;
      const c = Math.sin(2 * Math.PI * w.hz * (tt - w.a) / 1000 + w.ph + (sd === s ? 0 : Math.PI));
      return lerp(S.hug.u, m + A * c, env);
    }
    return S.hug.u;
  };
  const hugG = (sd: Side): GF => (g, tt) => hugGoalOn(g, sd, uAt(sd, tt), el);
  let t = 250;
  // ---- the hunch and the hug ----
  shT.to(t, t + 600, S.hunch.sh); T.lean.to(t, t + 650, S.hunch.lean); T.hp.to(t, t + 600, S.hunch.hp); T.dip.to(t, t + 650, S.hunch.dip);
  env0.to(t + 150, t + 900, 1);
  T.lw.to(t, t + 500, 0.25);
  hands[s].add(t + 720, 'hug', hugG(s));
  hands[fs].add(t + 800, 'hug', hugG(fs));
  ev.phases.hug = span(t, t + 800);
  t += 850;
  // ---- rubbing the arms (the knees bouncing) ----
  const rub = (dur: number) => {
    const hz = rr(S.hug.hz);
    rubs.push({ a: t, b: t + dur, hz, ph: R() * Math.PI });
    ev.swirls.push(span(t, t + dur));
    for (let q = 0; q < Math.floor(dur / 1000 * hz * 2); q++) ev.counts.push(Math.round(t + (q + 0.5) * 500 / hz));
    const nb = Math.floor(dur / 470);
    for (let q = 0; q < nb; q++) { const a = t + q * 470; bob.to(a, a + 235, 0.012).to(a + 235, a + 470, 0); }
    hands[s].add(t + dur, 'hug', hugG(s));
    hands[fs].add(t + dur, 'hug', hugG(fs));
    t += dur;
  };
  rub(rr([1700, 2100]));
  ev.phases.rub = span(t - (rubs[0].b - rubs[0].a), t);
  // ---- stamping the feet (the hug held) ----
  const st0 = t + 100;
  let u = st0;
  const firstFoot: Side = R() < 0.5 ? 'l' : 'r';
  ev.pats = [];
  for (let q = 0; q < S.stamps.n; q++) {
    const sd: Side = q % 2 ? other(firstFoot) : firstFoot;
    steps.push({ s: sd, t0: u, t1: u + S.stamps.ms, to: footSpot(C, sd, { x: 0, z: 0, yaw: 0 }), arc: S.stamps.lift });
    T.shx.to(u - 60, u + 100, -k_(sd) * 0.022);
    ev.pats.push(Math.round(u + S.stamps.ms));
    u += S.stamps.ms + S.stamps.gap;
  }
  T.shx.to(u - 100, u + 150, 0);
  ev.dyn.push(span(st0 - 60, u + 150));
  ev.phases.stamps = span(st0, u);
  hands[s].add(u + 100, 'hug', hugG(s));
  hands[fs].add(u + 100, 'hug', hugG(fs));
  t = u + 100;
  // ---- the hands to the mouth: cupped, blown into twice, rubbed together ----
  const cupG = (sd: Side, out = 0): GF => (g) => {
    const Hf = frameOf(g, 'head'), ks = k_(sd);
    const p = at(Hf, ks * 0.026, MOUTH[1] - 0.03, MOUTH[2] + 0.06 + out);
    return fnGoal(sd, p, PALM_PT, dir(Hf, ks * 0.25, 0.85, 0.35), dir(Hf, -ks * 0.85, -0.1, -0.45), 20);
  };
  const rubHands = { a: 0, b: 0 };
  const palmsG = (sd: Side): GF => (g, tt) => {
    const F = frameOf(g, 'chest'), ks = k_(sd);
    const ph = tt >= rubHands.a && tt <= rubHands.b ? Math.sin(2 * Math.PI * S.blow.rubHz * (tt - rubHands.a) / 1000) * ss((tt - rubHands.a) / 200) * ss((rubHands.b - tt) / 200) : 0;
    const slide = 0.028 * ph * (sd === 'l' ? 1 : -1);
    const p = at(F, ks * 0.018, 0.1 + slide * 0.5, 0.27 + slide);
    return fnGoal(sd, p, PALM_PT, dir(F, ks * 0.05, 0.6, 0.8), dir(F, -ks, 0, 0), 25);
  };
  const b0 = t;
  shT.to(b0, b0 + 500, S.hunch.sh * 0.75);
  hands[s].add(b0 + 650, 'cup', cupG(s));
  hands[fs].add(b0 + 700, 'cup', cupG(fs));
  T.hp.to(b0, b0 + 600, S.hunch.hp + 6); T.lean.to(b0, b0 + 600, S.hunch.lean + 2);
  let bt = b0 + 750;
  for (let q = 0; q < S.blow.n; q++) {
    // a blow: the shoulders rise with the breath in, the head pushes down into the hands as it blows
    shT.to(bt, bt + 220, S.hunch.sh * 1.05).to(bt + 220, bt + S.blow.ms, S.hunch.sh * 0.7);
    T.hp.to(bt + 200, bt + 330, S.hunch.hp + 9).to(bt + 330, bt + S.blow.ms, S.hunch.hp + 6);
    ev.focus.push(span(bt + 220, bt + S.blow.ms));
    bt += S.blow.ms + 60;
  }
  hands[s].add(bt, 'cup', cupG(s));
  hands[fs].add(bt, 'cup', cupG(fs));
  ev.phases.blow = span(b0, bt);
  hands[s].add(bt + 380, 'palms', palmsG(s));
  hands[fs].add(bt + 380, 'palms', palmsG(fs));
  rubHands.a = bt + 420; rubHands.b = bt + 420 + S.blow.rub;
  T.hp.to(bt, bt + 380, S.hunch.hp); T.lean.to(bt, bt + 380, S.hunch.lean);
  hands[s].add(rubHands.b + 60, 'palms', palmsG(s));
  hands[fs].add(rubHands.b + 60, 'palms', palmsG(fs));
  ev.phases.rubHands = span(rubHands.a, rubHands.b);
  t = rubHands.b + 60;
  shT.to(t, t + 400, S.hunch.sh);
  // ---- back to the hug, rubbing the arms again ----
  hands[s].add(t + 520, 'hug', hugG(s));
  hands[fs].add(t + 600, 'hug', hugG(fs));
  t += 650;
  const r2 = rr([1100, 1400]);
  const ra = t;
  rub(r2);
  ev.phases.rub2 = span(ra, t);
  // the end: the hug held, still shivering
  hands[s].add(t + 500, 'hug', hugG(s));
  hands[fs].add(t + 500, 'hug', hugG(fs));
  const total = t + 600;
  ev.phases.tremor = span(400, total);
  tuneKeys(X, hands, s);
  // ---- the tremor on top of the tracks ----
  const TR = S.tremor;
  const w1 = tremor(TR.hz, R() * 6), w2 = tremor([TR.hz[0] + 0.7, TR.hz[1] - 0.4], R() * 6), w3 = tremor([TR.hz[1], TR.hz[0] + 1.6], R() * 6), w4 = tremor(TR.hz, R() * 6);
  const en = (tt: number) => env0.at(tt) * (0.85 + 0.15 * Math.sin(2 * Math.PI * 0.45 * tt / 1000));
  ev.hoop = { hz: Math.round(((TR.hz[0] * 0.62 + TR.hz[1] * 0.38)) * 10) / 10, revs: 0 };
  const prog = progOf(T, hands, total, s, ev, {
    lean: (tt) => T.lean.at(tt) + TR.lean * en(tt) * w2(tt),
    roll: (tt) => T.roll.at(tt) + TR.roll * en(tt) * w1(tt),
    twist: (tt) => T.twist.at(tt) + TR.twist * en(tt) * w4(tt),
    hp: (tt) => T.hp.at(tt) + TR.head * en(tt) * w3(tt),
    dip: (tt) => T.dip.at(tt) + bob.at(tt),
    shoulders: (tt) => { const v = shT.at(tt), e = en(tt) * TR.sh; return [Math.max(0, v + e * w1(tt + 37)), Math.max(0, v + e * w1(tt + 11))]; },
  });
  prog.steps = steps;
  return prog;
}

// ======================================================================================================
// ---------- kiss ----------
/**
 * Blowing a kiss (m, deg, ms): the fingertips on the lips (off the mouth's surface), the hold, the "mwah" (the head's
 * push), the release (the palm's reach out from the shoulder toward the target, its rise, out to the hand's side), its
 * hold; the second kiss's target off to the side; the air kiss's lean (the trunk, the pelvis forward, the head's turn).
 */
export const KISS = {
  lips: { off: 0.021, hold: [380, 480] as const, push: 4 },
  release: { reach: 0.44, up: 0.16, side: 0.11, ms: [400, 460] as const, hold: [700, 850] as const, lean: 6 },
  side: { az: [28, 36] as const },
  air: { lean: 7, roll: 8, yaw: 28, fwd: 0.035, shift: 0.05, hold: [380, 460] as const, hands: { fwd: 0.4, apart: 0.19, y: -0.02 } },
};

export function kissProg(X: Ctx2, spec: MlbSpec): Prog {
  const { rr, R } = X;
  const K = KISS;
  const variant: KissVariant = (spec.variant as KissVariant) ?? 'blow';
  const s = spec.side, fs = other(s);
  const ev = evOf();
  ev.variant = variant;
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const T = tracksOf(0.6);
  const lk: { t: number; p: Vector3 | (() => Vector3) }[] = [];
  const look = (t0: number, p: Vector3) => lk.push({ t: t0, p });
  const restG = (sd: Side): GF => (g) => asIs(g, sd);
  for (const sd of ['l', 'r'] as const) hands[sd].add(0, 'rest', restG(sd)).add(250, 'rest', restG(sd));
  look(0, AUD);
  T.lw.to(0, 300, 0.85);
  /** The fingertips on the lips (two hands: each a little to its side), the fingers up, the pads toward the mouth. */
  const lipsG = (sd: Side, two: boolean, away = 0): GF => (g) => {
    const Hf = frameOf(g, 'head'), ks = k_(sd);
    const x = two ? ks * 0.013 : 0;
    const f = faceSurface(x, MOUTH[1] + 0.004 - away * 0.8, K.lips.off + away);
    return fnGoal(sd, at(Hf, f.p.x + ks * away * 0.4, f.p.y, f.p.z), TIPS_PT, dir(Hf, -ks * (two ? 0.05 : 0.22), 1, 0.12), dir(Hf, -f.n.x, -f.n.y, -f.n.z), 20);
  };
  /** Off the lips toward the target (the fingers still up): the sweep's way point. */
  const viaG = (sd: Side, tgt: Vector3, two: boolean): GF => (g) => {
    const F = frameOf(g, 'chest'), ks = k_(sd);
    const sh = g.pos[`${sd}_shoulder`];
    const d = ortho(tgt.clone().sub(sh), V(0, 1, 0));
    const p = sh.clone().addScaledVector(d, K.release.reach * 0.55).add(V(0, K.release.up * 0.55, 0)).addScaledVector(F.r, ks * (two ? 0.02 : -0.04));
    return fnGoal(sd, p, PALM_PT, V(0, 1, 0).addScaledVector(d, 0.6), d.clone().negate().addScaledVector(V(0, 1, 0), 0.3), 20);
  };
  /** The release: the hand out toward the target and up, the palm open and up, the fingers toward the target. */
  const openG = (sd: Side, tgt: Vector3, two: boolean): GF => (g) => {
    const F = frameOf(g, 'chest'), ks = k_(sd);
    const sh = g.pos[`${sd}_shoulder`];
    const d = ortho(tgt.clone().sub(sh), V(0, 1, 0));
    const p = sh.clone().addScaledVector(d, K.release.reach).add(V(0, K.release.up, 0)).addScaledVector(F.r, ks * (two ? 0.13 : K.release.side));
    const fingers = d.clone().multiplyScalar(0.9).add(V(0, 0.35, 0)).addScaledVector(F.r, ks * (two ? 0.3 : 0.12));
    return fnGoal(sd, p, PALM_PT, fingers, V(0, 1, 0).addScaledVector(d, 0.35), 20);
  };
  /** On the way up from the side: out to the side in front of the chest (the hand never cuts through the trunk). */
  const upG = (sd: Side): GF => (g) => { const F = frameOf(g, 'chest'), ks = k_(sd); return fnGoal(sd, at(F, ks * 0.24, -0.1, 0.3), PALM_PT, dir(F, 0, 1, 0.3), dir(F, -ks, 0, -0.2), 20); };
  let t = 300;
  const kissAt = (who: Side[], tgt: Vector3, lean: number): void => {
    const two = who.length > 1;
    // to the lips
    for (const sd of who) hands[sd].add(t + 300, `up${sd}${t}`, upG(sd), false).add(t + 620, `lips${sd}${t}`, lipsG(sd, two));
    T.hp.to(t + 100, t + 550, 4); T.hy.to(t, t + 500, 0);
    const tl = t + 620, hold = rr(K.lips.hold);
    // the "mwah": the head pushes forward into the fingers and back
    T.hp.to(tl + 60, tl + 200, 4 + K.lips.push).to(tl + 200, tl + hold, 2);
    T.lean.to(tl, tl + 200, 1.5);
    for (const sd of who) { const L = hands[sd].k.find((q) => q.name === `lips${sd}${t}`)!.fn; hands[sd].add(tl + hold, `lips${sd}${t}`, L); }
    ev.focus.push(span(tl, tl + hold));
    const r0 = tl + hold, rm = rr(K.release.ms);
    // the release: away from the lips and out, the palm opening up toward the target; the trunk leans in, the eyes on it
    for (const sd of who) {
      hands[sd].add(r0 + rm * 0.45, `via${sd}${t}`, viaG(sd, tgt, two), false);
      hands[sd].add(r0 + rm, `open${sd}${t}`, openG(sd, tgt, two));
    }
    look(r0, tgt);
    T.lean.to(r0 + 50, r0 + rm, lean); T.hp.to(r0, r0 + rm, -3);
    ev.counts.push(Math.round(r0));
    const h1 = rr(K.release.hold);
    for (const sd of who) { const O = hands[sd].k.find((q) => q.name === `open${sd}${t}`)!.fn; hands[sd].add(r0 + rm + h1, `open${sd}${t}`, O); }
    // a pleased tilt of the head in the hold (no eyelids: the tilt and a nod stand for the wink)
    const kk = k_(who[0]);
    T.hr.to(r0 + rm, r0 + rm + 250, -kk * 7).to(r0 + rm + h1 - 100, r0 + rm + h1 + 200, 0);
    T.hp.to(r0 + rm + 150, r0 + rm + 300, 2).to(r0 + rm + 300, r0 + rm + 500, -2);
    ev.pulls.push(span(r0, r0 + rm + h1));
    t = r0 + rm + h1;
  };
  if (variant === 'air') {
    // the hands out in front as on a friend's shoulders; a lean in to each side with the head turned and a "mwah"
    const A = K.air;
    const handsG = (sd: Side): GF => (g) => { const F = frameOf(g, 'chest'), ks = k_(sd); return fnGoal(sd, at(F, ks * A.hands.apart, A.hands.y, A.hands.fwd), PALM_PT, dir(F, ks * 0.1, 0.1, 1), dir(F, -ks * 0.45, -0.7, 0.2), 20); };
    hands.l.add(t + 600, 'friend', handsG('l')); hands.r.add(t + 650, 'friend', handsG('r'));
    ev.phases.reach = span(t, t + 650);
    t += 700;
    const n = R() < 0.5 ? 3 : 2;
    let side = s === 'r' ? -1 : 1;
    for (let q = 0; q < n; q++) {
      const a = t, hold = rr(A.hold);
      T.lean.to(a, a + 380, A.lean); T.shz.to(a, a + 380, A.fwd); T.shx.to(a, a + 380, side * A.shift); T.roll.to(a, a + 380, -side * A.roll * 1);
      T.hy.to(a, a + 380, side * A.yaw); T.hr.to(a, a + 380, -side * A.roll);
      // "mwah": the head pushes in and back
      T.hp.to(a + 380, a + 480, 6).to(a + 480, a + 380 + hold, 1);
      ev.focus.push(span(a + 380, a + 380 + hold));
      ev.counts.push(Math.round(a + 430));
      t = a + 380 + hold;
      T.hy.to(t, t + 300, 0); T.hr.to(t, t + 300, 0); T.roll.to(t, t + 300, 0); T.lean.to(t, t + 300, 2); T.shz.to(t, t + 300, 0.01); T.shx.to(t, t + 300, 0);
      t += 320;
      side = -side;
    }
    hands.l.add(t, 'friend', handsG('l')); hands.r.add(t, 'friend', handsG('r'));
    ev.phases.kisses = span(ev.phases.reach[1], t);
    // back, a smile tilt, the hands down
    T.lean.to(t, t + 400, 0); T.shz.to(t, t + 400, 0);
    T.hr.to(t + 200, t + 500, -k_(s) * 6).to(t + 1100, t + 1400, 0);
    hands.l.add(t + 650, 'rest', restG('l')); hands.r.add(t + 700, 'rest', restG('r'));
    ev.phases.back = span(t, t + 1400);
    t += 1500;
  } else {
    const first: Side[] = variant === 'two' ? ['l', 'r'] : [s];
    kissAt(first, AUD.clone(), K.release.lean);
    ev.phases.kiss1 = span(300, t);
    // the hand(s) back down (unless kissing again), then a second kiss: the other hand to a target off to its side, or a two-handed one
    const second: Side[] = variant === 'two' ? [s] : R() < 0.55 ? [fs] : ['l', 'r'];
    for (const sd of first) if (!second.includes(sd)) hands[sd].add(t + 600, 'rest', restG(sd));
    look(t + 200, AUD.clone());
    T.lean.to(t, t + 500, 0); T.hp.to(t, t + 500, 0);
    const az = rr(K.side.az) * (second.length > 1 ? 0 : k_(second[0]));
    const tgt2 = V(Math.sin(az * DEG) * 3.5, 1.55, Math.cos(az * DEG) * 3.5);
    if (second.length === 1) T.twist.to(t + 700, t + 1300, az * 0.25);
    const k0 = t;
    t += 250;
    kissAt(second, tgt2, K.release.lean * 0.8);
    ev.phases.kiss2 = span(k0, t);
    for (const sd of second) hands[sd].add(t + 600, 'rest', restG(sd));
    look(t + 200, AUD.clone());
    T.lean.to(t, t + 500, 0); T.hp.to(t, t + 500, 0); T.twist.to(t, t + 600, 0);
    t += 800;
  }
  const total = t;
  gripKeys(X, hands);
  return progOf(T, hands, total, s, ev, { lookW: lookOf(lk) });
}
