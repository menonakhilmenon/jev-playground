// Juggling, yoga balance poses and putting on a jacket (docs/jugyoga.md): "juggle" / "juggle three balls", "do the yoga
// tree pose" / "tree pose" / "stand on one leg yoga", "warrior pose" / "warrior two", and "put on a jacket" / "put on
// your coat" / "take off your jacket" are staged for the whole clip, solved per frame.
//
// Why (audit 1223g, out/jugyoga/before seeds 5901-5906): the beats' picks could not act these out. "juggle" got
// beckon arms on a lean_forward / look_down (the hands idle at the waist, no balls, no throws). "do the yoga tree pose"
// got raise_overhead arms on standing legs (or a kick_right / a custom "stand on the left leg" pose: the raised foot
// kicked back behind the body, never on the inner thigh); "stand on one leg yoga" went to hop.ts's balance (the knee
// up in front, arms out). "warrior two" got lunge_left with arm_out_side (a forward lunge, the arms out but the feet in
// line, the front foot not turned out); "warrior pose" got stand_wide with cross_chest arms. "put on a jacket" was
// reach_forward then arm_out_side (a reach and a T-pose), no jacket, no sleeves.
//
// The body is solved per frame on door.ts's standing model (solveDoorFrame: fall.solveBody, the feet planted, lifted or
// stepping), the head aimed first (handlook.aimHead, offsets on top), then the hands through table.ts's grip solve
// (solveGoal / bestGrip on per-hold goals in the chest / hips / head frames of the posed body, or a per-frame goal):
//   - juggle: a 3-ball cascade (ball.ts's ball prop, BALL_STAGING's flight constants): the balls start 2 + 1 in the
//     hands; throws alternate hands every b = 367-400 ms (2.5-2.7 throws/s, 1.25-1.36 per hand), each ball's flight
//     T = 3b - dwell (0.83-0.87 s) from the inner throw point to the other hand's outer catch point, peaking ~25 cm over
//     the head; the hands scoop in small loops (caught outside, carried down and in, thrown up from inside, back out
//     over the top), palms up, elbows bent by the body, the eyes up at the apex; a ball is on the hand from its catch
//     to its throw (its centre set from the solved palm per frame: no miss), its flight the exact parabola between the
//     solved hand points; at the end the last three are caught and held (2 + 1) and the hands lowered;
//   - tree: the weight onto the standing leg (the pelvis over its foot), the raised foot's sole up the inside of the
//     standing leg onto the inner thigh (the knee solved on the circle the thigh and shin leave: the ankle exactly on
//     its spot, the knee turned out ~70-75 deg against the chest: the hip's external rotation limit, helped by the
//     pelvis opened 12 deg), the standing leg straightened (175 deg), the hands to prayer at the chest, then up
//     overhead, a sway at the ankle, back down;
//   - warrior II: the front foot steps out to the side (1.12-1.18 m stance), turns out on its heel, the back foot in
//     12 deg, the pelvis opened 45 deg toward the front leg with the chest counter-twisted to face ahead, the arms up
//     level to a T, the front knee bends over the ankle (~104 deg) as the pelvis drops, both legs re-solved onto their
//     planted feet (pin), the gaze over the front hand; held with breaths, then back up and the feet together;
//   - jacket (put on / take off): the jacket from a coat stand by its collar, one arm threaded down its sleeve, swung
//     round behind the back, the other arm back into the second sleeve, a shrug onto the shoulders, a tug of the
//     lapels and a zip up (take off: the same played backward, the jacket hung back up). The jacket is a cloth prop of
//     points (props.ts jacketObject: a body panel and two sleeve tubes) whose sleeves follow the arm bones once on.
// No mocap; ordinary timings (juggling: Shannon's (F + D) H = (V + D) B with a dwell ratio ~0.42). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, OFFSETS, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir, LegPlant } from './fall.js';
import { addHead, solveDoorFrame, type DFrame } from './door.js';
import { HandLine, Track, bestGrip, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, handInHead, handPoint, type HandPt } from './groom.js';
import { aimHead } from './handlook.js';
import { aimLeg } from './chair.js';
import { ankleFrom, solveLeg } from './gait.js';
import { jointViolations, projectFeasible } from './anatomy/feasible.js';
import { slerpEuler } from './motionlib/adapt.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the beats' picks; env HUMANOID_JUGGLE=0 / HUMANOID_YOGA=0 / HUMANOID_JACKET=0). */
export const JUGGLE_STAGING = { on: env?.HUMANOID_JUGGLE !== '0' };
export const YOGA_STAGING = { on: env?.HUMANOID_YOGA !== '0' };
export const JACKET_STAGING = { on: env?.HUMANOID_JACKET !== '0' };

export type JyKind = 'juggle' | 'tree' | 'warrior' | 'jacket_on' | 'jacket_off';
export interface JySpec {
  kind: JyKind;
  /** juggle: the hand that holds two balls and throws first; tree: the raised leg; warrior: the front leg; jacket: the first arm into its sleeve. */
  side: 'l' | 'r';
  /** The side was named by the words (else a default / the script's words). */
  named?: boolean;
}

// ---------- words ----------
/** Juggling with balls (or nothing named): "juggle", "juggles three balls", "juggling skillfully"; not "juggle work and family". */
const JUGGLE_W = /\bjuggl(?:e|es|ed|ing)\b(?!\s+(?:work|family|jobs?|responsibilit\w*|commitments?|tasks?|priorit\w*|bills?|careers?|schedules?|deadlines?|duties|demands|roles?|act\b|things|life|kids|school|stud\w*|projects?|clients?|meetings?|emails?|budgets?|numbers|books|accounts|finances|chores|time|multiple|two|several|many|both|knives|clubs|pins|torches|chainsaws|fire)\b)/;
const JUGGLE_OK_TAIL = /^(?:$|[,.;!?]|(?:and|then|while|like|for|in|on|at|happily|skillfully|expertly|smoothly|well|fast|quickly|slowly|confidently|casually|playfully|again|now|some|around|nicely)\b|with\s+(?:(?:three|3|some|the|a\s+few|colou?red|red|juggling)\s+)*(?:balls|beanbags|bean\s+bags)\b|(?:(?:three|3|some|the|a\s+few|colou?red|red|juggling|tennis|small|little|bean)\s+)*(?:balls|beanbags|bags|oranges|apples)\b)/;
const NOT_JUGGLE = /\bjuggling act\b|\bjuggl\w*\s+(?:between|among)\b|\bjuggl\w*\s+(?:his|her|their|my|your|our)\s+(?!balls?\b)/;
/** Tree pose: "tree pose", "the yoga tree pose", "yoga tree", "vrksasana"; "stand on one leg" with yoga words. */
const TREE_W = /\btree\s+(?:pose|position|stance|asana)\b|\byoga\s+tree\b|\bvr(?:i|)ksh?asana\b/;
const YOGA_BAL_W = /\byoga\b[^.;]{0,40}\b(?:stand\w*|balanc\w*|pos(?:e|es|ing))\b[^.;]{0,15}\bon\s+(?:one|a\s+single|(?:the|your|his|her|their|my)\s+(?:left|right))\s+(?:leg|foot)\b|\b(?:stand\w*|balanc\w*|pos(?:e|es|ing))\b[^.;]{0,15}\bon\s+(?:one|a\s+single|(?:the|your|his|her|their|my)\s+(?:left|right))\s+(?:leg|foot)\b[^.;]{0,40}\byoga\b|\byoga\s+balance(?:\s+pose)?\b/;
/** Warrior II: "warrior two", "warrior 2", "warrior ii", "warrior pose", "virabhadrasana ii"; not warrior one / three. */
const WARRIOR_W = /\bwarrior\s+(?:two|2|ii)\b|\bwarrior(?:\s+(?:two|2|ii))?\s+(?:pose|position|stance)\b|\byoga\s+warrior\b|\bvirabhadrasana(?:\s+(?:ii|2|two))?\b(?!\s+(?:i|1|one|iii|3|three)\b)/;
const NOT_YOGA = /\bfamily\s+tree\b|\bwarrior\s+(?:one|1|i|three|3|iii)\b|\bwarriors?\s+(?:princess|cat|of|in)\b|\bweekend\s+warrior\b|\broad\s+warrior\b/;
/** Jackets / coats (put on, take off). */
const GARMENT = '(?:(?:\\w+|rain|leather|denim|winter|warm|heavy|light|puffy|puffer|suit|sport|bomber|varsity)\\s+)?(?:jacket|coat|blazer|overcoat|raincoat|parka|anorak|windbreaker|cardigan|hoodie)';
const DETW = '(?:a|an|the|your|his|her|their|my|one\'s)';
const JACKET_ON_W = new RegExp(`\\bput(?:s|ting)?\\s+on\\s+${DETW}\\s+${GARMENT}\\b|\\bput(?:s|ting)?\\s+${DETW}\\s+${GARMENT}\\s+(?:back\\s+)?on\\b|\\bdon(?:s|ning|ned)?\\s+${DETW}\\s+${GARMENT}\\b|\\bslip(?:s|ping|ped)?\\s+(?:on|into)\\s+${DETW}\\s+${GARMENT}\\b|\\bget(?:s|ting)?\\s+(?:into|in)\\s+${DETW}\\s+${GARMENT}\\b`);
const JACKET_OFF_W = new RegExp(`\\b(?:take|takes|taking|took|pull\\w*|slip\\w*|shrug\\w*)\\s+off\\s+${DETW}\\s+${GARMENT}\\b|\\b(?:take|takes|taking|took|pull\\w*|slip\\w*|shrug\\w*)\\s+${DETW}\\s+${GARMENT}\\s+off\\b|\\bremov(?:e|es|ed|ing)\\s+${DETW}\\s+${GARMENT}\\b`);
const NOT_JACKET = /\bjacket\s+potato\w*|\bdust\s+jacket\b|\bstrait\s*-?\s*jacket\b|\blife\s+(?:jacket|vest)\b|\bcoats?\s+of\s+(?:paint|varnish|arms|primer|wax|lacquer|polish|stain|mail)\b|\bcoat\s+(?:hanger|rack|check)\b|\bfur\s+coat\s+of\b/;
/** Moving / seated / lying prompts: left to the router. */
const NOT_STAGE = /\bwalk\w*|\brun(?:s|ning)?\b|\bran\b|\bjog\w*|\bdanc\w*|\bsit(?:s|ting)?\b|\bseated\b|\blie down\b|\blying\b|\bdriv\w*|\bcycl\w*|\bbik\w*|\bswim\w*|\bfalls?\b|\bfell\b|\bcrawl\w*|\bunicycl\w*/;
const SIDE_RE = /\b(left|right)\b/;

/** The staging a prompt names, or undefined. */
export function jyOf(text: string): JySpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim() || NOT_STAGE.test(s)) return undefined;
  const hits: [JyKind, number][] = [];
  if (JUGGLE_STAGING.on && !NOT_JUGGLE.test(s)) {
    const m = JUGGLE_W.exec(s);
    if (m && JUGGLE_OK_TAIL.test(s.slice(m.index + m[0].length).trim())) hits.push(['juggle', m.index]);
  }
  if (YOGA_STAGING.on && !NOT_YOGA.test(s)) {
    const a = s.search(TREE_W), b = s.search(YOGA_BAL_W), c = s.search(WARRIOR_W);
    if (a >= 0 || b >= 0) hits.push(['tree', Math.min(...[a, b].filter((x) => x >= 0))]);
    if (c >= 0) hits.push(['warrior', c]);
  }
  if (JACKET_STAGING.on && !NOT_JACKET.test(s)) {
    const a = s.search(JACKET_ON_W), b = s.search(JACKET_OFF_W);
    if (a >= 0) hits.push(['jacket_on', a]);
    if (b >= 0) hits.push(['jacket_off', b]);
  }
  if (!hits.length) return undefined;
  hits.sort((x, y) => x[1] - y[1]);
  const kind = hits[0][0];
  const spec: JySpec = { kind, side: 'r' };
  const sd = sideWords(kind, s);
  if (sd) { spec.side = sd; spec.named = true; }
  return spec;
}
/** The side the words name for a kind (juggle / jacket: the hand; tree: the raised leg; warrior: the front leg). */
function sideWords(kind: JyKind, s: string): 'l' | 'r' | undefined {
  const L = (w: string) => (w === 'left' ? 'l' : 'r') as 'l' | 'r';
  const O = (w: string) => (w === 'left' ? 'r' : 'l') as 'l' | 'r';
  if (kind === 'tree') {
    let m = s.match(/\b(?:stand\w*|balanc\w*)\s+on\s+(?:the\s+|your\s+|his\s+|her\s+|their\s+|my\s+)?(left|right)\s+(?:leg|foot)\b/);
    if (m) return O(m[1]);
    m = s.match(/\b(left|right)\s+(?:foot|leg|knee)\s+(?:up|on|onto|to|against|raised|lifted|bent)\b/) ?? s.match(/\b(?:lift|raise|bend|place|put|bring)\w*\s+(?:the\s+|your\s+|his\s+|her\s+|their\s+|my\s+)?(left|right)\s+(?:foot|leg|knee)\b/);
    if (m) return L(m[1]);
    return undefined;
  }
  if (kind === 'warrior') {
    const m = s.match(/\b(left|right)\s+(?:foot|leg|knee)\s+(?:forward|front|out|bent)\b/) ?? s.match(/\b(?:lunge|lunging|bend\w*|step\w*)\s+(?:to\s+the\s+|the\s+|your\s+|with\s+the\s+)?(left|right)\b/) ?? s.match(/\b(?:to|on)\s+the\s+(left|right)(?:\s+side)?\b/);
    return m ? L(m[1]) : undefined;
  }
  const m = s.match(/\b(left|right)\s+(?:hand|arm)\b/) ?? s.match(/\b(left|right)[- ]handed\b/);
  return m ? L(m[1]) : undefined;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string; dominantHand?: string }[] } }
export interface JyBeat { beatIndex: number; budgetMs?: number }
export interface JyRun { spec: JySpec; beats: JyBeat[] }

/** The run: every beat of the clip (the prompt names the act; it is the whole clip). */
export function jyRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): JyRun | undefined {
  if (!d.plan || !d.beats.length) return undefined;
  const spec0 = jyOf(d.prompt);
  if (!spec0) return undefined;
  let spec = spec0;
  if (!spec.named && (spec.kind === 'tree' || spec.kind === 'warrior')) {
    // the leg the script's words name ("lift the left foot onto the right thigh", "lunge_left", "look_left")
    const words = [...(d.plan.script?.beats.map((b) => b.action) ?? []), ...d.plan.beats.map((b) => b.phrase)].join(' ; ').toLowerCase();
    const sd = sideWords(spec.kind, words);
    if (sd) spec = { ...spec, side: sd };
    else if (spec.kind === 'warrior' && SIDE_RE.test(words)) spec = { ...spec, side: words.match(SIDE_RE)![1] === 'left' ? 'l' : 'r' };
  }
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function jyParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, deg).
 *   juggle: the beat b (one throw, the hands alternating) 11 or 12 frames (367 / 400 ms), the dwell 8 / 10 frames
 *     (267 / 333 ms: a ball's time in a hand), the flight 3b - dwell (833 / 867 ms); 17-19 throws; the hands' loop in
 *     the pelvis frame: 0.3 m forward, caught 0.235 m out, thrown 0.105 m out, the scoop 9 cm deep, the hand rising
 *     5 cm after the throw; a juggling ball of r 3.4 cm;
 *   tree: the pelvis 10.5 cm over the standing foot, the foot's sole on the thigh 35-50% of the way to the knee, the
 *     raised knee turned out 75-85 deg, its thigh 35 deg under the horizontal; prayer 1.6-2 s, overhead 2.6-3.4 s;
 *     the sway 7 mm at 0.35 Hz (+ 4 mm at 0.9 Hz);
 *   warrior: the stance 1.12-1.18 m (wider and the back leg runs out of reach with the front knee at 100 deg), the
 *     front foot out 80 deg asked (~44 deg reached against the start's facing: the hip's twist), the back foot in
 *     12 deg, the pelvis open 45 deg, the front knee 100 deg asked, the hold 3.2-4 s.
 */
export const JUGGLE = { r: 0.034, beat: [11, 12] as const, dwell: { 11: 8, 12: 10 } as Record<number, number>, throws: [17, 19] as const, fwd: 0.3, outer: 0.235, inner: 0.105, depth: 0.09, rise: 0.05 };
export const TREE = { shift: 0.105, open: 12, along: [0.35, 0.5] as const, turnout: [75, 85] as const, drop: 35, prayer: [1600, 2000] as const, overhead: [2600, 3400] as const, sway: [0.007, 0.35, 0.004, 0.9] as const };
export const WARRIOR = { stance: [1.12, 1.18] as const, frontYaw: 80, backYaw: 12, open: 45, knee: 100, hold: [3200, 4000] as const };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const G = 9.81;
const THIGH = Math.abs(OFFSETS.l_knee[1]), SHIN = Math.abs(OFFSETS.l_ankle[1]);
/** Hip joint to ankle with the knee at 176 deg (a straight standing leg). */
const STRAIGHT_LEN = Math.sqrt(THIGH * THIGH + SHIN * SHIN + 2 * THIGH * SHIN * Math.cos(4 * DEG));
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const LEG_J: Record<'l' | 'r', JointName[]> = { l: ['l_hip', 'l_knee', 'l_ankle'], r: ['r_hip', 'r_knee', 'r_ankle'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };

// ---------- frames of the posed body ----------
interface Fr { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
const frameOf = (g: FkResult, j: 'chest' | 'hips' | 'head'): Fr => ({ o: g.pos[j].clone(), r: V(1, 0, 0).applyQuaternion(g.rot[j]), u: V(0, 1, 0).applyQuaternion(g.rot[j]), f: V(0, 0, 1).applyQuaternion(g.rot[j]) });
const at = (F: Fr, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Fr, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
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
export interface JyKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold'; shoulders?: [number, number] }
/** A ball's drawn path (run frame [tMs, x, y, z]) and colour. */
export interface JyBall { type: string; r: number; path: [number, number, number, number][] }
/** The jacket's cloth (props.ts JacketLike): its points per sample ([tMs, x, y, z, ...] run frame) and the coat stand. */
export interface JyJacket { path: number[][]; stand: { x: number; z: number; yaw: number } }
export interface JyEvents {
  /** juggle: the throws [tMs, hand, ball] and the catches [tMs, hand, ball], the flights' apex heights (m), the head top (m). */
  throws: [number, 'l' | 'r', number][]; catches: [number, 'l' | 'r', number][]; apex: number[]; headTop?: number;
  /** tree / warrior: the hold window (the pose reached, before it is left), the prayer and the overhead windows. */
  hold?: [number, number]; prayer?: [number, number]; overhead?: [number, number];
  /** jacket: the phases (ms): picked up, the first sleeve on, the swing behind, the second sleeve on, the shrug, the lapels, the zip. */
  phases: Record<string, [number, number]>;
}
export interface JyRoutine {
  keys: JyKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  balls: JyBall[];
  jacket?: JyJacket;
  events: JyEvents;
  /** The judge's moving support (steps / one-leg stance) and flight windows (none). */
  dyn: boolean;
  err: number[]; pen: number[];
}
export interface JyInput { run: JyRun; from: JointPose; rest: JointPose; seed?: number }

interface FStep { s: 'l' | 'r'; t0: number; t1: number; to: { x: number; z: number; yaw: number }; arc: number; pivot?: boolean }
interface Add { lean?: number; dip?: number; hp?: number; hy?: number; hr?: number; twist?: number; roll?: number; sh?: number; shx?: number; shz?: number }
/** A raised leg placed per frame (tree): its ankle target, the knee's wanted direction (heading frame) and the ankle's plantar flexion, by weight w. */
interface LegFix {
  s: 'l' | 'r'; w: number; ankle: Vector3; point: number;
  /** The knee's direction for a turnout / a drop under the horizontal (deg); the wanted pair, the blend toward it (0 = the knee forward and low). */
  dirOf: (turn: number, drop: number) => Vector3; turn: number; drop: number; ko: number;
  /** The ankle's spot when placed (the feasible turnout is searched there once). */
  holdAnkle: Vector3; holdPoint: number;
}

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
  tr: { lean: Track; roll: Track; twist: Track; dip: Track; shx: Track; shz: Track; hp: Track; hy: Track; hr: Track; lw: Track; shL: Track; shR: Track };
  adds: ((t: number) => Add)[];
  steps: FStep[];
  lift: Record<'l' | 'r', Track>; fpitch: Record<'l' | 'r', Track>;
  /** The look point (heading frame from the start's pelvis; y absolute), per time. */
  look: (t: number) => Vector3;
  legFix?: (t: number, g: FkResult) => LegFix | undefined;
  /** The pelvis over the feet's spots without turning their rest offsets with the feet (feet that turn in place). */
  centreNoYaw?: boolean;
  /** The body's heading (deg, + left) per time. */
  yaw?: Track;
  /** A standing leg straightened (the pelvis raised over its planted foot until the knee is ~176 deg), by weight. */
  straight?: { s: 'l' | 'r'; w: Track };
  /** The planted feet held exactly where door.ts's soft model lets them drift (warrior: the wide bent stance): both legs re-solved to their plants. */
  pin?: boolean;
  ev: JyEvents;
}

export function jyRoutine(inp: JyInput): JyRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 6151);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  const tr = { lean: new Track(0), roll: new Track(0), twist: new Track(0), dip: new Track(0), shx: new Track(0), shz: new Track(0), hp: new Track(0), hy: new Track(0), hr: new Track(0), lw: new Track(0), shL: new Track(0), shR: new Track(0) };
  const restG = (sd: 'l' | 'r'): GoalFn => (_t, g) => asIs(g, sd);
  const cur: Record<'l' | 'r', { name: string; fn: GoalFn }> = { l: { name: 'rest', fn: restG('l') }, r: { name: 'rest', fn: restG('r') } };
  const holdTo = (sd: 'l' | 'r', t1: number) => { const L = lines[sd]; if (t1 > L.t) L.hold(cur[sd].name, t1 - L.t, cur[sd].fn); };
  const go = (sd: 'l' | 'r', t0: number, name: string, dur: number, fn: GoalFn, holdMs = 0) => { holdTo(sd, t0); lines[sd].move(name, dur, fn, holdMs); cur[sd] = { name, fn }; };
  lines.l.hold('rest', 1, restG('l'));
  lines.r.hold('rest', 1, restG('r'));
  const X: Ctx2 = {
    C, R, rr, lines, go, holdTo, restG, cur, tr, adds: [], steps: [], lift: { l: new Track(0), r: new Track(0) }, fpitch: { l: new Track(0), r: new Track(0) },
    look: () => V(0, 1.45, 2.6), ev: { throws: [], catches: [], apex: [], phases: {} },
  };
  let prog: { total: number; dyn: boolean; reverse?: boolean; post?: (keys: JyKey[], gs: FkResult[]) => { balls?: JyBall[]; jacket?: JyJacket } };
  if (spec.kind === 'juggle') prog = juggleProg(X, spec);
  else if (spec.kind === 'tree') prog = treeProg(X, spec);
  else if (spec.kind === 'warrior') prog = warriorProg(X, spec);
  else prog = jacketProg(X, spec);
  const total = Math.round(prog.total);
  for (const sd of ['l', 'r'] as const) holdTo(sd, total + 50);

  // ---------- frames ----------
  const keys: JyKey[] = [];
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
  const footAt = (sd: 'l' | 'r', tt: number): { spot: { x: number; z: number; yaw: number }; plant: LegPlant } => {
    let c = init[sd];
    let arc = 0, piv = 0;
    for (const st of by[sd]) {
      if (tt >= st.t1) { c = st.to; continue; }
      if (tt > st.t0) {
        const u = (tt - st.t0) / (st.t1 - st.t0), w = ss(u);
        c = { x: lerp(c.x, st.to.x, w), z: lerp(c.z, st.to.z, w), yaw: lerp(c.yaw, st.to.yaw, w) };
        arc = st.arc * Math.sin(Math.PI * clamp01(u)) ** 0.8;
        // (a turn on the heel: the toe lifted a little while the foot swivels)
        if (st.pivot) piv = -10 * Math.sin(Math.PI * clamp01(u));
      }
      break;
    }
    return { spot: c, plant: { kind: 'plant', x: c.x, z: c.z, pitch: X.fpitch[sd].at(tt) + piv + (arc > 0 ? 6 * arc / 0.05 : 0), yaw: c.yaw, lift: X.lift[sd].at(tt) + arc } };
  };
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const toLocal = (root: Root, p: Vector3) => yawV(-root.yaw, V(p.x - root.x, 0, p.z - root.z)).setY(p.y - root.y);
  const tgtW = V(0, 1.4, 2.6);
  const first: 'l' | 'r' = spec.side, second = other(first);
  let legBest: { turn: number; drop: number } | undefined;
  for (let i = 0; i <= nF; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const A: Add = {};
    for (const f of X.adds) { const a = f(tt); for (const key of Object.keys(a) as (keyof Add)[]) A[key] = (A[key] ?? 0) + (a[key] ?? 0); }
    const fl = footAt('l', tt), fr = footAt('r', tt);
    const cl = yawV(X.centreNoYaw ? 0 : fl.spot.yaw, V(C.foot.l.x, 0, C.foot.l.z)), cr = yawV(X.centreNoYaw ? 0 : fr.spot.yaw, V(C.foot.r.x, 0, C.foot.r.z));
    const cx = (fl.spot.x - cl.x + fr.spot.x - cr.x) / 2, cz = (fl.spot.z - cl.z + fr.spot.z - cr.z) / 2;
    const F: DFrame = { px: cx + tr.shx.at(tt) + (A.shx ?? 0), pz: cz + tr.shz.at(tt) + (A.shz ?? 0), hy: C.hyStand - tr.dip.at(tt) - (A.dip ?? 0), yaw: X.yaw?.at(tt) ?? 0, lean: tr.lean.at(tt) + (A.lean ?? 0), roll: tr.roll.at(tt) + (A.roll ?? 0), twist: tr.twist.at(tt) + (A.twist ?? 0), legs: { l: fl.plant, r: fr.plant }, arms: { l: REST, r: REST } };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    // a standing leg straightened: the pelvis up over its planted foot, the leg re-solved (door.ts keeps a soft knee)
    if (X.straight && X.straight.w.at(tt) > 0.001) {
      const sd = X.straight.s, pl = (sd === 'l' ? fl : fr).plant;
      const a = ankleFrom({ x: pl.x, z: pl.z, yaw: pl.yaw ?? 0 }, pl.pitch);
      a.pos.y += pl.lift ?? 0;
      const hip = fkFull(j, root).pos[`${sd}_hip`];
      const dxz = Math.hypot(hip.x - a.pos.x, hip.z - a.pos.z);
      const want = Math.sqrt(Math.max(0, STRAIGHT_LEN ** 2 - dxz * dxz)) + a.pos.y;
      root.y += Math.max(0, want - hip.y) * X.straight.w.at(tt);
      solveLeg(j, root, sd, a.pos, a.q);
    }
    if (X.pin) for (const [sd, ft] of [['l', fl], ['r', fr]] as const) {
      const pl = ft.plant;
      const a = ankleFrom({ x: pl.x, z: pl.z, yaw: pl.yaw ?? 0 }, pl.pitch);
      a.pos.y += pl.lift ?? 0;
      solveLeg(j, root, sd, a.pos, a.q);
    }
    // a raised leg placed on its spot (tree): the knee on the circle the thigh and the shin leave, toward its direction
    const lf = X.legFix?.(tt, fkFull(j, root));
    if (lf && lf.w > 0.001) {
      const place = (ankle: Vector3, kd: Vector3, point: number) => {
        const hip = fkFull(j, root).pos[`${lf.s}_hip`];
        const d = ankle.clone().sub(hip);
        const L = Math.min(THIGH + SHIN - 0.002, Math.max(Math.abs(THIGH - SHIN) + 0.002, d.length()));
        const n = d.clone().normalize();
        const a = (THIGH * THIGH - SHIN * SHIN + L * L) / (2 * L), rho = Math.sqrt(Math.max(0, THIGH * THIGH - a * a));
        const knee = hip.clone().addScaledVector(n, a).addScaledVector(ortho(kd, n), rho);
        const jj = { ...j } as JointPose;
        aimLeg(jj, root, lf.s, knee, hip.clone().addScaledVector(n, L), point);
        return jj;
      };
      // the turnout the hip allows with the foot on its spot (searched once: the most turned-out feasible knee)
      if (!legBest) {
        legBest = { turn: 10, drop: 10 };
        let bestV = Infinity;
        for (let tu = lf.turn; tu >= 20; tu -= 5) for (let dr = lf.drop; dr >= -10; dr -= 5) {
          const jj = place(lf.holdAnkle, lf.dirOf(tu, dr), lf.holdPoint);
          const bad = jointViolations({ [`${lf.s}_hip`]: jj[`${lf.s}_hip`], [`${lf.s}_knee`]: jj[`${lf.s}_knee`], [`${lf.s}_ankle`]: jj[`${lf.s}_ankle`] } as Partial<JointPose>, 0.5).length;
          const v = (lf.turn - tu) + 0.4 * (lf.drop - dr) + bad * 1000;
          if (v < bestV) { bestV = v; legBest = { turn: tu, drop: dr }; }
        }
      }
      const pj = projectFeasible(place(lf.ankle, lf.dirOf(lerp(10, legBest.turn, lf.ko), lerp(10, legBest.drop, lf.ko)), lf.point));
      for (const nm of LEG_J[lf.s]) j[nm] = lf.w >= 0.999 ? pj[nm] : slerpE(j[nm], pj[nm], lf.w);
    }
    const lp = X.look(tt);
    tgtW.set(lp.x, lp.y, lp.z);
    const lwt = tr.lw.at(tt);
    if (lwt > 0.001) {
      const a = aimHead(j, toLocal(root, tgtW));
      j.neck = slerpEuler(j.neck, a.neck, lwt);
      j.head = slerpEuler(j.head, a.head, lwt);
    }
    addHead(j, { pitch: tr.hp.at(tt) + (A.hp ?? 0), yaw: tr.hy.at(tt) + (A.hy ?? 0), roll: tr.hr.at(tt) + (A.hr ?? 0) });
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
    const sl = Math.max(0, tr.shL.at(tt) + (A.sh ?? 0)), sr = Math.max(0, tr.shR.at(tt) + (A.sh ?? 0));
    keys.push({ tMs: Math.round(tt), joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === nF ? 'pose' : 'hold', ...(sl > 0.0005 || sr > 0.0005 ? { shoulders: [Math.round(sl * 1e4) / 1e4, Math.round(sr * 1e4) / 1e4] as [number, number] } : {}) });
    errs.push(e);
  }
  // an arm whose solution flips between two frames is eased across the flip (react.ts)
  for (const sd of ['l', 'r'] as const) {
    const pos = keys.map((key) => { const g = fkFull(key.joints, key.root); return { s: g.pos[`${sd}_shoulder`].clone(), e: g.pos[`${sd}_elbow`].clone(), w: g.pos[`${sd}_wrist`].clone() }; });
    for (let i = 1; i < keys.length; i++) {
      const a0 = pos[i - 1], a1 = pos[i];
      const up = a1.e.clone().sub(a1.s).angleTo(a0.e.clone().sub(a0.s)) / DEG, fo = a1.w.clone().sub(a1.e).angleTo(a0.w.clone().sub(a0.e)) / DEG;
      if (Math.max(up, fo) < 26 || a1.w.distanceTo(a0.w) > 0.07) continue;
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
  let gs = keys.map((k) => fkFull(k.joints, k.root));
  const extra = prog.post?.(keys, gs) ?? {};
  if (prog.reverse) {
    // taking it off: the putting on played backward (the jacket's samples too), blended in from the start pose
    const rk = keys.map((k, i) => keys[keys.length - 1 - i]).map((k, i, arr) => ({ ...k, tMs: total - k.tMs, beatIndex: beatAt(total - k.tMs), kind: (i === arr.length - 1 ? 'pose' : 'hold') as 'pose' | 'hold' }));
    for (const k of rk) if (k.tMs < 300) { const w = ss(k.tMs / 300); const jj = { ...k.joints } as JointPose; for (const nm of UPPER) jj[nm] = slerpE(inp.from[nm], k.joints[nm], w); k.joints = jj; }
    keys.splice(0, keys.length, ...rk);
    errs.reverse();
    gs = keys.map((k) => fkFull(k.joints, k.root));
    if (extra.jacket) extra.jacket.path = extra.jacket.path.map((row) => [total - row[0], ...row.slice(1)]).reverse();
    const ph = X.ev.phases;
    for (const k of Object.keys(ph)) ph[k] = [total - ph[k][1], total - ph[k][0]];
    if (ph.on) ph.on = [350, ph.on[1]]; // (after the blend in from the start pose)
  }
  const pens = gs.map((g) => Math.round(Math.max(handInHead(g, 'l'), handInHead(g, 'r')) * 10000) / 10000);
  return { keys, durationMs: total, beatMs, balls: extra.balls ?? [], ...(extra.jacket ? { jacket: extra.jacket } : {}), events: X.ev, dyn: prog.dyn, err: errs, pen: pens };
}

// ---------- juggle ----------
/** The ball's centre on a palm (hand terms: out of the palm by its radius, on the palm's middle); `second`: a second ball held toward the heel of the hand. */
const ON_PALM: HandPt = [JUGGLE.r + 0.012, 0.072, 0.008];
const ON_HEEL: HandPt = [JUGGLE.r + 0.014, 0.018, -0.03];
const BALL_TYPES = ['juggle_red', 'juggle_yellow', 'juggle_blue'];

function juggleProg(X: Ctx2, spec: JySpec) {
  const P = JUGGLE;
  const { R, tr } = X;
  const s = spec.side, fs = other(s);
  const bF = R() < 0.5 ? 11 : 12;
  const dF = P.dwell[bF];
  const b = bF * FRAME_MS, D = dF * FRAME_MS, Tf = 3 * b - D;
  const N = Math.round(X.rr([P.throws[0], P.throws[1] + 0.99]) - 0.49);
  // the shoulders' height (rest pose) sets the hands' loop height: the forearms about level, the elbows by the body
  const g0 = fkFull(X.C.rest, { x: 0, y: X.C.hyStand - OFFSETS.hips[1], z: 0, yaw: 0 });
  const shY = (g0.pos.l_shoulder.y + g0.pos.r_shoulder.y) / 2;
  const yC = shY - 0.36, yT = yC - 0.025;
  const headTop = g0.pos.head.y + 0.2;
  X.ev.headTop = r3(headTop);
  // the first throw on a frame: lead-in ~1 s
  const T0 = Math.round(30 / FRAME_MS) * FRAME_MS + 28 * FRAME_MS;
  const Tk = (i: number) => T0 + i * b;
  /** Throw i's hand (alternating: the two-ball hand first). */
  const handOf = (i: number): 'l' | 'r' => (i % 2 === 0 ? s : fs);
  // ---- the hands' loop (heading frame from the start's pelvis) ----
  /** The hand's point at t: a hold at the catch point before its first throw's dwell, the loop over its throws, a settle after its last catch. */
  const throwsOf = (sd: 'l' | 'r') => Array.from({ length: N }, (_, i) => i).filter((i) => handOf(i) === sd);
  const catchesOf = (sd: 'l' | 'r') => Array.from({ length: N }, (_, i) => i).filter((i) => handOf(i) !== sd).map((i) => Tk(i) + Tf);
  /** The hand's loop throws: its real throws, and a scoop (no throw) after a catch that another catch follows with no throw between (the end: two balls into one hand). */
  const loopThrows = (sd: 'l' | 'r') => {
    const ths = throwsOf(sd).map(Tk), cts = catchesOf(sd);
    const out = [...ths];
    for (let q = 0; q < cts.length - 1; q++) if (!ths.some((T) => T > cts[q] && T < cts[q + 1])) out.push(cts[q] + D);
    return out.sort((x, y) => x - y);
  };
  const loopPt = (sd: 'l' | 'r', t: number): { p: Vector3; tilt: number } => {
    const k = k_(sd);
    const ths = loopThrows(sd);
    const cts = catchesOf(sd);
    const xo = k * P.outer, xi = k * P.inner;
    const lastC = cts[cts.length - 1];
    const firstD = ths[0] - D;
    // before the first dwell: held at the catch point (the hands just up)
    if (t <= firstD) return { p: V(xo, yC, P.fwd), tilt: 0 };
    // after the last catch: the dwell's scoop carried to the hold (down and in a little), then still
    if (t >= lastC) {
      const u = clamp01((t - lastC) / (D * 1.4));
      return { p: V(lerp(xo, k * (P.outer - 0.06), ss(u)), yC - P.depth * 0.55 * Math.sin(Math.PI * 0.5 * ss(u)), P.fwd), tilt: 0 };
    }
    // in a dwell (a catch -> its throw), else vacant (a throw -> the next catch)
    for (const T of ths) {
      if (t >= T - D && t <= T) {
        const u = (t - (T - D)) / D;
        const w = u ** 1.36;
        return { p: V(lerp(xo, xi, ss(u)), yC - P.depth * Math.sin(Math.PI * w) + (yT - yC) * u, P.fwd + 0.02 * Math.sin(Math.PI * u)), tilt: 14 * ss((u - 0.55) / 0.45) };
      }
    }
    const prevT = Math.max(...ths.filter((T) => T < t));
    const nextC = [...cts, ...ths.map((T) => T - D)].filter((c) => c > t).sort((x, y) => x - y)[0] ?? lastC;
    const v = clamp01((t - prevT) / Math.max(1, nextC - prevT));
    return { p: V(lerp(xi, xo, ss(v)), yT + (yC - yT) * v + P.rise * Math.sin(Math.PI * v), P.fwd), tilt: 14 * (1 - ss(v / 0.4)) };
  };
  const jugG = (sd: 'l' | 'r'): GoalFn => (t, g) => {
    const H = frameOf(g, 'hips');
    const L = loopPt(sd, t);
    // (the pelvis frame's origin is the start's pelvis: the loop rides with its small sway)
    const pt = V(H.o.x, 0, H.o.z).add(V(L.p.x, L.p.y, L.p.z));
    const kk = k_(sd);
    // palm up, the fingers forward and a little in; tipped in toward the other hand at the throw
    const palm = V(-kk * Math.sin(L.tilt * DEG), Math.cos(L.tilt * DEG), 0.05).normalize();
    return fnGoal(sd, pt, PALM_PT, V(-kk * 0.25, 0, 1), palm, 30);
  };
  // the hands up into the loop's catch points, then the loop
  for (const sd of ['l', 'r'] as const) X.go(sd, 120, 'jug', 650, jugG(sd));
  // the eyes on the hands, then up at the apex; a soft stance with a small bounce at each throw
  const apexY = yT + JUGGLE.r + 0.012 + (G * (Tf / 1000) ** 2) / 8;
  const lastThrow = Tk(N - 1);
  const lastCatch = lastThrow + Tf;
  const upW = new Track(0).to(T0 - 500, T0 - 150, 1).to(lastCatch + 150, lastCatch + 650, 0);
  X.look = (t) => V(0, yC + 0.05, 0.35).lerp(V(0, apexY - 0.08, 0.45), upW.at(t));
  tr.lw.to(0, 250, 0.9).to(T0 - 420, T0 - 120, 1);
  tr.lean.to(100, 700, 3); tr.dip.to(100, 700, 0.018); tr.hp.to(0, 300, 0);
  tr.shL.to(200, 600, 0.008); tr.shR.to(200, 600, 0.008);
  X.adds.push((t) => {
    if (t < T0 - 200 || t > lastCatch) return {};
    // a small trunk / knee pulse at each throw, a slow sway
    const ph = ((t - T0 + 200) % b) / b;
    return { dip: 0.004 * Math.sin(Math.PI * ph) ** 2, lean: 0.6 * Math.sin(2 * Math.PI * (t - T0) / 2300), shx: 0.004 * Math.sin(2 * Math.PI * (t - T0) / 3100) };
  });
  // the end: the last balls caught and held (2 + 1), a look at them, the hands lowered
  const tHold = lastCatch + 2 * D;
  tr.lw.to(lastCatch + 100, lastCatch + 450, 1);
  const holdG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const H = frameOf(g, 'hips'), kk = k_(sd);
    return fnGoal(sd, V(H.o.x, 0, H.o.z).add(V(kk * (P.outer - 0.06), yC - P.depth * 0.55, P.fwd)), PALM_PT, V(-kk * 0.25, 0, 1), V(0, 1, 0.05), 30);
  };
  const lowG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const H = frameOf(g, 'hips'), kk = k_(sd);
    return fnGoal(sd, V(H.o.x, 0, H.o.z).add(V(kk * 0.2, yC - 0.2, 0.2)), PALM_PT, V(-kk * 0.15, -0.35, 1), V(kk * 0.15, 1, 0.1), 25);
  };
  for (const sd of ['l', 'r'] as const) { X.holdTo(sd, tHold); X.lines[sd].hold('jug', 1, jugG(sd)); X.cur[sd] = { name: 'jug', fn: jugG(sd) }; }
  for (const sd of ['l', 'r'] as const) X.go(sd, tHold + 500, 'low', 750, lowG(sd));
  void holdG;
  tr.lean.to(tHold + 400, tHold + 1100, 1); tr.dip.to(tHold + 400, tHold + 1100, 0.006);
  tr.lw.to(tHold + 700, tHold + 1200, 0.5);
  const total = tHold + 500 + 750 + 650;
  // events
  for (let i = 0; i < N; i++) {
    X.ev.throws.push([Math.round(Tk(i)), handOf(i), i % 3]);
    X.ev.catches.push([Math.round(Tk(i) + Tf), other(handOf(i)), i % 3]);
  }
  // ---- the balls, from the solved hands ----
  const post = (keys: JyKey[], gs: FkResult[]) => {
    const tIdx = (t: number) => { let best = 0; for (let i = 0; i < keys.length; i++) if (Math.abs(keys[i].tMs - t) < Math.abs(keys[best].tMs - t)) best = i; return best; };
    const on = (i: number, sd: 'l' | 'r', e: HandPt) => handPoint(gs[i], sd, e);
    // per ball: its holds ([t0, t1, hand, onHeel]) and flights ([tThrow, tCatch])
    type Hold = { t0: number; t1: number; sd: 'l' | 'r'; heel: (t: number) => number };
    const holds: Hold[][] = [[], [], []];
    const flights: { a: number; z: number; ball: number; from: 'l' | 'r' }[] = [];
    const throwAt = (ball: number, after: number) => { for (let i = 0; i < N; i++) if (i % 3 === ball && Tk(i) >= after - 1) return i; return -1; };
    // the start: ball 0 and ball 2 in the two-ball hand (2 on the heel until ball 0 is gone), ball 1 in the other
    const start = [s, fs, s] as const;
    for (let ball = 0; ball < 3; ball++) {
      let t0 = 0, sd: 'l' | 'r' = start[ball];
      for (;;) {
        const i = throwAt(ball, t0);
        if (i < 0) {
          // the end: held to the clip's end; a ball caught first in a hand that catches another later moves to the heel
          const later = X.ev.catches.some(([tc, h, bb]) => h === sd && bb !== ball && tc > t0 + 1);
          const tLater = later ? Math.min(...X.ev.catches.filter(([tc, h, bb]) => h === sd && bb !== ball && tc > t0 + 1).map((c) => c[0])) : Infinity;
          holds[ball].push({ t0, t1: Infinity, sd, heel: (t) => (later ? ss((t - (tLater - D)) / (D * 0.9)) : 0) });
          break;
        }
        const T = Tk(i);
        const heelUntil = ball === 2 && t0 === 0 ? Tk(0) : -1;
        holds[ball].push({ t0, t1: T, sd, heel: (t) => (heelUntil > 0 ? 1 - ss((t - heelUntil) / (b * 0.9)) : 0) });
        flights.push({ a: T, z: T + Tf, ball, from: sd });
        t0 = T + Tf;
        sd = other(sd);
      }
    }
    const balls: JyBall[] = [];
    for (let ball = 0; ball < 3; ball++) {
      const path: [number, number, number, number][] = [];
      const add = (t: number, p: Vector3) => path.push([Math.round(t), r3(p.x), r3(p.y), r3(p.z)]);
      const heldAt = (i: number, h: Hold) => { const u = h.heel(keys[i].tMs); return on(i, h.sd, [lerp(ON_PALM[0], ON_HEEL[0], u), lerp(ON_PALM[1], ON_HEEL[1], u), lerp(ON_PALM[2], ON_HEEL[2], u)] as HandPt); };
      for (let i = 0; i < keys.length; i++) {
        const t = keys[i].tMs;
        const h = holds[ball].find((x) => t >= x.t0 - 0.5 && t <= x.t1 + 0.5);
        if (h) { add(t, heldAt(i, h)); continue; }
        const f = flights.find((x) => x.ball === ball && t > x.a && t < x.z);
        if (!f) continue;
        const ia = tIdx(f.a), iz = tIdx(f.z);
        const hA = holds[ball].find((x) => Math.abs(x.t1 - f.a) < 1)!, hZ = holds[ball].find((x) => Math.abs(x.t0 - f.z) < 1)!;
        const A = heldAt(ia, hA), B = heldAt(iz, hZ);
        const T = (f.z - f.a) / 1000, tau = (t - f.a) / 1000;
        const v0 = B.clone().sub(A).divideScalar(T).add(V(0, 0.5 * G * T, 0));
        add(t, A.clone().addScaledVector(v0, tau).add(V(0, -0.5 * G * tau * tau, 0)));
      }
      balls.push({ type: BALL_TYPES[ball], r: JUGGLE.r, path });
    }
    // the apexes (the flights' peaks, from their throw / catch points)
    for (const f of flights) {
      const A = balls[f.ball].path.find((q) => q[0] === Math.round(f.a)), B = balls[f.ball].path.find((q) => q[0] === Math.round(f.z));
      if (!A || !B) continue;
      const T = (f.z - f.a) / 1000;
      const vy = (B[2] - A[2]) / T + 0.5 * G * T;
      X.ev.apex.push(r3(A[2] + (vy * vy) / (2 * G)));
    }
    return { balls };
  };
  return { total, dyn: false, post };
}

// ---------- tree ----------
function treeProg(X: Ctx2, spec: JySpec) {
  const P = TREE;
  const { C, R, rr, tr } = X;
  const up = spec.side, st = other(up);
  const ks = k_(st), ku = k_(up);
  const along = rr(P.along), turn = rr(P.turnout);
  const tPray = rr(P.prayer), tOver = rr(P.overhead);
  // the weight onto the standing leg
  const tS0 = 300, tS1 = 1100;
  tr.shx.to(tS0, tS1, ks * P.shift); tr.roll.to(tS0, tS1, ks * 1.5);
  tr.lw.to(0, 400, 0.8);
  // the raised foot: up along the inside of the standing leg (calf, then thigh), placed by 2.3 s
  const tL0 = 1050, tL1 = 2300;
  const w = new Track(0).to(tL0, tL0 + 320, 1);
  const climb = new Track(0).to(tL0 + 150, tL1, 1);
  X.lift[up].to(tL0, tL0 + 320, 0.06);
  // the arms: prayer at the chest, then overhead (palms together), then down to prayer, down
  const kneeOut = new Track(0).to(tL0 + 100, tL1 - 100, 1);
  const tP0 = 1500, tP1 = tP0 + 650;
  const prayG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.014, 0.06, 0.2), PALM_PT, dir(Cf, -kk * 0.08, 1, 0.22), dir(Cf, -kk, 0, 0), 30);
  };
  const overG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.016, 0.86, 0.06), PALM_PT, dir(Cf, -kk * 0.06, 1, 0.08), dir(Cf, -kk, 0, 0), 40);
  };
  const midG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    return fnGoal(sd, at(Cf, kk * 0.05, 0.42, 0.24), PALM_PT, dir(Cf, -kk * 0.1, 1, 0.1), dir(Cf, -kk, 0, 0.2), 35);
  };
  for (const sd of ['l', 'r'] as const) X.go(sd, tP0, 'pray', tP1 - tP0, prayG(sd));
  const tO0 = tP1 + tPray, tO1 = tO0 + 1000;
  for (const sd of ['l', 'r'] as const) { X.go(sd, tO0, 'mid', 450, midG(sd)); X.go(sd, tO0 + 450, 'over', tO1 - tO0 - 450, overG(sd)); }
  tr.hp.to(tO0, tO1, -6);
  const tD0 = tO1 + tOver, tD1 = tD0 + 900;
  for (const sd of ['l', 'r'] as const) { X.go(sd, tD0, 'mid', 420, midG(sd)); X.go(sd, tD0 + 420, 'pray', tD1 - tD0 - 420, prayG(sd)); }
  tr.hp.to(tD0, tD1, 0);
  // the foot back down
  const tF0 = tD1 + 500, tF1 = tF0 + 1000;
  climb.to(tF0, tF0 + 650, 0);
  kneeOut.to(tF0 + 200, tF0 + 750, 0);
  w.to(tF0 + 650, tF1, 0);
  X.lift[up].to(tF0 + 600, tF1, 0);
  tr.shx.to(tF1 - 100, tF1 + 600, 0); tr.roll.to(tF1 - 100, tF1 + 600, 0);
  for (const sd of ['l', 'r'] as const) X.go(sd, tF1 + 100, 'rest', 700, X.restG(sd));
  tr.lw.to(tF1, tF1 + 500, 0.4);
  const total = tF1 + 1100;
  X.ev.hold = [Math.round(tL1), Math.round(tF0)];
  X.ev.prayer = [Math.round(tP1), Math.round(tO0)];
  X.ev.overhead = [Math.round(tO1), Math.round(tD0)];
  // the sway at the ankle (over the standing foot), bigger while on one leg
  const ph1 = R() * 6.28, ph2 = R() * 6.28;
  X.adds.push((t) => {
    const a = ss((t - tL0) / 600) * (1 - ss((t - tF0) / 800));
    if (a <= 0) return {};
    const sx = P.sway[0] * Math.sin(2 * Math.PI * P.sway[1] * t / 1000 + ph1) + P.sway[2] * Math.sin(2 * Math.PI * P.sway[3] * t / 1000 + ph2);
    const sz = 0.6 * P.sway[0] * Math.sin(2 * Math.PI * 0.27 * t / 1000 + ph2);
    return { shx: a * sx, shz: a * sz, roll: a * ks * 40 * sx, lean: a * 30 * sz };
  });
  X.look = () => V(0, 1.5, 3);
  // the raised leg's spot: the ankle on the standing thigh's inside (the sole on it), the knee out
  const spotOf = (g: FkResult, c: number): Vector3 => {
    const hip = g.pos[`${st}_hip`], knee = g.pos[`${st}_knee`], ank = g.pos[`${st}_ankle`];
    const H = frameOf(g, 'hips');
    // along the standing leg: the inner ankle (c 0) -> the knee (c 0.5) -> the thigh (c 1)
    const p = c < 0.5 ? ank.clone().lerp(knee, lerp(0.25, 1, c / 0.5)) : knee.clone().lerp(hip, lerp(0, 1 - along, (c - 0.5) / 0.5));
    // (medial: toward the raised side; the leg's radius and the heel's pad)
    const legR = c < 0.5 ? 0.05 : lerp(0.05, 0.068, (c - 0.5) / 0.5);
    const med = ortho(H.r.clone().multiplyScalar(ku), knee.clone().sub(hip).normalize());
    // (past the knee the foot comes off the leg a little: lifted over it, not slid across it)
    const over = 0.035 * Math.sin(Math.PI * clamp01((c - 0.3) / 0.4));
    return p.addScaledVector(med, legR + 0.085 + over).addScaledVector(H.f, 0.035);
  };
  X.legFix = (t, g) => {
    const wv = w.at(t);
    if (wv <= 0.001) return undefined;
    const H = frameOf(g, 'hips');
    const c = climb.at(t);
    const dirOf = (tu: number, dr: number) => H.r.clone().multiplyScalar(ku * Math.sin(tu * DEG)).addScaledVector(H.f, Math.cos(tu * DEG)).addScaledVector(H.u, -Math.tan(dr * DEG)).normalize();
    return { s: up, w: wv, ankle: spotOf(g, c), point: lerp(10, 38, c), dirOf, turn, drop: P.drop, ko: kneeOut.at(t), holdAnkle: spotOf(g, 1), holdPoint: 38 };
  };
  // the pelvis opens a little toward the raised knee (the chest stays square)
  X.yaw = new Track(0).to(tL0 + 200, tL1, ku * P.open).to(tF0 + 100, tF1, 0);
  tr.twist.to(tL0 + 200, tL1, -ku * P.open).to(tF0 + 100, tF1, 0);
  // the standing leg straight while the other foot is up
  X.straight = { s: st, w: new Track(0).to(tS1 - 200, tL0 + 300, 1).to(tF0 + 400, tF1, 0) };
  void C;
  return { total, dyn: false };
}

// ---------- warrior II ----------
function warriorProg(X: Ctx2, spec: JySpec) {
  const P = WARRIOR;
  const { C, rr, tr } = X;
  const f = spec.side, b = other(f);
  const kf = k_(f);
  const W = rr(P.stance);
  const tHold = rr(P.hold);
  // the feet: the front foot steps out to its side, then turns out on its heel; the back foot turns in a little
  const baseX = { l: C.foot.l.x, r: C.foot.r.x };
  const fx = baseX[b] + kf * W;
  const t0 = 400, t1 = 1250;
  // (the pelvis stays over the back foot while the front foot is in the air, then moves to the middle)
  const cxF = (fx - C.foot[f].x) / 2;
  tr.shx.to(t0 - 150, t0 + 100, -kf * 0.035).to(t1 - 200, t1 + 200, 0);
  X.centreNoYaw = true;
  X.pin = true;
  // (the wide stance on straight legs: the pelvis as high as both legs reach)
  const hipOff = Math.abs(OFFSETS.l_hip[0]);
  const dipWide = C.hyStand - (Math.sqrt(0.8 ** 2 - (W / 2 - hipOff) ** 2) + 0.08 - OFFSETS.l_hip[1]);
  tr.dip.to(t0 + 150, t1 + 50, dipWide);
  X.steps.push({ s: f, t0, t1, to: { x: fx, z: C.foot[f].z, yaw: 0 }, arc: 0.07 });
  // (the turn: on the heel; the yaw is + to the left)
  const t2 = t1 + 120, t3 = t2 + 480;
  X.steps.push({ s: f, t0: t2, t1: t3, to: { x: fx, z: C.foot[f].z + 0.02, yaw: kf * P.frontYaw }, arc: 0, pivot: true });
  X.steps.push({ s: b, t0: t2 + 120, t1: t3 + 100, to: { x: baseX[b], z: C.foot[b].z - 0.02, yaw: kf * P.backYaw }, arc: 0, pivot: true });
  // the pelvis opens toward the front leg (the hip turns the front foot out only ~45 deg past it), the chest faces ahead
  X.yaw = new Track(0).to(t2, t3 + 100, kf * P.open);
  tr.twist.to(t2, t3 + 100, -kf * P.open);
  // the arms up level to a T (palms down), the front arm over the front leg
  const tA0 = t3 - 50, tA1 = tA0 + 850;
  const tG = (sd: 'l' | 'r'): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), kk = k_(sd);
    const sh = g.pos[`${sd}_shoulder`];
    const out = V(kk, 0, 0);
    return fnGoal(sd, sh.clone().addScaledVector(out, 0.595).add(V(0, -0.005, 0.0)), PALM_PT, out, V(0, -1, 0).addScaledVector(Cf.f, 0.05), 0);
  };
  for (const sd of ['l', 'r'] as const) X.go(sd, tA0 + (sd === f ? 0 : 60), 'T', tA1 - tA0, tG(sd));
  // the front knee bends over the ankle: the pelvis drops and comes toward the front foot
  const tB0 = tA0 + 450, tB1 = tB0 + 1100;
  // (geometry: the front shin vertical, the knee P.knee deg; the pelvis from the front hip; the back leg ~straight)
  // (P.knee, or deeper if the back leg would be past its reach, 0.785 of its 0.82 m: else the body rises off the front
  // foot to keep the back one down; the stance is chosen so P.knee fits)
  const footH = 0.08;
  const kneeH = footH + SHIN;
  let pelX = 0, pelY = 0;
  for (let kd = P.knee; kd >= 85; kd -= 1) {
    const th = (kd - 90) * DEG;
    const hipX = fx - kf * THIGH * Math.cos(th), hipY = kneeH + THIGH * Math.sin(th);
    pelX = hipX - kf * hipOff;
    pelY = hipY - OFFSETS.l_hip[1];
    const bx = pelX - kf * hipOff - baseX[b];
    if (Math.hypot(bx, hipY - footH) <= 0.785) break;
  }
  tr.shx.to(tB0, tB1, pelX - cxF);
  tr.dip.to(tB0, tB1, C.hyStand - pelY);
  // the gaze over the front hand
  X.look = (t) => (t < tA0 ? V(0, 1.5, 3) : V(kf * 3, 1.42, 0.15));
  tr.lw.to(0, 300, 0.7).to(tA0, tB1, 1);
  tr.hy.to(tA0 + 200, tB1, kf * 18);
  // the hold: two breaths (the chest up, the arms with it)
  const tH1 = tB1 + tHold;
  X.adds.push((t) => (t > tB1 && t < tH1 ? { lean: -1.2 * Math.sin(Math.PI * ((t - tB1) % 1700) / 1700) ** 2, dip: -0.006 * Math.sin(Math.PI * ((t - tB1) % 1700) / 1700) ** 2 } : {}));
  // back up: the knee straight, the arms down, the foot turned back and in
  const tU1 = tH1 + 900;
  tr.dip.to(tH1, tU1, dipWide);
  tr.shx.to(tH1, tU1, 0);
  for (const sd of ['l', 'r'] as const) X.go(sd, tH1 + 300, 'rest', 800, X.restG(sd));
  tr.hy.to(tH1 + 200, tU1, 0);
  X.yaw.to(tU1, tU1 + 520, 0); tr.twist.to(tU1, tU1 + 520, 0);
  X.look = ((lk) => (t: number) => (t > tH1 + 300 ? V(0, 1.5, 3) : lk(t)))(X.look);
  const t4 = tU1 + 50, t5 = t4 + 420;
  X.steps.push({ s: f, t0: t4, t1: t5, to: { x: fx, z: C.foot[f].z, yaw: 0 }, arc: 0, pivot: true });
  X.steps.push({ s: b, t0: t4 + 60, t1: t5 + 60, to: { x: baseX[b], z: C.foot[b].z, yaw: 0 }, arc: 0, pivot: true });
  const t6 = t5 + 150, t7 = t6 + 800;
  X.steps.push({ s: f, t0: t6, t1: t7, to: { x: C.foot[f].x, z: C.foot[f].z, yaw: 0 }, arc: 0.07 });
  tr.shx.to(t6 + 200, t7 + 100, 0);
  tr.dip.to(t6, t7 - 50, 0);
  X.ev.hold = [Math.round(tB1), Math.round(tH1)];
  return { total: t7 + 700, dyn: true };
}

// ---------- jacket ----------
/**
 * The jacket (props.ts jacketObject): a body panel of 3 rows (the collar line, the waist, the hem) x 7 columns (the
 * left lapel, the left front, the left shoulder seam, the back of the neck, the right seam, the right front, the right
 * lapel) and two sleeves of 3 points (the shoulder, the elbow, the cuff: a tube's centre line). A coat stand's hook:
 * its height, the stand's distance from the start's pelvis (to the second hand's side, a little ahead).
 */
export const JACKET = { hook: 1.62, stand: { x: 0.52, z: 0.4 }, sleeve: [0.06, 0.052, 0.046] as const, open: 0.065 };
/** The flat (hanging) jacket's columns: across (+ = the jacket's left), up from the back of the neck, out of the back panel. */
const FLAT = { x: [0.075, 0.115, 0.2, 0, -0.2, -0.115, -0.075], y: [-0.2, -0.02, -0.03, 0, -0.03, -0.02, -0.2], z: [0.04, 0.04, 0, 0, 0, 0.04, 0.04], rows: [0, -0.36, -0.68] };
/** Worn: per row, the column's spot in the chest (rows 0, 1: the collar line, round the chest's widest) / hips (row 2: the hem) frame (left columns; the right mirrored). */
const WORN: [number, number, number][][] = [
  [[0.08, 0.07, 0.15], [0.105, 0.225, 0.1], [0.2, 0.255, -0.01], [0, 0.255, -0.1]],
  [[0.075, 0.04, 0.155], [0.15, 0.04, 0.12], [0.19, 0.04, -0.01], [0, 0.04, -0.145]],
  [[0.075, -0.08, 0.155], [0.155, -0.08, 0.115], [0.195, -0.08, -0.01], [0, -0.08, -0.15]],
];
/** The dropped side (hanging behind and below its shoulder, before its sleeve is on): the offsets from the worn spot (chest frame: back, down, out), the sleeve hanging from it (down, back, out per point). */
const DROP = { back: 0.09, down: 0.32, out: 0.1, sleeve: [[0.04, 0, 0], [0.2, 0.08, 0.04], [0.38, 0.16, 0.07]] as const };

function jacketProg(X: Ctx2, spec: JySpec): { total: number; dyn: boolean; reverse: boolean; post: (keys: JyKey[], gs: FkResult[]) => { jacket: JyJacket } } {
  const { tr } = X;
  const J = JACKET;
  const A = spec.side, B = other(A);
  const kA = k_(A), kB = k_(B);
  const g0 = fkFull(X.C.rest, { x: 0, y: X.C.hyStand - OFFSETS.hips[1], z: 0, yaw: 0 });
  const stand = { x: kB * J.stand.x, z: J.stand.z, yaw: 0 };
  // the hook: on the stand's side toward the person
  const toP = V(-stand.x, 0, -stand.z).normalize();
  const hook = V(stand.x, J.hook, stand.z).addScaledVector(toP, 0.07);
  // ---- timeline (ms) ----
  const T = {
    reach: 350, grab: 1150, lift: 1450, front: 2000, shA: 2650, holeA: 3150, slideA: 3850, outA: 4450,
    neck: 5000, shB: 5450, holeB: 6100, slideB: 6700, outB: 7300, shrug: 7350, lapel: 8050, tug: 8550, zip0: 9150, zip1: 9550, zip2: 10350, down: 10500,
  };
  const hookW = new Track(1).to(T.grab, T.lift, 0);
  const dA = new Track(0).to(T.front + 150, T.shA + 100, 1);
  const uA = new Track(0).to(T.holeA, T.slideA, 0.55).to(T.slideA, T.outA, 1);
  const backW = new Track(0).to(T.front + 150, T.shA + 100, 0.6).to(T.outA, T.shB, 1);
  const relB = new Track(0).to(T.shB, T.shB + 350, 1);
  const uB = new Track(0).to(T.holeB, T.slideB, 0.55).to(T.slideB, T.outB, 1);
  const zipW = new Track(0).to(T.zip1, T.zip2, 1);
  const tugW = new Track(0).to(T.tug, T.tug + 180, 1).to(T.tug + 180, T.tug + 330, 0).to(T.tug + 330, T.tug + 510, 1).to(T.tug + 510, T.tug + 660, 0);
  // ---- the hand goals ----
  const Cf0 = (g: FkResult) => frameOf(g, 'chest');
  const shoulderTop = (g: FkResult, sd: 'l' | 'r') => at(Cf0(g), k_(sd) * 0.2, 0.255, -0.01);
  /** The dropped armhole (the jacket's shoulder seam hanging behind, below and out from the shoulder). */
  const dropOf = (g: FkResult, sd: 'l' | 'r') => { const C = Cf0(g); return shoulderTop(g, sd).addScaledVector(C.f, -DROP.back).addScaledVector(C.u, -DROP.down).addScaledVector(C.r, k_(sd) * DROP.out); };
  /** A sleeve hanging from a dropped seam: its shoulder, elbow and cuff points (down and back from it). */
  const hangSleeve = (top: Vector3, g: FkResult, sd: 'l' | 'r') => { const C = Cf0(g); return DROP.sleeve.map(([d, b, o]) => top.clone().addScaledVector(C.u, -d).addScaledVector(C.f, -b).addScaledVector(C.r, k_(sd) * o)); };
  const hookG: GoalFn = (t) => fnGoal(B, hook.clone().add(V(0, 0.02 + 0.08 * ss((t - T.grab) / (T.lift - T.grab)), 0)).addScaledVector(toP, 0.02), PALM_PT, V(0, 1, 0).addScaledVector(toP, -0.5), toP.clone().negate().add(V(0, -0.3, 0)), 20);
  const frontG: GoalFn = (_t, g) => { const C = Cf0(g); return fnGoal(B, at(C, kB * 0.16, 0.18, 0.36), PALM_PT, dir(C, -kB * 0.2, 0.6, 0.8), dir(C, -kB, 0, 0.2), 25); };
  const shAG: GoalFn = (_t, g) => { const C = Cf0(g); return fnGoal(B, shoulderTop(g, A).addScaledVector(C.r, -kA * 0.05).addScaledVector(C.u, 0.06).addScaledVector(C.f, -0.01), PALM_PT, dir(C, kA * 0.3, 0.1, -1), dir(C, 0, -1, 0.1), 20); };
  const overG: GoalFn = (_t, g) => { const C = Cf0(g); return fnGoal(B, at(C, kA * 0.1, 0.35, -0.1), PALM_PT, dir(C, kA * 0.2, 0.3, -1), dir(C, 0, -1, 0.2), 40); };
  const neckG: GoalFn = (_t, g) => { const C = Cf0(g); return fnGoal(B, at(C, kB * 0.03, 0.33, -0.14), PALM_PT, dir(C, kA * 1, 0.1, 0), dir(C, 0, -0.4, 1), 60); };
  const shBG: GoalFn = (_t, g) => { const C = Cf0(g); return fnGoal(B, shoulderTop(g, B).addScaledVector(C.f, -0.1).addScaledVector(C.u, 0.05), PALM_PT, dir(C, kA * 0.6, 0.2, -0.6), dir(C, 0, -0.6, 1), 50); };
  /** A hand in its sleeve: from the armhole down to the hanging cuff (u 0 -> 1), the fingers leading down. */
  /** The sleeve's line in the chest frame (the fingers lead along it). */
  const sleeveDir = (g: FkResult, sd: 'l' | 'r') => { const C = Cf0(g); const [, b, c] = [DROP.sleeve[0], DROP.sleeve[1], DROP.sleeve[2]]; return dir(C, k_(sd) * (c[2] - b[2] + 0.02), -(c[0] - b[0]), -(c[1] - b[1])); };
  const slideG = (sd: 'l' | 'r', w: Track): GoalFn => (t, g) => {
    const C = Cf0(g);
    const top = dropOf(g, sd), hs = hangSleeve(top, g, sd);
    const u = clamp01(w.at(t) / 0.55);
    const p = u < 0.5 ? hs[0].clone().lerp(hs[1], u / 0.5) : hs[1].clone().lerp(hs[2], (u - 0.5) / 0.5);
    return fnGoal(sd, p, TIPS_PT_J, sleeveDir(g, sd), dir(C, -k_(sd), 0, 0.2), 20);
  };
  const holeG = (sd: 'l' | 'r'): GoalFn => (_t, g) => { const C = Cf0(g); return fnGoal(sd, hangSleeve(dropOf(g, sd), g, sd)[0], TIPS_PT_J, sleeveDir(g, sd), dir(C, -k_(sd), 0, 0.2), 20); };
  /** The arm out of the sleeve's end, hanging a little forward (the sleeve on). */
  const outG = (sd: 'l' | 'r'): GoalFn => (_t, g) => { const H = frameOf(g, 'hips'); return fnGoal(sd, at(H, k_(sd) * 0.24, -0.02, 0.08), PALM_PT, dir(H, k_(sd) * 0.05, -1, 0.15), dir(H, -k_(sd), 0, 0.1), 20); };
  const lapelPt = (g: FkResult, sd: 'l' | 'r', t: number) => { const C = Cf0(g); return at(C, k_(sd) * lerp(0.075, 0.03, zipW.at(t)), 0.06 - 0.025 * tugW.at(t), 0.15); };
  const lapelG = (sd: 'l' | 'r'): GoalFn => (t, g) => { const C = Cf0(g); return fnGoal(sd, lapelPt(g, sd, t).addScaledVector(C.f, 0.01).addScaledVector(C.r, k_(sd) * 0.01), PALM_PT, dir(C, -k_(sd) * 0.15, 1, 0.1), dir(C, -k_(sd) * 0.6, 0, -0.8), 30); };
  /** The zip's pull: from the hem up the front to the top of the chest. */
  const zipPt = (g: FkResult, t: number) => { const H = frameOf(g, 'hips'), C = Cf0(g); const u = zipW.at(t); return at(H, 0, -0.06, 0.16).lerp(at(C, 0, 0.13, 0.155), u); };
  const zipG: GoalFn = (t, g) => { const C = Cf0(g); return fnGoal(A, zipPt(g, t).addScaledVector(C.f, 0.012).addScaledVector(C.r, kA * 0.005), TIPS_PT_J, dir(C, -kA * 0.2, 1, 0.1), dir(C, -kA * 0.2, 0, -1), 30); };
  const hemG: GoalFn = (_t, g) => { const H = frameOf(g, 'hips'); return fnGoal(B, at(H, kB * 0.02, -0.08, 0.17), TIPS_PT_J, dir(H, -kB * 0.3, -0.3, 0.2), dir(H, 0, 0, -1), 30); };
  // ---- the moves ----
  X.go(B, T.reach, 'hook', T.grab - T.reach - 200, hookG, 200);
  X.go(B, T.lift - 100, '!lift', 1, hookG);
  X.go(B, T.lift, 'front', T.front - T.lift, frontG);
  X.go(B, T.front + 100, 'shA', T.shA - T.front - 100, shAG);
  X.go(A, T.shA - 600, 'holeA', T.holeA - T.shA + 600, holeG(A));
  X.go(A, T.holeA, '!slideA', 60, slideG(A, uA));
  X.holdTo(A, T.slideA);
  X.go(A, T.slideA, 'outA', T.outA - T.slideA, outG(A));
  X.go(B, T.outA - 100, 'over', 300, overG);
  X.go(B, T.outA + 200, 'neck', T.neck - T.outA - 200, neckG);
  X.go(B, T.neck, 'shB', T.shB - T.neck, shBG);
  // the second hand lets go of the collar and drops down its side, then back into the hanging armhole
  const sideBG: GoalFn = (_t, g) => { const H = frameOf(g, 'hips'); return fnGoal(B, at(H, kB * 0.27, 0.12, -0.1), PALM_PT, dir(H, kB * 0.1, -1, -0.3), dir(H, -kB, 0, 0), 40); };
  X.go(B, T.shB + 50, 'sideB', 330, sideBG);
  X.go(B, T.shB + 380, 'holeB', T.holeB - T.shB - 380, holeG(B));
  X.go(B, T.holeB, '!slideB', 60, slideG(B, uB));
  X.holdTo(B, T.slideB);
  X.go(B, T.slideB, 'outB', T.outB - T.slideB, outG(B));
  X.go(A, T.outB - 200, 'restA', 500, X.restG(A));
  X.go(B, T.outB, 'restB', 400, X.restG(B));
  // the shrug: the shoulders up and down, the chest up, a small roll of the shoulders
  tr.shL.to(T.shrug, T.shrug + 250, 0.045).to(T.shrug + 250, T.shrug + 600, 0.004);
  tr.shR.to(T.shrug, T.shrug + 250, 0.045).to(T.shrug + 250, T.shrug + 600, 0.004);
  tr.lean.to(T.shrug, T.shrug + 250, -3).to(T.shrug + 250, T.shrug + 600, 0);
  for (const sd of ['l', 'r'] as const) X.go(sd, T.lapel - 450, 'lapel', 450, lapelG(sd), 0);
  X.holdTo(A, T.zip0); X.holdTo(B, T.zip0);
  X.go(A, T.zip0, 'zip', T.zip1 - T.zip0, zipG);
  X.go(B, T.zip0 + 60, 'hem', T.zip1 - T.zip0 - 60, hemG);
  X.holdTo(A, T.zip2 + 120);
  X.go(A, T.zip2 + 120, 'rest', 650, X.restG(A));
  X.go(B, T.zip2 - 100, 'rest', 650, X.restG(B));
  // the body: the turn toward the stand and the reach, the head down to the work, a lean into each sleeve
  tr.twist.to(T.reach, T.grab - 200, kB * 14).to(T.lift, T.front, 0);
  tr.lean.to(T.reach, T.grab - 200, 4).to(T.lift, T.front, 0);
  tr.roll.to(T.holeA - 300, T.slideA, -kA * 4).to(T.outA, T.neck, 0).to(T.holeB - 300, T.slideB, -kB * 5).to(T.outB, T.outB + 300, 0);
  tr.twist.to(T.holeB - 400, T.slideB, kB * 10).to(T.outB, T.outB + 300, 0);
  const lookT = new Track(0).to(T.reach - 200, T.reach + 200, 1).to(T.lift, T.front, 0);
  const lookStand = V(stand.x, 1.5, stand.z);
  X.look = (t) => V(kA * 0.12, 1.0, 0.55).lerp(lookStand, lookT.at(t));
  tr.lw.to(0, 300, 0.85).to(T.outB + 200, T.shrug, 0.3).to(T.shrug + 400, T.lapel, 0.9).to(T.down, T.down + 500, 0.2);
  tr.hy.to(T.shA, T.holeA, kA * 25).to(T.outA, T.neck, 0).to(T.shB - 200, T.holeB, kB * 28).to(T.outB, T.outB + 300, 0);
  tr.hp.to(T.zip0, T.zip1, 14).to(T.zip2, T.down + 300, 0);
  const total = T.down + 1000;
  X.ev.phases = { pick: [T.grab, T.front], sleeveA: [T.holeA, T.outA], swing: [T.outA, T.shB], sleeveB: [T.holeB, T.outB], shrug: [T.shrug, T.shrug + 600], lapels: [T.lapel, T.tug + 700], zip: [T.zip1, T.zip2], on: [T.outB + 400, total] };

  // ---- the cloth, from the posed body ----
  const post = (keys: JyKey[], gs: FkResult[]) => {
    const rows: number[][] = [];
    const seamIdx = (sd: 'l' | 'r') => (sd === 'l' ? 2 : 4);
    const sideOf = (i: number): 'l' | 'r' | undefined => (i < 3 ? 'l' : i > 3 ? 'r' : undefined);
    const wornPt = (g: FkResult, r: number, i: number, t: number) => {
      const F = frameOf(g, r === 2 ? 'hips' : 'chest');
      const ii = i <= 3 ? i : 6 - i, m = i <= 3 ? 1 : -1;
      const w = WORN[r][ii];
      // the fronts close as the zip passes their row (the lapels a little open at the top)
      let x = w[0];
      if (ii === 0) { const rowU = r === 2 ? 0.1 : r === 1 ? 0.45 : 0.95; x = lerp(w[0], r === 0 ? 0.02 : -0.004, ss((zipW.at(t) - rowU + 0.15) / 0.2)); }
      const yTug = ii <= 1 && r === 0 ? -0.025 * tugW.at(t) : 0;
      return at(F, m * x, w[1] + yTug, w[2]);
    };
    const flatPt = (r: number, i: number, anchor: number, sag: number) => {
      const dx = FLAT.x[i] - FLAT.x[anchor];
      return V(FLAT.x[i] * (1 - 0.4 * sag), FLAT.y[i] * (r === 0 ? 1 : 0) + FLAT.rows[r] - sag * 0.4 * Math.abs(dx), FLAT.z[i]);
    };
    const yawQ = (g: FkResult) => { const f = V(0, 0, 1).applyQuaternion(g.rot.hips).setY(0).normalize(); return Math.atan2(f.x, f.z) / DEG; };
    for (let n = 0; n < keys.length; n += 2) {
      const g = gs[n], t = keys[n].tMs;
      const C = Cf0(g);
      const palmB = handPoint(g, B, PALM_PT);
      const yaw = yawQ(g);
      const hk = 1 - hookW.at(t);
      // the hanging jacket in the hand (its B seam in the palm), turned with the body, draped behind as it goes round
      const hang = (r: number, i: number) => {
        const f = flatPt(r, i, seamIdx(B), 1);
        const v = yawV(yaw, V(f.x, f.y, f.z)).add(palmB).sub(yawV(yaw, V(FLAT.x[seamIdx(B)] * 0.6, FLAT.y[seamIdx(B)], 0)));
        return v.addScaledVector(C.f, -0.14 * backW.at(t));
      };
      const onHook = (r: number, i: number) => { const f = flatPt(r, i, 3, 0); const q = Math.atan2(toP.x, toP.z) / DEG; return yawV(q, V(f.x, f.y, f.z)).add(hook); };
      const dropped = (g2: FkResult, r: number, i: number, t2: number) => wornPt(g2, r, i, t2).addScaledVector(C.f, -DROP.back).addScaledVector(C.u, -DROP.down).addScaledVector(C.r, (i < 3 ? 1 : i > 3 ? -1 : 0) * DROP.out);
      const sched = (sd: 'l' | 'r', r: number, i: number) => {
        let p = onHook(r, i).lerp(hang(r, i), hk);
        if (sd === A) {
          p = p.lerp(dropped(g, r, i, t), dA.at(t));
          const u = uA.at(t);
          return p.lerp(wornPt(g, r, i, t), ss((u - 0.35 - 0.1 * (r === 0 && (i === 2 || i === 4) ? -1 : r)) / 0.6));
        }
        p = p.lerp(dropped(g, r, i, t), relB.at(t));
        const u = uB.at(t);
        return p.lerp(wornPt(g, r, i, t), ss((u - 0.35 - 0.1 * (r === 0 && (i === 2 || i === 4) ? -1 : r)) / 0.6));
      };
      const row: number[] = [Math.round(t)];
      const pts: Vector3[] = [];
      for (let r = 0; r < 3; r++) for (let i = 0; i < 7; i++) {
        const sd = sideOf(i);
        pts.push(sd ? sched(sd, r, i) : sched(A, r, i).lerp(sched(B, r, i), 0.5));
      }
      // the sleeves: hanging from their seams, threaded onto the arm (the cuff first, the shoulder last)
      for (const sd of ['l', 'r'] as const) {
        const seam = pts[seamIdx(sd)];
        const C2 = Cf0(g);
        const hs = DROP.sleeve.map(([d, b, o2]) => seam.clone().addScaledVector(C2.u, -d).addScaledVector(C2.f, -b).addScaledVector(C2.r, k_(sd) * o2));
        const S = g.pos[`${sd}_shoulder`], E = g.pos[`${sd}_elbow`], W = g.pos[`${sd}_wrist`];
        const on = [S.clone(), E.clone(), W.clone().addScaledVector(W.clone().sub(E).normalize(), 0.015)];
        const u = (sd === A ? uA : uB).at(t);
        const ws = [ss((u - 0.4) / 0.6), ss((u - 0.15) / 0.55), ss(u / 0.45)];
        for (let q = 0; q < 3; q++) pts.push(hs[q].lerp(on[q], ws[q]));
      }
      for (const p of pts) row.push(r3(p.x), r3(p.y), r3(p.z));
      rows.push(row);
    }
    return { jacket: { path: rows, stand } };
  };
  return { total, dyn: false, reverse: spec.kind === 'jacket_off', post };
}
/** The fingertips' pad (a hand in a sleeve leads with them; a pinch on the zip's pull). */
const TIPS_PT_J: HandPt = [0, 0.1, 0.005];

/** A staged act of the clip (clip.jugyoga, compile.ts; absolute ms): its window, kind, side and events; dyn: it moves over its support (warrior's step out and back: the judge's moving support; the tree's one-leg hold, the juggle and the jacket are balance-checked). */
export interface ClipJy {
  kind: JyKind; side: 'l' | 'r'; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  throws?: [number, 'l' | 'r', number][]; catches?: [number, 'l' | 'r', number][]; apex?: number[]; headTop?: number;
  hold?: [number, number]; prayer?: [number, number]; overhead?: [number, number];
  phases?: Record<string, [number, number]>;
}
