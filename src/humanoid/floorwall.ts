// Bodies off their feet (docs/floorwall.md): crawling ("crawl under a laser beam", "army crawl", "crawl on hands and
// knees", "crawl under a fence", "crawl like a baby"), rock climbing ("rock climb up a wall", "climb a climbing wall",
// "go bouldering") and the breakdance windmill ("breakdance windmill", "do a windmill", "breakdance") are staged for
// the whole clip, solved per frame.
//
// Why (audit 1224 batch 6, out/floorwall/before seeds 7601-7606): the beats' picks never left the feet. The crawl was
// a squat / crouch or a one-knee kneel walked 0.35 m, never on the hands and knees or the belly, no beam. The climb was
// one arm reaching up with the feet on the floor (the body rose 0.08-0.24 m), no wall. The windmill was lunges, a
// squat, a floor sit and a knee lift from a reference card, never on the back or shoulders, no rotation.
//
// The body is solved per frame on the fall pass's body model (fall.ts solveBody through acro.ts solveSpec: the pelvis
// position and full orientation, the trunk and neck angles, each leg planted on a foot contact or aimed at knee /
// ankle points, each arm on a hand target or a direction pose, the anatomy projection, the body's own surface out of
// the floor):
//   - crawl (hands and knees): stand, fold down with the hands on the floor, the knees down, then a contralateral
//     crawl (the left hand with the right knee, then the right hand with the left knee; each limb's stance point fixed
//     on the floor, the swing lifted), the back flat, the head up looking ahead; at the far side the toes tuck, the hips
//     go back over the feet and the body stands. Under a bar / fence (crawl_bar) the bar is over the back.
//   - army crawl (laser beams, "army / commando / belly crawl"): down to the hands and knees, then onto the belly on
//     the forearms; the left forearm reaches as the right knee draws up along the floor, the pull drags the body on,
//     then the other side; red laser beams are strung across the path over the back. Up again: hands under the chest,
//     the knees under the hips, back to the feet.
//   - climbwall: a climbing wall (climb_wall: a panel with coloured holds, a crash pad at its foot). A look up, the
//     hands onto the first holds, the feet onto the first foot holds (pulling on), then cycles of one limb at a time
//     (the left foot up, the right foot up, the legs push the body up while the right hand reaches, the left hand up;
//     three contacts on holds whenever a limb moves), hips close to the wall, a look up at the next hold; at the top a
//     hand slaps the top of the wall, a look down, the feet come off, a hang, the drop onto the pad landing on bent
//     knees, then up.
//   - windmill: toprock (two Indian steps with the arms), down to a crouch with the hands on the floor, the legs kick
//     out into a V and the body rolls across the upper back and shoulders: the trunk's axis (hips high) yaws round
//     its upper-back contact while it rolls about its own length, so the straddled legs sweep round (3 rotations); on
//     the chest side of each rotation the hands push off the floor; a baby freeze (on the hands and the side of the
//     head, the hips up, the knees tucked), then down to the knees and up.
// Judge windows (clip.floorwall): floor (the hands / knees / forearms / back / shoulders are support: the grounded-feet
// and foot-slide checks do not apply, balance counts every body part on the floor as support), hang (on the wall: the
// hands and feet on holds carry the body, as the rope's hang), dyn (the windmill's rotations: a body moving over its
// support, fast limbs as an acrobatic move's), drop (the drop off the wall: a staged fall's speed). Pure; browser-safe.
import { Quaternion, Vector3, Matrix4 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, OFFSETS, eulerToQuat, fkFull, groundOffset, quatToEuler, type JointPose } from './skeleton.js';
import { surfaceClearance, type ArmDir, type ArmHand, type ArmP, type Body, type LegAim, type LegP, type LegPlant } from './fall.js';
import { armAlong, armUp, blendBodies, legDir, solveSpec, spreadDir, stand, type Ctx, type Spec } from './acro.js';
// (celebrate.ts: the knee slide, the limbo, the dab, docs/celebrate.md; it rides on this module's run and routine)
import { celebrateHits, celebrateProg, celebrateSpec, type CelebrateKind, type CelebrateProp } from './celebrate.js';
// (workout.ts: pull-ups, the trampoline, lunges, docs/workout.md; it rides on this module's run and routine too)
import { workoutHits, workoutProg, workoutSpec, type WorkoutKind, type WorkoutProp } from './workout.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the beats' picks; env HUMANOID_CRAWL=0 / HUMANOID_CLIMBWALL=0 / HUMANOID_WINDMILL=0). */
export const CRAWL_STAGING = { on: env?.HUMANOID_CRAWL !== '0' };
export const CLIMBWALL_STAGING = { on: env?.HUMANOID_CLIMBWALL !== '0' };
export const WINDMILL_STAGING = { on: env?.HUMANOID_WINDMILL !== '0' };

export type FlwKind = 'crawl' | 'climbwall' | 'windmill' | CelebrateKind | WorkoutKind;
export interface FlwSpec {
  kind: FlwKind;
  /** crawl: low on the belly and forearms (an army crawl) rather than on the hands and knees. */
  low?: boolean;
  /** crawl: what it goes under (red laser beams, a low bar / fence / table), none for a plain crawl. */
  under?: 'laser' | 'bar' | 'fence';
  /** climbwall: bouldering (a short wall, a drop to the pad) — always the drop here; the side that leads. */
  side: 'l' | 'r';
  /** celebrate.ts: the words' choice (kneeslide: the arms 'wide' / 'fists'; dab: the first side named), none = the seed's. */
  variant?: string;
  /** workout.ts: the count the words ask (reps), none = the default. */
  n?: number;
}

// ---------- words ----------
/** Crawling, not a pub / bar crawl, traffic at a crawl, the skin crawling, a web crawler, a crawl space, the front crawl (a swim). */
const CRAWL_W = /\b(?:army|commando|belly|leopard|military|combat|baby|soldier)[- ]?crawl\w*|\bcrawl(?:s|ed|ing)?\b/;
const NOT_CRAWL = /\b(?:pub|bar|club|beer|pub-|bar-)\s*-?crawl\w*|\bcrawl(?:s|ed|ing)?\s+(?:with|of)\b|\b(?:skin|flesh|scalp)\s+(?:\w+\s+)?crawl\w*|\bcrawl\w*\s+(?:my|your|his|her|their)\s+skin\b|\bmakes?\s+(?:my|your|his|her|their|the)\s+(?:skin|flesh)\b|\bweb\s*-?crawl\w*|\bcrawler\w*|\bcrawl\s*-?space\w*|\bfront\s*-?crawl\b|\bcrawl\s+stroke\b|\bswim\w*|\btraffic\b|\b(?:at|to)\s+a\s+crawl\b|\bslow\w*\s+(?:down\s+)?to\s+a\s+crawl\b|\bcrawl(?:s|ed|ing)?\s+(?:in|into|out\s+of)\s+(?:bed|the\s+bed)\b|\bbear\s+crawl\w*|\bcrab\s+crawl\w*|\bcreepy[- ]crawl\w*|\binsects?\b|\bspiders?\b|\bbugs?\b|\bants?\b|\bcrawl(?:s|ed|ing)?\s+(?:back\s+)?to\s+(?:him|her|them|you|me)\b|\bdungeon\b|\bend\s+credits?\b|\btext\s+crawl\b|\bfall\w*|\bfell\b/;
const LOW_W = /\b(?:army|commando|belly|leopard|military|combat|soldier)[- ]?crawl\w*|\blasers?\b|\bon\s+(?:your|his|her|their|my|the)?\s*(?:belly|stomach|tummy|elbows|forearms)\b|\bbarbed\s+wire\b|\blow\s+crawl\w*|\bunder\s+(?:the\s+|a\s+)?(?:wire|barbed)\b/;
const LASER_W = /\blasers?\b|\blaser\s+beams?\b|\bbeams?\b|\bbarbed\s+wire\b|\btripwires?\b|\bwires?\b/;
const FENCE_UNDER = /\bunder\s+(?:a|the|an)\s+(?:\w+\s+)?fences?\b|\bbeneath\s+(?:a|the)\s+(?:\w+\s+)?fences?\b/;
const BAR_UNDER = /\bunder\s+(?:a|the|an)\s+(?:\w+\s+)?(?:bar|pole|rail|table|desk|bench|rope|branch|log|obstacle|net|tarp|cover|gate)s?\b|\bbeneath\s+(?:a|the)\s+(?:\w+\s+)?(?:bar|pole|rail|table|desk)\b/;

/** Rock climbing / bouldering, not climbing the walls (going stir crazy), the corporate ladder, over a wall, down from an argument. */
const CLIMB_W = /\brock[- ]?climb\w*|\bboulder(?:s|ed|ing)\b|\bgo(?:es|ing)?\s+bouldering\b|\bclimbing\s+(?:wall|gym)s?\b|\bbouldering\s+(?:wall|gym|problem)s?\b|\bclimb(?:s|ed|ing)?\s+(?:up\s+)?(?:a|the|this|that)\s+(?:(?:big|tall|high|steep|indoor|outdoor|vertical|artificial|rock|bouldering|climbing|practice|gym)\s+)*(?:wall|rock\s*face|cliff(?:\s*face)?|crag|boulder|rock)\b|\bscal(?:e|es|ed|ing)\s+(?:a|the)\s+(?:(?:big|tall|high|steep|rock|climbing)\s+)*(?:wall|rock\s*face|cliff(?:\s*face)?|crag)\b|\bfree\s*-?\s*solo\w*/;
const NOT_CLIMB = /\bclimb\w*\s+(?:up\s+)?the\s+walls\b|\bclimbing\s+the\s+walls\b|\bover\s+(?:a|the)\s+(?:\w+\s+)?(?:wall|fence)\b|\bcorporate\s+ladder\b|\bladders?\b|\bropes?\b|\bstairs?\b|\btrees?\b|\bmountain\b|\bdown\s+from\b|\bboulder(?:s|ed|ing)?\s+(?:the|a|an)\s+(?:way|question|problem|issue)\b|\bwall\s+street\b|\bgraph\b|\bcharts?\b|\bprices?\b|\bfall\w*\b/;
/** The windmill power move, not the farm structure, tilting at windmills, arm windmills, a windmill exercise / stretch. */
const BREAK_W = /\bbreak\s*-?\s*danc\w*|\bb\s*-?\s*boy\w*|\bb\s*-?\s*girl\w*|\bbreaking\s+(?:move|routine|battle|power\s*move)\w*|\bpower\s*-?\s*moves?\b/;
const WINDMILL_W = /\bwindmills?\b/;
const NOT_WINDMILL = /\btilt\w*\s+at\s+windmills?\b|\bwindmill\s+(?:farm|blades?|sails?|tower|turbine|on\s+the|in\s+the|by\s+the|over|near|behind|exercise|stretch|toe|toes|touch|arms?|swing|pitch|slam|dunk|serve|kick)\w*|\bwindmills?\s+(?:his|her|their|your|my|the)\s+arms?\b|\b(?:arm|kettlebell|dumbbell|standing|toe[- ]touch|yoga)\s+windmills?\b|\bwindmill(?:s|ing)?\s+(?:his|her|their|your|my)\b|\bwindmill(?:ing)?\s+arms?\b|\bwind\s+turbines?\b|\bdutch\b|\bfarm\w*\b|\bpaint\w*\b|\bdraw\w*\b|\bpicture\b|\bguitar\b|\bpitch\w*\b|\bsoftball\b|\bdunk\w*\b|\bswim\w*\b/;
/** A windmill named as a dance move (with nothing breaking around it: "do a windmill", "do the windmill dance move"). */
const WINDMILL_MOVE = /\b(?:do(?:es|ing)?|perform\w*|try|tries|trying|bust\w*|spin\w*|throw\w*|hit\w*|nail\w*|land\w*|pull\w*\s+off)\s+(?:a\s+|the\s+|some\s+|\w+\s+)?windmills?\b|\bwindmills?\s+(?:dance|move|spin|power)\w*|\bwindmill\s+on\s+the\s+(?:floor|ground)\b|\bthe\s+windmill\b/;

/** Moving / seated prompts that name something else first are the router's. */
const NOT_STAGE = /\bwatch\w*\b|\bsit(?:s|ting)?\s+(?:down|on)\b|\bseated\b|\bdriv\w*|\bcycl\w*|\bbik\w*/;

/** The staging a prompt names, or undefined. */
export function flwOf(text: string): FlwSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim() || NOT_STAGE.test(s)) return undefined;
  const hits: [FlwKind, number][] = [];
  if (CRAWL_STAGING.on && !NOT_CRAWL.test(s)) { const i = s.search(CRAWL_W); if (i >= 0) hits.push(['crawl', i]); }
  if (CLIMBWALL_STAGING.on && !NOT_CLIMB.test(s)) { const i = s.search(CLIMB_W); if (i >= 0) hits.push(['climbwall', i]); }
  if (WINDMILL_STAGING.on && !NOT_WINDMILL.test(s)) {
    const wm = s.search(WINDMILL_W), br = s.search(BREAK_W);
    // the windmill with breaking words, the windmill named as a move, or breaking alone (its signature power move)
    const i = wm >= 0 && (br >= 0 || WINDMILL_MOVE.test(s)) ? Math.min(wm, br >= 0 ? br : wm) : wm < 0 && br >= 0 ? br : -1;
    if (i >= 0) hits.push(['windmill', i]);
  }
  // (a knee slide, the limbo, the dab: celebrate.ts, each its own switch)
  hits.push(...celebrateHits(s));
  // (pull-ups, the trampoline, lunges: workout.ts, each its own switch)
  hits.push(...workoutHits(s));
  if (!hits.length) return undefined;
  hits.sort((x, y) => x[1] - y[1]);
  const kind = hits[0][0];
  if (kind === 'kneeslide' || kind === 'limbo' || kind === 'dab') return celebrateSpec(kind, s);
  if (kind === 'pullup' || kind === 'trampoline' || kind === 'lunge') return workoutSpec(kind, s);
  const spec: FlwSpec = { kind, side: 'r' };
  const m = s.match(/\b(left|right)\s+(?:hand|arm|side|shoulder)\b/);
  if (m) spec.side = m[1] === 'left' ? 'l' : 'r';
  if (kind === 'crawl') {
    if (LOW_W.test(s)) spec.low = true;
    if (/\blasers?\b|\bbeams?\b|\btripwires?\b/.test(s)) spec.under = 'laser';
    else if (/\bbarbed\s+wire\b|\bwires?\b/.test(s)) spec.under = 'laser';
    else if (FENCE_UNDER.test(s)) spec.under = 'fence';
    else if (BAR_UNDER.test(s)) spec.under = 'bar';
    else if (/\bunder\b|\bbeneath\b/.test(s) && LASER_W.test(s)) spec.under = 'laser';
  }
  return spec;
}

interface BeatLike { beatIndex: number; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface FlwBeat { beatIndex: number; budgetMs?: number }
export interface FlwRun { flw: true; spec: FlwSpec; beats: FlwBeat[] }
export const isFlwRun = (r: unknown): r is FlwRun => !!r && (r as { flw?: boolean }).flw === true;

/** The run: every beat of the clip (the prompt names the act; it is the whole clip). */
export function flwRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): FlwRun | undefined {
  if (!d.plan || !d.beats.length) return undefined;
  const spec = flwOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { flw: true, spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function flwParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, deg).
 *   crawl (hands and knees): a 1.0 s cycle, a 0.42 m stride per limb (an adult's hands-and-knees crawl ~0.4 m/s), each
 *     limb swinging 42% of the cycle (a diagonal pair at a time, the knee 4% after its hand), the hand lifted 6 cm, the
 *     knee 3.5 cm; the trunk pitched 78 deg (the back about level), the hips ~0.49 m up; 2.3-2.6 m of travel;
 *   army crawl: a 1.6 s cycle, the body dragged 0.3 m per half cycle, the forearm reaching 0.38 m ahead of the
 *     shoulder, the drawn knee out 0.4 m to the side; the beams at 0.46-0.52 m;
 *   bar / fence: the bar at 0.95 m (the back's top ~0.68 m, the head ~0.85 m);
 *   climbwall: the wall's face 0.42 m ahead of the start's pelvis, 4.2 m tall; the hips 0.27-0.40 m off it; a cycle
 *     raises every hold 0.55 m (3 cycles after the pull-on: the feet ~2 m up); a limb move 0.45-0.6 s; the drop from a
 *     hang (the hands at the top holds) about 1.5 m of fall onto a 4 cm pad;
 *   windmill: 3 rotations of 0.95 s (an intermediate b-boy's windmill: 0.8-1.2 s), the trunk's axis 42 deg up from
 *     the floor at the hips, the legs 46 deg out from it each (a 92 deg V), toprock 1.6 s, the freeze held 1.2 s.
 */
export const CRAWL = { cycle: 1000, stride: [0.4, 0.44] as const, swing: 0.42, travel: [2.3, 2.6] as const, pitch: 78, handLift: 0.06, kneeLift: 0.035 };
export const ARMY = { cycle: 1400, drag: [0.28, 0.32] as const, reach: 0.38, travel: [2.0, 2.3] as const, beams: [0.56, 0.62] as const };
export const BAR = { h: 0.95 };
export const WALL = { z: 0.42, top: 4.2, w: 2.6, rise: 0.55, cycles: 3, pad: 0.025 };
export const WINDMILL = { rot: 880, count: 4, elev: 32, spread: 46, toprock: 1440, freeze: 1000 };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const HIPS_Y = OFFSETS.hips[1];
const THIGH = Math.abs(OFFSETS.l_knee[1]), SHIN = Math.abs(OFFSETS.l_ankle[1]);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const win = (x: number, a: number, b: number) => ss((x - a) / (b - a));
const band = (x: number, a0: number, a1: number, b0: number, b1: number) => win(x, a0, a1) * (1 - win(x, b0, b1));
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const cloneB = (b: Body): Body => JSON.parse(JSON.stringify(b)) as Body;
type Dir = [number, number, number];
const arr = (v: Vector3): Dir => [v.x, v.y, v.z];
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const REST_ARM: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const HAND_Y = 0.012;

/** A program: the frames' spec over time, its judge windows and its props. */
export interface FlwProg {
  dur: number;
  at: (t: number) => Spec;
  floor: [number, number][];
  hang: [number, number][];
  dyn: [number, number][];
  drop: [number, number][];
  /** celebrate.ts: both feet off the floor (a run-up's flights; the judge's grounded-feet check does not apply). */
  air?: [number, number][];
  /** celebrate.ts: on the balls of the feet (the limbo: a foot on its toes stands, its toes are support). */
  toe?: [number, number][];
  props: FlwProp[];
  ev: FlwEvents;
  /** The run ends standing (the last key is the rest pose). */
  endsUp: boolean;
}
type Prog = FlwProg;
/** celebrate.ts's events: named windows and times (ms, the run's clock), named values. */
export interface CelEvents { win: Record<string, [number, number][]>; at: Record<string, number[]>; val: Record<string, number | string> }
/** A prop of the staging (run frame): its kind, its spot and its geometry. */
export interface FlwProp {
  kind: 'laser_beams' | 'crawl_bar' | 'climb_wall' | 'break_mat' | CelebrateProp | WorkoutProp;
  x: number; z: number; yaw: number;
  /** laser_beams: the beams [z (prop frame), height, tilt deg]; crawl_bar: the bar's height; the width across the path. */
  beams?: [number, number, number][]; h?: number; w?: number; fence?: boolean;
  /** grass_pitch (celebrate.ts): its length along the path (w its width). */
  d?: number;
  /** trampoline (workout.ts): the bed's dip over the run [tMs, cx, cz, depth] (prop frame; d the bed's radius, w the frame ring's, h the bed's height). */
  dips?: number[][];
  /** climb_wall: the holds [x, y, colour index, size] on its face (prop frame: the face at z = 0, +z into the wall), its top, the pad's depth. */
  holds?: [number, number, number, number][]; top?: number; pad?: number;
}
export interface FlwEvents {
  /** crawl: the gait's span, each limb's swings [t0, t1] (lh, rh, lk, rk), the beams' / bar's spans along z. */
  gait?: [number, number]; swings?: Record<'lh' | 'rh' | 'lk' | 'rk', [number, number][]>; under?: { z0: number; z1: number; h: number }[];
  /** climbwall: each limb's moves [t0, t1], the holds (run frame) each limb holds over time [t0, t1, x, y, z], the top touch, the drop's release / landing. */
  moves?: Record<'lh' | 'rh' | 'lf' | 'rf', [number, number][]>; holds?: Record<'lh' | 'rh' | 'lf' | 'rf', [number, number, number, number, number][]>; topAt?: number; release?: number; land?: number;
  /** windmill: the rotations [t0, t1], the hand plants [side, t0, t1], the freeze [t0, t1], the centre. */
  rotations?: [number, number][]; plants?: ['l' | 'r', number, number][]; freeze?: [number, number]; centre?: [number, number]; kick?: number; rhoEnd?: number;
  /** celebrate.ts: the staged act's own events (named windows [t0, t1] and times, ms; named values). */
  cel?: CelEvents;
}

// ---------- shared bodies ----------
function ctxOf(rest: JointPose): Ctx {
  const restG = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const rf = fkFull(rest, { x: 0, y: restG, z: 0, yaw: 0 });
  return {
    feet: { l: { x: rf.pos.l_ankle.x, z: rf.pos.l_ankle.z }, r: { x: rf.pos.r_ankle.x, z: rf.pos.r_ankle.z } },
    px: rf.pos.hips.x, pz: rf.pos.hips.z, hyStand: restG + HIPS_Y,
    restFoot: { l: { x: rf.pos.l_ankle.x - rf.pos.hips.x, z: rf.pos.l_ankle.z - rf.pos.hips.z }, r: { x: rf.pos.r_ankle.x - rf.pos.hips.x, z: rf.pos.r_ankle.z - rf.pos.hips.z } },
    rest,
  };
}
/** Hip joint offsets from the hips root (heading frame) for a pelvis orientation. */
function hipOff(pelvis: Euler, s: 'l' | 'r'): Vector3 {
  return V(k_(s) * 0.095, -0.05, 0).applyQuaternion(eulerToQuat(pelvis));
}
/** A world point's offset from the hips root in the heading frame (yaw). */
const rel = (P: Vector3, yaw: number, p: Vector3): Dir => arr(yawV(-yaw, p.clone().sub(P)));
const plantAt = (x: number, z: number, yaw = 0, pitch = 0, lift = 0): LegPlant => ({ kind: 'plant', x, z, pitch, yaw, ...(lift ? { lift } : {}) });

/** A keyed segment: from A to B with per-channel timing (blendBodies weights over u in [0, 1]). */
type W = { t: number; o?: number; h?: number; hy?: number; l?: number; r?: number; la?: number; ra?: number };
function seg(A: Body, B: Body, w: (u: number) => W, arc = 0.06, ground?: 'lift' | 'touch'): (u: number) => Spec {
  return (u) => { const sp = blendBodies(A, B, w(u), arc); if (ground) sp.ground = ground; return sp; };
}

/** Solves a spec and returns the hips root height it settled at (for 'lift' segments into a grounded state). */
function settledHy(B: Body, rest: JointPose): number {
  return solveSpec({ B, ground: B.ground }, rest).root.y + HIPS_Y;
}

// ---------- the crawl on hands and knees ----------
interface Limb { x: number; z: number }
/** Hands-and-knees body at the pelvis (px, pz), heading 0 (+z), knees / hands at world points, with swing lifts. */
function foursAt(c: Ctx, P: { x: number; z: number }, knees: Record<'l' | 'r', Limb & { lift: number }>, hands: Record<'l' | 'r', Limb & { lift: number }>, o: { roll?: number; twist?: number; neck?: number; head?: number; pitch?: number } = {}): Body {
  const pitch = o.pitch ?? CRAWL.pitch;
  const B = stand(c);
  B.px = P.x; B.pz = P.z;
  const pel = pitch * 0.85;
  B.pelvis = [pel, 0, o.roll ?? 0];
  B.spine = [(pitch - pel) * 0.5, (o.twist ?? 0) * 0.5, -(o.roll ?? 0) * 0.4];
  B.chest = [(pitch - pel) * 0.5, (o.twist ?? 0) * 0.5, -(o.roll ?? 0) * 0.3];
  B.neck = [o.neck ?? -34, 0, 0]; B.head = [o.head ?? -14, 0, 0];
  // the hips root's height so the stance knees (lift 0) are a thigh from their hip joints, on the floor
  const KY = 0.057;
  const hs: number[] = [];
  for (const s of ['l', 'r'] as const) {
    const K = knees[s];
    const ho = hipOff(B.pelvis, s);
    const dxz = Math.hypot(P.x + ho.x - K.x, P.z + ho.z - K.z);
    const need = KY + K.lift + Math.sqrt(Math.max(0.01, THIGH * THIGH - dxz * dxz)) - ho.y;
    hs.push(need + (K.lift > 0.002 ? 1 : 0) * 0);
    if (K.lift <= 0.002) hs.push(need);
  }
  // (the stance knees set the height; a swinging knee is lifted on its own)
  const st = (['l', 'r'] as const).filter((s) => knees[s].lift <= 0.002);
  if (st.length) {
    const v = st.map((s) => { const K = knees[s], ho = hipOff(B.pelvis, s); const dxz = Math.hypot(P.x + ho.x - K.x, P.z + ho.z - K.z); return KY + Math.sqrt(Math.max(0.01, THIGH * THIGH - dxz * dxz)) - ho.y; });
    B.hy = v.reduce((a, b) => a + b, 0) / v.length;
  } else B.hy = Math.min(...hs);
  const Pw = V(P.x, B.hy, P.z);
  const legs = {} as Record<'l' | 'r', LegAim>;
  for (const s of ['l', 'r'] as const) {
    const K = knees[s];
    const kw = V(K.x, KY + K.lift, K.z);
    // the shin back along the floor, the toes on it (the foot's top down); a swinging knee's shin lifts a little more
    const inc = (12 + K.lift * 220) * DEG;
    const aw = kw.clone().add(V(0, SHIN * Math.sin(inc), -SHIN * Math.cos(inc)));
    legs[s] = { kind: 'aim', knee: rel(Pw, 0, kw), ankle: rel(Pw, 0, aw), point: 40 };
  }
  B.legs = legs;
  for (const s of ['l', 'r'] as const) {
    const H = hands[s];
    B.arms[s] = { kind: 'hand', point: [H.x, HAND_Y + H.lift, H.z], fingers: [k_(s) * 0.15, 0, 1], palm: [0, -1, 0], swivel: 12 };
  }
  B.ground = 'lift';
  return B;
}

/** A squat with the hands down in front (the way down to / up from the floor): feet planted, hands on the floor. */
function squatHands(c: Ctx, feet: Record<'l' | 'r', Limb>, hands: Record<'l' | 'r', Limb>, o: { hy?: number; pz?: number; pitch?: number; yaw?: number } = {}): Body {
  const yaw = o.yaw ?? 0;
  const B = stand(c, { l: feet.l, r: feet.r }, yaw);
  for (const s of ['l', 'r'] as const) (B.legs[s] as LegPlant).yaw = yaw + k_(s) * 8;
  const fz = (feet.l.z + feet.r.z) / 2, fx = (feet.l.x + feet.r.x) / 2;
  const back = yawV(yaw, V(0, 0, o.pz ?? -0.12));
  B.px = fx + back.x; B.pz = fz + back.z; B.hy = o.hy ?? 0.58;
  const p = o.pitch ?? 62;
  B.pelvis = [p * 0.55, 0, 0]; B.spine = [p * 0.25, 0, 0]; B.chest = [p * 0.2, 0, 0];
  B.neck = [-22, 0, 0]; B.head = [-8, 0, 0];
  for (const s of ['l', 'r'] as const) B.arms[s] = { kind: 'hand', point: [hands[s].x, HAND_Y, hands[s].z], fingers: arr(yawV(yaw, V(k_(s) * 0.15, 0, 1))), palm: [0, -1, 0], swivel: 12 };
  B.ground = 'lift';
  return B;
}

/** Prone on the forearms (the army crawl), the pelvis at (px, pz), heading 0, the hands / knees given relative or world. */
function proneAt(c: Ctx, P: { x: number; z: number }, hands: Record<'l' | 'r', Vector3>, legs: Record<'l' | 'r', number>, o: { roll?: number; twist?: number; prop?: number } = {}): Body {
  const B = stand(c);
  B.px = P.x; B.pz = P.z; B.hy = 0.2;
  const prop = o.prop ?? 1;
  B.pelvis = [86, 0, o.roll ?? 0];
  B.spine = [-6 * prop, (o.twist ?? 0) * 0.5, -(o.roll ?? 0) * 0.4];
  B.chest = [-12 * prop, (o.twist ?? 0) * 0.5, -(o.roll ?? 0) * 0.3];
  B.neck = [-34, 0, 0]; B.head = [-12, 0, 0];
  // the legs: straight back (0) or the knee drawn up along the floor out to the side (1)
  for (const s of ['l', 'r'] as const) {
    const d = legs[s], k = k_(s);
    const knee: Dir = [k * lerp(0.12, 0.42, d), lerp(-0.07, -0.05, d), lerp(-0.46, -0.2, d)];
    const ankle: Dir = [k * lerp(0.13, 0.4, d), lerp(-0.02, -0.03, d), lerp(-0.86, -0.6, d)];
    B.legs[s] = { kind: 'aim', knee, ankle, point: lerp(50, 30, d) };
  }
  for (const s of ['l', 'r'] as const) B.arms[s] = { kind: 'hand', point: [hands[s].x, HAND_Y, hands[s].z], fingers: [-k_(s) * 0.2, 0, 1], palm: [0, -1, 0], swivel: -95 };
  B.ground = 'touch';
  return B;
}

function crawlProg(c: Ctx, spec: FlwSpec, R: () => number): Prog {
  return spec.low ? armyProg(c, spec, R) : foursProg(c, spec, R);
}

/** The body's shoulder z ahead of the hips root in the crawl (for the hands' placement). */
const SH_AHEAD = 0.46;
/** Kneeling on tucked toes (the way down / up): the planted feet's heel-up pitch (deg). */
const TUCK = 58;
/** A timed piece of a program: its duration and its spec over u in [0, 1]. */
type Piece = { dur: number; f: (u: number) => Spec };
/** Pieces in a row: the spec at t, the pieces' start times. */
function chain(ps: Piece[]): { at: (t: number) => Spec; starts: number[]; dur: number } {
  const starts: number[] = [];
  let acc = 0;
  for (const p of ps) { starts.push(acc); acc += p.dur; }
  return {
    starts, dur: acc,
    at: (t: number) => { for (let i = ps.length - 1; i >= 0; i--) if (t >= starts[i]) return ps[i].f(clamp01((t - starts[i]) / ps[i].dur)); return ps[0].f(0); },
  };
}
const holdP = (B: Body, dur: number, ground: 'lift' | 'touch' = B.ground): Piece => ({ dur, f: () => ({ B, ground }) });
/** The legs of a body swapped for planted feet on their toes (heels up), at the given ankle spots. */
function tucked(B: Body, feet: Record<'l' | 'r', Limb>, pitch = TUCK): Body {
  const Q = cloneB(B);
  for (const s of ['l', 'r'] as const) Q.legs[s] = plantAt(feet[s].x, feet[s].z, 0, pitch);
  return Q;
}

/** Hand steps on the floor over a piece: per hand [u0, u1, x, z] moves (in order) from its start spot; lifted mid-step. */
type HandSteps = Record<'l' | 'r', [number, number, number, number][]>;
function stepHands(sp: Spec, start: Record<'l' | 'r', Limb>, steps: HandSteps, u: number, lift = 0.06): Spec {
  for (const s of ['l', 'r'] as const) {
    let x = start[s].x, z = start[s].z, y = 0;
    for (const [u0, u1, tx, tz] of steps[s]) {
      if (u >= u1) { x = tx; z = tz; continue; }
      if (u > u0) { const w = ss((u - u0) / (u1 - u0)); x = lerp(x, tx, w); z = lerp(z, tz, w); y = lift * Math.sin(Math.PI * (u - u0) / (u1 - u0)); }
      break;
    }
    const a = sp.B.arms[s];
    sp.B.arms[s] = { kind: 'hand', point: [x, HAND_Y + y, z], fingers: a.kind === 'hand' ? a.fingers : [k_(s) * 0.15, 0, 1], palm: [0, -1, 0], swivel: a.kind === 'hand' ? a.swivel : 12 };
    if (sp.amix) delete sp.amix[s];
  }
  return sp;
}

/**
 * The way down to the hands and knees: from standing a squat with the hands on the floor in front, then the knees
 * lowered onto the floor over the tucked toes (the toes stay where the feet stood), the hands walking out under the
 * shoulders, the feet laid down on their tops. Returns the pieces and the crawl's first body (knees at kz0).
 */
function downToFours(c: Ctx, hw: number, kw: number): { pieces: Piece[]; F0: Body; kz0: number; pz0: number } {
  const S0 = stand(c);
  const D1 = squatHands(c, c.feet, { l: { x: hw, z: 0.4 }, r: { x: -hw, z: 0.4 } }, { hy: 0.44, pitch: 86 });
  // the kneel over the tucked toes: find where the knees come down (the pelvis over them)
  let kz0 = 0.5, pz0 = 0.53, T0 = D1, F0 = D1;
  for (let it = 0; it < 3; it++) {
    F0 = foursAt(c, { x: 0, z: pz0 }, { l: { x: kw, z: kz0, lift: 0 }, r: { x: -kw, z: kz0, lift: 0 } }, { l: { x: hw, z: pz0 + SH_AHEAD + 0.04, lift: 0 }, r: { x: -hw, z: pz0 + SH_AHEAD + 0.04, lift: 0 } });
    T0 = tucked(F0, c.feet);
    const fr = solveSpec({ B: T0, ground: 'lift' }, c.rest);
    const g = fkFull(fr.joints, fr.root);
    kz0 = (g.pos.l_knee.z + g.pos.r_knee.z) / 2;
    pz0 = kz0 + 0.03;
  }
  T0 = tucked(F0, c.feet);
  const hyT0 = settledHy(T0, c.rest);
  return {
    F0, kz0, pz0,
    pieces: [
      { dur: 800, f: seat(S0, D1, (u) => ({ t: ss(u), o: ss(u), h: ss(u), hy: ss(u), la: win(u, 0.2, 1), ra: win(u, 0.25, 1) }), 0.04) },
      // the knees down: the pelvis forward over them, the heels rising over the toes; the hands stay, then walk out
      { dur: 1100, f: (u) => {
        const sp = blendBodies(D1, T0, { t: ss(u), o: ss(u), h: ss(u), hy: ss(u), l: ss(u), r: ss(u), la: 0, ra: 0 }, 0.05);
        sp.B.hy = lerp(D1.hy, hyT0, ss(u)); sp.ground = 'lift';
        // the hands walk out in turn as the hips come forward over the knees (each within reach of its shoulder)
        const hz = pz0 + SH_AHEAD + 0.04;
        return stepHands(sp, { l: { x: hw, z: 0.4 }, r: { x: -hw, z: 0.4 } }, { l: [[0.02, 0.24, hw, lerp(0.4, hz, 0.5)], [0.52, 0.74, hw, hz]], r: [[0.27, 0.49, -hw, lerp(0.4, hz, 0.75)], [0.77, 0.98, -hw, hz]] }, u);
      } },
      // the feet laid down onto their tops
      { dur: 350, f: (u) => { const sp = blendBodies(T0, F0, { t: ss(u), l: ss(u), r: win(u, 0.1, 1), la: 0, ra: 0 }, 0); sp.B.hy = lerp(hyT0, F0.hy, ss(u)); sp.ground = 'lift'; return sp; } },
    ],
  };
}

/** The way up from the hands and knees (body Fe): the toes tucked, the hips back and up over the feet into a squat with the hands still down, then up to standing. */
function upFromFours(c: Ctx, Fe: Body, hands: Record<'l' | 'r', Limb>, back = 0): { pieces: Piece[]; S2: Body } {
  const fr = solveSpec({ B: Fe, ground: 'lift' }, c.rest);
  const g = fkFull(fr.joints, fr.root);
  // the tucked feet: the ankles where the shins put them, a little forward (the toes under)
  const fz = (g.pos.l_ankle.z + g.pos.r_ankle.z) / 2 + 0.02;
  const feet = { l: { x: c.feet.l.x, z: fz }, r: { x: c.feet.r.x, z: fz } };
  const Te = tucked(Fe, feet);
  const hyTe = settledHy(Te, c.rest);
  // (back > 0: the hands walk back toward the feet, one after the other, as the hips go back: they stay on the floor
  // within reach while the weight comes over the feet)
  const hands2 = { l: { x: hands.l.x, z: hands.l.z - back }, r: { x: hands.r.x, z: hands.r.z - back } };
  const D2 = squatHands(c, feet, hands2, back > 0 ? { hy: 0.47, pitch: 86, pz: -0.1 } : { hy: 0.5, pitch: 84, pz: -0.1 });
  const S2 = stand(c, feet);
  return {
    S2,
    pieces: [
      { dur: 350, f: (u) => { const sp = blendBodies(Fe, Te, { t: ss(u), l: ss(u), r: win(u, 0.1, 1), la: 0, ra: 0 }, 0); sp.B.hy = lerp(Fe.hy, hyTe, ss(u)); sp.ground = 'lift'; return sp; } },
      { dur: 850, f: (u) => { const sp = blendBodies(Te, D2, { t: ss(u), o: ss(u), h: ss(u), hy: ss(u), l: ss(u), r: ss(u), la: 0, ra: 0 }, 0); sp.B.hy = lerp(hyTe, D2.hy, ss(u)); sp.ground = 'lift'; return back > 0 ? stepHands(sp, hands, { l: [[0.08, 0.4, hands2.l.x, hands2.l.z]], r: [[0.4, 0.72, hands2.r.x, hands2.r.z]] }, u) : sp; } },
      { dur: 950, f: seat(D2, S2, (u) => ({ t: ss(u), o: ss(u), h: ss(u), hy: ss(u), la: win(u, 0, 0.6), ra: win(u, 0.05, 0.65) }), 0.02) },
      holdP(S2, 150, 'lift'),
    ],
  };
}

function foursProg(c: Ctx, spec: FlwSpec, R: () => number): Prog {
  const L = lerp(CRAWL.stride[0], CRAWL.stride[1], R());
  const T = CRAWL.cycle;
  const n = Math.max(5, Math.round(lerp(CRAWL.travel[0], CRAWL.travel[1], R()) / L));
  const hw = 0.2, kw = 0.12;
  const dn = downToFours(c, hw, kw);
  const { kz0, pz0, F0 } = dn;
  const handZ0 = pz0 + SH_AHEAD + 0.04;
  // the gait: limbs' phase offsets (a diagonal pair at a time: the left hand with the right knee)
  const off = { lh: 0, rk: 0.05, rh: 0.5, lk: 0.55 } as const;
  const sw = CRAWL.swing;
  const TG = n * T + T * (sw + 0.05);
  const limbAt = (key: keyof typeof off, t: number): { d: number; lift: number } => {
    const ph = t / T - off[key];
    if (ph <= 0) return { d: 0, lift: 0 };
    const k = Math.floor(ph);
    if (k >= n) return { d: n * L, lift: 0 };
    const u = (ph - k) / sw;
    if (u >= 1) return { d: (k + 1) * L, lift: 0 };
    return { d: (k + ss(u)) * L, lift: Math.sin(Math.PI * u) };
  };
  const gaitBody = (t: number): Body => {
    const lh = limbAt('lh', t), rh = limbAt('rh', t), lk = limbAt('lk', t), rk = limbAt('rk', t);
    // the pelvis rides over the limbs' mean
    const mean = (lh.d + rh.d + lk.d + rk.d) / 4;
    const phase = 2 * Math.PI * (t / T);
    const amp = band(t, 0, 400, TG - 400, TG);
    const knees = { l: { x: kw, z: kz0 + lk.d, lift: lk.lift * CRAWL.kneeLift }, r: { x: -kw, z: kz0 + rk.d, lift: rk.lift * CRAWL.kneeLift } };
    const hands = { l: { x: hw, z: handZ0 + lh.d, lift: lh.lift * CRAWL.handLift }, r: { x: -hw, z: handZ0 + rh.d, lift: rh.lift * CRAWL.handLift } };
    // a little roll toward the unloaded knee, the shoulders counter-turning, the head bobbing with the steps
    return foursAt(c, { x: 0.012 * Math.sin(phase) * amp, z: pz0 + mean }, knees, hands, { roll: 3 * Math.sin(phase) * amp, twist: -4 * Math.sin(phase) * amp, neck: -34 + 3 * Math.sin(2 * phase) * amp });
  };
  const Fend = gaitBody(TG);
  const up = upFromFours(c, Fend, { l: { x: hw, z: handZ0 + n * L }, r: { x: -hw, z: handZ0 + n * L } }, 0.4);
  const pieces: Piece[] = [...dn.pieces, holdP(F0, 120, 'lift'), { dur: TG, f: (u) => ({ B: gaitBody(u * TG), ground: 'lift' }) }, holdP(Fend, 100, 'lift'), ...up.pieces];
  const ch = chain(pieces);
  const tg0 = ch.starts[dn.pieces.length + 1], tg1 = tg0 + TG;
  // the bar / fence over the middle of the path
  const zm = pz0 + (n * L) / 2 + 0.15;
  const props: FlwProp[] = [];
  const under: { z0: number; z1: number; h: number }[] = [];
  if (spec.under) {
    props.push({ kind: 'crawl_bar', x: 0, z: r3(zm), yaw: 0, h: BAR.h, w: 1.6, ...(spec.under === 'fence' ? { fence: true } : {}) });
    under.push({ z0: zm - 0.03, z1: zm + 0.03, h: BAR.h });
  }
  const swings = { lh: [] as [number, number][], rh: [] as [number, number][], lk: [] as [number, number][], rk: [] as [number, number][] };
  for (let k = 0; k < n; k++) for (const key of ['lh', 'rh', 'lk', 'rk'] as const) { const a = tg0 + (k + off[key]) * T; swings[key].push([Math.round(a), Math.round(a + sw * T)]); }
  const upEnd = ch.starts[ch.starts.length - 2];
  return { dur: ch.dur, at: ch.at, floor: [[Math.round(ch.starts[1] * 0.4), Math.round(upEnd + 100)]], hang: [], dyn: [], drop: [], props, ev: { gait: [Math.round(tg0), Math.round(tg1)], swings, under }, endsUp: true };
}
/** A keyed segment with ground 'lift' (alias of seg). */
const seat = (A: Body, B: Body, w: (u: number) => W, arc = 0.06) => seg(A, B, w, arc, 'lift');

function armyProg(c: Ctx, spec: FlwSpec, R: () => number): Prog {
  const D = lerp(ARMY.drag[0], ARMY.drag[1], R());
  const H = ARMY.cycle / 2;
  const nh = Math.max(6, Math.round(lerp(ARMY.travel[0], ARMY.travel[1], R()) / D));
  const hw = 0.2, kw = 0.12;
  const dn = downToFours(c, hw, kw);
  const { pz0, F0 } = dn;
  // prone on the forearms: the shoulders ~0.47 m ahead of the hips root; a hand reaching (ahead) or pulled (beside the chest)
  const SH = 0.47;
  const reachRel = (s: 'l' | 'r') => V(k_(s) * 0.2, 0, SH + ARMY.reach);
  const pullRel = (s: 'l' | 'r') => V(k_(s) * 0.27, 0, SH + 0.06);
  const pzP = pz0 + 0.16;
  const prone = (pz: number, hands: Record<'l' | 'r', Vector3>, legs: Record<'l' | 'r', number>, roll = 0, twist = 0) => proneAt(c, { x: 0, z: pz }, hands, legs, { roll, twist });
  const P0 = prone(pzP, { l: pullRel('l').add(V(0, 0, pzP)), r: pullRel('r').add(V(0, 0, pzP)) }, { l: 0, r: 0 });
  // the gait: half cycles, the active side alternating (the left forearm with the right knee first)
  type HS = { a: 'l' | 'r'; t0: number; pz0: number; hand: Vector3 };
  const hs: HS[] = [];
  {
    let pz = pzP;
    for (let i = 0; i < nh; i++) {
      const a: 'l' | 'r' = i % 2 === 0 ? 'l' : 'r';
      hs.push({ a, t0: i * H, pz0: pz, hand: reachRel(a).add(V(0, 0, pz)) });
      pz += D;
    }
  }
  const TG = nh * H;
  const REACH = 0.45;
  const gaitBody = (t: number): Body => {
    const i = Math.min(nh - 1, Math.max(0, Math.floor(t / H)));
    const h = hs[i];
    const u = clamp01((t - h.t0) / H);
    const pz = h.pz0 + D * ss((u - REACH) / (1 - REACH));
    const a = h.a, b = other(a);
    const hands = {} as Record<'l' | 'r', Vector3>;
    // the active forearm: from beside the chest out ahead (lifted a little on the way), then held while the body is
    // dragged up to it; the other slides along beside the chest
    const ur = ss(u / REACH);
    if (u < REACH) hands[a] = pullRel(a).lerp(reachRel(a), ur).add(V(0, 0.05 * Math.sin(Math.PI * ur), h.pz0));
    else hands[a] = h.hand.clone();
    hands[b] = pullRel(b).add(V(0, 0, pz));
    const legs = { [a]: 0, [b]: u < REACH ? ss(u / REACH) : 1 - ss((u - REACH) / (1 - REACH)) } as Record<'l' | 'r', number>;
    // the hip on the drawn knee's side rises, the shoulders turn into the reaching arm
    const roll = 6 * k_(b) * legs[b], twist = -5 * k_(a) * Math.sin(Math.PI * u);
    return prone(pz, hands, legs, roll, twist);
  };
  const Pend = gaitBody(TG);
  const pzE = hs[nh - 1].pz0 + D;
  // up: the hands under the shoulders, the chest pressed up; the knees under the hips (all fours); the feet; stand
  const handsPress = { l: V(0.26, 0, pzE + SH + 0.02), r: V(-0.26, 0, pzE + SH + 0.02) };
  const Pp = prone(pzE, handsPress, { l: 0, r: 0 });
  Pp.spine = [-14, 0, 0]; Pp.chest = [-18, 0, 0];
  const pzF = pzE - 0.12;
  const Fe = foursAt(c, { x: 0, z: pzF }, { l: { x: kw, z: pzF - 0.03, lift: 0 }, r: { x: -kw, z: pzF - 0.03, lift: 0 } }, { l: { x: 0.24, z: handsPress.l.z, lift: 0 }, r: { x: -0.24, z: handsPress.r.z, lift: 0 } });
  const up = upFromFours(c, Fe, { l: { x: 0.24, z: handsPress.l.z }, r: { x: -0.24, z: handsPress.r.z } }, 0.4);
  const hyP0 = settledHy(P0, c.rest), hyPe = settledHy(Pend, c.rest), hyPp = settledHy(Pp, c.rest);
  const lifted = (A: Body, B: Body, h0: number, h1: number, w: (u: number) => W, arc = 0.05) => (u: number): Spec => { const sp = blendBodies(A, B, w(u), arc); sp.B.hy = lerp(h0, h1, ss(u)); sp.ground = 'lift'; return sp; };
  const pieces: Piece[] = [
    ...dn.pieces,
    // onto the belly: the hips down and forward, the elbows bend onto the floor
    { dur: 950, f: lifted(F0, P0, F0.hy, hyP0, (u) => ({ t: ss(u), o: ss(u), h: ss(u), hy: ss(u), l: ss(u), r: ss(u), la: win(u, 0, 0.45), ra: win(u, 0.5, 0.95) })) },
    holdP(P0, 100, 'touch'),
    { dur: TG, f: (u) => ({ B: gaitBody(u * TG), ground: 'touch' }) },
    holdP(Pend, 100, 'touch'),
    { dur: 800, f: lifted(Pend, Pp, hyPe, hyPp, (u) => ({ t: ss(u), o: ss(u), h: ss(u), hy: ss(u), l: ss(u), r: ss(u), la: win(u, 0, 0.45), ra: win(u, 0.5, 0.95) })) },
    { dur: 900, f: lifted(Pp, Fe, hyPp, Fe.hy, (u) => ({ t: ss(u), o: ss(u), h: ss(u), hy: ss(u), l: win(u, 0, 0.8), r: win(u, 0.15, 1), la: 0, ra: 0 }), 0.03) },
    ...up.pieces,
  ];
  const ch = chain(pieces);
  const tg0 = ch.starts[dn.pieces.length + 2], tg1 = tg0 + TG;
  // the beams: strung across the middle of the path over the back
  // (from ahead of the head at the start to well behind where the body gets up again: it rises back over its feet)
  const zA = pzP + 0.85, zB = pzP + nh * D - 0.95;
  const props: FlwProp[] = [];
  const under: { z0: number; z1: number; h: number }[] = [];
  const beams: [number, number, number][] = [];
  if (spec.under) {
    const nb = 3;
    for (let i = 0; i < nb; i++) {
      const z = lerp(zA, zB, (i + 0.5) / nb);
      const h = r3(lerp(ARMY.beams[0], ARMY.beams[1], R()));
      const tilt = Math.round((R() - 0.5) * 8);
      beams.push([r3(z - (zA + zB) / 2), h, tilt]);
      under.push({ z0: z - 0.02, z1: z + 0.02, h: h - 0.9 * Math.abs(Math.tan(tilt * DEG)) });
    }
    props.push({ kind: 'laser_beams', x: 0, z: r3((zA + zB) / 2), yaw: 0, beams, w: 1.8 });
  }
  const swings = { lh: [] as [number, number][], rh: [] as [number, number][], lk: [] as [number, number][], rk: [] as [number, number][] };
  for (const h of hs) {
    swings[h.a === 'l' ? 'lh' : 'rh'].push([Math.round(tg0 + h.t0), Math.round(tg0 + h.t0 + H * REACH)]);
    swings[h.a === 'l' ? 'rk' : 'lk'].push([Math.round(tg0 + h.t0), Math.round(tg0 + h.t0 + H * REACH)]);
  }
  const upEnd = ch.starts[ch.starts.length - 2];
  return { dur: ch.dur, at: ch.at, floor: [[Math.round(ch.starts[1] * 0.4), Math.round(upEnd + 100)]], hang: [], dyn: [], drop: [], props, ev: { gait: [Math.round(tg0), Math.round(tg1)], swings, under }, endsUp: true };
}

// ---------- the climbing wall ----------
type LimbK = 'lh' | 'rh' | 'lf' | 'rf';
/** A move of the climb: a limb onto a new hold (or the body alone), the body's target, its duration. */
interface CMove { limb?: LimbK; to?: Vector3; body: { x: number; y: number; z: number }; dur: number; look?: Vector3; kind?: 'reach' | 'step' | 'stand' | 'top' | 'look' }
/** A hand on a hold: the palm against the hold's top, the fingers up over it, the palm facing the wall and down. */
const HOLD_FINGERS: Dir = [0, 0.94, 0.34], HOLD_PALM: Dir = [0, -0.34, 0.94];

/** A floor point turned by yaw (deg) about the run's origin. */
const rotXZ = (p: { x: number; z: number }, yaw: number) => { const v = yawV(yaw, V(p.x, 0, p.z)); return { x: v.x, z: v.z }; };
/** A spec turned by yaw (deg) about the run's origin: the pelvis, the heading, the planted feet and the hand targets (aimed legs and arm directions are body-relative). */
function turnSpec(sp: Spec, yaw: number): Spec {
  const leg = (l: LegP): LegP => { if (l.kind !== 'plant') return l; const q = rotXZ(l, yaw); return { ...l, x: q.x, z: q.z, yaw: (l.yaw ?? 0) + yaw }; };
  const arm = (a: ArmP): ArmP => a.kind !== 'hand' ? a : { ...a, point: arr(yawV(yaw, V(...a.point))), fingers: arr(yawV(yaw, V(...a.fingers))), palm: arr(yawV(yaw, V(...a.palm))) };
  const B = cloneB(sp.B);
  const q = rotXZ({ x: B.px, z: B.pz }, yaw);
  B.px = q.x; B.pz = q.z; B.yaw += yaw;
  B.legs = { l: leg(B.legs.l), r: leg(B.legs.r) };
  B.arms = { l: arm(B.arms.l), r: arm(B.arms.r) };
  const out: Spec = { ...sp, B };
  if (sp.mix) { out.mix = {}; for (const s of ['l', 'r'] as const) { const m = sp.mix[s]; if (m) out.mix[s] = [leg(m[0]), leg(m[1]), m[2]]; } }
  if (sp.amix) { out.amix = {}; for (const s of ['l', 'r'] as const) { const m = sp.amix[s]; if (m) out.amix[s] = [arm(m[0]), arm(m[1]), m[2]]; } }
  return out;
}

function climbProg(c: Ctx, spec: FlwSpec, R: () => number): Prog {
  const WZ = WALL.z, D = WALL.rise;
  const lead = spec.side, trail = other(lead);
  const k = k_(lead);
  // the body on the wall: the hips ~0.30 m off its face; the hands' holds ~0.95 / 0.8 m over the hips root, the feet's ~0.82 m under it
  const PZ = WZ - 0.3;
  const hy0 = c.hyStand;
  const jit = () => (R() - 0.5) * 0.06;
  const HZ = WZ - 0.045, FZ = WZ - 0.02;
  const handHold = (s: 'l' | 'r', y: number) => V(k_(s) * 0.27 + jit(), y + jit() * 0.5, HZ);
  const footHold = (s: 'l' | 'r', y: number) => V(k_(s) * 0.21 + jit(), y + jit() * 0.4, FZ);
  // the moves
  const mv: CMove[] = [];
  let body = { x: 0, y: hy0, z: 0 };
  const go = (m: Omit<CMove, 'body'> & { body?: Partial<CMove['body']> }) => { body = { ...body, ...(m.body ?? {}) }; mv.push({ ...m, body: { ...body } }); };
  // a look up at the route, stepping in to the wall
  go({ dur: 240, body: { z: 0.04 }, kind: 'look', look: V(0, 2.6, WZ) });
  const lh = lead === 'l' ? 'lh' : 'rh', th = lead === 'l' ? 'rh' : 'lh', lf = lead === 'l' ? 'lf' : 'rf', tf = lead === 'l' ? 'rf' : 'lf';
  let yH = hy0 + 0.93, yF = 0.4;
  go({ limb: lh, to: handHold(lead, yH), dur: 520, body: { z: 0.06 }, kind: 'reach' });
  go({ limb: th, to: handHold(trail, yH - 0.15), dur: 480, kind: 'reach' });
  go({ limb: tf, to: footHold(trail, yF), dur: 580, body: { z: PZ - 0.06, y: hy0 + 0.02 }, kind: 'step' });
  // pulling on: the second foot onto its hold, the body up onto the feet
  go({ limb: lf, to: footHold(lead, yF - 0.05), dur: 680, body: { z: PZ, y: yF + 0.78 }, kind: 'step' });
  const cycles = WALL.cycles;
  for (let i = 0; i < cycles; i++) {
    // the feet up one at a time (the hips sit back from the wall, a little lower), then the legs push the body up as
    // the lead hand reaches for the next hold, then the trailing hand
    go({ limb: tf, to: footHold(trail, yF + D), dur: 500, body: { z: PZ - 0.08, y: body.y - 0.03 }, kind: 'step', look: V(k_(trail) * 0.2, yF + D, WZ) });
    go({ limb: lf, to: footHold(lead, yF + D - 0.05), dur: 500, body: { z: PZ - 0.1 }, kind: 'step', look: V(k_(lead) * 0.2, yF + D, WZ) });
    yF += D; yH += D;
    go({ limb: lh, to: handHold(lead, yH), dur: 660, body: { z: PZ, y: yF + 0.78 }, kind: 'stand', look: V(k * 0.3, yH + 0.2, WZ) });
    go({ limb: th, to: handHold(trail, yH - 0.15), dur: 500, kind: 'reach', look: V(-k * 0.3, yH, WZ) });
  }
  // the top: the lead hand slaps the top of the wall
  const top = r3(yH + 0.42);
  go({ limb: lh, to: V(k * 0.2, top + 0.012, WZ + 0.1), dur: 560, body: { y: body.y + 0.12, z: PZ + 0.02 }, kind: 'top', look: V(0, top + 0.3, WZ + 0.5) });
  const topI = mv.length - 1;
  // a look down over the shoulder at the pad
  go({ dur: 380, kind: 'look', look: V(k * 0.5, 0, WZ - 1.2) });
  const moves = mv;
  // the timeline: each limb's hold over time
  const starts: number[] = [];
  let acc = 0;
  for (const m of moves) { starts.push(acc); acc += m.dur; }
  const TC = acc;
  // the hang and the drop: the feet off the wall (the hips swing down under the hands), a hang, the release, the fall,
  // a bent-knee landing on the pad, up
  const THANG = 480, THOLD = 140;
  const handsAtEnd = { l: V(0, 0, 0), r: V(0, 0, 0) };
  const holdsOf: Record<LimbK, [number, number, number, number, number][]> = { lh: [], rh: [], lf: [], rf: [] };
  const movesOf: Record<LimbK, [number, number][]> = { lh: [], rh: [], lf: [], rf: [] };
  // the limb's spot at t: [from, to, u] (null: not yet on the wall: hands hang / feet stand)
  type LS = { from: Vector3 | null; to: Vector3 | null; u: number };
  const limbAt = (lk: LimbK, t: number): LS => {
    let cur: Vector3 | null = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m.limb !== lk) continue;
      if (t >= starts[i] + m.dur) { cur = m.to!; continue; }
      if (t > starts[i]) return { from: cur, to: m.to!, u: (t - starts[i]) / m.dur };
      break;
    }
    return { from: cur, to: cur, u: 1 };
  };
  for (const lk of ['lh', 'rh', 'lf', 'rf'] as LimbK[]) {
    let prev: { t: number; p: Vector3 } | undefined;
    moves.forEach((m, i) => {
      if (m.limb !== lk) return;
      movesOf[lk].push([Math.round(starts[i]), Math.round(starts[i] + m.dur)]);
      if (prev) holdsOf[lk].push([Math.round(prev.t), Math.round(starts[i]), r3(prev.p.x), r3(prev.p.y), r3(prev.p.z)]);
      prev = { t: starts[i] + m.dur, p: m.to! };
    });
    if (prev) holdsOf[lk].push([Math.round(prev.t), Math.round(TC + (lk[1] === 'h' ? THANG + THOLD : 0)), r3(prev.p.x), r3(prev.p.y), r3(prev.p.z)]);
  }
  const bodyAt = (t: number): { x: number; y: number; z: number } => {
    let b = { x: 0, y: hy0, z: 0 };
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (t >= starts[i] + m.dur) { b = m.body; continue; }
      if (t > starts[i]) { const w = ss((t - starts[i]) / m.dur); return { x: lerp(b.x, m.body.x, w), y: lerp(b.y, m.body.y, w), z: lerp(b.z, m.body.z, w) }; }
      break;
    }
    return b;
  };
  const lookAt = (t: number): Vector3 => {
    let L = V(0, 1.6, 3);
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const nl = m.look ?? (m.to ? m.to.clone().add(V(0, 0.1, 0)) : L);
      if (t >= starts[i] + m.dur * 0.6) { L = nl; continue; }
      if (t > starts[i] - 150) { const w = ss((t - starts[i] + 150) / (m.dur * 0.6 + 150)); return L.clone().lerp(nl, w); }
      break;
    }
    return L;
  };
  const toes = (s: 'l' | 'r', p: Vector3, yaw: number): LegPlant => {
    // the toe on the hold: the ankle's plant spot behind it along the turned-out foot
    const f = yawV(yaw, V(0, 0, FOOT_TOE_Z));
    return { kind: 'plant', x: p.x - f.x, z: p.z - f.z, pitch: 8, yaw, lift: Math.max(0, p.y) };
  };
  const TURN = 32;
  const neckLook = (B: Body, P: Vector3, L: Vector3) => {
    const d = L.clone().sub(V(P.x, P.y + 0.62, P.z));
    const pitch = -Math.atan2(d.y, Math.hypot(d.x, d.z)) / DEG;
    const yaw = Math.atan2(d.x, d.z) / DEG;
    const pc = Math.max(-55, Math.min(50, pitch));
    B.neck = [pc * 0.62, Math.max(-40, Math.min(40, yaw)) * 0.55, 0];
    B.head = [pc * 0.38, Math.max(-40, Math.min(40, yaw)) * 0.4, 0];
  };
  const wallBody = (t: number): Spec => {
    const P = bodyAt(t);
    const B = stand(c);
    B.px = P.x; B.pz = P.z; B.hy = P.y;
    // on the wall: the hips in to it, the chest a little back, the knees out (the feet turned out on the holds)
    const onWall = clamp01((P.z - 0.0) / Math.max(0.01, PZ - 0.06));
    B.pelvis = [6 * onWall, 0, 0]; B.spine = [-4 * onWall, 0, 0]; B.chest = [-6 * onWall, 0, 0];
    neckLook(B, V(P.x, P.y, P.z), lookAt(t));
    const mix: NonNullable<Spec['mix']> = {}, amix: NonNullable<Spec['amix']> = {};
    for (const s of ['l', 'r'] as const) {
      const lk = (s + 'f') as LimbK;
      const L = limbAt(lk, t);
      const floor = plantAt(c.feet[s].x, c.feet[s].z, 0, 0);
      const yaw = k_(s) * TURN;
      if (!L.to) { B.legs[s] = floor; continue; }
      const A = L.from ? toes(s, L.from, yaw) : floor;
      const Bp = toes(s, L.to, yaw);
      const w = ss(L.u);
      // the foot comes off the wall a little and up over the next hold
      const arc = Math.sin(Math.PI * clamp01(L.u));
      const pl: LegPlant = { kind: 'plant', x: lerp(A.x, Bp.x, w), z: lerp(A.z, Bp.z, w) - 0.1 * arc, pitch: lerp(A.pitch, Bp.pitch, w) + 10 * arc, yaw: lerp(A.yaw ?? 0, Bp.yaw ?? 0, w), lift: lerp(A.lift ?? 0, Bp.lift ?? 0, w) + 0.06 * arc };
      B.legs[s] = pl;
    }
    for (const s of ['l', 'r'] as const) {
      const lk = (s + 'h') as LimbK;
      const L = limbAt(lk, t);
      if (!L.to) { B.arms[s] = REST_ARM; continue; }
      const hand = (p: Vector3, top = false): ArmHand => ({ kind: 'hand', point: [p.x, p.y, p.z], fingers: top ? [0, 0, 1] : HOLD_FINGERS, palm: top ? [0, -1, 0] : HOLD_PALM, swivel: 20 });
      const isTop = (p: Vector3 | null) => !!p && p.z > WZ;
      if (!L.from) {
        // from hanging at the side up onto the first hold
        amix[s] = [REST_ARM, hand(L.to), ss(L.u)];
        B.arms[s] = REST_ARM;
        continue;
      }
      const w = ss(L.u), arc = Math.sin(Math.PI * clamp01(L.u));
      const pt = L.from.clone().lerp(L.to, w).add(V(0, 0.04 * arc, -0.1 * arc));
      const h = hand(pt);
      if (isTop(L.to) || isTop(L.from)) {
        // the hand turns over from gripping a hold to flat on the top (or back) as it goes over the edge
        const tw = isTop(L.to) ? ss(clamp01((w - 0.3) / 0.6)) : 1 - ss(clamp01(w / 0.6));
        const nv = (a: Dir, b: Dir): Dir => { const v = V(...a).lerp(V(...b), tw).normalize(); return [v.x, v.y, v.z]; };
        h.fingers = nv(HOLD_FINGERS, [0, 0, 1]); h.palm = nv(HOLD_PALM, [0, -1, 0]);
        // over the top edge: the hand rises past it, then lands palm down on the top
        // (the hand arcs up over the edge onto the top: higher, and out from the wall only while below the top)
        pt.y += 0.1 * arc;
        h.point = [pt.x, pt.y, pt.z];
      }
      B.arms[s] = h;
    }
    B.ground = 'lift';
    void mix;
    return { B, amix, ground: 'lift' };
  };
  // the hang: the feet off the wall, the body down under the hands (the arms nearly straight)
  const endW = wallBody(TC);
  const handL = (endW.B.arms.l as ArmHand).point, handR = (endW.B.arms.r as ArmHand).point;
  handsAtEnd.l.set(...handL); handsAtEnd.r.set(...handR);
  const hangHy = Math.min(handL[1], handR[1]) - 1.06;
  const hangLeg = (s: 'l' | 'r', sw = 0): LegAim => ({ kind: 'aim', knee: [k_(s) * 0.11, -0.47, 0.05 + sw], ankle: [k_(s) * 0.12, -0.88, 0.03 + sw * 1.6], point: 30 });
  // (where the wall body actually settled: the hips lowered where the planted feet were out of reach)
  const bodyEnd = { ...bodyAt(TC), y: solveSpec(endW, c.rest).root.y + HIPS_Y };
  const hangAt = (u: number): Spec => {
    const sp = wallBody(TC);
    const B = sp.B;
    const w = ss(u);
    B.hy = lerp(bodyEnd.y, hangHy, w); B.pz = lerp(bodyEnd.z, PZ - 0.04, w);
    B.pelvis = [lerp(6, -2, w), 0, 0]; B.spine = [lerp(-4, 0, w), 0, 0]; B.chest = [lerp(-6, -4, w), 0, 0];
    const mix: NonNullable<Spec['mix']> = {};
    for (const s of ['l', 'r'] as const) mix[s] = [hangLeg(s, 0.06 * Math.sin(Math.PI * w)), B.legs[s], 1 - win(u, s === trail ? 0 : 0.15, s === trail ? 0.6 : 0.75)];
    return { B, mix, amix: sp.amix, ground: 'lift' };
  };
  // the fall: from the hang (the hands let go) down onto the pad, the feet first; the landing absorbs to a deep bend
  const G = 9.81;
  const feetY0 = hangHy - 0.93; // the soles under the hanging hips root
  const pad = WALL.pad;
  const fallH = Math.max(0.2, feetY0 - pad);
  const TF = Math.sqrt((2 * fallH) / G) * 1000;
  const vLand = Math.sqrt(2 * G * fallH);
  // (the landing: the hips root from its contact height down to landY in TL, leaving at the fall's speed: a Hermite curve)
  const landY = 0.6, TL = ((2.85 * (hangHy - fallH - landY)) / vLand) * 1000;
  const footLand = { l: { x: c.feet.l.x, z: PZ - 0.04 }, r: { x: c.feet.r.x, z: PZ - 0.04 } };
  const landB = (y: number): Body => {
    const B = stand(c, footLand);
    for (const s of ['l', 'r'] as const) (B.legs[s] as LegPlant).yaw = k_(s) * 12;
    B.hy = y; B.pz = PZ - 0.1;
    const bend = clamp01((hangHy - fallH - y) / (hangHy - fallH - landY));
    B.pelvis = [14 * bend, 0, 0]; B.spine = [6 * bend, 0, 0]; B.chest = [3 * bend, 0, 0];
    B.neck = [-10 * bend, 0, 0];
    B.arms = { l: armUp(lerp(140, 85, bend), 0.4, 20), r: armUp(lerp(140, 85, bend), 0.4, 20) };
    return B;
  };
  const free = armUp(150, 0.25, 12);
  const fallAt = (x: number): Spec => {
    const tt = x / 1000;
    const y = hangHy - 0.5 * G * tt * tt;
    const sp = hangAt(1);
    const B = sp.B;
    B.hy = y; B.pz = PZ - 0.04 - 0.06 * clamp01(x / TF);
    // (the legs reach down for the pad: nearly straight, the feet flexed, by the contact)
    const lw = ss(clamp01((x - TF * 0.4) / (TF * 0.6)));
    for (const s of ['l', 'r'] as const) { const h = hangLeg(s); B.legs[s] = { kind: 'aim', knee: [h.knee[0], h.knee[1], lerp(h.knee[2], 0.06, lw)], ankle: [k_(s) * lerp(0.12, 0.12, lw), lerp(h.ankle[1], -0.84, lw), lerp(h.ankle[2], -0.02, lw)], point: lerp(30, 0, lw) }; }
    // the hands open off the holds and come up and out
    const r = ss(x / Math.min(TF, 260));
    const amix: NonNullable<Spec['amix']> = { l: [B.arms.l, free, r], r: [B.arms.r, free, r] };
    B.arms = { l: free, r: free };
    return { B, amix, ground: 'lift' };
  };
  const landAt = (x: number): Spec => {
    // the knees bend from contact to the deep landing at a falling rate (from the contact speed to rest)
    const u = clamp01(x / TL);
    const y0 = hangHy - fallH;
    const h10 = u * u * u - 2 * u * u + u, h01 = -2 * u * u * u + 3 * u * u;
    const y = y0 - vLand * (TL / 1000) * h10 - (y0 - landY) * h01;
    const B = landB(y);
    const sp: Spec = { B, ground: 'lift' };
    // the arms come down from over the head to balance the landing
    const aw = 0.15 * ss(x / TL);
    sp.amix = { l: [free, B.arms.l, aw], r: [free, B.arms.r, aw] };
    return sp;
  };
  const LB = landB(landY);
  const S2 = stand(c, footLand);
  for (const s of ['l', 'r'] as const) (S2.legs[s] as LegPlant).yaw = 0;
  const pieces: Piece[] = [
    { dur: TC, f: (u) => wallBody(u * TC) },
    { dur: THANG, f: hangAt },
    { dur: THOLD, f: () => hangAt(1) },
    { dur: TF, f: (u) => fallAt(u * TF) },
    { dur: TL, f: (u) => landAt(u * TL) },
    { dur: 320, f: (u) => ({ B: LB, ground: 'lift', amix: { l: [free, LB.arms.l, 0.15 + 0.85 * ss(u)], r: [free, LB.arms.r, 0.15 + 0.85 * ss(u)] } }) },
    { dur: 660, f: seat(LB, S2, (u) => ({ t: ss(u), o: ss(u), h: ss(u), hy: ss(u), la: ss(u), ra: ss(u) }), 0) },
    holdP(S2, 150, 'lift'),
  ];
  // the climb is set out with the wall ahead (+z); the climber first turns round on the spot (two quarter turns) so the
  // wall is behind the start and the cameras in front see the climber's back and the holds
  const TURN_Y = 180;
  const turnB = (yaw: number) => { const B = stand(c, { l: rotXZ(c.feet.l, yaw), r: rotXZ(c.feet.r, yaw) }, yaw); for (const s of ['l', 'r'] as const) (B.legs[s] as LegPlant).yaw = yaw; return B; };
  const Q0 = turnB(0), Q1 = turnB(90), Q2 = turnB(180);
  // (each quarter turn: the weight over the right foot while the left steps round, then over the left while the right does)
  const turnP = (A: Body, B: Body): Piece => ({ dur: 580, f: (u) => {
    const sp = seat(A, B, (x) => ({ t: ss(x), o: ss(x), h: ss(x), hy: ss(x), l: win(x, 0.12, 0.5), r: win(x, 0.56, 0.94) }), 0.09)(u);
    const fl = sp.B.legs.l as LegPlant, fr = sp.B.legs.r as LegPlant;
    const wl = band(u, 0, 0.12, 0.5, 0.56), wr = band(u, 0.5, 0.56, 0.94, 1);
    // (the stepping foot clears the floor at once: no scuff as it starts or ends its arc)
    // (the lift leads the step and outlasts it a little)
    fl.lift = (fl.lift ?? 0) + 0.05 * band(u, 0.06, 0.14, 0.48, 0.54);
    fr.lift = (fr.lift ?? 0) + 0.05 * band(u, 0.5, 0.58, 0.92, 0.98);
    const cx = (fl.x + fr.x) / 2, cz = (fl.z + fr.z) / 2;
    sp.B.px += (fr.x - cx) * 0.35 * wl + (fl.x - cx) * 0.35 * wr;
    sp.B.pz += (fr.z - cz) * 0.35 * wl + (fl.z - cz) * 0.35 * wr;
    return sp;
  } });
  const wallPieces = pieces.map((pc) => ({ dur: pc.dur, f: (u: number) => turnSpec(pc.f(u), TURN_Y) }));
  pieces.length = 0;
  pieces.push(turnP(Q0, Q1), turnP(Q1, Q2), ...wallPieces);
  const T0 = 1160;
  const ch = chain(pieces);
  const tHang = moves.findIndex((m) => m.limb === lf || m.limb === tf);
  const hang0 = T0 + starts[tHang];
  const release = ch.starts[5], land = ch.starts[6];
  // the props: the wall (its face at WZ) with the route's holds and scattered other holds; the pad at its foot
  const holds: [number, number, number, number][] = [];
  const route = Math.floor(R() * 6);
  for (const lk of ['lh', 'rh', 'lf', 'rf'] as LimbK[]) for (const h of holdsOf[lk]) {
    const y = lk[1] === 'h' ? h[3] + 0.035 : h[3] - 0.02;
    if (h[4] > WZ) continue;
    if (!holds.some((o) => Math.hypot(o[0] - h[2], o[1] - y) < 0.06)) holds.push([r3(h[2]), r3(y), route, lk[1] === 'h' ? 0.055 : 0.045]);
  }
  for (let i = 0; i < 26; i++) {
    const x = r3((R() - 0.5) * (WALL.w - 0.3)), y = r3(0.25 + R() * (top - 0.4));
    if (holds.some((o) => Math.hypot(o[0] - x, o[1] - y) < 0.22)) continue;
    holds.push([x, y, (route + 1 + Math.floor(R() * 5)) % 6, r3(0.035 + R() * 0.03)]);
  }
  const wp = rotXZ({ x: 0, z: WZ }, TURN_Y);
  const props: FlwProp[] = [{ kind: 'climb_wall', x: r3(wp.x), z: r3(wp.z), yaw: TURN_Y, holds, top, w: WALL.w, pad: WALL.pad }];
  // (the holds held over time, in the run frame, the times from the clip's run start)
  for (const lk of ['lh', 'rh', 'lf', 'rf'] as LimbK[]) {
    holdsOf[lk] = holdsOf[lk].map(([a, b, x, y, z]) => { const q = rotXZ({ x, z }, TURN_Y); return [a + T0, b + T0, r3(q.x), y, r3(q.z)]; });
    movesOf[lk] = movesOf[lk].map(([a, b]) => [a + T0, b + T0]);
  }
  return {
    dur: ch.dur, at: ch.at, floor: [], hang: [[Math.round(hang0), Math.round(land + 140)]], dyn: [[Math.round(land - 40), Math.round(land + TL + 40)]], drop: [[Math.round(release - 40), Math.round(land + TL + 60)]], props,
    ev: { moves: movesOf, holds: holdsOf, topAt: Math.round(T0 + starts[topI] + moves[topI].dur), release: Math.round(release), land: Math.round(land) },
    endsUp: true,
  };
}
const FOOT_TOE_Z = 0.17;

// ---------- the breakdance windmill ----------
/**
 * The windmill's body at roll angle rho (deg; 0 = on the back, 180 = chest down) about the spine, the spine's far end
 * (the hips) up `elev` deg off the floor at azimuth psi (deg, the yaw convention) from the chest point C on the floor.
 * The legs in a V `spread` deg each from the body's line, nearly straight; the arms tucked at the belly, each hand
 * pushing on the floor under its shoulder (weight `hand`) where the chest-down half comes round.
 */
function wmBody(c: Ctx, C: Vector3, rho: number, psi: number, o: { elev?: number; spread?: number; tuck?: number; hand?: Record<'l' | 'r', number>; plant?: Record<'l' | 'r', Vector3 | undefined> } = {}): Spec {
  const e = (o.elev ?? WINDMILL.elev) * DEG;
  const r = V(Math.sin(psi * DEG), 0, Math.cos(psi * DEG));
  const sDir = r.clone().multiplyScalar(Math.cos(e)).add(V(0, Math.sin(e), 0)); // chest -> hips
  const Y = sDir.clone().negate(); // the pelvis' up (hips -> chest)
  const b0 = V(0, 1, 0).addScaledVector(sDir, -sDir.y).normalize(); // belly up, on the back
  const Z = b0.clone().applyAxisAngle(sDir, rho * DEG).normalize();
  const X = new Vector3().crossVectors(Y, Z).normalize();
  const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(X, Y, Z));
  const pelvis = quatToEuler(q);
  const P = C.clone().addScaledVector(sDir, 0.44);
  const B = stand(c);
  B.px = P.x; B.pz = P.z; B.hy = P.y + 0.1; B.yaw = 0;
  B.pelvis = pelvis; B.spine = [-4, 0, 0]; B.chest = [-4, 0, 0];
  // the head held up off the floor (toward the belly side as the chest comes down)
  // (the neck bent toward world up, whichever side of the body that is: the head kept off the floor as it rolls round)
  const ux = X.y, uz = Z.y, un = Math.hypot(ux, uz) || 1;
  B.neck = [38 * (uz / un), 0, -38 * (ux / un)]; B.head = [14 * (uz / un), 0, -14 * (ux / un)];
  const tuck = o.tuck ?? 0;
  const sp = o.spread ?? WINDMILL.spread;
  for (const sd of ['l', 'r'] as const) {
    // (the leg on the floor side closes in toward the body's line, the upper one opens: the V scissors round the
    // turn and the lower leg sweeps over the floor rather than into it)
    const down = Math.max(0, -k_(sd) * X.y);
    const straight = spreadDir(sd, sp * (1 - 0.85 * down) * (1 + 0.25 * Math.max(0, k_(sd) * X.y)), 0.05);
    const tk = V(k_(sd) * 0.3, -0.45, 0.85);
    const d = straight.clone().lerp(tk, tuck).normalize();
    B.legs[sd] = legDir(sd, pelvis, d, lerp(8, 115, tuck), 45);
  }
  // the arms: a free hand held out beside its shoulder (toward the head, on the belly side, clear of the torso and the
  // floor); a pushing hand on the floor beside its shoulder. One wrist target, moved between the two, reached by a
  // two-bone solve with the elbow toward world up, set as chest-frame directions (no hand-target solve, whose elbow
  // swivel can flip as the body turns over).
  const amix: NonNullable<Spec['amix']> = {};
  B.arms = { l: REST_ARM, r: REST_ARM };
  const pre = solveSpec({ B, ground: 'touch' }, c.rest);
  const F = fkFull(pre.joints, pre.root);
  const qc = F.rot.chest.clone().invert();
  const LU = V(...OFFSETS.l_elbow).length(), LF = V(...OFFSETS.l_wrist).length();
  for (const sd of ['l', 'r'] as const) {
    const w = o.hand?.[sd] ?? 0;
    const pl = o.plant?.[sd];
    const sh = F.pos[`${sd}_shoulder`].clone();
    // (the free arm out to its side and a little up past the head)
    const ad = X.clone().multiplyScalar(k_(sd)).addScaledVector(Y, 0.3).addScaledVector(Z, 0.35).normalize();
    const fp = sh.clone().addScaledVector(ad, 0.46);
    if (fp.y < 0.16) {
      fp.y = 0.16;
      const hz = V(fp.x - sh.x, 0, fp.z - sh.z), want = Math.sqrt(Math.max(0.01, 0.46 * 0.46 - (fp.y - sh.y) ** 2));
      if (hz.lengthSq() > 1e-6) { hz.setLength(want); fp.x = sh.x + hz.x; fp.z = sh.z + hz.z; }
    }
    const T = pl && w > 0 ? fp.clone().lerp(V(pl.x, 0.075, pl.z), w) : fp;
    // two-bone solve: the elbow in the plane of the reach and world up
    const dv = T.clone().sub(sh);
    const d = Math.min(Math.max(dv.length(), 0.12), LU + LF - 0.01);
    const ax = dv.clone().normalize();
    const pole = V(0, 1, 0).addScaledVector(ax, -ax.y);
    if (pole.lengthSq() < 1e-4) pole.copy(Z).addScaledVector(ax, -ax.dot(Z));
    pole.normalize();
    const ca = (LU * LU + d * d - LF * LF) / (2 * LU * d);
    const a = Math.acos(Math.max(-1, Math.min(1, ca)));
    const upW = ax.clone().multiplyScalar(Math.cos(a)).addScaledVector(pole, Math.sin(a));
    const el = sh.clone().addScaledVector(upW, LU);
    const foW = ax.clone().multiplyScalar(d).add(sh).sub(el).normalize();
    const loc = (v: Vector3): Dir => { const q = v.clone().applyQuaternion(qc); return sd === 'l' ? [q.x, q.y, q.z] : [-q.x, q.y, q.z]; };
    B.arms[sd] = { kind: 'dir', upper: loc(upW), fore: loc(foW) };
  }
  B.ground = 'touch';
  return { B, amix, ground: 'touch' };
}
/** The shoulder's floor spot of the windmill body (where its hand pushes). */
function wmShoulder(C: Vector3, rho: number, psi: number, sd: 'l' | 'r', elev = WINDMILL.elev): Vector3 {
  const e = elev * DEG;
  const r = V(Math.sin(psi * DEG), 0, Math.cos(psi * DEG));
  const sDir = r.clone().multiplyScalar(Math.cos(e)).add(V(0, Math.sin(e), 0));
  const b0 = V(0, 1, 0).addScaledVector(sDir, -sDir.y).normalize();
  const Z = b0.clone().applyAxisAngle(sDir, rho * DEG);
  const X = new Vector3().crossVectors(sDir.clone().negate(), Z).normalize();
  // (out beside the shoulder toward the head, so the arm pushes with the elbow bent over the floor)
  const rh = V(sDir.x, 0, sDir.z).normalize();
  // (square across the body's line from the chest, on the hand's own side: clear of the head)
  const xr = V(rh.z, 0, -rh.x);
  const sg = Math.sign(X.dot(xr) * k_(sd)) || k_(sd);
  const p = C.clone().addScaledVector(rh, -0.15).addScaledVector(xr, sg * 0.55);
  p.y = 0;
  return p;
}

function windmillProg(c: Ctx, spec: FlwSpec, R: () => number): Prog {
  const N = WINDMILL.count;
  const TR = WINDMILL.rot * (0.95 + R() * 0.1);
  const hw = 0.2, kw = 0.12;
  // toprock: a cross-step forward and back with each foot, the arms bent in front, swinging
  const S0 = stand(c);
  const step = (sd: 'l' | 'r'): Body => {
    const o = other(sd);
    const feet = { [sd]: { x: k_(o) * 0.02, z: 0.18 }, [o]: c.feet[o] } as Record<'l' | 'r', Limb>;
    const B = stand(c, feet);
    B.pelvis = [4, k_(sd) * -14, 0]; B.chest = [6, k_(sd) * 18, 0];
    // (the weight over the standing foot)
    B.px += (c.feet[o].x - B.px) * 0.75;
    B.arms = { l: armAlong(V(0.3, -0.75, sd === 'l' ? 0.6 : 0.35), sd === 'l' ? 100 : 75), r: armAlong(V(-0.3, -0.75, sd === 'r' ? 0.6 : 0.35), sd === 'r' ? 100 : 75) };
    return B;
  };
  const back = (): Body => { const B = stand(c); B.pelvis = [2, 0, 0]; B.arms = { l: armAlong(V(0.3, -0.75, 0.45), 85), r: armAlong(V(-0.3, -0.75, 0.45), 85) }; return B; };
  const A = step(spec.side), Bk = back(), Bo = step(other(spec.side));
  const TS = WINDMILL.toprock / 4;
  // (stepping out: the weight goes over the standing foot first, then the foot steps; stepping back: the foot first, then the weight)
  const stepP = (X: Body, Y: Body, sd: 'l' | 'r', out: boolean): Piece => ({ dur: TS, f: seat(X, Y, (u) => {
    const wt = out ? win(u, 0, 0.45) : win(u, 0.55, 1), ft = out ? win(u, 0.35, 1) : win(u, 0, 0.65);
    return { t: wt, o: ss(u), h: ss(u), hy: ss(u), la: ss(u), ra: ss(u), l: sd === 'l' ? ft : 0, r: sd === 'r' ? ft : 0 };
  }, 0.06) });
  // down onto the hands and knees
  const dn = downToFours(c, hw, kw);
  const { F0, pz0 } = dn;
  // the windmill: the chest point C over where the hands were, the hips at azimuth 180 (behind) when chest down
  const C = V(0, 0, pz0 + 0.44);
  const PSI0 = 180, RHO0 = 180;
  const rhoEnd = RHO0 + 360 * N - 25; // stopping a little short, rolled onto the side for the freeze
  // the roll's profile: a quick build-up, steady turns, a slow-down into the freeze
  const TW = TR * (N - 25 / 360) + TR * 0.5;
  const ramp = 0.16;
  const rhoAt = (u: number) => {
    const vmax = 1 / (1 - ramp);
    const f = u < ramp ? (vmax * u * u) / (2 * ramp) : u > 1 - ramp ? 1 - (vmax * (1 - u) * (1 - u)) / (2 * ramp) : vmax * (ramp / 2 + (u - ramp));
    return RHO0 + (rhoEnd - RHO0) * f;
  };
  // the hands: each pushes on its shoulder's floor spot on the chest-down half (staggered), fixed there while down
  const handWin = { l: [140, 175], r: [185, 220] } as const;
  const plantOf = (sd: 'l' | 'r', k: number) => { const mid = RHO0 - 180 + 360 * k + (handWin[sd][0] + handWin[sd][1]) / 2; return wmShoulder(C, mid, PSI0 + (mid - RHO0), sd); };
  const wmAt = (rho: number, extra: { elev?: number; tuck?: number; spread?: number } = {}): Spec => {
    const hand = { l: 0, r: 0 }, plant: Record<'l' | 'r', Vector3 | undefined> = { l: undefined, r: undefined };
    for (const sd of ['l', 'r'] as const) {
      const k = Math.floor((rho - handWin[sd][0] + 60) / 360);
      const ph = rho - 360 * k;
      const [a, b] = handWin[sd];
      hand[sd] = band(ph, a - 45, a + 5, b - 5, b + 45);
      if (hand[sd] > 0) plant[sd] = plantOf(sd, k);
    }
    return wmBody(c, C, rho, PSI0 + (rho - RHO0), { hand, plant, ...extra });
  };
  // the kick in: from the hands and knees, the hips up and the legs swung out into the V (chest down)
  const K0 = wmAt(RHO0);
  const kick: Piece = { dur: 650, f: (u) => { const sp = blendBodies(F0, K0.B, { t: ss(u), o: ss(u), h: ss(u), hy: ss(u), l: win(u, 0, 0.8), r: win(u, 0.15, 1), la: 0, ra: 0 }, 0); sp.ground = 'touch'; sp.B.ground = 'touch'; const w = wmAt(RHO0); const aw = win(u, 0.45, 1); sp.amix = {}; for (const sd of ['l', 'r'] as const) sp.amix[sd] = [{ kind: 'hand', point: [k_(sd) * hw, HAND_Y, pz0 + SH_AHEAD + 0.04], fingers: [0, 0, 1], palm: [0, -1, 0], swivel: 10 }, w.B.arms[sd], aw]; return sp; } };
  // (the windmill's first contact hands are the fours' hands: from the kick into the first push)
  const turns: Piece = { dur: TW, f: (u) => wmAt(rhoAt(u)) };
  // the baby freeze: on the side, the knees tucked to the chest, the hips lower, both hands down
  const FR = (u: number): Spec => {
    // (the baby freeze's hands: in under the body between the chest and the hips, the knees on the elbows: the weight over them)
    const psiE = PSI0 + rhoEnd - RHO0, rr = V(Math.sin(psiE * DEG), 0, Math.cos(psiE * DEG));
    const spot = (sd: 'l' | 'r') => C.clone().lerp(wmShoulder(C, rhoEnd, psiE, sd, 24), 0.5).addScaledVector(rr, 0.32);
    const hand = { l: 0, r: 0 }, plant = { l: spot('l'), r: spot('r') };
    // (from the turn's own arms into both hands down)
    for (const sd of ['l', 'r'] as const) hand[sd] = 1;
    const sp1 = wmBody(c, C, rhoEnd, psiE, { elev: lerp(WINDMILL.elev, 24, u), tuck: u, hand, plant });
    const st = wmAt(rhoEnd, { elev: lerp(WINDMILL.elev, 24, u), tuck: u });
    const amix: NonNullable<Spec['amix']> = { l: [st.B.arms.l, sp1.B.arms.l, ss(u)], r: [st.B.arms.r, sp1.B.arms.r, ss(u)] };
    return { ...sp1, amix };
  };
  const freezeIn: Piece = { dur: 450, f: FR };
  const freezeHold: Piece = { dur: WINDMILL.freeze, f: () => FR(1) };
  // out of the freeze onto the hands and knees (heading 0, where the windmill began), then up
  // (the hands a little nearer the knees than on the way down: within reach as the hips go back over the feet)
  const hzE = pz0 + SH_AHEAD - 0.12;
  const Fe = foursAt(c, { x: 0, z: pz0 }, { l: { x: kw, z: dn.kz0, lift: 0 }, r: { x: -kw, z: dn.kz0, lift: 0 } }, { l: { x: hw, z: hzE, lift: 0 }, r: { x: -hw, z: hzE, lift: 0 } });
  const FRe = FR(1);
  // (the hands stay on their freeze spots as the knees come down and the body turns square onto them, then step out
  // one at a time under the shoulders)
  const psiF = PSI0 + rhoEnd - RHO0, rrF = V(Math.sin(psiF * DEG), 0, Math.cos(psiF * DEG));
  const fSpot = (sd: 'l' | 'r') => C.clone().lerp(wmShoulder(C, rhoEnd, psiF, sd, 24), 0.5).addScaledVector(rrF, 0.32);
  const outP: Piece = { dur: 1100, f: (u) => {
    const bw = win(u, 0, 0.6);
    const sp = blendBodies(FRe.B, Fe, { t: bw, o: bw, h: bw, hy: bw, l: win(u, 0, 0.5), r: win(u, 0.1, 0.6), la: 0, ra: 0 }, 0);
    sp.ground = 'touch'; sp.B.ground = 'touch';
    const st = { l: { x: fSpot('l').x, z: fSpot('l').z }, r: { x: fSpot('r').x, z: fSpot('r').z } };
    for (const sd of ['l', 'r'] as const) sp.B.arms[sd] = { kind: 'hand', point: [st[sd].x, HAND_Y, st[sd].z], fingers: [k_(sd) * 0.15, 0, 1], palm: [0, -1, 0], swivel: 12 };
    const out = stepHands(sp, st, { l: [[0.22, 0.4, hw, hzE]], r: [[0.42, 0.6, -hw, hzE]] }, u, 0.04);
    // (into the freeze's last arm pose over the first moment)
    const aw = win(u, 0, 0.12);
    out.amix = { l: [FRe.B.arms.l, out.B.arms.l, aw], r: [FRe.B.arms.r, out.B.arms.r, aw] };
    return out;
  } };
  const up = upFromFours(c, Fe, { l: { x: hw, z: hzE }, r: { x: -hw, z: hzE } }, 0.36);
  // (from the touch-grounded exit to the fours' own height, so the get-up starts from the body it was solved for)
  const hT = settledHy({ ...cloneB(Fe), ground: 'touch' }, c.rest);
  const settle: Piece = { dur: 250, f: (u) => { const B = cloneB(Fe); B.hy = lerp(hT, Fe.hy, ss(u)); B.ground = 'lift'; return { B, ground: 'lift' }; } };
  const pieces: Piece[] = [stepP(S0, A, spec.side, true), stepP(A, Bk, spec.side, false), stepP(Bk, Bo, other(spec.side), true), stepP(Bo, S0, other(spec.side), false), ...dn.pieces, holdP(F0, 100, 'lift'), kick, turns, freezeIn, freezeHold, outP, settle, ...up.pieces];
  const ch = chain(pieces);
  const iK = 4 + dn.pieces.length + 1;
  const tDown = ch.starts[4], tKick = ch.starts[iK], tTurn = ch.starts[iK + 1], tFrz = ch.starts[iK + 2], tFrzH = ch.starts[iK + 3], tOut = ch.starts[iK + 4];
  const upEnd = ch.starts[ch.starts.length - 2];
  // the rotations' times (each full turn from the chest-down start)
  const rotations: [number, number][] = [];
  { let prev = tTurn, k = 1; for (let i = 1; i <= 400; i++) { const u = i / 400; if (rhoAt(u) >= RHO0 + 360 * k) { const t = tTurn + u * TW; rotations.push([Math.round(prev), Math.round(t)]); prev = t; k++; } } }
  const props: FlwProp[] = [{ kind: 'break_mat', x: 0, z: r3(C.z - 0.2), yaw: 0, w: WINDMILL_MAT }];
  return {
    dur: ch.dur, at: ch.at,
    floor: [[Math.round(tDown + 500), Math.round(upEnd + 100)]], hang: [], dyn: [[Math.round(tKick), Math.round(tFrz + 450)]], drop: [], props,
    ev: { rotations, freeze: [Math.round(tFrzH), Math.round(tOut)], kick: Math.round(tKick), centre: [r3(C.x), r3(C.z)], rhoEnd },
    endsUp: true,
  };
}
const WINDMILL_MAT = 2.4;

// ---------- the routine ----------
export interface FlwKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface FlwRoutine {
  keys: FlwKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  props: FlwProp[];
  floor: [number, number][]; hang: [number, number][]; dyn: [number, number][]; drop: [number, number][];
  /** celebrate.ts: the run-up's flights, the limbo's span on the toes (empty elsewhere). */
  air: [number, number][]; toe: [number, number][];
  events: FlwEvents;
}
export interface FlwInput { run: FlwRun; from: JointPose; rest: JointPose; seed?: number }

export function flwRoutine(inp: FlwInput): FlwRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 4243);
  const c = ctxOf(rest);
  const prog = spec.kind === 'crawl' ? crawlProg(c, spec, R) : spec.kind === 'climbwall' ? climbProg(c, spec, R) : spec.kind === 'windmill' ? windmillProg(c, spec, R) : spec.kind === 'pullup' || spec.kind === 'trampoline' || spec.kind === 'lunge' ? workoutProg(c, spec, R) : celebrateProg(c, spec, R);
  const total = Math.round(prog.dur);
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const keys: FlwKey[] = [];
  const n = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 1; i <= n; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const fr = solveSpec(prog.at(tt), rest);
    let j = fr.joints;
    // the first frames blend the upper body out of the run's start pose
    if (tt < 300) {
      const bw = ss(tt / 300);
      const j2 = { ...j } as JointPose;
      for (const nm of ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] as JointName[]) j2[nm] = slerpE(inp.from[nm], j[nm], bw);
      j = j2;
    }
    keys.push({ tMs: Math.round(tt), joints: j, root: { ...fr.root }, beatIndex: beatAt(tt), kind: i === n ? 'pose' : 'hold' });
  }
  if (prog.endsUp && keys.length) {
    const last = keys[keys.length - 1];
    last.joints = { ...rest };
    last.root = { ...last.root, y: groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 }) };
  }
  return { keys, durationMs: total, beatMs, props: prog.props, floor: prog.floor, hang: prog.hang, dyn: prog.dyn, drop: prog.drop, air: prog.air ?? [], toe: prog.toe ?? [], events: prog.ev };
}

/** World surface clearance of a solved frame (for tests / metrics). */
export function frameClearance(joints: JointPose, root: { x: number; y: number; z: number; yaw: number }): number {
  return surfaceClearance(fkFull(joints, root)).min;
}

/** A staged crawl / climb / windmill window of the clip (compile.ts clip.floorwall). */
export interface ClipFlw {
  kind: FlwKind; t0: number; t1: number;
  /** The judge's windows: floor (the body on its hands / knees / forearms / back: every part on the floor supports), hang (on the wall's holds), dyn (the windmill's rotations), drop (off the wall). */
  floor: [number, number][]; hang: [number, number][]; dyn: [number, number][]; drop: [number, number][];
  low?: boolean; under?: string;
  /** celebrate.ts: the run-up's flights (feet_grounded does not apply), the limbo's span on the toes (a foot on its toes stands and supports), the act's events. */
  air?: [number, number][]; toe?: [number, number][]; cel?: CelEvents;
  gait?: [number, number]; rotations?: [number, number][]; freeze?: [number, number]; topAt?: number; release?: number; land?: number;
}

export type { ArmP, LegP };
