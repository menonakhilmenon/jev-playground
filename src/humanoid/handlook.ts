// Looking at something held in the hand (docs/handlook.md): "check your watch impatiently", "check the time", "look at
// your phone", "scroll through your phone", "read a book", "look at your hands".
//
// Why: the library has no arm pose that brings a hand up in front of the eyes. For a watch check the router picked
// cross_chest (s2801: arms crossed, head down), hand_on_hip (s2802) or a custom "hand at the belly" (s2803); the head
// was a canned look_down whatever the hand did, so the gaze never met the wrist; impatience was a word in the script
// (no repeated glances, no sigh, no foot tap). A phone / book / the hands got reach_forward, cross_chest or clap picks.
//
// The run of the decision's standing beats from the first look is staged here, solved per frame:
//   - the hand(s) on a target in the chest frame (floorreach.solveArm, one swivel for the run so the elbow never
//     flips): watch = the forearm across the front of the body at lower-chest height, elbow bent ~95 deg, the back of
//     the wrist (the watch face) turned up toward the eyes; phone = the phone hand ~30-35 cm from the eyes at chest
//     height, the palm (the phone's back) toward the face; book = both hands on the outer edges of an implied open
//     book at chest height facing the reader; hands = both hands in front, palms up (turned over in the hold);
//   - the head aimed at the held thing from the eyes (neck / head split, the eyes take the last ~25% of the pitch);
//     the sample-time gaze pass (applyHandLookGaze) puts the eyes on it exactly;
//   - impatience (a watch, impatient words): quick glances at the wrist with looks off to the side between them
//     (at least three looks), one sigh (shoulders up and down, the chest lifting then sinking), and a foot tapping
//     from the first look away. A plain watch check: up, a brief hold, down. A book's hold reads lines (the gaze
//     sweeps along them) and turns a page; the hands turn over; a looked-at phone holds.
// Played raw (a real-motion window); the phone and the book are drawn in the hand (props.ts heldLayer, clip.held).
// Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName, Tempo } from './types.js';
import { DEG, clampEuler, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { solveArm, type HandTarget } from './floorreach.js';
import { legCycleAt, type LegCycle } from './legcycle.js';
import { slerpEuler } from './motionlib/adapt.js';
import { JOINTS } from './types.js';
import { phoneScreenOf } from './props.js';

/** false = the old behaviour (the beat's picks; env HUMANOID_HANDLOOK=0). */
export const HANDLOOK_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_HANDLOOK !== '0' };

export type HandLookKind = 'watch' | 'phone' | 'book' | 'hands';
export interface HandLookSpec {
  kind: HandLookKind;
  /** The watch arm / the phone hand (book / hands: both). */
  side: 'l' | 'r';
  impatient: boolean;
  /** Scrolling a phone (the thumb flicks). */
  scroll: boolean;
}

// ---------- words ----------
const WATCH_RE = /\b(?:your|his|her|their|my|a|the|wrist|own)\s*watch(?:es)?\b|\bwristwatch\w*|\b(?:check\w*|look\w* at|glanc\w* at|peek\w* at|tell\w*|see)\s+(?:the\s+)?time\b|\bwhat time it is\b/;
const PHONE_RE = /\b(?:phone|smartphone|cell ?phone|mobile|iphone)\b|\btext(?:s|ing)?\b(?! (?:to|from))|\bsend(?:s|ing)? a text\b/;
const NOT_PHONE = /\b(?:on the phone|phone call|call\w*|talk\w*|answer\w*|rings?|ringing|dial\w*|ear|throw\w*|toss\w*|drop\w*|smash\w*|hand\w* (?:over|it)|selfie)\b/;
const NOT_HELD = /\b(?:throw\w*|threw|toss\w*|drop\w*|kick\w*|slam\w*|hand\w* (?:over|out)|giv\w*|carr\w*|pick\w* up|shelv\w*|stack\w*|book (?:a|an|the) (?:flight|room|table|ticket|trip))\b/;
const BOOK_RE = /\bread(?:s|ing)?\b(?! (?:the room|the crowd|my mind|your mind|his mind|her mind|lips|out loud|aloud))|\b(?:a|the|his|her|their|your|my|an open|open) (?:book|novel|magazine|newspaper|paperback)\b|\bturn\w* (?:the )?pages?\b|\bflip\w* through\b(?! (?:your |the |a )?phone)/;
const HANDS_RE = /\b(?:look\w*|star\w*|gaz\w*|examin\w*|inspect\w*|stud\w*|peer\w*|glanc\w*)\s+(?:down\s+)?(?:at\s+)?(?:your|his|her|their|my|the|both)?\s*(?:own\s+)?(?:hands|palms)\b/;
const IMPATIENT_RE = /\bimpatien\w*|\brestless\w*|\bannoy\w*|\birritat\w*|\bfrustrat\w*|\bexasperat\w*|\bhurr(?:y|ied|ying)\b|\brunning late\b|\blate\b|\bwaiting\b|\bfidget\w*|\bdrum\w* (?:his|her|their|your)? ?fingers\b|\btap\w* (?:your|his|her|their|a)? ?(?:foot|feet)\b/;
const SCROLL_RE = /\bscroll\w*|\bswip\w*|\btext\w*|\btyp\w*|\bbrows\w*/;

/** The hand-look a prompt names, or undefined. */
export function handLookOf(text: string, hand?: string): HandLookSpec | undefined {
  const s = (text ?? '').toLowerCase();
  let kind: HandLookKind | undefined;
  if (HANDS_RE.test(s)) kind = 'hands';
  else if (WATCH_RE.test(s)) kind = 'watch';
  else if (PHONE_RE.test(s) && !NOT_PHONE.test(s)) kind = 'phone';
  else if (BOOK_RE.test(s) && !NOT_HELD.test(s)) kind = 'book';
  if (!kind) return undefined;
  const named = /\bleft (?:wrist|hand|arm)\b/.test(s) ? 'l' : /\bright (?:wrist|hand|arm)\b/.test(s) ? 'r' : undefined;
  // a watch is worn on the left wrist; a phone is in the dominant (default right) hand
  const side: 'l' | 'r' = named ?? (kind === 'watch' ? (hand === 'left' ? 'r' : 'l') : hand === 'left' ? 'l' : 'r');
  return { kind, side, impatient: kind === 'watch' && IMPATIENT_RE.test(s), scroll: kind === 'phone' && SCROLL_RE.test(s) };
}

/**
 * Texting on a walk (outdoor.ts stages it, docs/outdoor.md): this file's texting / phone words (PHONE_RE, not a call)
 * with a walk in the words ("text while walking", "walk while texting", "texting and walking down the street", "walk
 * and scroll through your phone"). The standing texting ("text a friend", "scroll through your phone") stays here.
 * Left alone: a walk to / over to / away from the phone, a phone call on the way, a run. `at`: where the words start
 * (the earliest of the phone and the walk), `one`: one-handed.
 */
const WALK_W = /\bwalk(?:s|ed|ing)?\b|\bstroll(?:s|ed|ing)?\b|\bwander(?:s|ed|ing)?\b|\bcommut\w*|\bon the (?:go|move)\b|\bwhile moving\b/;
const NOT_TEXTWALK = /\bwalk\w* (?:over |up |back )?(?:to|toward|towards|away from|into|past) (?:the |your |his |her |their |a |my )?(?:phone|mobile|cell)\b|(?:^|\b(?:to|and|then|or)\s)phone (?:a|her|him|them|your|my|his|their|someone|somebody)\b|\bwalkie[- ]talkie\w*\b|\b(?:run|runs|running|ran|jog\w*|sprint\w*|danc\w*|sit\w*|seated|ride|riding|rode|driv\w*)\b|\bwalk(?:s|ed|ing)? (?:the|a|my|your|his|her) (?:dog|puppy)\b/;
export function textWalkOf(text: string): { at: number; one: boolean } | undefined {
  const s = (text ?? '').toLowerCase();
  if (!WALK_W.test(s) || !PHONE_RE.test(s) || NOT_PHONE.test(s) || NOT_TEXTWALK.test(s) || HANDS_RE.test(s) || WATCH_RE.test(s)) return undefined;
  return { at: Math.min(s.search(PHONE_RE), s.search(WALK_W)), one: /\b(?:one|single)[- ]hand(?:ed)?\b|\bwith one hand\b|\bin one hand\b/.test(s) };
}

interface BeatLike { beatIndex: number; root?: string; hand?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string; body?: Partial<Record<string, string>> }[] } }

export type HandLookRole = 'look' | 'away' | 'drop';
export interface HandLookBeat {
  beatIndex: number;
  role: HandLookRole;
  /** The words tap a foot / sigh. */
  tap?: boolean; sigh?: boolean;
  /** The words tap the watch face (the free hand's fingertip taps it). */
  tapWatch?: boolean;
  budgetMs?: number;
  tempo?: Tempo | string;
}
export interface HandLookRun { spec: HandLookSpec; beats: HandLookBeat[] }

const OBJ_W: Record<HandLookKind, RegExp> = {
  watch: /\bwatch\w*|\bwrist\w*|\btime\b|\bforearm\b/,
  phone: /\bphone\b|\bscreen\b|\bscroll\w*|\bswip\w*|\btext\w*|\btyp\w*|\bmessages?\b|\bthumb\w*/,
  book: /\bbook\b|\bpages?\b|\bread\w*|\blines?\b|\bnovel\b|\bmagazine\b|\bparagraph\b|\bchapter\b/,
  hands: /\bhands?\b|\bpalms?\b|\bfingers?\b/,
};
const DROP_W = /\b(?:lowers?|lowering|drops?|dropping|puts?|putting|tucks?|tucking|pockets?|pocketing|stows?|closes?|closing|shuts?|shutting|lets?|letting|slips?)\b[^.;]{0,30}\b(?:arms?|hands?|wrists?|phone|book|it|away|down|sides?|pocket)\b|\bback (?:to|at) (?:the |his |her |their |your )?sides?\b|\barms? (?:fall|drop)\w*|\bclos\w* the book\b/;
const AWAY_W = /\blook\w* (?:up|away|around|off|over|out|ahead|left|right|about)\b|\bglanc\w* (?:up|away|around|off|over|left|right|toward|towards|at the door)\b|\bscan\w*|\bsearch\w*|\bpeer\w* (?:around|down the)|\bsighs?\b|\bexhal\w*|\bhuff\w*|\bgroan\w*|\broll\w* (?:the |his |her |their |your )?eyes\b|\bshak\w* (?:the |his |her |their |your )?head\b|\bshifts?\b|\bpac\w*/;
/** A look away from the thing (scanning / searching the page is still reading it). */
const LOOK_OFF_W = /\blook\w* (?:up|away|around|off|over|out|ahead|left|right|about)\b|\bglanc\w* (?:up|away|around|off|over|left|right|toward|towards|at the door)\b/;
const TAP_W = /\btap\w*\b(?:\s+[\w']+){0,4}?\s+(?:foot|feet|toes?|heels?)\b|\b(?:foot|toe)[- ]?tap\w*|\bimpatient tap\b|\btaps? (?:the )?(?:floor|ground)\b/;
const TAPWATCH_W = /\b(?:tap\w*|drum\w*|flick\w*|knock\w*)\b[^.;]{0,25}\b(?:watch|wrist|face|dial)\b|\b(?:watch|wrist)\b[^.;]{0,12}\btap\w*/;
const SIGH_W = /\bsigh\w*|\bexhal\w*|\bhuff\w*|\bpuff\w* (?:out )?(?:the |his |her |their )?cheeks\b/;
const STAND_LEGS = new Set(['stand', 'stand_wide', 'march', 'weight_left', 'weight_right', 'tiptoe', 'step_left_forward', 'step_right_forward']);

const wordsOf = (d: { plan: PlanLike }, b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();

/**
 * The hand-look run of a decision: from the first standing beat on the spot to the last one before a beat that steps
 * or leaves the standing legs; each beat's role from its words (it looks at the thing, looks off / sighs, or lowers it).
 */
export function handLookRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): HandLookRun | undefined {
  if (!HANDLOOK_STAGING.on) return undefined;
  if (!handLookOf(d.prompt) || !d.plan) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  if (!beats.length) return undefined;
  const hand = beats.map((b) => b.hand ?? d.plan.script?.beats[b.beatIndex]?.dominantHand).find((h) => h === 'left' || h === 'right');
  const spec = handLookOf(d.prompt, hand);
  if (!spec) return undefined;
  const standing = (b: BeatLike) => (b.root ?? 'stay') === 'stay' && (STAND_LEGS.has(b.poses?.legs ?? 'stand') || /^c_/.test(b.poses?.legs ?? ''));
  if (!standing(beats[0])) return undefined;
  const ws = beats.map((b) => wordsOf(d, b));
  // the watch arm the beats name ("raises the left wrist")
  if (spec.kind === 'watch' && !/\b(?:left|right) (?:wrist|hand|arm)\b/.test(d.prompt.toLowerCase())) {
    const n = ws.map((w) => /\b(left|right) (?:wrist|forearm)\b/.exec(w)?.[1]).find(Boolean);
    if (n) spec.side = n === 'left' ? 'l' : 'r';
  }
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const out: HandLookBeat[] = [];
  let looked = false;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i], w = ws[i];
    if (!standing(b)) break;
    let role: HandLookRole;
    const obj = OBJ_W[spec.kind].test(w);
    if (looked && DROP_W.test(w) && !/\b(?:raises?|lifts?|brings?) (?:the |his |her |their |your )?(?:left |right )?(?:wrist|arm|hand|phone|book)\b/.test(w)) role = 'drop';
    else if (obj && !(LOOK_OFF_W.test(w) && !/\b(?:back|again|down|at)\b/.test(w))) role = 'look';
    else if (looked && AWAY_W.test(w)) role = 'away';
    else role = looked && spec.impatient ? 'away' : 'look';
    if (role === 'look') looked = true;
    out.push({ beatIndex: b.beatIndex, role, budgetMs: budget(b), tempo: b.tempo, ...(TAP_W.test(w) ? { tap: true } : {}), ...(SIGH_W.test(w) ? { sigh: true } : {}), ...(spec.kind === 'watch' && role === 'look' && TAPWATCH_W.test(w) ? { tapWatch: true } : {}) });
    if (role === 'drop' && spec.kind !== 'watch') break;
  }
  if (!out.length || !out.some((b) => b.role === 'look')) return undefined;
  return { spec, beats: out };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them (legs: the foot tap). */
export function handLookParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- geometry ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
/** The eye point in the head frame (between the eyes). */
export const EYE: [number, number, number] = [0, 0.1, 0.06];

/**
 * Hand targets (chest frame offsets from the chest joint, the chest's right / up / forward axes; m): the numbers.
 *   watch: the wrist joint 3-4 cm to the watch side of the midline at lower-chest height (~1.28 m on the 1.75 m figure),
 *          30 cm in front; the fingers across the body; the back of the wrist toward the eyes
 *   phone: the palm ~10 cm under the shoulder line, 30 cm in front, near the midline (~32 cm from the eyes)
 *   book:  the book's centre 33 cm in front at chest height, tilted to face the eyes; hands 13 cm out on its edges
 *   hands: palms 9 cm either side of the midline, 32 cm in front, at lower-chest height
 */
export const HANDLOOK = {
  watch: { x: 0.035, y: 0.03, z: 0.3 },
  phone: { x: 0.035, y: 0.075, z: 0.33 },
  book: { y: 0.045, z: 0.33, half: 0.13 },
  hands: { x: 0.09, y: 0.01, z: 0.33 },
  /** The eyes take this share of the gaze pitch (max deg); the head the rest. */
  eyeShare: 0.3, eyeMax: 15,
  /** Chest pitch (deg, forward) while looking. */
  lean: { watch: 2, phone: 5, book: 4, hands: 4 } as Record<HandLookKind, number>,
};

interface Frame { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
function chestFrame(g: FkResult): Frame {
  return { o: g.pos.chest.clone(), r: V(1, 0, 0).applyQuaternion(g.rot.chest), u: V(0, 1, 0).applyQuaternion(g.rot.chest), f: V(0, 0, 1).applyQuaternion(g.rot.chest) };
}
const at = (F: Frame, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Frame, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();

/** The eye point of a posed body. */
export function eyeOf(g: FkResult): Vector3 {
  return V(...EYE).applyQuaternion(g.rot.head).add(g.pos.head);
}

/** The back of the wrist (left-hand convention: the palm faces local -X, so the dorsum is +X; mirrored for the right). */
export function dorsumOf(g: FkResult, s: 'l' | 'r'): Vector3 {
  return V(k_(s), 0, 0).applyQuaternion(g.rot[`${s}_wrist`]).normalize();
}
/** The palm normal of a hand. */
export function palmOf(g: FkResult, s: 'l' | 'r'): Vector3 {
  return dorsumOf(g, s).negate();
}
/** The palm centre of a hand (face.ts PALM). */
export function palmPoint(g: FkResult, s: 'l' | 'r'): Vector3 {
  return V(0, -0.06, 0.005).applyQuaternion(g.rot[`${s}_wrist`]).add(g.pos[`${s}_wrist`]);
}

/** The hand targets of a look (character frame) on a body whose trunk is posed; `p` = page-turn / palm-flip progress. */
function handTargetsOf(spec: HandLookSpec, g: FkResult, opts: { turn?: number; flip?: number; eye: Vector3 }): HandTarget[] {
  const F = chestFrame(g);
  const s = spec.side, k = k_(s);
  if (spec.kind === 'watch') {
    const w = at(F, k * HANDLOOK.watch.x, HANDLOOK.watch.y, HANDLOOK.watch.z);
    // the fingers across the body (a little up and forward); the back of the wrist toward the eyes
    const fingers = dir(F, -k, 0.1, 0.2);
    const dorsum = opts.eye.clone().sub(w).normalize();
    const palm = dorsum.negate();
    return [{ side: s, point: w.clone().addScaledVector(fingers, 0.06), at: 'palm', fingers, palm }];
  }
  if (spec.kind === 'phone') {
    const p = at(F, -k * HANDLOOK.phone.x, HANDLOOK.phone.y, HANDLOOK.phone.z);
    const toEye = opts.eye.clone().sub(p).normalize();
    // the phone's long axis up its plane, away from the eyes, tilted a little to the free side
    const up = dir(F, k * 0.15, 1, 0.25);
    const fingers = up.addScaledVector(toEye, -up.dot(toEye)).normalize();
    return [{ side: s, point: p, at: 'palm', fingers, palm: toEye }];
  }
  const C = spec.kind === 'book' ? at(F, 0, HANDLOOK.book.y, HANDLOOK.book.z) : at(F, 0, HANDLOOK.hands.y, HANDLOOK.hands.z);
  const n = opts.eye.clone().sub(C).normalize();
  const across = F.r.clone().addScaledVector(n, -F.r.dot(n)).normalize();
  const upB = new Vector3().crossVectors(across, n).negate().normalize();
  if (spec.kind === 'book') {
    // the palms behind the book's outer edges, the fingers up its back toward the spine (the page turn: the right
    // hand over the top of the right page to the spine and back)
    return (['l', 'r'] as const).map((sd) => {
      const kk = k_(sd);
      const edge = C.clone().addScaledVector(across, kk * HANDLOOK.book.half).addScaledVector(n, -0.025).addScaledVector(upB, -0.02);
      let point = edge, fingers = upB.clone().multiplyScalar(0.8).addScaledVector(across, -kk * 0.55).normalize();
      let palm = n.clone();
      const tu = sd === 'r' ? opts.turn ?? 0 : 0;
      if (tu > 0) {
        // the turning hand lifts the page corner and carries it over to the spine (out along the arc, then back)
        const a = Math.sin(Math.PI * tu);
        const x = kk * HANDLOOK.book.half * (1 - 0.9 * a);
        point = C.clone().addScaledVector(across, x).addScaledVector(n, 0.03 + 0.07 * a).addScaledVector(upB, 0.02 + 0.05 * a);
        fingers = upB.clone().multiplyScalar(0.5).addScaledVector(across, -kk * 0.8).normalize();
        palm = n.clone().negate().lerp(n, 1 - a).normalize();
        if (palm.lengthSq() < 0.5) palm = upB.clone().negate();
      }
      return { side: sd, point, at: 'palm' as const, fingers, palm };
    });
  }
  // hands: palms up (toward the eyes), the fingers forward and a little out; turned over (palms down) by `flip`
  const fl = opts.flip ?? 0;
  return (['l', 'r'] as const).map((sd) => {
    const kk = k_(sd);
    const point = C.clone().addScaledVector(F.r, kk * HANDLOOK.hands.x).addScaledVector(F.u, 0.03 * Math.sin(Math.PI * fl));
    const fingers = dir(F, kk * 0.25, 0.2, 1);
    const up = n.clone().addScaledVector(fingers, -n.dot(fingers)).normalize();
    // (turning over: the palm rolls about the fingers, outward first)
    const side = new Vector3().crossVectors(fingers, up).multiplyScalar(kk);
    const ang = Math.PI * fl;
    const palm = up.clone().multiplyScalar(Math.cos(ang)).addScaledVector(side, Math.sin(ang)).normalize();
    return { side: sd, point, at: 'palm' as const, fingers, palm };
  });
}

/** A hand target with its fingers turned `deg` about the palm normal (the grip's roll: the wrist's range is limited). */
function rollTarget(t: HandTarget, deg: number): HandTarget {
  if (!deg) return t;
  return { ...t, fingers: t.fingers.clone().applyQuaternion(new Quaternion().setFromAxisAngle(t.palm.clone().normalize(), deg * DEG)) };
}

/** The point the eyes rest on (character frame): the watch face, the phone screen, the book's page, between the hands. */
export function lookPointOf(spec: HandLookSpec, g: FkResult, scan = 0): Vector3 {
  const s = spec.side;
  if (spec.kind === 'watch') return g.pos[`${s}_wrist`].clone().addScaledVector(dorsumOf(g, s), 0.025);
  if (spec.kind === 'phone') return palmPoint(g, s).addScaledVector(palmOf(g, s), 0.02).add(V(0, -0.01, 0).applyQuaternion(g.rot[`${s}_wrist`]).multiplyScalar(-3));
  const l = palmPoint(g, 'l'), r = palmPoint(g, 'r');
  const mid = l.clone().add(r).multiplyScalar(0.5);
  if (spec.kind === 'book') {
    // the page: the line being read (scan: -1 = the left page's start, 1 = the right page's end)
    const across = l.clone().sub(r).normalize();
    return mid.addScaledVector(across, -0.09 * scan).add(V(0, 0.03, 0));
  }
  return mid;
}

/** Head + neck aimed so the face points at `target` from the eyes (the eyes take `eyeShare` of the pitch). */
export function aimHead(j: JointPose, target: Vector3, eyeShare = HANDLOOK.eyeShare): { neck: Euler; head: Euler; err: number } {
  let neck: Euler = [0, 0, 0], head: Euler = [0, 0, 0];
  let pitch = 0, yaw = 0;
  for (let it = 0; it < 4; it++) {
    const g = fkFull({ ...j, neck, head } as JointPose, ZERO);
    const eye = eyeOf(g);
    // the direction in the chest frame (the neck's parent), from the current eye point
    const d = target.clone().sub(eye).applyQuaternion(g.rot.chest.clone().invert()).normalize();
    const p = Math.atan2(-d.y, Math.max(0.05, Math.hypot(d.x, d.z))) / DEG;
    const y = Math.atan2(d.x, Math.max(0.05, d.z)) / DEG;
    if (it === 0) { pitch = p; yaw = y; } else { pitch += p - curPitch(g, j); yaw += y - curYaw(g); }
    const ph = pitch - Math.min(HANDLOOK.eyeMax, Math.max(0, eyeShare * pitch));
    neck = clampEuler('neck', [0.45 * ph, 0.4 * yaw, 0]);
    head = clampEuler('head', [0.55 * ph, 0.6 * yaw, 0]);
  }
  const g = fkFull({ ...j, neck, head } as JointPose, ZERO);
  const fwd = V(0, 0, 1).applyQuaternion(g.rot.head);
  const want = target.clone().sub(eyeOf(g)).normalize();
  return { neck, head, err: Math.acos(Math.max(-1, Math.min(1, fwd.dot(want)))) / DEG };
  function curPitch(gg: FkResult, _j: JointPose): number {
    const fw = V(0, 0, 1).applyQuaternion(gg.rot.head).applyQuaternion(gg.rot.chest.clone().invert());
    const eyeD = Math.atan2(-fw.y, Math.hypot(fw.x, fw.z)) / DEG;
    // the face direction plus the eyes' share = the gaze pitch reached
    return eyeD + Math.min(HANDLOOK.eyeMax, Math.max(0, eyeShare * pitch));
  }
  function curYaw(gg: FkResult): number {
    const fw = V(0, 0, 1).applyQuaternion(gg.rot.head).applyQuaternion(gg.rot.chest.clone().invert());
    return Math.atan2(fw.x, fw.z) / DEG;
  }
}

/** Eye angles [yaw (+ left), pitch (+ down)] (deg, head frame) that put the gaze on `target`, clamped to the eyes' range. */
export function eyesToward(g: FkResult, target: Vector3): [number, number] {
  const d = target.clone().sub(eyeOf(g)).applyQuaternion(g.rot.head.clone().invert()).normalize();
  const yaw = Math.atan2(d.x, Math.max(0.05, d.z)) / DEG, pitch = Math.atan2(-d.y, Math.max(0.05, Math.hypot(d.x, d.z))) / DEG;
  const c = (v: number, m: number) => Math.round(Math.max(-m, Math.min(m, v)) * 10) / 10 + 0;
  return [c(yaw, 18), c(pitch, 15)];
}

// ---------- the routine ----------
/** A parameter track: values at times, smoothstep between consecutive points. */
class Track {
  pts: [number, number][];
  constructor(v0: number) { this.pts = [[0, v0]]; }
  get last(): number { return this.pts[this.pts.length - 1][1]; }
  /** Move to `v` over [t0, t1] (holds the current value until t0). */
  to(t0: number, t1: number, v: number): void {
    const lt = this.pts[this.pts.length - 1][0];
    const a = Math.max(t0, lt);
    if (a > lt) this.pts.push([a, this.last]);
    this.pts.push([Math.max(a + 1, t1), v]);
  }
  at(t: number): number {
    const p = this.pts;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) {
      if (t <= p[i][0]) {
        const [ta, va] = p[i - 1], [tb, vb] = p[i];
        return va + (vb - va) * ss((t - ta) / (tb - ta));
      }
    }
    return p[p.length - 1][1];
  }
}

export interface HandLookKey { tMs: number; joints: JointPose; beatIndex: number; kind: 'pose' | 'hold'; shoulders?: [number, number] }
export interface HandLookRoutine {
  keys: HandLookKey[];
  durationMs: number;
  /** Each beat's window (ms from the run's start). */
  beatMs: Map<number, [number, number]>;
  /** Windows with the gaze on the held thing (ms from the run's start). */
  gazeMs: [number, number][];
  /** The run (ms from its start): outside the gaze windows the eyes follow the head (not the lively layer's target). */
  runMs: [number, number];
  /** The held thing is up (ms from the run's start: raise start, lower end; -1 = to the end). */
  upMs: [number, number];
  /** Event counts (for the metrics / tests): looks at the thing, looks off, foot taps, sighs, page turns. */
  counts: { looks: number; aways: number; taps: number; sighs: number; turns: number };
}
export interface HandLookInput { run: HandLookRun; from: JointPose; rest: JointPose; seed?: number }

const TEMPO_K: Record<string, number> = { snappy: 0.85, normal: 1, slow: 1.2 };
/** Durations (ms, at normal tempo). */
export const HANDLOOK_MS = {
  raise: { watch: 520, phone: 650, book: 750, hands: 650 } as Record<HandLookKind, number>,
  lower: 520,
  /** A plain watch check's hold; an impatient glance's hold. */
  watchHold: 1000, glance: 520,
  /** A look off (head move, hold) between impatient glances; a long one (the arm down). */
  offMove: 260, offHold: 620, offLong: 1000,
  /** Foot tap period (impatient tapping is quicker than tapping to music). */
  tapMs: 390,
  /** The sigh: inhale (shoulders up), exhale (down, the chest sinks). */
  sighIn: 520, sighOut: 700,
  /** Book: one page turn; the reading sweep along a line. */
  turn: 900, line: 1500,
  /** Hands: the turn over. */
  flip: 800,
  /** Minimum hold at the thing for phone / book / hands beats. */
  holdMin: 1100,
} as const;

const ARMS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const FRAME_MS = 1000 / 30;
const LEGS: JointName[] = ['l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'];

function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export function handLookRoutine(inp: HandLookInput): HandLookRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 13);
  const sides: ('l' | 'r')[] = spec.kind === 'book' || spec.kind === 'hands' ? ['l', 'r'] : [spec.side];
  // tracks: up (the hand(s) raised), look (the gaze on the thing), the look-off target, sigh, tap, page turn, scan, flip
  const up = new Track(0), look = new Track(0), offY = new Track(0), offP = new Track(0), sigh = new Track(0), tapE = new Track(0), turn = new Track(0), scan = new Track(0), flip = new Track(0), tapW = new Track(0);
  /** Watch-face taps (the free fingertip): start times. */
  const faceTaps: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  const gazeMs: [number, number][] = [];
  const counts = { looks: 0, aways: 0, taps: 0, sighs: 0, turns: 0 };
  /** Reading time since the last page turn (book). */
  let sinceTurn = 0;
  let t = 0, isUp = false, upStart = -1, upEnd = -1, gazeStart = -1, sighed = false, tapOn = -1, offSide = R() < 0.5 ? 1 : -1;
  const tk = (b: HandLookBeat) => TEMPO_K[b.tempo ?? 'normal'] ?? 1;
  const gazeOn = (t0: number) => { if (gazeStart < 0) gazeStart = t0; };
  const gazeOff = (t1: number) => { if (gazeStart >= 0) { gazeMs.push([gazeStart, t1]); gazeStart = -1; } };
  const raise = (b: HandLookBeat) => {
    const d = HANDLOOK_MS.raise[spec.kind] * tk(b);
    if (!isUp) {
      up.to(t, t + d, 1);
      // the eyes / head go down with the hand and arrive just before it
      look.to(t + 0.12 * d, t + 0.92 * d, 1);
      offY.to(t, t + 0.9 * d, 0); offP.to(t, t + 0.9 * d, 0);
      if (upStart < 0) upStart = t;
      gazeOn(t + 0.5 * d);
      isUp = true;
      t += d;
    } else {
      // the hand is up: the head comes back to it
      const dd = HANDLOOK_MS.offMove * tk(b);
      look.to(t, t + dd, 1);
      offY.to(t + dd, t + dd + 1, 0); offP.to(t + dd, t + dd + 1, 0);
      gazeOn(t + 0.5 * dd);
      t += dd;
    }
    counts.looks++;
  };
  const lower = (b: HandLookBeat, headAway: boolean) => {
    const d = HANDLOOK_MS.lower * tk(b);
    if (!isUp) return;
    up.to(t, t + d, 0);
    look.to(t, t + 0.6 * d, 0);
    gazeOff(t + 0.3 * d);
    if (headAway) { offY.to(t, t + d, offSide * (18 + 14 * R())); offP.to(t, t + d, -2); }
    else { offY.to(t, t + d, 0); offP.to(t, t + d, 0); }
    upEnd = t + d;
    isUp = false;
    t += d;
  };
  /** A look off to the side (`keepUp`: the hand stays up, a quick one). */
  const away = (b: HandLookBeat, hold: number, keepUp: boolean) => {
    const d = HANDLOOK_MS.offMove * tk(b);
    offSide = -offSide;
    const yaw = offSide * (28 + 24 * R()), pitch = -4 - 6 * R();
    if (keepUp || !isUp) {
      look.to(t, t + d, 0);
      gazeOff(t + 0.4 * d);
      offY.to(t, t + d, yaw); offP.to(t, t + d, pitch);
      t += d;
    } else {
      lower(b, false);
      offY.to(t - HANDLOOK_MS.lower * tk(b) * 0.5, t, yaw); offP.to(t - HANDLOOK_MS.lower * tk(b) * 0.5, t, pitch);
    }
    // the head drifts on (a second fixation further round) in a long look off
    if (hold > 900) { offY.to(t + 0.45 * hold, t + 0.45 * hold + d, yaw * 0.55 - offSide * 6); }
    counts.aways++;
    t += hold;
  };
  const doSigh = (t0: number, kk: number) => {
    if (sighed) return;
    sighed = true;
    counts.sighs++;
    sigh.to(t0, t0 + HANDLOOK_MS.sighIn * kk, 1);
    sigh.to(t0 + HANDLOOK_MS.sighIn * kk + 80, t0 + (HANDLOOK_MS.sighIn + 80 + HANDLOOK_MS.sighOut) * kk, -0.6);
    sigh.to(t0 + (HANDLOOK_MS.sighIn + 80 + HANDLOOK_MS.sighOut) * kk + 200, t0 + (HANDLOOK_MS.sighIn + 80 + HANDLOOK_MS.sighOut) * kk + 900, 0);
  };
  const startTap = (t0: number) => { if (tapOn < 0) { tapOn = t0; tapE.to(t0, t0 + 250, 1); } };

  // ---- the event plan ----
  const beats = run.beats.map((b) => ({ ...b }));
  if (spec.kind === 'watch') {
    // a watch check ends with the arm down
    const last = beats[beats.length - 1];
    if (last.role !== 'drop') (last as HandLookBeat & { thenDrop?: boolean }).thenDrop = true;
  }
  // impatient: at least three glances at the wrist (the longest look beat is split: look, look off, look again)
  const looksPlanned = beats.filter((b) => b.role === 'look').length;
  const extra = new Map<number, number>();
  if (spec.impatient) {
    let need = Math.max(0, 3 - looksPlanned - beats.filter((b) => b.role === 'away').length);
    const lookBeats = beats.filter((b) => b.role === 'look').sort((a, b) => (b.budgetMs ?? 1500) - (a.budgetMs ?? 1500));
    for (let i = 0; need > 0; i = (i + 1) % lookBeats.length, need--) extra.set(lookBeats[i].beatIndex, (extra.get(lookBeats[i].beatIndex) ?? 0) + 1);
  }
  for (let bi = 0; bi < beats.length; bi++) {
    const b = beats[bi] as HandLookBeat & { thenDrop?: boolean };
    const t0 = t;
    const kk = tk(b);
    const budget = b.budgetMs ?? 1600;
    if (b.role === 'look') {
      // impatient: a look off between two looks at the wrist (no long unbroken stare)
      if (spec.impatient && isUp && look.last >= 1) away(b, HANDLOOK_MS.offHold * kk * (0.8 + 0.3 * R()), true);
      raise(b);
      let hold: number;
      if (spec.kind === 'watch') hold = spec.impatient ? HANDLOOK_MS.glance * kk * (0.9 + 0.3 * R()) : Math.max(HANDLOOK_MS.watchHold * kk, Math.min(1600, budget - (t - t0)));
      else hold = Math.max(HANDLOOK_MS.holdMin * kk, budget - (t - t0));
      const n = extra.get(b.beatIndex) ?? 0;
      for (let e = 0; e < n; e++) {
        hold0(hold);
        away(b, HANDLOOK_MS.offHold * kk * (0.85 + 0.3 * R()), true);
        if (spec.impatient) startTap(t - 400);
        raise(b);
      }
      if (b.tapWatch) {
        // the free hand comes over and taps the watch face twice, then goes back down
        const ta = t;
        tapW.to(ta, ta + 380 * kk, 1);
        for (let q = 0; q < 2; q++) faceTaps.push(ta + 380 * kk + q * 260);
        tapW.to(ta + 380 * kk + 2 * 260 + 60, ta + 380 * kk + 2 * 260 + 60 + 380 * kk, 0);
        hold = Math.max(hold, 380 * kk * 2 + 2 * 260 + 160);
      }
      hold0(hold);
      if (b.tap) startTap(t0 + 200);
      if (b.sigh) doSigh(t0 + 200, kk);
    } else if (b.role === 'away') {
      const hold = Math.max(HANDLOOK_MS.offLong * kk, Math.min(2000, budget - HANDLOOK_MS.offMove));
      // a short look off keeps the hand up; a long one (or the next beat is not a look) lowers it
      const nextLook = beats[bi + 1]?.role === 'look';
      const keep = spec.kind !== 'watch' || (nextLook && hold < 900);
      const ta = t;
      away(b, hold, keep);
      if (spec.impatient || b.tap) startTap(ta + 150);
      if (spec.impatient || b.sigh) doSigh(ta + 120, kk);
    } else {
      const ta = t;
      lower(b, true);
      if (spec.impatient) { doSigh(ta, kk); startTap(ta + 100); }
      if (b.sigh) doSigh(ta, kk);
      if (b.tap) startTap(ta + 100);
      t += Math.max(500, Math.min(1500, budget - HANDLOOK_MS.lower * kk));
    }
    if (b.thenDrop && isUp) {
      const ta = t;
      lower(b, true);
      if (spec.impatient) { doSigh(ta, kk); startTap(ta + 100); }
      t += spec.impatient ? 900 : 500;
    }
    beatMs.set(b.beatIndex, [t0, t]);
  }
  const total = Math.round(t);
  gazeOff(total);
  // the foot taps until the end (eases out over the last 300 ms)
  if (tapOn >= 0) tapE.to(total - 300, total, 0);
  const tapCyc: LegCycle = { kind: 'tap', periodMs: HANDLOOK_MS.tapMs, side: spec.side === 'l' ? 'r' : 'l', arms: [], trunk: false };
  if (tapOn >= 0) counts.taps = Math.max(0, Math.floor((total - 300 - tapOn) / HANDLOOK_MS.tapMs));

  /** Held in hold0: the current state for `d` ms (a book reads lines and turns pages, the hands turn over). */
  function hold0(d: number): void {
    const t0 = t;
    if (spec.kind === 'book') {
      // reading: the gaze sweeps along a line, jumps back to the next; a page turn every ~2.8 s of reading
      let u = t0;
      while (u + 300 < t0 + d) {
        const line = Math.min(HANDLOOK_MS.line * (0.9 + 0.2 * R()), t0 + d - u);
        if (sinceTurn > 2200 && t0 + d - u > HANDLOOK_MS.turn + 200) {
          turn.to(u, u + HANDLOOK_MS.turn, 1); turn.to(u + HANDLOOK_MS.turn, u + HANDLOOK_MS.turn + 1, 0);
          scan.to(u, u + 300, 0.9); scan.to(u + HANDLOOK_MS.turn - 250, u + HANDLOOK_MS.turn, -0.9);
          counts.turns++;
          u += HANDLOOK_MS.turn; sinceTurn = 0;
          continue;
        }
        scan.to(u, u + 180, -0.8);
        scan.to(u + 180, u + line, 0.8);
        u += line; sinceTurn += line;
      }
      scan.to(t0 + d - 200, t0 + d, 0);
    } else if (spec.kind === 'hands' && d > 1300) {
      // turn the hands over and back
      const m = t0 + 0.3 * d;
      flip.to(m, m + HANDLOOK_MS.flip, 1);
      flip.to(m + HANDLOOK_MS.flip + 0.15 * d, m + 2 * HANDLOOK_MS.flip + 0.15 * d, 0);
    }
    t += d;
  }

  // ---- the swivel of each raised arm (one per run: the elbow never flips) ----
  const lean = HANDLOOK.lean[spec.kind];
  const trunk = (j: JointPose, w: number, sg: number, yawOff: number) => {
    j.spine = clampEuler('spine', [j.spine[0] + 0.4 * lean * w, j.spine[1] + 0.1 * yawOff, j.spine[2]]);
    j.chest = clampEuler('chest', [j.chest[0] + 0.6 * lean * w - 4 * Math.max(0, sg) + 3 * Math.max(0, -sg), j.chest[1] + 0.15 * yawOff, j.chest[2]]);
  };
  const full = { ...rest } as JointPose;
  trunk(full, 1, 0, 0);
  const gFull = fkFull(full, ZERO);
  const eyeFull = eyeOf(fkFull({ ...full, ...aimHead(full, at(chestFrame(gFull), 0, 0, 0.3)) } as JointPose, ZERO));
  const swivel: Record<'l' | 'r', number> = { l: 0, r: 0 };
  const roll: Record<'l' | 'r', number> = { l: 0, r: 0 };
  const candidates = [-80, -60, -40, -20, 0, 20, 40, 60, 80, 100];
  // the grip's roll about the palm normal (the palm facing the eyes matters more than where the fingers point;
  // a watch keeps its fingers across the body)
  const rolls = spec.kind === 'watch' ? [0] : [-90, -60, -30, 0, 30, 60, 90];
  for (const tA of handTargetsOf(spec, gFull, { eye: eyeFull })) {
    let best = { sw: 0, rl: 0, v: Infinity };
    for (const rl of rolls) for (const sw of candidates) {
      const t0 = rollTarget(tA, k_(tA.side) * rl);
      const r = solveArm(full, ZERO, t0, [sw]);
      const g = fkFull({ ...full, ...r.arm } as JointPose, ZERO);
      const e = g.pos[`${t0.side}_elbow`], w = g.pos[`${t0.side}_wrist`], sh = g.pos[`${t0.side}_shoulder`];
      // watch: the forearm level (elbow at the wrist's height or a little under); others: the elbow down by the ribs
      // and across the front of the body (the elbow forward of the chest, not back at the side)
      const fa = w.clone().sub(e).normalize();
      const shape = spec.kind === 'watch' ? Math.abs(e.y - (w.y - 0.03)) * 8 + Math.max(0, 0.85 - Math.abs(fa.x)) * 3 + Math.max(0, 0.13 - (e.z - sh.z)) * 6 : Math.max(0, e.y - (sh.y - 0.2)) * 6 + Math.abs(e.x - sh.x) * 2;
      const palmErr = Math.acos(Math.max(-1, Math.min(1, palmOf(g, t0.side).dot(t0.palm.clone().normalize())))) / DEG;
      const v = r.err * 60 + Math.max(0, r.clash) * 80 + shape + palmErr / 25 + Math.abs(sw) / 400 + Math.abs(rl) / 600;
      if (v < best.v) best = { sw, rl, v };
    }
    swivel[tA.side] = best.sw;
    roll[tA.side] = k_(tA.side) * best.rl;
  }

  // ---- frames ----
  const from = inp.from;
  const blendIn = Math.min(500, Math.max(200, HANDLOOK_MS.raise[spec.kind] * 0.6));
  const keys: HandLookKey[] = [];
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const n = Math.max(1, Math.ceil(total / FRAME_MS));
  let tapPrev = 0;
  let tapSw: number | undefined;
  for (let i = 0; i <= n; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const w = up.at(tt), lk = look.at(tt), sg = sigh.at(tt), yawOff = offY.at(tt) * (1 - lk);
    const j = { ...rest } as JointPose;
    // breathing (a slow chest rise) so the holds are alive (the run plays raw)
    j.chest = [j.chest[0] - 0.7 * Math.sin((2 * Math.PI * tt) / 3900), j.chest[1], j.chest[2]];
    trunk(j, Math.max(w, lk), sg, yawOff);
    // the foot tap (legcycle.ts 'tap': the heel planted, the forefoot taps)
    const te = tapE.at(tt);
    if (tapOn >= 0 && te > 0.01 && tt >= tapOn) {
      const tj = legCycleAt(tapCyc, j, tt - tapOn, te).joints;
      for (const l of LEGS) j[l] = tj[l];
      if (Math.floor((tt - tapOn) / tapCyc.periodMs) !== tapPrev) tapPrev = Math.floor((tt - tapOn) / tapCyc.periodMs);
    }
    // the arm(s): rest to the solved hand target
    if (w > 0.001) {
      const g0 = fkFull(j, ZERO);
      const eye0 = eyeOf(fkFull({ ...j, ...aimHead(j, at(chestFrame(g0), 0, 0, 0.3)) } as JointPose, ZERO));
      const targets = handTargetsOf(spec, g0, { eye: eye0, turn: turn.at(tt), flip: flip.at(tt) });
      for (const ht of targets) {
        const r = solveArm(j, ZERO, rollTarget(ht, roll[ht.side]), [swivel[ht.side]]);
        for (const n2 of ARMS.filter((a) => a.startsWith(ht.side))) {
          const solved = (r.arm[n2] ?? j[n2]) as Euler;
          j[n2] = w >= 0.999 ? solved : slerpEuler(rest[n2], solved, w);
        }
      }
    }
    // the free hand's fingertip taps the watch face (a dip onto it at each tap)
    const wt = tapW.at(tt);
    if (spec.kind === 'watch' && wt > 0.001) {
      const fs: 'l' | 'r' = spec.side === 'l' ? 'r' : 'l';
      const g0 = fkFull(j, ZERO);
      const face = lookPointOf(spec, g0);
      const dors = dorsumOf(g0, spec.side);
      let lift = 0.035;
      for (const q of faceTaps) { const u = (tt - q) / 220; if (u > 0 && u < 1) lift = 0.035 * (1 - Math.sin(Math.PI * u)); }
      // the index finger comes in from the free side, pointing across and down onto the face, the palm down, the
      // elbow low (one swivel for the taps: the lowest elbow that reaches)
      const toWatch = chestFrame(g0).r.multiplyScalar(k_(spec.side));
      const ht: HandTarget = { side: fs, point: face.clone().addScaledVector(dors, 0.008 + lift), at: 'tips', fingers: toWatch.clone().addScaledVector(dors, -0.6).normalize(), palm: dors.clone().negate() };
      if (tapSw === undefined) {
        let best = { sw: 0, v: Infinity };
        for (const sw of [-60, -40, -20, 0, 20, 40, 60]) {
          const rr = solveArm(j, ZERO, ht, [sw]);
          const gg = fkFull({ ...j, ...rr.arm } as JointPose, ZERO);
          const v = gg.pos[`${fs}_elbow`].y + rr.err * 50 + Math.max(0, rr.clash) * 20;
          if (v < best.v) best = { sw, v };
        }
        tapSw = best.sw;
      }
      const r = solveArm(j, ZERO, ht, [tapSw]);
      for (const n2 of ARMS.filter((a) => a.startsWith(fs))) j[n2] = slerpEuler(rest[n2], (r.arm[n2] ?? j[n2]) as Euler, wt);
    }
    // scroll: the thumb's flick shows as a small wrist nod
    if (spec.scroll && w > 0.5) {
      const wr = `${spec.side}_wrist` as JointName;
      j[wr] = [j[wr][0] + 3 * w * Math.max(0, Math.sin((2 * Math.PI * tt) / 950)), j[wr][1], j[wr][2]];
    }
    // the head: on the held thing (solved from the eyes), or off to the side
    const g1 = fkFull(j, ZERO);
    const onIt = aimHead(j, lookPointOf(spec, g1, scan.at(tt)));
    const oy = offY.at(tt), op = offP.at(tt) + 6 * Math.max(0, -sg);
    const offNeck: Euler = clampEuler('neck', [0.45 * op, 0.4 * (oy - 0.25 * yawOff), 0]);
    const offHead: Euler = clampEuler('head', [0.55 * op, 0.6 * (oy - 0.25 * yawOff), 0]);
    j.neck = slerpEuler(offNeck, onIt.neck, clamp01(lk));
    j.head = slerpEuler(offHead, onIt.head, clamp01(lk));
    let out = j;
    // the first move leaves from the pose before the run
    if (tt < blendIn) {
      const u = ss(tt / blendIn);
      out = Object.fromEntries(JOINTS.map((n2) => [n2, slerpEuler(from[n2], j[n2], u)])) as JointPose;
    }
    const lift = 0.028 * Math.max(0, sg);
    keys.push({ tMs: Math.round(tt), joints: out, beatIndex: beatAt(tt), kind: i === n ? 'pose' : 'hold', ...(lift > 0.0005 ? { shoulders: [lift, lift] as [number, number] } : {}) });
  }
  const upMs: [number, number] = [upStart < 0 ? 0 : Math.round(upStart), upEnd < 0 ? -1 : Math.round(upEnd)];
  return { keys, durationMs: total, beatMs, runMs: [0, total], gazeMs: gazeMs.map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number]), upMs, counts };
}

/** A gaze window of the clip (clip.gaze): the eyes on the held thing from t0 to t1 (ms). */
export interface ClipGaze { kind: HandLookKind | 'greet' | 'march' | 'pray' | 'call' | 'selfie'; side: 'l' | 'r'; t0: number; t1: number; /** The whole run: outside its look windows the eyes go back to straight ahead. */ off?: boolean; /** A fixed world point the eyes are on (greet.ts: the implied partner's face; march.ts: far ahead; pray.ts: down before the hands) instead of the held thing. */ pt?: [number, number, number] }
export const GAZE_FADE_MS = 150;

/** The eyes of a sample on the held thing inside the clip's gaze windows (else `eyes` as they were). */
export function applyHandLookGaze(joints: JointPose, root: { x: number; y: number; z: number; yaw: number }, eyes: [number, number] | undefined, wins: readonly ClipGaze[], t: number): [number, number] | undefined {
  let offG = 0;
  for (const w of wins) {
    const g = Math.min(ss((t - w.t0) / GAZE_FADE_MS), ss((w.t1 - t) / GAZE_FADE_MS));
    if (g <= 0) continue;
    if (w.off) { offG = Math.max(offG, g); continue; }
    const f = fkFull(joints, root);
    // (a call / selfie phone, phone.ts: the screen's centre)
    const e = eyesToward(f, w.pt ? V(w.pt[0], w.pt[1], w.pt[2]) : w.kind === 'call' || w.kind === 'selfie' ? phoneScreenOf(f, w.side, w.kind).p : lookPointOf({ kind: w.kind as HandLookKind, side: w.side, impatient: false, scroll: false }, f));
    const e0 = eyes ?? [0, 0];
    return [Math.round((e0[0] + (e[0] - e0[0]) * g) * 10) / 10 + 0, Math.round((e0[1] + (e[1] - e0[1]) * g) * 10) / 10 + 0];
  }
  if (offG > 0 && eyes) return [Math.round(eyes[0] * (1 - offG) * 10) / 10 + 0, Math.round(eyes[1] * (1 - offG) * 10) / 10 + 0];
  return eyes;
}
