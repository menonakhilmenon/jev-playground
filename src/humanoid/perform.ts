// Writing on a whiteboard, conducting an orchestra and a magic trick (docs/perform.md): "write on a whiteboard" (and
// "draw on a whiteboard", "write on the chalkboard", "teach at the blackboard"), "conduct an orchestra" (and "conduct
// a symphony", "be a conductor") and "do a magic trick" (and "perform a card trick", "pull a rabbit out of a hat",
// "make a coin disappear") are staged for the whole clip by mlb.ts's frame loop (mlbOf asks performHits; the kinds
// whiteboard / conduct / magic): each a Prog solved per frame on door.ts's standing body model, the hands through
// table.ts's goal solve, the held props recorded per frame off the final pose (Prog.post).
//
// Why (audit 1224 batch 9, out/perform/before seeds 7901-7906): the whiteboard prompt held one arm straight out at
// shoulder height or reached across the chest, with no board, no marker and no strokes; the conductor spread the arms
// and pointed in held poses with no beat pattern and no baton; the magic trick was a "ta-da" with the arms spread and
// no trick in the hands.
//
//   - whiteboard (whiteboardProg): a board on a stand (props: 'whiteboard', its ink trail recorded with it), a marker
//     in the right hand (props: 'marker' with its cap). The cap is pulled off by the left hand, a 3-step turn to the
//     board (125 deg to the left, so the board faces the sheets' cameras), cursive words written with the marker's tip
//     on the board's plane (lifted 3 cm between words), a glance back over the shoulder, a sidestep along the board,
//     a third word and an underline, the turn back and the cap pushed back on, the left hand presenting.
//   - conduct (conductProg): a baton in the right hand (props: 'baton'), a music stand (props: 'musicstand'); an
//     upbeat, then three bars of 4/4 at 116-120 BPM (down-left-right-up, each ictus a sharp turn with a rebound), the
//     left hand mirroring, hushing palm down (the pattern small), rising palm up through a crescendo (the pattern
//     growing), cueing a section (bar 1), a fermata with both hands up, a looped cut-off, the arms down and a bow.
//   - magic (magicProg): by the words a card trick (the default: a deck in the left hand, 'cards'), a rabbit from a
//     hat (a side table with a top hat, 'magictable'; a wand, 'wand'; the rabbit, 'rabbit') or a vanishing coin
//     ('coin'). Card: the deck fanned by the right hand, presented, a card picked and shown (the head turned away),
//     returned, the deck squared, a wave over it, the top card turned up high (ta-da), a bow. Rabbit: the empty hat
//     shown, the wand circled and tapped on the brim three times, the left hand into the hat, the rabbit lifted out by
//     the ears, ta-da, a bow. Coin: the coin shown between the fingertips front and back, a fake transfer to the left
//     hand (kept in the right palm), the left fist shaken and opened empty, the coin produced from behind the right
//     ear, ta-da, a bow.
// This module imports mlb.ts's machinery (HandKeys, Track, the goals): mlb.ts imports this one, so nothing of mlb.ts
// is touched at the top level here (only inside functions). No mocap; ordinary timings. Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import { DEG, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { footSpot } from './door.js';
import { solveGoal, type Goal } from './table.js';
import { PALM_PT, TIPS_PT, handFrame, handPoint, type HandPt } from './groom.js';
import { HandKeys, Track, asIs, fnGoal, frameOf, type Ctx2, type FStep, type Fr, type GF, type MlbEvents, type MlbHeldRec, type MlbSpec, type Prog } from './mlb.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the beats' picks; env HUMANOID_WHITEBOARD=0 / HUMANOID_CONDUCT=0 / HUMANOID_MAGIC=0). */
export const WHITEBOARD_STAGING = { on: env?.HUMANOID_WHITEBOARD !== '0' };
export const CONDUCT_STAGING = { on: env?.HUMANOID_CONDUCT !== '0' };
export const MAGIC_STAGING = { on: env?.HUMANOID_MAGIC !== '0' };

export type PerformKind = 'whiteboard' | 'conduct' | 'magic';
export type MagicTrick = 'card' | 'rabbit' | 'coin';
/** The held props' records (props.ts / performprops.ts draw them). */
export type PerformObject = 'whiteboard' | 'marker' | 'baton' | 'musicstand' | 'cards' | 'magictable' | 'wand' | 'rabbit' | 'coin';

// ---------- words ----------
const BOARD = String.raw`(?:white|black|chalk|dry[- ]?erase|marker)[- ]?boards?`;
const DET = String.raw`(?:the\s+|a\s+|an\s+|your\s+|his\s+|her\s+|their\s+|my\s+|our\s+|some\s+)?`;
const WB_VERB = String.raw`(?:writ(?:e|es|ing|ten)|wrote|draw(?:s|ing|n)?|drew|sketch\w*|scribbl\w*|doodl\w*|teach\w*|taught|lectur\w*|explain\w*|present\w*|solv\w*|work\w*|jot\w*|chalk\w*|stand(?:s|ing)?|plan\w*|brainstorm\w*|diagram\w*|illustrat\w*|show\w*|demonstrat\w*|outlin\w*|list\w*|copy\w*|go(?:es)?|went|walk\w*|step\w*|do(?:es|ing)?|did|use[sd]?|using|math|maths|equations?|formulas?|sums?|notes?|words?|letters?)`;
/** A board named with writing / teaching at it: "write on a whiteboard", "teach at the blackboard", "write on the board". */
const WB_W = new RegExp([
  String.raw`\b${WB_VERB}\b(?:\s+[\w'-]+){0,6}?\s+(?:on|at|onto|across|to|in\s+front\s+of|by|near|up\s+on)\s+${DET}${BOARD}\b`,
  String.raw`\b(?:writ\w*|wrote|draw\w*|drew|scribbl\w*|chalk\w*|sketch\w*|teach\w*|taught|lectur\w*)\b(?:\s+[\w'-]+){0,6}?\s+(?:on|at|onto)\s+(?:the|a)\s+board\b`,
  String.raw`\b(?:teachers?|professors?|lecturers?|presenters?|instructors?|tutors?)\b(?:\s+[\w'-]+){0,4}?\s+(?:at|by|in\s+front\s+of|on)\s+${DET}${BOARD}\b`,
  String.raw`\b${BOARD}\s+(?:writing|drawing|lecture|lesson|teaching)\b`,
].join('|'));
/** Not writing on one: an interview question, an app, wiping / buying / hanging one, nails on a chalkboard, a virtual one. */
const NOT_WB = new RegExp([
  String.raw`\b${BOARD}\s+(?:interview\w*|questions?|problems?|apps?|software|tools?|sessions?|meetings?|challenges?|tests?|coding|code|markers?|erasers?|paint|walls?|sheets?|stickers?|videos?|animation\w*)\b`,
  String.raw`\b(?:wip\w*|clean\w*|eras\w*|wash\w*|scrub\w*|buy\w*|bought|hang\w*|hung|mount\w*|install\w*|mov\w*|carr\w*|wheel\w*|roll\w*|paint\w*)\s+(?:off\s+|down\s+)?${DET}(?:\w+\s+)?${BOARD}`,
  String.raw`\b(?:nails?|fingernails?)\s+(?:on|down|across)\s+${DET}${BOARD}`,
  String.raw`\b(?:online|virtual|digital|interactive|zoom)\s+${BOARD}`,
].join('|'));
const ENSEMBLE = String.raw`(?:orchestras?|symphon(?:y|ies|ic)|philharmonic|band|choir|chorus|ensemble|opera|concert|music|musicians|the\s+strings|an?\s+overture|beethoven\w*|mozart\w*)`;
/** Conducting: "conduct an orchestra", "conduct a symphony", "be a conductor", "wave a baton". */
const CONDUCT_W = new RegExp([
  String.raw`\bconduct(?:s|ing|ed)?\s+${DET}(?:[\w'-]+\s+){0,2}?${ENSEMBLE}\b`,
  String.raw`\b(?:orchestra|orchestral|symphony|band|choir|music|concert)\s+conductors?\b`,
  String.raw`\b(?:be|being|am|is|are|as|like|play\w*|act\w*|pretend\w*\s+to\s+be|become|an?|the)\s+(?:an?\s+|the\s+)?(?:[\w'-]+\s+)?(?:conductor|maestro)\b`,
  String.raw`\b(?:wav\w*|swing\w*|hold\w*|rais\w*|lift\w*|us(?:e|es|ing))\s+(?:an?\s+|the\s+|a\s+conductor'?s\s+)?baton\b`,
].join('|'));
/** Not conducting music: a train / bus / heat / lightning conductor, conducting electricity, an interview, research, a baton relay or twirl. */
const NOT_CONDUCT = new RegExp([
  String.raw`\b(?:train|bus|tram|rail\w*|streetcar|trolley|ticket|lightning|heat|electric\w*|thermal|semi|super|good|poor|bad)[- ]?conductors?\b`,
  String.raw`\bconductors?\s+(?:of|for)\s+(?:heat|electricity|current|the\s+train|the\s+bus)\b`,
  String.raw`\bconduct\w*\s+${DET}(?:\w+\s+)?(?:interviews?|research|survey|stud(?:y|ies)|experiments?|tests?|business|investigation|audit|meetings?|heat|electricity|current|oneself|yourself|himself|herself|themselves|search|census|review|trial|ceremony|negotiation\w*|transaction\w*|polls?)\b`,
  String.raw`\brelay\b|\bpass\w*\s+the\s+baton\b|\btwirl\w*|\bpolice\b|\bmajorette`,
].join('|'));
/** A magic trick: "do a magic trick", "perform a card trick", "pull a rabbit out of a hat", "make a coin disappear", "be a magician". */
const MAGIC_W = new RegExp([
  String.raw`\bmagic\s+tricks?\b`,
  String.raw`\b(?:card|coin|rabbit|disappearing|vanishing)\s+tricks?\b`,
  String.raw`\b(?:do|does|doing|did|perform\w*|show\w*|practi[cs]\w*|work\w*)\s+(?:some\s+|a\s+little\s+|a\s+bit\s+of\s+)?magic\b`,
  String.raw`\bmagicians?\b`,
  String.raw`\bsleight\s+of\s+hand\b`,
  String.raw`\bconjur(?:e|es|ing|ed|er|ers|or)\b(?!\s+up)`,
  String.raw`\bpull\w*\s+(?:a\s+|the\s+)?(?:white\s+)?rabbits?\s+(?:out\s+)?(?:of|from)\s+${DET}(?:top\s+|magic\s+)?hats?\b`,
  String.raw`\bmak\w*\s+(?:a\s+|the\s+)?coins?\s+(?:disappear|vanish|reappear)\w*`,
  String.raw`\bvanish\w*\s+(?:a\s+|the\s+)?coins?\b`,
  String.raw`\bpick\s+a\s+card\b`,
  String.raw`\babracadabra\b|\bhocus[- ]pocus\b`,
  String.raw`\bwav\w*\s+${DET}magic\s+wand\b`,
  String.raw`\b(?:pull\w*|produc\w*|find\w*|found)\s+(?:a\s+)?coins?\s+(?:from\s+)?behind\s+${DET}ears?\b`,
].join('|'));
/** Not a trick: the magic of / a magic carpet / number / word, a trick question / shot, a hat trick, black magic, skateboard or dog tricks, watching a show. */
const NOT_MAGIC = new RegExp([
  String.raw`\bmagic\s+(?:of|carpets?|mushrooms?|numbers?|words?|kingdom|johnson|the\s+gathering|school|eye|markers?|erasers?|bullets?|hour|moments?|touch|potions?|spells?|beans?|circle|square)\b`,
  String.raw`\btrick\s+(?:questions?|shots?|or\s+treat|knees?|plays?)\b|\bhat[- ]tricks?\b|\bblack\s+magic\b`,
  String.raw`\b(?:skate\w*|ski\w*|snowboard\w*|bike|bmx|dog|puppy|pet|kick\w*|yo-?yo|pen|frisbee|parkour|surf\w*)\s+tricks?\b`,
  String.raw`\b(?:watch\w*|see|sees|saw|seen|enjoy\w*|hire\w*)\s+(?:a\s+|the\s+)?(?:magic\s+show|magicians?)\b`,
].join('|'));
/** The trick a magic prompt names: a rabbit / a hat / a wand, a coin / an ear, else a card trick. */
export function trickOf(s: string): MagicTrick {
  if (/\brabbits?\b|\bbunn(?:y|ies)\b|\btop\s+hats?\b|\bmagic\s+hats?\b|\b(?:out\s+of|from)\s+(?:a|the|my|his|her|their)\s+hats?\b|\bwands?\b/.test(s)) return 'rabbit';
  if (/\bcoins?\b|\bquarters?\b|\bbehind\s+(?:the|your|his|her|my|their|someone'?s)\s+ears?\b/.test(s)) return 'coin';
  return 'card';
}
/** The perform kinds the words name ([kind, index of the words]: mlbOf sorts every staged kind by where it is named). */
export function performHits(s: string): [PerformKind, number][] {
  const out: [PerformKind, number][] = [];
  if (WHITEBOARD_STAGING.on && !NOT_WB.test(s)) { const i = s.search(WB_W); if (i >= 0) out.push(['whiteboard', i]); }
  if (CONDUCT_STAGING.on && !NOT_CONDUCT.test(s)) { const i = s.search(CONDUCT_W); if (i >= 0) out.push(['conduct', i]); }
  if (MAGIC_STAGING.on && !NOT_MAGIC.test(s)) { const i = s.search(MAGIC_W); if (i >= 0) out.push(['magic', i]); }
  return out;
}
/** The spec of a perform kind: the right hand works (the marker, the baton, the wand / the picking hand). */
export function performSpec(kind: PerformKind, s: string): MlbSpec {
  return kind === 'magic' ? { kind, side: 'r', trick: trickOf(s) } : { kind, side: 'r' };
}

// ---------- helpers ----------
type Side = 'l' | 'r';
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
const P3 = (p: Vector3) => [r5(p.x), r5(p.y), r5(p.z)];
const at = (F: Fr, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Fr, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
/** A hand-terms direction [n, f, z] (palm normal, fingers, thumb side) in the world on a posed hand. */
export const handDir = (g: FkResult, s: Side, d: readonly number[]) => { const F = handFrame(g, s); return V(0, 0, 0).addScaledVector(F.palm, d[0]).addScaledVector(F.fingers, d[1]).addScaledVector(F.thumb, d[2]).normalize(); };
const nrm = (a: readonly number[]) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
/** A goal whose hand-terms axis `u` lies along the world direction `d`, rolled `roll` deg about it (fingers near `hint`). */
export function axisGoal(s: Side, pt: Vector3, e: HandPt, u: readonly number[], d: Vector3, hint: Vector3, roll: number, sw: number): Goal {
  const D = d.clone().normalize();
  const F0 = ortho(hint, D);
  const T0 = new Vector3().crossVectors(F0, D).normalize();
  // a hand frame with its fingers F0 and thumb side T0 (palm from them), then turned so that its axis u lies along D
  const N0 = s === 'l' ? new Vector3().crossVectors(F0, T0).normalize() : new Vector3().crossVectors(T0, F0).normalize();
  const w0 = N0.clone().multiplyScalar(u[0]).addScaledVector(F0, u[1]).addScaledVector(T0, u[2]).normalize();
  const q = new Quaternion().setFromUnitVectors(w0, D).premultiply(new Quaternion().setFromAxisAngle(D, roll * DEG));
  return { side: s, pt, e, fingers: F0.clone().applyQuaternion(q).normalize(), palm: N0.clone().applyQuaternion(q).normalize(), sw };
}
/** The swivel (and roll) that best put the hand on a goal on the rest body in its heading frame: on target, the elbow down and out of the trunk. */
export function searchGrip(X: Ctx2, mk: (roll: number, sw: number) => Goal, rolls: number[], sws = [-100, -80, -60, -40, -20, 0, 20, 40, 60, 80]): { roll: number; sw: number } {
  const root = { x: 0, y: X.root0.y, z: 0, yaw: 0 };
  let best = { roll: 0, sw: 20, v: Infinity };
  for (const roll of rolls) for (const sw of sws) {
    const goal = mk(roll, sw);
    const r = solveGoal(X.rest, root, goal);
    const g = fkFull({ ...X.rest, ...r.arm } as JointPose, root);
    const s = goal.side, ks = s === 'l' ? 1 : -1;
    const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`], w = g.pos[`${s}_wrist`];
    const top = g.pos.chest.clone().lerp(g.pos.neck, 0.4), ab = top.clone().sub(g.pos.hips);
    const inT = (p: Vector3) => { const u = clamp01(p.clone().sub(g.pos.hips).dot(ab) / ab.lengthSq()); return Math.max(0, 0.17 - p.distanceTo(g.pos.hips.clone().addScaledVector(ab, u))); };
    const out = (e.x - sh.x) * ks;
    const v = r.err * 80 + Math.max(0, r.clash + 0.005) * 60 + (inT(e) + inT(w)) * 50 + Math.max(0, e.y - w.y + 0.05) * 2 + Math.max(0, e.y - (sh.y - 0.05)) * 8 + Math.max(0, -0.02 - out) * 10 + Math.abs(sw - 20) / 500 + Math.abs(roll) / 900;
    if (v < best.v) best = { roll, sw, v };
  }
  return { roll: best.roll, sw: best.sw };
}
/**
 * Each held key's elbow swivel picked on the rest body where it stands then (the run's frame): the hand on its point
 * with its fingers and palm as asked (the wrist's range is small: the swivel decides how much of the asked turn the
 * hand gets), the elbow out of the trunk. The second hand's keys are picked with the first hand on its goal (a goal on
 * the other hand's prop: the deck). A run of keys keeps its swivel where it can (a swing of it between two keys is a
 * flip of the elbow). Keys sharing a goal keep sharing it (a hold).
 */
export function tuneKeys(X: Ctx2, hands: Record<Side, HandKeys>, first: Side, body: (t: number) => { x: number; z: number; yaw: number } = () => ({ x: 0, z: 0, yaw: 0 })): void {
  const sws = [-120, -90, -60, -30, 0, 20, 40, 70, 100];
  for (const s of [first, first === 'l' ? 'r' : 'l'] as const) {
    const done = new Map<GF, GF>();
    let prev: number | undefined;
    for (const k of hands[s].k) {
      if (k.name === 'rest' || k.name === 'down') continue;
      const hit = done.get(k.fn);
      if (hit) { k.fn = hit; continue; }
      const fn0 = k.fn;
      const b = body(k.t);
      const root = { x: b.x, y: X.root0.y, z: b.z, yaw: b.yaw };
      let j = X.rest;
      let g = fkFull(j, root);
      if (s !== first) {
        const r1 = solveGoal(j, root, hands[first].at(k.t, g).goal);
        j = { ...X.rest, ...r1.arm } as JointPose;
        g = fkFull(j, root);
      }
      const goal = fn0(g, k.t);
      const fw = goal.fingers.clone().normalize(), pw = ortho(goal.palm, fw);
      let best = { sw: goal.sw, v: Infinity };
      for (const sw of sws) {
        const r = solveGoal(j, root, { ...goal, sw });
        const gg = fkFull({ ...j, ...r.arm } as JointPose, root);
        const F = handFrame(gg, s);
        const ang = F.fingers.angleTo(fw) + F.palm.angleTo(pw);
        const e = gg.pos[`${s}_elbow`], w = gg.pos[`${s}_wrist`];
        const top = gg.pos.chest.clone().lerp(gg.pos.neck, 0.4), ab = top.clone().sub(gg.pos.hips);
        const inT = (p: Vector3) => { const u = clamp01(p.clone().sub(gg.pos.hips).dot(ab) / ab.lengthSq()); return Math.max(0, 0.17 - p.distanceTo(gg.pos.hips.clone().addScaledVector(ab, u))); };
        const v = r.err * 80 + ang * 1.2 + Math.max(0, r.clash + 0.005) * 60 + (inT(e) + inT(w)) * 50 + Math.abs(sw - goal.sw) / 400 + (prev === undefined ? 0 : Math.abs(sw - prev) / 150);
        if (v < best.v) best = { sw, v };
      }
      const sw = best.sw;
      prev = sw;
      const fn: GF = (gq, t) => ({ ...fn0(gq, t), sw });
      done.set(fn0, fn);
      k.fn = fn;
    }
  }
}
/** A run-frame point / direction into the heading frame of a body at (x, z, yaw) (for the grip search on the rest body). */
export const toHeading = (p: Vector3, c: { x: number; z: number; yaw: number }, y0 = 0) => yawV(-c.yaw, V(p.x - c.x, 0, p.z - c.z)).setY(p.y - y0);
const evOf = (): MlbEvents => ({ counts: [], moves: [], swirls: [], air: [], turns: [], phases: {}, focus: [], scan: [], pulls: [], dyn: [] });
const span = (a: number, b: number): [number, number] => [Math.round(a), Math.round(b)];
/** Steps that turn / move the body on the spot: each foot to its spot under the body at (x, z, yaw), one after the other. */
function stepsTo(C: Ctx2['C'], out: FStep[], t0: number, seq: { s: Side; x: number; z: number; yaw: number }[], dur: number, gap: number, arc = 0.03): number {
  let t = t0;
  for (const q of seq) { out.push({ s: q.s, t0: t, t1: t + dur, to: footSpot(C, q.s, { x: q.x, z: q.z, yaw: q.yaw }), arc }); t += dur + gap; }
  return t - gap;
}

// ======================================================================================================
// ---------- the whiteboard ----------
/**
 * The whiteboard (m, deg, ms; the run's frame: the start pelvis at the origin, facing +Z): the turn to the board
 * (125 deg to the left: the board's face toward the sheets' front34 / side cameras), the pelvis's distance to its face,
 * the board's centre to the writer's right of the first stance (u0), its panel (width, height, the bottom edge's
 * height, thickness); the lines' baselines; a letter's advance and x-height; the pen's speed on the board; the lift
 * between words, the hover off the board; the sidestep; the steps; the marker (length, radius, the cap's length).
 */
export const WHITEBOARD = {
  yaw: 125, dist: 0.43, u0: 0.32, board: { w: 1.7, h: 0.92, bottom: 0.92, t: 0.025 },
  lines: [1.5, 1.36] as const, cell: 0.046, xh: 0.04, speed: [0.42, 0.45] as const, lift: 0.03, hover: 0.07,
  side: 0.4, stepMs: 380, gapMs: 40, glance: [600, 720] as const, endYaw: 10,
  marker: { len: 0.125, r: 0.0085, cap: 0.045 },
};
/** The marker in the hand (hand terms, props.ts TABLE_HAND.pen's grip): its tip, the axis from its back to the tip. */
export const MARKER_TIP: HandPt = [0.022, 0.13, 0.008];
export const MARKER_AXIS = nrm([0.027, 0.095, -0.052]);
/** The cap's pinch in the left hand (between the thumb and the index tips). */
const PINCH: HandPt = [0.012, 0.1, 0.022];
/** Cursive glyphs (x: the advance, the last point's x; y: 1 = the x-height): each enters and leaves at the baseline. */
const GLYPH: Record<string, [number, number][]> = {
  e: [[0, 0.15], [0.55, 0.5], [0.5, 0.85], [0.2, 0.7], [0.2, 0.25], [0.5, 0], [1, 0.15]],
  l: [[0, 0.15], [0.45, 1], [0.55, 1.55], [0.35, 1.6], [0.25, 1.2], [0.3, 0.2], [0.55, 0], [1, 0.15]],
  h: [[0, 0.15], [0.35, 1.1], [0.4, 1.6], [0.2, 1.5], [0.15, 0], [0.3, 0.6], [0.6, 0.9], [0.75, 0.6], [0.7, 0.1], [1, 0.15]],
  t: [[0, 0.15], [0.35, 0.8], [0.4, 1.35], [0.35, 0.2], [0.55, 0], [1, 0.15]],
  n: [[0, 0.15], [0.1, 0.85], [0.15, 0], [0.3, 0.65], [0.55, 0.9], [0.7, 0.6], [0.7, 0.1], [1, 0.15]],
  m: [[0, 0.15], [0.08, 0.85], [0.1, 0], [0.22, 0.65], [0.38, 0.9], [0.48, 0.6], [0.48, 0], [0.6, 0.65], [0.76, 0.9], [0.86, 0.6], [0.86, 0.1], [1.2, 0.15]],
  o: [[0, 0.15], [0.55, 0.85], [0.25, 0.75], [0.15, 0.3], [0.4, 0], [0.7, 0.3], [0.6, 0.85], [1, 0.75]],
  a: [[0, 0.15], [0.6, 0.75], [0.35, 0.9], [0.1, 0.5], [0.3, 0], [0.6, 0.4], [0.7, 0.9], [0.65, 0.1], [1, 0.15]],
  c: [[0, 0.15], [0.6, 0.8], [0.4, 0.9], [0.15, 0.55], [0.3, 0.05], [0.6, 0], [1, 0.15]],
  u: [[0, 0.15], [0.12, 0.9], [0.15, 0.2], [0.4, 0], [0.65, 0.4], [0.72, 0.9], [0.7, 0.1], [1, 0.15]],
};
/** Word triples (the first line's two words, the second line's word), one picked per seed. */
const WORDS: [string, string, string][] = [['the', 'cat', 'nut'], ['one', 'to', 'ten'], ['a', 'tea', 'hum'], ['an', 'ace', 'hut'], ['no', 'cat', 'tea'], ['to', 'the', 'cue']];
/** A word's cursive path (board units: u along the line from its start, v up from the baseline), smoothed. */
function wordPath(w: string, cell: number, xh: number): [number, number][] {
  const raw: [number, number][] = [];
  let x0 = 0;
  for (const ch of w) {
    const gl = GLYPH[ch] ?? GLYPH.e;
    for (let i = raw.length ? 1 : 0; i < gl.length; i++) raw.push([(x0 + gl[i][0]) * cell, gl[i][1] * xh]);
    x0 += gl[gl.length - 1][0];
  }
  // Catmull-Rom through the points, 8 per segment
  const out: [number, number][] = [];
  for (let i = 0; i < raw.length - 1; i++) {
    const p0 = raw[Math.max(0, i - 1)], p1 = raw[i], p2 = raw[i + 1], p3 = raw[Math.min(raw.length - 1, i + 2)];
    for (let k = 0; k < 8; k++) {
      const t = k / 8, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(raw[raw.length - 1]);
  return out;
}
/** The pen's plan on the board: samples [t, u, v, off] every 10 ms (off: the tip's distance off the board, 0 = writing). */
class PenPlan {
  s: [number, number, number, number][] = [];
  strokes: [number, number][] = [];
  constructor(t: number, u: number, v: number, off: number) { this.s.push([t, u, v, off]); }
  get last() { return this.s[this.s.length - 1]; }
  /** Moves (u, v, off) to the target over dur (smoothstep), with an extra lift `bump` mid-way. */
  move(dur: number, u: number, v: number, off: number, bump = 0): this {
    const [t0, u0, v0, o0] = this.last;
    const n = Math.max(1, Math.round(dur / 10));
    for (let k = 1; k <= n; k++) { const x = k / n, w = ss(x); this.s.push([t0 + x * dur, lerp(u0, u, w), lerp(v0, v, w), lerp(o0, off, w) + bump * Math.sin(Math.PI * x)]); }
    return this;
  }
  hold(dur: number): this { const [t0, u, v, o] = this.last; this.s.push([t0 + dur, u, v, o]); return this; }
  /** A stroke along a path (board units) at a speed (m/s), the tip on the board; eased in / out over its first / last 4 cm. */
  stroke(path: [number, number][], speed: number): this {
    const [t0] = this.last;
    const L: number[] = [0];
    for (let i = 1; i < path.length; i++) L.push(L[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    const tot = L[L.length - 1];
    // the time along the path: constant speed with a soft start and finish (a ramp of `ramp` m)
    const ramp = Math.min(0.04, tot / 4);
    const dur = (tot + ramp) / speed * 1000;
    const sAt = (tt: number) => {
      // distance covered at time tt (ms): a trapezoidal speed profile
      const T = dur / 1000, tr = (2 * ramp) / speed;
      const x = tt / 1000;
      if (x <= tr) return 0.5 * speed * x * x / tr;
      if (x >= T - tr) { const y = T - x; return tot - 0.5 * speed * y * y / tr; }
      return 0.5 * speed * tr + speed * (x - tr);
    };
    const n = Math.max(2, Math.round(dur / 10));
    let j = 0;
    for (let k = 1; k <= n; k++) {
      const d = Math.min(tot, sAt((k / n) * dur));
      while (j < L.length - 2 && L[j + 1] < d) j++;
      const w = (d - L[j]) / Math.max(1e-9, L[j + 1] - L[j]);
      this.s.push([t0 + (k / n) * dur, lerp(path[j][0], path[j + 1][0], w), lerp(path[j][1], path[j + 1][1], w), 0]);
    }
    this.strokes.push([t0, t0 + dur]);
    return this;
  }
  at(t: number): [number, number, number] {
    const s = this.s;
    if (t <= s[0][0]) return [s[0][1], s[0][2], s[0][3]];
    if (t >= s[s.length - 1][0]) { const q = s[s.length - 1]; return [q[1], q[2], q[3]]; }
    let lo = 0, hi = s.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m][0] <= t) lo = m; else hi = m; }
    const a = s[lo], b = s[hi], u = (t - a[0]) / Math.max(1e-9, b[0] - a[0]);
    return [lerp(a[1], b[1], u), lerp(a[2], b[2], u), lerp(a[3], b[3], u)];
  }
}

export function whiteboardProg(X: Ctx2, held: MlbHeldRec[]): Prog {
  const { R, rr, C } = X;
  const P = WHITEBOARD;
  const ev = evOf();
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const steps: FStep[] = [];
  const yawT = new Track(0), lean = new Track(0), twist = new Track(0), dip = new Track(0.012), shxT = new Track(0), shzT = new Track(0), roll = new Track(0);
  const hp = new Track(0), lw = new Track(0.5);
  /** The look: 0 the marker at the chest, 1 the pen, 2 the audience, 3 the board's middle; blended by weights. */
  const wPen = new Track(0), wAud = new Track(0), wBoard = new Track(0);
  // ---- the board's frame (run frame) ----
  const W = P.yaw;
  const fW = yawV(W, V(0, 0, 1)), uDir = yawV(W, V(-1, 0, 0)), n = fW.clone().negate(), up = V(0, 1, 0);
  const O = fW.clone().multiplyScalar(P.dist);
  const bp = (u: number, v: number, off = 0) => O.clone().addScaledVector(uDir, u).setY(v).addScaledVector(n, off);
  const centre = bp(P.u0, P.board.bottom + P.board.h / 2);
  // ---- the marker's grip ----
  /** The marker's axis while writing: into the board, up a little, to the left (the hand to the right of and below the tip). */
  const Dw = fW.clone().multiplyScalar(0.82).addScaledVector(up, 0.3).addScaledVector(uDir, -0.36).normalize();
  const st1 = { x: 0, z: 0, yaw: W };
  const gW = searchGrip(X, (roll2, sw) => axisGoal('r', toHeading(bp(0.08, P.lines[0] + 0.02), st1, 0), MARKER_TIP, MARKER_AXIS, toHeading(Dw, { x: 0, z: 0, yaw: W }), V(0, 1, 0), roll2, sw), [-90, -60, -30, 0, 30, 60, 90]);
  const pen = new PenPlan(0, 0, 0, 0);
  const penGoal: GF = (_g, t) => { const [u, v, off] = pen.at(t); return axisGoal('r', bp(u, v, off), MARKER_TIP, MARKER_AXIS, Dw, up, gW.roll, gW.sw); };
  // at the chest: the marker upright and a little forward (the cap on top), the right hand low in front of the chest
  const chestPt = (F: Fr) => at(F, -0.03, -0.17, 0.3);
  const Dc = (F: Fr) => dir(F, -0.12, 1, 0.35);
  const gC = searchGrip(X, (roll2, sw) => { const F = frameOf(X.g0, 'chest'); return axisGoal('r', chestPt(F), MARKER_TIP, MARKER_AXIS, Dc(F), F.f, roll2, sw); }, [-120, -80, -40, 0, 40, 80, 120]);
  const chestG: GF = (g) => { const F = frameOf(g, 'chest'); return axisGoal('r', chestPt(F), MARKER_TIP, MARKER_AXIS, Dc(F), F.f, gC.roll, gC.sw); };
  /** The marker on the posed right hand: its tip and axis. */
  const marker = (g: FkResult) => ({ tip: handPoint(g, 'r', MARKER_TIP), ax: handDir(g, 'r', MARKER_AXIS) });
  // the left hand on the cap: above it, the fingers down onto it (its axis against the marker's), pulled off along the axis
  const pull = new Track(0);
  const capG = (sw: number, rl: number): GF => (g, t) => { const m = marker(g); const c = m.tip.clone().addScaledVector(m.ax, -0.012 + pull.at(t)); return axisGoal('l', c, PINCH, MARKER_AXIS, m.ax.clone().negate(), frameOf(g, 'chest').f.clone().negate(), rl, sw); };
  const gL = searchGrip(X, (rl, sw) => { const F = frameOf(X.g0, 'chest'); const tip = chestPt(F).addScaledVector(Dc(F), 0.0); return axisGoal('l', tip, PINCH, MARKER_AXIS, Dc(F).negate(), F.f.clone().negate(), rl, sw); }, [-120, -80, -40, 0, 40, 80, 120]);
  const capOn = capG(gL.sw, gL.roll);
  /** The left hand holding the cap at the waist, in front of the left hip. */
  const holdG: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.14, -0.36, 0.17), PINCH, dir(F, -0.25, -0.3, 1), dir(F, -0.7, 0.1, -0.2), 30); };
  const restG = (s: Side): GF => (g) => asIs(g, s);
  // ---- the timeline ----
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(250, 'rest', restG(s));
  let t = 250;
  // the marker up to the chest, the left hand to its cap, the cap pulled off and held at the hip
  hands.r.add(t + 520, 'chest', chestG);
  hands.l.add(t + 600, 'cap', capOn);
  lw.to(t, t + 400, 0.85); hp.to(t, t + 500, 0);
  const u0 = t;
  t += 600 + 100;
  pull.to(t, t + 260, 0.065);
  const capOff = t + 140;
  hands.l.add(t + 280, 'cap', capOn);
  hands.r.add(t + 280, 'chest', chestG);
  hands.l.add(t + 800, 'hold', holdG);
  ev.phases.uncap = span(u0, t + 280);
  t += 280;
  // the turn to the board: four steps, the body round 125 deg to the left; the marker raised toward the board
  const tTurn = capOff + 120;
  const sd = P.stepMs, gp = P.gapMs;
  const tTurnEnd = stepsTo(C, steps, tTurn, [{ s: 'l', x: 0, z: 0, yaw: W * 0.45 }, { s: 'r', x: 0, z: 0, yaw: W * 0.9 }, { s: 'l', x: 0, z: 0, yaw: W }], sd, gp);
  yawT.to(tTurn + 80, tTurnEnd - 60, W);
  ev.dyn.push(span(tTurn, tTurnEnd));
  ev.phases.turn = span(tTurn, tTurnEnd);
  wBoard.to(tTurn, tTurn + 500, 1); lw.to(tTurn, tTurn + 400, 1);
  // the words
  const words = WORDS[Math.floor(R() * WORDS.length) % WORDS.length];
  const speed = rr(P.speed);
  const L0 = P.lines[0] + rr([-0.01, 0.01]), L1 = P.lines[1] + rr([-0.01, 0.01]);
  const w1 = wordPath(words[0], P.cell, P.xh), w2 = wordPath(words[1], P.cell, P.xh), w3 = wordPath(words[2], P.cell, P.xh);
  const wEnd = (w: [number, number][]) => w[w.length - 1][0];
  const a1 = 0.04, a2 = a1 + wEnd(w1) + 0.06, a3 = P.side + 0.08;
  const tW = tTurnEnd + 250;
  pen.s = [[tW, a1, L0 + 0.006, P.hover]];
  const on = (w: [number, number][], a: number, v: number): [number, number][] => w.map(([x, y]) => [a + x, v + y]);
  const p1 = on(w1, a1, L0), p2 = on(w2, a2, L0), p3 = on(w3, a3, L1);
  hands.r.add(tW, 'write', penGoal);
  wBoard.to(tW - 300, tW, 0); wPen.to(tW - 300, tW, 1);
  // word 1: touch down, write, lift; across to word 2 (a lift), write, lift away
  pen.move(180, p1[0][0], p1[0][1], 0);
  const s1 = pen.last[0];
  pen.stroke(p1, speed);
  ev.phases.word1 = span(s1, pen.last[0]);
  pen.move(260, p2[0][0], p2[0][1], 0, P.lift);
  const s2 = pen.last[0];
  pen.stroke(p2, speed);
  ev.phases.word2 = span(s2, pen.last[0]);
  // the glance back at the audience over the right shoulder (the pen off the board)
  pen.move(220, pen.last[1] + 0.02, pen.last[2] - 0.02, P.hover);
  const g1 = pen.last[0], gd = rr(P.glance);
  wPen.to(g1 - 120, g1 + 160, 0); wAud.to(g1 - 120, g1 + 200, 1); twist.to(g1 - 120, g1 + 250, -14); lean.to(g1 - 120, g1 + 250, 0);
  pen.hold(gd);
  ev.phases.glance1 = span(g1, g1 + gd);
  ev.focus.push(span(g1, g1 + gd));
  // the sidestep along the board (the right foot, then the left), the pen hovering across to word 3
  const tS = pen.last[0];
  wAud.to(tS - 100, tS + 200, 0); wPen.to(tS - 100, tS + 200, 1); twist.to(tS - 100, tS + 250, 0);
  const st2 = uDir.clone().multiplyScalar(P.side);
  const tSEnd = stepsTo(C, steps, tS, [{ s: 'r', x: st2.x, z: st2.z, yaw: W }, { s: 'l', x: st2.x, z: st2.z, yaw: W }], sd, gp);
  ev.dyn.push(span(tS, tSEnd));
  ev.phases.side = span(tS, tSEnd);
  pen.move(tSEnd - tS + 150, p3[0][0], p3[0][1], P.hover * 0.6);
  pen.move(170, p3[0][0], p3[0][1], 0);
  const s3 = pen.last[0];
  pen.stroke(p3, speed);
  ev.phases.word3 = span(s3, pen.last[0]);
  // the underline under word 3, a quick stroke left to right
  const ul0 = a3 - 0.015, ul1 = a3 + wEnd(w3) + 0.02, ulv = L1 - 0.022;
  pen.move(240, ul0, ulv, 0, P.lift);
  const s4 = pen.last[0];
  pen.stroke([[ul0, ulv], [lerp(ul0, ul1, 0.5), ulv - 0.004], [ul1, ulv + 0.003]], speed * 1.5);
  ev.phases.underline = span(s4, pen.last[0]);
  // the pen off the board
  pen.move(260, pen.last[1], pen.last[2] + 0.02, P.hover * 1.3);
  const tEndW = pen.last[0];
  hands.r.add(tEndW, 'write', penGoal);
  // the turn back toward the audience (to 35 deg), the marker back to the chest and the cap pushed on
  const tB = tEndW + 60;
  const WE = P.endYaw;
  const tBEnd = stepsTo(C, steps, tB, [{ s: 'r', x: st2.x, z: st2.z, yaw: lerp(W, WE, 0.45) }, { s: 'l', x: st2.x, z: st2.z, yaw: lerp(W, WE, 0.9) }, { s: 'r', x: st2.x, z: st2.z, yaw: WE }], sd, gp);
  yawT.to(tB + 80, tBEnd - 60, WE);
  twist.to(tB, tB + 400, 0);
  ev.dyn.push(span(tB, tBEnd));
  ev.phases.back = span(tB, tBEnd);
  hands.r.add(tB + 650, 'chest', chestG);
  hands.l.add(tB + 300, 'hold', holdG);
  hands.l.add(tB + 850, 'cap', capOn);
  const c0 = tB + 950;
  pull.to(c0, c0 + 260, 0);
  const capBack = c0 + 200;
  hands.l.add(c0 + 300, 'cap', capOn);
  hands.r.add(c0 + 300, 'chest', chestG);
  ev.phases.recap = span(tB + 850, c0 + 300);
  wAud.to(tB, tB + 500, 0); wBoard.to(tB, tB + 500, 0); wPen.to(tB, tB + 500, 0);
  // the left hand presents the board (open, palm up, out to the left), the head to the audience; then rest
  const pr0 = Math.max(c0 + 300, tBEnd) + 50;
  const presentG: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.42, -0.08, 0.3), PALM_PT, dir(F, 0.75, 0.05, 0.65), dir(F, -0.15, 1, 0.1), 20); };
  hands.l.add(pr0 + 500, 'present', presentG);
  wAud.to(pr0 - 300, pr0 + 300, 1);
  hands.l.add(pr0 + 1050, 'present', presentG);
  ev.phases.present = span(pr0, pr0 + 1050);
  hands.r.add(pr0 + 700, 'chest', chestG);
  hands.r.add(pr0 + 1300, 'rest', restG('r'));
  hands.l.add(pr0 + 1600, 'rest', restG('l'));
  lw.to(pr0 + 1100, pr0 + 1600, 0.6);
  const total = pr0 + 1750;
  // the pelvis shifts toward the writing (a third of the pen's lateral offset from the stance) and leans in
  const stanceU = (tt: number) => (tt < tS ? 0 : tt > tSEnd ? P.side : lerp(0, P.side, ss((tt - tS) / (tSEnd - tS))));
  const writing = (tt: number) => tt >= tW && tt <= tEndW;
  const shift = (tt: number) => { if (!writing(tt)) return 0; const [u] = pen.at(tt); return Math.max(-0.035, Math.min(0.035, (u - stanceU(tt) - 0.08) * 0.22)); };
  const sh = new Track(0);
  for (let q = tW; q <= tEndW; q += 200) sh.to(q, q + 200, shift(q + 200));
  sh.to(tEndW, tEndW + 400, 0);
  lean.to(tW - 300, tW + 200, 5);
  // ---- the records: the board with its ink; the marker and its cap ----
  const ink: number[][] = [];
  for (const [a, b] of pen.strokes) {
    const rows = pen.s.filter((q) => q[0] >= a - 0.5 && q[0] <= b + 0.5);
    for (const q of rows) ink.push([Math.round(q[0]), ...P3(bp(q[1], q[2], -0.0005))]);
  }
  const board: number[][] = [[0, ...P3(centre), ...P3(centre.clone().add(n)), ...P3(centre.clone().add(uDir))], ...ink];
  held.push({ object: 'whiteboard', kind: 'mlb', side: 'r', t0: 0, t1: -1, path: board });
  const mpath: number[][] = [];
  let capLocal: Quaternion | undefined, capOffL: Vector3 | undefined;
  const M = P.marker;
  const post = (tt: number, g: FkResult) => {
    const m = marker(g);
    const back = m.tip.clone().addScaledVector(m.ax, -M.len);
    let ca: Vector3, cb: Vector3;
    const onMarker = tt < capOff || tt >= capBack;
    if (onMarker) { ca = m.tip.clone().addScaledVector(m.ax, -M.cap + 0.006); cb = m.tip.clone().addScaledVector(m.ax, 0.006); capLocal = undefined; }
    else {
      const qL = g.rot.l_wrist;
      if (!capLocal) {
        // the cap leaves the marker: kept in the left hand as it was taken
        const c = m.tip.clone().addScaledVector(m.ax, 0.006 - M.cap / 2 + pull.at(tt));
        capOffL = c.clone().sub(g.pos.l_wrist).applyQuaternion(qL.clone().invert());
        capLocal = qL.clone().invert().multiply(new Quaternion().setFromUnitVectors(V(0, 1, 0), m.ax));
      }
      const c = g.pos.l_wrist.clone().add(capOffL!.clone().applyQuaternion(qL));
      const ax = V(0, 1, 0).applyQuaternion(qL.clone().multiply(capLocal));
      ca = c.clone().addScaledVector(ax, -M.cap / 2); cb = c.clone().addScaledVector(ax, M.cap / 2);
    }
    if (!mpath.length || tt - mpath[mpath.length - 1][0] >= FRAME_MS - 1 || tt >= total) mpath.push([Math.round(tt), ...P3(back), ...P3(m.tip), ...P3(ca), ...P3(cb)]);
  };
  held.push({ object: 'marker', kind: 'mlb', side: 'r', t0: 0, t1: -1, path: mpath });
  ev.counts = pen.strokes.map(([a]) => Math.round(a));
  ev.pulls = pen.strokes.map(([a, b]) => span(a, b));
  // the look: the pen (as planned), the audience (front, at eye height), the board's middle, the marker at the chest
  const aud = V(0.3, 1.6, 3.5);
  const lookW = (tt: number) => {
    const [u, v] = pen.at(tt);
    const p = bp(u, v), wa = wAud.at(tt), wb = wBoard.at(tt), wp = wPen.at(tt);
    // (otherwise the marker at the chest: ahead of the body where it stands, at the hands' height)
    const base = uDir.clone().multiplyScalar(stanceU(tt)).add(yawV(yawT.at(tt), V(0, 0, 0.4))).setY(1.12);
    const sum = wa + wb + wp;
    const tgt = sum > 1e-3 ? p.multiplyScalar(wp).addScaledVector(aud, wa).addScaledVector(centre, wb).multiplyScalar(1 / Math.max(1, sum)).addScaledVector(base, Math.max(0, 1 - sum)) : base;
    return tgt;
  };
  void roll; void shzT; void shxT;
  // (the heading frame's x is + left: the writer's right is -x)
  return {
    total,
    shx: (tt) => -sh.at(tt), shz: () => 0, dip: (tt) => dip.at(tt), lean: (tt) => lean.at(tt), roll: () => 0, twist: (tt) => twist.at(tt), yaw: (tt) => yawT.at(tt),
    hp: (tt) => hp.at(tt), hy: () => 0, hr: () => 0, lw: (tt) => lw.at(tt), look: () => V(0, 1.4, 3), lookW,
    steps, flights: [], fpitch, hands, first: 'r', ev, post,
  };
}

// ======================================================================================================
// ---------- conducting ----------
/**
 * Conducting (ms, m in the chest frame: x + left, y up from the chest joint, z forward; BPM): 116-120 BPM, 4 bars of
 * 4/4; the right hand's ictus points (beat 1 at the bottom, 2 to the left across the body, 3 out to the right, 4 up
 * and in) and rebounds, the pattern's centre; the left hand's hush / crescendo / cue places; the fermata; the music
 * stand (run frame: its foot, its desk's height and tilt).
 */
export const CONDUCT = {
  bpm: [116, 120] as const, bars: 3, x0: -0.11, z: 0.38,
  ictus: [[0, -0.05, 0.38], [0.18, 0.01, 0.36], [-0.22, 0.01, 0.38], [-0.07, 0.07, 0.4]] as [number, number, number][],
  rebound: [[-0.01, 0.1, 0.4], [0.21, 0.1, 0.37], [-0.26, 0.11, 0.38], [-0.03, 0.27, 0.39]] as [number, number, number][],
  hush: [0.14, 0.06, 0.34] as const, cresc: { from: -0.12, to: 0.36 }, cue: [0.36, 0.18, 0.42] as const, fermata: { x: 0.36, y: 0.3, z: 0.32 },
  stand: { x: 0.33, z: 0.62, h: 1.02, tilt: 30, w: 0.48, d: 0.32 },
  bow: 22,
};
/** The baton in the right hand (hand terms): its butt in the palm under the thumb, its axis along the fingers and out; its length. */
export const BATON = { butt: [0.012, 0.07, 0.028] as HandPt, axis: nrm([-0.12, 1, 0.1]), len: 0.38 };

export function conductProg(X: Ctx2, held: MlbHeldRec[]): Prog {
  const { rr } = X;
  const P = CONDUCT;
  const ev = evOf();
  ev.bars = [];
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const lean = new Track(0), dip = new Track(0.012), hp = new Track(0), hy = new Track(0), lw = new Track(0.6), gy = new Track(0), twist = new Track(0);
  const bpm = Math.round(rr(P.bpm));
  const beat = 60000 / bpm;
  /** The pattern's size (1 = forte-ish mf) over time. */
  const amp = new Track(0.9);
  const sx = P.x0;
  const scaled = (p: readonly number[], a: number): [number, number, number] => [sx + p[0] * a, 0.06 + (p[1] - 0.06) * a, p[2]];
  // the right hand: the palm on the pattern point, the fingers forward and a little in and down (the baton out ahead), palm down; a wrist flick
  const rG = (p: [number, number, number], flick: number): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, p[0], p[1], p[2]), PALM_PT, dir(F, 0.15, 0.02 + flick, 1), dir(F, 0.35, -1, 0.05), 20); };
  const lG = (p: [number, number, number], flick: number): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, p[0], p[1], p[2]), PALM_PT, dir(F, -0.15, 0.02 + flick, 1), dir(F, -0.35, -1, 0.05), 20); };
  const mirror = (p: [number, number, number]): [number, number, number] => [-p[0], p[1], p[2]];
  const restG = (s: Side): GF => (g) => asIs(g, s);
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(250, 'rest', restG(s));
  // the ready position: both hands up in front (the pattern's top), the eyes on the players; a breath (the upbeat)
  const ready = scaled(P.rebound[3], 0.9);
  hands.r.add(1000, 'ready', rG(ready, 0.1));
  hands.l.add(1050, 'ready', lG(mirror(ready), 0.1));
  hands.r.add(1250, 'ready', rG(ready, 0.1));
  hands.l.add(1250, 'ready', lG(mirror(ready), 0.1));
  lw.to(250, 700, 0.75); hp.to(300, 900, -3);
  ev.phases.prep = span(250, 1250);
  // the upbeat: a small dip and lift (beat 4 of a bar 0), then bar 1's downbeat
  const tUp = 1250;
  const up1: [number, number, number] = [sx - 0.02, 0.32, 0.38];
  hands.r.add(tUp + beat * 0.55, 'p', rG(up1, 0.2), false);
  dip.to(tUp, tUp + beat * 0.5, 0.02).to(tUp + beat * 0.5, tUp + beat, 0.012);
  const tB0 = tUp + beat;
  const nb = P.bars * 4;
  // the dynamics per bar: mf (mirror), p (hush: palm down, the pattern small, leaning in), crescendo (palm up rising, the pattern growing), f (cue, then mirror)
  const barAt = (b: number) => tB0 + b * 4 * beat;
  amp.to(tB0 - 10, tB0, 0.95);
  amp.to(barAt(1) - beat * 0.5, barAt(1) + beat * 0.3, 0.5);
  amp.to(barAt(2), barAt(3), 1.3);
  lean.to(barAt(1) - beat, barAt(1) + beat * 0.5, 7).to(barAt(2), barAt(3), -2);
  dip.to(barAt(1) - beat, barAt(1) + beat * 0.5, 0.03).to(barAt(2), barAt(2) + beat * 2, 0.012);
  for (let i = 0; i < nb; i++) {
    const tI = tB0 + i * beat, k = i % 4;
    const a = amp.at(tI);
    // the ictus: arrived at with speed (a flowing key), the rebound eased out of it
    hands.r.add(tI, 'p', rG(scaled(P.ictus[k], a), -0.25), false);
    hands.r.add(tI + beat * 0.42, 'p', rG(scaled(P.rebound[k], a), 0.2), false);
    ev.counts.push(Math.round(tI));
    if (k === 0) ev.bars!.push(Math.round(tI));
    // the knees give a little on each ictus, more on the downbeat; the head nods with it
    const d0 = dip.at(tI - 60);
    dip.to(tI - 60, tI + 40, d0 + (k === 0 ? 0.012 : 0.006)).to(tI + 40, tI + beat * 0.5, d0);
    if (k === 0) hp.to(tI - 80, tI + 60, 4).to(tI + 60, tI + beat * 0.6, -2);
  }
  ev.phases.mf = span(barAt(0), barAt(1));
  ev.phases.hush = span(barAt(1), barAt(2));
  ev.phases.cresc = span(barAt(2), barAt(3));
  // the left hand: mirror on bar 1's first two beats, a cue on its beat 3, the hush in bar 2, the crescendo in bar 3
  for (let i = 0; i < 2; i++) {
    const tI = tB0 + i * beat;
    hands.l.add(tI, 'p', lG(mirror(scaled(P.ictus[i], amp.at(tI))), -0.25), false);
    hands.l.add(tI + beat * 0.42, 'p', lG(mirror(scaled(P.rebound[i], amp.at(tI))), 0.2), false);
  }
  const hushG = (dy: number): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, P.hush[0], P.hush[1] + dy, P.hush[2]), PALM_PT, dir(F, -0.3, -0.1, 1), dir(F, 0, -1, 0.05), 20); };
  hands.l.add(barAt(1), 'hush', hushG(0.04));
  for (let q = 1; q <= 3; q++) hands.l.add(barAt(1) + q * beat, `hush${q}`, hushG(0.04 - 0.035 * q));
  hands.l.add(barAt(2) - beat * 0.3, 'hush3', hushG(0.04 - 0.035 * 3));
  const crescG = (u: number): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.17 + 0.05 * u, lerp(P.cresc.from, P.cresc.to, u), 0.34), PALM_PT, dir(F, -0.15, 0.25, 1), dir(F, -0.1, 1, 0.15), 20); };
  hands.l.add(barAt(2) + beat * 0.2, 'cresc0', crescG(0));
  for (let q = 1; q <= 4; q++) hands.l.add(barAt(2) + beat * 0.2 + q * beat * 0.92, `cresc${q}`, crescG(q / 4), q === 4);
  const tCue = tB0 + 2 * beat;
  ev.phases.cue = span(tCue - beat * 0.3, tCue + beat);
  const cueG: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, P.cue[0], P.cue[1], P.cue[2]), PALM_PT, dir(F, 0.55, 0.05, 1), dir(F, -0.2, -1, 0.1), 20); };
  hands.l.add(tCue, 'cue', cueG);
  hands.l.add(tCue + beat * 1.1, 'cue', cueG);
  gy.to(tCue - beat * 0.6, tCue, 28).to(tCue + beat * 1.2, tCue + beat * 2, 0);
  // the fermata: both hands up and out, palms forward, held; the cut-off: a small loop and a stop; still; the arms down and a bow
  const tF = barAt(P.bars);
  const F0 = P.fermata;
  const ferG = (s: Side, dy = 0): GF => (g) => { const F = frameOf(g, 'chest'); const k = s === 'l' ? 1 : -1; return fnGoal(s, at(F, k * F0.x, F0.y + dy, F0.z), PALM_PT, dir(F, k * 0.35, 0.75, 0.55), dir(F, -k * 0.1, -0.15, 1), 20); };
  hands.r.add(tF + beat * 0.5, 'fer', ferG('r'));
  hands.l.add(tF + beat * 0.5, 'fer', ferG('l'));
  const ferMs = rr([850, 1000]);
  hands.r.add(tF + beat * 0.5 + ferMs, 'fer', ferG('r', 0.03));
  hands.l.add(tF + beat * 0.5 + ferMs, 'fer', ferG('l', 0.03));
  lean.to(tF, tF + beat, -3); dip.to(tF, tF + beat, 0.008);
  ev.phases.fermata = span(tF + beat * 0.5, tF + beat * 0.5 + ferMs);
  const tC = tF + beat * 0.5 + ferMs;
  // the loop: out, up, in and down to the stop (the right hand), the left closing in with it
  const loop = [[-0.42, 0.34, 0.33], [-0.36, 0.4, 0.35], [-0.27, 0.34, 0.37], [-0.28, 0.2, 0.37]] as [number, number, number][];
  const loopG = (p: [number, number, number], s: Side): GF => (g) => { const F = frameOf(g, 'chest'); const k = s === 'l' ? -1 : 1; return fnGoal(s, at(F, k * p[0], p[1], p[2]), PALM_PT, dir(F, -k * 0.2, 0.2, 1), dir(F, k * 0.3, -1, 0.2), 20); };
  loop.forEach((p, i) => { hands.r.add(tC + 110 * (i + 1), i === loop.length - 1 ? 'cut' : `loop${i}`, loopG(p, 'r'), i === loop.length - 1); hands.l.add(tC + 110 * (i + 1), i === loop.length - 1 ? 'cut' : `loop${i}`, loopG(p, 'l'), i === loop.length - 1); });
  const tCut = tC + 110 * loop.length;
  hands.r.add(tCut + 500, 'cut', loopG(loop[3], 'r'));
  hands.l.add(tCut + 500, 'cut', loopG(loop[3], 'l'));
  ev.phases.cutoff = span(tC, tCut);
  ev.counts.push(Math.round(tCut));
  // the bow: the arms down, the trunk forward, back up
  const tBow = tCut + 500;
  hands.r.add(tBow + 600, 'rest', restG('r'));
  hands.l.add(tBow + 650, 'rest', restG('l'));
  lean.to(tBow + 200, tBow + 750, P.bow).to(tBow + 1000, tBow + 1550, 0);
  lw.to(tBow, tBow + 400, 0.2).to(tBow + 1000, tBow + 1500, 0.7);
  hp.to(tBow, tBow + 500, 10).to(tBow + 1000, tBow + 1500, 0);
  ev.phases.bow = span(tBow + 200, tBow + 1550);
  const total = tBow + 1650;
  tuneKeys(X, hands, 'r');
  // the records: the baton per frame; the music stand
  const bpath: number[][] = [];
  const post = (tt: number, g: FkResult) => {
    const b = handPoint(g, 'r', BATON.butt), ax = handDir(g, 'r', BATON.axis);
    const tip = b.clone().addScaledVector(ax, BATON.len);
    if (!bpath.length || tt - bpath[bpath.length - 1][0] >= FRAME_MS - 1 || tt >= total) bpath.push([Math.round(tt), ...P3(b), ...P3(tip)]);
  };
  held.push({ object: 'baton', kind: 'mlb', side: 'r', t0: 0, t1: -1, path: bpath });
  const S = P.stand;
  const foot = V(S.x, 0, S.z);
  // (the desk faces the conductor: its normal back toward -Z, tilted up)
  const nrmD = V(0, Math.sin(S.tilt * DEG), -Math.cos(S.tilt * DEG));
  held.push({ object: 'musicstand', kind: 'mlb', side: 'r', t0: 0, t1: -1, path: [[0, ...P3(foot), ...P3(foot.clone().setY(S.h)), ...P3(foot.clone().setY(S.h).add(nrmD))]] });
  return {
    total, bpm,
    shx: () => 0, shz: () => 0, dip: (tt) => dip.at(tt), lean: (tt) => lean.at(tt), roll: () => 0, twist: (tt) => twist.at(tt), yaw: () => 0,
    hp: (tt) => hp.at(tt), hy: (tt) => hy.at(tt), hr: () => 0, lw: (tt) => lw.at(tt),
    look: (tt) => { const y = gy.at(tt) * DEG; return V(5 * Math.sin(y), 1.45, 5 * Math.cos(y)); },
    steps: [], flights: [], fpitch, hands, first: 'r', ev, post,
  };
}

// ======================================================================================================
// ---------- a magic trick ----------
/**
 * The magic trick (m in the chest frame or the run frame, ms): the deck (a card's size, the cards drawn in the fan,
 * the fan's spread), the side table and the top hat (run frame: the table's centre, its height and radius; the hat's
 * crown height / radius, the brim's radius), the wand (its butt in the right hand, its axis, length), the rabbit
 * (ear tips to the bottom), the coin (radius).
 */
export const MAGIC = {
  card: { w: 0.085, h: 0.12, n: 15, spread: 2.1 },
  table: { x: 0.05, z: 0.47, h: 0.88, r: 0.22 }, hat: { dx: 0.02, dz: 0, crown: 0.17, r: 0.085, brim: 0.14 },
  rabbit: { len: 0.13 }, coin: { r: 0.02 }, bow: 24,
};
export const WAND = { butt: [0.01, 0.06, 0.025] as HandPt, axis: nrm([0.1, 1, 0.12]), len: 0.3 };
/** The deck on the left palm / the picked card in the right fingertips (hand terms). */
const DECK_PT: HandPt = [0.014, 0.065, 0.0];
const CARD_PT: HandPt = [0.008, 0.115, 0.02];
const COIN_PINCH: HandPt = [0.01, 0.112, 0.026];
const COIN_PALM: HandPt = [0.012, 0.06, 0.005];

export function magicProg(X: Ctx2, spec: MlbSpec, held: MlbHeldRec[]): Prog {
  const trick: MagicTrick = spec.trick ?? 'card';
  const ev = evOf();
  ev.trick = trick;
  const hands: Record<Side, HandKeys> = { l: new HandKeys(), r: new HandKeys() };
  const fpitch = { l: new Track(0), r: new Track(0) };
  const T = { lean: new Track(0), dip: new Track(0.012), hp: new Track(0), hy: new Track(0), hr: new Track(0), lw: new Track(0.6), twist: new Track(0), roll: new Track(0) };
  /** The look: a point in the run frame per phase (blended through `lk`), else ahead at the audience. */
  const lk: { t: number; p: Vector3 }[] = [];
  const look = (t0: number, p: Vector3) => lk.push({ t: t0, p });
  const restG = (s: Side): GF => (g) => asIs(g, s);
  for (const s of ['l', 'r'] as const) hands[s].add(0, 'rest', restG(s)).add(250, 'rest', restG(s));
  const aud = V(0, 1.55, 3.5);
  look(0, aud);
  const posts: PostFn[] = [];
  const total = (trick === 'card' ? cardTrick : trick === 'rabbit' ? rabbitTrick : coinTrick)(X, hands, T, look, ev, held, posts);
  tuneKeys(X, hands, trick === 'card' ? 'l' : 'r');
  lk.sort((a, b) => a.t - b.t);
  // (each look is reached 350 ms after its time, from the one before)
  const lookW = (tt: number) => {
    let i = 0;
    while (i < lk.length - 1 && lk[i + 1].t <= tt) i++;
    return i === 0 ? lk[0].p.clone() : lk[i - 1].p.clone().lerp(lk[i].p, ss((tt - lk[i].t) / 350));
  };
  return {
    total,
    shx: () => 0, shz: () => 0, dip: (tt) => T.dip.at(tt), lean: (tt) => T.lean.at(tt), roll: (tt) => T.roll.at(tt), twist: (tt) => T.twist.at(tt), yaw: () => 0,
    hp: (tt) => T.hp.at(tt), hy: (tt) => T.hy.at(tt), hr: (tt) => T.hr.at(tt), lw: (tt) => T.lw.at(tt), look: () => aud, lookW,
    // (the card trick's right hand works on the deck in the left: the left first)
    steps: [], flights: [], fpitch, hands, first: trick === 'card' ? 'l' : 'r', ev, post: (tt, g) => posts.forEach((f) => f(tt, g, total)),
  };
}
type Tracks = { lean: Track; dip: Track; hp: Track; hy: Track; hr: Track; lw: Track; twist: Track; roll: Track };
type PostFn = (t: number, g: FkResult, total: number) => void;
const rowDue = (path: number[][], tt: number, total: number) => !path.length || tt - path[path.length - 1][0] >= FRAME_MS - 1 || tt >= total;
/** A scalar carried in a record as a point: `c` + `n` * v (a rigid move keeps it: props.ts reads v back). */
const enc = (c: Vector3, nv: Vector3, v: number) => c.clone().addScaledVector(nv, v);
/** A ta-da and a bow: the arms up and out, held, then down with the trunk forward and back. */
function tadaBow(hands: Record<Side, HandKeys>, T: Tracks, t0: number, hold: number, keepR?: GF, keepL?: GF): number {
  T.lean.to(t0, t0 + 400, -4); T.hp.to(t0, t0 + 400, -4);
  const t1 = t0 + 400 + hold;
  hands.r.add(t1 + 600, 'down', keepR ?? ((g) => asIs(g, 'r')));
  hands.l.add(t1 + 650, 'down', keepL ?? ((g) => asIs(g, 'l')));
  T.lean.to(t1 + 150, t1 + 750, MAGIC.bow).to(t1 + 1050, t1 + 1650, 0);
  T.hp.to(t1 + 150, t1 + 700, 12).to(t1 + 1050, t1 + 1600, 0);
  T.lw.to(t1 + 100, t1 + 500, 0.2).to(t1 + 1050, t1 + 1500, 0.7);
  return t1 + 1750;
}

/** The card trick: the deck up to the audience and fanned, a card picked and shown (the head turned away), returned, the fan closed, a wave over the deck, the front card drawn and shown high (ta-da), a bow. */
function cardTrick(X: Ctx2, hands: Record<Side, HandKeys>, T: Tracks, look: (t: number, p: Vector3) => void, ev: MlbEvents, held: MlbHeldRec[], posts: PostFn[]): number {
  const { rr } = X;
  const K = MAGIC.card;
  const aud = V(0, 1.55, 3.5);
  const spread = new Track(0);
  /** The picked card: 0 in the deck, 1 in the right fingertips, 2 back in the deck; 3 the front card drawn by the right hand. */
  const pick = new Track(0);
  // the left hand holds the deck up to the audience: the palm forward, the fingers up, the cards' backs out
  const showG = (dy = 0): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.05, 0.04 + dy, 0.42), DECK_PT, dir(F, -0.2, 1, 0.08), dir(F, 0.12, -0.05, 1), 30); };
  /** The deck's frame on the posed left hand: the centre over the palm, its back's normal (the palm's), its long axis (the fingers'). */
  const deck = (g: FkResult) => { const F = handFrame(g, 'l'); return { c: handPoint(g, 'l', DECK_PT).addScaledVector(F.palm, 0.006), n: F.palm.clone(), a: F.fingers.clone(), x: F.thumb.clone() }; };
  /** A point of the fan at angle a (rad about its pivot, + toward the thumb side), r from the pivot, lifted off its face. */
  const fanPt = (g: FkResult, a: number, r: number, lift: number) => { const d = deck(g); const pv = d.c.clone().addScaledVector(d.a, -K.h * 0.4); return { p: pv.addScaledVector(d.a, r * Math.cos(a)).addScaledVector(d.x, r * Math.sin(a)).addScaledVector(d.n, lift), rad: d.a.clone().multiplyScalar(Math.cos(a)).addScaledVector(d.x, Math.sin(a)), n: d.n }; };
  // the right hand sweeping the fan open / closed: its palm on the fan's edge card, the fingers out along it
  const edgeG = (t0: number, t1: number, opening: boolean): GF => (g, t) => { const u = ss((t - t0) / (t1 - t0)); const a = (opening ? u : 1 - u) * K.spread * 0.5; const f = fanPt(g, a, K.h * 0.62, 0.03); return fnGoal('r', f.p, PALM_PT, f.rad, f.n.clone().negate(), 10); };
  // the right fingertips over a card (the fan's middle / the deck's front), the fingers up along it, the back of the hand out
  // (the card comes away in them with its face to the palm: turned out to the audience by a turn of the hand about the upright)
  const pinchG = (lift: number, a = 0): GF => (g) => { const f = fanPt(g, a, K.h * -0.04 + lift, 0.022); return fnGoal('r', f.p, CARD_PT, f.rad, f.n.clone().negate(), 10); };
  // a card shown high: the hand turned up, its palm (and the card's face) to the audience, the card standing up out of the fingertips
  const shownG = (x: number, y: number, z: number): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, x, y, z), CARD_PT, dir(F, 0.3, 0.92, 0.15), dir(F, 0.05, -0.1, 1), -40); };
  // half-way through the turn between the two (the fingers up, the palm in toward the middle)
  const midG = (x: number, y: number): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, x, y, 0.42), CARD_PT, dir(F, 0.15, 1, 0.1), dir(F, 1, 0, 0.1), 0); };
  const openG: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, -0.22, 0.0, 0.38), PALM_PT, dir(F, -0.3, 0.15, 1), dir(F, 0.15, 1, 0.15), 20); };
  // the wave: the right hand circling in front of the deck
  const waveG = (ang: number): GF => (g) => { const f = fanPt(g, 0, K.h * 0.4, 0.09); const d = deck(g); const p = f.p.addScaledVector(d.a, 0.05 * Math.cos(ang)).addScaledVector(d.x, 0.05 * Math.sin(ang)); return fnGoal('r', p, PALM_PT, d.a.clone().addScaledVector(d.x, 0.3), d.n.clone().negate(), 10); };
  let t = 250;
  hands.l.add(t + 750, 'show', showG());
  hands.r.add(t + 800, 'edge', (g) => edgeG(0, 1, true)(g, 0));
  look(t, V(0.1, 1.3, 0.4));
  T.hp.to(t, t + 500, 4);
  t += 850;
  ev.phases.ready = span(250, t);
  // the fan: the right hand draws it open round its edge
  const f0 = t + 50, f1 = f0 + rr([750, 850]);
  hands.l.add(f1, 'show', showG());
  hands.r.add(f0, 'fan', edgeG(f0, f1, true)).add(f1, 'fan', edgeG(f0, f1, true));
  spread.to(f0, f1, K.spread);
  ev.phases.fan = span(f0, f1);
  // presented ("pick a card"): the right hand open toward the fan, the eyes on the audience, a lean in
  t = f1;
  hands.r.add(t + 450, 'open', openG);
  T.lean.to(t, t + 450, 7);
  look(t + 100, aud);
  hands.r.add(t + 950, 'open', openG);
  hands.l.add(t + 950, 'show', showG());
  ev.phases.present = span(t, t + 950);
  // the pick: the fingertips onto the middle card's top edge, pulled up out of the fan
  const p0 = t + 950;
  hands.r.add(p0 + 450, 'pinch', pinchG(0.0));
  const pk = p0 + 500;
  pick.to(pk, pk + 1, 1);
  hands.r.add(pk + 300, 'pull', pinchG(0.1));
  look(p0, V(0.1, 1.4, 0.4));
  T.lean.to(p0, p0 + 400, 3);
  // shown high to the audience, the head turned away (no peeking)
  const s0 = pk + 300;
  const showHigh = shownG(-0.2, 0.26, 0.38);
  hands.r.add(s0 + 230, 'mid', midG(-0.12, 0.2), false);
  hands.r.add(s0 + 450, 'shown', showHigh);
  hands.r.add(s0 + 1250, 'shown', shownG(-0.2, 0.28, 0.38));
  look(s0 + 100, V(2.4, 1.6, 1.0));
  T.hy.to(s0 + 100, s0 + 450, 22).to(s0 + 1150, s0 + 1450, 0);
  ev.phases.pick = span(p0, s0 + 1250);
  // returned into the fan's middle; the fan swept closed
  const r0 = s0 + 1250;
  look(r0 + 50, V(0.1, 1.35, 0.4));
  hands.r.add(r0 + 280, 'mid', midG(-0.08, 0.2), false);
  hands.r.add(r0 + 500, 'pinch', pinchG(0.1));
  hands.r.add(r0 + 720, 'pinch', pinchG(0.0));
  pick.to(r0 + 710, r0 + 711, 2);
  const c0 = r0 + 900, c1 = c0 + 600;
  hands.r.add(c0, 'close', edgeG(c0, c1, false)).add(c1, 'close', edgeG(c0, c1, false));
  spread.to(c0, c1, 0);
  ev.phases.return = span(r0, c1);
  // the wave: once round in front of the deck, then a snap of the hand
  const w0 = c1;
  for (let q = 1; q <= 6; q++) hands.r.add(w0 + 150 + q * 120, `wave${q}`, waveG((q / 6) * Math.PI * 2), q === 6);
  T.hp.to(w0, w0 + 300, 6);
  look(w0, V(0.1, 1.3, 0.4));
  const w1 = w0 + 150 + 6 * 120;
  ev.phases.wave = span(w0, w1);
  // the reveal: the front card drawn up, turned to the audience high; the deck out to the side; ta-da
  const v0 = w1;
  hands.r.add(v0 + 450, 'top', pinchG(0.0));
  pick.to(v0 + 460, v0 + 461, 3);
  hands.r.add(v0 + 750, 'topUp', pinchG(0.09));
  const highG = shownG(-0.26, 0.36, 0.34);
  hands.r.add(v0 + 1050, 'mid', midG(-0.1, 0.22), false);
  hands.r.add(v0 + 1400, 'high', highG);
  const outG: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.42, 0.06, 0.24), DECK_PT, dir(F, 0.55, 0.7, 0.4), dir(F, 0.15, -0.1, 1), 30); };
  hands.l.add(v0 + 1400, 'out', outG);
  look(v0 + 800, aud);
  T.lean.to(v0, v0 + 400, 0);
  const hold = rr([1000, 1150]);
  hands.r.add(v0 + 1400 + hold, 'high', highG);
  hands.l.add(v0 + 1400 + hold, 'out', outG);
  ev.phases.reveal = span(v0, v0 + 1400 + hold);
  const total = tadaBow(hands, T, v0 + 1000, hold);
  ev.phases.bow = span(v0 + 1400 + hold, total);
  // the records: the deck (its frame, the spread, the pick's state) and the drawn card's frame in the right hand
  const path: number[][] = [];
  posts.push((tt, g, tot) => {
    if (!rowDue(path, tt, tot)) return;
    const d = deck(g);
    const F = handFrame(g, 'r');
    const cc = handPoint(g, 'r', CARD_PT).addScaledVector(F.fingers, K.h * 0.44);
    // (the card's back is away from the palm: its face, cf - cc, along the palm's normal)
    path.push([Math.round(tt), ...P3(d.c), ...P3(d.c.clone().add(d.n)), ...P3(d.c.clone().add(d.a)), ...P3(enc(d.c, d.n, spread.at(tt))), ...P3(enc(d.c, d.n, pick.at(tt))), ...P3(cc), ...P3(cc.clone().add(F.palm)), ...P3(cc.clone().addScaledVector(F.fingers, -1))]);
  });
  held.push({ object: 'cards', kind: 'mlb', side: 'l', t0: 0, t1: -1, path });
  return total;
}

/** A rabbit from a hat: the hat shown, the wand circled and tapped on the brim, the left hand into the hat, the rabbit lifted out by the ears, ta-da, a bow. */
function rabbitTrick(X: Ctx2, hands: Record<Side, HandKeys>, T: Tracks, look: (t: number, p: Vector3) => void, ev: MlbEvents, held: MlbHeldRec[], posts: PostFn[]): number {
  const { rr } = X;
  const Tb = MAGIC.table, H = MAGIC.hat;
  const hatC = V(Tb.x + H.dx, Tb.h, Tb.z + H.dz);
  const rim = hatC.clone().setY(Tb.h + H.crown);
  const aud = V(0, 1.55, 3.5);
  // the open hands over the hat ("nothing in it")
  const showG = (s: Side): GF => (g) => { const F = frameOf(g, 'chest'); const k = s === 'l' ? 1 : -1; return fnGoal(s, at(F, k * 0.22, -0.18, 0.36), PALM_PT, dir(F, k * 0.5, 0.25, 1), dir(F, -k * 0.15, 1, 0.1), 20); };
  // the wand: its tip at a point, pointing down-forward-left at the hat from the right
  const wandTip: HandPt = [WAND.butt[0] + WAND.axis[0] * WAND.len, WAND.butt[1] + WAND.axis[1] * WAND.len, WAND.butt[2] + WAND.axis[2] * WAND.len];
  const wandG = (p: Vector3, d: Vector3): GF => (g) => { const F = frameOf(g, 'chest'); return axisGoal('r', p, wandTip, WAND.axis, d, F.f, 0, 10); };
  const wd = V(0.28, -0.55, 0.62).normalize();
  // the flourish: the hand still up and to the right of the hat, the wand's tip circling over it (a turn of the wrist)
  const wandButt: HandPt = WAND.butt;
  const flButt = rim.clone().add(V(-0.17, 0.2, -0.12));
  const flourG = (t0: number, t1: number, turns: number): GF => (g, t) => {
    const a = clamp01((t - t0) / (t1 - t0)) * turns * Math.PI * 2;
    const tip = rim.clone().add(V(0.06 * Math.cos(a), 0.12 + 0.04 * Math.sin(a), 0.06 * Math.sin(a)));
    const F = frameOf(g, 'chest');
    return axisGoal('r', flButt, wandButt, WAND.axis, tip.sub(flButt).normalize(), F.f, 0, 10);
  };
  let t = 250;
  hands.l.add(t + 650, 'show', showG('l'));
  hands.r.add(t + 700, 'show', showG('r'));
  look(t, rim.clone());
  T.lean.to(t, t + 600, 6); T.hp.to(t, t + 500, 6);
  hands.l.add(t + 1250, 'show', showG('l'));
  hands.r.add(t + 1150, 'show', showG('r'));
  look(t + 800, aud);
  ev.phases.show = span(t, t + 1250);
  t += 1250;
  // the flourish: two circles of the tip over the hat
  hands.l.add(t + 450, 'side', (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.3, -0.25, 0.22), PALM_PT, dir(F, 0.4, -0.2, 1), dir(F, -0.2, 0.9, 0.2), 25); });
  const fl = flourG(t + 450, t + 450 + 8 * 105, 2);
  hands.r.add(t + 450, 'flourish', fl).add(t + 450 + 8 * 105, 'flourish', fl);
  look(t + 100, rim.clone());
  ev.phases.flourish = span(t, t + 450 + 8 * 105);
  t += 450 + 8 * 105;
  // three taps on the brim (the near side toward the magician's right)
  const brimPt = hatC.clone().setY(Tb.h + H.crown + 0.004).add(V(-H.r * 0.7, 0, -H.r * 0.7));
  const tapMs = rr([270, 300]);
  ev.pats = [];
  for (let q = 0; q < 3; q++) {
    const a = t + 200 + q * tapMs;
    hands.r.add(a, `up${q}`, wandG(brimPt.clone().add(V(0, 0.06, 0)), wd));
    hands.r.add(a + tapMs * 0.45, `tap${q}`, wandG(brimPt, wd));
    ev.pats.push(Math.round(a + tapMs * 0.45));
  }
  t += 200 + 3 * tapMs;
  hands.r.add(t, 'up', wandG(brimPt.clone().add(V(0, 0.06, 0)), wd));
  ev.phases.taps = span(t - 3 * tapMs, t);
  // the wand up and aside at the right shoulder; the left hand into the hat: over the opening, then in
  const wandUp: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, -0.3, -0.02, 0.25), PALM_PT, dir(F, -0.25, 0.85, 0.45), dir(F, 0.9, 0.0, 0.1), 20); };
  hands.r.add(t + 600, 'wandUp', wandUp);
  const inG = (dy: number): GF => () => fnGoal('l', hatC.clone().setY(rim.y + dy).add(V(0.01, 0, -0.025)), TIPS_PT, V(-0.08, -0.9, 0.42), V(-0.15, -0.35, -0.9), 30);
  hands.l.add(t + 550, 'over', inG(0.12));
  hands.l.add(t + 950, 'in', inG(-0.012));
  T.lean.to(t, t + 700, 14); T.dip.to(t, t + 700, 0.03); T.hp.to(t, t + 600, 14);
  look(t, rim.clone().add(V(0, -0.05, 0)));
  const grab = t + 1150;
  hands.l.add(grab, 'in', inG(-0.012));
  ev.phases.reach = span(t, grab);
  // lifted out by the ears, up high; ta-da with the wand raised the other side
  hands.l.add(grab + 450, 'lift', inG(0.2));
  const highL: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.3, 0.42, 0.3), TIPS_PT, dir(F, 0.2, 0.25, 1), dir(F, -0.1, -1, 0.1), 20); };
  const highR: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, -0.45, 0.33, 0.15), PALM_PT, dir(F, -0.6, 0.8, 0.2), dir(F, 0.1, -0.1, 1), 20); };
  hands.l.add(grab + 1100, 'high', highL);
  hands.r.add(grab + 1150, 'high', highR);
  T.lean.to(grab + 100, grab + 700, 0); T.dip.to(grab + 100, grab + 700, 0.012); T.hp.to(grab, grab + 500, 0);
  look(grab + 200, V(0.3, 1.9, 0.3));
  look(grab + 900, aud);
  hands.l.add(grab + 2300, 'high', highL);
  hands.r.add(grab + 2300, 'high', highR);
  ev.phases.lift = span(grab, grab + 1100);
  ev.phases.tada = span(grab + 1100, grab + 2300);
  // the bow: the rabbit brought in to the chest (held), the wand down
  const chestL: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.1, 0.08, 0.3), TIPS_PT, dir(F, -0.2, 0.1, 1), dir(F, 0.05, -1, 0.1), 20); };
  const total = tadaBow(hands, T, grab + 1900, 0, undefined, chestL);
  ev.phases.bow = span(grab + 2300, total);
  // the records: the table and hat; the wand per frame; the rabbit from the grab (by the ears in the left hand)
  held.push({ object: 'magictable', kind: 'mlb', side: 'l', t0: 0, t1: -1, path: [[0, ...P3(V(Tb.x, Tb.h, Tb.z)), ...P3(V(Tb.x, Tb.h + 1, Tb.z)), ...P3(V(Tb.x, Tb.h, Tb.z + 1)), ...P3(hatC)]] });
  const wpath: number[][] = [], rpath: number[][] = [];
  posts.push((tt, g, tot) => {
    if (!rowDue(wpath, tt, tot)) return;
    const b = handPoint(g, 'r', WAND.butt), ax = handDir(g, 'r', WAND.axis);
    wpath.push([Math.round(tt), ...P3(b), ...P3(b.clone().addScaledVector(ax, WAND.len))]);
    if (tt >= grab) {
      const top = handPoint(g, 'l', TIPS_PT).add(V(0, -0.005, 0));
      // (the rabbit hangs under the hand, its face to the audience; in the hat it never goes under the hat's floor)
      const yMin = Tb.h + 0.012 + MAGIC.rabbit.len;
      if (top.y < yMin) top.y = yMin;
      rpath.push([Math.round(tt), ...P3(top), ...P3(top.clone().add(V(0, -1, 0))), ...P3(top.clone().add(V(0, 0, 1)))]);
    }
  });
  held.push({ object: 'wand', kind: 'mlb', side: 'r', t0: 0, t1: -1, path: wpath });
  held.push({ object: 'rabbit', kind: 'mlb', side: 'l', t0: 0, t1: -1, path: rpath });
  return total;
}

/** A vanishing coin: shown front and back, a fake transfer to the left hand (kept in the right palm), the fist shaken and opened empty, produced from behind the right ear, ta-da, a bow. */
function coinTrick(X: Ctx2, hands: Record<Side, HandKeys>, T: Tracks, look: (t: number, p: Vector3) => void, ev: MlbEvents, held: MlbHeldRec[], posts: PostFn[]): number {
  const { rr } = X;
  const aud = V(0, 1.55, 3.5);
  /** The coin: 1 pinched in the right fingertips, 2 palmed in the right hand (hidden), 3 pinched again (produced). */
  const st = new Track(1);
  // shown: the right hand up in front, the palm to the audience, the coin at the fingertips; turned (the back shown)
  const showG = (turn: number, y = 0.12): GF => (g) => { const F = frameOf(g, 'chest'); const q = new Quaternion().setFromAxisAngle(F.u, turn * DEG); return fnGoal('r', at(F, -0.13, y, 0.36), COIN_PINCH, dir(F, -0.1, 1, 0.1), dir(F, 0.05, 0.05, 1).applyQuaternion(q), 20); };
  let t = 250;
  hands.r.add(t + 750, 'show', showG(0));
  look(t + 200, V(-0.13, 1.4, 0.4));
  T.hp.to(t, t + 500, 0);
  t += 750;
  hands.r.add(t + 400, 'show', showG(0));
  look(t + 300, aud);
  hands.r.add(t + 750, 'back', showG(150)).add(t + 1050, 'back', showG(150));
  hands.r.add(t + 1450, 'show', showG(0));
  ev.phases.show = span(250, t + 1450);
  t += 1450;
  // the fake transfer: the left palm up in front; the coin over it; the left closes (turned palm down) as the right goes away to the hip, the coin kept in its palm
  const lPalmG = (closed: number): GF => (g) => { const F = frameOf(g, 'chest'); const palm = dir(F, -0.05, 1, 0.1).lerp(dir(F, -0.4, -0.5, 0.75), closed).normalize(); return fnGoal('l', at(F, 0.06, -0.16 + 0.03 * closed, 0.3), PALM_PT, dir(F, -0.5, 0.05 + 0.5 * closed, 1), palm, 25); };
  hands.l.add(t + 450, 'palm', lPalmG(0));
  const overG: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, 0.03, -0.07, 0.31), COIN_PINCH, dir(F, 0.55, -0.6, 0.3), dir(F, 0.1, -0.6, -0.8).normalize(), 0); };
  hands.r.add(t + 500, 'over', overG);
  look(t + 100, V(0.05, 1.05, 0.35));
  const drop = t + 650;
  hands.r.add(drop, 'over', overG);
  hands.l.add(drop + 50, 'palm', lPalmG(0));
  hands.l.add(drop + 320, 'fist', lPalmG(1));
  st.to(drop + 150, drop + 151, 2);
  const hipG: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, -0.24, -0.42, 0.1), PALM_PT, dir(F, -0.1, -1, 0.25), dir(F, 0.9, 0.05, -0.1), 20); };
  hands.r.add(drop + 750, 'hip', hipG);
  ev.phases.transfer = span(t, drop + 750);
  // the fist forward and up, the eyes on it, a little shake
  const fistG = (dx: number, dy: number): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.14 + dx, 0.06 + dy, 0.4), PALM_PT, dir(F, -0.4, 0.4, 1), dir(F, -0.4, -0.5, 0.75), 25); };
  const k0 = drop + 350;
  hands.l.add(k0 + 550, 'fist', fistG(0, 0));
  for (let q = 1; q <= 4; q++) hands.l.add(k0 + 550 + q * 85, `sh${q}`, fistG(q % 2 ? 0.012 : -0.012, q % 2 ? 0.01 : -0.006), false);
  hands.l.add(k0 + 550 + 5 * 85 + 60, 'fist', fistG(0, 0));
  look(k0 + 250, V(0.14, 1.32, 0.4));
  T.lean.to(k0, k0 + 500, 4);
  const o0 = k0 + 550 + 5 * 85 + 260;
  ev.phases.fist = span(k0, o0);
  // opened: the palm turned to the audience, the fingers up and spread; empty; a look of surprise (the head back)
  const openG: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.2, 0.1, 0.4), PALM_PT, dir(F, 0.15, 1, 0.2), dir(F, -0.05, 0.05, 1), 25); };
  hands.l.add(o0 + 350, 'open', openG);
  hands.l.add(o0 + 1150, 'open', openG);
  look(o0 + 150, aud);
  T.hp.to(o0 + 100, o0 + 400, -6).to(o0 + 900, o0 + 1200, 0); T.lean.to(o0, o0 + 400, -2);
  ev.phases.open = span(o0, o0 + 1150);
  // the right hand up behind the right ear (clear of the head), the coin found there; out and up: ta-da
  // (the fingertips behind the right ear, reaching in and back past it, the wrist out in front of the shoulder)
  const earG = (out: number): GF => (g) => { const F = frameOf(g, 'chest'); return fnGoal('r', at(F, -0.12 - out, 0.32 - out * 0.3, -0.05 + out * 0.6), COIN_PINCH, dir(F, 0.4, 0.3, -0.85), dir(F, 0.6, -0.2, 0.5), -80); };
  const e0 = o0 + 600;
  hands.r.add(e0 + 300, 'nearEar', earG(0.07));
  hands.r.add(e0 + 650, 'ear', earG(0.015));
  st.to(e0 + 700, e0 + 701, 3);
  hands.r.add(e0 + 950, 'ear', earG(0.015));
  T.hy.to(e0 + 300, e0 + 650, 12).to(e0 + 950, e0 + 1300, 0); T.hr.to(e0 + 300, e0 + 650, 8).to(e0 + 950, e0 + 1300, 0);
  ev.phases.ear = span(e0, e0 + 950);
  const highG = showG(0, 0.33);
  hands.r.add(e0 + 1500, 'high', highG);
  const outL: GF = (g) => { const F = frameOf(g, 'chest'); return fnGoal('l', at(F, 0.45, 0.02, 0.2), PALM_PT, dir(F, 0.7, 0.3, 0.6), dir(F, 0, 1, 0.1), 30); };
  hands.l.add(e0 + 1500, 'out', outL);
  look(e0 + 1000, V(-0.13, 1.7, 0.4));
  look(e0 + 1600, aud);
  const hold = rr([1100, 1250]);
  hands.r.add(e0 + 1500 + hold, 'high', highG);
  hands.l.add(e0 + 1500 + hold, 'out', outL);
  ev.phases.produce = span(e0 + 950, e0 + 1500 + hold);
  const total = tadaBow(hands, T, e0 + 1100, hold);
  ev.phases.bow = span(e0 + 1500 + hold, total);
  const path: number[][] = [];
  posts.push((tt, g, tot) => {
    if (!rowDue(path, tt, tot)) return;
    const s = st.at(tt);
    const F = handFrame(g, 'r');
    const c = handPoint(g, 'r', s > 1.5 && s < 2.5 ? COIN_PALM : COIN_PINCH);
    path.push([Math.round(tt), ...P3(c), ...P3(c.clone().add(F.palm)), ...P3(c.clone().add(F.fingers)), ...P3(enc(c, F.palm, s))]);
  });
  held.push({ object: 'coin', kind: 'mlb', side: 'r', t0: 0, t1: -1, path });
  return total;
}
