// Rides (docs/ride.md): "ride a bicycle" (and "ride a bike", "go cycling", "pedal a bike"), "paddle a kayak" (and
// "kayak", "go kayaking"), "paddle a canoe" (and "row a canoe", "canoe") and "ice skate" (and "go ice skating", "skate
// on the ice") are staged for the whole clip, solved per frame, with the vehicle drawn and travelling (props.ts
// RIDE_BIKE / RIDE_BOAT / RIDE_SKATE: a step-through bicycle on a road, a kayak or an open canoe on water with its
// paddle, a pair of skates on an ice rink).
//
// Why (audit 1224, out/audit-1224 batch 3; out/ride/before seeds 7301-7306): nothing carried the body. The router
// staged "ride a bicycle" as a stand with the arms out and a knee lifted now and then (no bike, no pedal circle, root
// travel 0.04 m), "paddle a kayak" as a stand (or a floor sit) waving the arms (no paddle, no alternating side stroke,
// no trunk twist) and "ice skate" as lunges and arm poses (no push and glide, 0.05-0.34 m of travel).
//
// The body is door.ts's standing body model (solveDoorFrame: fall.solveBody with the feet planted, lifted or on a moving
// support, the trunk leaning / rolling / turning, the hands on goals), as board.ts uses it, with the vehicle's path
// integrated from its speed and heading (board.ts BoardPath's way) and the body riding on it:
//   - bicycle: the rider stands at the bike's left with the bike tipped toward them, takes the grips, steps the right
//     leg over the low frame, sets the right foot on its pedal at the 2 o'clock spot, pushes off (the pedal goes down,
//     the bike rolls), sits back onto the saddle as the left foot finds its pedal, and pedals seated: the balls of the
//     feet on the pedals (the cranks turning with the rear wheel through the gear ratio: cadence ~75 rpm at ~3 m/s),
//     a little ankling, the knees rising and falling, the hands on the grips, the trunk leaning ~33 deg; a gentle turn
//     and back (the bars steer by the wheelbase over the radius, the bike and the rider lean by the centripetal
//     acceleration), on most seeds a spell standing on the pedals (the bike rocking under the rider), then the pedals
//     stop level, the brakes bring it to a stop, the rider slides forward off the saddle and puts the left foot down;
//   - kayak: seated low in the hull with the legs forward (the heels on the hull's floor, the knees up), a double
//     paddle in both hands; alternating strokes at ~52-58 a minute: the catch near the feet (the lower arm long, the
//     trunk wound ~34 deg toward it, the top hand at eye height), the pull back to the hip as the trunk unwinds and the
//     top hand pushes across, the exit, the paddle swung over to the other side; the hull surging with each pull and
//     yawing a little away from the stroke's side;
//   - canoe: seated on the canoe's seat with the feet on its floor, a single-bladed paddle (the top hand on its T
//     grip): J strokes on the right side (the catch ahead, the pull past the hip, the thumb turned down so the blade
//     pries out at the end, the blade feathered back low over the water);
//   - ice skate: on skates, a crouch with the trunk leaning ~28 deg, then alternating push-and-glide strides: a push out
//     to the side and back (the blade turned out ~40 deg, the leg extending at ~45 deg behind), a glide on the other
//     bent knee with the pelvis over it, the arms swinging side to side across the body, the free blade recovering
//     under the body; a two-foot glide and a hockey stop (both blades turned across, skidding, the knees deep).
// No mocap; ordinary values (cycling ~3 m/s at 70-90 rpm; a recreational kayak ~1.4 m/s at 50-60 strokes a minute; a
// skating stride ~1 push a second, ~2.5-3 m/s). Pure; browser-safe.
import { Matrix4, Quaternion, Euler as TEuler, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf, type Goal as HandGoal } from './ball.js';
import type { ArmDir, LegPlant } from './fall.js';
import { addHead, solveDoorFrame, type DFrame } from './door.js';
import { projectFeasible } from './anatomy/feasible.js';
import { ankleFrom } from './gait.js';
import { BOARD_PROPS, RIDE_BIKE, RIDE_BOAT, RIDE_SKATE, bikeDir, bikeGrip, bikeLocal, bikePedal, type BikePose } from './props.js';
import type { BoardEvents, BoardInput, BoardKey, BoardRoutine, BoardRun, BoardSpec } from './board.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks): env HUMANOID_BIKE=0 (bicycle), HUMANOID_KAYAK=0 (kayak and canoe), HUMANOID_SKATE=0 (ice skating). */
export const RIDE_STAGING = { bike: ENV.HUMANOID_BIKE !== '0', kayak: ENV.HUMANOID_KAYAK !== '0', skate: ENV.HUMANOID_SKATE !== '0' };

export type RideSport = 'bike' | 'kayak' | 'canoe' | 'iceskate';
export const RIDE_SPORTS: readonly string[] = ['bike', 'kayak', 'canoe', 'iceskate'];
export const isRide = (sport: string): sport is RideSport => RIDE_SPORTS.includes(sport);

// ---------- words ----------
/** Prompts about the vehicle rather than riding it, falls and mimes: left to the router (and fall.ts). */
const NOT_RIDE_CTX = /\b(?:lie|lies|lying|swim\w*|danc\w*|robot\w*|carr(?:y|ies|ying|ied)|lift(?:s|ed|ing)?|load\w*|buy\w*|sell\w*|paint\w*|fix\w*|repair\w*|clean\w*|wash\w*|polish\w*|inflat\w*|pump(?:s|ed|ing)? up|fall(?:s|ing|en)?|fell|crash\w*|tumbl\w*|slip(?:s|ped|ping)?|capsiz\w*|flip(?:s|ped|ping)? over|pretend\w*|mim(?:e|es|ed|ing)|imagin\w*|dream\w*|watch\w*|draw(?:s|ing)?|park(?:s|ed|ing)? (?:the|a|his|her|their|my|your) (?:bike|bicycle))\b/;
/** Look-alikes (removed before matching): a bicycle kick / crunch, an exercise / stationary / spin bike, a motorbike, a bike shop / lock / rack; cycling through options, a life / wash cycle; kayaking through life, the kayak website; skating on thin ice, skating by / over an issue, roller / inline skating, a skateboard, hockey. */
const NOT_RIDE: RegExp[] = [
  /\bbicycle (?:kick|crunch)\w*\b|\b(?:exercise|stationary|spin|spinning|indoor|gym|recumbent|peloton|motor|dirt|quad|e-|electric)[- ]?(?:bikes?|bicycles?|cycl\w*)\b|\bmotorcycl\w*|\bmotorbik\w*|\bunicycl\w*|\btricycl\w*|\bbike (?:shop|lock|rack|lane|helmet|pump|chain|shed|store|share)s?\b(?![^.;]{0,30}\b(?:ride|rides|riding|rode|pedal\w*|cycl\w*)\b)/,
  /\bcycl(?:e|es|ed|ing) (?:through|between|back|thru)\b(?! (?:the |a )?(?:park|streets?|city|town|woods|forest|countryside|village|neighbou?rhood)\b)|\b(?:life|wash|rinse|spin|sleep|news|business|duty|power|menstrual|water|carbon|boom|vicious|product|traffic)[- ]cycles?\b/,
  /\bkayak(?:s|ing|ed)? (?:through|thru) life\b|\bkayak\.com\b|\b(?:on|via|with) kayak(?:\.com)?\b(?! (?:on|down|across|along)\b)/,
  /\bthin ice\b|\bskat(?:e|es|ed|ing) (?:by|past|through|away|around (?:the |an? )?(?:issue|question|topic|problem|subject))\b|\bskat(?:e|es|ed|ing) over (?:the |an? )?(?:issue|question|topic|problem|details?|subject)\b|\b(?:roller|inline|in-line|quad)[- ]?skat\w*|\brollerblad\w*|\bskate ?(?:board|park)\w*|\bhockey\b(?! stop)|\bpucks?\b|\bslap ?shots?\b/,
];
const BIKE_W = /\b(?:ride|rides|riding|rode|ridden|pedal(?:s|ed|led|ing|ling)?|hop(?:s|ped|ping)? on|get(?:s|ting)? on|got on|mount(?:s|ed|ing)?|cruis(?:e|es|ed|ing)|on)\b(?:\s+\w+){0,3}?\s+(?:bicycles?|bikes?|bmx|push ?bikes?)\b|\bbik(?:ing|ed)\b|\bbike rides?\b|\b(?:go|goes|went|going|gone) (?:for a )?(?:cycling|bike ride|bicycle ride|biking)\b|\bcycling\b|\bcycl(?:e|es|ed) (?:to|down|along|around|up|home|across|through|on|by|in the)\b|^\W*(?:a |the )?(?:bicycle|bike)\W*$/;
const KAYAK_W = /\bkayak(?:s|ing|ed|er|ers)?\b/;
const CANOE_W = /\bcanoe(?:s|ing|d|ist|ists)?\b/;
const SKATE_W = /\bice[- ]?skat(?:e|es|ed|ing|er|ers)\b|\b(?:figure|speed)[- ]?skat(?:e|es|ed|ing|er|ers)\b|\bskat(?:e|es|ed|ing)\b(?:\s+\w+){0,2}?\s+(?:on|across|around|over|along|at|in) (?:the |a |an )?(?:frozen |icy )?(?:ice|rink|ice rink|skating rink|pond|lake|canal)\b|\b(?:skating|ice) rink\b/;

/** The ride a prompt names, or undefined (switched off sports are undefined too). */
export function rideOf(text: string): BoardSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim() || NOT_RIDE_CTX.test(s0)) return undefined;
  let s = s0;
  for (const re of NOT_RIDE) s = s.replace(new RegExp(re.source, 'g'), ' ');
  const hits: [RideSport, number][] = [];
  const at = (re: RegExp) => { const m = s.match(re); return m ? m.index ?? 0 : -1; };
  const cand: [RideSport, RegExp, boolean][] = [['bike', BIKE_W, RIDE_STAGING.bike], ['kayak', KAYAK_W, RIDE_STAGING.kayak], ['canoe', CANOE_W, RIDE_STAGING.kayak], ['iceskate', SKATE_W, RIDE_STAGING.skate]];
  for (const [k, re, on] of cand) { const i = at(re); if (i >= 0) hits.push([k, on ? i : Infinity]); }
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  // (the first named ride decides; a switched-off one leaves the prompt alone)
  if (!Number.isFinite(hits[0][1])) return undefined;
  const sport = hits[0][0];
  const stand = sport === 'bike' && /\bstand(?:s|ing)? (?:up )?on (?:the |his |her |their |my |your )?pedals\b|\bout of the saddle\b/.test(s0) ? { stand: true } : {};
  return { sport, goofy: false, ...stand } as BoardSpec;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }

/** The run: every beat of the clip (the prompt names the ride; it is the whole clip). A BoardRun with a ride's sport (compile.ts stages it through boardSegment). */
export function rideRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): BoardRun | undefined {
  if (!d.plan || !d.beats.length) return undefined;
  const spec = rideOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

// ---------- numbers ----------
/**
 * Bicycle (ms, m, m/s, deg): the bike's spot at the start (run frame: at the rider's right, its centre a little ahead)
 * and its tip toward the rider for the mount; the gear ratio (rear wheel turns per crank turn); the cruising speed; the
 * mount (the hands to the grips, the right leg over, the right foot onto its pedal at theta0 from the top), the push
 * off, the seat; the turns (heading change, ms); standing on the pedals (ms, the bike's rock); the coast with the
 * cranks easing to level, the braking decel, the foot down. Kayak / canoe: the stroke rate (strokes a minute), the
 * strokes, the surge, the yaw per stroke, the cruising speed. Skate: the strokes (ms, their count), the speeds, the
 * push's reach and the blade's turn out, the glide, the stop.
 */
export const RIDE = {
  bike: {
    x0: -0.22, z0: 0.1, tip: -11, G: 1.1, v: [2.8, 3.1] as const,
    hands: [150, 800] as const, over: [1000, 1750] as const, upright: [1350, 1950] as const, pedalUp: [2050, 2450] as const, theta0: 55,
    push: 2600, seat: [2750, 3450] as const, lfoot: [2900, 3450] as const,
    turn1: [1800, 2100] as const, amp1: [30, 40] as const, turn2: [1600, 1800] as const,
    stand: 1400, rock: 5, ease: 450, coast: 500, decel: 1.9, down: 650, hold: 800,
    lean: 33, standLean: 30,
  },
  kayak: { rate: [52, 58] as const, strokes: [9, 11] as const, v: [1.3, 1.55] as const, surge: 0.14, yaw: 1.8, roll: 2.2, start: 900 },
  canoe: { rate: [40, 46] as const, strokes: [8, 9] as const, v: [1.1, 1.3] as const, surge: 0.18, yaw: 2.4, roll: 1.6, start: 900 },
  skate: { ready: 700, T: [640, 700, 780, 850, 900, 940, 960] as const, n: [8, 10] as const, v: [2.3, 2.6] as const, out: 0.42, back: 0.3, turnOut: 42, push: 0.6, land: 1.25, glide: 1000, stop: 900, hold: 900 },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const G = 9.81;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const ramp = (t: number, a: number, b: number) => ss((t - a) / Math.max(1, b - a));
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const ortho = (v: Vector3, n: Vector3) => v.clone().addScaledVector(n, -v.dot(n)).normalize();
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const r1 = (x: number) => Math.round(x * 10) / 10 + 0;
const r4 = (x: number) => Math.round(x * 10000) / 10000 + 0;
const pick = (R: () => number, a: readonly [number, number]) => lerp(a[0], a[1], R());
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
void UPPER;
/** mulberry32 (door.ts): neighbouring seeds give unrelated draws. */
export function rng(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Keys [t, v] eased (smoothstep) between them, flat beyond (board.ts Track). */
export class Track {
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
/** Keys [t, v] linear between them (a speed). */
export class Lin {
  pts: [number, number][] = [];
  key(t: number, v: number): this { this.pts.push([t, v]); return this; }
  at(t: number): number {
    const p = this.pts;
    if (!p.length) return 0;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (t <= p[i][0]) { const [ta, va] = p[i - 1], [tb, vb] = p[i]; return va + ((vb - va) * (t - ta)) / Math.max(1e-6, tb - ta); }
    return p[p.length - 1][1];
  }
}
/** A vehicle's path integrated from its speed and heading (5 ms steps; board.ts BoardPath): its spot, heading, the distance travelled, speed, turn rate (deg/s). */
export class RidePath {
  private dt = 5;
  private xs: number[] = [];
  private zs: number[] = [];
  private ds: number[] = [];
  constructor(x0: number, z0: number, private yaw: (t: number) => number, private v: (t: number) => number, total: number) {
    let x = x0, z = z0, d = 0;
    for (let t = 0; t <= total + 400; t += this.dt) {
      this.xs.push(x); this.zs.push(z); this.ds.push(d);
      const tm = t + this.dt / 2, sp = v(tm), a = yaw(tm) * DEG;
      x += (sp * Math.sin(a) * this.dt) / 1000; z += (sp * Math.cos(a) * this.dt) / 1000; d += (sp * this.dt) / 1000;
    }
  }
  at(t: number): { x: number; z: number; yaw: number; d: number; v: number; turn: number } {
    const i = Math.max(0, Math.min(this.xs.length - 2, Math.floor(t / this.dt))), u = clamp01((t - i * this.dt) / this.dt);
    return { x: lerp(this.xs[i], this.xs[i + 1], u), z: lerp(this.zs[i], this.zs[i + 1], u), d: lerp(this.ds[i], this.ds[i + 1], u), yaw: this.yaw(t), v: this.v(t), turn: (this.yaw(t + 20) - this.yaw(t - 20)) / 0.04 };
  }
}
/** An arm direction pose (left-arm terms in the chest frame: +x out, +y up, +z forward; the right arm mirrored). */
export type AD = { u: [number, number, number]; f: [number, number, number] };
export const ad = (u: [number, number, number], f: [number, number, number]): AD => ({ u, f });
const norm3 = (v: readonly number[]): [number, number, number] => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
export const mixAD = (a: AD, b: AD, w: number): AD => ({ u: norm3([lerp(a.u[0], b.u[0], w), lerp(a.u[1], b.u[1], w), lerp(a.u[2], b.u[2], w)]), f: norm3([lerp(a.f[0], b.f[0], w), lerp(a.f[1], b.f[1], w), lerp(a.f[2], b.f[2], w)]) });
export const dirOf = (a: AD): ArmDir => ({ kind: 'dir', upper: norm3(a.u), fore: norm3(a.f) });
export const REST_AD = ad([0.13, -1, -0.02], [0.1, -1, 0.14]);
/** A periodic Catmull-Rom spline through keys [phase, value...] (phases in [0, period), sorted). */
export function periodic(keys: [number, ...number[]][], period: number): (ph: number) => number[] {
  const n = keys.length;
  return (ph0) => {
    const ph = ((ph0 % period) + period) % period;
    let i = n - 1;
    for (let k = 0; k < n; k++) if (keys[k][0] <= ph) i = k;
    const at = (k: number) => keys[((k % n) + n) % n];
    const tA = (k: number) => at(k)[0] + Math.floor(k / n) * period;
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const t1 = tA(i), t2 = tA(i + 1) <= t1 ? tA(i + 1) + period : tA(i + 1);
    const u = clamp01((ph - t1 + (ph < t1 ? period : 0)) / Math.max(1e-6, t2 - t1));
    const out: number[] = [];
    for (let c = 1; c < p1.length; c++) {
      const a = p0[c], b = p1[c], cc = p2[c], d = p3[c];
      out.push(0.5 * (2 * b + (-a + cc) * u + (2 * a - 5 * b + 4 * cc - d) * u * u + (-a + 3 * b - 3 * cc + d) * u * u * u));
    }
    return out;
  };
}

// ---------- the feet ----------
/** The ball of the foot in the ankle frame (the sole under the metatarsal heads: the spot on a pedal). */
const BALL = [0, -0.08, 0.12] as const;
/** A planted foot whose ball is at a world point (on a pedal, in the air), its heading and pitch (+ toes down). */
export function ballPlant(B: Vector3, yaw: number, pitch: number): LegPlant {
  const a = ankleFrom({ x: 0, z: 0, yaw }, pitch);
  const ball = a.pos.clone().add(V(BALL[0], BALL[1], BALL[2]).applyQuaternion(a.q));
  return { kind: 'plant', x: B.x - ball.x, z: B.z - ball.z, lift: Math.max(1e-4, B.y - ball.y), pitch, yaw };
}
/** A foot flat on the floor (or on a raised floor `lift`) with its ankle over (x, z). */
export const flatPlant = (x: number, z: number, yaw: number, lift = 0): LegPlant => ({ kind: 'plant', x, z, pitch: 0, yaw, lift });
/** The ball's world point of a flat foot whose ankle is over (x, z). */
export const flatBall = (x: number, z: number, yaw: number, y = 0) => V(x, y, z).add(yawV(yaw, V(0, 0, BALL[2])));
export const ballOf = (f: FkResult, s: 'l' | 'r') => V(BALL[0], BALL[1], BALL[2]).applyQuaternion(f.rot[`${s}_ankle`]).add(f.pos[`${s}_ankle`]);
/** A hand goal (ball.ts Goal: the palm point) for a fist around a bar at `grip` (world) along `axis`, the palm facing `palm`; the thumb toward `thumb`. */
export function fistGoal(s: 'l' | 'r', grip: Vector3, thumb: Vector3, palmHint: Vector3, sw: number): HandGoal {
  const t = thumb.clone().normalize();
  const n = ortho(palmHint, t);
  // (left: palm x fingers = thumb; right: the mirror)
  const f = s === 'l' ? new Vector3().crossVectors(t, n).normalize() : new Vector3().crossVectors(n, t).normalize();
  // the fist's centre is 2.8 cm out of the palm and 6.8 cm along the fingers from the wrist; the palm point 6 cm along
  const pt = grip.clone().addScaledVector(n, -0.028).addScaledVector(f, -0.008).addScaledVector(t, 0.005);
  return { pt, palm: n, fingers: f, sw };
}
/** The fist's centre of a solved hand (FK). */
export const fistOf = (f: FkResult, s: 'l' | 'r') => {
  const q = f.rot[`${s}_wrist`], k = s === 'l' ? 1 : -1;
  const n = V(-k, 0, 0).applyQuaternion(q), fi = V(0, -1, 0).applyQuaternion(q);
  return f.pos[`${s}_wrist`].clone().addScaledVector(n, 0.028).addScaledVector(fi, 0.068);
};

// ---------- the routine ----------
export interface HandSpec { goal?: HandGoal; w: number; dir: AD }
export interface RF { px: number; pz: number; hy: number; yaw: number; lean: number; roll: number; twist: number; legs: { l: LegPlant; r: LegPlant }; hands: { l: HandSpec; r: HandSpec }; look: Vector3; lookW: number; pitch: number; /** The head's turn / tilt on top of the look (deg; mount.ts: a shoulder check). */ headYaw?: number; headRoll?: number }
export interface RProg {
  total: number;
  kind: 'bike' | 'kayak' | 'canoe' | 'iceskate' | 'car' | 'horse' | 'lasso';
  seatKind: 'bicycle' | 'kayak' | 'canoe' | 'iceskates' | 'car' | 'horse' | 'roping';
  frame: (t: number) => RF;
  /** The paths' rows at t (given the solved pose's FK: the skates follow the feet). */
  rows: (t: number, f: FkResult) => number[][];
  /** The support gap at t (m): the ball to its pedal top, the heels to the hull's floor, the skate's blade to the ice; NaN where no foot is on it. */
  gap: (t: number, f: FkResult) => number;
  /** The hands' miss at t (m): the fists to their grips on the bars / the shaft; NaN where no hand holds. */
  miss: (t: number, f: FkResult) => number;
  events: BoardEvents;
  /** The solved frame's joints changed in place before its FK (mount.ts: the lasso arm's overhead circle, cycles.ts). */
  post?: (t: number, j: JointPose, root: { x: number; y: number; z: number; yaw: number }) => void;
}
export interface RideRoutine extends BoardRoutine { miss: number[] }

export function rideRoutine(inp: BoardInput): RideRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const sport = spec.sport as RideSport;
  const R = rng((inp.seed ?? 0) * 7919 + 9277 + (sport === 'bike' ? 11 : sport === 'iceskate' ? 23 : 37));
  const C = ctxOf(rest);
  const prog = sport === 'bike' ? bikeProg(C, R, spec) : sport === 'iceskate' ? skateProg(C, R) : boatProg(sport, C, R);
  return rideFrames(inp, C, prog);
}

/** The frame loop of a ride program (mount.ts's car / horse / lasso too): each 30 fps frame solved on door.ts's standing model, the arms' one-frame spikes despiked, the seat's paths from the program's rows. */
export function rideFrames(inp: BoardInput, C: Ctx, prog: RProg): RideRoutine {
  const { run } = inp;
  const total = Math.round(prog.total);
  const keys: BoardKey[] = [];
  const gaps: number[] = [];
  const miss: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const times = new Set<number>();
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 0; i <= nF; i++) times.add(Math.round(Math.min(total, i * FRAME_MS)));
  const ts = [...times].sort((a, b) => a - b);
  const prevWrist: { l?: Euler; r?: Euler } = {};
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const rows: number[][][] = [];
  for (const [i, tt] of ts.entries()) {
    const F = prog.frame(tt);
    const df = (goals: boolean): DFrame => ({ px: F.px, pz: F.pz, hy: F.hy, yaw: F.yaw, lean: F.lean, roll: F.roll, twist: F.twist, legs: F.legs, arms: { l: goals && F.hands.l.goal && F.hands.l.w > 0.001 ? F.hands.l.goal : dirOf(F.hands.l.dir), r: goals && F.hands.r.goal && F.hands.r.w > 0.001 ? F.hands.r.goal : dirOf(F.hands.r.dir) }, look: { pt: F.look, w: F.lookW } });
    const sv = solveDoorFrame(C, df(true), prevWrist);
    const j = { ...sv.joints } as JointPose;
    const part = (['l', 'r'] as const).filter((s) => F.hands[s].goal && F.hands[s].w > 0.001 && F.hands[s].w < 0.999);
    if (part.length) {
      const sd = solveDoorFrame(C, df(false), {});
      for (const s of part) for (const n of ARM_J[s]) j[n] = slerpE(sd.joints[n], j[n], ss(F.hands[s].w));
    }
    for (const s of ['l', 'r'] as const) if (F.hands[s].goal && F.hands[s].w > 0.001) prevWrist[s] = j[`${s}_wrist`]; else delete prevWrist[s];
    addHead(j, F.headYaw || F.headRoll ? { pitch: F.pitch, yaw: F.headYaw ?? 0, roll: F.headRoll ?? 0 } : { pitch: F.pitch });
    const root = sv.root;
    prog.post?.(tt, j, root);
    keys.push({ tMs: tt, joints: j, root: { ...root }, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    const fk = fkFull(j, root);
    rows.push(prog.rows(tt, fk));
    gaps.push(prog.gap(tt, fk));
    miss.push(prog.miss(tt, fk));
  }
  // a one-frame spike of an arm's solution (a branch flip and back) is replaced by its neighbours' blend (fencebowl.ts)
  for (const sd of ['l', 'r'] as const) for (let pass = 0; pass < 3; pass++) {
    const pos = keys.map((key) => { const g = fkFull(key.joints, key.root); return { e: g.pos[`${sd}_elbow`].clone(), w: g.pos[`${sd}_wrist`].clone() }; });
    let nFix = 0;
    for (let i = 1; i + 1 < keys.length; i++) {
      const spike = (k: 'e' | 'w') => { const m = pos[i - 1][k].clone().add(pos[i + 1][k]).multiplyScalar(0.5); const dev = pos[i][k].distanceTo(m); return dev > 0.04 && dev > 0.5 * pos[i - 1][k].distanceTo(pos[i + 1][k]); };
      if (!spike('e') && !spike('w')) continue;
      const jj = { ...keys[i].joints } as JointPose;
      for (const nm of ARM_J[sd]) jj[nm] = slerpE(keys[i - 1].joints[nm], keys[i + 1].joints[nm], 0.5);
      const pj = projectFeasible({ ...jj });
      for (const nm of ARM_J[sd]) jj[nm] = pj[nm];
      keys[i] = { ...keys[i], joints: jj };
      const g = fkFull(jj, keys[i].root);
      pos[i] = { e: g.pos[`${sd}_elbow`].clone(), w: g.pos[`${sd}_wrist`].clone() };
      rows[i] = prog.rows(keys[i].tMs, g); gaps[i] = prog.gap(keys[i].tMs, g); miss[i] = prog.miss(keys[i].tMs, g);
      nFix++;
    }
    if (!nFix) break;
  }
  // ---------- the seat ----------
  const nP = rows[0].length;
  const paths = Array.from({ length: nP }, (_, k) => rows.map((r) => r[k]));
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of paths) for (const r of p) { x0 = Math.min(x0, r[1]); z0 = Math.min(z0, r[2]); x1 = Math.max(x1, r[1]); z1 = Math.max(z1, r[2]); }
  // (the scenery: wide along the travel so the following camera never sees its end)
  const alongX = x1 - x0 >= z1 - z0;
  const mt = 12, ml = 2.5;
  const area: [number, number, number, number] = alongX ? [r3(x0 - mt), r3(z0 - ml), r3(x1 + mt), r3(z1 + ml)] : [r3(x0 - ml), r3(z0 - mt), r3(x1 + ml), r3(z1 + mt)];
  return { keys, durationMs: total, beatMs, seat: { kind: prog.seatKind as unknown as BoardRoutine['seat']['kind'], board: prog.kind, paths, area }, held: [], events: prog.events, gap: gaps, miss };
}

/**
 * The paths of a ride's seat in the clip's frame (compile.ts boardSegment): each row's spot and heading moved by the
 * clip's base (`at`), its other columns kept; a boat's paddle (columns 7-13: its middle and turn) moved likewise.
 */
export function rideWorldPaths(kind: string, paths: readonly (readonly number[])[][], at: (o: { x: number; z: number; yaw: number }) => { x: number; z: number; yaw: number }, sh: (t: number) => number): number[][][] {
  const o = at({ x: 0, z: 0, yaw: 0 });
  const q = new Quaternion().setFromAxisAngle(V(0, 1, 0), o.yaw * DEG);
  return paths.map((rows) => rows.map((r) => {
    const w = at({ x: r[1], z: r[2], yaw: r[3] });
    const out = [sh(r[0]), r3(w.x), r3(w.z), r1(w.yaw), ...r.slice(4)];
    if ((kind === 'kayak' || kind === 'canoe') && r.length >= 14) {
      const c = at({ x: r[7], z: r[9], yaw: 0 });
      const pq = q.clone().multiply(new Quaternion(r[10], r[11], r[12], r[13]));
      out[7] = r3(c.x); out[9] = r3(c.z); out[10] = r4(pq.x); out[11] = r4(pq.y); out[12] = r4(pq.z); out[13] = r4(pq.w);
    }
    return out;
  }));
}

export type Ctx = ReturnType<typeof ctxOf>;

// ---------- bicycle ----------
function bikeProg(C: Ctx, R: () => number, spec: BoardSpec): RProg {
  const P = RIDE.bike, B = RIDE_BIKE;
  const vC = pick(R, P.v);
  const stand = (spec as { stand?: boolean }).stand ?? R() < 0.6;
  const ev: BoardEvents = { pushes: [], air: [], turns: [], plants: [], dyn: [] };
  const rWheel = B.r;
  // ---- the speed and the heading up to the coast ----
  const tCruise = P.push + 3000;
  const speed = new Lin().key(0, 0).key(P.push, 0).key(P.push + 800, 1.3).key(P.push + 1800, 2.3).key(tCruise, vC);
  const yawT = new Track(0);
  const t1a = tCruise - 800, t1b = t1a + pick(R, P.turn1);
  const amp = pick(R, P.amp1) * (R() < 0.5 ? 1 : -1);
  yawT.to(t1a, t1b, amp);
  const t2a = t1b + 200, t2b = t2a + pick(R, P.turn2);
  yawT.to(t2a, t2b, amp * 0.15);
  ev.turns.push({ t0: Math.round(t1a), t1: Math.round(t1b), dir: (amp > 0 ? 1 : -1) as 1 | -1 }, { t0: Math.round(t2a), t1: Math.round(t2b), dir: (amp > 0 ? -1 : 1) as 1 | -1 });
  let tPlan = t2b + 300;
  const standW: [number, number] | undefined = stand ? [tPlan, tPlan + P.stand] : undefined;
  if (standW) tPlan = standW[1] + 250;
  // the crank turns with the rear wheel (crank deg = theta0 + wheel deg / G) from the push off; at the coast it eases
  // to a stop with the right pedal forward and level (the left back: the foot that comes down)
  const yaw = (t: number) => yawT.at(t);
  const prov = new RidePath(P.x0, P.z0, yaw, (t) => speed.at(t), tPlan + 4000);
  const thetaP = (t: number) => P.theta0 + (t <= P.push ? 0 : ((prov.at(t).d - prov.at(P.push).d) / rWheel / P.G) / DEG);
  const omega = (t: number) => (speed.at(t) / rWheel / P.G / DEG) / 1000; // deg / ms
  let tc = tPlan;
  {
    const f = (t: number) => thetaP(t) + (omega(t) * P.ease) / 2;
    const target = 90 + 360 * Math.ceil((f(tPlan) - 90) / 360);
    while (f(tc) < target && tc < tPlan + 3000) tc += 2;
  }
  const thC = thetaP(tc), omC = omega(tc), thEnd = thC + (omC * P.ease) / 2;
  const theta = (t: number) => (t <= tc ? thetaP(t) : t <= tc + P.ease ? thC + omC * (t - tc) - (omC * (t - tc) ** 2) / (2 * P.ease) : thEnd);
  const tBrake = tc + P.coast;
  const tStop = tBrake + (vC / P.decel) * 1000;
  speed.key(tc, vC).key(tBrake, vC * 0.96).key(tStop, 0).key(tStop + 5000, 0);
  const total = tStop + P.hold;
  const path = new RidePath(P.x0, P.z0, yaw, (t) => speed.at(t), total);
  ev.pushes.push([P.push, P.push + 800]);
  ev.dyn.push([P.over[0] - 150, Math.round(tStop + 450)]);
  // ---- the bike's lean and steer ----
  const tipT = new Track(P.tip).to(P.upright[0], P.upright[1], 0);
  const stopTip = new Track(0).to(tStop - 250, tStop + 350, -6);
  const poseAt = (t: number): BikePose => {
    const p = path.at(t);
    const w = (p.turn * DEG);
    const lean = p.v > 0.3 ? -Math.atan2(p.v * w, G) / DEG : 0;
    const rock = standW ? -P.rock * Math.sin(theta(t) * DEG) * bump(t, standW[0] - 100, standW[1] + 100) ** 0.5 : 0;
    const steer = p.v > 0.2 ? (Math.atan2(2 * B.axle * w, Math.max(0.5, p.v)) / DEG) * ramp(p.v, 0.2, 0.8) : 0;
    return { x: p.x, z: p.z, yaw: p.yaw, roll: tipT.at(t) + lean + rock + stopTip.at(t), crank: theta(t), steer, wheel: (p.d / rWheel) / DEG };
  };
  // ---- the feet ----
  const SEAT_HY = B.saddle[0] + 0.125;
  const pedalTop = (bp: BikePose, s: 'l' | 'r') => bikePedal(bp, s).add(bikeDir(bp, 0, B.pedalTop, 0));
  // (ankling: the toes most down over the top and back of the circle, where the shin leans forward over the pedal; the
  // foot flattest through the bottom)
  const pedalPitch = (bp: BikePose, s: 'l' | 'r') => 14 + 9 * Math.cos((bp.crank + (s === 'l' ? 180 : 0) - 330) * DEG);
  const L0 = { x: C.foot.l.x, z: C.foot.l.z }, R0 = { x: C.foot.r.x, z: C.foot.r.z };
  const b0 = poseAt(0);
  const R1 = (() => { const p = bikeLocal({ ...b0, roll: 0 }, -0.25, 0, -0.03); return { x: p.x, z: p.z }; })();
  const midOver = (() => bikeLocal({ ...b0, roll: 0 }, 0, 0.52, 0.08))();
  const Ld = (() => { const p = bikeLocal({ ...poseAt(tStop), roll: 0 }, 0.32, 0, -0.12); return { x: p.x, z: p.z }; })();
  const footYaw = (bp: BikePose, s: 'l' | 'r') => bp.yaw + (s === 'l' ? 4 : -4);
  type FootS = { plant: LegPlant; on: 'pedal' | 'ground' | 'air' };
  const onPedal = (t: number, s: 'l' | 'r'): FootS => { const bp = poseAt(t); return { plant: ballPlant(pedalTop(bp, s), footYaw(bp, s), pedalPitch(bp, s)), on: 'pedal' }; };
  // a foot's swing between two spots (a ball point, heading, pitch each; a spot may move): off the floor it rises
  // before it travels, onto the floor it has stopped travelling before it comes down (no slide at either end)
  const swing = (t: number, a: number, z: number, A: { b: Vector3; yaw: number; pitch: number }, Bt: { b: Vector3; yaw: number; pitch: number }, arc: number, mid?: Vector3, ends: 'up' | 'down' | 'both' = 'both'): FootS => {
    const u = clamp01((t - a) / (z - a)), w = ss(u);
    const up = ends !== 'down', down = ends !== 'up';
    const wh = ss((u - (up ? 0.15 : 0)) / (1 - (up ? 0.15 : 0) - (down ? 0.2 : 0)));
    const wv = down && !up ? ss((u - 0.15) / 0.85) : w;
    const bez = (q: number) => {
      if (!mid) return A.b.clone().lerp(Bt.b, q);
      const M = mid.clone().multiplyScalar(2).sub(A.b.clone().add(Bt.b).multiplyScalar(0.5));
      return A.b.clone().multiplyScalar((1 - q) ** 2).addScaledVector(M, 2 * q * (1 - q)).addScaledVector(Bt.b, q * q);
    };
    const b = bez(wh).setY(bez(wv).y + arc * Math.sin(Math.PI * u));
    return { plant: ballPlant(b, lerp(A.yaw, Bt.yaw, ss(Math.min(1, u * 1.4))), lerp(A.pitch, Bt.pitch, w)), on: 'air' };
  };
  const footR = (t: number): FootS => {
    if (t <= P.over[0]) return { plant: flatPlant(R0.x, R0.z, 0), on: 'ground' };
    if (t < P.over[1]) return swing(t, P.over[0], P.over[1], { b: flatBall(R0.x, R0.z, 0), yaw: 0, pitch: 0 }, { b: flatBall(R1.x, R1.z, 0), yaw: 0, pitch: 0 }, 0.0, midOver, 'both');
    if (t <= P.pedalUp[0]) return { plant: flatPlant(R1.x, R1.z, 0), on: 'ground' };
    if (t < P.pedalUp[1]) { const bp = poseAt(t); return swing(t, P.pedalUp[0], P.pedalUp[1], { b: flatBall(R1.x, R1.z, 0), yaw: 0, pitch: 0 }, { b: pedalTop(bp, 'r'), yaw: footYaw(bp, 'r'), pitch: pedalPitch(bp, 'r') }, 0.1, undefined, 'up'); }
    return onPedal(t, 'r');
  };
  const tDown0 = tStop - P.down, tDown1 = tStop - 40;
  const footL = (t: number): FootS => {
    if (t <= P.lfoot[0]) return { plant: flatPlant(L0.x, L0.z, 0), on: 'ground' };
    if (t < P.lfoot[1]) { const bp = poseAt(t); return swing(t, P.lfoot[0], P.lfoot[1], { b: flatBall(L0.x, L0.z, 0), yaw: 0, pitch: 0 }, { b: pedalTop(bp, 'l'), yaw: footYaw(bp, 'l'), pitch: pedalPitch(bp, 'l') }, 0.12, undefined, 'up'); }
    if (t <= tDown0) return onPedal(t, 'l');
    const ly = poseAt(tStop).yaw + 6;
    if (t < tDown1) { const bp = poseAt(t); return swing(t, tDown0, tDown1, { b: pedalTop(bp, 'l'), yaw: footYaw(bp, 'l'), pitch: pedalPitch(bp, 'l') }, { b: flatBall(Ld.x, Ld.z, ly), yaw: ly, pitch: 0 }, 0.05, undefined, 'down'); }
    return { plant: flatPlant(Ld.x, Ld.z, ly), on: 'ground' };
  };
  // ---- the body ----
  const plx = new Track(-P.x0).to(1150, 2000, 0).to(tStop - 700, tStop, 0.05);
  const plz = new Track(-P.z0).to(1150, 2000, -0.06).to(P.seat[0], P.seat[1], -0.29);
  const phy = new Track(C.hyStand).to(1150, 2000, C.hyStand - 0.035).to(P.seat[0], P.seat[1], SEAT_HY);
  const seatOn = new Track(0).to(P.seat[0], P.seat[1], 1);
  const lean = new Track(4).to(150, 900, 12).to(P.seat[0], P.seat[1], P.lean);
  const twist = new Track(0).to(200, 900, -7).to(1500, 2200, 0);
  if (standW) {
    plz.to(standW[0], standW[0] + 380, -0.1).to(standW[1] - 380, standW[1], -0.29);
    phy.to(standW[0], standW[0] + 380, SEAT_HY + 0.1).to(standW[1] - 380, standW[1], SEAT_HY);
    seatOn.to(standW[0], standW[0] + 380, 0.3).to(standW[1] - 380, standW[1], 1);
    lean.to(standW[0], standW[0] + 380, P.standLean).to(standW[1] - 380, standW[1], P.lean);
  }
  // braking: the weight back a touch, then forward off the saddle onto the top tube as the foot comes down
  lean.to(tBrake, tBrake + 400, P.lean - 4).to(tStop - 900, tStop - 50, 14);
  plz.to(tStop - 900, tStop - 80, -0.1);
  phy.to(tStop - 900, tStop - 80, C.hyStand - 0.045);
  seatOn.to(tStop - 900, tStop - 80, 0);
  const frame = (t: number): RF => {
    const bp = poseAt(t);
    const fl = footL(t), fr = footR(t);
    const w = seatOn.at(t);
    const pl = bikeLocal({ ...bp, roll: 0 }, plx.at(t), phy.at(t), plz.at(t)).lerp(bikeLocal(bp, plx.at(t), phy.at(t), plz.at(t)), w);
    let hy = pl.y;
    // standing on the pedals: the pelvis no higher than both legs reach (the knees never locked at the bottom)
    if (standW && t > standW[0] - 100 && t < standW[1] + 100) {
      for (const f of [fl, fr]) {
        const a = ankleFrom({ x: f.plant.x, z: f.plant.z, yaw: f.plant.yaw ?? 0 }, f.plant.pitch).pos;
        a.y += f.plant.lift ?? 0;
        const dxz = Math.hypot(a.x - pl.x, a.z - pl.z);
        const max = a.y + Math.sqrt(Math.max(0, 0.785 ** 2 - dxz * dxz)) + 0.05;
        hy = Math.min(hy, max);
      }
    }
    const gripW = ramp(t, P.hands[0], P.hands[1]);
    const hand = (s: 'l' | 'r'): HandSpec => {
      const g = bikeGrip(bp, s);
      const goal = fistGoal(s, g, bikeDir(bp, s === 'l' ? -1 : 1, 0, 0), bikeDir(bp, 0, -1, -0.3), 22);
      return { goal, w: gripW, dir: REST_AD };
    };
    const ahead = bikeLocal({ ...bp, roll: 0 }, 0, 0.75, 6);
    const down = bump(t, 700, P.lfoot[1] + 200);
    return { px: pl.x, pz: pl.z, hy, yaw: bp.yaw, lean: lean.at(t), roll: bp.roll * lerp(0.15, 0.9, w), twist: twist.at(t), legs: { l: fl.plant, r: fr.plant }, hands: { l: hand('l'), r: hand('r') }, look: ahead, lookW: 0.85 - 0.35 * down, pitch: 14 * down };
  };
  const rows = (t: number): number[][] => {
    const p = poseAt(t);
    return [[Math.round(t), r3(p.x), r3(p.z), r1(p.yaw), 0, 0, r1(p.roll), r1(p.crank), r1(p.steer), r1(p.wheel)]];
  };
  const gap = (t: number, f: FkResult) => {
    const bp = poseAt(t);
    const g = (['l', 'r'] as const).filter((s) => (s === 'l' ? footL(t) : footR(t)).on === 'pedal').map((s) => ballOf(f, s).distanceTo(pedalTop(bp, s)));
    return g.length ? Math.max(...g) : NaN;
  };
  const miss = (t: number, f: FkResult) => (t < P.hands[1] ? NaN : Math.max(...(['l', 'r'] as const).map((s) => fistOf(f, s).distanceTo(bikeGrip(poseAt(t), s)))));
  return { total, kind: 'bike', seatKind: 'bicycle', frame, rows, gap, miss, events: ev };
}

// ---------- kayak / canoe ----------
type H3 = [number, number, number];
/** A double paddle's stroke cycle (two strokes, right then left; boat frame m: x to the left, y up, z ahead of the pelvis): the right hand's keys (the left plays them mirrored half a cycle on), the trunk's twist and lean, the strokes' pull windows (cycle phase). */
const KAYAK_R: [number, ...H3][] = [
  [0, -0.3, 0.4, 0.56], [0.25, -0.33, 0.38, 0.22], [0.5, -0.31, 0.42, -0.08], [0.75, -0.2, 0.64, 0.14],
  [1.0, -0.15, 0.8, 0.4], [1.25, -0.08, 0.8, 0.46], [1.5, 0.0, 0.78, 0.48], [1.75, -0.24, 0.56, 0.54],
];
const KAYAK_TW: [number, number][] = [[0, 34], [0.25, 12], [0.5, -12], [0.75, -27], [1, -34], [1.25, -12], [1.5, 12], [1.75, 27]];
/** A canoe's J stroke (one stroke, on the right; boat frame): the top hand on the grip and the lower hand on the shaft, the blade's turn about the shaft (deg: 0 = the face square to the travel, the J pries it out, then it is feathered flat), the trunk. */
const CANOE_T: [number, ...H3][] = [[0, -0.08, 0.9, 0.52], [0.3, -0.11, 0.88, 0.44], [0.55, -0.16, 0.85, 0.3], [0.72, -0.13, 0.87, 0.34], [0.86, -0.08, 0.9, 0.46]];
const CANOE_L: [number, ...H3][] = [[0, -0.37, 0.48, 0.45], [0.3, -0.4, 0.44, 0.18], [0.55, -0.42, 0.45, -0.1], [0.72, -0.38, 0.54, 0.0], [0.86, -0.35, 0.56, 0.28]];
const CANOE_RHO: [number, number][] = [[0, 0], [0.4, 0], [0.55, 55], [0.66, 80], [0.8, 90], [0.93, 40]];
const CANOE_TW: [number, number][] = [[0, 20], [0.3, 8], [0.55, -8], [0.75, -2], [0.9, 14]];

function boatProg(kind: 'kayak' | 'canoe', C: Ctx, R: () => number): RProg {
  const P = RIDE[kind], K = RIDE_BOAT[kind];
  const ev: BoardEvents = { pushes: [], air: [], turns: [], plants: [], dyn: [] };
  const Pms = 60000 / pick(R, P.rate);
  const n = Math.round(pick(R, P.strokes));
  const t1 = P.start;
  const vB = pick(R, P.v);
  const double = kind === 'kayak';
  // stroke k starts at t1 + k P (a kayak alternates right / left; a canoe strokes on the right)
  const tEndStroke = t1 + (n - 1) * Pms + 0.5 * Pms;
  const tReady = tEndStroke + 700;
  const total = tReady + 1100;
  const phase = (t: number) => (t - t1) / Pms;
  for (let k = 0; k < n; k++) ev.pushes.push([Math.round(t1 + k * Pms), Math.round(t1 + (k + 0.5) * Pms)]);
  const env = (t: number) => ramp(t, t1 - 200, t1 + 300) * (1 - ramp(t, tEndStroke, tReady));
  const vBase = new Lin().key(0, 0).key(t1, 0).key(t1 + 2.5 * Pms, vB * 0.8).key(t1 + 5 * Pms, vB).key(tEndStroke, vB).key(total + 1500, vB * 0.55);
  const pull = (t: number) => { const ph = phase(t); if (ph < 0 || t > tEndStroke) return 0; const u = ph - Math.floor(ph); return u < 0.5 ? Math.sin(Math.PI * u / 0.5) ** 2 : 0; };
  const v = (t: number) => vBase.at(t) * (1 + P.surge * (pull(t) - 0.35) * env(t));
  const drift = pick(R, [-10, 10]);
  const yawSlow = new Track(0).to(t1 + 3 * Pms, t1 + 7 * Pms, drift);
  const wig = (t: number) => (double ? Math.sin(Math.PI * phase(t)) : Math.sin(2 * Math.PI * phase(t) + 0.6)) * env(t);
  const yaw = (t: number) => yawSlow.at(t) + P.yaw * wig(t);
  const path = new RidePath(0, 0, yaw, v, total);
  const poseAt = (t: number) => { const p = path.at(t); return { x: p.x, z: p.z, yaw: p.yaw, roll: P.roll * (double ? Math.sin(Math.PI * phase(t) - 0.5) : Math.sin(2 * Math.PI * phase(t))) * env(t) }; };
  // ---- the hands on the paddle (boat frame) ----
  const kayR = periodic(KAYAK_R, 2), kayTw = periodic(KAYAK_TW, 2);
  const canT = periodic(CANOE_T, 1), canL = periodic(CANOE_L, 1), canRho = periodic(CANOE_RHO, 1), canTw = periodic(CANOE_TW, 1);
  const mir = (p: number[]) => V(-p[0], p[1], p[2]);
  const ready = double ? { r: V(-0.34, 0.58, 0.4), l: V(0.34, 0.58, 0.4) } : { r: V(-0.4, 0.44, 0.16), l: V(-0.11, 0.88, 0.44) };
  const handsAt = (t: number): { r: Vector3; l: Vector3; rho: number; tw: number } => {
    const ph = Math.max(0, Math.min(phase(t), phase(tEndStroke)));
    let r: Vector3, l: Vector3, rho = 0, tw: number;
    if (double) { r = V(...(kayR(ph) as H3)); l = mir(kayR(ph - 1)); tw = kayTw(ph)[0]; }
    else { r = V(...(canL(ph) as H3)); l = V(...(canT(ph) as H3)); rho = canRho(ph)[0]; tw = canTw(ph)[0]; }
    const wIn = ramp(t, 250, t1), wOut = ramp(t, tEndStroke, tReady);
    const w = Math.min(wIn, 1 - wOut);
    return { r: ready.r.clone().lerp(r, w), l: ready.l.clone().lerp(l, w), rho: rho * w, tw: tw * w };
  };
  // the paddle: rigid, the hands at their spots on it (a kayak's hands 0.68 apart about its middle; a canoe's top hand on
  // the grip end, the lower one 0.62 down the shaft)
  const grips = double ? { r: K.shaft * 0 + 0.34, l: -0.34 } : { r: -K.shaft / 2 + 0.66, l: -K.shaft / 2 + 0.03 };
  const paddleAt = (t: number) => {
    const bp = poseAt(t);
    const h = handsAt(t);
    const Rw = bikeLocal(bp, h.r.x, h.r.y, h.r.z), Lw = bikeLocal(bp, h.l.x, h.l.y, h.l.z);
    // the shaft's axis: a kayak's from the left hand to the right, a canoe's from the top (grip) hand down to the blade
    const u = Rw.clone().sub(Lw).normalize();
    const mid = Rw.clone().add(Lw).multiplyScalar(0.5);
    const c = mid.clone().addScaledVector(u, -(grips.r + grips.l) / 2);
    const fwd = bikeDir(bp, 0, 0, 1);
    let nb = ortho(fwd, u);
    if (h.rho) nb = nb.applyAxisAngle(u, -h.rho * DEG);
    const yb = new Vector3().crossVectors(nb, u).normalize();
    const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(u, yb, nb));
    return { c, u, q, nb, bp, h };
  };
  const handGoal = (t: number, s: 'l' | 'r', pd: ReturnType<typeof paddleAt>): HandGoal => {
    const at = pd.c.clone().addScaledVector(pd.u, grips[s]);
    const down = bikeDir(pd.bp, 0, -0.85, -0.5);
    if (!double && s === 'l') {
      // the top hand over the T grip: the palm on its top (facing down the shaft), the thumb along the grip's bar
      const bar = new Vector3().crossVectors(pd.u, pd.nb).normalize();
      // (the elbow swung in and down: the top arm reaches across to the paddle side at eye height)
      return fistGoal('l', at, bar.multiplyScalar(-1), pd.u.clone().negate().lerp(down, 0.25), -30);
    }
    // a fist around the shaft, the thumb toward the paddle's middle (a canoe's lower hand: up the shaft)
    const thumb = double ? pd.u.clone().multiplyScalar(s === 'r' ? -1 : 1) : pd.u.clone().negate();
    // (the palm toward the rider off the blade's face, down a little: it never runs along the shaft, so it never flips
    // when the shaft stands steep)
    return fistGoal(s, at, thumb, double ? pd.nb.clone().negate().multiplyScalar(0.3).add(down) : bikeDir(pd.bp, 0.2, -0.3, -1), double ? 20 : 30);
  };
  // ---- the body (seated) ----
  const seatY = double ? 0.08 : 0.28;
  const hyS = seatY + 0.135;
  const feet = double ? { lx: 0.13, lz: 0.8, yaw: 11, pitch: -62 } : { lx: 0.15, lz: 0.46, yaw: 6, pitch: 0 };
  const leanF = (t: number) => { const ph = phase(t); const u = ph - Math.floor(ph); return env(t) * (double ? 9 + 5 * Math.cos(2 * Math.PI * u) : 16 + 10 * Math.cos(2 * Math.PI * u)) + (1 - env(t)) * 6; };
  const frame = (t: number): RF => {
    const pd = paddleAt(t);
    const bp = pd.bp;
    const pl = bikeLocal(bp, 0, hyS, 0);
    const foot = (s: 'l' | 'r'): LegPlant => {
      const k = s === 'l' ? 1 : -1;
      const fy = bp.yaw + k * feet.yaw;
      if (double) {
        // the heel on the hull's floor (the plant's spot is 5 cm ahead of its heel for a foot on its heel)
        const H = bikeLocal(bp, k * feet.lx, K.floor, feet.lz);
        const o = yawV(fy, V(0, 0, 0.05));
        return { kind: 'plant', x: H.x + o.x, z: H.z + o.z, pitch: feet.pitch, yaw: fy, lift: H.y };
      }
      const H = bikeLocal(bp, k * feet.lx, K.floor, feet.lz);
      return flatPlant(H.x, H.z, fy, H.y);
    };
    const look = bikeLocal(bp, 0, 0.6, 7);
    return { px: pl.x, pz: pl.z, hy: pl.y, yaw: bp.yaw, lean: leanF(t), roll: bp.roll + (double ? 2.5 * Math.sin(Math.PI * phase(t)) * env(t) : 0), twist: pd.h.tw, legs: { l: foot('l'), r: foot('r') }, hands: { l: { goal: handGoal(t, 'l', pd), w: 1, dir: REST_AD }, r: { goal: handGoal(t, 'r', pd), w: 1, dir: REST_AD } }, look, lookW: 0.75, pitch: 4 };
  };
  // the paddle drawn in the solved fists: its shaft runs through both (the hands never float off it), the grips at
  // their spots along it about the fists' middle, the blade's face turned as planned
  const shaftOf = (t: number, f: FkResult) => {
    const pd = paddleAt(t);
    const R = fistOf(f, 'r'), L = fistOf(f, 'l');
    const u = R.clone().sub(L).normalize();
    const c = R.clone().add(L).multiplyScalar(0.5).addScaledVector(u, -(grips.r + grips.l) / 2);
    let nb = ortho(bikeDir(pd.bp, 0, 0, 1), u);
    if (pd.h.rho) nb = nb.applyAxisAngle(u, -pd.h.rho * DEG);
    const yb = new Vector3().crossVectors(nb, u).normalize();
    return { pd, c, q: new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(u, yb, nb)) };
  };
  const rows = (t: number, f: FkResult): number[][] => {
    const { pd, c, q } = shaftOf(t, f);
    const bp = pd.bp;
    return [[Math.round(t), r3(bp.x), r3(bp.z), r1(bp.yaw), 0, 0, r1(bp.roll), r3(c.x), r3(c.y), r3(c.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w)]];
  };
  const gap = (t: number, f: FkResult) => {
    const bp = poseAt(t);
    const top = bikeLocal(bp, 0, K.floor, 0).y;
    return Math.max(...(['l', 'r'] as const).map((s) => {
      const q = f.rot[`${s}_ankle`], a = f.pos[`${s}_ankle`];
      const heel = V(0, -0.08, -0.05).applyQuaternion(q).add(a), sole = V(0, -0.08, 0.06).applyQuaternion(q).add(a);
      return Math.abs(Math.min(heel.y, sole.y) - top);
    }));
  };
  // each fist's distance from its planned spot on the shaft (the drawn shaft runs through the fists)
  const miss = (t: number, f: FkResult) => {
    const pd = paddleAt(t);
    return Math.max(...(['l', 'r'] as const).map((s) => fistOf(f, s).distanceTo(pd.c.clone().addScaledVector(pd.u, grips[s]))));
  };
  return { total, kind, seatKind: kind, frame, rows, gap, miss, events: ev };
}

// ---------- ice skating ----------
function skateProg(C: Ctx, R: () => number): RProg {
  const P = RIDE.skate, S = RIDE_SKATE;
  const top = BOARD_PROPS.iceskate.top;
  const ev: BoardEvents = { pushes: [], air: [], turns: [], plants: [], dyn: [], glides: [] };
  const n = Math.round(pick(R, P.n));
  const vMax = pick(R, P.v);
  const first: 'l' | 'r' = R() < 0.5 ? 'r' : 'l';
  // the strokes: stroke i pushes with leg s_i from b_i for 0.64 T_i (the blade out and back), lifts and recovers under
  // the body for 0.56 T_i, landing 0.2 T_i after the other leg's push begins (b_{i+1} = b_i + T_i)
  const strokes: { s: 'l' | 'r'; b: number; T: number }[] = [];
  let tb = P.ready + 150;
  for (let i = 0; i < n; i++) { const T = P.T[Math.min(i, P.T.length - 1)] * (0.97 + 0.06 * R()); strokes.push({ s: (i % 2 === 0) === (first === 'r') ? 'r' : 'l', b: tb, T }); tb += T; }
  const last = strokes[strokes.length - 1];
  const tGlide = last.b + P.land * last.T + 60;
  const tStop = tGlide + P.glide;
  const tStill = tStop + P.stop;
  const total = tStill + P.hold;
  // speed: each push adds speed (the early ones most), a glide's slow decay, the stop's skid to a halt
  const speed = new Lin().key(0, 0).key(strokes[0].b, 0);
  for (const [i, st] of strokes.entries()) speed.key(st.b + P.push * st.T, vMax * Math.min(1, 0.36 + 0.17 * (i + 1)));
  speed.key(tStop, vMax * 0.9).key(tStill - 60, 0).key(total + 2000, 0);
  // the heading: a gentle curve one way and back over the strokes
  const curve = pick(R, [12, 22]) * (R() < 0.5 ? 1 : -1);
  const yawT = new Track(0).to(strokes[2].b, strokes[Math.min(n - 1, 6)].b, curve).to(strokes[Math.min(n - 1, 6)].b, tStop, curve * 0.3);
  const path = new RidePath(0, 0, (t) => yawT.at(t), (t) => speed.at(t), total);
  for (const st of strokes) ev.pushes.push([Math.round(st.b), Math.round(st.b + P.push * st.T)]);
  // (the start from a standstill and the stop: the body moves over its support on purpose)
  ev.dyn.push([Math.round(strokes[0].b - 100), Math.round(strokes[1].b + P.push * strokes[1].T)], [Math.round(tStop - 150), Math.round(tStill + 300)]);
  // the stop: a hockey stop to one side (the body and both blades turned ~80 deg across the travel)
  const stopSide = R() < 0.5 ? 1 : -1;
  const turnT = new Track(0).to(tStop, tStop + 520, stopSide * 80);
  // ---- each foot in the travelling frame (lateral x: + = left, z ahead, both relative to the centre line) ----
  type FS = { x: number; z: number; ryaw: number; lift: number; pitch: number; ice: boolean };
  const k = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
  const LAND = { x: 0.11, z: 0.07 }, GL = { x: 0.12, z: -0.03 };
  // (the early, quicker strokes reach less far out)
  const outOf = (T: number) => { const k = Math.min(1, T / 900); return { x: lerp(GL.x, P.out, k), z: lerp(GL.z, -P.back, k) }; };
  const footRel = (t: number, s: 'l' | 'r'): FS => {
    const m = k(s);
    const two = { x: m * 0.13, z: 0.0, ryaw: m * 3, lift: 0, pitch: 0, ice: true };
    if (t >= tGlide) {
      // the two-foot glide, then the stop: the blades turned across, the leading one (the turn's side) ahead
      const w = ramp(t, tStop - 60, tStop + 520);
      const lead = (s === 'l') === (stopSide > 0) ? 1 : -1;
      return { x: lerp(two.x, m * 0.06, w), z: lerp(0, lead * 0.2, w), ryaw: lerp(two.ryaw, stopSide * 80, w), lift: 0, pitch: 0, ice: true };
    }
    const own = strokes.filter((st) => st.s === s);
    for (const st of own) {
      const pa = st.b, pb = st.b + P.push * st.T, land = st.b + P.land * st.T;
      const OUT = outOf(st.T);
      if (t >= pa && t <= pb) {
        // the push: out to the side and back, the blade turning out early
        const u = (t - pa) / (pb - pa), w = ss(u);
        return { x: m * lerp(GL.x, OUT.x, w), z: lerp(GL.z, OUT.z, w), ryaw: m * lerp(3, -P.turnOut, ss(Math.min(1, u * 1.6))), lift: 0, pitch: 0, ice: true };
      }
      if (t > pb && t < land) {
        // the recovery: lifted, the toe trailing down, swung back in under the body
        const u = (t - pb) / (land - pb), w = ss(u);
        return { x: m * lerp(OUT.x, LAND.x, w), z: lerp(OUT.z, LAND.z, w), ryaw: m * lerp(-P.turnOut, 3, ss(Math.min(1, u * 1.3))), lift: 0.075 * Math.sin(Math.PI * u) ** 0.8, pitch: 16 * Math.sin(Math.PI * Math.min(1, u * 1.15)), ice: false };
      }
    }
    // gliding: from its landing (or the standing start) toward the next push's start (or the two-foot glide)
    const prev = own.filter((st) => st.b + P.land * st.T <= t).pop();
    const next = own.find((st) => st.b > t);
    const from = prev ? { x: LAND.x, z: LAND.z, t: prev.b + P.land * prev.T, ry: 3 } : { x: Math.abs(C.foot[s].x), z: C.foot[s].z, t: P.ready - 300, ry: 0 };
    const to = next ? { x: GL.x, z: GL.z, t: next.b } : { x: 0.13, z: 0, t: tGlide };
    const w = ramp(t, from.t, to.t);
    return { x: m * lerp(from.x, to.x, w), z: lerp(from.z, to.z, w), ryaw: m * lerp(from.ry, 3, w), lift: 0, pitch: 0, ice: true };
  };
  // the weight: over the support leg (+1 = the left), shifting to the landing leg through each push
  const weight = (t: number) => {
    let w = 0;
    for (const [i, st] of strokes.entries()) {
      // (the pushing leg carried the weight before its push; the other leg takes it as it lands)
      const sup = st.s === 'l' ? -1 : 1;
      const a = st.b + 0.15 * st.T, z = st.b + P.push * st.T;
      if (t < a) break;
      w = lerp(i === 0 ? 0 : -sup, sup, ramp(t, a, z));
    }
    return w * (1 - ramp(t, last.b + P.push * last.T, tGlide + 200));
  };
  // the arms swing toward the pushing side (+1 = to the left)
  const swingA = (t: number) => {
    let a = 0;
    for (const [i, st] of strokes.entries()) {
      const own = st.s === 'l' ? 1 : -1;
      const a0 = st.b - 0.25 * st.T, a1 = st.b + 0.55 * st.T;
      if (t < a0) break;
      a = lerp(i === 0 ? 0 : -own, own, ramp(t, a0, a1));
    }
    return a * (1 - ramp(t, last.b + 0.7 * last.T, tGlide + 300));
  };
  const crouch = new Track(0).to(150, P.ready, 1).to(tStop - 50, tStop + 300, 1.15).to(tStill, total - 200, 0.5);
  const feetAt = (t: number) => {
    const p = path.at(t);
    const f = (s: 'l' | 'r') => {
      const r = footRel(t, s);
      const o = yawV(p.yaw, V(r.x, 0, r.z));
      return { x: p.x + o.x, z: p.z + o.z, yaw: p.yaw + r.ryaw, lift: top + r.lift, pitch: r.pitch, ice: r.ice };
    };
    return { l: f('l'), r: f('r'), p };
  };
  const ACROSS = ad([-0.3, -0.6, 0.74], [-0.5, -0.35, 0.79]), BACK = ad([0.3, -0.62, -0.72], [0.22, -0.7, -0.68]), OUTA = ad([0.75, -0.62, 0.22], [0.8, -0.45, 0.4]);
  const frame = (t: number): RF => {
    const F = feetAt(t);
    const p = F.p;
    const cr = crouch.at(t);
    const w = weight(t);
    // the pelvis over the support blade: the feet's midpoint shifted toward the weight, a little behind the landing spot
    const lat = 0.13 * w;
    // (behind the blades as the trunk leans forward, the centre of mass over the blades)
    const o = yawV(p.yaw, V(lat, 0, -0.01 - 0.06 * Math.min(1, cr) * (1 - ramp(t, tStop - 60, tStop + 520))));
    const stopW = ramp(t, tStop - 60, tStop + 520);
    const bodyYaw = p.yaw + turnT.at(t) + 6 * w * (1 - stopW);
    const hy = C.hyStand + top - 0.16 * cr - 0.012 * Math.abs(w);
    const a = swingA(t);
    const am = 0.5 + 0.4 * a;
    const stopArms = stopW * (1 - ramp(t, tStill, total));
    let armL = mixAD(ACROSS, BACK, am), armR = mixAD(BACK, ACROSS, am);
    armL = mixAD(mixAD(REST_AD, armL, ramp(t, 200, strokes[0].b)), OUTA, stopArms * 0.8);
    armR = mixAD(mixAD(REST_AD, armR, ramp(t, 200, strokes[0].b)), OUTA, stopArms * 0.8);
    const lean = 6 + 26 * Math.min(1, cr) * (1 - stopW * 0.6) + 3 * Math.abs(a);
    // (the hockey stop: the body leans away from the skid, uphill of the blades)
    const roll = -4 * w * (1 - stopW) + stopSide * 5 * bump(t, tStop + 100, tStill + 200);
    const look = V(p.x, 0.8, p.z).add(yawV(p.yaw, V(0, 0, 6)));
    const plant = (f: { x: number; z: number; yaw: number; lift: number; pitch: number }): LegPlant => ({ kind: 'plant', x: f.x, z: f.z, pitch: f.pitch, yaw: f.yaw, lift: f.lift });
    return { px: p.x + o.x, pz: p.z + o.z, hy, yaw: bodyYaw, lean, roll, twist: -10 * a * (1 - stopW), legs: { l: plant(F.l), r: plant(F.r) }, hands: { l: { w: 0, dir: armL }, r: { w: 0, dir: armR } }, look, lookW: 0.8, pitch: 4 };
  };
  // the glides: each blade on (or skimming) the ice while the skater moves (its foot_sliding exemption: judge/checks.ts)
  {
    for (const s of ['l', 'r'] as const) {
      let open: number | undefined;
      for (let t = 0; t <= total; t += 10) {
        // (on the ice, or skimming it: a blade taking off or landing within 3 cm of it)
        const ft = feetAt(t)[s];
        const on = (ft.ice || ft.lift - top < 0.03) && (path.at(t).v > 0.03 || strokes.some((st) => st.s === s && t >= st.b - 20 && t <= st.b + P.push * st.T + 20));
        if (on && open === undefined) open = t;
        if (!on && open !== undefined) { ev.glides!.push([s, open, t]); open = undefined; }
      }
      if (open !== undefined) ev.glides!.push([s, open, total]);
    }
    ev.glides!.sort((a, b) => a[1] - b[1]);
  }
  const rows = (_t: number, f: FkResult): number[][] => (['l', 'r'] as const).map((s) => {
    const e = new TEuler().setFromQuaternion(f.rot[`${s}_ankle`], 'YXZ');
    const a = f.pos[`${s}_ankle`];
    return [Math.round(_t), r3(a.x), r3(a.z), r1(e.y / DEG), r3(a.y), r1(-e.x / DEG), r1(e.z / DEG)];
  });
  const gap = (t: number, f: FkResult) => {
    const F = feetAt(t);
    const g = (['l', 'r'] as const).filter((s) => F[s].ice).map((s) => {
      const q = f.rot[`${s}_ankle`], a = f.pos[`${s}_ankle`];
      const heel = V(0, -S.sole, -0.05).applyQuaternion(q).add(a), toe = V(0, -S.sole, 0.17).applyQuaternion(q).add(a);
      return Math.abs(Math.min(heel.y, toe.y) - top);
    });
    return g.length ? Math.max(...g) : NaN;
  };
  return { total, kind: 'iceskate', seatKind: 'iceskates', frame, rows, gap, miss: () => NaN, events: ev };
}
