// Bar and bounce exercises (docs/workout.md): pull-ups ("do pull-ups on a bar", "do pull-ups", "do chin-ups",
// "pull-ups"), the trampoline ("jump on a trampoline", "bounce on a trampoline", "trampoline") and lunges ("do lunges",
// "walking lunges", "lunge exercise") are staged for the whole clip, solved per frame. They ride on floorwall.ts's run
// and routine (flwOf asks workoutHits, flwRoutine hands the kinds to workoutProg): each frame is a fall.ts body (acro.ts
// solveSpec: the pelvis position and orientation, the trunk and neck angles, each leg planted on a foot contact or
// aimed at knee / ankle points, each arm on a hand target or a chest-frame direction pose, the anatomy projection).
//
// Why (audit 1225 batch 3, out/gym2/before seeds 8401-8406): nothing claimed these, so the beats' pose picks acted
// them out. The pull-up stood with both arms up and bent the elbows a little (the feet never left the floor, no bar);
// the trampoline was one or two crouched hops of 3.1-5.5 s with no bed and no rebounds (smoothness failing 3/6); the
// lunges were one or two shallow split stances ending in the lunge (foot_sliding failing 6/6).
//
//   - pull-ups: a free-standing pull-up rig (pullup_bar, workoutprops.ts) with the bar at 2.3 m over the figure. A look
//     up, the arms up, a dip and a jump: the hands meet the bar at the top of the jump and grip it (overhand, the palms
//     forward, wider than the shoulders; underhand for chin-ups, the palms back, at shoulder width); the body settles
//     into a dead hang, the knees bend and the ankles cross; then 4 reps (3-6 asked): the body pulls up until the chin
//     is over the bar (the body behind the bar, the chest up, the head back a little so the face clears it), holds,
//     lowers under control to the dead hang, pauses; at the end the legs straighten, the hands let go, the body drops
//     and lands on bent knees, and stands. The hands stay on their grips from the catch to the release.
//   - trampoline: a round trampoline (frame ring on W legs, springs, a bed 0.38 m up that dips under the feet:
//     workoutprops.ts bedTop) ahead. Two steps up onto the bed and two to its centre; a dip and the first take-off;
//     6-7 rebounds growing to 0.8 m (the pelvis's rise), each landing a spring-mass contact (the bed and the knees give
//     together, ~0.3 s), the arms swinging up the front on each take-off and down round the sides; a tuck jump at the
//     top on half the seeds (or when asked); a smaller rebound and a check landing that kills the bounce; then two steps
//     to the far edge and down off it onto the floor.
//   - lunges: the hands on the hips (or at the sides when asked), 6 alternating forward lunges (4-8 asked): the lead
//     foot steps out ~0.95 m, the body sinks until the back knee is 5 cm off the floor (the back heel up on the ball of
//     the foot, the front shin vertical, the trunk upright: solved at plan time), then pushes back to standing beside
//     the other foot. "walking lunges" bring the back foot through to the front foot instead, so the body travels;
//     "reverse lunges" step back.
// Judge windows (clip.floorwall, floorwall.ts ClipFlw): the pull-up's hang (from the take-off to the landing: the hands
// carry the body, as the climbing wall's), its jump and drop as air (both feet off the floor), the drop as drop (a
// fall's joint speed), the dip / take-off and the landing as dyn; the trampoline's flights are air, the bounce span and
// the steps up / down are dyn (a body moving over its support), and the bed is the ground under a foot over it
// (checks.ts flwBedGround: the bed's dip at the time, from the prop's dips); the lunges' steps (a foot in the air) are
// dyn and the span with the back heel up is toe (the back foot's toes are support). Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler } from './types.js';
import { DEG, eulerToQuat, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { SURFACE, type ArmDir, type ArmHand, type ArmP, type Body, type LegAim, type LegP, type LegPlant } from './fall.js';
import { solveSpec, type Ctx, type Spec } from './acro.js';
import { FACE_POINTS } from './face.js';
import { PULLUP_BAR, TRAMPOLINE, bedDepth, type WorkoutSeatLike } from './workoutprops.js';
import type { CelEvents, FlwProg, FlwProp, FlwSpec } from './floorwall.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the beats' picks; env HUMANOID_PULLUP=0 / HUMANOID_TRAMPOLINE=0 / HUMANOID_LUNGE=0). */
export const PULLUP_STAGING = { on: env?.HUMANOID_PULLUP !== '0' };
export const TRAMPOLINE_STAGING = { on: env?.HUMANOID_TRAMPOLINE !== '0' };
export const LUNGE_STAGING = { on: env?.HUMANOID_LUNGE !== '0' };

export type WorkoutKind = 'pullup' | 'trampoline' | 'lunge';
/** The props: the pull-up rig, the trampoline. */
export type WorkoutProp = 'pullup_bar' | 'trampoline';

// ---------- words ----------
const NUM = `(?:\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|some|a\\s+few|few|several|more|another|\\w+\\s+sets\\s+of)`;
/** Pull-ups / chin-ups: "pull-ups", "pullups", "pull ups", "do a pull-up", "do 5 pull ups", "pull yourself up on a bar", "chin-ups", "do a chin up". */
const PULL_W = new RegExp([
  `\\bpull-?ups\\b`, `\\bpull\\s+ups\\b`, `\\bpull-up\\b`, `\\bpullup\\b`,
  `\\b(?:do|does|doing|did|${NUM})\\s+(?:\\w+\\s+)?pull\\s+up\\b(?!\\s+(?:a|an|the|your|his|her|their|my|our|to|in|at|next|beside|alongside|outside|on\\s+(?:the\\s+|a\\s+|your\\s+)?(?:map|screen|website|site|page|computer|phone|laptop|app)))`,
  `\\bpull(?:s|ed|ing)?\\s+(?:yourself|himself|herself|themselves|myself|oneself|your\\s+body|the\\s+body)\\s+up\\s+(?:on|onto|to|over)\\s+(?:a|the)\\s+(?:\\w+\\s+)?bar\\b`,
  `\\bpull(?:s|ed|ing)?\\s+up\\s+(?:on|to|over)\\s+(?:a|the)\\s+(?:\\w+\\s+)?bar\\b`,
].join('|'));
const CHIN_W = new RegExp([`\\bchin-?ups\\b`, `\\bchin\\s+ups\\b`, `\\bchin-up\\b`, `\\bchinup\\b`, `\\b(?:do|does|doing|did|${NUM})\\s+(?:\\w+\\s+)?chin\\s+up\\b`].join('|'));
/** Not the exercise: a diaper brand (potty training), a pull-up resistor / banner, buying or fitting a bar, someone watched. */
const NOT_PULL = /\b(?:diapers?|nappy|nappies|potty|toddlers?|training\s+pants|huggies)\b|\bpull-?\s?up\s+(?:resistors?|banners?|menu|list|tab)\b|\bresistors?\b|\b(?:install|instal|mount|buy|bought|order|assembl|build|fit|fix|attach|sell|sold)\w*\s+(?:a\s+|the\s+|my\s+|our\s+|new\s+)*pull-?\s?up\s+bar\b|\bwatch\w*\b/;
/** The trampoline: "trampoline", "trampolining", "on the trampoline". */
const TRAMP_W = /\btrampolin(?:e|es|ing|ed|ist|ists)\b/;
/** Not bouncing on one: the trampoline effect (a golf driver's face), a slam dunk off one, buying / setting one up, a fall off it, someone watched, a flip on it (acro.ts's). */
const NOT_TRAMP = /\btrampoline\s+effect\b|\b(?:golf|driver|putter)\b|\bdunk\w*|\bslam\b|\bwatch\w*\b|\b(?:buy|bought|order|assembl|build|set(?:ting|s)?\s+up|install|sell|sold|fold|mow|move|moving|clean|cover|fix|repair)\w*\s+(?:a\s+|the\s+|our\s+|my\s+|your\s+|new\s+|big\s+)*trampolin\w*|\bfall\w*|\bfell\b|\b(?:back|front)?\s*-?flip\w*|\bsomersault\w*|\bbackflip\w*|\bfrontflip\w*/;
/** Lunges, the exercise: "lunges", "do lunges", "walking lunges", "lunge exercise", "forward / reverse lunges", "10 lunges". */
const LUNGE_W = new RegExp([
  `\\blunges\\b`,
  `\\blunge\\s+(?:exercises?|workout|reps?|sets?|walk\\w*|training|drills?|routine)\\b`,
  `\\b(?:do|does|doing|did|${NUM})\\s+(?:\\w+\\s+)?lunges?\\b`,
  `\\b(?:walking|forward|front|reverse|backward|back|rear|alternating|alternate|stationary|static|split|bodyweight|body\\s*-?weight|deep)\\s+lunges?\\b`,
  `^\\s*(?:a\\s+)?lunge\\s*[.!]*\\s*$`,
].join('|'));
/** Not the exercise: lunging at / for something (an attack, a grab, a goalkeeper's dive), fencing (fencebowl.ts's), side / curtsy / jump lunges, a yoga or stretching lunge (flow.ts's stretch), lunging a horse. */
const NOT_LUNGE = /\blung(?:e|es|ed|ing)\s+(?:at|toward|towards|for|after|into|in\s+for|out\s+at|forward\s+(?:at|to|and)|to\s+(?:grab|catch|tackle|attack|stab|block|save))\b|\b(?:fenc\w*|foil|sword|swords|epee|sabre|saber|attack\w*|tackl\w*|stab\w*|grab\w*|pounc\w*|catch\w*|goalkeeper|goalie|keeper|dive|diving|punch\w*|strike|strikes)\b|\b(?:side|lateral|curtsy|curtsey|jump|jumping|plyo\w*)\s+lunges?\b|\blunge\s+jumps?\b|\b(?:yoga|crescent|warrior|stretch\w*|hip\s+flexors?|runner'?s\s+lunge|low\s+lunge)\b|\bhorses?\b|\bpony\b|\blunge\s+(?:line|whip|lines)\b|\blungeing\b/;
/** Moving / seated prompts: the router's (a walking lunge's own words aside). */
const NOT_MOVE = /\bwalk\w*|\brun(?:s|ning)?\b|\bjog\w*|\bsprint\w*|\bswim\w*|\bskat\w*|\bski(?:s|ing)?\b|\blie\s+down\b|\blying\b|\bseated\b|\bsitting\b/;
const NOT_MOVE_LUNGE = /\brun(?:s|ning)?\b|\bjog\w*|\bsprint\w*|\bswim\w*|\bskat\w*|\bski(?:s|ing)?\b|\blie\s+down\b|\blying\b|\bseated\b|\bsitting\b|\bwalk\w*\s+(?:to|into|over|across|away|around|back|home|the\s+dog)\b/;

/** The workouts the words name: [kind, index of the match], each its own switch. */
export function workoutHits(s: string): [WorkoutKind, number][] {
  const hits: [WorkoutKind, number][] = [];
  if (PULLUP_STAGING.on && !NOT_PULL.test(s) && !NOT_MOVE.test(s)) {
    const a = s.search(PULL_W), b = s.search(CHIN_W);
    const i = a < 0 ? b : b < 0 ? a : Math.min(a, b);
    if (i >= 0) hits.push(['pullup', i]);
  }
  if (TRAMPOLINE_STAGING.on && !NOT_TRAMP.test(s) && !NOT_MOVE.test(s)) { const i = s.search(TRAMP_W); if (i >= 0) hits.push(['trampoline', i]); }
  if (LUNGE_STAGING.on && !NOT_LUNGE.test(s) && !NOT_MOVE_LUNGE.test(s)) { const i = s.search(LUNGE_W); if (i >= 0) hits.push(['lunge', i]); }
  return hits;
}
const COUNT: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20 };
/** The count the words ask ("5 pull-ups", "ten lunges"), else undefined. */
function countOf(s: string, noun: string): number | undefined {
  const m = s.match(new RegExp(`\\b(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)\\s+(?:\\w+\\s+)?(?:${noun})`));
  if (!m) return undefined;
  return /^\d+$/.test(m[1]) ? Number(m[1]) : COUNT[m[1]];
}
/** The spec for a kind the words named: the grip (pull-ups: 'over' / chin-ups: 'under'), the lunge's kind ('walk' / 'reverse' / 'forward') and arms, the trampoline's tuck, the count asked, the lead side. */
export function workoutSpec(kind: WorkoutKind, s: string): FlwSpec {
  const spec: FlwSpec = { kind, side: 'r' };
  if (/\bleft\s+(?:leg|foot|side)\b/.test(s)) spec.side = 'l';
  if (kind === 'pullup') {
    const a = s.search(PULL_W), b = s.search(CHIN_W);
    const under = /\bunderhand\b|\bsupinated\b|\bpalms?\s+(?:facing\s+)?(?:you|in|toward)\w*/.test(s) || (b >= 0 && (a < 0 || b < a) && !/\boverhand\b|\bpronated\b/.test(s));
    spec.variant = under ? 'under' : 'over';
    spec.n = countOf(s, 'pull-?\\s?ups?|chin-?\\s?ups?|reps?|times');
  } else if (kind === 'lunge') {
    const walk = /\bwalking\s+lunges?\b|\blunge\s+walk\w*|\bwalk\w*\s+(?:\w+\s+)?lunges?\b|\blunges?\s+(?:\w+\s+)?(?:forward\s+)?across\b|\btravel\w*\b/.test(s);
    const rev = /\b(?:reverse|backward|back|rear)\s+lunges?\b|\blunges?\s+back(?:ward)?s?\b|\bstep\w*\s+back\b/.test(s);
    spec.variant = walk ? 'walk' : rev ? 'reverse' : 'forward';
    if (/\barms?\s+(?:at|by|down\s+(?:at|by))\s+(?:your\s+|his\s+|her\s+|their\s+|the\s+)?sides?\b|\barms?\s+(?:hanging|down)\b/.test(s)) spec.variant += ':sides';
    spec.n = countOf(s, 'lunges?|reps?|times');
  } else {
    if (/\btuck\w*\b/.test(s)) spec.variant = 'tuck';
    spec.n = countOf(s, 'bounces?|jumps?|times');
  }
  return spec;
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, deg).
 *   pullup: the bar 2.3 m up (the standing reach with the arms up is ~2.03 m: a ~0.25 m jump to it), the grip 0.38 m
 *     out from the centre overhand (wider than the shoulders) / 0.24 m underhand; a look up and the arms up 620 ms, a dip of 0.1 m over 300 ms, the
 *     push 180 ms (onto the toes), the flight to the bar's height (v0 ~ 2.2 m/s), the settle 420 ms; 4 reps (3-6 asked;
 *     a smooth pull-up ~0.75 s up, ~0.85 s down): up 700-780, the top held 120-160, down 820-900 (under control), the
 *     dead hang 150-200; the chin 2 cm over the bar's top (the top spot moved back until the palms reach their grips); the drop from the hang ~0.24 s, landing to a 0.17 m bend.
 *   trampoline: the bed 0.38 m up, 0.82 m in radius (a 6 ft frame); steps up 540 ms, on the bed 440 ms; rebounds to
 *     0.2-0.8 m (6, or 7 when the words ask 7 or more); each contact a spring-mass bounce: the compression a quarter period of
 *     omega 9.8 rad/s (0.16 s), the depression v / omega (0.41 m at 4 m/s), the bed taking 70% of it past the standing
 *     sag of 5 cm (a 0.3 m dip at the top bounce), the knees the rest; the extension timed to leave at the next take-off
 *     speed; the check landing 50/50 bed / knees, recovered over 650 ms.
 *   lunge: 6 reps (4-8 asked), the stride 0.92-1.0 m (ankle to ankle), the back knee 5 cm off the floor, the back heel
 *     52 deg up; step 420, down 480, hold 100, up 560, stand 100 (1.66 s a rep; shortened past 7 reps to fit 14 s).
 */
export const PULLUP = { bar: PULLUP_BAR.h, grip: { over: 0.38, under: 0.24 }, reps: 4, up: [700, 780] as const, top: [120, 160] as const, down: [820, 900] as const, bottom: [150, 200] as const, reach: 620, dip: 300, dipM: 0.1, push: 180, settle: 420, chin: 0.02, land: 0.17 };
export const TRAMP = { h: TRAMPOLINE.h, bed: TRAMPOLINE.bed, frame: TRAMPOLINE.frame, zc: 1.25, heights: { 6: [0.2, 0.38, 0.55, 0.7, 0.8, 0.4], 7: [0.18, 0.32, 0.48, 0.62, 0.74, 0.82, 0.42] } as Record<number, number[]>, sag: 0.05, beta: 0.7, omega: 9.8, stepUp: 540, step: 440, dip0: 0.14, dipMs: 380, check: 650 };
export const LUNGE = { reps: 6, stride: [0.92, 1.0] as const, pitch: 52, knee: 0.05, step: 420, down: 480, hold: 100, up: 560, stand: 100, arms: 520, lift: 0.07, lean: 4, maxMs: 13000 };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const G = 9.81;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const win = (x: number, a: number, b: number) => ss((x - a) / (b - a));
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
type Side = 'l' | 'r';
type Dir = [number, number, number];
const arr = (v: Vector3): Dir => [v.x, v.y, v.z];
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const lerpE = (a: Euler, b: Euler, u: number): Euler => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
const rrOf = (R: () => number) => (a: readonly [number, number]) => lerp(a[0], a[1], R());
const evOf = (w: CelEvents['win'], at: CelEvents['at'], val: CelEvents['val']): CelEvents => ({ win: w, at, val });
const round2 = (w: [number, number]): [number, number] => [Math.round(w[0]), Math.round(w[1])];

/** A left-convention arm (chest frame: +x out to its side, +y up the trunk, +z forward): the upper arm and forearm directions. */
interface Arm { u: Vector3; f: Vector3 }
const arm = (u: Dir, f: Dir): Arm => ({ u: V(...u).normalize(), f: V(...f).normalize() });
const ARM_REST: Arm = arm([0.13, -1, -0.02], [0.1, -1, 0.14]);
/** A direction turned from a toward b by u of the angle between them (a great circle). */
function turn(a: Vector3, b: Vector3, u: number): Vector3 {
  const x = a.clone().normalize(), y = b.clone().normalize();
  const ang = x.angleTo(y);
  if (ang < 1e-4) return y;
  let axis = new Vector3().crossVectors(x, y);
  if (axis.lengthSq() < 1e-8) axis = Math.abs(x.z) < 0.9 ? new Vector3().crossVectors(x, V(0, 0, 1)) : V(1, 0, 0);
  return x.applyAxisAngle(axis.normalize(), ang * u);
}
const mixArm = (A: Arm, B: Arm, u: number): Arm => ({ u: turn(A.u, B.u, u), f: turn(A.f, B.f, u) });
const armDir = (a: Arm): ArmDir => ({ kind: 'dir', upper: arr(a.u.clone().normalize()), fore: arr(a.f.clone().normalize()) });
/** The arm along a direction, its forearm bent `bend` deg forward / up from it. */
function along(d: Vector3, bend = 10): Arm {
  const u = d.clone().normalize();
  let axis = new Vector3().crossVectors(u, V(0, 0, 1));
  if (axis.lengthSq() < 1e-6) axis = V(1, 0, 0);
  return { u, f: u.clone().applyAxisAngle(axis.normalize(), -bend * DEG) };
}
/** The hands on the hips (poses.ts hand_on_hip: the elbows out to the sides). */
const HIPS_ARM: ArmDir = { kind: 'dir', upper: [0.75, -0.62, -0.15], fore: [-0.8, -0.58, 0.12], wrist: [0, 0, 20] };
const REST_DIR: ArmDir = armDir(ARM_REST);

/** A frame's body (the fields a program sets), turned into fall.ts's Body. */
interface Pose {
  px: number; pz: number; hy: number;
  pelvis: Euler; spine: Euler; chest: Euler; neck: Euler; head: Euler;
  legs: { l: LegP; r: LegP };
  arms: { l: ArmP; r: ArmP };
}
const bodyOf = (p: Pose): Body => ({ px: p.px, pz: p.pz, hy: p.hy, yaw: 0, pelvis: [...p.pelvis], spine: [...p.spine], chest: [...p.chest], neck: [...p.neck], head: [...p.head], legs: { l: p.legs.l, r: p.legs.r }, arms: { l: p.arms.l, r: p.arms.r }, ground: 'lift' });
const plantAt = (x: number, z: number, pitch = 0, lift = 0): LegPlant => ({ kind: 'plant', x, z, pitch, yaw: 0, ...(Math.abs(lift) > 1e-5 ? { lift } : {}) });
const specOf = (p: Pose, mix?: Spec['mix'], amix?: Spec['amix']): Spec => ({ B: bodyOf(p), ground: 'lift', ...(mix ? { mix } : {}), ...(amix ? { amix } : {}) });
const fkOf = (fr: { joints: JointPose; root: { x: number; y: number; z: number; yaw: number } }): FkResult => fkFull(fr.joints, fr.root);
const solveFk = (sp: Spec, rest: JointPose) => fkOf(solveSpec(sp, rest));
/** The hip joint's offset from the hips root (heading frame) for a pelvis orientation. */
const hipOff = (pelvis: Euler, s: Side) => V(k_(s) * 0.095, -0.05, 0).applyQuaternion(eulerToQuat(pelvis));
/** A world point of a joint's frame. */
const ptOf = (g: FkResult, j: keyof FkResult['pos'], o: readonly number[]) => V(o[0], o[1], o[2]).applyQuaternion(g.rot[j]).add(g.pos[j]);
/** The chin (face.ts FACE_POINTS, head frame). */
export const chinOf = (g: FkResult) => ptOf(g, 'head', FACE_POINTS.chin);
/** The palm's centre (face.ts PALM, wrist frame). */
export const palmOf = (g: FkResult, s: Side) => ptOf(g, `${s}_wrist`, [0, -0.06, 0.005]);
/** The ankle's height over its sole when the foot is pitched p deg about its toe (heel up). */
const ankleUp = (p: number) => 0.08 * Math.cos(p * DEG) + 0.17 * Math.sin(p * DEG);
/** The judge's balance point of a posed body (judge/beats.ts COM_WEIGHTS over the joints). */
const COMW: Record<string, number> = { hips: 0.14, spine: 0.1, chest: 0.16, neck: 0.03, head: 0.08, l_shoulder: 0.03, l_elbow: 0.025, l_wrist: 0.015, r_shoulder: 0.03, r_elbow: 0.025, r_wrist: 0.015, l_hip: 0.1, l_knee: 0.05, l_ankle: 0.015, r_hip: 0.1, r_knee: 0.05, r_ankle: 0.015 };
export function comOf(g: FkResult): Vector3 {
  const c = V(0, 0, 0);
  let w = 0;
  for (const [j, k] of Object.entries(COMW)) { c.addScaledVector(g.pos[j as keyof FkResult['pos']], k); w += k; }
  return c.multiplyScalar(1 / w);
}
/** The least gap (m) between the trunk / neck / head surface (fall.ts SURFACE) and a bar along x at (y, z) of radius rb. */
export function trunkBarGap(g: FkResult, bar: { y: number; z: number; r: number }): number {
  let gap = Infinity;
  for (const [j, o, r] of SURFACE) {
    if (j !== 'head' && j !== 'neck' && j !== 'chest' && j !== 'spine') continue;
    const c = ptOf(g, j, o);
    gap = Math.min(gap, Math.hypot(c.y - bar.y, c.z - bar.z) - r - bar.r);
  }
  return gap;
}
/** Coordinate descent on a loss (plan-time searches). */
function descend(x0: number[], step0: number[], loss: (x: number[]) => number, rounds = 8): { x: number[]; loss: number } {
  let x = [...x0], L0 = loss(x);
  const st = [...step0];
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < x.length; i++) for (const sg of [1, -1]) { const y = [...x]; y[i] += sg * st[i]; const Ly = loss(y); if (Ly < L0) { x = y; L0 = Ly; } }
    for (let i = 0; i < st.length; i++) st[i] *= 0.55;
  }
  return { x, loss: L0 };
}

/** The program for a workout kind. */
export function workoutProg(c: Ctx, spec: FlwSpec, R: () => number): FlwProg {
  return spec.kind === 'pullup' ? pullupProg(c, spec, R) : spec.kind === 'trampoline' ? trampolineProg(c, spec, R) : lungeProg(c, spec, R);
}

// ---------- lunges ----------
function lungeProg(c: Ctx, spec: FlwSpec, R: () => number): FlwProg {
  const L = LUNGE;
  const rest = c.rest;
  const rr = rrOf(R);
  const [kindW, armsW] = (spec.variant ?? 'forward').split(':');
  const mode = kindW === 'walk' ? 'walk' : kindW === 'reverse' ? 'reverse' : 'forward';
  const sidesArms = armsW === 'sides';
  const n = Math.max(4, Math.min(8, spec.n ?? L.reps));
  const stride = rr(L.stride);
  const first: Side = spec.side;
  const sides: Side[] = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? first : other(first)));
  const fx = { l: c.feet.l.x, r: c.feet.r.x };
  const z0 = (c.feet.l.z + c.feet.r.z) / 2;
  const offZ = c.pz - z0, px0 = c.px;
  const TRUNK = { pelvis: [L.lean, 0, 0] as Euler, spine: [-1, 0, 0] as Euler, chest: [-2, 0, 0] as Euler };
  const P0: Pose = { px: px0, pz: c.pz, hy: c.hyStand, pelvis: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], legs: { l: plantAt(fx.l, c.feet.l.z), r: plantAt(fx.r, c.feet.r.z) }, arms: { l: REST_DIR, r: REST_DIR } };
  // the bottom for a front side F: the back foot's flat spot at z 0, the front ankle at `stride`; the pelvis (hy, dz)
  // found so the front shin is vertical and the back knee's surface is L.knee off the floor
  const plan = (F: Side) => {
    const K = other(F);
    const build = (x: number[]): Pose => ({ ...P0, hy: x[0], pz: x[1], ...TRUNK, legs: { [F]: plantAt(fx[F], stride), [K]: plantAt(fx[K], 0, L.pitch) } as Pose['legs'] });
    const loss = (x: number[]) => {
      const fr = solveSpec(specOf(build(x)), rest), g = fkOf(fr);
      const fk = g.pos[`${F}_knee`], fa = g.pos[`${F}_ankle`], bk = g.pos[`${K}_knee`];
      // (the pelvis kept where it was put: not lowered by the solve to reach a foot)
      return (fk.z - fa.z) ** 2 + (bk.y - 0.055 - L.knee) ** 2 + 0.2 * (g.pos.hips.y - x[0]) ** 2;
    };
    const r = descend([0.56, stride - 0.4], [0.06, 0.06], loss, 10);
    const g = solveFk(specOf(build(r.x)), rest);
    const com = comOf(g);
    return { hy: r.x[0], dz: r.x[1], shin: Math.atan2(g.pos[`${F}_knee`].z - g.pos[`${F}_ankle`].z, g.pos[`${F}_knee`].y - g.pos[`${F}_ankle`].y) / DEG, knee: g.pos[`${K}_knee`].y - 0.055, comZ: com.z };
  };
  const PL = { l: plan('l'), r: plan('r') };
  // the tempo: whole reps, shortened to fit
  const rep0 = L.step + L.down + L.hold + L.up + L.stand;
  const kT = Math.min(1, (L.maxMs - 2 * L.arms - 400) / (n * rep0));
  const T = { step: L.step * kT, down: L.down * kT, hold: L.hold * kT, up: L.up * kT, stand: L.stand * kT };
  const rep = T.step + T.down + T.hold + T.up + T.stand;
  const tA = L.arms;
  const tEnd = tA + n * rep + L.arms + 250;
  interface Rep { t0: number; lead: Side; zs: number; front: Side; back: Side; zF: number; zB: number; mv: Side; a: number; b: number; c: number; mv2?: Side; a2?: number; c2?: number }
  const reps: Rep[] = [];
  let zs = z0;
  for (let i = 0; i < n; i++) {
    const S = sides[i], O = other(S), t0 = tA + i * rep;
    if (mode === 'forward') reps.push({ t0, lead: S, zs, front: S, back: O, zF: zs + stride, zB: zs, mv: S, a: zs, b: zs + stride, c: zs });
    else if (mode === 'reverse') reps.push({ t0, lead: S, zs, front: O, back: S, zF: zs, zB: zs - stride, mv: S, a: zs, b: zs - stride, c: zs });
    else { reps.push({ t0, lead: S, zs, front: S, back: O, zF: zs + stride, zB: zs, mv: S, a: zs, b: zs + stride, c: zs + stride, mv2: O, a2: zs, c2: zs + stride }); zs += stride; }
  }
  // a rep: the step out (the moving foot swings; the pelvis down and along to the contact pose, where the stepping leg
  // just reaches its spot), down to the bottom, a hold, back up to the contact pose with both feet down (up-a), then the
  // lifting foot swings (forward: the front foot back; reverse: the back foot forward; walking: the back foot through)
  // while the pelvis rises to standing (up-b)
  const UA = 0.45;
  const ph = { s1: T.step, d1: T.step + T.down, h1: T.step + T.down + T.hold, a1: T.step + T.down + T.hold + UA * T.up, u1: T.step + T.down + T.hold + T.up };
  const dyn: [number, number][] = [], toe: [number, number][] = [];
  const lungeW: [number, number][] = [], bottoms: number[] = [];
  for (const r of reps) {
    const t0 = r.t0;
    dyn.push([t0 - 40, t0 + ph.s1 + 60], [t0 + ph.a1 - 40, t0 + ph.u1 + 60]);
    toe.push([t0 + T.step * (mode === 'reverse' ? 0.3 : 0.45) - 30, t0 + (mode === 'forward' ? ph.a1 + 0.6 * (ph.u1 - ph.a1) : ph.a1) + 30]);
    lungeW.push([t0, t0 + ph.u1]); bottoms.push(t0 + ph.d1);
  }
  const standAt = (z: number) => ({ hy: c.hyStand, pz: z + offZ });
  const dz = (s: Side) => c.feet[s].z - z0;
  /** The highest the pelvis can be with these planted legs (each hip within 0.80 m of its ankle). */
  const reachHy = (pz: number, legs: Pose['legs']) => {
    let m = Infinity;
    for (const s of ['l', 'r'] as const) {
      const lg = legs[s];
      if (lg.kind !== 'plant') continue;
      const p = lg.pitch, toeZ = lg.z + 0.17;
      const az = p > 0 ? toeZ - (0.17 * Math.cos(p * DEG) - 0.08 * Math.sin(p * DEG)) : lg.z, ay = (lg.lift ?? 0) + (p > 0 ? ankleUp(p) : 0.08);
      const dx = lg.x - (px0 + k_(s) * 0.095);
      m = Math.min(m, ay + Math.sqrt(Math.max(0, 0.815 ** 2 - dx * dx - (az - pz) ** 2)) + 0.05);
    }
    return m;
  };
  const at = (t: number): Spec => {
    const p: Pose = { ...P0, legs: { l: plantAt(fx.l, c.feet.l.z), r: plantAt(fx.r, c.feet.r.z) } };
    // the arms to the hips, and back at the end
    const aw = sidesArms ? 0 : win(t, 0, L.arms) * (1 - win(t, tEnd - L.arms - 250, tEnd - 250));
    const amix: Spec['amix'] = sidesArms ? undefined : { l: [REST_DIR, HIPS_ARM, aw], r: [REST_DIR, HIPS_ARM, aw] };
    let r: Rep | undefined;
    for (const x of reps) if (t >= x.t0) r = x;
    const last = reps[reps.length - 1];
    if (!r || t >= last.t0 + ph.u1) {
      const z = !r ? z0 : mode === 'walk' ? last.c : z0;
      const st = standAt(z);
      p.hy = st.hy; p.pz = st.pz;
      p.legs = { l: plantAt(fx.l, z + dz('l')), r: plantAt(fx.r, z + dz('r')) };
      return specOf(p, undefined, amix);
    }
    const u = t - r.t0;
    const Pb = PL[r.front];
    const bottom = { hy: Pb.hy, pz: r.zB + Pb.dz };
    const st0 = standAt(r.zs), st1 = standAt(mode === 'walk' ? r.zs + stride : r.zs);
    const C = { hy: lerp(st0.hy, bottom.hy, 0.6), pz: lerp(st0.pz, bottom.pz, 0.8) };
    const Cu = mode === 'walk' ? { hy: lerp(bottom.hy, st1.hy, 0.35), pz: lerp(bottom.pz, st1.pz, 0.35) } : C;
    // the pelvis and the depth (0 standing .. 1 at the bottom: the trunk's lean)
    let P: { hy: number; pz: number }, w: number;
    // (stepping out the pelvis goes along at once but drops late, as the foot lands; rising it comes up early)
    if (u < ph.s1) { const q = ss(u / ph.s1), qd = ss(clamp01((u / ph.s1 - 0.35) / 0.65)); P = { hy: lerp(st0.hy, C.hy, qd), pz: lerp(st0.pz, C.pz, q) }; w = 0.6 * qd; }
    else if (u < ph.d1) { const q = ss((u - ph.s1) / T.down); P = { hy: lerp(C.hy, bottom.hy, q), pz: lerp(C.pz, bottom.pz, q) }; w = lerp(0.6, 1, q); }
    else if (u < ph.h1) { P = bottom; w = 1; }
    else if (u < ph.a1) { const q = ss((u - ph.h1) / (ph.a1 - ph.h1)); P = { hy: lerp(bottom.hy, Cu.hy, q), pz: lerp(bottom.pz, Cu.pz, q) }; w = lerp(1, 0.6, q); }
    else { const q = ss((u - ph.a1) / (ph.u1 - ph.a1)), qu = ss(clamp01((u - ph.a1) / (0.65 * (ph.u1 - ph.a1)))); P = { hy: lerp(Cu.hy, st1.hy, qu), pz: lerp(Cu.pz, st1.pz, q) }; w = 0.6 * (1 - qu); }
    p.pelvis = lerpE([0, 0, 0], TRUNK.pelvis, w); p.spine = lerpE([0, 0, 0], TRUNK.spine, w); p.chest = lerpE([0, 0, 0], TRUNK.chest, w);
    p.neck = [3 * w, 0, 0];
    const heel = (q: number) => L.pitch * q;
    const swing = (s: Side, za: number, zb: number, q: number, pa: number, pb: number): LegPlant => {
      const e = ss(q), arc = Math.sin(Math.PI * clamp01(q));
      return plantAt(fx[s], lerp(za, zb, e) + dz(s), lerp(pa, pb, e), L.lift * arc);
    };
    const legs = {} as Pose['legs'];
    const F = r.front, K = r.back;
    if (u < ph.s1) {
      const q = u / ph.s1;
      if (mode === 'reverse') { legs[K] = swing(K, r.a, r.b, q, 0, heel(0.5)); legs[F] = plantAt(fx[F], r.zF + dz(F)); }
      else { legs[F] = swing(F, r.a, r.b, q, 0, 0); legs[K] = plantAt(fx[K], r.zB + dz(K), heel(0.4 * win(q, 0.45, 1))); }
    } else if (u < ph.a1) {
      const k0 = mode === 'reverse' ? 0.5 : 0.4;
      const hp = u < ph.d1 ? lerp(k0, 1, ss((u - ph.s1) / T.down)) : u < ph.h1 ? 1 : lerp(1, mode === 'forward' ? 0.6 : 0.85, ss((u - ph.h1) / (ph.a1 - ph.h1)));
      legs[F] = plantAt(fx[F], r.zF + dz(F));
      legs[K] = plantAt(fx[K], r.zB + dz(K), heel(hp));
    } else {
      const q = (u - ph.a1) / (ph.u1 - ph.a1);
      if (mode === 'forward') {
        // the back heel down as the front foot steps back beside it
        legs[K] = plantAt(fx[K], r.zB + dz(K), heel(0.6 * (1 - win(q, 0, 0.6))));
        legs[F] = swing(F, r.zF, r.c, q, 0, 0);
      } else {
        legs[F] = plantAt(fx[F], r.zF + dz(F));
        legs[K] = swing(K, r.zB, mode === 'reverse' ? r.c : r.zF, q, heel(0.85), 0);
      }
    }
    p.legs = legs;
    p.pz = P.pz;
    p.hy = Math.min(P.hy, reachHy(P.pz, legs) - 0.004);
    return specOf(p, undefined, amix);
  };
  const props: FlwProp[] = [];
  return {
    dur: tEnd, at, floor: [], hang: [], dyn: dyn.map(round2), drop: [], toe: toe.map(round2), props,
    ev: { cel: evOf({ lunges: lungeW.map(round2) }, { bottoms: bottoms.map(Math.round) }, { mode, reps: n, stride: r3(stride), sides: sides.join(''), arms: sidesArms ? 'sides' : 'hips', shinL: r3(PL.l.shin), shinR: r3(PL.r.shin), kneeL: r3(PL.l.knee), kneeR: r3(PL.r.knee) }) },
    endsUp: true,
  };
}

// ---------- pull-ups ----------
function pullupProg(c: Ctx, spec: FlwSpec, R: () => number): FlwProg {
  const P = PULLUP;
  const rest = c.rest;
  const rr = rrOf(R);
  const under = spec.variant === 'under';
  const n = Math.max(3, Math.min(6, spec.n ?? P.reps));
  const kT = n > 4 ? Math.min(1, 4 / n + 0.1) : 1;
  const Hb = P.bar, rb = PULLUP_BAR.r;
  const gx = under ? P.grip.under : P.grip.over;
  const barZ = c.pz + 0.03;
  // the palm on the bar: behind it facing forward (overhand), in front of it facing back (underhand)
  const palmT = (s: Side): Dir => [k_(s) * gx, Hb - 0.008, barZ + (under ? 1 : -1) * (rb + 0.012)];
  const gripArm = (s: Side, swivel: number): ArmHand => ({ kind: 'hand', point: palmT(s), fingers: [0, 1, 0], palm: [0, 0, under ? -1 : 1], swivel });
  // (the elbows' swivel: overhand they go out and down-back at the top, underhand forward and down)
  const SW = { hang: under ? 8 : 40, top: under ? -90 : -30 };
  // (the arms up toward the grips: out as wide as the grip)
  const UP_ARM: Arm = along(V((gx - 0.18) / 0.56, 1, 0.1), 4);
  const fx = { l: c.feet.l.x, r: c.feet.r.x };
  const feetZ = { l: c.feet.l.z, r: c.feet.r.z };
  // the hang's legs: the knees bent, the ankles crossed (the left behind the right)
  const tuck = (s: Side, pelvis: Euler, a = 18, k = 70): LegAim => {
    const H = hipOff(pelvis, s);
    const kn = H.clone().add(V(0, -0.42 * Math.cos(a * DEG), 0.42 * Math.sin(a * DEG)));
    kn.x = k_(s) * 0.075;
    const an = kn.clone().add(V(0, -0.4 * Math.cos((a - k) * DEG), 0.4 * Math.sin((a - k) * DEG)));
    an.x = -k_(s) * 0.012; an.z += s === 'l' ? -0.035 : 0.035;
    return { kind: 'aim', knee: arr(kn), ankle: arr(an), point: 28 };
  };
  const base = (o: Partial<Pose>): Pose => ({ px: c.px, pz: c.pz, hy: c.hyStand, pelvis: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], legs: { l: plantAt(fx.l, feetZ.l), r: plantAt(fx.r, feetZ.r) }, arms: { l: REST_DIR, r: REST_DIR }, ...o });
  // the dead hang: the shoulders under the grips, the arms nearly straight (shoulder to palm 0.585 m)
  const HANG_T = { pelvis: [0, 0, 0] as Euler, spine: [0, 0, 0] as Euler, chest: [0, 0, 0] as Euler, neck: [-4, 0, 0] as Euler, head: [-4, 0, 0] as Euler };
  const hangPose = (hy: number, pz: number): Pose => base({ hy, pz, ...HANG_T, legs: { l: tuck('l', HANG_T.pelvis), r: tuck('r', HANG_T.pelvis) }, arms: { l: gripArm('l', SW.hang), r: gripArm('r', SW.hang) } });
  let hyHang = 1.24, pzHang = barZ;
  for (let it = 0; it < 3; it++) {
    const g = solveFk(specOf(hangPose(hyHang, pzHang)), rest);
    const S = g.pos.l_shoulder, Pm = V(...palmT('l'));
    const dxz = Math.hypot(Pm.x - S.x, Pm.z - S.z);
    hyHang += Pm.y - Math.sqrt(Math.max(0, 0.585 ** 2 - dxz * dxz)) - S.y;
    pzHang += Pm.z - S.z;
  }
  // the top: the chin over the bar, the body behind it (the chest up, the head back a little); the most forward spot
  // whose trunk / neck / head clear the bar all the way up
  const TOP_T = { pelvis: [-4, 0, 0] as Euler, spine: [-5, 0, 0] as Euler, chest: [-8, 0, 0] as Euler, neck: [-10, 0, 0] as Euler, head: [-8, 0, 0] as Euler };
  const topPose = (hy: number, pz: number, u = 1): Pose => {
    const tr = { pelvis: lerpE(HANG_T.pelvis, TOP_T.pelvis, u), spine: lerpE(HANG_T.spine, TOP_T.spine, u), chest: lerpE(HANG_T.chest, TOP_T.chest, u), neck: lerpE(HANG_T.neck, TOP_T.neck, u), head: lerpE(HANG_T.head, TOP_T.head, u) };
    return base({ hy, pz, ...tr, legs: { l: tuck('l', tr.pelvis, 18 + 6 * u, 70 + 8 * u), r: tuck('r', tr.pelvis, 18 + 6 * u, 70 + 8 * u) }, arms: { l: gripArm('l', lerp(SW.hang, SW.top, u)), r: gripArm('r', lerp(SW.hang, SW.top, u)) } });
  };
  const chinGoal = Hb + rb + P.chin;
  const hyFor = (pz: number) => { let hy = hyHang + 0.5; for (let it = 0; it < 3; it++) { const g = solveFk(specOf(topPose(hy, pz)), rest); hy += chinGoal - chinOf(g).y; } return hy; };
  const pathGap = (hyT: number, pzT: number) => {
    let gmin = Infinity;
    for (const u of [0.35, 0.5, 0.65, 0.8, 0.9, 1]) {
      const g = solveFk(specOf(topPose(lerp(hyHang, hyT, ss(u)), lerp(pzHang, pzT, ss(u)), ss(u))), rest);
      gmin = Math.min(gmin, trunkBarGap(g, { y: Hb, z: barZ, r: rb }));
    }
    return gmin;
  };
  // (the palms reached: the solve's palm on its target, within 1 cm, or the spot moves back)
  const palmErr = (hy: number, pz: number) => { const g = solveFk(specOf(topPose(hy, pz)), rest); return Math.max(...(['l', 'r'] as const).map((s) => palmOf(g, s).distanceTo(V(...palmT(s))))); };
  let pzTop = pzHang - 0.04, hyTop = hyFor(pzTop), gTop = pathGap(hyTop, pzTop), eTop = palmErr(hyTop, pzTop);
  for (let k = 0; k < 30 && (gTop < 0.02 || eTop > 0.01); k++) { pzTop -= 0.01; hyTop = hyFor(pzTop); gTop = pathGap(hyTop, pzTop); eTop = palmErr(hyTop, pzTop); }
  // the jump: the standing reach, the dip, the push onto the toes, the flight to where the hands meet the bar
  const TOE = 25;
  const hyTO = c.hyStand + ankleUp(TOE) - 0.08;
  const hyGrip = hyHang + 0.015;
  const v0 = Math.sqrt(2 * G * Math.max(0.05, hyGrip - hyTO));
  const tf = (v0 / G) * 1000;
  const tReach = P.reach, tDip = tReach + P.dip, tTO = tDip + P.push, tG = tTO + tf, tSet = tG + P.settle;
  // the reps
  const reps: { u0: number; u1: number; d0: number; d1: number; b1: number }[] = [];
  let acc = tSet + 250;
  for (let i = 0; i < n; i++) {
    const up = rr(P.up) * kT, top = rr(P.top) * kT, down = rr(P.down) * kT, bot = rr(P.bottom) * kT;
    reps.push({ u0: acc, u1: acc + up, d0: acc + up + top, d1: acc + up + top + down, b1: acc + up + top + down + bot });
    acc += up + top + down + bot;
  }
  const tLegs0 = acc + 60, tLegs1 = tLegs0 + 420;
  const tR = tLegs1 + 80;
  const tFall = Math.sqrt((2 * Math.max(0.05, hyHang - hyTO)) / G) * 1000;
  const tL = tR + tFall;
  const vL = (G * tFall) / 1000;
  const landY = c.hyStand - P.land;
  const TLd = ((2.4 * (hyTO - landY)) / vL) * 1000;
  const tUp = tL + TLd, tStand = tUp + 750, tEnd = tStand + 300;
  const OVER: Arm = along(V((gx - 0.16) / 0.56, 1, 0.12), 6);
  /** The legs straight under the pelvis in the air: the feet at their stance spots, pitched `pt` deg about the toes. */
  const airLeg = (s: Side, hy: number, pt: number): LegPlant => plantAt(fx[s], feetZ[s], pt, Math.max(0, hy - c.hyStand + 0.08 - ankleUp(pt) + 0.01 * clamp01((hy - hyTO) / 0.05)));
  const headUp = (w: number) => ({ neck: [-18 * w, 0, 0] as Euler, head: [-14 * w, 0, 0] as Euler });
  const at = (t: number): Spec => {
    // standing: the arms up, the look up; the dip; the push onto the toes
    if (t < tTO) {
      const w = win(t, 0, tReach);
      // (the dip: a half cosine down to its bottom, at rest there; the push leaves from it)
      const dip = t < tReach ? 0 : t < tDip ? P.dipM * (1 - Math.cos((Math.PI * (t - tReach)) / P.dip)) / 2 : 0;
      let hy = c.hyStand - dip;
      let pt = 0;
      if (t >= tDip) {
        // the push: a Hermite from the dip's bottom (at rest) to the take-off height at the take-off speed
        const q = (t - tDip) / P.push, T1 = P.push / 1000;
        const h00 = 2 * q ** 3 - 3 * q ** 2 + 1, h01 = -2 * q ** 3 + 3 * q ** 2, h11 = q ** 3 - q ** 2;
        hy = h00 * (c.hyStand - P.dipM) + h01 * hyTO + h11 * T1 * v0;
        pt = TOE * ss(q / 0.85);
      }
      const p = base({ hy, ...headUp(w), legs: { l: plantAt(fx.l, feetZ.l, pt), r: plantAt(fx.r, feetZ.r, pt) } });
      p.pelvis = [6 * clamp01((c.hyStand - hy) / P.dipM), 0, 0];
      const a = mixArm(ARM_REST, UP_ARM, w);
      p.arms = { l: armDir(a), r: armDir(a) };
      return specOf(p);
    }
    // the flight up to the bar: the hands come onto the grips at its top
    if (t < tG) {
      const s = (t - tTO) / 1000;
      const hy = hyTO + v0 * s - 0.5 * G * s * s;
      const q = (t - tTO) / tf;
      const p = base({ hy, pz: lerp(c.pz, pzHang, ss(q)), ...headUp(1 - 0.5 * ss(q)), legs: { l: airLeg('l', hy, TOE), r: airLeg('r', hy, TOE) } });
      const hw = win(q, 0.35, 1);
      return specOf(p, undefined, { l: [armDir(UP_ARM), gripArm('l', SW.hang), hw], r: [armDir(UP_ARM), gripArm('r', SW.hang), hw] });
    }
    // on the bar
    if (t < tR) {
      let hy = hyHang, pz = pzHang, u = 0, tuckW = 1;
      if (t < tSet) {
        const q = (t - tG) / P.settle;
        hy = lerp(hyGrip, hyHang, ss(q));
      }
      // a small swing after the catch, dying away
      const sw = t < reps[0].u0 ? 0.025 * Math.sin((2 * Math.PI * (t - tG)) / 1250) * Math.exp(-(t - tG) / 650) : 0;
      pz += sw;
      for (const r of reps) {
        if (t >= r.u0 && t < r.u1) u = ss((t - r.u0) / (r.u1 - r.u0));
        else if (t >= r.u1 && t < r.d0) u = 1;
        else if (t >= r.d0 && t < r.d1) u = 1 - ss((t - r.d0) / (r.d1 - r.d0));
      }
      if (u > 0) { hy = lerp(hyHang, hyTop, u); pz = lerp(pzHang, pzTop, u); }
      const p = topPose(hy, pz, u);
      // the legs: from straight (the catch) into the crossed tuck, and straight again before the release
      tuckW = win(t, tG + 80, tG + 640) * (1 - win(t, tLegs0, tLegs1));
      const mix: Spec['mix'] = {};
      for (const s of ['l', 'r'] as const) mix[s] = [airLeg(s, hy, TOE), p.legs[s], tuckW];
      return specOf(p, mix);
    }
    // the drop: the hands off the bar, the fall, the landing on bent knees, up
    const p = base({});
    if (t < tL) {
      const s = (t - tR) / 1000;
      const hy = hyHang - 0.5 * G * s * s;
      const q = (t - tR) / tFall;
      p.hy = hy; p.pz = lerp(pzHang, c.pz, ss(q));
      p.legs = { l: airLeg('l', hy, lerp(TOE, 18, q)), r: airLeg('r', hy, lerp(TOE, 18, q)) };
      const aw = win(t, tR, tR + 140);
      return specOf(p, undefined, { l: [gripArm('l', SW.hang), armDir(OVER), aw], r: [gripArm('r', SW.hang), armDir(OVER), aw] });
    }
    let hy: number, pt = 0;
    if (t < tUp) {
      const q = (t - tL) / TLd, T1 = TLd / 1000;
      const h00 = 2 * q ** 3 - 3 * q ** 2 + 1, h10 = q ** 3 - 2 * q ** 2 + q, h01 = -2 * q ** 3 + 3 * q ** 2;
      hy = h00 * hyTO + h10 * T1 * -vL + h01 * landY;
      pt = 18 * (1 - ss(q / 0.35));
    } else hy = lerp(landY, c.hyStand, ss((t - tUp) / (tStand - tUp)));
    const bend = clamp01((c.hyStand - hy) / P.land);
    p.hy = hy; p.pz = c.pz;
    p.pelvis = [16 * bend, 0, 0]; p.spine = [5 * bend, 0, 0]; p.neck = [-6 * bend, 0, 0];
    p.legs = { l: plantAt(fx.l, feetZ.l, pt), r: plantAt(fx.r, feetZ.r, pt) };
    const down = along(V(0.2, -0.55, 0.8), 12);
    const aw = win(t, tL - 60, tL + 260), bw = win(t, tUp + 100, tStand + 150);
    const a = mixArm(mixArm(OVER, down, aw), ARM_REST, bw);
    p.arms = { l: armDir(a), r: armDir(a) };
    return specOf(p);
  };
  const props: FlwProp[] = [{ kind: 'pullup_bar', x: 0, z: r3(barZ), yaw: 0, h: Hb, w: PULLUP_BAR.w }];
  return {
    dur: tEnd, at, floor: [], hang: [round2([tTO, tL])], dyn: [round2([tReach, tTO + 40]), round2([tL - 30, tUp + 300])], drop: [round2([tR, tL])], air: [round2([tTO, tG]), round2([tR, tL])], props,
    ev: { cel: evOf({ grip: [round2([tG, tR])], reps: reps.map((r) => round2([r.u0, r.d1])), tops: reps.map((r) => round2([r.u1, r.d0])) }, { catch: [Math.round(tG)], release: [Math.round(tR)], land: [Math.round(tL)] },
      { grip: under ? 'under' : 'over', reps: n, bar: Hb, barZ: r3(barZ), gx, hyHang: r3(hyHang), hyTop: r3(hyTop), pzTop: r3(pzTop), pzHang: r3(pzHang), gapTop: r3(gTop), palmTop: r3(eTop) }) },
    endsUp: true,
  };
}

// ---------- the trampoline ----------
function trampolineProg(c: Ctx, spec: FlwSpec, R: () => number): FlwProg {
  const T = TRAMP;
  // (six rebounds, or seven when the words ask for more)
  const nb = (spec.n ?? 6) >= 7 ? 7 : 6;
  const scale = lerp(0.95, 1.04, R());
  const heights = T.heights[nb].map((h, i, a) => (i === a.length - 1 ? h : Math.min(0.86, h * scale)));
  const tuckAt = spec.variant === 'tuck' || R() < 0.5 ? nb - 2 : -1;
  const lead: Side = spec.side, trail = other(lead);
  const fx = { l: c.feet.l.x, r: c.feet.r.x };
  const z0 = (c.feet.l.z + c.feet.r.z) / 2, offZ = c.pz - z0;
  const dz = (s: Side) => c.feet[s].z - z0;
  const zc = T.zc;
  /** The bed's surface under a world point for a dip [cz (world, the dip's centre on the centre line), depth]; the floor off it. */
  const surf = (x: number, z: number, cz: number, D: number) => (Math.hypot(x, z - zc) > T.bed ? 0 : T.h - bedDepth(T.bed, [0, cz - zc, D], x, z - zc));
  /** The ground under a flat foot whose ankle spot is (x, z): the highest of its heel, ankle and toe points (as the judge reads it). */
  const footTop = (x: number, z: number, cz: number, D: number) => Math.max(surf(x, z, cz, D), surf(x, z + 0.15, cz, D), surf(x, z - 0.04, cz, D));
  // ---- the steps on and off ----
  interface Step { t0: number; t1: number; s: Side; z0: number; z1: number; up: boolean }
  const steps: Step[] = [];
  let t = 300;
  const zB = zc - 0.03, zOn = zc - 0.55, zOff = zc + 0.58, zDown = zc + T.frame + 0.32;
  const addStep = (s: Side, za: number, zb: number, dur: number, up: boolean) => { steps.push({ t0: t, t1: t + dur, s, z0: za, z1: zb, up }); t += dur; };
  addStep(lead, z0, zOn, T.stepUp, true);
  addStep(trail, z0, zOn, T.stepUp - 40, true);
  addStep(lead, zOn, zB, T.step, false);
  addStep(trail, zOn, zB, T.step - 20, false);
  const tOn = t;
  // ---- the bounces ----
  const om = T.omega, T1 = (Math.PI / (2 * om)) * 1000;
  const vOf = (h: number) => Math.sqrt(2 * G * h);
  const bedOf = (A: number, beta: number) => (A <= T.sag ? A : T.sag + beta * (A - T.sag));
  interface Contact { t0: number; tb: number; t1: number; A: number; beta: number; first?: boolean; check?: boolean }
  interface Flight { t0: number; t1: number; v: number; h: number; tuck: boolean }
  const contacts: Contact[] = [], flights: Flight[] = [];
  {
    // the first: from standing (sagged) down and up to the first take-off
    const t0 = tOn + 250, A0 = T.dip0, v1 = vOf(heights[0]);
    const tb = t0 + T.dipMs;
    let tt = tb + ((A0 * Math.PI) / (2 * v1)) * 1000;
    contacts.push({ t0, tb, t1: tt, A: A0, beta: T.beta, first: true });
    for (let i = 0; i < nb; i++) {
      const v = vOf(heights[i]), tfl = ((2 * v) / G) * 1000;
      flights.push({ t0: tt, t1: tt + tfl, v, h: heights[i], tuck: i === tuckAt });
      tt += tfl;
      const A = v / om, tb2 = tt + T1;
      if (i < nb - 1) { const t2 = tb2 + ((A * Math.PI) / (2 * vOf(heights[i + 1]))) * 1000; contacts.push({ t0: tt, tb: tb2, t1: t2, A, beta: T.beta }); tt = t2; }
      else { contacts.push({ t0: tt, tb: tb2, t1: tb2 + T.check, A, beta: 0.5, check: true }); tt = tb2 + T.check; }
    }
    t = tt;
  }
  const tB0 = contacts[0].t0, tB1 = t;
  t += 350;
  // ---- off: to the far edge, down onto the floor ----
  addStep(lead, zB, zOff, T.step, false);
  addStep(trail, zB, zOff, T.step - 20, false);
  addStep(lead, zOff, zDown, T.stepUp, true);
  addStep(trail, zOff, zDown, T.stepUp - 40, true);
  const tEnd = t + 450;
  const contactAt = (tt: number) => contacts.find((k) => tt >= k.t0 && tt < k.t1);
  const flightAt = (tt: number) => flights.find((f) => tt >= f.t0 && tt < f.t1);
  /** The depression A (m below standing on the flat bed: the bed's give plus the knees') inside a contact. */
  const depress = (k: Contact, tt: number): number => {
    if (k.first && tt < k.tb) return lerp(T.sag, k.A, (1 - Math.cos((Math.PI * (tt - k.t0)) / (k.tb - k.t0))) / 2);
    if (tt < k.tb) return k.A * Math.sin((Math.PI / 2) * ((tt - k.t0) / (k.tb - k.t0)));
    if (k.check) return lerp(k.A, T.sag, (1 - Math.cos((Math.PI * (tt - k.tb)) / (k.t1 - k.tb))) / 2);
    return k.A * Math.cos((Math.PI / 2) * ((tt - k.tb) / (k.t1 - k.tb)));
  };
  /** The bed's give at t (its depth at the dip's centre) and the depression; the rise in a flight. */
  const bounceAt = (tt: number): { A: number; D: number; rise: number; k?: Contact; f?: Flight } => {
    const k = contactAt(tt), f = flightAt(tt);
    if (k) {
      const A = depress(k, tt);
      const D = k.check && tt >= k.tb ? lerp(bedOf(k.A, k.beta), T.sag, (1 - Math.cos((Math.PI * (tt - k.tb)) / (k.t1 - k.tb))) / 2) : bedOf(A, k.beta);
      return { A, D, rise: 0, k };
    }
    if (f) { const s = (tt - f.t0) / 1000; return { A: 0, D: 0, rise: f.v * s - 0.5 * G * s * s, f }; }
    return { A: T.sag, D: T.sag, rise: 0 };
  };
  // the weight on the bed while stepping on / off: onto the bed foot from just before it lands until the floor foot
  // lifts, and off it the same way
  const wBed = (tt: number) => win(tt, steps[0].t1 - 160, steps[1].t0 + 20) * (1 - win(tt, steps[6].t1 - 160, steps[7].t0 + 20));
  /** The dip at t: [cz (world), depth]. */
  const dipOf = (tt: number): [number, number] => {
    if (tt >= tOn && tt < tB1 + 350) return [zB + 0.05, bounceAt(tt).D];
    const zl = stepFoot('l', tt), zr = stepFoot('r', tt);
    return [(zl.zNow + zr.zNow) / 2 + 0.05, T.sag * wBed(tt)];
  };
  // the steps' state at t: each foot's spot (and the step it is in)
  function stepFoot(s: Side, tt: number): { z: number; zNow: number; q: number; st?: Step } {
    let z = c.feet[s].z;
    for (const st of steps) {
      if (st.s !== s) continue;
      if (tt >= st.t1) { z = st.z1 + dz(s); continue; }
      if (tt > st.t0) return { z, zNow: lerp(st.z0, st.z1, ss((tt - st.t0) / (st.t1 - st.t0))) + dz(s), q: (tt - st.t0) / (st.t1 - st.t0), st };
      break;
    }
    return { z, zNow: z, q: 0 };
  }
  // the arm swing keys (left convention): down by the sides at landing, back at the bottom, up the front at take-off,
  // overhead at the top, out to the sides coming down (a circle each rebound)
  const DOWN = along(V(0.25, -0.96, 0.12), 8), BACK = along(V(0.18, -0.88, -0.42), 8), SIDE = along(V(0.96, 0.22, 0.12), 6);
  const frontUp = (e: number) => along(V(0.12, -Math.cos(e * DEG), Math.sin(e * DEG)), 8);
  const TUCK_ARM = arm([0.28, -0.25, 0.93], [0.02, -0.92, 0.38]);
  const armKeys: [number, Arm][] = [[contacts[0].t0, ARM_REST], [contacts[0].tb, BACK]];
  for (let i = 0; i < flights.length; i++) {
    const f = flights[i], k = contacts[i + 1];
    const e = 100 + 70 * clamp01(f.h / 0.8);
    const ta = (f.t0 + f.t1) / 2;
    armKeys.push([f.t0, frontUp(Math.min(120, e - 40))], [ta, f.tuck ? TUCK_ARM : frontUp(e)], [lerp(ta, f.t1, f.tuck ? 0.7 : 0.55), f.tuck ? frontUp(90) : SIDE], [f.t1, DOWN]);
    if (!k.check) armKeys.push([k.tb, BACK]);
    else armKeys.push([k.tb, along(V(0.22, -0.5, 0.84), 12)], [k.t1 + 250, ARM_REST]);
  }
  const armAt = (tt: number): Arm => {
    if (tt <= armKeys[0][0]) return ARM_REST;
    for (let i = 1; i < armKeys.length; i++) {
      if (tt > armKeys[i][0]) continue;
      const [ta, A] = armKeys[i - 1], [tb, B] = armKeys[i];
      const q = (tt - ta) / Math.max(1, tb - ta);
      return mixArm(A, B, 0.45 * q + 0.55 * ss(q));
    }
    return ARM_REST;
  };
  /** The highest the pelvis can be with these planted ankles (each hip within 0.80 m of its ankle). */
  const reach = (px: number, pz: number, ankles: { x: number; y: number; z: number }[]) => Math.min(...ankles.map((a) => a.y + Math.sqrt(Math.max(0, 0.815 ** 2 - (a.x - px - Math.sign(a.x) * 0.095) ** 2 - (a.z - pz) ** 2)) + 0.05));
  const at = (tt: number): Spec => {
    const p: Pose = { px: c.px, pz: c.pz, hy: c.hyStand, pelvis: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], legs: { l: plantAt(fx.l, c.feet.l.z), r: plantAt(fx.r, c.feet.r.z) }, arms: { l: REST_DIR, r: REST_DIR } };
    const [cz, D0] = dipOf(tt);
    if (tt >= tOn && tt < tB1 + 350) {
      const b = bounceAt(tt);
      const top = T.h - b.D;
      p.hy = top + c.hyStand - (b.A - b.D) + b.rise;
      p.pz = zB + offZ;
      const k = b.k, f = b.f;
      for (const s of ['l', 'r'] as const) {
        const z = zB + dz(s);
        if (f) {
          const q = (tt - f.t0) / (f.t1 - f.t0), pt = 16 * Math.sin(Math.PI * q);
          p.legs[s] = plantAt(fx[s], z, pt, Math.max(0, p.hy - c.hyStand + 0.08 - ankleUp(pt) + 0.03 * Math.sin(Math.PI * q)));
        } else p.legs[s] = plantAt(fx[s], z, 0, footTop(fx[s], z, cz, b.D));
      }
      // the trunk a little forward in the knees' give, the eyes on the bed at the landings
      const flex = k ? b.A - b.D : 0;
      p.pelvis = [6 * clamp01(flex / 0.12), 0, 0]; p.spine = [3 * clamp01(flex / 0.12), 0, 0];
      const look = f ? 10 * (1 - Math.sin(Math.PI * clamp01((tt - f.t0) / (f.t1 - f.t0)))) : 10;
      p.neck = [look * 0.6, 0, 0]; p.head = [look * 0.4, 0, 0];
      const a = armAt(tt);
      p.arms = { l: armDir(a), r: armDir(a) };
      // a tuck jump: the knees up to the chest, the hands to the shins, at the top of the flight
      if (f?.tuck) {
        const q = (tt - f.t0) / (f.t1 - f.t0);
        const w = win(q, 0.14, 0.38) * (1 - win(q, 0.6, 0.84));
        if (w > 1e-4) {
          const mix: Spec['mix'] = {};
          p.pelvis = [14 * w, 0, 0]; p.spine = [8 * w, 0, 0]; p.chest = [6 * w, 0, 0];
          for (const s of ['l', 'r'] as const) {
            const H = hipOff(p.pelvis, s), a2 = 105 * DEG;
            const kn = H.clone().add(V(k_(s) * 0.02, -0.42 * Math.cos(a2), 0.42 * Math.sin(a2)));
            const an = kn.clone().add(V(0, -0.4 * Math.cos(-15 * DEG), 0.4 * Math.sin(-15 * DEG)));
            mix[s] = [p.legs[s], { kind: 'aim', knee: arr(kn), ankle: arr(an), point: 35 }, w];
          }
          return specOf(p, mix);
        }
      }
      return specOf(p);
    }
    // stepping on / off: each foot planted on the ground under it, the swinging one up over the frame ring and down
    const F = { l: stepFoot('l', tt), r: stepFoot('r', tt) };
    const ank: { x: number; y: number; z: number }[] = [];
    for (const s of ['l', 'r'] as const) {
      const S = F[s];
      if (!S.st) { const y = footTop(fx[s], S.z, cz, D0); p.legs[s] = plantAt(fx[s], S.z, 0, y); ank.push({ x: fx[s], y: y + 0.08, z: S.z }); continue; }
      const st = S.st, q = S.q;
      const za = st.z0 + dz(s), zb = st.z1 + dz(s);
      const ya = footTop(fx[s], za, cz, D0), yb = footTop(fx[s], zb, cz, D0);
      const yTop = Math.max(ya, yb) + (st.up ? 0.12 : 0.06);
      // a step up: the foot up first, then over the ring, then down onto the bed; a step down: up, out over the ring, down
      const hz = !st.up ? ss(q) : yb > ya ? ss((q - 0.22) / 0.62) : ss(q / 0.72);
      const y = !st.up ? lerp(ya, yb, ss(q)) + 0.06 * Math.sin(Math.PI * q) : q < 0.4 ? lerp(ya, yTop, ss(q / 0.4)) : q < 0.72 ? yTop : lerp(yTop, yb, ss((q - 0.72) / 0.28));
      p.legs[s] = plantAt(fx[s], lerp(za, zb, hz), 0, y);
    }
    // the pelvis: between the feet, moving with the swing foot to between its landing and the stance foot; its height
    // over the ground under them, kept within reach of the planted ankles
    const sw = F.l.st ? 'l' : F.r.st ? 'r' : undefined;
    const g = (s: Side, z: number) => footTop(fx[s], z, cz, D0);
    let pz: number, hy: number;
    if (sw) {
      const st = F[sw].st!, o = other(sw), q = ss(F[sw].q);
      const zs = F[o].z, za = st.z0 + dz(sw), zb = st.z1 + dz(sw);
      pz = lerp((za + zs) / 2, (zb + zs) / 2, q) + offZ;
      hy = c.hyStand + lerp((g(sw, za) + g(o, zs)) / 2, (g(sw, zb) + g(o, zs)) / 2, q) * (st.up ? 1 : 1) + (st.up && g(sw, zb) > g(sw, za) ? 0.06 * q * q : 0) - 0.02 * Math.sin(Math.PI * F[sw].q);
    } else {
      pz = (F.l.z + F.r.z) / 2 + offZ;
      hy = c.hyStand + (g('l', F.l.z) + g('r', F.r.z)) / 2;
    }
    p.pz = pz;
    p.hy = Math.min(hy, reach(c.px, pz, ank) - 0.005);
    p.pelvis = [3, 0, 0];
    p.neck = [8, 0, 0];
    return specOf(p);
  };
  // the judge's windows: the steps and the bounce span move over their support (dyn), the flights are air
  const dyn: [number, number][] = steps.map((s) => round2([s.t0 - 40, s.t1 + 40]));
  dyn.push(round2([tB0 - 20, tB1 + 20]));
  const air = flights.map((f) => round2([f.t0, f.t1]));
  const rows: number[][] = [];
  for (let q = 0; q <= tEnd + 34; q += 1000 / 30) { const tt = Math.min(tEnd, q); const [cz, D] = dipOf(tt); rows.push([Math.round(tt), 0, r3(cz - zc), r3(D)]); }
  const props: FlwProp[] = [{ kind: 'trampoline', x: 0, z: zc, yaw: 0, h: T.h, w: T.frame, d: T.bed, dips: rows.filter((r, i, a) => i === 0 || r[0] !== a[i - 1][0]) }];
  return {
    dur: tEnd, at, floor: [], hang: [], dyn, drop: [], air, props,
    ev: { cel: evOf({ steps: steps.map((s) => round2([s.t0, s.t1])), flights: air, contacts: contacts.map((k) => round2([k.t0, k.t1])), ...(tuckAt >= 0 ? { tuck: [round2([flights[tuckAt].t0, flights[tuckAt].t1])] } : {}) },
      { landings: contacts.slice(1).map((k) => Math.round(k.t0)) },
      { rebounds: nb, heights: heights.map(r3).join(','), tuck: tuckAt >= 0 ? 1 : 0, maxDip: r3(Math.max(...contacts.map((k) => bedOf(k.A, k.beta)))), bed: T.h, zc }) },
    endsUp: true,
  };
}
