// Grooming and self-care near the body (docs/groom.md): "brush your teeth", "comb your hair" / "brush your hair",
// "wash your hands", "wash your face", "scratch your head", "put on a hat" / "take off your hat", "tie your hair up".
//
// Why: the library has one static arm pose per face touch (hand_to_mouth, scratch_head, hand_to_forehead, salute,
// clap) and no stroke cycle, so a grooming beat brought a hand near the head and held it there (audit 1223e,
// out/groom/before): "brush your teeth" held a fist at the mouth with no brushing stroke and no brush; "comb your
// hair" was a scratch_head hold; washing the hands was the clap pose held; washing the face was both palms on the
// forehead; a hat was a salute. No prop was ever in the hand.
//
// The run of the decision's standing beats on the spot is staged here, solved per frame and played raw (a real-motion
// window, like handlook.ts / clap.ts):
//   - the body first (trunk lean, head pitch / yaw / roll from parameter tracks), then the hands are solved onto
//     targets in THAT frame's head frame (the head ellipsoid of face.ts: HEAD_C, HEAD_R) or chest frame
//     (floorreach.solveArm, then one correction pass so the hand's effector, a brush's bristles or the fingertips,
//     lands on the target); each zone's grip roll and elbow swivel are searched once and blended between zones, so the
//     elbow never flips;
//   - teeth: a toothbrush in the hand, the bristles at the front teeth, then the far side, then the near side (the
//     elbow raised for the sides), scrubbing along the brush at ~4.5 Hz, the head tilting a little; then a lean over
//     the sink to spit, and the hand down;
//   - comb / hairbrush: strokes from the hairline over the crown to the back of the head (the top, the hand's own side,
//     the far side), lifting off and back over the top between them; the free hand smooths its own side behind the
//     comb; the head pitches and tilts with each stroke;
//   - hands: both palms at waist height, rubbing palm over palm (each on top in turn), the fingers laced, the backs of
//     the hands, at ~3 Hz, then a shake-off; the head down at the hands;
//   - face: the hands cupped under the tap, brought up to the face while the head and trunk bend down to meet them,
//     rubbed up and down the face, three times, then the face wiped from the middle out along the cheeks;
//   - scratch: the fingertips on the scalp scratching in short bursts at ~5 Hz, moving round between them, the head
//     tilted (puzzled);
//   - hat on / off: a hat in both hands by its brim from the chest to over the head and down onto it (a tug to set it,
//     then the hands down), or off the head down to the chest; tie: both hands gather the hair from the sides to the
//     back of the head, then one holds the ponytail while the other loops a band round it.
// Props (clip.held, props.ts heldLayer): the toothbrush, comb, hairbrush and hat, drawn from the sampled pose.
// Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName, Vec3 } from './types.js';
import { DEG, clampEuler, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { solveArm } from './floorreach.js';
import { aimHead } from './handlook.js';
import { HAND_BOX, HEAD_C, HEAD_R, headDepth, headNormal } from './face.js';
import { anatomicalBlend, projectFeasible } from './anatomy/feasible.js';
import { GROOM_PROPS } from './props.js';
import { slerpEuler } from './motionlib/adapt.js';
import { JOINTS } from './types.js';

/** false = the old behaviour (the beat's picks; env HUMANOID_GROOM=0). */
export const GROOM_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_GROOM !== '0' };

export type GroomKind = 'teeth' | 'comb' | 'hairbrush' | 'hands' | 'face' | 'scratch' | 'hat_on' | 'hat_off' | 'tie';
export interface GroomSpec {
  kind: GroomKind;
  /** The working hand (the brush / comb hand, the scratching hand, the ponytail hand). */
  side: 'l' | 'r';
}

// ---------- words ----------
const POSS = '(?:your|his|her|their|my|the|one\'s|both)?\\s*(?:own\\s+)?';
const HAT = '(?:\\w+\\s+)?(?:hat|cap|beanie|helmet|fedora|bowler)s?';
const W: [GroomKind, RegExp][] = [
  ['teeth', new RegExp(`\\bbrush(?:es|ing|ed)?\\s+${POSS}teeth\\b|\\btooth ?brush\\w*`)],
  ['comb', new RegExp(`\\bcomb(?:s|ing|ed)?\\s+(?:out\\s+|back\\s+|through\\s+)?${POSS}hair\\b`)],
  ['hairbrush', new RegExp(`\\bbrush(?:es|ing|ed)?\\s+(?:out\\s+|back\\s+|through\\s+)?${POSS}hair\\b|\\bhair ?brush\\w*`)],
  ['hands', new RegExp(`\\b(?:wash|scrub|lather|clean)(?:es|s|ing|ed)?\\s+(?:up\\s+)?${POSS}hands\\b(?!\\s+of\\b)`)],
  ['face', new RegExp(`\\bwash(?:es|ing|ed)?\\s+${POSS}face\\b|\\bsplash\\w*\\s+(?:some\\s+)?(?:cold\\s+|warm\\s+)?water\\s+(?:on|onto|over)\\s+${POSS}face\\b`)],
  ['scratch', new RegExp(`\\bscratch(?:es|ing|ed)?\\s+${POSS}(?:head|scalp)\\b|\\bhead[- ]scratch\\w*`)],
  ['hat_off', new RegExp(`\\b(?:take|takes|taking|took|pull\\w*|lift\\w*|doff\\w*)\\s+off\\s+(?:a|an|the|your|his|her|their|my)\\s+${HAT}\\b|\\b(?:take|takes|taking|took|pull\\w*|lift\\w*)\\s+(?:the|your|his|her|their|my)\\s+${HAT}\\s+off\\b|\\bremov\\w*\\s+(?:the|your|his|her|their|my)\\s+${HAT}\\b|\\bdoff\\w*\\s+(?:a|the|your|his|her|their|my)\\s+${HAT}\\b`)],
  ['hat_on', new RegExp(`\\bput(?:s|ting)?\\s+on\\s+(?:a|an|the|your|his|her|their|my)\\s+${HAT}\\b|\\bput(?:s|ting)?\\s+(?:a|an|the|your|his|her|their|my)\\s+${HAT}\\s+on\\b|\\bdon(?:s|ning|ned)?\\s+(?:a|an|the|your|his|her|their|my)\\s+${HAT}\\b`)],
  ['tie', new RegExp(`\\b(?:tie|ties|tied|tying)\\s+(?:up\\s+|back\\s+)?(?:your|her|his|their|my|the)\\s+hair\\b|\\b(?:put|puts|putting)\\s+(?:your|her|his|their|my|the)\\s+hair\\s+(?:up|back|in a (?:ponytail|bun))\\b|\\b(?:make|makes|making|tie|ties|tying|do|does|doing)\\s+(?:a|her|his|their|your|my)\\s+(?:\\w+\\s+)?(?:ponytail|bun)\\b`)],
];
/** Idioms with grooming words (left alone): "wash your hands of it", "comb through the data", "hats off to you". */
const NOT_GROOM = /\bwash\w* (?:your|his|her|their|my) hands of\b|\bhats? off to\b/;

/** The grooming a prompt names, or undefined. */
export function groomOf(text: string, hand?: string): GroomSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (NOT_GROOM.test(s)) return undefined;
  let best: { kind: GroomKind; at: number } | undefined;
  for (const [kind, re] of W) {
    const m = re.exec(s);
    if (m && (!best || m.index < best.at)) best = { kind, at: m.index };
  }
  if (!best) return undefined;
  const named = /\bleft hand\b/.test(s) ? 'l' : /\bright hand\b/.test(s) ? 'r' : undefined;
  return { kind: best.kind, side: named ?? (hand === 'left' ? 'l' : 'r') };
}

interface BeatLike { beatIndex: number; root?: string; hand?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }
export interface GroomBeat { beatIndex: number; budgetMs?: number }
export interface GroomRun { spec: GroomSpec; beats: GroomBeat[]; /** The words name spitting / rinsing (teeth). */ spit?: boolean }

const STAND_LEGS = new Set(['stand', 'stand_wide', 'weight_left', 'weight_right', 'tiptoe']);
/** A beat that does something else (staged by its own engine): it ends the run. */
const OTHER_W = /\bwalk\w*|\bstep(?:s|ping)? (?:forward|back|away|out|to)\b|\bjump\w*|\bhop(?:s|ping)?\b|\brun(?:s|ning)?\b|\bdanc\w*|\bspin\w*|\bsits?\b|\bsitting\b|\bkneel\w*|\blies? down\b|\bwav(?:e|es|ing)\b|\bkick\w*|\bbows?\b(?: (?:to|deeply|low))/;
const SPIT_W = /\bspit\w*|\brins\w*|\bsink\b|\bgargl\w*/;
const wordsOf = (d: { plan: PlanLike }, b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();

/**
 * The grooming run of a decision: from the first standing beat on the spot (one of the first two) through the
 * following standing beats; a beat that steps, walks, sits or does something else ends it.
 */
export function groomRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): GroomRun | undefined {
  if (!GROOM_STAGING.on || !d.plan) return undefined;
  if (!groomOf(d.prompt)) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  if (!beats.length) return undefined;
  const hand = beats.map((b) => b.hand ?? d.plan.script?.beats[b.beatIndex]?.dominantHand).find((h) => h === 'left' || h === 'right');
  const spec = groomOf(d.prompt, hand)!;
  const standing = (b: BeatLike) => (b.root ?? 'stay') === 'stay' && (STAND_LEGS.has(b.poses?.legs ?? 'stand') || /^c_/.test(b.poses?.legs ?? ''));
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const out: GroomBeat[] = [];
  let spit = false;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i], w = wordsOf(d, b);
    if (!out.length) {
      if (standing(b) && !OTHER_W.test(w)) out.push({ beatIndex: b.beatIndex, budgetMs: budget(b) });
      else if (i >= 1) return undefined;
      if (out.length && SPIT_W.test(w)) spit = true;
      continue;
    }
    if (!standing(b) || OTHER_W.test(w)) break;
    out.push({ beatIndex: b.beatIndex, budgetMs: budget(b) });
    if (SPIT_W.test(w)) spit = true;
  }
  if (!out.length) return undefined;
  return { spec, beats: out, ...(spit || SPIT_W.test(d.prompt.toLowerCase()) ? { spit: true } : {}) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function groomParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- geometry ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');

/**
 * A hand point in hand terms [n, f, z] from the wrist joint: n along the palm normal (out of the palm), f along the
 * fingers, z along the thumb side. The palm centre is [0, 0.06, 0.005], the fingertips [0, 0.11, 0.005] (face.ts).
 */
export type HandPt = [number, number, number];
export const PALM_PT: HandPt = [0, 0.06, 0.005];
export const TIPS_PT: HandPt = [0, 0.11, 0.005];


/** A hand's frame (world): the wrist, the palm normal, the fingers, the thumb side. */
export function handFrame(g: FkResult, s: 'l' | 'r'): { o: Vector3; palm: Vector3; fingers: Vector3; thumb: Vector3 } {
  const q = g.rot[`${s}_wrist`];
  return { o: g.pos[`${s}_wrist`].clone(), palm: V(-k_(s), 0, 0).applyQuaternion(q), fingers: V(0, -1, 0).applyQuaternion(q), thumb: V(0, 0, 1).applyQuaternion(q) };
}
/** A hand point (hand terms) in the world. */
export function handPoint(g: FkResult, s: 'l' | 'r', e: readonly number[]): Vector3 {
  const F = handFrame(g, s);
  return F.o.addScaledVector(F.palm, e[0]).addScaledVector(F.fingers, e[1]).addScaledVector(F.thumb, e[2]);
}
/** The thumb side of a hand with these palm / finger directions (world; left: palm x fingers, right: the mirror). */
function thumbOf(s: 'l' | 'r', palm: Vector3, fingers: Vector3): Vector3 {
  return new Vector3().crossVectors(palm, fingers).multiplyScalar(k_(s)).normalize();
}
/** The palm normal of a hand whose fingers and thumb side point so (the inverse of thumbOf). */
function palmFrom(s: 'l' | 'r', fingers: Vector3, thumb: Vector3): Vector3 {
  return s === 'l' ? new Vector3().crossVectors(fingers, thumb).normalize() : new Vector3().crossVectors(thumb, fingers).normalize();
}
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();

/** A point on the scalp (head frame): the direction from the head's centre at pitch `a` (deg; +90 = the front, 0 = the top, -90 = the back) and side `b` (deg, + = the left), moved `off` out along the normal. */
export function scalp(a: number, b: number, off = 0): { p: Vector3; n: Vector3 } {
  const A = a * DEG, B = b * DEG;
  const v = V(Math.sin(B), Math.cos(A) * Math.cos(B), Math.sin(A) * Math.cos(B));
  const t = 1 / Math.hypot(v.x / HEAD_R[0], v.y / HEAD_R[1], v.z / HEAD_R[2]);
  const p = V(HEAD_C[0] + v.x * t, HEAD_C[1] + v.y * t, HEAD_C[2] + v.z * t);
  const n = headNormal([p.x, p.y, p.z]);
  return { p: p.addScaledVector(n, off), n };
}
/** A point on the face (head frame): the front of the head ellipsoid at (x, y), moved `off` out along the normal. */
export function faceAt(x: number, y: number, off = 0): { p: Vector3; n: Vector3 } {
  const u = (x - HEAD_C[0]) / HEAD_R[0], w = (y - HEAD_C[1]) / HEAD_R[1];
  const z = HEAD_C[2] + HEAD_R[2] * Math.sqrt(Math.max(0.02, 1 - u * u - w * w));
  const n = headNormal([x, y, z]);
  return { p: V(x, y, z).addScaledVector(n, off), n };
}
/** Signed distance (m) of a world point off the head ellipsoid's surface (> 0 = outside; radial approximation). */
export function offHead(g: FkResult, w: Vector3): number {
  return -headDepth(g, w);
}
/** Deepest point (m, > 0 = inside) of a hand box and its forearm in the head. */
export function handInHead(g: FkResult, s: 'l' | 'r'): number {
  const wr = `${s}_wrist` as JointName, el = `${s}_elbow` as JointName;
  let pen = -Infinity;
  for (const b of HAND_BOX) pen = Math.max(pen, headDepth(g, V(...b).applyQuaternion(g.rot[wr]).add(g.pos[wr])));
  for (const u of [0, 0.25, 0.5, 0.75]) pen = Math.max(pen, headDepth(g, g.pos[el].clone().lerp(g.pos[wr], u)));
  return pen;
}

interface Frame { o: Vector3; q: Quaternion }
const headF = (g: FkResult): Frame => ({ o: g.pos.head.clone(), q: g.rot.head.clone() });
const chestF = (g: FkResult): Frame => ({ o: g.pos.chest.clone(), q: g.rot.chest.clone() });
const P = (F: Frame, p: Vector3) => p.clone().applyQuaternion(F.q).add(F.o);
const D = (F: Frame, d: Vector3) => d.clone().applyQuaternion(F.q).normalize();

/** A hand goal (world): the effector `e` (hand terms) on `pt`, the fingers / palm so, the elbow swivel. */
interface Goal { side: 'l' | 'r'; pt: Vector3; e: HandPt; fingers: Vector3; palm: Vector3; sw: number; /** The previous frame's wrist (continuity). */ wrist0?: Euler }

function blendGoal(a: Goal, b: Goal, u: number): Goal {
  if (u <= 0) return a;
  if (u >= 1) return b;
  const fingers = a.fingers.clone().lerp(b.fingers, u).normalize();
  const palm = ortho(a.palm.clone().lerp(b.palm, u), fingers);
  return { side: a.side, pt: a.pt.clone().lerp(b.pt, u), e: [lerp(a.e[0], b.e[0], u), lerp(a.e[1], b.e[1], u), lerp(a.e[2], b.e[2], u)], fingers, palm, sw: lerp(a.sw, b.sw, u) };
}

const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };

/** The arm onto a goal: solveArm on the palm, then one pass moving the palm target by the effector's miss; projected feasible. */
function solveGoal(j: JointPose, goal: Goal): { arm: Partial<Record<JointName, Euler>>; err: number; clash: number } {
  const s = goal.side;
  const fingers = goal.fingers.clone().normalize();
  const palm = ortho(goal.palm, fingers);
  const thumb = thumbOf(s, palm, fingers);
  const off = (e: readonly number[]) => palm.clone().multiplyScalar(e[0]).addScaledVector(fingers, e[1]).addScaledVector(thumb, e[2]);
  let tgt = goal.pt.clone().sub(off(goal.e)).add(off(PALM_PT));
  let arm: Partial<Record<JointName, Euler>> = {};
  let err = Infinity, clash = 0;
  /** The hand kept out of the head: the target pushed out from the head's centre by the hand's depth in it. */
  let push = 0;
  for (let it = 0; it < 5; it++) {
    const r = solveArm(j, ZERO, { side: s, point: tgt, at: 'palm', fingers, palm, ...(goal.wrist0 ? { wrist0: goal.wrist0 } : {}) }, [goal.sw]);
    const pj = projectFeasible({ ...j, ...r.arm } as JointPose);
    arm = Object.fromEntries(ARM_J[s].map((n) => [n, pj[n]]));
    const g = fkFull(pj, ZERO);
    const miss = goal.pt.clone().sub(handPoint(g, s, goal.e));
    err = miss.length();
    clash = r.clash;
    const pen = handInHead(g, s);
    if (pen > 0.002 && push < 0.03) {
      const c = V(...HEAD_C).applyQuaternion(g.rot.head).add(g.pos.head);
      const out = handPoint(g, s, PALM_PT).sub(c).normalize();
      tgt.addScaledVector(out, pen + 0.001);
      push += pen + 0.001;
      continue;
    }
    if (err < 0.002 || it >= 3) break;
    if (push === 0) tgt.addScaledVector(miss, 0.8);
    else break;
  }
  return { arm, err, clash };
}

/** The grip roll (deg about `axis`) and the elbow swivel that best put the hand on a goal built by `build(roll)`. */
function searchGrip(j: JointPose, build: (roll: number) => Goal, opts: { rolls?: number[]; swivels?: number[]; shape?: (g: FkResult, s: 'l' | 'r') => number; prefRoll?: number } = {}): { roll: number; sw: number } {
  const rolls = opts.rolls ?? [0];
  const sws = opts.swivels ?? [-60, -40, -20, 0, 20, 40, 60, 80, 100];
  let best = { roll: 0, sw: 0, v: Infinity };
  for (const roll of rolls) for (const sw of sws) {
    const goal = { ...build(roll), sw };
    const r = solveGoal(j, goal);
    const g = fkFull({ ...j, ...r.arm } as JointPose, ZERO);
    const pen = Math.max(0, handInHead(g, goal.side) + 0.004);
    const pd = palmOf(g, goal.side).dot(goal.palm.clone().normalize());
    const v = r.err * 80 + Math.max(0, r.clash) * 60 + pen * 120 + (1 - pd) * 0.4 + (opts.shape?.(g, goal.side) ?? 0) + Math.abs(sw) / 600 + Math.abs(roll - (opts.prefRoll ?? 0)) / 400;
    if (v < best.v) best = { roll, sw, v };
  }
  return { roll: best.roll, sw: best.sw };
}
/** A hand at the head: the elbow out to the side at about head height (not straight up over it, not in front of the face). */
function elbowSide(g: FkResult, s: 'l' | 'r'): number {
  const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`], hd = g.pos.head;
  const out = (e.clone().sub(g.pos.chest)).dot(V(1, 0, 0).applyQuaternion(g.rot.chest)) * k_(s);
  return Math.max(0, e.y - (hd.y + 0.06)) * 15 + Math.max(0, (e.clone().sub(sh)).dot(V(0, 0, 1).applyQuaternion(g.rot.chest)) - 0.12) * 4 + Math.max(0, 0.3 - out) * 3;
}
/** Hands in front of the face / body: the elbows down below the shoulders, in front of the trunk. */
function elbowDown(g: FkResult, s: 'l' | 'r'): number {
  const e = g.pos[`${s}_elbow`], sh = g.pos[`${s}_shoulder`];
  return Math.max(0, e.y - (sh.y - 0.12)) * 8 + Math.max(0, -(e.clone().sub(sh)).dot(V(0, 0, 1).applyQuaternion(g.rot.chest))) * 3;
}
function palmOf(g: FkResult, s: 'l' | 'r'): Vector3 { return V(-k_(s), 0, 0).applyQuaternion(g.rot[`${s}_wrist`]).normalize(); }
const rotAbout = (v: Vector3, axis: Vector3, deg: number) => v.clone().applyQuaternion(new Quaternion().setFromAxisAngle(axis.clone().normalize(), deg * DEG));

// ---------- tracks ----------
/** A parameter track: values at times, smoothstep between consecutive points. */
class Track {
  pts: [number, number][];
  constructor(v0: number) { this.pts = [[0, v0]]; }
  get last(): number { return this.pts[this.pts.length - 1][1]; }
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
      if (t <= p[i][0]) { const [ta, va] = p[i - 1], [tb, vb] = p[i]; return va + (vb - va) * ss((t - ta) / (tb - ta)); }
    }
    return p[p.length - 1][1];
  }
}

// ---------- numbers ----------
/**
 * Timing and amplitudes (ms, Hz, m, deg). Brushing teeth: dentists' 2-minute routine compressed; the scrub is the
 * short horizontal stroke (~4-5 Hz, ~1-1.5 cm). Combing: ~1 s a stroke (0.65 of it in the hair). Hand washing: the
 * WHO steps (palm to palm, each palm over the back of the other, the fingers interlaced), rubbing ~3 Hz.
 */
export const GROOM = {
  raise: 800, lower: 750, blendIn: 300,
  teeth: { span: [4600, 6600] as const, zones: [0.36, 0.32, 0.32] as const, hz: 4.5, amp: 0.007, up: 0.0025, drift: 0.005, move: 320, spit: { lean: 700, hold: 700, up: 650 } },
  comb: { span: [4600, 7400] as const, stroke: 1150, contact: 0.66, lift: 0.055, a0: 55, a1: -92 },
  hands: { span: [5200, 8000] as const, hz: 3, slide: 0.024, side: 0.012, shake: { ms: 900, hz: 4.5, amp: 0.026 } },
  face: { cycles: [2, 3] as const, cup: 420, up: 470, rub: 620, down: 430, wipe: 650, standoff: 0.026 },
  scratch: { span: [3200, 5200] as const, hz: 5, amp: 0.009, burst: 1100, gap: 340, tilt: 10 },
  hat: { hold: 300, up: 750, down: 450, adjust: 500 },
  tie: { gather: 650, back: 350, loops: 3, loopHz: 2, pull: 320 },
};

// ---------- the routine ----------
export interface GroomKey { tMs: number; joints: JointPose; beatIndex: number; kind: 'pose' | 'hold' }
export interface GroomHeld { object: string; kind: string; side: 'l' | 'r'; t0: number; t1: number }
export interface GroomRoutine {
  keys: GroomKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The props (ms from the run's start; t1 -1 = to the end). */
  held: GroomHeld[];
  /** Stroke times (ms): a scrub / a comb stroke / a rub / a scratch / a splash. */
  strokesMs: number[];
  /** The zones in turn (ms): teeth front / far / near, comb top / own / far, hands palm / lace / back, ... */
  zonesMs: { zone: string; t0: number; t1: number }[];
  /** Per key: the working hands' effector error (m) where a hand is on its target (NaN = not on it). */
  err: [number, number][];
}
export interface GroomInput { run: GroomRun; from: JointPose; rest: JointPose; seed?: number }

function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/** What a program gives the frame loop: the body tracks, then the hands (from the posed body). */
interface Program {
  total: number;
  /** Trunk / head angles (deg) at t; `look` = aim the head at a chest-frame point instead (weight). */
  body: (t: number) => { spine: number; chest: number; pitch: number; yaw: number; roll: number; look?: { pt: Vector3; w: number } };
  /** Each hand's goal and its weight (0 = the rest arm) at t on the posed body; `on` = the hand is on its target. */
  hand: (s: 'l' | 'r', t: number, g: FkResult, j: JointPose) => { goal?: Goal; w: number; on?: boolean } | undefined;
}

const FRAME_MS = 1000 / 30;

export function groomRoutine(inp: GroomInput): GroomRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 4243);
  const budget = run.beats.reduce((s, b) => s + (b.budgetMs ?? 1500), 0);
  const spanOf = (r: readonly [number, number]) => Math.round(Math.max(r[0], Math.min(r[1], budget * 1.25)));
  const strokes: number[] = [];
  const zones: { zone: string; t0: number; t1: number }[] = [];
  const held: GroomHeld[] = [];
  const s = spec.side, k = k_(s), fs = other(s);
  /** The body at t as joints (the arms at rest). */
  const bodyJ = (prog: Program, t: number): JointPose => {
    const b = prog.body(t);
    const j = { ...rest } as JointPose;
    j.spine = clampEuler('spine', [j.spine[0] + b.spine, j.spine[1], j.spine[2]]);
    j.chest = clampEuler('chest', [j.chest[0] + b.chest - 0.6 * Math.sin((2 * Math.PI * t) / 3900), j.chest[1], j.chest[2]]);
    j.neck = clampEuler('neck', [j.neck[0] + 0.45 * b.pitch, j.neck[1] + 0.4 * b.yaw, j.neck[2] + 0.4 * b.roll]);
    j.head = clampEuler('head', [j.head[0] + 0.55 * b.pitch, j.head[1] + 0.6 * b.yaw, j.head[2] + 0.6 * b.roll]);
    if (b.look && b.look.w > 0.001) {
      const g = fkFull(j, ZERO);
      const a = aimHead(j, P(chestF(g), b.look.pt));
      const hn = slerpEuler(j.neck, a.neck, b.look.w), hh = slerpEuler(j.head, a.head, b.look.w);
      j.neck = clampEuler('neck', [hn[0], hn[1], hn[2] + 0.4 * b.roll]);
      j.head = clampEuler('head', [hh[0], hh[1], hh[2] + 0.6 * b.roll]);
    }
    return j;
  };
  /** A grip searched on the body at time t (cached by name). */
  const grips = new Map<string, { roll: number; sw: number }>();
  let prog!: Program;
  const grip = (name: string, t: number, build: (g: FkResult, roll: number) => Goal, opts: Parameters<typeof searchGrip>[2] = {}) => {
    let c = grips.get(name);
    if (!c) {
      const j = bodyJ(prog, t);
      const g = fkFull(j, ZERO);
      c = searchGrip(j, (roll) => build(g, roll), opts);
      grips.set(name, c);
    }
    return c;
  };
  const ROLLS = [-90, -60, -30, 0, 30, 60, 90];

  if (spec.kind === 'teeth') {
    // ---- teeth: front, the far side, the near side; a scrub along the brush; then spit ----
    const T = GROOM.teeth, B = GROOM_PROPS.toothbrush;
    const span = spanOf(T.span);
    const a0 = GROOM.raise;
    const zt = T.zones.map((z) => z * span);
    const zStart = [a0, a0 + zt[0], a0 + zt[0] + zt[1]];
    const zEnd = a0 + span;
    const spit = run.spit || budget >= 4200;
    const sp = T.spit;
    const spitAt = zEnd, upAt = spitAt + sp.lean + sp.hold;
    const lowerAt = spit ? upAt + sp.up : zEnd;
    const total = lowerAt + GROOM.lower + 250;
    /** head-frame zones: the bristles' spot, the handle's way out of the mouth (to the hand), the bristles facing. */
    const Z = [
      { name: 'front', H: V(0, 0.05, 0.09), h: V(k * 1, -0.12, 0.38), br: V(0, 0, -1), shape: (g: FkResult, sd: 'l' | 'r') => Math.abs(g.pos[`${sd}_elbow`].y - (g.pos[`${sd}_shoulder`].y - 0.24)) * 2 },
      { name: 'far', H: V(-k * 0.03, 0.05, 0.062), h: V(k * 0.25, -0.08, 1), br: V(k, 0, 0), shape: (g: FkResult, sd: 'l' | 'r') => Math.abs(g.pos[`${sd}_elbow`].y - (g.pos[`${sd}_shoulder`].y - 0.08)) * 3 },
      { name: 'near', H: V(k * 0.03, 0.05, 0.062), h: V(k * 0.42, -0.08, 1), br: V(-k, 0, 0), shape: (g: FkResult, sd: 'l' | 'r') => Math.abs(g.pos[`${sd}_elbow`].y - (g.pos[`${sd}_shoulder`].y - 0.04)) * 3 },
    ];
    const zoneGoal = (zi: number, g: FkResult, roll: number, scrub = V(0, 0, 0)): Goal => {
      const z = Z[zi], F = headF(g);
      const h = D(F, z.h), thumb = h.clone().negate();
      const fingers = rotAbout(ortho(D(F, z.br).negate(), thumb), thumb, roll);
      return { side: s, pt: P(F, z.H).add(scrub), e: B.effector, fingers, palm: palmFrom(s, fingers, thumb), sw: 0 };
    };
    // the spit: the brush hand down in front of the chest, the brush pointing in and forward
    const sinkGoal = (g: FkResult, roll: number): Goal => {
      const F = chestF(g);
      const thumb = D(F, V(-k * 0.45, -0.15, 0.9));
      const fingers = rotAbout(ortho(D(F, V(-k, 0, 0)), thumb), thumb, roll);
      return { side: s, pt: P(F, V(k * 0.06, -0.26, 0.42)), e: B.effector, fingers, palm: palmFrom(s, fingers, thumb), sw: 0 };
    };
    for (let zi = 0; zi < 3; zi++) zones.push({ zone: Z[zi].name, t0: Math.round(zStart[zi]), t1: Math.round(zi < 2 ? zStart[zi + 1] : zEnd) });
    // scrub strokes: each forward stroke of the scrub (from the hand's first arrival to the zone's end)
    for (let t = a0; t < zEnd; t += 1000 / T.hz) strokes.push(Math.round(t));
    const pitch = new Track(0), yaw = new Track(0), roll = new Track(0), spine = new Track(0), chest = new Track(0);
    pitch.to(0, a0, 6);
    yaw.to(zStart[1] - 200, zStart[1] + T.move, -k * 7); roll.to(zStart[1] - 200, zStart[1] + T.move, -k * 6); pitch.to(zStart[1] - 200, zStart[1] + T.move, 4);
    yaw.to(zStart[2] - 200, zStart[2] + T.move, k * 6); roll.to(zStart[2] - 200, zStart[2] + T.move, k * 6); pitch.to(zStart[2] - 200, zStart[2] + T.move, 5);
    if (spit) {
      spine.to(spitAt, spitAt + sp.lean, 18); chest.to(spitAt, spitAt + sp.lean, 10);
      pitch.to(spitAt, spitAt + sp.lean, 20); yaw.to(spitAt, spitAt + sp.lean, 0); roll.to(spitAt, spitAt + sp.lean, 0);
      // the spit: a quick nod down and back
      const ts = spitAt + sp.lean + 180;
      pitch.to(ts, ts + 140, 28); pitch.to(ts + 160, ts + 420, 20);
      spine.to(upAt, upAt + sp.up, 0); chest.to(upAt, upAt + sp.up, 0); pitch.to(upAt, upAt + sp.up, 2);
      zones.push({ zone: 'spit', t0: Math.round(spitAt), t1: Math.round(upAt) });
    } else { yaw.to(zEnd, zEnd + 400, 0); roll.to(zEnd, zEnd + 400, 0); }
    pitch.to(lowerAt, lowerAt + GROOM.lower, 0); yaw.to(lowerAt, lowerAt + 300, 0); roll.to(lowerAt, lowerAt + 300, 0);
    const up = new Track(0);
    up.to(0, a0, 1); up.to(lowerAt, lowerAt + GROOM.lower, 0);
    const ph = R() * Math.PI * 2;
    prog = {
      total,
      body: (t) => ({ spine: spine.at(t), chest: chest.at(t), pitch: pitch.at(t), yaw: yaw.at(t), roll: roll.at(t) }),
      hand: (sd, t, g) => {
        if (sd !== s) return undefined;
        const w = up.at(t);
        if (w <= 0.001) return { w: 0 };
        const cfg = (zi: number) => grip(`z${zi}`, zStart[zi] + 400, (gg, rl) => zoneGoal(zi, gg, rl), { rolls: ROLLS, shape: Z[zi].shape });
        // which zone (the move between zones blends the grips)
        let zi = 0;
        for (let i = 0; i < 3; i++) if (t >= zStart[i] - 0) zi = i;
        const on = t >= a0 && t < zEnd;
        // the scrub (along the brush) with a little up-down, and a slow drift along the teeth
        const sc = on ? Math.sin(2 * Math.PI * T.hz * (t - a0) / 1000 + ph) : 0;
        const dr = on ? Math.sin((2 * Math.PI * (t - a0)) / 1700) : 0;
        const F = headF(g);
        const along = D(F, Z[zi].h);
        const scrub = along.clone().multiplyScalar(T.amp * sc + T.drift * dr).addScaledVector(D(F, V(0, 1, 0)), T.up * Math.cos(2 * Math.PI * T.hz * (t - a0) / 1000 + ph));
        const c = cfg(zi);
        let goal = { ...zoneGoal(zi, g, c.roll, scrub), sw: c.sw };
        if (zi > 0 && t < zStart[zi] + T.move) {
          const cp = cfg(zi - 1);
          const prev = { ...zoneGoal(zi - 1, g, cp.roll), sw: cp.sw };
          goal = blendGoal(prev, goal, ss((t - zStart[zi]) / T.move));
        }
        if (spit && t >= zEnd) {
          const cs = grip('sink', spitAt + sp.lean, (gg, rl) => sinkGoal(gg, rl), { rolls: ROLLS, shape: elbowDown });
          const c2 = cfg(2);
          const last = { ...zoneGoal(2, g, c2.roll), sw: c2.sw };
          goal = blendGoal(last, { ...sinkGoal(g, cs.roll), sw: cs.sw }, ss((t - zEnd) / (sp.lean * 0.8)));
        }
        return { goal, w, on: on && w > 0.999 };
      },
    };
    held.push({ object: 'toothbrush', kind: 'groom', side: s, t0: 0, t1: -1 });
  } else if (spec.kind === 'comb' || spec.kind === 'hairbrush') {
    // ---- comb / hairbrush: strokes front to back over the top, the own side and the far side ----
    const C = GROOM.comb, E = (spec.kind === 'comb' ? GROOM_PROPS.comb : GROOM_PROPS.hairbrush).effector;
    const span = spanOf(C.span);
    const n = Math.max(4, Math.round(span / C.stroke));
    const Tc = C.stroke;
    const a0 = GROOM.raise + 150;
    const cEnd = a0 + n * Tc;
    const total = cEnd + GROOM.lower + 300;
    const fams = ['top', 'own', 'top', 'far', 'own', 'top', 'far', 'top'];
    const BETA: Record<string, number> = { top: k * 12, own: k * 52, far: -k * 24 };
    const ALPHA: Record<string, [number, number]> = { top: [C.a0, C.a1], own: [45, -98], far: [52, -86] };
    const famOf = (i: number) => fams[Math.min(fams.length - 1, Math.max(0, i))];
    /** The stroke's scalp parameters at t: (a, b, off, in the hair). */
    const strokeAt = (t: number): { a: number; b: number; off: number; on: boolean; i: number; u: number } => {
      if (t < a0) { const f = famOf(0); return { a: ALPHA[f][0] + 8, b: BETA[f], off: 0.003 + C.lift * (1 - ss(t / a0)), on: false, i: 0, u: 0 }; }
      const i = Math.min(n - 1, Math.floor((t - a0) / Tc));
      const u = clamp01((t - a0 - i * Tc) / Tc);
      const f = famOf(i), fn = famOf(i + 1);
      if (u < C.contact && t < cEnd) {
        const v = Math.min(1, u / C.contact);
        // (the stroke starts slow in the roots, runs and eases out at the nape)
        const e = 0.5 - 0.5 * Math.cos(Math.PI * v);
        return { a: lerp(ALPHA[f][0], ALPHA[f][1], e), b: BETA[f] * (1 - 0.25 * e), off: 0.003, on: true, i, u };
      }
      const v = (u - C.contact) / (1 - C.contact);
      // (after the last stroke the comb comes off the back of the head round to the hand's side before it goes down)
      if (i === n - 1) return { a: lerp(ALPHA[f][1], -10, ss(v)), b: lerp(BETA[f] * 0.75, k * 85, ss(v)), off: 0.003 + 1.3 * C.lift * ss(v), on: false, i, u };
      const e = ss(v);
      return { a: lerp(ALPHA[f][1], ALPHA[fn][0], e), b: lerp(BETA[f] * 0.75, BETA[fn], e), off: 0.003 + C.lift * Math.sin(Math.PI * v), on: false, i, u };
    };
    for (let i = 0; i < n; i++) { strokes.push(Math.round(a0 + i * Tc)); zones.push({ zone: famOf(i), t0: Math.round(a0 + i * Tc), t1: Math.round(a0 + (i + C.contact) * Tc) }); }
    const combGoal = (g: FkResult, a: number, b: number, off: number, roll: number): Goal => {
      const F = headF(g);
      const q = scalp(a, b, off), q2 = scalp(a - 6, b, off);
      const n0 = D(F, q.n), tan = ortho(D(F, q2.p.clone().sub(q.p)), n0);
      const palm = n0.clone().negate();
      const fingers = rotAbout(tan, n0, roll);
      return { side: s, pt: P(F, q.p), e: E, fingers, palm, sw: 0 };
    };
    // the free hand smooths its own side of the head behind the comb
    const smoothAt = (t: number): { a: number; off: number } => {
      const st = strokeAt(t - 0.16 * Tc);
      const a = st.on ? lerp(28, -78, clamp01((ALPHA.top[0] - st.a) / (ALPHA.top[0] - ALPHA.top[1]))) : lerp(-78, 28, ss(clamp01((st.u - C.contact) / (1 - C.contact))));
      return { a, off: 0.021 + (st.on ? 0 : 0.03 * Math.sin(Math.PI * clamp01((st.u - C.contact) / (1 - C.contact)))) };
    };
    const smoothGoal = (g: FkResult, a: number, off: number, roll: number): Goal => {
      const F = headF(g);
      const q = scalp(a, k_(fs) * 64, off), q2 = scalp(a - 6, k_(fs) * 64, off);
      const n0 = D(F, q.n), tan = ortho(D(F, q2.p.clone().sub(q.p)), n0);
      return { side: fs, pt: P(F, q.p), e: PALM_PT, fingers: rotAbout(tan, n0, roll), palm: n0.clone().negate(), sw: 0 };
    };
    const pitch = new Track(0), roll = new Track(0);
    pitch.to(0, a0, 5);
    for (let i = 0; i < n; i++) {
      const t0 = a0 + i * Tc, f = famOf(i);
      // the head goes with each stroke: down into the comb at the hairline, back with the pull; tilted toward a side stroke
      pitch.to(t0 - 120, t0 + 80, 8); pitch.to(t0 + 0.15 * Tc, t0 + C.contact * Tc, -5);
      roll.to(t0 - 150, t0 + 0.3 * Tc, f === 'own' ? -k * 8 : f === 'far' ? k * 7 : 0);
    }
    pitch.to(cEnd, cEnd + GROOM.lower, 0); roll.to(cEnd, cEnd + GROOM.lower, 0);
    const up = new Track(0), upF = new Track(0);
    up.to(0, a0, 1); up.to(cEnd, cEnd + GROOM.lower, 0);
    upF.to(a0 - 300, a0 + 350, 1); upF.to(cEnd - 300, cEnd + GROOM.lower - 200, 0);
    prog = {
      total,
      body: (t) => ({ spine: 0, chest: -2, pitch: pitch.at(t), yaw: 0, roll: roll.at(t) }),
      hand: (sd, t, g) => {
        if (sd === s) {
          const w = up.at(t);
          if (w <= 0.001) return { w: 0 };
          const st = strokeAt(t);
          const cfg = (f: string) => grip(`c_${f}`, a0 + Math.max(0, fams.indexOf(f)) * Tc + 0.3 * Tc, (gg, rl) => combGoal(gg, lerp(ALPHA[f][0], ALPHA[f][1], 0.4), BETA[f], 0.003, rl), { rolls: ROLLS, shape: elbowSide });
          const ca = cfg(famOf(st.i));
          let goal = { ...combGoal(g, st.a, st.b, st.off, ca.roll), sw: ca.sw };
          if (!st.on && st.i < n - 1 && t >= a0) {
            const cb = cfg(famOf(st.i + 1));
            const e = ss((st.u - C.contact) / (1 - C.contact));
            goal = blendGoal(goal, { ...combGoal(g, st.a, st.b, st.off, cb.roll), sw: cb.sw }, e);
          }
          return { goal, w, on: st.on && w > 0.999 };
        }
        const w = upF.at(t);
        if (w <= 0.001) return { w: 0 };
        const sm = smoothAt(t);
        const c = grip('smooth', a0 + 0.3 * Tc, (gg, rl) => smoothGoal(gg, -20, 0.021, rl), { rolls: ROLLS });
        return { goal: { ...smoothGoal(g, sm.a, sm.off, c.roll), sw: c.sw }, w, on: false };
      },
    };
    held.push({ object: spec.kind, kind: 'groom', side: s, t0: 0, t1: -1 });
  } else if (spec.kind === 'hands') {
    // ---- hands: palm over palm (each on top), the fingers laced, the backs; a shake-off ----
    const H = GROOM.hands;
    const span = spanOf(H.span) - H.shake.ms;
    const parts: { zone: string; share: number }[] = [{ zone: 'palms_r', share: 0.24 }, { zone: 'palms_l', share: 0.18 }, { zone: 'lace', share: 0.22 }, { zone: 'back_r', share: 0.18 }, { zone: 'back_l', share: 0.18 }];
    const a0 = GROOM.raise;
    let t = a0;
    const segs = parts.map((p) => { const z = { zone: p.zone, t0: t, t1: t + p.share * span }; t = z.t1; return z; });
    const shake0 = t, shake1 = t + H.shake.ms;
    const lowerAt = shake1;
    const total = lowerAt + GROOM.lower + 250;
    for (const z of segs) zones.push({ zone: z.zone, t0: Math.round(z.t0), t1: Math.round(z.t1) });
    zones.push({ zone: 'shake', t0: Math.round(shake0), t1: Math.round(shake1) });
    for (let u = a0 + 150; u < shake0 - 100; u += 1000 / H.hz) strokes.push(Math.round(u));
    const Cc = V(0, -0.13, 0.36);
    const MOVE = 220;
    /** The goals of a zone (chest frame) with the rub's phase p (rad). */
    const zoneGoals = (zone: string, g: FkResult, p: number): Record<'l' | 'r', Goal> => {
      const F = chestF(g);
      const c = P(F, Cc);
      const fwd = D(F, V(0, 0, 1)), upv = D(F, V(0, 1, 0)), lat = D(F, V(1, 0, 0));
      const rub = fwd.clone().multiplyScalar(H.slide * 0.5 * Math.sin(p)).addScaledVector(lat, H.side * 0.5 * Math.cos(p));
      const mk = (sd: 'l' | 'r', pt: Vector3, fingers: Vector3, palm: Vector3): Goal => ({ side: sd, pt, e: PALM_PT, fingers: ortho(fingers, palm), palm, sw: 0 });
      const cross = (sd: 'l' | 'r', x: number) => D(F, V(-k_(sd) * x, 0, 1));
      if (zone === 'palms_r' || zone === 'palms_l' || zone === 'start') {
        // the contact plane tilted ~45 deg toward the lower hand (its forearm turns the palm up only so far)
        const top: 'l' | 'r' = zone === 'palms_l' ? 'l' : 'r', bot = other(top);
        const N = upv.clone().multiplyScalar(0.72).addScaledVector(lat, -k_(bot) * 0.69).normalize();
        const o = { [top]: mk(top, c.clone().addScaledVector(N, 0.016).add(rub), cross(top, 0.35), N.clone().negate()), [bot]: mk(bot, c.clone().addScaledVector(N, -0.016).sub(rub), cross(bot, 0.35), N.clone()) } as Record<'l' | 'r', Goal>;
        return o;
      }
      if (zone === 'lace') {
        const slide = fwd.clone().multiplyScalar(0.5 * H.slide * Math.sin(p));
        return {
          l: mk('l', c.clone().addScaledVector(lat, 0.016).add(slide), D(F, V(-0.55, 0.2, 1)), lat.clone().negate()),
          r: mk('r', c.clone().addScaledVector(lat, -0.016).sub(slide), D(F, V(0.55, 0.2, 1)), lat.clone()),
        };
      }
      if (zone === 'back_r' || zone === 'back_l') {
        const top: 'l' | 'r' = zone === 'back_l' ? 'l' : 'r', bot = other(top);
        return {
          [top]: mk(top, c.clone().addScaledVector(upv, 0.016).add(rub), cross(top, 0.4), upv.clone().negate()),
          [bot]: mk(bot, c.clone().addScaledVector(upv, -0.016).sub(rub), cross(bot, 0.15), upv.clone().negate()),
        } as Record<'l' | 'r', Goal>;
      }
      // shake: apart, palms down and in, the hands flicking
      const fl = H.shake.amp * Math.sin(p);
      return {
        l: mk('l', c.clone().addScaledVector(lat, 0.13).addScaledVector(upv, -0.02 + fl), D(F, V(0, -0.5, 1)), D(F, V(-0.5, -0.85, 0))),
        r: mk('r', c.clone().addScaledVector(lat, -0.13).addScaledVector(upv, -0.02 + fl), D(F, V(0, -0.5, 1)), D(F, V(0.5, -0.85, 0))),
      };
    };
    const zoneAt = (tt: number) => { if (tt >= shake0) return 'shake'; for (const z of segs) if (tt < z.t1) return z.zone; return 'shake'; };
    const zoneT0 = (zone: string) => (zone === 'shake' ? shake0 : segs.find((z) => z.zone === zone)!.t0);
    const order = [...segs.map((z) => z.zone), 'shake'];
    const up = new Track(0);
    up.to(0, a0, 1); up.to(lowerAt, lowerAt + GROOM.lower, 0);
    const lean = new Track(0);
    lean.to(0, a0, 1); lean.to(lowerAt, lowerAt + GROOM.lower, 0);
    prog = {
      total,
      body: (tt) => ({ spine: 4 * lean.at(tt), chest: 5 * lean.at(tt), pitch: 0, yaw: 0, roll: 0, look: { pt: Cc, w: 0.6 * lean.at(tt) } }),
      hand: (sd, tt, g) => {
        const w = up.at(tt);
        if (w <= 0.001) return { w: 0 };
        const zone = tt < a0 ? order[0] : zoneAt(tt);
        const hz = zone === 'shake' ? H.shake.hz : H.hz;
        const p = (2 * Math.PI * hz * (tt - (zone === 'shake' ? shake0 : a0))) / 1000;
        const cfg = (z: string, side: 'l' | 'r') => grip(`${z}_${side}`, zoneT0(z) + 200, (gg) => zoneGoals(z, gg, 0)[side], { shape: elbowDown });
        const c = cfg(zone, sd);
        let goal = { ...zoneGoals(zone, g, p)[sd], sw: c.sw };
        const zi = order.indexOf(zone);
        if (zi > 0 && tt < zoneT0(zone) + MOVE) {
          const pz = order[zi - 1], cp = cfg(pz, sd);
          goal = blendGoal({ ...zoneGoals(pz, g, p)[sd], sw: cp.sw }, goal, ss((tt - zoneT0(zone)) / MOVE));
        }
        return { goal, w, on: zone !== 'shake' && tt >= a0 + MOVE && w > 0.999 };
      },
    };
  } else if (spec.kind === 'face') {
    // ---- face: cup the water, up to the face (the head bends to meet it), rub, back down; then wipe ----
    const Fc = GROOM.face;
    const cyc = Fc.cup + Fc.up + Fc.rub + Fc.down;
    const nC = budget >= 4800 ? Fc.cycles[1] : Fc.cycles[0];
    const a0 = GROOM.raise;
    const wipe0 = a0 + nC * cyc - Fc.down; // the last cycle goes on to the wipe instead of down
    const wipe1 = wipe0 + 2 * Fc.wipe;
    const lowerAt = wipe1;
    const total = lowerAt + GROOM.lower + 300;
    const cupC = V(0, -0.15, 0.36);
    /** Phase at t: which part and its progress. */
    const phase = (t: number): { part: 'cup' | 'up' | 'rub' | 'down' | 'wipe'; u: number; c: number } => {
      if (t < a0) return { part: 'cup', u: 0, c: 0 };
      if (t >= wipe0) return { part: 'wipe', u: clamp01((t - wipe0) / (2 * Fc.wipe)), c: nC - 1 };
      const c = Math.floor((t - a0) / cyc), v = t - a0 - c * cyc;
      if (v < Fc.cup) return { part: 'cup', u: v / Fc.cup, c };
      if (v < Fc.cup + Fc.up) return { part: 'up', u: (v - Fc.cup) / Fc.up, c };
      if (v < Fc.cup + Fc.up + Fc.rub) return { part: 'rub', u: (v - Fc.cup - Fc.up) / Fc.rub, c };
      return { part: 'down', u: (v - Fc.cup - Fc.up - Fc.rub) / Fc.down, c };
    };
    for (let c = 0; c < nC; c++) { const t0 = a0 + c * cyc + Fc.cup + Fc.up; strokes.push(Math.round(t0)); zones.push({ zone: 'splash', t0: Math.round(t0), t1: Math.round(t0 + Fc.rub) }); }
    zones.push({ zone: 'wipe', t0: Math.round(wipe0), t1: Math.round(wipe1) });
    const cupGoal = (sd: 'l' | 'r', g: FkResult): Goal => {
      const F = chestF(g);
      const kk = k_(sd);
      const palm = D(F, V(kk * 0.25, 1, 0.15));
      return { side: sd, pt: P(F, cupC.clone().add(V(kk * 0.04, 0, 0))), e: PALM_PT, fingers: ortho(D(F, V(kk * 0.35, 0.15, 1)), palm), palm, sw: 0 };
    };
    const faceGoal = (sd: 'l' | 'r', g: FkResult, x: number, y: number): Goal => {
      const F = headF(g);
      const kk = k_(sd);
      const q = faceAt(kk * x, y, Fc.standoff);
      const n0 = D(F, q.n);
      return { side: sd, pt: P(F, q.p), e: PALM_PT, fingers: ortho(D(F, V(kk * 0.3, 1, 0)), n0), palm: n0.clone().negate(), sw: 0 };
    };
    const onFace = (sd: 'l' | 'r', g: FkResult, t: number): Goal => {
      const ph = phase(t);
      if (ph.part === 'wipe') {
        // twice: from the middle of the face out along the cheeks to the jaw
        const v = (ph.u * 2) % 1;
        return faceGoal(sd, g, lerp(0.022, 0.072, ss(v)), lerp(0.11, 0.035, ss(v)));
      }
      const y = ph.part === 'rub' ? 0.07 + 0.05 * Math.sin(Math.PI * ph.u) : 0.07;
      return faceGoal(sd, g, 0.043, y);
    };
    const pitch = new Track(0), spine = new Track(0), chest = new Track(0);
    spine.to(0, a0, 16); chest.to(0, a0, 9); pitch.to(0, a0, 14);
    for (let c = 0; c < nC; c++) {
      const t0 = a0 + c * cyc;
      // the head comes down to meet the hands (and back up a little to watch them cup the water)
      pitch.to(t0 + Fc.cup - 60, t0 + Fc.cup + Fc.up, 26);
      if (c < nC - 1) pitch.to(t0 + Fc.cup + Fc.up + Fc.rub, t0 + cyc, 14);
    }
    spine.to(lowerAt - 200, lowerAt + GROOM.lower, 0); chest.to(lowerAt - 200, lowerAt + GROOM.lower, 0); pitch.to(wipe1 - 300, lowerAt + GROOM.lower, 0);
    const up = new Track(0);
    up.to(0, a0, 1); up.to(lowerAt, lowerAt + GROOM.lower, 0);
    prog = {
      total,
      body: (t) => ({ spine: spine.at(t), chest: chest.at(t), pitch: pitch.at(t), yaw: 0, roll: 0 }),
      hand: (sd, t, g) => {
        const w = up.at(t);
        if (w <= 0.001) return { w: 0 };
        const ph = phase(t);
        const cc = grip(`cup_${sd}`, a0 + 200, (gg) => cupGoal(sd, gg), { shape: elbowDown });
        const cf = grip(`face_${sd}`, a0 + Fc.cup + Fc.up + 100, (gg) => faceGoal(sd, gg, 0.043, 0.07), { shape: elbowDown });
        const cup = { ...cupGoal(sd, g), sw: cc.sw }, face = { ...onFace(sd, g, t), sw: cf.sw };
        // (between the cup and the face the hands pass in front of the face: out 4 cm on the way)
        if (ph.part === 'cup') return { goal: cup, w };
        if (ph.part === 'up') { const gb = blendGoal(cup, face, ss(ph.u)); gb.pt.addScaledVector(D(headF(g), V(0, 0, 1)), 0.04 * Math.sin(Math.PI * ph.u)); return { goal: gb, w }; }
        if (ph.part === 'down') { const gb = blendGoal(face, cup, ss(ph.u)); gb.pt.addScaledVector(D(headF(g), V(0, 0, 1)), 0.04 * Math.sin(Math.PI * ph.u)); return { goal: gb, w }; }
        return { goal: face, w, on: w > 0.999 };
      },
    };
  } else if (spec.kind === 'scratch') {
    // ---- scratch: the fingertips on the scalp in short bursts, moving round; the head tilted ----
    const S = GROOM.scratch;
    const span = spanOf(S.span);
    const nb = Math.max(2, Math.round(span / (S.burst + S.gap)));
    const a0 = GROOM.raise + 100;
    const sEnd = a0 + nb * (S.burst + S.gap) - S.gap;
    const total = sEnd + 350 + GROOM.lower + 250;
    const spots = [[14, 40], [2, 46], [20, 30], [8, 50]] as const;
    const spotAt = (t: number) => {
      const i = Math.max(0, Math.min(nb - 1, Math.floor((t - a0) / (S.burst + S.gap))));
      const v = t - a0 - i * (S.burst + S.gap);
      const A = spots[i % spots.length], Bs = spots[(i + 1) % spots.length];
      const u = i < nb - 1 && v > S.burst ? ss((v - S.burst) / S.gap) : 0;
      return { a: lerp(A[0], Bs[0], u), b: k * lerp(A[1], Bs[1], u), on: t >= a0 && v <= S.burst && t <= sEnd, lift: u > 0 ? 0.012 * Math.sin(Math.PI * u) : 0, i, v };
    };
    for (let i = 0; i < nb; i++) {
      const t0 = a0 + i * (S.burst + S.gap);
      zones.push({ zone: `spot${i}`, t0: Math.round(t0), t1: Math.round(t0 + S.burst) });
      for (let u = 0; u < S.burst - 50; u += 1000 / S.hz) strokes.push(Math.round(t0 + u));
    }
    const tipGoal = (g: FkResult, a: number, b: number, off: number, roll: number, scr = 0): Goal => {
      const F = headF(g);
      const q = scalp(a, b, 0.012 + off), q2 = scalp(a - 8, b - k * 8, 0.012 + off);
      const n0 = D(F, q.n);
      const tan = ortho(D(F, q2.p.clone().sub(q.p)), n0);
      // the fingers slant into the hair (the tips on the scalp), the palm toward the head
      const fingers = rotAbout(tan.clone().multiplyScalar(0.8).addScaledVector(n0, -0.6).normalize(), n0, roll);
      const palm = ortho(n0.clone().negate(), fingers);
      const along = ortho(fingers, n0);
      return { side: s, pt: P(F, q.p).addScaledVector(along, scr), e: TIPS_PT, fingers, palm, sw: 0 };
    };
    const pitch = new Track(0), roll = new Track(0), yaw = new Track(0);
    // puzzled: the head tilts into the scratching hand, a little down and turned away
    pitch.to(0, a0, 6); roll.to(200, a0 + 300, -k * S.tilt); yaw.to(200, a0 + 300, -k * 6);
    roll.to(a0 + 0.5 * (sEnd - a0), a0 + 0.5 * (sEnd - a0) + 500, -k * (S.tilt + 3));
    pitch.to(sEnd + 300, sEnd + 300 + GROOM.lower, 0); roll.to(sEnd + 300, sEnd + 300 + GROOM.lower, 0); yaw.to(sEnd + 300, sEnd + 300 + GROOM.lower, 0);
    const up = new Track(0);
    up.to(0, a0, 1); up.to(sEnd + 350, sEnd + 350 + GROOM.lower, 0);
    const ph = R() * 6;
    prog = {
      total,
      body: (t) => ({ spine: 0, chest: 0, pitch: pitch.at(t), yaw: yaw.at(t), roll: roll.at(t) }),
      hand: (sd, t, g) => {
        if (sd !== s) return undefined;
        const w = up.at(t);
        if (w <= 0.001) return { w: 0 };
        const sp = spotAt(t);
        const c = grip('tips', a0 + 300, (gg, rl) => tipGoal(gg, spots[0][0], k * spots[0][1], 0, rl), { rolls: ROLLS, shape: (gg, s2) => Math.max(0, gg.pos[`${s2}_shoulder`].y - 0.05 - gg.pos[`${s2}_elbow`].y) * 3 });
        const scr = sp.on ? S.amp * Math.sin(2 * Math.PI * S.hz * (t - a0) / 1000 + ph) : 0;
        return { goal: { ...tipGoal(g, sp.a, sp.b, sp.lift, c.roll, scr), sw: c.sw }, w, on: sp.on && w > 0.999 };
      },
    };
  } else if (spec.kind === 'hat_on' || spec.kind === 'hat_off') {
    // ---- a hat by its brim in both hands, from the chest onto the head (or off it down to the chest) ----
    const Hh = GROOM.hat, HP = GROOM_PROPS.hat;
    const on = spec.kind === 'hat_on';
    /** The hat's pose (world) at t: blended between the chest hold, over the head and on it. */
    const holdP = V(0, -0.04, 0.33), aboveP = V(0, 0.29, 0.06), onP = V(...HP.onHead);
    let tl: { t: number; where: 'chest' | 'above' | 'on' }[];
    const a0 = GROOM.raise;
    let grasp: number, release: number, lowerAt: number, total: number;
    if (on) {
      const t1 = a0 + Hh.hold, t2 = t1 + Hh.up, t3 = t2 + Hh.down, t4 = t3 + Hh.adjust;
      tl = [{ t: 0, where: 'chest' }, { t: t1, where: 'chest' }, { t: t2, where: 'above' }, { t: t3, where: 'on' }];
      grasp = a0 - 150; release = t4; lowerAt = t4; total = t4 + GROOM.lower + 400;
      zones.push({ zone: 'over', t0: Math.round(t1), t1: Math.round(t2) }, { zone: 'onto', t0: Math.round(t2), t1: Math.round(t3) }, { zone: 'set', t0: Math.round(t3), t1: Math.round(t4) });
      strokes.push(Math.round(t3), Math.round(t3 + Hh.adjust * 0.5));
    } else {
      const reach = a0 + 150, t1 = reach + 250, t2 = t1 + 420, t3 = t2 + Hh.up;
      tl = [{ t: 0, where: 'on' }, { t: t1, where: 'on' }, { t: t2, where: 'above' }, { t: t3, where: 'chest' }];
      grasp = reach; release = -1; lowerAt = Infinity; total = t3 + Math.max(900, budget * 1.25 - t3);
      zones.push({ zone: 'off', t0: Math.round(t1), t1: Math.round(t2) }, { zone: 'down', t0: Math.round(t2), t1: Math.round(t3) });
      strokes.push(Math.round(t1));
    }
    const hatPose = (g: FkResult, t: number): { pos: Vector3; q: Quaternion } => {
      const at = (w: 'chest' | 'above' | 'on') => {
        const F = w === 'chest' ? chestF(g) : headF(g);
        return { pos: P(F, w === 'chest' ? holdP : w === 'above' ? aboveP : onP), q: F.q.clone() };
      };
      let i = 0;
      while (i < tl.length - 1 && t >= tl[i + 1].t) i++;
      const A = at(tl[i].where);
      if (i === tl.length - 1) return A;
      const Bp = at(tl[i + 1].where), u = ss((t - tl[i].t) / (tl[i + 1].t - tl[i].t));
      return { pos: A.pos.lerp(Bp.pos, u), q: A.q.slerp(Bp.q, u) };
    };
    const tug = (t: number) => (on && t > release - Hh.adjust && t < release ? Math.sin(Math.PI * (t - (release - Hh.adjust)) / Hh.adjust) : 0);
    const brimGoal = (sd: 'l' | 'r', g: FkResult, t: number): Goal => {
      const hp = hatPose(g, t);
      const kk = k_(sd);
      const X = V(1, 0, 0).applyQuaternion(hp.q), Y = V(0, 1, 0).applyQuaternion(hp.q), Zv = V(0, 0, 1).applyQuaternion(hp.q);
      const pt = hp.pos.clone().addScaledVector(X, kk * HP.grip).addScaledVector(Y, 0.005 - 0.008 * tug(t));
      const palm = X.clone().multiplyScalar(-kk);
      return { side: sd, pt, e: PALM_PT, fingers: ortho(Y.clone().multiplyScalar(0.45).add(Zv), palm), palm, sw: 0 };
    };
    const up = new Track(0);
    up.to(0, a0, 1);
    if (Number.isFinite(lowerAt)) up.to(lowerAt, lowerAt + GROOM.lower, 0);
    const pitch = new Track(0);
    if (on) { pitch.to(tl[1].t, tl[2].t, 8); pitch.to(tl[3].t, release, 2); pitch.to(release, release + GROOM.lower, 0); }
    else { pitch.to(0, a0, 6); pitch.to(tl[2].t, tl[3].t, 4); }
    prog = {
      total,
      body: (t) => ({ spine: 0, chest: 0, pitch: pitch.at(t), yaw: 0, roll: 0 }),
      hand: (sd, t, g) => {
        const w = up.at(t);
        if (w <= 0.001) return { w: 0 };
        const c = grip(`brim_${sd}`, on ? tl[3].t : tl[1].t, (gg) => brimGoal(sd, gg, on ? tl[3].t : tl[1].t), { shape: (gg, s2) => Math.max(0, gg.pos[`${s2}_elbow`].y - gg.pos[`${s2}_shoulder`].y) * 2 });
        const ch = grip(`hold_${sd}`, on ? 0 : tl[3].t, (gg) => brimGoal(sd, gg, on ? 0 : tl[3].t));
        const nearHead = (() => { const a = tl.findIndex((x) => x.where === 'above'); return on ? clamp01((t - tl[1].t) / (tl[a].t - tl[1].t)) : 1 - clamp01((t - tl[a].t) / (tl[3].t - tl[a].t)); })();
        const sw = lerp(ch.sw, c.sw, ss(nearHead));
        const holding = t >= grasp && (release < 0 || t <= release);
        return { goal: { ...brimGoal(sd, g, t), sw }, w, on: holding && w > 0.999 };
      },
    };
    held.push({ object: 'hat', kind: on ? 'hat_on' : 'hat_off', side: s, t0: Math.round(on ? a0 - 120 : grasp), t1: on ? Math.round(release) : -1 });
  } else {
    // ---- tie: gather the hair from the sides to the back, hold the ponytail, loop a band round it ----
    const Tt = GROOM.tie;
    const a0 = GROOM.raise + 100;
    const g1 = a0 + 2 * (Tt.gather + Tt.back);
    const loopMs = (Tt.loops * 1000) / Tt.loopHz;
    const l1 = g1 + 300 + loopMs, p1 = l1 + Tt.pull;
    const lowerAt = p1 + 150;
    const total = lowerAt + GROOM.lower + 300;
    zones.push({ zone: 'gather', t0: Math.round(a0), t1: Math.round(g1) }, { zone: 'loop', t0: Math.round(g1 + 300), t1: Math.round(l1) });
    for (let i = 0; i < 2; i++) strokes.push(Math.round(a0 + i * (Tt.gather + Tt.back)));
    for (let i = 0; i < Tt.loops; i++) strokes.push(Math.round(g1 + 300 + (i * 1000) / Tt.loopHz));
    const tail = scalp(-104, 0, 0.045);
    const sideGoal = (sd: 'l' | 'r', g: FkResult, a: number, b: number, off: number): Goal => {
      const F = headF(g);
      const q = scalp(a, k_(sd) * b, off), q2 = scalp(a - 8, k_(sd) * (b - 6), off);
      const n0 = D(F, q.n);
      return { side: sd, pt: P(F, q.p), e: PALM_PT, fingers: ortho(D(F, q2.p.clone().sub(q.p)), n0), palm: n0.clone().negate(), sw: 0 };
    };
    const tailGoal = (sd: 'l' | 'r', g: FkResult, t: number): Goal => {
      const F = headF(g);
      const n0 = D(F, tail.n);
      if (sd === s) {
        // the fist round the ponytail just behind the head, the fingers wrapped across it
        const across = D(F, V(-k, 0, 0));
        return { side: sd, pt: P(F, tail.p), e: PALM_PT, fingers: ortho(across.clone().addScaledVector(n0, -0.3), n0), palm: n0.clone().negate(), sw: 0 };
      }
      // the other hand loops the band round it (a circle about the tail's axis), then pulls it tight
      const v = clamp01((t - g1 - 300) / loopMs);
      const ang = 2 * Math.PI * Tt.loops * v;
      const ax1 = D(F, V(1, 0, 0)), ax2 = ortho(D(F, V(0, 1, 0)), n0);
      const pull = clamp01((t - l1) / Tt.pull);
      const pt = P(F, tail.p).addScaledVector(n0, 0.045 + 0.04 * pull).addScaledVector(ax1, 0.03 * Math.cos(ang) * (1 - pull)).addScaledVector(ax2, 0.03 * Math.sin(ang) * (1 - pull));
      return { side: sd, pt, e: TIPS_PT, fingers: ortho(n0.clone().negate().addScaledVector(ax1, k * 0.4), ax2), palm: ax2.clone(), sw: 0 };
    };
    const gatherAt = (sd: 'l' | 'r', g: FkResult, t: number): Goal => {
      const i = Math.min(1, Math.floor((t - a0) / (Tt.gather + Tt.back)));
      const v = t - a0 - i * (Tt.gather + Tt.back);
      if (t < a0) return sideGoal(sd, g, -2, 82, 0.05);
      if (v < Tt.gather) { const e = ss(v / Tt.gather); return sideGoal(sd, g, lerp(-2, -80, e), lerp(82, 34, e), 0.021); }
      const e = ss((v - Tt.gather) / Tt.back);
      return sideGoal(sd, g, lerp(-80, -2, e), lerp(34, 82, e), 0.021 + 0.035 * Math.sin(Math.PI * e));
    };
    const up = new Track(0);
    up.to(0, a0, 1); up.to(lowerAt, lowerAt + GROOM.lower, 0);
    const pitch = new Track(0);
    pitch.to(0, a0, 9); pitch.to(lowerAt, lowerAt + GROOM.lower, 0);
    prog = {
      total,
      body: (t) => ({ spine: 0, chest: -3, pitch: pitch.at(t), yaw: 0, roll: 0 }),
      hand: (sd, t, g) => {
        const w = up.at(t);
        if (w <= 0.001) return { w: 0 };
        const cs = grip(`side_${sd}`, a0 + 300, (gg) => sideGoal(sd, gg, -40, 60, 0.021));
        const ct = grip(`tail_${sd}`, g1 + 600, (gg) => tailGoal(sd, gg, g1 + 600));
        const ga = { ...gatherAt(sd, g, t), sw: cs.sw };
        if (t < g1) return { goal: ga, w, on: t >= a0 && (t - a0) % (Tt.gather + Tt.back) < Tt.gather && w > 0.999 };
        const tg = { ...tailGoal(sd, g, t), sw: ct.sw };
        return { goal: blendGoal({ ...gatherAt(sd, g, g1 - 1), sw: cs.sw }, tg, ss((t - g1) / 300)), w, on: sd === s && t > g1 + 300 && w > 0.999 };
      },
    };
  }

  // ---------- frames ----------
  const total = Math.round(prog.total);
  const keys: GroomKey[] = [];
  const errs: [number, number][] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const from = inp.from;
  const n = Math.max(1, Math.ceil(total / FRAME_MS));
  /** The arm at the first frame of full weight (a raise blends from rest to it) and at the last (a lowering blends from it). */
  const upArm: Partial<Record<'l' | 'r', Partial<Record<JointName, Euler>>>> = {};
  const lastFull: Partial<Record<'l' | 'r', Partial<Record<JointName, Euler>>>> = {};
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const midArm: Partial<Record<'l' | 'r', Partial<Record<JointName, Euler>>>> = {};
  /** The way up / down: the hand in front of the lower chest, the palm in, the fingers forward and up. */
  const midGoal = (sd: 'l' | 'r', g: FkResult): Goal => {
    const F = chestF(g), kk = k_(sd);
    const palm = D(F, V(-kk, 0, 0));
    return { side: sd, pt: P(F, V(kk * 0.14, -0.08, 0.3)), e: PALM_PT, fingers: ortho(D(F, V(0, 0.5, 1)), palm), palm, sw: 20 };
  };
  const fullAt = (sd: 'l' | 'r', t0: number): Partial<Record<JointName, Euler>> | undefined => {
    for (let t = t0; t <= total; t += FRAME_MS / 2) {
      const jj = bodyJ(prog, t);
      const h = prog.hand(sd, t, fkFull(jj, ZERO), jj);
      if (h?.goal && h.w >= 0.999) return solveGoal(jj, h.goal).arm;
    }
    return undefined;
  };
  for (let i = 0; i <= n; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const j = bodyJ(prog, tt);
    const g = fkFull(j, ZERO);
    const e: [number, number] = [NaN, NaN];
    for (const sd of ['l', 'r'] as const) {
      const h = prog.hand(sd, tt, g, j);
      if (!h || !h.goal || h.w <= 0.001) { delete prevWrist[sd]; continue; }
      if (h.w >= 0.999) {
        const r = solveGoal(j, { ...h.goal, ...(prevWrist[sd] ? { wrist0: prevWrist[sd] } : {}) });
        for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
        lastFull[sd] = r.arm;
        prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
        if (h.on) e[sd === 'l' ? 0 : 1] = Math.round(r.err * 10000) / 10000;
        continue;
      }
      // raising (no full frame yet): toward the first full frame's arm; lowering: from the last one's
      const target = lastFull[sd] ?? (upArm[sd] ??= fullAt(sd, tt));
      if (!target) continue;
      // via the hand in front of the chest (up in front and down in front, not out round the side), each half the
      // anatomical in-between: the bone direction on a great circle, the twist through its feasible interval
      // (a hand behind the head comes straight down at the side: through the front it would pass through the head)
      const T = { ...rest, ...target } as JointPose;
      const gT = fkFull(T, ZERO);
      // (only for a hand raised over the shoulder: a hand at the waist comes straight up to it)
      const hp = handPoint(gT, sd, PALM_PT);
      const front = hp.y > gT.pos[`${sd}_shoulder`].y && hp.clone().sub(gT.pos.head).applyQuaternion(gT.rot.head.clone().invert()).z > 0.02;
      const mid = front ? (midArm[sd] ??= solveGoal(j, midGoal(sd, g)).arm) : undefined;
      const M = mid ? ({ ...rest, ...mid } as JointPose) : undefined;
      const bl = !M ? anatomicalBlend(rest, T, h.w) : h.w < 0.5 ? anatomicalBlend(rest, M, ss(h.w / 0.5)) : anatomicalBlend(M, T, ss((h.w - 0.5) / 0.5));
      for (const nm of ARM_J[sd]) j[nm] = bl[nm];
      prevWrist[sd] = target[`${sd}_wrist`] as Euler;
    }
    let out = j;
    if (tt < GROOM.blendIn) {
      const u = ss(tt / GROOM.blendIn);
      out = Object.fromEntries(JOINTS.map((nm) => [nm, slerpEuler(from[nm], j[nm], u)])) as JointPose;
    }
    keys.push({ tMs: Math.round(tt), joints: out, beatIndex: beatAt(tt), kind: i === n ? 'pose' : 'hold' });
    errs.push(e);
  }
  return { keys, durationMs: total, beatMs, held, strokesMs: strokes, zonesMs: zones, err: errs };
}

/** A grooming window of the clip (clip.groom): the run [t0, t1] (ms), its kind and working hand. */
export interface ClipGroom { kind: GroomKind; side: 'l' | 'r'; t0: number; t1: number }
