// Celebrations (docs/celebrate.md): a knee slide ("knee slide celebration", "do a knee slide", "slide on your knees",
// "celebrate a goal with a knee slide"), the limbo ("do the limbo", "limbo under a bar", "how low can you go") and the
// dab ("do the dab", "dab", "hit a dab", "dab dance move") are staged for the whole clip, solved per frame. They ride on
// floorwall.ts's run and routine (flwOf asks celebrateHits, flwRoutine hands the kinds to celebrateProg): each frame is
// a fall.ts body (acro.ts solveSpec: the pelvis position and orientation, the trunk and neck angles, each leg planted
// on a foot contact or aimed at knee / ankle points, each arm a chest-frame direction pose, the anatomy projection, the
// body's surface out of the floor).
//
// Why (audit 1224 batch 11, out/celebrate/before seeds 8101-8106): the knee slide stepped forward at 1.0-1.7 m/s into
// a kneel with the arms out and stayed down (no glide on the knees, never back up), and balance / feet_grounded failed
// 6/6 (foot_sliding 5/6);
// the limbo was a 16-18 deg lean back standing still (0 m travelled, no bar), balance failing 4/6 and dead beats 3/6;
// the dab was a single 2.3-3.9 s pose with the face 24-26 cm from either elbow's crook, smoothness failing 5/6 and
// foot_sliding 6/6.
//
//   - knee slide: a set, a run-up of four strides (accelerating to 3.0-3.4 m/s; each stance foot planted, the heel up
//     at the push-off, short flights), a jump forward onto both knees with the shins on the floor, a glide of 1.9-2.5 m
//     on the knees and shins decelerating to rest (constant friction), the trunk arching back, the head back roaring,
//     the arms spread wide or the fists pumped; at rest a roar with two pumps, then up: one foot forward into a
//     half-kneel, push up off it, the back foot steps up. A grass pitch is drawn under it.
//   - limbo: a limbo bar on two stands at 0.98-1.04 m ahead; small shuffling steps with the feet wide and turned out,
//     sinking into the limbo pose (onto the balls of the feet, the knees bent forward, the pelvis low and pushed forward
//     over the toes so the body's balance point stays over them, the trunk leaning back ~70 deg, the face up, the arms
//     out for balance), inching under the bar on sliding steps without touching it (every body part measured against
//     it), up again on the far side and a celebration (the fists up, two pumps, a bounce).
//   - dab: a groove (a knee bounce on the beat), then the dab hit on the beat 3-4 times, alternating sides: the straight
//     arm up and out to the side ~30 deg above level, the other arm bent across the face with the forearm parallel to
//     it, the face dropped into the crook of that elbow (the head's bow / turn / tilt and the bent arm's upper arm
//     searched at plan time so the face meets the crook), held, back to the groove; a knee dip on each hit.
// Judge windows (clip.floorwall, floorwall.ts ClipFlw): the knee slide's run-up and drop are dyn (a body moving over
// its support with fast feet: no balance check, acrobatic joint speeds; a foot on its toes stands), its flights air (no
// grounded-feet check), its knees-down span floor (from the jump to the knees leaving the floor: the knees and shins
// are the support and glide, so the grounded-feet and foot-slide checks do not apply there; balance counts them). The
// limbo's span on the balls of the feet is toe (a foot whose toes are on the floor stands, its toes are support:
// balance is still asked). The dab needs no window. Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler } from './types.js';
import { DEG, OFFSETS, eulerToQuat, fkFull, type FkResult, type JointPose } from './skeleton.js';
import { SURFACE, type ArmDir, type Body, type LegAim, type LegP, type LegPlant } from './fall.js';
import { solveSpec, type Ctx, type Spec } from './acro.js';
import type { CelEvents, FlwProg, FlwProp, FlwSpec } from './floorwall.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the beats' picks; env HUMANOID_KNEESLIDE=0 / HUMANOID_LIMBO=0 / HUMANOID_DAB=0). */
export const KNEESLIDE_STAGING = { on: env?.HUMANOID_KNEESLIDE !== '0' };
export const LIMBO_STAGING = { on: env?.HUMANOID_LIMBO !== '0' };
export const DAB_STAGING = { on: env?.HUMANOID_DAB !== '0' };

export type CelebrateKind = 'kneeslide' | 'limbo' | 'dab';
/** The props: a grass pitch under the knee slide, the limbo bar on its two stands. */
export type CelebrateProp = 'grass_pitch' | 'limbo_bar';

// ---------- words ----------
/** A knee slide: "knee slide", "knee-sliding", "slide on your knees", "slides across the grass on his knees". */
const KNEE_W = new RegExp([
  `\\bknee[- ]?slid(?:e|es|ing)\\b`,
  `\\bslid(?:e|es|ing)\\s+(?:\\w+\\s+){0,4}?on\\s+(?:(?:your|his|her|their|my|the|both|both\\s+of\\s+(?:your|his|her|their|my))\\s+)?knees\\b`,
  `\\bon\\s+(?:your|his|her|their|my|both)\\s+knees\\s+(?:and\\s+)?slid(?:e|es|ing)\\b`,
].join('|'));
/** Not a knee slide: motorcycle knee sliders, a slide into a base (baseball: feet or head first), someone watching one. */
const NOT_KNEE = /\bknee[- ]?sliders?\b|\bslid\w*\s+(?:in)?to\s+(?:home|first|second|third|base|the\s+(?:base|plate|bag))\b|\bwatch\w*\b|\b(?:on\s+)?(?:tv|television|replay|video)\b/;
/** The limbo: "do the limbo", "limbo under a bar", "limbo dance", "how low can you go". */
const LIMBO_W = /\blimbo(?:ing|ed|s)?\b|\bhow\s+low\s+can\s+(?:you|we|i|he|she|they|u)\s+go\b/;
/** Not the dance: in limbo (a state of uncertainty), a legal / emotional limbo, the video game. */
const NOT_LIMBO = /\b(?:in|into|of|from|out\s+of)\s+(?:a\s+|the\s+|this\s+|that\s+)?(?:(?:state|period|kind|sort)\s+of\s+)?(?:(?:legal|emotional|bureaucratic|political|spiritual|permanent|total|complete|endless|eternal|financial|relationship|career|some)\s+)?limbo\b|\blimbo\s+(?:state|period|status)\b|\b(?:legal|emotional|bureaucratic|political|spiritual|financial|career|relationship)\s+limbo\b|\bvideo\s*-?\s*games?\b|\blimbo\s+(?:the\s+)?game\b|\bpurgatory\b|\bstuck\b/;
/** The dab: "do the dab", "dab", "hit a dab", "dab dance move", "dab twice", "dab on them". */
const DAB_W = new RegExp([
  `\\b(?:do|does|doing|did|hit|hits|hitting|throw|throws|throwing|threw|bust|busts|busting|busted|strike|strikes|striking|pull|pulls|pulling)\\s+(?:out\\s+)?(?:a\\s+|the\\s+|an\\s+|some\\s+|one\\s+|two\\s+|three\\s+|another\\s+)?(?:(?:quick|big|epic|classic|double|little|huge|sick|perfect|celebratory)\\s+)?dabs?\\b`,
  `\\bdab(?:s|bing|bed)?\\s+(?:dance|dancing|move|moves|pose|emote|celebration|on\\s+(?:them|'?em|the\\s+haters|haters))\\b`,
  `^\\s*(?:the\\s+|a\\s+)?dab(?:s|bing)?\\s*[.!]*\\s*$`,
  `^\\s*dab(?:s|bing)?\\s+(?:to\\s+the\\s+(?:left|right)|twice|again|left|right|\\d|two|three|four|like|after|in\\s+celebration|on\\s+the\\s+beat|three\\s+times)\\b`,
  `\\b(?:celebrat\\w*|touchdown|goal|scor\\w*)\\b.*\\bdab(?:s|bing)?\\b`,
  `\\bdab(?:s|bing)?\\b.*\\b(?:danc\\w*|celebrat\\w*|touchdown)\\b`,
].join('|'));
/** Not the dance: dabbing something on / off / at something (paint, perfume, a tissue at the eyes, a wound), a dab of, a dab rig / pen (cannabis), a dab hand. */
const NOT_DAB = /\bdab(?:s|bing|bed)?\s+(?:of|at|away|off|onto|into|it|them\s+(?:dry|with|on)|some|a\s+(?:little|bit|touch)|your|his|her|their|my|the\s+(?:eyes?|face|forehead|nose|mouth|lips|wound|cut|brow|tears?|sweat|spill|stain|paint|glue|corners?|area|skin))\b|\bdab\w*\s+on\s+(?!(?:them|'?em|the\s+haters|haters)\b)|\bdab\s+(?:rigs?|pens?|carts?|wax|hits?|tools?)\b|\b(?:weed|wax|cannabis|marijuana|smok\w*|vap\w*|rigs?|concentrates?|bong)\b|\bdab\s+hand\b|\bdabbl\w*|\bpaint\w*|\bperfume\b|\bcologne\b|\btissues?\b|\bnapkins?\b|\bcloth\b|\btowel\w*\b|\bsponge\b|\bcotton\b|\bointment\b|\bcream\b|\blotion\b|\bconcealer\b|\bglue\b|\bwounds?\b|\btears?\b|\bsweat\w*\b/;
/** Moving / seated prompts: the router's (a knee slide's own run-up words aside). */
const NOT_MOVE = /\bwalk\w*|\brun(?:s|ning)?\b|\bjog\w*|\bsprint\w*|\bswim\w*|\bskat\w*|\bski(?:s|ing)?\b|\blie\s+down\b|\blying\b|\bseated\b|\bsitting\b/;

/** The celebrations the words name: [kind, index of the match], each its own switch. */
export function celebrateHits(s: string): [CelebrateKind, number][] {
  const hits: [CelebrateKind, number][] = [];
  if (KNEESLIDE_STAGING.on && !NOT_KNEE.test(s)) { const i = s.search(KNEE_W); if (i >= 0) hits.push(['kneeslide', i]); }
  if (LIMBO_STAGING.on && !NOT_LIMBO.test(s) && !NOT_MOVE.test(s)) { const i = s.search(LIMBO_W); if (i >= 0) hits.push(['limbo', i]); }
  if (DAB_STAGING.on && !NOT_DAB.test(s) && !NOT_MOVE.test(s)) { const i = s.search(DAB_W); if (i >= 0) hits.push(['dab', i]); }
  return hits;
}
/** The spec for a kind the words named: the side (the knee slide's first stride / the knee that comes up, the dab's first side) and the words' variant. */
export function celebrateSpec(kind: CelebrateKind, s: string): FlwSpec {
  const spec: FlwSpec = { kind, side: 'r' };
  if (kind === 'kneeslide') {
    if (/\bfists?\b|\bpump\w*/.test(s)) spec.variant = 'fists';
    else if (/\barms?\s+(?:wide|out|open|spread|up)\b|\b(?:spread|open|outstretched|wide)\s+(?:\w+\s+)?arms?\b/.test(s)) spec.variant = 'wide';
    if (/\bleft\s+(?:foot|leg|knee)\b/.test(s)) spec.side = 'l';
  } else if (kind === 'dab') {
    // the side the arms point to first ("dab to the left")
    const m = s.match(/\b(?:to\s+the\s+|to\s+your\s+|on\s+the\s+)?(left|right)\b/);
    if (m) { spec.side = m[1] === 'left' ? 'l' : 'r'; spec.variant = spec.side; }
    const n = /\btwice\b|\btwo\s+times\b|\b2\s+times\b/.test(s) ? 2 : /\bthree\s+times\b|\b3\s+times\b/.test(s) ? 3 : /\bfour\s+times\b|\b4\s+times\b/.test(s) ? 4 : 0;
    if (n) spec.variant = `${spec.variant ?? ''}${n}`;
  }
  return spec;
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, m/s, deg).
 *   kneeslide: the set 420 ms; four strides of 400 / 345 / 315 / 300 ms (contact 1.15 / 0.86 / 0.72 / 0.66 of the
 *     stride: a walk-in, then runs with flights of ~45-100 ms; a sprint's ground contact ~0.2 s), accelerating to
 *     3.0-3.4 m/s (a footballer's celebratory run is 4-7 m/s; slower here so the slide stays 2-3 m); the jump onto the
 *     knees 300 ms (a 0.35 m fall: ~0.27 s free fall); the glide 1.9-2.5 m at constant deceleration (v0^2 / 2d =
 *     1.8-3.0 m/s^2: a friction coefficient ~0.2-0.3, wet grass on cloth); the roar 0.9-1.1 s; up 600 + 800 + 520 ms.
 *   limbo: the bar 0.98-1.04 m high, 2.2 m wide; steps of 0.14-0.17 m every 420 ms (swing 70%: flat feet 3.5 cm up,
 *     on the balls of the feet a 1.2 cm slide), the feet 0.3 m apart and turned out 22 deg; the limbo pose the pelvis
 *     at 0.62 m, the heels 45 deg up, the trunk back 83 deg in the joints (pelvis 54, lumbar 15, thoracic 14: ~70 deg
 *     hips-to-neck), the neck and head 24 deg further (the face up); the top of the body ~0.87 m, the bar placed
 *     0.14 m ahead of the lowest pose's front so the sinking is done before it.
 *   dab: 96-108 BPM; 3-4 dabs (2-4 asked), each hit landing on a beat over 320 ms, held 0.85 beat, back over 340 ms;
 *     the straight arm 28-34 deg above level, the hit's knee dip 3 cm.
 */
export const KNEESLIDE = { set: 420, strides: [400, 345, 315, 300], contact: [1.15, 0.86, 0.72, 0.66], v0: [3.0, 3.4] as const, dist: [1.9, 2.5] as const, drop: 300, roar: [900, 1100] as const, up: [600, 800, 520] as const, end: 350 };
export const LIMBO = { bar: [0.98, 1.04] as const, w: 2.2, step: [0.14, 0.17] as const, stepMs: 420, lift: 0.035, slide: 0.012, width: 0.15, toe: 22, hips: 0.62, heel: 45, trunk: [54, 15, 14] as const, neck: [-10, -14] as const };
export const DAB = { bpm: [96, 108] as const, count: [3, 4] as const, elev: [28, 34] as const, hit: 320, hold: 0.85, back: 340, dip: 0.03 };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const HIPS_Y = OFFSETS.hips[1];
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
const lerpD = (a: Dir, b: Dir, u: number): Dir => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];

/** A left-convention arm (chest frame: +x out to its side, +y up the trunk, +z forward): the upper arm and forearm directions. */
interface Arm { u: Vector3; f: Vector3 }
const ARM_REST: Arm = { u: V(0.13, -1, -0.02).normalize(), f: V(0.1, -1, 0.14).normalize() };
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
const arm = (u: Dir, f: Dir): Arm => ({ u: V(...u).normalize(), f: V(...f).normalize() });

/** A frame's body (the fields a program sets), turned into fall.ts's Body. */
interface Pose {
  px: number; pz: number; hy: number;
  pelvis: Euler; spine: Euler; chest: Euler; neck: Euler; head: Euler;
  legs: { l: LegP; r: LegP };
  arms: { l: Arm; r: Arm };
}
const bodyOf = (p: Pose): Body => ({ px: p.px, pz: p.pz, hy: p.hy, yaw: 0, pelvis: [...p.pelvis], spine: [...p.spine], chest: [...p.chest], neck: [...p.neck], head: [...p.head], legs: { l: p.legs.l, r: p.legs.r }, arms: { l: armDir(p.arms.l), r: armDir(p.arms.r) }, ground: 'lift' });
const plantAt = (x: number, z: number, pitch = 0, lift = 0, yaw = 0): LegPlant => ({ kind: 'plant', x, z, pitch, yaw, ...(lift > 1e-5 ? { lift } : {}) });
const solveP = (p: Pose, rest: JointPose, ground: 'lift' | 'touch' = 'lift') => solveSpec({ B: bodyOf(p), ground }, rest);
const fkOf = (fr: { joints: JointPose; root: { x: number; y: number; z: number; yaw: number } }): FkResult => fkFull(fr.joints, fr.root);
/** A leg of a solved frame as an aim (its knee and ankle relative to the pelvis, the ankle's flexion). */
function aimOf(g: FkResult, j: JointPose, s: Side): LegAim {
  const P = g.pos.hips;
  const k = g.pos[`${s}_knee`].clone().sub(P), a = g.pos[`${s}_ankle`].clone().sub(P);
  return { kind: 'aim', knee: arr(k), ankle: arr(a), point: j[`${s}_ankle`][0] };
}
const lerpAim = (a: LegAim, b: LegAim, u: number, lift: { knee?: number; ankle?: number } = {}): LegAim => {
  const k = lerpD(a.knee, b.knee, u), an = lerpD(a.ankle, b.ankle, u);
  const arc = Math.sin(Math.PI * clamp01(u));
  k[1] += (lift.knee ?? 0) * arc; an[1] += (lift.ankle ?? 0) * arc;
  return { kind: 'aim', knee: k, ankle: an, point: lerp(a.point, b.point, u) };
};
/** The world surface spheres of a posed body (centre, radius): fall.ts's SURFACE. */
export function surfaceSpheres(g: FkResult): { c: Vector3; r: number; j: string }[] {
  return SURFACE.map(([j, o, r]) => ({ c: V(o[0], o[1], o[2]).applyQuaternion(g.rot[j]).add(g.pos[j]), r, j }));
}
/** The gap (m) between a posed body's surface and a bar along x at (y, z) of radius rb spanning |x| <= half (negative: through it). */
export function barGap(g: FkResult, bar: { x: number; y: number; z: number; r: number; half: number }): { gap: number; j: string } {
  let gap = Infinity, jj = '';
  for (const s of surfaceSpheres(g)) {
    if (Math.abs(s.c.x - bar.x) > bar.half + s.r) continue;
    const d = Math.hypot(s.c.y - bar.y, s.c.z - bar.z) - s.r - bar.r;
    if (d < gap) { gap = d; jj = s.j; }
  }
  return { gap, j: jj };
}
/** The judge's balance point of a posed body (judge/beats.ts COM_WEIGHTS over the joints). */
const COMW: Record<string, number> = { hips: 0.14, spine: 0.1, chest: 0.16, neck: 0.03, head: 0.08, l_shoulder: 0.03, l_elbow: 0.025, l_wrist: 0.015, r_shoulder: 0.03, r_elbow: 0.025, r_wrist: 0.015, l_hip: 0.1, l_knee: 0.05, l_ankle: 0.015, r_hip: 0.1, r_knee: 0.05, r_ankle: 0.015 };
export function comOf(g: FkResult): Vector3 {
  const c = V(0, 0, 0);
  let w = 0;
  for (const [j, k] of Object.entries(COMW)) { c.addScaledVector(g.pos[j as keyof FkResult['pos']], k); w += k; }
  return c.multiplyScalar(1 / w);
}

/** The program for a celebration kind. */
export function celebrateProg(c: Ctx, spec: FlwSpec, R: () => number): FlwProg {
  return spec.kind === 'kneeslide' ? kneeSlideProg(c, spec, R) : spec.kind === 'limbo' ? limboProg(c, R) : dabProg(c, spec, R);
}
const rrOf = (R: () => number) => (a: readonly [number, number]) => lerp(a[0], a[1], R());
const evOf = (win: CelEvents['win'], at: CelEvents['at'], val: CelEvents['val']): CelEvents => ({ win, at, val });

// ---------- the knee slide ----------
/** A foot's contact on the floor: [t0, t1] and its spot (x, z). */
interface Contact { t0: number; t1: number; x: number; z: number }
function kneeSlideProg(c: Ctx, spec: FlwSpec, R: () => number): FlwProg {
  const rr = rrOf(R);
  const K = KNEESLIDE;
  const rest = c.rest;
  const v0 = rr(K.v0), dist = rr(K.dist);
  const arms0 = spec.variant === 'fists' || spec.variant === 'wide' ? spec.variant : R() < 0.5 ? 'wide' : 'fists';
  const lead = spec.side, sec = other(lead);
  const tA = K.set;
  const N = K.strides.length;
  const T: number[] = [];
  { let acc = tA; for (const d of K.strides) { acc += d; T.push(acc); } }
  // the run's speed: from rest at tA up to v0 just before the last landing; the pelvis's z integrated (1 ms table)
  const tV = T[N - 1] - 40;
  const vAt = (t: number) => (t <= tA ? 0 : v0 * ss((t - tA) / (tV - tA)));
  const period = (k: number) => (k < N - 1 ? T[k + 1] - T[k] : K.strides[N - 1]);
  const O = T.map((t, k) => t + K.contact[k] * period(k));
  const tD = O[N - 1];
  const zTab: number[] = [c.pz];
  for (let t = 1; t <= Math.ceil(tD) + 2; t++) zTab.push(zTab[t - 1] + vAt(t - 0.5) / 1000);
  const zRun = (t: number) => { const i = Math.max(0, Math.min(zTab.length - 2, Math.floor(t))); return lerp(zTab[i], zTab[i + 1], clamp01(t - i)); };
  const ramp = (t: number) => vAt(t) / v0;
  // the landings: a foot lands ahead of the pelvis (more at speed), the feet close to the line
  const ahead = (t: number) => 0.1 + 0.065 * vAt(t);
  const stepSide = (k: number): Side => (k % 2 === 0 ? lead : sec);
  const lx = (s: Side) => k_(s) * 0.075;
  const contacts: Record<Side, Contact[]> = { l: [], r: [] };
  contacts[lead].push({ t0: -1, t1: tA + 40, x: c.feet[lead].x, z: c.feet[lead].z });
  contacts[sec].push({ t0: -1, t1: T[0] + 70, x: c.feet[sec].x, z: c.feet[sec].z });
  for (let k = 0; k < N; k++) contacts[stepSide(k)].push({ t0: T[k], t1: O[k], x: lx(stepSide(k)), z: zRun(T[k]) + ahead(T[k]) });
  // (a virtual next landing for the foot in the air at the jump: its swing's path, never reached)
  { const s = stepSide(N); const tn = T[N - 1] + K.strides[N - 1]; contacts[s].push({ t0: tn, t1: tn + 200, x: lx(s), z: zRun(tD) + v0 * (tn - tD) / 1000 + ahead(tD) }); }
  const flights: [number, number][] = [];
  for (let k = 0; k < N - 1; k++) if (O[k] < T[k + 1] - 1) flights.push([Math.round(O[k]), Math.round(T[k + 1])]);
  const footAt = (s: Side, t: number): LegPlant => {
    const cs = contacts[s];
    for (let i = 0; i < cs.length; i++) {
      const a = cs[i];
      if (t <= a.t1) {
        if (t >= a.t0) {
          // stance: flat, then the heel rises over the push-off's last half (the toe stays)
          const u = a.t0 < 0 ? clamp01((t - (a.t1 - 200)) / 200) : clamp01((t - a.t0) / (a.t1 - a.t0));
          const up = a.t0 < 0 ? 18 : 32;
          return plantAt(a.x, a.z, up * ss((u - 0.45) / 0.55));
        }
        // swing from the previous contact to this one
        const b = cs[i - 1];
        const u = clamp01((t - b.t1) / (a.t0 - b.t1));
        const v = vAt(t);
        const h = 0.05 + 0.06 * v;
        const w = ss(u);
        const pitch = lerp(b.t0 < 0 ? 18 : 32, -4, ss(u / 0.85)) + 10 * Math.sin(Math.PI * u) * Math.min(1, v / 2);
        return plantAt(lerp(b.x, a.x, w), lerp(b.z, a.z, w), pitch, h * Math.sin(Math.PI * u) ** 0.9);
      }
    }
    const z = cs[cs.length - 1];
    return plantAt(z.x, z.z);
  };
  const inContact = (s: Side, t: number) => contacts[s].some((a) => t >= a.t0 && t <= a.t1);
  // the pelvis height: a set crouch, lower as the run builds, a dip over each stance and a rise in each flight
  const hyRun = (t: number) => {
    let y = c.hyStand - 0.02 * win(t, 0, tA) - 0.035 * ramp(t);
    for (let k = 0; k < N; k++) if (t > T[k] && t < O[k]) y -= 0.022 * ramp(t) * Math.sin(Math.PI * (t - T[k]) / (O[k] - T[k]));
    for (const [a, b] of flights) if (t > a && t < b) y += 0.012 * Math.sin(Math.PI * (t - a) / (b - a));
    return y;
  };
  /** The run's arms: each swings against its own leg (forward as the other foot is forward), the elbow bent ~85 deg. */
  const pumpArm = (s: Side, t: number): Arm => {
    const fs = footAt(s, t), fo = footAt(other(s), t);
    const amp = (8 + 37 * ramp(t)) * DEG;
    const th = amp * Math.max(-1, Math.min(1, (fo.z - fs.z) / 0.85));
    const bend = (25 + 60 * Math.min(1, ramp(t) * 1.5)) * DEG;
    return { u: V(0.12, -Math.cos(th), Math.sin(th)).normalize(), f: V(0.06, -Math.cos(th + bend), Math.sin(th + bend)).normalize() };
  };
  const runPose = (t: number): Pose => {
    const rp = ramp(t);
    const fl = footAt('l', t), fr = footAt('r', t);
    // a little sway over the stance foot
    const sway = (inContact('l', t) ? 1 : 0) - (inContact('r', t) ? 1 : 0);
    const lean = 4 * win(t, 0, tA) + 7 * rp;
    const tw = 7 * rp * Math.max(-1, Math.min(1, (fl.z - fr.z) / 0.85));
    return {
      px: c.px + 0.012 * sway * (1 - rp * 0.5), pz: zRun(t), hy: hyRun(t),
      pelvis: [lean * 0.55, -tw * 0.3, 0], spine: [lean * 0.25, tw * 0.5, 0], chest: [lean * 0.2, tw * 0.5, 0], neck: [-lean * 0.5, -tw * 0.3, 0], head: [-lean * 0.3, -tw * 0.2, 0],
      legs: { l: fl, r: fr },
      arms: { l: mixArm(ARM_REST, pumpArm('l', t), win(t, 0, tA + 150)), r: mixArm(ARM_REST, pumpArm('r', t), win(t, 0, tA + 150)) },
    };
  };
  // ---- the knees: the glide's body (the knees under the hips, the shins back on the floor, the feet on their tops) ----
  const kneelAim = (s: Side, dx = 0, dz = 0): LegAim => ({ kind: 'aim', knee: [k_(s) * 0.11 + dx, -0.47, 0.05 + dz], ankle: [k_(s) * 0.13 + dx, -0.49, -0.35 + dz], point: 55 });
  // the arms' final shape: spread wide and up (palms open), or the fists pumped (the elbows out at the shoulders, the fists up)
  const WIDE: Arm = arm([0.74, 0.6, 0.02], [0.62, 0.76, 0.12]);
  const FISTS: Arm = arm([0.9, 0.12, 0.3], [0.22, 0.95, 0.18]);
  const FIST_PUMP: Arm = arm([0.84, -0.18, 0.42], [0.42, 0.55, 0.72]);
  const ARMS_END = arms0 === 'wide' ? WIDE : FISTS;
  const RISE: Arm = arm([0.6, -0.25, 0.5], [0.45, 0.3, 0.84]);
  const Td = K.drop;
  const tK = tD + Td;
  const Ts = (2 * dist) / v0;
  const tS = tK + Ts * 1000;
  const roar = rr(K.roar);
  const tR = tS + roar;
  const [u1, u2, u3] = [rr([K.up[0] - 40, K.up[0] + 40]), rr([K.up[1] - 50, K.up[1] + 50]), rr([K.up[2] - 40, K.up[2] + 40])];
  const tU1 = tR + u1, tU2 = tU1 + u2, tU3 = tU2 + u3, tEnd = tU3 + K.end;
  const zK = zRun(tD) + (v0 * Td) / 1000;
  const zS = zK + dist;
  // the arch: the pelvis tips back, the lumbar and thoracic spine extend, the head goes back (the roar)
  type Trunk = { pelvis: Euler; spine: Euler; chest: Euler; neck: Euler; head: Euler };
  const TR_LAND: Trunk = { pelvis: [-6, 0, 0], spine: [-6, 0, 0], chest: [-8, 0, 0], neck: [-14, 0, 0], head: [-10, 0, 0] };
  const TR_ARCH: Trunk = { pelvis: [-14, 0, 0], spine: [-12, 0, 0], chest: [-14, 0, 0], neck: [-26, 0, 0], head: [-21, 0, 0] };
  const TR_ROAR: Trunk = { pelvis: [-17, 0, 0], spine: [-13, 0, 0], chest: [-15, 0, 0], neck: [-30, 0, 0], head: [-24, 0, 0] };
  const TR_UP: Trunk = { pelvis: [6, 0, 0], spine: [3, 0, 0], chest: [2, 0, 0], neck: [-4, 0, 0], head: [-2, 0, 0] };
  const mixT = (A: Trunk, B: Trunk, u: number): Trunk => ({ pelvis: lerpE(A.pelvis, B.pelvis, u), spine: lerpE(A.spine, B.spine, u), chest: lerpE(A.chest, B.chest, u), neck: lerpE(A.neck, B.neck, u), head: lerpE(A.head, B.head, u) });
  const kneelPose = (z: number, tr: Trunk, arms: { l: Arm; r: Arm }): Pose => ({ px: c.px, pz: z, hy: c.hyStand, ...tr, legs: { l: kneelAim('l'), r: kneelAim('r') }, arms });
  // the jump's start: the run's legs as aims (so the pelvis flies free of the plants)
  const P_D = runPose(tD);
  const frD = solveP(P_D, rest);
  const gD = fkOf(frD);
  const aimD = { l: aimOf(gD, frD.joints, 'l'), r: aimOf(gD, frD.joints, 'r') };
  const yD = frD.root.y + HIPS_Y;
  const armsD = { l: P_D.arms.l, r: P_D.arms.r };
  const armsRise = { l: RISE, r: RISE };
  const trD: Trunk = { pelvis: P_D.pelvis, spine: P_D.spine, chest: P_D.chest, neck: P_D.neck, head: P_D.head };
  // the knees' height on the floor at the landing (the glide is solved with the lowest surface on the floor)
  const hyK = solveP(kneelPose(zK, TR_LAND, armsRise), rest, 'touch').root.y + HIPS_Y;
  const vy = (hyK - yD + 4.905 * (Td / 1000) ** 2) / (Td / 1000);
  const slideZ = (t: number) => { const tau = Math.min(Ts, Math.max(0, (t - tK) / 1000)); return zK + v0 * tau - (v0 / Ts) * tau * tau / 2; };
  const pumpAt = (t: number) => { const u = clamp01((t - tS) / roar); return Math.sin(Math.PI * 2 * Math.min(1, u * 1.15)) ** 2; };
  const armsAt = (t: number): { l: Arm; r: Arm } => {
    if (t < tK) { const u = ss((t - tD) / Td); return { l: mixArm(armsD.l, RISE, u), r: mixArm(armsD.r, RISE, u) }; }
    if (t < tS) { const u = ss((t - tK) / (Ts * 1000 * 0.55)); return { l: mixArm(RISE, ARMS_END, u), r: mixArm(RISE, ARMS_END, u) }; }
    if (t < tR) {
      const p = pumpAt(t);
      const A = arms0 === 'fists' ? mixArm(FISTS, FIST_PUMP, p * 0.8) : { u: turn(WIDE.u, V(0.8, 0.35, 0.1), p * 0.6), f: turn(WIDE.f, V(0.75, 0.6, 0.2), p * 0.6) };
      return { l: A, r: A };
    }
    const u = ss((t - tR) / (u1 + u2 * 0.5));
    return { l: mixArm(ARMS_END, ARM_REST, u), r: mixArm(ARMS_END, ARM_REST, u) };
  };
  // ---- up: the front foot forward into a half-kneel, up off it, the back foot steps up ----
  const front = spec.side, back = other(front);
  const trU1 = mixT(TR_ROAR, TR_UP, 1);
  const hyU = solveP(kneelPose(zS, trU1, { l: ARM_REST, r: ARM_REST }), rest, 'touch').root.y + HIPS_Y;
  const hyR = solveP(kneelPose(zS, TR_ROAR, armsAt(tR)), rest, 'touch').root.y + HIPS_Y;
  const F = { x: c.px + k_(front) * 0.12, z: zS + 0.4 };
  const frontPlant = plantAt(F.x, F.z);
  const P_F: Pose = { ...kneelPose(zS, trU1, { l: ARM_REST, r: ARM_REST }), hy: hyU };
  P_F.legs = { ...P_F.legs, [front]: frontPlant } as Pose['legs'];
  const frF = solveP(P_F, rest);
  const gF = fkOf(frF);
  const frontAim = aimOf(gF, frF.joints, front);
  // the back foot: where its ankle lies at the glide's end, the toes tucked under
  const frK = solveP({ ...kneelPose(zS, trU1, { l: ARM_REST, r: ARM_REST }), hy: hyU }, rest);
  const gK = fkOf(frK);
  const B0 = { x: gK.pos[`${back}_ankle`].x, z: gK.pos[`${back}_ankle`].z + 0.02 };
  const backTuck = plantAt(B0.x, B0.z, 52);
  const restOff = (s: Side) => c.restFoot[s];
  const feetEnd = { [front]: F, [back]: { x: c.px + c.restFoot[back].x - (c.restFoot[front].x - (F.x - c.px)) * 0, z: F.z } } as Record<Side, { x: number; z: number }>;
  feetEnd[back].x = F.x + (c.restFoot[back].x - c.restFoot[front].x);
  const pEnd = { x: (feetEnd.l.x + feetEnd.r.x) / 2 - (restOff('l').x + restOff('r').x) / 2, z: F.z - (restOff('l').z + restOff('r').z) / 2 };
  const at = (t: number): Spec => {
    if (t <= tD) return { B: bodyOf(runPose(t)), ground: 'lift' };
    if (t <= tK) {
      // the jump onto the knees: the pelvis flies on at the run's speed and falls onto the knees; the legs fold under
      const tau = (t - tD) / 1000, u = (t - tD) / Td;
      const w = ss(u);
      const tr = mixT(trD, TR_LAND, w);
      const p: Pose = { px: lerp(P_D.px, c.px, w), pz: zRun(tD) + v0 * tau, hy: yD + vy * tau - 4.905 * tau * tau, ...tr,
        legs: { l: lerpAim(aimD.l, kneelAim('l'), w, { ankle: 0.05 }), r: lerpAim(aimD.r, kneelAim('r'), w, { ankle: 0.05 }) }, arms: armsAt(t) };
      return { B: bodyOf(p), ground: 'lift' };
    }
    if (t <= tR) {
      // the glide and the roar: on the knees and shins (the lowest surface on the floor), the arch building
      const u = t <= tS ? ss((t - tK) / (Ts * 1000 * 0.7)) : 1;
      let tr = mixT(TR_LAND, TR_ARCH, u);
      if (t > tS) { const q = ss((t - tS) / 300); tr = mixT(TR_ARCH, TR_ROAR, q); const p = pumpAt(t); tr.neck = [tr.neck[0] + 5 * p, 0, 0]; }
      return { B: bodyOf(kneelPose(slideZ(t), tr, armsAt(t))), ground: 'touch' };
    }
    if (t <= tU1) {
      // the front foot comes forward (the knee up, the foot lifted clear and its toes up early), the trunk comes up
      const u = ss((t - tR) / u1);
      const tr = mixT(TR_ROAR, TR_UP, u);
      // (the weight over the back knee while the front foot is in the air)
      const p = kneelPose(zS - 0.03 * win(u, 0, 0.3), tr, armsAt(t));
      p.px = c.px + k_(back) * 0.1 * win(u, 0, 0.3);
      p.hy = lerp(hyR, hyU, u);
      const fa = lerpAim(kneelAim(front), frontAim, u, { knee: 0.1, ankle: 0.2 });
      fa.point = lerp(kneelAim(front).point, frontAim.point, ss(u / 0.55));
      // (the back knee and shin stay where they lie)
      p.legs = { [back]: kneelAim(back, c.px - p.px, zS - p.pz), [front]: fa } as Pose['legs'];
      return { B: bodyOf(p), ground: 'lift' };
    }
    if (t <= tU2) {
      // up off the front foot: the back toes tuck, the pelvis comes forward over the front foot and up
      const u = (t - tU1) / u2;
      const w = ss(u);
      const lean = 10 * Math.sin(Math.PI * clamp01(u * 1.1));
      const tr: Trunk = { pelvis: [TR_UP.pelvis[0] + lean * 0.6, 0, 0], spine: [TR_UP.spine[0] + lean * 0.3, 0, 0], chest: [TR_UP.chest[0] + lean * 0.2, 0, 0], neck: [TR_UP.neck[0] - lean * 0.4, 0, 0], head: TR_UP.head };
      const midZ = lerp(B0.z, F.z, 0.62);
      const px = lerp(c.px + k_(back) * 0.1, c.px + k_(front) * 0.04, w), pz = lerp(zS - 0.03, midZ, w);
      const ba = kneelAim(back, c.px - px, zS - pz);
      const p: Pose = { px, pz, hy: lerp(hyU, c.hyStand - 0.05, ss((u - 0.15) / 0.85)), ...tr, legs: { [front]: frontPlant, [back]: ba } as Pose['legs'], arms: armsAt(t) };
      const sp: Spec = { B: bodyOf(p), ground: 'lift', mix: { [back]: [ba, backTuck, win(u, 0, 0.3)] } };
      return sp;
    }
    // the back foot steps up beside the front one (a step: the weight moves over it), standing
    const u = clamp01((t - tU2) / u3);
    const midZ = lerp(B0.z, F.z, 0.62);
    const sw = clamp01((u - 0.12) / 0.66);
    const wb = ss(sw);
    const backFoot = plantAt(lerp(B0.x, feetEnd[back].x, wb), lerp(B0.z, feetEnd[back].z, wb), lerp(52, 0, ss(sw / 0.8)), 0.08 * Math.sin(Math.PI * sw));
    const w = ss(u);
    const p: Pose = { px: lerp(c.px + k_(front) * 0.04, pEnd.x, w), pz: lerp(midZ, pEnd.z, w), hy: lerp(c.hyStand - 0.05, c.hyStand, w), ...mixT(TR_UP, { pelvis: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0] }, w),
      legs: { [front]: frontPlant, [back]: backFoot } as Pose['legs'], arms: { l: ARM_REST, r: ARM_REST } };
    if (t > tU3) p.hy = c.hyStand;
    return { B: bodyOf(p), ground: 'lift' };
  };
  const zFar = zS + 0.6;
  const props: FlwProp[] = [{ kind: 'grass_pitch', x: 0, z: r3((c.pz - 1.5 + zFar + 1.5) / 2), yaw: 0, w: 5, d: r3(zFar - c.pz + 3) }];
  return {
    dur: tEnd, at,
    floor: [[Math.round(tD), Math.round(tU2)]], hang: [], dyn: [[Math.round(tA), Math.round(tK + 120)], [Math.round(tU2), Math.round(tU3)]], drop: [],
    air: [...flights, [Math.round(tD), Math.round(tK)]], props,
    ev: { cel: evOf({ run: [[Math.round(tA), Math.round(tD)]], jump: [[Math.round(tD), Math.round(tK)]], slide: [[Math.round(tK), Math.round(tS)]], roar: [[Math.round(tS), Math.round(tR)]], up: [[Math.round(tR), Math.round(tU3)]] },
      { land: T.map(Math.round) }, { arms: arms0, v0: r3(v0), dist: r3(dist), front }) },
    endsUp: true,
  };
}

// ---------- the limbo ----------
interface Step { s: Side; t0: number; t1: number; x: number; z: number; yaw: number; lift: number }
function limboProg(c: Ctx, R: () => number): FlwProg {
  const rr = rrOf(R);
  const L = LIMBO;
  const rest = c.rest;
  const H = rr(L.bar);
  const stepLen = rr(L.step);
  const first: Side = R() < 0.5 ? 'l' : 'r';
  // the arms out to the sides for balance (in the chest's frame: lying back, its -y is toward the hips, its -z down)
  const ARM_OUT: Arm = arm([0.88, -0.35, -0.3], [0.85, -0.2, -0.45]);
  const UP_V: Arm = arm([0.55, 0.82, 0.12], [0.42, 0.9, 0.12]);
  const UP_PUMP: Arm = arm([0.7, 0.45, 0.35], [0.35, 0.9, 0.25]);
  const half0 = Math.abs(c.feet.l.x - c.feet.r.x) / 2;
  const dip = c.hyStand - L.hips;
  const trunkAt = (d: number) => ({ pelvis: [-L.trunk[0] * d, 0, 0] as Euler, spine: [-L.trunk[1] * d, 0, 0] as Euler, chest: [-L.trunk[2] * d, 0, 0] as Euler, neck: [L.neck[0] * d, 0, 0] as Euler, head: [L.neck[1] * d, 0, 0] as Euler });
  /** The heels up (deg): onto the balls of the feet as the body sinks; rising, down flat by half height (before the
   *  back foot steps up beside the front one, the front foot's heel bears the weight). */
  const heel = (d: number, up = false) => (up ? L.heel * ss((d - 0.5) / 0.45) : L.heel * ss((d - 0.12) / 0.6));
  const width = (d: number) => lerp(half0, L.width, ss(d / 0.5));
  const toeOut = (d: number) => L.toe * ss(d / 0.5);
  const armsOf = (d: number): { l: Arm; r: Arm } => { const a = mixArm(ARM_REST, ARM_OUT, ss(d / 0.4)); return { l: a, r: a }; };
  type F = { x: number; z: number; yaw: number };
  const poseAt = (d: number, fl: F, fr: F, fwd: number, lift: Record<Side, number> = { l: 0, r: 0 }, up = false): Pose => ({
    px: (fl.x + fr.x) / 2, pz: (fl.z + fr.z) / 2 + fwd, hy: c.hyStand - dip * d, ...trunkAt(d),
    legs: { l: plantAt(fl.x, fl.z, heel(d, up), lift.l, fl.yaw), r: plantAt(fr.x, fr.z, heel(d, up), lift.r, fr.yaw) }, arms: armsOf(d),
  });
  const stance = (d: number): Record<Side, F> => ({ l: { x: width(d), z: 0, yaw: toeOut(d) }, r: { x: -width(d), z: 0, yaw: -toeOut(d) } });
  // the pelvis ahead of the feet so the balance point (the judge's COM) is over the support: the middle of the feet when
  // flat, just behind the toes on the balls of the feet; found at plan time per depth
  const TOE_Z = 0.15;
  // standing (d = 0) the pelvis where the rest pose has it over the feet: the clip starts and ends on the rest joints
  const restDx = c.px - (c.feet.l.x + c.feet.r.x) / 2, restDz = c.pz - (c.feet.l.z + c.feet.r.z) / 2;
  const tabOf = (up: boolean) => [0, 0.2, 0.4, 0.5, 0.6, 0.8, 1].map((d): [number, number] => {
    if (d === 0) return [0, restDz];
    const st = stance(d);
    const target = lerp(0.05, TOE_Z - 0.03, heel(d, up) / L.heel);
    let fwd = 0.02;
    for (let it = 0; it < 8; it++) fwd += 0.6 * (target - comOf(fkOf(solveP(poseAt(d, st.l, st.r, fwd, undefined, up), rest))).z);
    return [d, fwd];
  });
  const fwdTabs = { down: tabOf(false), up: tabOf(true) };
  const fwdAt = (d: number, up = false) => { const T = up ? fwdTabs.up : fwdTabs.down; for (let i = 1; i < T.length; i++) if (d <= T[i][0]) return lerp(T[i - 1][1], T[i][1], (d - T[i - 1][0]) / (T[i][0] - T[i - 1][0])); return T[T.length - 1][1]; };
  // the lowest pose's reach: its top, how far ahead / behind the pelvis its high parts are
  const st1 = stance(1);
  const gLow = fkOf(solveP(poseAt(1, st1.l, st1.r, fwdAt(1)), rest));
  const sph = surfaceSpheres(gLow);
  const topLow = Math.max(...sph.map((s) => s.c.y + s.r));
  const high = sph.filter((s) => s.c.y + s.r > H - 0.3);
  const P1z = gLow.pos.hips.z;
  const frontHigh = Math.max(...high.map((s) => s.c.z + s.r)) - P1z;
  const headBack = P1z - Math.min(...high.map((s) => s.c.z - s.r));
  // ---- the timeline: the look at the bar, the steps (each foot past the other: a shuffle, sliding on the toes) ----
  const t0 = 420, SM = L.stepMs, swing = 0.7;
  const tDown1 = t0 + 3 * SM;
  const depth0 = (t: number) => win(t, t0, tDown1);
  const steps: Step[] = [];
  const cur: Record<Side, F> = { l: { x: c.feet.l.x, z: c.feet.l.z, yaw: 0 }, r: { x: c.feet.r.x, z: c.feet.r.z, yaw: 0 } };
  const zFeet = () => (cur.l.z + cur.r.z) / 2;
  let s: Side = first, k = 0, zb = NaN;
  for (; k < 40; k++) {
    const ta = t0 + k * SM, tb = ta + SM * swing;
    const d = depth0(tb);
    const z = cur[other(s)].z + (k === 0 ? stepLen * 0.5 : stepLen);
    // (flat feet step clear of the floor; on the balls of the feet they slide)
    const lift = heel(depth0(ta)) > 4 ? L.slide : L.lift;
    steps.push({ s, t0: ta, t1: tb, x: k_(s) * width(d), z, yaw: k_(s) * toeOut(d), lift });
    cur[s] = { x: k_(s) * width(d), z, yaw: k_(s) * toeOut(d) };
    s = other(s);
    // the bar just ahead of the high parts once the body is fully down
    if (Number.isNaN(zb) && tb >= tDown1 - 1) zb = r3(zFeet() + fwdAt(1) + Math.max(0, frontHigh) + 0.14);
    // the head past the bar (its back beyond it, with room)
    if (!Number.isNaN(zb) && zFeet() + fwdAt(1) - headBack > zb + 0.16) break;
  }
  const tUp0 = steps[steps.length - 1].t1 + 60;
  const tUp1 = tUp0 + 1100;
  // up: two steps while rising (the heels coming down), the second to the rest width beside the first
  for (let q = 0; q < 2; q++) {
    const ta = tUp0 + 80 + q * 460, tb = ta + 340;
    const z = q === 0 ? cur[other(s)].z + stepLen : cur[other(s)].z;
    const x = q === 0 ? k_(s) * lerp(half0, L.width, 0.5) : c.feet[s].x;
    steps.push({ s, t0: ta, t1: tb, x, z, yaw: 0, lift: q === 0 ? L.slide : L.lift });
    cur[s] = { x, z, yaw: 0 };
    s = other(s);
  }
  { const ta = tUp0 + 80 + 2 * 460, tb = ta + 320; steps.push({ s, t0: ta, t1: tb, x: c.feet[s].x, z: cur[other(s)].z + c.feet[s].z - c.feet[other(s)].z, yaw: 0, lift: L.lift }); cur[s] = { x: c.feet[s].x, z: cur[other(s)].z + c.feet[s].z - c.feet[other(s)].z, yaw: 0 }; }
  const tCel0 = tUp0 + 80 + 2 * 460 + 320 + 40, tCel1 = tCel0 + 1500, tEnd = tCel1 + 750;
  const depth = (t: number) => (t < tUp0 ? depth0(t) : 1 - win(t, tUp0, tUp1));
  const by = { l: steps.filter((x) => x.s === 'l'), r: steps.filter((x) => x.s === 'r') };
  const footAt = (sd: Side, t: number): F & { lift: number; u: number } => {
    let p: F = { x: c.feet[sd].x, z: c.feet[sd].z, yaw: 0 };
    for (const st of by[sd]) {
      if (t >= st.t1) { p = { x: st.x, z: st.z, yaw: st.yaw }; continue; }
      if (t > st.t0) { const u = (t - st.t0) / (st.t1 - st.t0), w = ss(u); return { x: lerp(p.x, st.x, w), z: lerp(p.z, st.z, w), yaw: lerp(p.yaw, st.yaw, w), lift: st.lift * Math.sin(Math.PI * u), u }; }
      break;
    }
    return { ...p, lift: 0, u: -1 };
  };
  // the pelvis's centre between the feet, smoothed (a moving average of the feet's centre)
  const centreAt = (t: number) => { const a = footAt('l', t), b = footAt('r', t); return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }; };
  const smoothC = (t: number) => { let x = 0, z = 0, n = 0; for (let q = -6; q <= 6; q++) { const w = 1 - Math.abs(q) / 7; const p = centreAt(t + q * 30); x += p.x * w; z += p.z * w; n += w; } return { x: x / n, z: z / n }; };
  const at = (t: number): Spec => {
    const d = depth(t);
    const fl = footAt('l', t), fr = footAt('r', t);
    const cc = smoothC(t);
    const up = t >= tUp0;
    const p = poseAt(d, fl, fr, fwdAt(d, up), { l: fl.lift, r: fr.lift }, up);
    // the weight over the standing foot while the other steps (more when it steps clear of the floor)
    const swayOf = (f: { u: number; lift: number }, sd: Side) => (f.u >= 0 ? -k_(sd) * (f.lift > 0 && by[sd].find((x) => t > x.t0 && t < x.t1)?.lift === L.lift ? 0.075 : 0.03) * Math.sin(Math.PI * f.u) : 0);
    p.px = cc.x + restDx + swayOf(fl, 'l') + swayOf(fr, 'r');
    p.pz = cc.z + fwdAt(d, up);
    // the celebration: the fists up in a V, two pumps with a knee bounce, the head back; then down to rest
    if (t > tUp1 - 300) {
      const u = win(t, tUp1 - 300, tCel0 + 200), back = win(t, tCel1, tCel1 + 450);
      const x = clamp01((t - tCel0 - 200) / (tCel1 - tCel0 - 200));
      const pump = Math.sin(Math.PI * 2 * x) ** 2;
      const A = mixArm(mixArm(mixArm(p.arms.l, UP_V, u), UP_PUMP, pump * 0.6), ARM_REST, back);
      p.arms = { l: A, r: A };
      p.hy -= 0.025 * pump * (1 - back);
      p.neck = [p.neck[0] - 10 * u * (1 - back), 0, 0];
    }
    return { B: bodyOf(p), ground: 'lift' };
  };
  // the toes window: the heels off the floor
  let toe0 = -1, toe1 = -1;
  for (let t = 0; t <= tEnd; t += 10) { const h = heel(depth(t), t >= tUp0); if (h > 0.5 && toe0 < 0) toe0 = t; if (h > 0.5) toe1 = t; }
  const props: FlwProp[] = [{ kind: 'limbo_bar', x: 0, z: zb, yaw: 0, h: r3(H), w: L.w }];
  return {
    dur: tEnd, at, floor: [], hang: [], dyn: [], drop: [], toe: toe0 >= 0 ? [[Math.max(0, toe0 - 20), toe1 + 20]] : [], props,
    ev: { cel: evOf({ down: [[Math.round(t0), Math.round(tDown1)]], low: [[Math.round(tDown1), Math.round(tUp0)]], up: [[Math.round(tUp0), Math.round(tUp1)]], celebrate: [[Math.round(tCel0), Math.round(tCel1)]] },
      { steps: steps.map((x) => Math.round(x.t1)) }, { bar: r3(H), barZ: zb, top: r3(topLow), stepLen: r3(stepLen) }) },
    endsUp: true,
  };
}

// ---------- the dab ----------
function dabProg(c: Ctx, spec: FlwSpec, R: () => number): FlwProg {
  const rr = rrOf(R);
  const D = DAB;
  const rest = c.rest;
  const bpm = Math.round(rr(D.bpm) * 10) / 10;
  const B = 60000 / bpm;
  const nAsk = Number((spec.variant ?? '').replace(/\D/g, '')) || 0;
  const n = nAsk ? Math.max(2, Math.min(4, nAsk)) : R() < 0.5 ? D.count[0] : D.count[1];
  const firstNamed = /^[lr]/.test(spec.variant ?? '') ? (spec.variant![0] as Side) : undefined;
  const firstSide: Side = firstNamed ?? (R() < 0.5 ? 'l' : 'r');
  const elev = rr(D.elev);
  const NEUTRAL: Arm = arm([0.2, -0.95, 0.12], [0.12, -0.45, 0.88]);
  const stand0: Pose = { px: c.px, pz: c.pz, hy: c.hyStand, pelvis: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], legs: { l: plantAt(c.feet.l.x, c.feet.l.z), r: plantAt(c.feet.r.x, c.feet.r.z) }, arms: { l: ARM_REST, r: ARM_REST } };
  /** The dab toward side S: the S arm straight up and out, the other bent across the face; the trunk / head / bent upper arm found so the face meets the elbow's crook. */
  type DabPose = { trunk: { pelvis: Euler; spine: Euler; chest: Euler }; neck: Euler; head: Euler; arms: Record<Side, Arm>; gap: number };
  const plan = (S: Side): DabPose => {
    const O = other(S), kS = k_(S);
    const e = elev * DEG;
    const straight: Arm = { u: V(Math.cos(e), Math.sin(e), 0.24).normalize(), f: V(Math.cos(e + 3 * DEG), Math.sin(e + 3 * DEG), 0.2).normalize() };
    // the bent arm's forearm parallel to the straight arm (its left convention: toward S is -x)
    const fore = V(-Math.cos(e + 8 * DEG), Math.sin(e + 8 * DEG), 0.3).normalize();
    // the trunk: a little forward and turned toward S, tipped toward the bent elbow
    const trunk = { pelvis: [3, kS * 4, 0] as Euler, spine: [4, kS * 5, -kS * 3] as Euler, chest: [4, kS * 5, -kS * 3] as Euler };
    const build = (x: number[]): Pose => {
      const [ua, ub, hp, hy, hr] = x;
      const up = V(-ua, ub, 1).normalize();
      const arms = { [S]: straight, [O]: { u: up, f: fore } } as Record<Side, Arm>;
      return { ...stand0, hy: c.hyStand - D.dip, ...trunk, neck: [hp * 0.45, hy * 0.45, hr * 0.45], head: [hp * 0.55, hy * 0.55, hr * 0.55], arms };
    };
    const loss = (x: number[]): number => {
      const g = fkOf(solveP(build(x), rest));
      const E = g.pos[`${O}_elbow`], Sh = g.pos[`${O}_shoulder`], W = g.pos[`${O}_wrist`];
      const inn = Sh.clone().sub(E).normalize().add(W.clone().sub(E).normalize()).normalize();
      const crook = E.clone().addScaledVector(inn, 0.05);
      const face = V(0, 0.09, 0.108).applyQuaternion(g.rot.head).add(g.pos.head);
      const hc = V(0, 0.1, 0.005).applyQuaternion(g.rot.head).add(g.pos.head);
      let pen = 0;
      for (const [p, r] of [[E, 0.041], [E.clone().lerp(W, 0.5), 0.036], [Sh.clone().lerp(E, 0.5), 0.043], [W, 0.03]] as [Vector3, number][]) pen += Math.max(0, 0.1 + r - p.distanceTo(hc)) ** 2;
      return face.distanceTo(crook) ** 2 + 30 * pen + 1e-6 * (x[3] ** 2 + x[4] ** 2);
    };
    let x = [0.55, 0.55, 34, -kS * 12, kS * 6];
    let L0 = loss(x);
    const stepS = [0.12, 0.12, 6, 6, 6];
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < x.length; i++) {
        for (const sg of [1, -1]) {
          const y = [...x]; y[i] += sg * stepS[i];
          const Ly = loss(y);
          if (Ly < L0) { x = y; L0 = Ly; }
        }
      }
      for (let i = 0; i < stepS.length; i++) stepS[i] *= 0.6;
    }
    const P = build(x);
    return { trunk, neck: P.neck, head: P.head, arms: P.arms, gap: Math.sqrt(Math.max(0, L0)) };
  };
  const sides: Side[] = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? firstSide : other(firstSide)));
  const P = { l: plan('l'), r: plan('r') };
  // the timeline: two beats of groove, then a dab every two beats (the hit lands on the beat)
  const hits = sides.map((_, i) => 2 * B + i * 2 * B);
  const tLast = hits[n - 1] + D.hold * B + 260;
  const tEnd = tLast + D.back + 2 * B * 0.5 + 400;
  const amount = (t: number, i: number) => {
    const h = hits[i];
    const holdEnd = h + D.hold * B + (i === n - 1 ? 260 : 0);
    return win(t, h - D.hit, h) * (1 - win(t, holdEnd, holdEnd + D.back));
  };
  const bounce = (t: number) => { const ph = (t % B) / B; return t > B * 0.5 && t < tEnd - 500 ? Math.exp(-((ph - 0.08) ** 2) / 0.02) + Math.exp(-((ph - 1.08) ** 2) / 0.02) : 0; };
  const at = (t: number): Spec => {
    const p: Pose = { ...stand0, arms: { l: ARM_REST, r: ARM_REST } };
    const into = win(t, 0, 2 * B - D.hit), out = win(t, tEnd - 900, tEnd - 150);
    const neutral = (1 - out) * into;
    p.arms = { l: mixArm(ARM_REST, NEUTRAL, neutral), r: mixArm(ARM_REST, NEUTRAL, neutral) };
    p.hy = c.hyStand - 0.015 * neutral - 0.018 * bounce(t) * neutral;
    // a shoulder groove in the lead-in and between the dabs
    const gr = Math.sin((Math.PI * 2 * t) / (2 * B)) * neutral;
    p.chest = [0, 0, 3 * gr]; p.spine = [0, 0, 2 * gr]; p.neck = [0, 0, -2 * gr];
    for (let i = 0; i < n; i++) {
      const a = amount(t, i);
      if (a <= 1e-4) continue;
      const Q = P[sides[i]];
      p.arms = { l: mixArm(p.arms.l, Q.arms.l, a), r: mixArm(p.arms.r, Q.arms.r, a) };
      p.pelvis = lerpE(p.pelvis, Q.trunk.pelvis, a); p.spine = lerpE(p.spine, Q.trunk.spine, a); p.chest = lerpE(p.chest, Q.trunk.chest, a);
      p.neck = lerpE(p.neck, Q.neck, a); p.head = lerpE(p.head, Q.head, a);
      p.hy -= (D.dip - 0.015) * a;
    }
    return { B: bodyOf(p), ground: 'lift' };
  };
  return {
    dur: tEnd, at, floor: [], hang: [], dyn: [], drop: [], props: [],
    ev: { cel: evOf({ dabs: hits.map((h, i) => [Math.round(h - D.hit), Math.round(h + D.hold * B + (i === n - 1 ? 260 : 0))] as [number, number]) }, { hits: hits.map(Math.round) },
      { bpm, sides: sides.join(''), elev: r3(elev), gapL: r3(P.l.gap), gapR: r3(P.r.gap) }) },
    endsUp: true,
  };
}
