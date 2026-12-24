// Walking with something in hand (docs/stroll.md): "push a shopping cart" (and "push a trolley", "go grocery
// shopping"), "push a stroller" (and "push a pram", "push a baby stroller") and "walk a dog on a leash" (and "walk the
// dog", "take the dog for a walk") are staged for the whole clip, solved per frame, with the prop drawn from its own
// path (props.ts STROLL_PROPS: a shopping cart with a wire basket and casters, a stroller with a bassinet and a
// canopy, a dog that trots on its own legs with a leash from the walker's hand to its collar).
//
// Why (audit 1224 batch 4, out/audit-1224/notes.md; out/push/before seeds 7401-7406): the router walked 2-2.7 m with
// both arms held forward and low (one arm crossing in front): no cart, no stroller, no handle, the hands not together
// on a bar; the dog walk held one hand forward at the waist (or marched in place): no leash, no dog, no tug.
//
// Rides on handtool.ts's run (handToolRunOf asks strollOf when no vacuum / hammer / prep word matches; handToolRoutine
// hands the kind to strollRoutine). The body is handtool.ts's: door.ts's standing body model (solveDoorFrame:
// fall.solveBody with the feet planted or stepping, the trunk leaning / turning, the heading turning with the path) and
// table.ts's hand solve (solveGoal: the palm on its goal with the hand's orientation given, the elbow's swivel searched
// once per hold). Here the feet walk: a path (straights and a gentle arc) is walked at a speed profile (a cosine start
// and stop), each foot landing at the pelvis's spot half a step ahead (so it lands half a step in front and the pelvis
// passes midway between the feet in double support), the swing 80 % of a step; the pelvis follows the path with a
// bob (lowest in double support) and a sway over the stance foot. The prop follows the walker:
//   - cart: the bar 0.38 m ahead of the pelvis on the path, the cart's heading the chord from the bar to its front
//     casters (so it yaws into the arc before the walker: the hands steer it), both palms on the bar (palms down,
//     0.38 m apart), a 9 deg lean; the wheels turn with the distance, the front casters swivel to their travel; a stop
//     beside a supermarket shelf: the hand nearer the shelf lets go, the trunk turns to it, a bottle is taken off it
//     and dropped into the basket, the hand back on the bar, on again;
//   - stroller: a calmer walk (1.0 m/s), the bar 0.38 m ahead, a pause to lean over the bar, the free hand on the
//     canopy's visor pulling it back to peek at the baby and forward again; a low kerb strip on the way on: the bar is
//     pressed down to tip the front wheels over it (9 deg about the rear axle), the rear wheels roll over;
//   - dog: the dog trots ahead on the leash hand's side (a critically damped follower of the walker's progress), its
//     legs in a diagonal trot whose phase is its own travel (0.8 m a cycle, duty 0.55: the paws stand still in stance),
//     the tail wagging; it pulls ahead (the leash goes taut: the dog is held at its length, the arm drawn forward, the
//     walker leaning back and slowing), a tug brings it back; it stops to sniff a tuft of grass (the walker waits with
//     the leash slack); at the end it turns and sits facing the walker, who bends down and pats its head.
// No mocap; ordinary numbers (walking 1.0-1.2 m/s, a step ~0.55-0.6 s and ~0.6 m; a dog's trot ~1.2-1.5 Hz). Pure;
// browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir } from './fall.js';
import { addHead, feetOf, footSpot, solveDoorFrame, type DFrame, type Step } from './door.js';
import { HandLine, Track, bestGrip, byPalm, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, handPoint, type HandPt } from './groom.js';
import { STROLL_PROPS, canopyEdge, dogPose, type StrollKind } from './props.js';
import type { HandToolEvents, HandToolHeldRec, HandToolInput, HandToolKey, HandToolRoutine } from './handtool.js';

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
/** false = the old behaviour (the beats' picks): env HUMANOID_CART=0 / HUMANOID_STROLLER=0 / HUMANOID_DOGWALK=0. */
export const STROLL_STAGING = { cart: ENV.HUMANOID_CART !== '0', stroller: ENV.HUMANOID_STROLLER !== '0', dog: ENV.HUMANOID_DOGWALK !== '0' };
export type { StrollKind };
export const isStrollKind = (k: string): k is StrollKind => k === 'cart' || k === 'stroller' || k === 'dog';
export interface StrollSpec { kind: StrollKind; side: 'l' | 'r' }

// ---------- words ----------
const DET = '(?:a|an|the|my|your|his|her|their|our|this|that|some)';
/** Look-alikes (removed before matching): the cart before the horse, an apple cart, a golf cart / go-kart, a web shop's cart, the trolley problem, a dune buggy / buggy code; hot dogs, dog tired, the dog days, a dog-eat-dog world, downward dog, a dog paddle, walk the walk, leash laws, a yo-yo's walk the dog. */
const NOT_STROLL: RegExp[] = [
  /\bcarts? before the horse\b/, /\bapple ?carts?\b/, /\bgolf[- ]?carts?\b/, /\bgo[- ]?karts?\b/,
  /\b(?:add|adds|added|adding|put|puts|putting|drop|drops|dropped) (?:\w+ ){0,3}?(?:to|in|into) (?:the |your |my |a )?(?:shopping )?(?:cart|basket)\b/,
  /\bonline shopping\b|\bshopping carts? (?:icon|button|page|abandon\w*)\b/, /\btrolley (?:problem|bus|buses|car|cars|dolly)\b/,
  /\b(?:dune|beach|moon|golf) buggy\b|\bbuggy (?:code|software|app|program|game|release|build)\b/,
  /\bhot ?dogs?\b|\bdog[- ]tired\b|\bdog days\b|\bdog[- ]eat[- ]dog\b|\bunderdog\b|\bdog ?houses?\b|\bdog[- ]?paddl\w*\b|\bdownward[- ]?(?:facing )?dog\b|\bwalk(?:s|ed|ing)? the walk\b|\bleash laws?\b|\bsea ?dogs?\b|\btop dog\b/,
];
const PUSH_V = '(?:push|pushes|pushed|pushing|wheel|wheels|wheeled|wheeling|roll|rolls|rolled|rolling|steer|steers|steered|steering|walk|walks|walked|walking|stroll|strolls|strolled|strolling)';
const CART_N = '(?:(?:shopping|grocery|supermarket|store)\\s+)?(?:cart|trolley)s?';
const CART_W = [
  new RegExp(`\\b${PUSH_V}\\s+(?:with\\s+|behind\\s+)?${DET}\\s+(?:\\w+\\s+){0,2}?${CART_N}\\b`),
  /\b(?:go|goes|going|went|gone|do|does|doing|did|done)\s+(?:the\s+|some\s+)?(?:grocery|groceries|food|supermarket)\s+shopping\b/,
  /\b(?:grocery|supermarket)\s+shopping\b/, /\bshop(?:s|ping|ped)?\s+for\s+groceries\b/,
];
const STR_N = '(?:baby\\s+)?(?:stroller|pram|pushchair|perambulator|baby\\s+carriage|baby\\s+buggy|buggy)s?';
const STR_W = [
  new RegExp(`\\b${PUSH_V}\\s+(?:with\\s+|behind\\s+)?${DET}\\s+(?:\\w+\\s+){0,2}?${STR_N}\\b`),
  /\b(?:take|takes|taking|took)\s+(?:the|a|my|your|his|her|their|our)\s+(?:\w+\s+)?(?:baby|toddler|son|daughter|kid|child)\s+(?:out\s+)?for\s+a\s+(?:walk|stroll)\s+in\s+(?:\w+\s+){0,2}?(?:stroller|pram|pushchair|buggy)\b/,
];
const DOG_N = '(?:dog|doggy|doggie|puppy|pup|pooch|labrador|retriever|beagle|terrier|spaniel|poodle|corgi|collie|husky)s?';
const DOG_W = [
  new RegExp(`\\b(?:walk|walks|walked|walking|stroll|strolls|strolled|strolling)\\s+(?:with\\s+)?${DET}\\s+(?:\\w+\\s+){0,2}?${DOG_N}\\b`),
  new RegExp(`\\b(?:take|takes|taking|took)\\s+${DET}\\s+(?:\\w+\\s+){0,2}?${DOG_N}\\s+(?:out\\s+)?(?:for\\s+(?:a|an|his|her|its|their)\\s+(?:\\w+\\s+)?(?:walk|stroll)|on\\s+(?:a|its|his|her)\\s+walk|out)\\b`),
  new RegExp(`\\b${DOG_N}\\s+on\\s+(?:a|the|its|his|her|their)\\s+(?:leash|lead)\\b`),
];
const WALK_ANY = /\b(?:walk\w*|stroll\w*|take|takes|taking|took)\b/;

/** The stroll a prompt names (a cart, a stroller, a dog), or undefined. `hand`: the beats' hand (the leash / the pick). */
export function strollOf(text: string, hand?: string): StrollSpec | undefined {
  const s0 = (text ?? '').toLowerCase();
  if (!s0.trim()) return undefined;
  let s = s0;
  for (const re of NOT_STROLL) s = s.replace(new RegExp(re.source, 'g'), ' ');
  const hits: [StrollKind, number][] = [];
  const first = (res: RegExp[]) => { let i = -1; for (const re of res) { const m = s.match(re); if (m && (i < 0 || (m.index ?? 0) < i)) i = m.index ?? 0; } return i; };
  if (STROLL_STAGING.cart) { const i = first(CART_W); if (i >= 0) hits.push(['cart', i]); }
  if (STROLL_STAGING.stroller) { const i = first(STR_W); if (i >= 0) hits.push(['stroller', i]); }
  // ("walk the dog" with a yo-yo is its trick)
  if (STROLL_STAGING.dog && !/\byo[- ]?yos?\b/.test(s0)) {
    // (a dog on a leash needs a walk in the words: "a dog on a leash" alone is a picture)
    const i0 = first(DOG_W.slice(0, 2));
    const i1 = DOG_W[2].test(s) && WALK_ANY.test(s) ? s.search(DOG_W[2]) : -1;
    const i = i0 >= 0 ? i0 : i1;
    if (i >= 0) hits.push(['dog', i]);
  }
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b/.test(s0) || hand === 'left' ? 'l' : 'r';
  return { kind: hits[0][0], side };
}

// ---------- numbers ----------
/**
 * Per kind (ms, m, m/s, deg): the walking speed, the step's time, the bar's distance ahead of the pelvis, the trunk's
 * lean, the two walks' lengths, the path (a straight, an arc of `arc` m turning `turn` deg, then straight), the
 * stops; cart: the pick (the shelf's front face from the path, the bottle's spot along it, its height), stroller:
 * the peek (the canopy's angles: as found, pulled back, set), the kerb's tip; dog: the dog's lead ahead / out to the
 * side, the pull (its start into the first walk, how long, how much the walker slows), the sniff, the pat.
 */
export const STROLL = {
  reach: 750, ta: 900, td: 1000, swing: 0.8, bob: 0.014, dip: 0.024, sway: 0.016,
  cart: { v: [1.08, 1.14] as const, ts: 560, dH: 0.38, lean: 9, walkA: [4.7, 5.0] as const, walkB: [3.0, 3.2] as const, straight0: 0.8, arc: 2.0, turn: [28, 40] as const, shelf: { face: 0.5, ahead: 0.16, y: 1.06 }, end: 300 },
  stroller: { v: [0.98, 1.06] as const, ts: 600, dH: 0.38, lean: 6, walkA: [3.2, 3.5] as const, walkB: [3.7, 4.0] as const, straight0: 1.0, arc: 2.0, turn: [14, 22] as const, canopy: [18, -8, 24] as const, tip: 9, kerbAt: 1.5, end: 300 },
  dog: { v: [1.06, 1.14] as const, ts: 550, lean: 2, walkA: [3.5, 3.8] as const, walkB: [2.3, 2.6] as const, straight0: 1.0, arc: 2.4, turn: [18, 28] as const, ahead: 1.05, out: 0.42, pullAt: 1700, pullMs: 1400, slow: 0.72, sniffMs: 1900, end: 250 },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const DT = 10;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const yawV = (yaw: number, v: Vector3) => { const r = yaw * DEG, c = Math.cos(r), s = Math.sin(r); return V(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); };
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const r5 = (x: number) => Math.round(x * 100000) / 100000 + 0;
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
/** The palm normal of a hand whose fingers and thumb side point so. */
const palmFrom = (s: 'l' | 'r', f: Vector3, t: Vector3) => (s === 'l' ? new Vector3().crossVectors(f, t) : new Vector3().crossVectors(t, f)).normalize();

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

// ---------- the path and the walk ----------
/** A walked path (run frame): straights and arcs integrated every cm from the origin heading +Z; beyond its ends it runs straight on. */
export class StrollPath {
  private xs: number[] = [0]; private zs: number[] = [0]; private ys: number[] = [0];
  constructor(segs: { len: number; turn: number }[]) {
    let x = 0, z = 0, yaw = 0;
    for (const sg of segs) {
      const n = Math.max(1, Math.round(sg.len / 0.01)), dy = sg.turn / n, ds = sg.len / n;
      for (let i = 0; i < n; i++) {
        const ym = (yaw + dy / 2) * DEG;
        x += Math.sin(ym) * ds; z += Math.cos(ym) * ds; yaw += dy;
        this.xs.push(x); this.zs.push(z); this.ys.push(yaw);
      }
    }
  }
  get length(): number { return (this.xs.length - 1) * 0.01; }
  at(s: number): { x: number; z: number; yaw: number } {
    const n = this.xs.length - 1;
    if (s <= 0) { const y = this.ys[0] * DEG; return { x: Math.sin(y) * s, z: Math.cos(y) * s, yaw: this.ys[0] }; }
    const q = s / 0.01;
    if (q >= n) { const y = this.ys[n] * DEG, e = s - n * 0.01; return { x: this.xs[n] + Math.sin(y) * e, z: this.zs[n] + Math.cos(y) * e, yaw: this.ys[n] }; }
    const i = Math.floor(q), u = q - i;
    return { x: lerp(this.xs[i], this.xs[i + 1], u), z: lerp(this.zs[i], this.zs[i + 1], u), yaw: lerp(this.ys[i], this.ys[i + 1], u) };
  }
}
/** The walker's progress along the path over time (sampled every 10 ms): walks (a cosine start, a cruise at a speed that may be modulated, a cosine stop) and stands. */
class Progress {
  s: number[] = [0];
  walks: { t0: number; t1: number; s0: number; s1: number; v: number }[] = [];
  get t(): number { return (this.s.length - 1) * DT; }
  get last(): number { return this.s[this.s.length - 1]; }
  stand(ms: number): this { const n = Math.round(ms / DT); for (let i = 0; i < n; i++) this.s.push(this.last); return this; }
  walk(D: number, v: number, mod: (t: number) => number = () => 1): this {
    const t0 = this.t, s0 = this.last;
    let s = s0, vv = 0, tt = 0;
    const push = () => { s += vv * (DT / 1000); this.s.push(s); tt += DT; };
    while (tt < STROLL.ta) { vv = v * mod(t0 + tt) * (0.5 - 0.5 * Math.cos((Math.PI * tt) / STROLL.ta)); push(); }
    while (D - (s - s0) > (vv * STROLL.td) / 2000) { vv = v * mod(t0 + tt); push(); }
    const v0 = vv, t1 = tt;
    while (tt - t1 < STROLL.td) { vv = v0 * (0.5 + 0.5 * Math.cos((Math.PI * (tt - t1)) / STROLL.td)); push(); }
    this.walks.push({ t0, t1: this.t, s0, s1: this.last, v });
    return this;
  }
  at(t: number): number {
    const q = t / DT, n = this.s.length - 1;
    if (q <= 0) return this.s[0];
    if (q >= n) return this.s[n];
    const i = Math.floor(q);
    return lerp(this.s[i], this.s[i + 1], q - i);
  }
  speed(t: number): number { return (this.at(t + 20) - this.at(t - 20)) / 0.04; }
}
/** The steps of the walks: each foot lands where the pelvis will be half a step later (clamped to the walk's end), the other lifting after a double support of 20 %; the walk ends with the feet side by side. */
function walkSteps(C: ReturnType<typeof ctxOf>, path: StrollPath, P: Progress, ts: number, lead0: 'l' | 'r'): { steps: Step[]; land: { s: 'l' | 'r'; t: number; at: number }[] } {
  const steps: Step[] = [], land: { s: 'l' | 'r'; t: number; at: number }[] = [];
  let lead = lead0;
  for (const w of P.walks) {
    const pos = { l: w.s0, r: w.s0 };
    let f = lead, tLift = w.t0 + 60;
    for (let k = 0; k < 60; k++) {
      const T = tLift + (k === 0 ? 0.75 : STROLL.swing) * ts;
      let target = Math.min(w.s1, P.at(T + ts / 2));
      if (target >= w.s1 - 0.03) target = w.s1;
      target = Math.max(target, pos[f]);
      const c = path.at(target);
      steps.push({ s: f, t0: Math.round(tLift), t1: Math.round(T), to: footSpot(C, f, c, 0) });
      land.push({ s: f, t: Math.round(T), at: target });
      pos[f] = target;
      if (pos.l >= w.s1 - 1e-6 && pos.r >= w.s1 - 1e-6) break;
      f = other(f);
      tLift = T + (1 - STROLL.swing) * ts;
    }
    lead = other(lead);
  }
  return { steps, land };
}

// ---------- the routine ----------
export interface StrollEvents {
  /** The walks [t0, t1] and their lengths (m), the stops between them. */
  walks: [number, number, number][];
  /** Cart: the arc [t0, t1] and its turn (deg); the pick: the hand off the bar, the grasp, the release, the item in the basket, the hand back. */
  arc?: [number, number, number];
  pick?: { off: number; grasp: number; release: number; land: number; back: number };
  /** Stroller: the peek (the hand on the visor, back on the bar), the kerb tip [t0, t1]. */
  peek?: [number, number]; tip?: [number, number];
  /** Dog: the pull [t0, t1], the tug (ms), the sniff [t0, t1], the sit, the pats' contacts. */
  pull?: [number, number]; tug?: number; sniff?: [number, number]; sit?: number; pats?: number[];
}
interface Pose3 { o: Vector3; f: Vector3; u: Vector3 }

export function strollRoutine(inp: HandToolInput): HandToolRoutine {
  const { run, rest } = inp;
  const kind = run.spec.kind as StrollKind;
  const R = rng((inp.seed ?? 0) * 7919 + 4261);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  // (the cart: the named / dominant hand steers, the other one picks off the shelf on its side)
  const hs = kind === 'cart' ? other(run.spec.side) : run.spec.side, k = k_(hs), fs = other(hs);
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  /** Per side: the line's weight over the swinging arm (1 = on the line). */
  const lineW: Record<'l' | 'r', KTrack> = { l: new KTrack(1), r: new KTrack(1) };
  const lean = new KTrack(0), twist = new KTrack(0), lw = new KTrack(0.7), hyOff = new KTrack(0), pzOff = new KTrack(0), pitchH = new KTrack(4);
  const lookPts: { t: number; p: Vector3 }[] = [];
  const held: HandToolHeldRec[] = [];
  const sev: StrollEvents = { walks: [] };
  const extraT: number[] = [];
  const K = STROLL[kind];
  const turnSign = R() < 0.5 ? 1 : -1;
  const v = rr(K.v);
  const segs = [{ len: K.straight0, turn: 0 }, { len: K.arc, turn: turnSign * rr(K.turn) }, { len: 30, turn: 0 }];
  const path = new StrollPath(segs);
  const P = new Progress();
  const lead: 'l' | 'r' = R() < 0.5 ? 'l' : 'r';
  let total = 0;
  /** Per frame: the prop's row (run frame) from the solved body. */
  let rowOf: (t: number, g: FkResult) => number[] = () => [];
  let np = 3;
  const spots: number[][] = [];
  let swingSide: 'l' | 'r' | undefined;
  let dogRow: ((t: number) => number[]) | undefined;
  /** The walker's heading offset (deg) on top of the path's (a turn toward the shelf). */
  const yawOff = new KTrack(0);
  let pendingKerb: { canopy: Track; dH: number } | undefined;

  // ---- the program: the progress, the hands, the trunk ----
  const pushKind = kind === 'cart' || kind === 'stroller';
  const PK = pushKind ? STROLL_PROPS[kind] : undefined;
  /** A pushed frame at t: the bar's centre, forward, up (run frame). */
  let pushAt: (t: number) => Pose3 = () => ({ o: V(0, 1, 0.4), f: V(0, 0, 1), u: V(0, 1, 0) });
  const fp = (F: Pose3, lx: number, ly: number, lz: number) => { const x = new Vector3().crossVectors(F.u, F.f).normalize(); return F.o.clone().addScaledVector(x, lx).addScaledVector(F.u, ly - PK!.bar.y).addScaledVector(F.f, lz); };
  /** Both palms on the bar (palms down, fingers over it and forward). */
  const barG = (sd: 'l' | 'r'): GoalFn => (t) => {
    const F = pushAt(t);
    const pt = fp(F, k_(sd) * PK!.grip, PK!.bar.y + PK!.gripUp, 0);
    const fingers = F.f.clone().multiplyScalar(0.8).addScaledVector(F.u, -0.6).normalize();
    return byPalm(sd, pt, PALM_PT, fingers, F.u.clone().negate().addScaledVector(F.f, 0.25), 25);
  };

  if (pushKind) {
    const dH = K === STROLL.cart ? STROLL.cart.dH : STROLL.stroller.dH;
    const tReach = STROLL.reach;
    P.stand(tReach + 100);
    const DA = rr(K.walkA as readonly [number, number]), DB = rr(K.walkB as readonly [number, number]);
    P.walk(DA, v);
    const stop0 = P.t;
    let pauseMs = 0;
    if (kind === 'cart') pauseMs = 3000; else pauseMs = 3100;
    P.stand(pauseMs);
    P.walk(DB, v);
    P.stand(K.end);
    total = P.t;
    sev.walks = P.walks.map((w) => [w.t0, w.t1, r3(w.s1 - w.s0)]);
    // the trunk: the lean into the push, a touch more as it gets going
    lean.to(0, tReach, K.lean * 0.6);
    for (const w of P.walks) { lean.to(w.t0, w.t0 + 700, K.lean); lean.to(w.t1 - 500, w.t1 + 200, K.lean * 0.7); }
    // the pushed frame: the bar dH ahead of the pelvis on the path, the heading the chord to the front axle
    const axle = kind === 'cart' ? STROLL_PROPS.cart.wheel.front.z : STROLL_PROPS.stroller.front.z;
    pushAt = (t) => {
      const sw = P.at(t);
      const a = path.at(sw + dH), b = path.at(sw + dH + axle);
      const yaw = Math.atan2(b.x - a.x, b.z - a.z) / DEG;
      return { o: V(a.x, PK!.bar.y, a.z), f: yawV(yaw, V(0, 0, 1)), u: V(0, 1, 0) };
    };
    // the hands: from rest to the bar, held there; the cart's pick / the stroller's peek take one hand off
    for (const sd of ['l', 'r'] as const) {
      lines[sd].hold('rest0', 1, (t, g) => byPalm(sd, handPoint(g, sd, PALM_PT).clone(), PALM_PT, V(0, -1, 0.15), V(-k_(sd), 0, 0.2), 25));
      lines[sd].move('bar', tReach, barG(sd));
    }
    const wA = P.walks[0];
    if (kind === 'cart') {
      // ---- the shelf, the bottle, the pick ----
      const Sp = STROLL.cart.shelf, I = STROLL_PROPS.cart.item, Sh = STROLL_PROPS.cart.shelf;
      const sStop = wA.s1;
      const c = path.at(sStop);
      const side = V(k, 0, 0); // the pick hand's side (+X = left)
      const sideW = yawV(c.yaw, side), fwdW = yawV(c.yaw, V(0, 0, 1));
      // the shelf's front face Sp.face out to the pick side, along the path; the bottle on its third shelf
      const face = V(c.x, 0, c.z).addScaledVector(sideW, Sp.face);
      const lvl = Sh.levels[2];
      const item0 = face.clone().addScaledVector(sideW, I.r + 0.03).addScaledVector(fwdW, Sp.ahead).setY(lvl + 0.01 + I.h / 2);
      // (the shelf group: its front face at local x = 0, running along its local z; turned so local +X points away from the path)
      const shelfYaw = c.yaw + (k > 0 ? 0 : 180);
      spots.push([r3(face.x), r3(face.z), r3(shelfYaw), 0]);
      // the hand: off the bar, to the bottle (fingers along the reach, the thumb up, the palm on its side), up and over the basket, let go, back
      const ITEM_E: HandPt = [I.r + 0.012, 0.075, 0];
      const shoulderW = (g: FkResult) => g.pos[`${hs}_shoulder`];
      const grabG = (pt: Vector3, back: number): GoalFn => (_t, g) => {
        const a = pt.clone().sub(shoulderW(g)).setY(0).normalize();
        const fingers = a.clone().addScaledVector(V(0, -1, 0), 0.25).normalize();
        const palm = palmFrom(hs, fingers, V(0, 1, 0));
        return { side: hs, pt: pt.clone().addScaledVector(a, -back), e: ITEM_E, fingers, palm, sw: 20 };
      };
      const dropPt = (t: number) => fp(pushAt(t), k * 0.06, 1.1, 0.24);
      const dropG: GoalFn = (t, g) => {
        const pt = dropPt(t);
        const a = pt.clone().sub(shoulderW(g)).setY(0).normalize();
        const fingers = a.clone().addScaledVector(V(0, -1, 0), 0.35).normalize();
        return { side: hs, pt, e: ITEM_E, fingers, palm: palmFrom(hs, fingers, V(0, 1, 0)), sw: 20 };
      };
      const t0 = stop0 + 150;
      const L = lines[hs];
      L.hold('bar', t0 - L.t, barG(hs));
      L.move('pre', 650, grabG(item0, 0.09));
      L.move('grasp', 260, grabG(item0, 0), 200);
      const tGrasp = L.t - 200;
      const tLift = L.t;
      L.move('lift', 350, grabG(item0.clone().add(V(0, 0.07, 0)).addScaledVector(sideW, -0.08), 0));
      L.move('drop', 650, dropG, 140);
      const tRel = L.t;
      L.move('bar', 560, barG(hs));
      const tBack = L.t;
      L.hold('bar', total - L.t + 1, barG(hs));
      lines[fs].hold('bar', total - lines[fs].t + 1, barG(fs));
      const fall = Math.sqrt((2 * (1.1 - STROLL_PROPS.cart.basket.yb - I.h / 2)) / 9.81) * 1000;
      const tLand = tRel + fall;
      sev.pick = { off: Math.round(t0), grasp: Math.round(tGrasp), release: Math.round(tRel), land: Math.round(tLand), back: Math.round(tBack) };
      extraT.push(Math.round(tGrasp), Math.round(tRel), Math.round(tLand));
      // the trunk turns to the shelf, leans for the bottle, turns back over the basket
      yawOff.to(t0, t0 + 700, k * 14); yawOff.to(tLift, tLift + 700, k * 3); yawOff.to(tRel, tBack, 0);
      twist.to(t0, t0 + 700, k * 18); twist.to(tLift, tLift + 700, k * 4); twist.to(tRel, tBack, 0);
      lean.to(t0, t0 + 700, 12); lean.to(tLift, tRel - 140, 20); lean.to(tRel, tBack, K.lean);
      lookPts.push({ t: t0 - 300, p: item0.clone() }, { t: tGrasp, p: item0.clone() }, { t: tLift + 300, p: dropPt(tLift).setY(0.8) }, { t: tRel + 250, p: dropPt(tRel).setY(0.65) });
      // the bottle: on the shelf, in the hand, falling, in the basket (the cart's frame)
      const inBasket = (t: number) => fp(pushAt(t), k * 0.06, STROLL_PROPS.cart.basket.yb + I.h / 2 + 0.004, 0.28);
      let relPt: Vector3 | undefined;
      // the casters: their swivel follows their travel (lagging, held when standing)
      const swivel = { l: 0, r: 0 }, lastF: { l?: Vector3; r?: Vector3 } = {};
      let lastT = -1;
      rowOf = (t, g) => {
        const F = pushAt(t);
        let it: Vector3;
        if (t < tGrasp) it = item0.clone();
        else if (t <= tRel) { it = handPoint(g, hs, ITEM_E); relPt = it.clone(); }
        else if (t < tLand) { const u = (t - tRel) / Math.max(1, tLand - tRel); const a = relPt ?? dropPt(tRel); const b = inBasket(t); it = a.clone().lerp(b, u).setY(lerp(a.y, b.y, u * u)); }
        else it = inBasket(t);
        const dist = P.at(t);
        const spin = -(dist / STROLL_PROPS.cart.wheel.r) / DEG;
        for (const sd of ['l', 'r'] as const) {
          const W = STROLL_PROPS.cart.wheel;
          const p = fp(F, k_(sd) * W.front.x, 0, W.front.z);
          const pv = lastF[sd];
          if (pv && t > lastT) {
            const d = p.clone().sub(pv);
            if (d.length() > 0.004 * ((t - lastT) / FRAME_MS)) {
              const x = new Vector3().crossVectors(F.u, F.f).normalize();
              const a = Math.atan2(d.dot(x), d.dot(F.f)) / DEG;
              swivel[sd] += (Math.max(-60, Math.min(60, a)) - swivel[sd]) * 0.35;
            }
          }
          lastF[sd] = p;
        }
        lastT = t;
        return [...[F.o, F.o.clone().add(F.f), F.o.clone().add(F.u), it].flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)]), r3(spin), r3(swivel.l), r3(swivel.r)];
      };
      np = 4;
      // the arc's window
      const sArc0 = K.straight0, sArc1 = K.straight0 + K.arc;
      const tArc = (s: number) => { for (let q = 0; q <= total; q += DT) if (P.at(q) + dH >= s) return q; return total; };
      sev.arc = [Math.round(tArc(sArc0)), Math.round(tArc(sArc1)), r3(segs[1].turn)];
    } else {
      // ---- the stroller: the peek under the canopy, the kerb tip ----
      const Cn = STROLL.stroller.canopy;
      const canopy = new Track(Cn[0]);
      const t0 = stop0 + 100;
      const L = lines[hs];
      const visorG = (aT: () => number): GoalFn => (t) => {
        const F = pushAt(t), a = aT();
        const e = canopyEdge(a, k * 0.1);
        const pt0 = fp(F, e[0], e[1], e[2]);
        const radial = F.u.clone().multiplyScalar(Math.cos(a * DEG)).addScaledVector(F.f, Math.sin(a * DEG));
        const tang = F.f.clone().multiplyScalar(Math.cos(a * DEG)).addScaledVector(F.u, -Math.sin(a * DEG));
        return byPalm(hs, pt0.addScaledVector(radial, 0.024), PALM_PT, tang.clone().addScaledVector(radial, -0.5).normalize(), radial.clone().negate(), 20);
      };
      let tNow = 0;
      const aNow = () => canopy.at(tNow);
      L.hold('bar', t0 - L.t, barG(hs));
      L.move('visor', 750, (t, g) => { tNow = t; return visorG(aNow)(t, g); });
      const tOn = L.t;
      // pulled back (to peek), held, set forward again
      canopy.to(tOn + 80, tOn + 680, Cn[1]);
      canopy.to(tOn + 1500, tOn + 2050, Cn[2]);
      L.hold('visor', 2150, (t, g) => { tNow = t; return visorG(aNow)(t, g); });
      const tOff = L.t;
      L.move('bar', 650, barG(hs));
      L.hold('bar', total - L.t + 1, barG(hs));
      lines[fs].hold('bar', total - lines[fs].t + 1, barG(fs));
      sev.peek = [Math.round(tOn), Math.round(tOff)];
      lean.to(t0, t0 + 700, 30); lean.to(tOff, tOff + 650, K.lean);
      pzOff.to(t0, t0 + 700, 0.05); pzOff.to(tOff, tOff + 650, 0);
      hyOff.to(t0, t0 + 700, -0.015); hyOff.to(tOff, tOff + 650, 0);
      twist.to(t0, t0 + 700, k * 6); twist.to(tOff, tOff + 650, 0);
      const babyAt = (t: number) => fp(pushAt(t), 0, STROLL_PROPS.stroller.bass.yt + 0.03, STROLL_PROPS.stroller.bass.z0 + 0.13);
      lookPts.push({ t: t0 - 200, p: babyAt(t0).add(V(0, 0.1, 0)) }, { t: tOn + 500, p: babyAt(tOn) }, { t: tOn + 1450, p: babyAt(tOn) }, { t: tOff + 300, p: babyAt(tOff).add(V(0, 0.15, 0)) });
      extraT.push(Math.round(tOn), Math.round(tOff));
      // the kerb strip in the second walk: midway between two landings (both feet clear it), the front wheels tipped over it
      // (the kerb strip: placed once the steps are known, below)
      np = 3;
      pendingKerb = { canopy, dH };
    }
  } else {
    // ---- the dog ----
    const D = STROLL.dog;
    P.stand(450);
    const DA = rr(D.walkA), DB = rr(D.walkB);
    const tPull0 = P.t + D.pullAt;
    const tPull1 = tPull0 + D.pullMs;
    const slow = (t: number) => (t < tPull0 || t > tPull1 + 500 ? 1 : t < tPull0 + 500 ? lerp(1, D.slow, ss((t - tPull0) / 500)) : t < tPull1 ? D.slow : lerp(D.slow, 1, ss((t - tPull1) / 500)));
    P.walk(DA, v, slow);
    const sniff0 = P.t;
    P.stand(D.sniffMs);
    const sniff1 = P.t;
    P.walk(DB, v);
    const tStop = P.t;
    // the end: the dog stops beside the walker and sits, looking up; the walker bends and pats it with the leash hand
    const tSit = tStop - 100, tSat = tSit + 600;
    const tBend0 = tStop + 150, tBend1 = tBend0 + 750;
    const patN = 3, patMs = 340;
    const tPat0 = tBend1 + 100, tPat1 = tPat0 + patN * patMs;
    const tUp1 = tPat1 + 700;
    P.stand(tUp1 + D.end - P.t);
    total = P.t;
    sev.walks = P.walks.map((w) => [w.t0, w.t1, r3(w.s1 - w.s0)]);
    swingSide = fs;
    lean.to(0, 500, D.lean);
    lean.to(tPull0 + 200, tPull0 + 600, -6); lean.to(tPull1 - 100, tPull1 + 150, -9); lean.to(tPull1 + 250, tPull1 + 900, D.lean);
    // the leash hand: forward and low by the hip; drawn forward by the pull, the tug back, forward again
    const reachZ = new Track(0.26), reachY = new Track(0.86);
    reachZ.to(tPull0 + 150, tPull0 + 650, 0.47); reachY.to(tPull0 + 150, tPull0 + 650, 0.92);
    reachZ.to(tPull1 - 20, tPull1 + 230, 0.16); reachY.to(tPull1 - 20, tPull1 + 230, 0.96);
    reachZ.to(tPull1 + 450, tPull1 + 1100, 0.26); reachY.to(tPull1 + 450, tPull1 + 1100, 0.86);
    sev.pull = [Math.round(tPull0), Math.round(tPull1)]; sev.tug = Math.round(tPull1 + 100);
    const pelAt = (t: number) => { const c = path.at(P.at(t)); return { x: c.x, z: c.z, yaw: c.yaw }; };
    const leashPt = (t: number) => { const c = pelAt(t); const o = yawV(c.yaw, V(k * 0.21, 0, reachZ.at(t))); return V(c.x + o.x, reachY.at(t), c.z + o.z); };
    const leashG: GoalFn = (t) => {
      const c = pelAt(t);
      const fw = yawV(c.yaw, V(0, 0, 1)), inw = yawV(c.yaw, V(-k, 0, 0));
      const fingers = fw.clone().multiplyScalar(0.55).addScaledVector(V(0, -1, 0), 0.8).normalize();
      return byPalm(hs, leashPt(t), PALM_PT, fingers, inw, 20);
    };
    lines[hs].hold('rest0', 1, (t, g) => byPalm(hs, handPoint(g, hs, PALM_PT).clone(), PALM_PT, V(0, -1, 0.15), V(-k, 0, 0.2), 25));
    lines[hs].move('leash', 600, leashG);
    // (the pat: below)
    // ---- the dog's path: a damped follower of the walker's progress (ahead, out to the leash side), held at the leash's length ----
    const Dg = STROLL_PROPS.dog;
    const aheadT = new Track(D.ahead), outT = new Track(D.out);
    aheadT.to(tPull0, tPull0 + 500, 2.2); aheadT.to(tPull1 - 250, tPull1 + 350, D.ahead);
    const sSniff = P.walks[0].s1 + 1.2;
    spots.push([0, 0, 0, 2]);
    const tEndDog = tStop - 600;
    outT.to(tEndDog, tStop + 200, 0.33);
    const sEnd = P.walks[1].s1 + 0.3;
    const dogT: number[] = [], dogS: number[] = [];
    {
      let sd = D.ahead, vd = 0;
      const om = 4.2;
      for (let t = 0; t <= total + DT; t += DT) {
        let target = P.at(t) + aheadT.at(t);
        if (t >= sniff0 - 1400 && t < sniff1 + 250) target = Math.min(target, sSniff);
        if (t >= tEndDog) target = sEnd;
        const acc = om * om * (target - sd) - 2 * om * vd;
        vd += acc * (DT / 1000);
        vd = Math.max(-0.2, vd);
        sd += vd * (DT / 1000);
        // held by the leash: never farther from the planned hand than its length (less a little)
        const lim = (s: number) => { const c = path.at(s), o = yawV(c.yaw, V(k * outT.at(t), 0, 0)); const p = V(c.x + o.x, 0, c.z + o.z); return dogPose([0, p.x, 0, p.z, p.x + Math.sin(c.yaw * DEG), 0, p.z + Math.cos(c.yaw * DEG), 0, 0, 0, 0, 0, 0, 0, 0, 0]).collar.distanceTo(leashPt(t)); };
        if (lim(sd) > Dg.leash * 0.985) { let lo = P.at(t), hi = sd; for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; if (lim(m) > Dg.leash * 0.985) hi = m; else lo = m; } vd = Math.min(vd, (lo - (dogS.length ? dogS[dogS.length - 1] : lo)) / (DT / 1000)); sd = lo; }
        dogT.push(t); dogS.push(sd);
      }
    }
    const dogSAt = (t: number) => { const q = Math.max(0, Math.min(dogS.length - 1, t / DT)); const i = Math.floor(q); return i >= dogS.length - 1 ? dogS[dogS.length - 1] : lerp(dogS[i], dogS[i + 1], q - i); };
    // the dog's sit at the end (no turn on the spot: its head turns up to the walker)
    const turnY = new Track(0);
    const sitT = new Track(0); sitT.to(tSit, tSat, 1);
    const dropT = new Track(0);
    // the sniff: the head down to the tuft from its arrival, up again as the walker moves on
    let tArrive = sniff0;
    for (let t = sniff0 - 1400; t < sniff1; t += DT) if (Math.abs(dogSAt(t) - sSniff) < 0.04 && dogSAt(t + 300) - dogSAt(t) < 0.02) { tArrive = t; break; }
    dropT.to(tArrive - 100, tArrive + 450, 92); dropT.to(sniff1 + 50, sniff1 + 500, 8);
    dropT.to(tSit, tSat, -12);
    sev.sniff = [Math.round(tArrive), Math.round(sniff1 + 200)]; sev.sit = Math.round(tSat);
    // the dog's rows (its travel, the trot's amplitude, the wag, the head)
    const rows: number[][] = [];
    {
      // (the trot's amplitude stays full: its phase is the dog's own travel, so a paw in stance stands still; a dog
      // standing still stands in its last stride; only the sit draws the paws in)
      let dist = 0, px = NaN, pz = NaN;
      for (let t = 0; t <= total + DT; t += DT) {
        const sd = dogSAt(t);
        const c = path.at(sd);
        const o = yawV(c.yaw, V(k * outT.at(t), 0, 0));
        const x = c.x + o.x, z = c.z + o.z;
        // (a little wander of the heading while it trots)
        const sp = Math.abs(dogSAt(t + 20) - dogSAt(t - 20)) / 0.04;
        const wander = 4 * Math.sin(t / 900) * clamp01(sp / 0.6) * (1 - sitT.at(t));
        const yaw = c.yaw + turnY.at(t) + wander;
        if (!Number.isNaN(px)) {
          const fw = V(Math.sin(yaw * DEG), 0, Math.cos(yaw * DEG));
          // (signed: held back by the leash it steps back)
          dist += (x - px) * fw.x + (z - pz) * fw.z;
        }
        px = x; pz = z;
        const amp = 1;
        const sitting = sitT.at(t);
        const fast = t >= tPat0 - 200 && t <= tPat1 + 400;
        const wag = (fast ? 38 : t >= sev.sniff[0] && t <= sev.sniff[1] ? 16 : 26) * Math.sin((2 * Math.PI * t) / (fast ? 230 : t >= sev.sniff[0] && t <= sev.sniff[1] ? 600 : 330));
        const hTurn = lerp(12 * Math.sin(t / 1300) * (1 - clamp01(dropT.at(t) / 40)), -k * 38, sitting);
        rows.push([t, r5(x), 0, r5(z), r5(x + Math.sin(yaw * DEG)), 0, r5(z + Math.cos(yaw * DEG)), 0, 0, 0, r5(dist), r3(amp * (1 - sitting)), r3(wag), r3(dropT.at(t)), r3(sitting), r3(hTurn)]);
      }
    }
    dogRow = (t) => { const q = Math.max(0, Math.min(rows.length - 1, t / DT)); const i = Math.floor(q); const a = rows[i], b = rows[Math.min(rows.length - 1, i + 1)], u = q - i; return a.map((x, j) => x + (b[j] - x) * u); };
    // (the tuft under the nose at the sniff)
    { const n = dogPose(dogRow((sev.sniff[0] + sev.sniff[1]) / 2)).nose; spots[spots.length - 1] = [r3(n.x), r3(n.z), 0, 2]; }
    // ---- the pat: the walker bends (the trunk forward and turned to the dog, the knees down), the leash hand onto its head, three pats ----
    lean.to(tBend0, tBend1, 40); lean.to(tPat1 + 50, tUp1, D.lean);
    hyOff.to(tBend0, tBend1, -0.12); hyOff.to(tPat1 + 50, tUp1, 0);
    pzOff.to(tBend0, tBend1, -0.03); pzOff.to(tPat1 + 50, tUp1, 0);
    twist.to(tBend0, tBend1, k * 14); twist.to(tPat1 + 50, tUp1, 0);
    yawOff.to(tBend0, tBend1, k * 8); yawOff.to(tPat1 + 50, tUp1, 0);
    const headTop = (t: number) => dogPose(dogRow!(t)).top;
    const patG = (up: (t: number) => number): GoalFn => (t) => {
      const c = pelAt(t);
      const fw = yawV(c.yaw, V(0, 0, 1));
      return byPalm(hs, headTop(t).add(V(0, 0.016 + up(t), 0)), PALM_PT, fw.clone().addScaledVector(V(0, -1, 0), 0.25).normalize(), V(0, -1, 0).addScaledVector(fw, 0.15), 20);
    };
    // (the palm 5 cm over the head between the pats, on it at each pat's middle)
    const patUp = (t: number) => { if (t < tPat0 || t > tPat1) return 0.05; const u = ((t - tPat0) % patMs) / patMs; return 0.05 * (0.5 + 0.5 * Math.cos(2 * Math.PI * u)); };
    const Lh = lines[hs];
    Lh.hold('leash', tBend0 - Lh.t, leashG);
    Lh.move('pat', tBend1 - tBend0 + 80, patG(patUp));
    Lh.hold('pat', tPat1 + 150 - Lh.t, patG(patUp));
    Lh.move('leash', 650, leashG);
    Lh.hold('leash', total - Lh.t + 1, leashG);
    sev.pats = Array.from({ length: patN }, (_, i) => Math.round(tPat0 + (i + 0.5) * patMs));
    for (const x of sev.pats) extraT.push(x);
    // the look: the dog mostly, ahead now and then, the tuft, the dog's head at the pat
    for (let t = 0; t <= total; t += 300) {
      const P0 = dogPose(dogRow(t));
      const c = pelAt(t);
      const ahead = V(c.x, 0.9, c.z).add(yawV(c.yaw, V(0, 0, 4)));
      const wDog = t > tSit ? 1 : 0.45 + 0.35 * Math.sin(t / 1700) ** 2;
      lookPts.push({ t, p: ahead.clone().lerp(P0.head, wDog) });
    }
    rowOf = (t, g) => {
      const r = dogRow!(t);
      const h = handPoint(g, hs, [0.025, 0.075, 0]);
      r[7] = r5(h.x); r[8] = r5(h.y); r[9] = r5(h.z);
      return r.slice(1);
    };
    np = 3;
  }

  // ---------- the steps ----------
  const { steps, land } = walkSteps(C, path, P, K.ts, lead);
  // (the stroller's kerb: between two landings of the second walk near kerbAt into it)
  if (pendingKerb) {
    const { canopy, dH } = pendingKerb;
    const wB = P.walks[1];
    const want = wB.s0 + STROLL.stroller.kerbAt;
    const ls = land.filter((x) => x.t > wB.t0 && x.t < wB.t1 + 800).sort((a, b) => a.at - b.at);
    let best = ls[0], bestD = Infinity;
    for (let i = 0; i + 1 < ls.length; i++) { const d = Math.abs(ls[i].at - want); if (ls[i + 1].at - ls[i].at > 0.4 && d < bestD) { bestD = d; best = ls[i]; } }
    const nx = ls[ls.indexOf(best) + 1] ?? best;
    const sK = (best.at + nx.at) / 2 + 0.055;
    const c = path.at(sK);
    spots.push([r3(c.x), r3(c.z), r3(c.yaw), 1]);
    const S = STROLL_PROPS.stroller, Kb = S.kerb;
    const tAt = (s: number) => { let lo = wB.t0, hi = wB.t1; for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (P.at(m) < s) lo = m; else hi = m; } return (lo + hi) / 2; };
    // the frame's s (the bar's) when the front / rear axle is over the kerb
    const tF0 = tAt(sK - dH - S.front.z - 0.16), tF1 = tAt(sK - dH - S.front.z + 0.12);
    const thT = new Track(0); thT.to(tF0 - 380, tF0, STROLL.stroller.tip); thT.to(tF1, tF1 + 320, 0);
    const sRear = (t: number) => P.at(t) + dH + S.rear.z;
    const lift = (t: number) => { const d = Math.abs(sRear(t) - sK); return d < Kb.d / 2 ? Kb.h : d < Kb.d / 2 + 0.11 ? Kb.h * (0.5 + 0.5 * Math.cos((Math.PI * (d - Kb.d / 2)) / 0.11)) : 0; };
    const tip = (t: number) => ({ th: thT.at(t), lift: lift(t) });
    const base = pushAt;
    pushAt = (t) => {
      const sw = P.at(t);
      const a = path.at(sw + dH), b = path.at(sw + dH + S.front.z);
      const yaw = Math.atan2(b.x - a.x, b.z - a.z) / DEG;
      const tp = tip(t);
      if (!tp.th && !tp.lift) return base(t);
      const f = yawV(yaw, V(0, 0, 1)), u = V(0, 1, 0);
      const o = V(a.x, S.bar.y, a.z);
      const A = V(a.x, S.rear.r, a.z).addScaledVector(f, S.rear.z);
      const x = new Vector3().crossVectors(u, f).normalize();
      const q = new Quaternion().setFromAxisAngle(x, -tp.th * DEG);
      const o2 = o.clone().sub(A).applyQuaternion(q).add(A);
      o2.y += tp.lift;
      return { o: o2, f: f.clone().applyQuaternion(q), u: u.clone().applyQuaternion(q) };
    };
    sev.tip = [Math.round(tF0 - 380), Math.round(tF1 + 320)];
    rowOf = (t) => {
      const F = pushAt(t);
      const dist = P.at(t);
      return [...[F.o, F.o.clone().add(F.f), F.o.clone().add(F.u)].flatMap((p) => [r5(p.x), r5(p.y), r5(p.z)]), r3(-(dist / S.rear.r) / DEG), r3(-(dist / S.front.r) / DEG), r3(canopy.at(t))];
    };
  }
  // the gaze ahead along the path (pushing) unless the program looks elsewhere
  if (pushKind) {
    const own = lookPts.slice();
    lookPts.length = 0;
    for (let t = 0; t <= total; t += 300) {
      const c = path.at(P.at(t) + 3.2);
      lookPts.push({ t, p: V(c.x, 0.7, c.z) });
    }
    // (the program's own looks replace the path's in their span)
    if (own.length) {
      const a = own[0].t - 300, b = own[own.length - 1].t + 400;
      for (let i = lookPts.length - 1; i >= 0; i--) if (lookPts[i].t > a && lookPts[i].t < b) lookPts.splice(i, 1);
      lookPts.push(...own);
    }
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
  lookPts.sort((a, b) => a.t - b.t);
  const lookAtT = (t: number): Vector3 | undefined => {
    if (!lookPts.length) return undefined;
    let i = 0;
    for (let q = 0; q < lookPts.length; q++) if (lookPts[q].t <= t) i = q;
    const a = lookPts[i], b = lookPts[i + 1];
    if (b) return a.p.clone().lerp(b.p, ss((t - a.t) / Math.max(1, b.t - a.t)));
    return a.p.clone();
  };
  const feet = feetOf(C, steps);
  // the bob and the sway: per swing, the pelvis up over the stance leg and out over the stance foot
  const swings = steps.map((st) => ({ t0: st.t0, t1: st.t1, stance: other(st.s) }));
  const gaitAt = (t: number) => {
    let bob = 0, sway = 0;
    for (const w of swings) if (t > w.t0 && t < w.t1) { const u = (t - w.t0) / (w.t1 - w.t0); bob += Math.sin(Math.PI * u); sway += k_(w.stance) * Math.sin(Math.PI * u); }
    return { bob, sway };
  };
  const vMax = v;
  const walkW = (t: number) => clamp01(P.speed(t) / (0.6 * vMax));
  const times = new Set<number>();
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  for (let i = 0; i <= nF; i++) times.add(Math.round(Math.min(total, i * FRAME_MS)));
  for (const x of extraT) if (x > 0 && x < total) times.add(x);
  const ts = [...times].sort((a, b) => a - b);
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const path0: number[][] = [];
  for (const [i, tt] of ts.entries()) {
    const s = P.at(tt);
    const c = path.at(s);
    const yaw = c.yaw + yawOff.at(tt);
    const lv = lean.at(tt);
    const ww = walkW(tt);
    const gt = gaitAt(tt);
    const lat = yawV(c.yaw, V(1, 0, 0));
    const fw = yawV(c.yaw, V(0, 0, 1));
    const sw = STROLL.sway * gt.sway;
    const look = lookAtT(tt);
    // the free arm's swing (the dog walk): forward with the other leg
    const arms: { l: ArmDir; r: ArmDir } = { l: REST, r: REST };
    if (swingSide) {
      const a = feet.spot(swingSide, tt), b = feet.spot(other(swingSide), tt);
      const d = ((b.x - a.x) * fw.x + (b.z - a.z) * fw.z) / 0.6;
      const q = Math.max(-1, Math.min(1, d)) * ww;
      arms[swingSide] = { kind: 'dir', upper: [0.07, -1, -0.02 + 0.3 * q], fore: [0.06, -1, 0.3 + 0.45 * q] };
    }
    const F: DFrame = {
      px: c.x + lat.x * sw + fw.x * (pzOff.at(tt) - 0.0022 * lv), pz: c.z + lat.z * sw + fw.z * (pzOff.at(tt) - 0.0022 * lv),
      hy: C.hyStand - 0.012 - STROLL.dip * ww + STROLL.bob * gt.bob * ww + hyOff.at(tt),
      yaw, lean: lv, twist: twist.at(tt), legs: feet.at(tt), arms, ...(look ? { look: { pt: look, w: lw.at(tt) } } : {}),
    };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    const rootL = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    for (const sd of [hs, fs] as const) {
      if (!lines[sd].segs.length) continue;
      const w = lineW[sd].at(tt);
      if (w <= 0.001) { prevWrist[sd] = undefined; continue; }
      g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        const key = `${sd}:${name}`;
        let cg = grips.get(key);
        if (!cg) { cg = bestGrip(j, rootL, loc(goal)); grips.set(key, cg); }
        return gripped(goal, cg);
      };
      const at0 = lines[sd].at(tt, g, fix);
      const goal = loc(at0.goal);
      let r = solveGoal(j, rootL, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, rootL, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = w >= 0.999 ? (r.arm[nm] as Euler) : slerpE(j[nm], r.arm[nm] as Euler, ss(w));
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (!at0.moving && w >= 0.999) e = Math.max(Number.isNaN(e) ? 0 : e, Math.round(r.err * 10000) / 10000);
    }
    addHead(j, { pitch: pitchH.at(tt) });
    let out = j;
    if (tt < 450) {
      out = { ...j } as JointPose;
      const w = ss(tt / 450);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: tt, joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === ts.length - 1 ? 'pose' : 'hold' });
    errs.push(e);
    const gOut = fkFull(out, root);
    path0.push([Math.round(tt), ...rowOf(tt, gOut)]);
  }
  held.push({ object: kind === 'dog' ? 'dog' : kind, side: hs, t0: 0, t1: -1, stroll: { kind, path: path0, np, spots } });
  const ev: HandToolEvents = { pushes: [], strokeLen: [], steps: steps.map((st) => [st.t0, st.t1] as [number, number]), strikes: [], down: [], stroll: sev };
  return { keys, durationMs: Math.round(total), beatMs, held, events: ev, err: errs };
}

/** The run's events shifted into the clip (absolute ms). */
export function strollClipEvents(e: StrollEvents, sh: (x: number) => number): StrollEvents {
  const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
  return {
    walks: e.walks.map((w) => [sh(w[0]), sh(w[1]), w[2]]),
    ...(e.arc ? { arc: [sh(e.arc[0]), sh(e.arc[1]), e.arc[2]] as [number, number, number] } : {}),
    ...(e.pick ? { pick: { off: sh(e.pick.off), grasp: sh(e.pick.grasp), release: sh(e.pick.release), land: sh(e.pick.land), back: sh(e.pick.back) } } : {}),
    ...(e.peek ? { peek: w2(e.peek) } : {}), ...(e.tip ? { tip: w2(e.tip) } : {}),
    ...(e.pull ? { pull: w2(e.pull) } : {}), ...(e.tug !== undefined ? { tug: sh(e.tug) } : {}), ...(e.sniff ? { sniff: w2(e.sniff) } : {}),
    ...(e.sit !== undefined ? { sit: sh(e.sit) } : {}), ...(e.pats ? { pats: e.pats.map(sh) } : {}),
  };
}
