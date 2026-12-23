// Household chores (docs/chores.md): "wash the dishes" (and "do the dishes"), "iron a shirt", "fold laundry" (and "do
// the laundry") and "water the plants" are staged for the whole clip, solved per frame, with the furniture drawn in
// front (props.ts CHORE_PROPS: a sink counter with a basin, a tap and a dish rack; an ironing board with a shirt on it;
// a folding counter with a basket of clean laundry and a stack of folded shirts; two potted plants on low stands) and
// the things in the hands (props.ts CHORE_HAND: a plate and a sponge, an iron, a watering can, the shirt).
//
// Why (audit 1223g, out/audit-1223g, out/chores/before seeds 5301-5306): nothing put a sink, a board, a table or a
// plant in front of the body, so the router picked the nearest held poses. "wash the dishes" and "iron a shirt" were a
// forward lean with reach_forward arms held still; "fold laundry" reached and then crossed the arms; "water the plants"
// held one arm out straight. No plate, no scrub, no stroke, no cloth and no pour: a held pose cannot scrub or fold.
//
// The body is solved per frame on the fall pass's body model (door.ts solveDoorFrame: fall.solveBody with the feet
// planted, or stepping along to the second plant, the trunk leaning / turning; the head aimed at the work), the hands
// on top through table.ts's grip solve (solveGoal / bestGrip: a point of the held thing on its target, the grip rolled
// about the thing's axis, the elbow's swivel searched, the miss fed back):
//   - dishes: the free hand takes the top plate of the stack by its rim, holds it up over the basin while the sponge
//     scrubs circles on it (~1.7 rev/s), turns it under the running tap with the sponge wiping, and stands it in the
//     rack; 2 plates (3 in a long clip);
//   - iron: the iron glides along the board in long strokes (~0.15 m each way, a stroke every ~0.75 s) drifting across
//     the width, the free hand smoothing the cloth beside it; halfway the iron is lifted and the free hand pulls the
//     shirt along the board, then the strokes go on;
//   - fold: the free hand pulls a shirt out of the basket by a shoulder, the other takes the other shoulder, a shake,
//     laid flat (collar near), the sides folded in one at a time, folded in half, patted, and slid onto the stack;
//   - water: the can lifted by its top handle, the rose over the first pot, tipped ~52 deg to pour for ~2 s, back
//     upright, two side steps to the second plant, the second pour.
// No mocap; ordinary household timings. Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { eulerToQuat, fkFull, quatToEuler, type FkResult, type JointPose } from './skeleton.js';
import { ctxOf } from './ball.js';
import type { ArmDir } from './fall.js';
import { addHead, feetOf, footSpot, pelvisOf, solveDoorFrame, type DFrame, type Step } from './door.js';
import { HandLine, Track, bestGrip, byDir, byPalm, gripped, solveGoal, type Goal, type GoalFn, type Grip } from './table.js';
import { PALM_PT, type HandPt } from './groom.js';
import { CHORE_HAND, CHORE_PROPS, CLOTH_COLS, SHIRT_HINGE, rackPlate, stackPlate } from './props.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_CHORES=0). */
export const CHORE_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_CHORES !== '0' };

export type ChoreKind = 'dishes' | 'iron' | 'fold' | 'water';
export interface ChoreSpec {
  kind: ChoreKind;
  /** The working hand (the sponge, the iron, the can; folding: the hand that carries the shirt to the stack). */
  side: 'l' | 'r';
}

// ---------- words ----------
const DISH_W = /\b(?:wash|washes|washing|washed|do|does|doing|did|clean|cleans|cleaning|cleaned|scrub|scrubs|scrubbing|scrubbed|rins(?:e|es|ing|ed))\s+(?:up\s+)?(?:the |some |all the |a |your |his |her |their |my |our )?(?:dirty )?(?:dishes|plates?|dish)\b|\bdish ?washing\b|\b(?:do|does|doing|did) the washing[- ]up\b/;
const IRON_W = /\biron(?:s|ed|ing)?\s+(?:a |an |the |my |his |her |their |your |some |our )?(?:\w+ )?(?:shirts?|clothes|clothing|laundry|pants|trousers|dress(?:es)?|blouses?|sheets?|tablecloth|napkins?|skirts?|garments?|uniform|collar)\b|\b(?:do|does|doing|did) (?:the |some )?ironing\b|\bironing (?:a |the |some )?(?:shirts?|clothes|board)\b|\bpress(?:es|ed|ing)? (?:a |the |my |his |her |their |your )?(?:shirt|trousers|pants)\b/;
const NOT_IRON = /\biron(?:s|ed|ing)? out\b|\biron man\b|\bpump(?:s|ed|ing)? iron\b|\biron (?:fist|will|curtain|age|grip|lung)\b/;
const FOLD_W = /\bfold(?:s|ed|ing)?\s+(?:up\s+)?(?:the |some |a |my |his |her |their |your |our )?(?:clean )?(?:laundry|clothes|clothing|shirts?|t-?shirts?|tees?|towels?|sweaters?|washing|pants|trousers|jeans)\b|\b(?:do|does|doing|did) (?:the |some |my |his |her |their |your |our )?laundry\b|\blaundry[- ]folding\b/;
const NOT_FOLD = /\bfold(?:s|ed|ing)? under\b|\bdirty laundry\b|\blaundry list\b/;
const WATER_W = /\bwater(?:s|ed|ing)?\s+(?:the |some |a |my |his |her |their |your |our |all the )?(?:\w+ )?(?:plants?|flowers?|garden|pots?|houseplants?|seedlings?|herbs?|tomatoes|roses|ferns?|flowerbeds?|succulents?)\b|\bwatering can\b/;
/** Moving / seated prompts, a machine (the washer, the dishwasher): left to the router. */
const NOT_CHORE = /\bwalk\w*|\brun(?:s|ning)?\b|\bjump\w*|\bdanc\w*|\bsit(?:s|ting)?\b|\bseated\b|\bmachine\b|\bdish ?washer\b|\bwasher\b|\bdryer\b/;

/** The chore a prompt names, or undefined (look-alikes: "air your dirty laundry", "iron out the details", "fold under pressure", "water the horses", "dish out", "wash your hands"). */
export function choreOf(text: string, hand?: string): ChoreSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim() || NOT_CHORE.test(s)) return undefined;
  const hits: [ChoreKind, number][] = [];
  const at = (re: RegExp) => { const m = s.match(re); return m ? m.index ?? 0 : -1; };
  const add = (k: ChoreKind, i: number) => { if (i >= 0) hits.push([k, i]); };
  add('dishes', at(DISH_W));
  if (!NOT_IRON.test(s)) add('iron', at(IRON_W));
  if (!NOT_FOLD.test(s)) add('fold', at(FOLD_W));
  add('water', at(WATER_W));
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  const side: 'l' | 'r' = /\bleft[- ]hand(?:ed)?\b|\b(?:with|in) (?:the |your |his |her |their |my )?left\b/.test(s) || hand === 'left' ? 'l' : 'r';
  return { kind: hits[0][0], side };
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface ChoreBeat { beatIndex: number; budgetMs?: number }
export interface ChoreRun { spec: ChoreSpec; beats: ChoreBeat[] }

/** The chore run: every beat of the clip (the prompt names the chore; it is the whole clip, as a table task). */
export function choreRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): ChoreRun | undefined {
  if (!CHORE_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const hand = d.beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right');
  const spec = choreOf(d.prompt, /\bleft\b/.test((d.prompt ?? '').toLowerCase()) ? hand : undefined);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function choreParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}
/** The furniture of a chore (props.ts choreSeatObject). */
export const choreSeatOf = (k: ChoreKind) => (k === 'dishes' ? 'sink' : k === 'iron' ? 'ironing' : k === 'fold' ? 'laundry' : 'plants');

// ---------- numbers ----------
/**
 * Timing and amplitudes (ms, Hz, m, deg). Dishes: per plate a reach and grip, a lift, ~1.9 s of scrubbing at ~1.7
 * rev/s on a ~4 cm circle, ~1 s under the tap, into the rack. Iron: a stroke each way every ~0.75 s, ~0.15 m out from
 * the middle, drifting ~4.5 cm across the board; the free hand smoothing at ~0.6 Hz. Fold: out of the basket, a shake,
 * laid, two side folds (lifted over to ~130 deg and let go), the half fold, a pat, onto the stack. Water: lift, tip
 * ~52 deg, pour ~1.7-2.1 s, upright, two side steps of 0.45 m.
 */
export const CHORES = {
  blendIn: 450,
  dishes: { first: 520, pick: 600, grab: 170, lift: 420, toScrub: 520, scrub: 1750, hz: 1.7, r: 0.038, toRinse: 480, rinse: 950, rinseHz: 1.0, rinseR: 0.045, toRack: 650, place: 180, out: 340, lean: 15 },
  iron: { period: 1500, amp: 0.13, drift: 0.035, driftMs: 5200, smoothMs: 1650, smooth: 0.05, lift: 0.1, tilt: 16, shift: 0.14, lean: 15, strokes: [3, 4] as const },
  fold: { reach: 650, pull: 700, join: 450, shake: 480, lay: [460, 480] as const, smooth: 520, side: 700, flop: 260, away: 300, half: 760, pat: 520, carry: 900, set: 380, lean: 20 },
  water: { lift: 650, tilt: 500, pour: [1700, 2100] as const, untilt: 420, lower: 520, step: 520, stride: 0.45, tiltDeg: 52, lean: 12 },
};

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const k_ = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** A goal from the hand's own axes: the palm normal `n` (out of the palm) and the thumb side `z` (the fingers follow). */
function frameGoal(s: 'l' | 'r', pt: Vector3, e: HandPt, n: Vector3, z: Vector3, sw = 20): Goal {
  const N = n.clone().normalize();
  const Z = z.clone().addScaledVector(N, -z.dot(N)).normalize();
  const f = s === 'l' ? new Vector3().crossVectors(Z, N) : new Vector3().crossVectors(N, Z);
  return { side: s, pt, e, fingers: f.normalize(), palm: N, sw };
}
/** A goal from the fingers' direction `f` and the thumb side `z` (the palm follows): a fist round a handle the thing hangs from. */
function fzGoal(s: 'l' | 'r', pt: Vector3, e: HandPt, f: Vector3, z: Vector3, sw = 20): Goal {
  const Fv = f.clone().normalize();
  const Z = z.clone().addScaledVector(Fv, -z.dot(Fv)).normalize();
  const n = s === 'l' ? new Vector3().crossVectors(Fv, Z) : new Vector3().crossVectors(Z, Fv);
  return { side: s, pt, e, fingers: Fv, palm: n.normalize(), sw };
}
const rotAbout = (v: Vector3, axis: Vector3, deg: number) => v.clone().applyQuaternion(new Quaternion().setFromAxisAngle(axis.clone().normalize(), (deg * Math.PI) / 180));

// ---------- the routine ----------
export interface ChoreKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface ChoreHeldRec { object: 'plate' | 'sponge' | 'iron' | 'can' | 'shirt'; side: 'l' | 'r'; t0: number; t1: number; racked?: boolean; cloth?: { path: [number, ...number[]][]; lay: [number, number, number]; to: [number, number, number]; first: 'l' | 'r' }; pour?: { on: [number, number][]; floor: number } }
export interface ChoreEvents {
  /** Iron: the stroke reversals' times; dishes: the scrub circles (count). */
  strokes: number[]; circles: number;
  scrub: [number, number][]; rinse: [number, number][]; plates: [number, number][];
  pours: [number, number][]; steps: [number, number][];
  /** Fold: each fold's window (side / side / half), the shake, the shirt on the stack. */
  folds: { kind: 'side' | 'half'; t0: number; t1: number }[]; shake?: [number, number]; stacked?: number;
  /** Iron: the shirt's shift along the board. */
  shift?: [number, number];
}
export interface ChoreRoutine {
  keys: ChoreKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** The furniture (run frame: origin under the start pelvis) and its animation (props.ts ChoreSeatLike, ms from the run's start). */
  seat: { kind: string; h: number; chore: { m: 1 | -1; plates?: [number, number][]; pre?: number; tap?: [number, number][]; shift?: [number, number][]; pots?: [number, number][] } };
  held: ChoreHeldRec[];
  events: ChoreEvents;
  /** Per key: the working hand's effector miss (m) where it holds its target (NaN = moving). */
  err: number[];
}
export interface ChoreInput { run: ChoreRun; from: JointPose; rest: JointPose; seed?: number }

export function choreRoutine(inp: ChoreInput): ChoreRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 4513);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const budget = run.beats.reduce((s, b) => s + (b.budgetMs ?? 1500), 0);
  const s = spec.side, k = k_(s), fs = other(s);
  /** The free hand's side (+X = the left): the rack / basket / board's tip are there. */
  const m = (-k) as 1 | -1;
  const C = ctxOf(rest);
  const lines: Record<'l' | 'r', HandLine> = { l: new HandLine(), r: new HandLine() };
  const lean = new Track(0), twist = new Track(0), pitch = new Track(0), lw = new Track(0.8);
  const lookPts: { t: number; p: Vector3 }[] = [];
  const steps: Step[] = [];
  const held: ChoreHeldRec[] = [];
  const ev: ChoreEvents = { strokes: [], circles: 0, scrub: [], rinse: [], plates: [], pours: [], steps: [], folds: [] };
  const seat: ChoreRoutine['seat'] = { kind: choreSeatOf(spec.kind), h: 0, chore: { m } };
  /** Per-frame samplers filled by the program (the shirt's state, the can's tilt). */
  let clothCols: Record<(typeof CLOTH_COLS)[number], Track> | undefined;
  let tiltT: Track | undefined;
  let total = 0;

  if (spec.kind === 'dishes') {
    // ---- the plates: off the stack by the rim, up over the basin, scrubbed, rinsed under the tap, into the rack ----
    const S = CHORE_PROPS.sink, P = CHORES.dishes, PL = CHORE_HAND.plate.c, SP = CHORE_HAND.sponge;
    seat.h = S.top;
    const n = budget >= 9000 ? 3 : 2, pre = 1;
    const bx = m * S.basin.x;
    const tapOut = V(bx, S.top + S.tap.h - 0.05, S.near + S.tap.z - S.tap.reach);
    lean.to(0, 1, P.lean);
    const plateG = (c: Vector3, N: Vector3, hint: Vector3): Goal => byDir(fs, c, PL, [0, 0, 1], N, hint, 20);
    const up = V(0, 1, 0);
    const pickC = (i: number) => stackPlate(m, i, n).clone();
    const scrubC = V(bx + m * 0.07, S.top + 0.21, 0.44), scrubN = V(-m * 0.15, 0.5, -0.85).normalize();
    const rinseAt = (t: number, t0: number) => {
      const c = tapOut.clone().add(V(m * 0.03, -0.17, -0.015));
      const N = rotAbout(V(-m * 0.1, 0.78, -0.62).normalize(), up, 16 * Math.sin((2 * Math.PI * (t - t0)) / 1250));
      return { c, N };
    };
    const rackC = (i: number) => rackPlate(m, pre + i).clone(), rackN = V(-m, 0, 0);
    /** The sponge's face on the plate's face, on a circle of radius r about its centre. */
    const spongeOn = (c: Vector3, N: Vector3, ph: number, r: number): Goal => {
      const a = new Vector3().crossVectors(N, up).normalize(), b = new Vector3().crossVectors(a, N).normalize();
      const pt = c.clone().addScaledVector(N, 0.004).addScaledVector(a, r * Math.cos(ph)).addScaledVector(b, r * Math.sin(ph));
      return byDir(s, pt, SP.face, [1, 0, 0], N.clone().negate(), b, 25);
    };
    const wait: GoalFn = () => byPalm(s, V(bx - m * 0.2, S.top + 0.004, S.near + 0.09), SP.face, V(m * 0.25, -0.15, 1), V(0, -1, 0.05), 25);
    const L = lines[fs], Sg = lines[s];
    L.hold('start@pick0', 1, () => plateG(pickC(0).add(V(0, 0.09, -0.05)), up, V(0, 0, 1)));
    Sg.hold('wait', 1, wait);
    seat.chore.plates = []; seat.chore.pre = pre; seat.chore.tap = [];
    for (let i = 0; i < n; i++) {
      const pk = pickC(i);
      L.move(`pick${i}`, i === 0 ? P.first : P.pick, () => plateG(pk, up, V(0, 0, 1)), P.grab);
      const tPick = L.t;
      lookPts.push({ t: Math.max(0, tPick - (i === 0 ? P.first : P.pick) - P.grab), p: pk.clone() });
      twist.to(Math.max(0, tPick - P.grab - 400), tPick - P.grab, m * 10);
      L.move(`lift${i}@scrub${i}`, P.lift, () => plateG(pk.clone().add(V(-m * 0.04, 0.12, 0.02)), V(-m * 0.05, 0.85, -0.5).normalize(), V(0, 1, 0)));
      L.move(`scrub${i}`, P.toScrub, () => plateG(scrubC, scrubN, V(0, 1, 0)));
      const tS = L.t;
      twist.to(tPick, tS, 0);
      L.hold(`scrub${i}`, P.scrub, () => plateG(scrubC, scrubN, V(0, 1, 0)));
      lookPts.push({ t: tS - 250, p: scrubC.clone() });
      // the sponge: waits on the counter, comes to the plate as it arrives, scrubs, follows it to the tap
      if (tS - 320 > Sg.t) Sg.hold('wait', tS - 320 - Sg.t, wait);
      Sg.move(`scrub${i}s`, 320, () => spongeOn(scrubC, scrubN, 0, P.r));
      Sg.hold(`scrub${i}s`, P.scrub, (t) => spongeOn(scrubC, scrubN, (2 * Math.PI * P.hz * (t - tS)) / 1000, P.r));
      ev.scrub.push([Math.round(tS), Math.round(tS + P.scrub)]);
      ev.circles += (P.hz * P.scrub) / 1000;
      L.move(`rinse${i}`, P.toRinse, (t) => { const q = rinseAt(t, t); return plateG(q.c, q.N, V(0, 1, 0)); });
      const tR = L.t;
      L.hold(`rinse${i}`, P.rinse, (t) => { const q = rinseAt(t, tR); return plateG(q.c, q.N, V(0, 1, 0)); });
      Sg.move(`rinse${i}s`, P.toRinse, () => { const q = rinseAt(tR, tR); return spongeOn(q.c, q.N, 0, P.rinseR); });
      Sg.hold(`rinse${i}s`, P.rinse, (t) => { const q = rinseAt(t, tR); return spongeOn(q.c, q.N, (2 * Math.PI * P.rinseHz * (t - tR)) / 1000, P.rinseR); });
      ev.rinse.push([Math.round(tR), Math.round(tR + P.rinse)]);
      seat.chore.tap.push([Math.round(tR - 120), Math.round(tR + P.rinse + 80)]);
      lookPts.push({ t: tR - 200, p: rinseAt(tR, tR).c });
      twist.to(tR, tR + P.rinse, -m * 3);
      Sg.move('wait', 480, wait);
      const rc = rackC(i);
      L.move(`rack${i}`, P.toRack, () => plateG(rc, rackN, V(0, -0.4, 0.9)), P.place);
      const tRack = L.t;
      twist.to(tR + P.rinse, tRack - P.place, m * 12);
      lookPts.push({ t: tRack - P.place - P.toRack + 150, p: rc.clone() });
      L.move(`out${i}@rack${i}`, P.out, () => plateG(rc.clone().add(V(0, 0.07, -0.1)), rackN, V(0, -0.4, 0.9)));
      seat.chore.plates.push([Math.round(tPick), Math.round(tRack)]);
      held.push({ object: 'plate', side: fs, t0: Math.round(tPick), t1: Math.round(tRack), racked: true });
      ev.plates.push([Math.round(tPick), Math.round(tRack)]);
    }
    total = Math.round(L.t + 600);
    twist.to(L.t, total, 0);
    lookPts.push({ t: L.t, p: scrubC.clone().add(V(0, -0.05, 0.05)) });
    if (Sg.t < total) Sg.hold('wait', total - Sg.t, wait);
    lw.to(0, 1, 0.8);
    held.push({ object: 'sponge', side: s, t0: 0, t1: -1 });
  } else if (spec.kind === 'iron') {
    // ---- the iron in long strokes along the board, the free hand smoothing; the iron lifted and the shirt pulled along ----
    const B = CHORE_PROPS.board, P = CHORES.iron, IR = CHORE_HAND.iron;
    seat.h = B.top;
    const top = B.top + 0.007;
    const xc = -m * 0.12, zc = B.z - 0.025;
    lean.to(0, 1, P.lean);
    twist.to(0, 1, -m * 4);
    const ironG = (pt: Vector3, yaw: number, tilt: number): Goal => {
      const tipY = rotAbout(V(m, 0, 0), V(0, 1, 0), yaw);
      const a = (tilt * Math.PI) / 180;
      const tip = tipY.clone().multiplyScalar(Math.cos(a)).add(V(0, Math.sin(a), 0));
      const upv = V(0, Math.cos(a), 0).addScaledVector(tipY, -Math.sin(a));
      return frameGoal(s, pt, IR.sole, upv.negate(), tip, 25);
    };
    /** The sole's centre on its stroke at t (phase from t0): out and back along the board, drifting across it. */
    const stroke = (t: number, t0: number): Goal => {
      const u = (2 * Math.PI * (t - t0)) / P.period;
      return ironG(V(xc - m * P.amp * Math.cos(u), top, zc + P.drift * Math.sin((2 * Math.PI * t) / P.driftMs)), -m * 22 + 5 * Math.sin((2 * Math.PI * t) / 2300), 0);
    };
    const smoothAt = (t: number): Goal => {
      const u = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / P.smoothMs);
      return byPalm(fs, V(m * (0.31 + P.smooth * u), top + 0.012, zc + 0.03 * Math.sin((2 * Math.PI * t) / 2900)), PALM_PT, V(m * 0.35, -0.12, 1), V(0, -1, 0.05), 25);
    };
    const nA = P.strokes[0] + (R() < 0.5 ? 0 : 1) - 2, nB = P.strokes[0];
    const tSh = nA * P.period + P.period;
    const hs = lines[s], ho = lines[fs];
    hs.hold('stroke', tSh, (t) => stroke(t, 0));
    for (let t = P.period / 2; t < tSh; t += P.period / 2) ev.strokes.push(Math.round(t));
    ho.hold('smooth', tSh, (t) => smoothAt(t));
    // the shift: the iron up and back on its heel, the free hand pinches the shirt's near edge and pulls it along
    const liftAt = V(xc - m * (P.amp + 0.02), top + P.lift, zc - 0.02);
    hs.move('up', 380, () => ironG(liftAt, -m * 22, P.tilt));
    const grabAt = V(m * 0.33, top + 0.008, B.z - B.w / 2 + 0.035);
    const pinch: Goal['e'] = [...CHORE_HAND.pinch] as HandPt;
    const pinchG = (pt: Vector3) => byPalm(fs, pt, pinch, V(m * 0.2, -0.55, 0.8), V(0, -1, 0.15), 25);
    ho.move('grab', 420, () => pinchG(grabAt), 160);
    const tPull = ho.t;
    ho.move('pull@grab', 680, () => pinchG(grabAt.clone().add(V(m * P.shift, 0.012, 0))), 140);
    const tRel = ho.t;
    ho.move('smooth', 380, (t) => smoothAt(t));
    seat.chore.shift = [[0, 0], [Math.round(tPull), 0]];
    for (let q = 1; q <= 8; q++) seat.chore.shift.push([Math.round(tPull + (680 * q) / 8), r3(P.shift * ss(q / 8))]);
    ev.shift = [Math.round(tSh), Math.round(tRel)];
    const tDown0 = tRel + 120;
    if (tDown0 > hs.t) hs.hold('up', tDown0 - hs.t, () => ironG(liftAt, -m * 22, P.tilt));
    // back down onto the cloth where the stroke picks up (its phase carried on from the first run)
    const t0b = tDown0 + 380;
    hs.move('stroke', 380, (t) => stroke(t, t0b - 0));
    const tEnd = t0b + nB * P.period;
    hs.hold('stroke', tEnd - t0b, (t) => stroke(t, t0b));
    for (let t = t0b + P.period / 2; t < tEnd; t += P.period / 2) ev.strokes.push(Math.round(t));
    total = Math.round(tEnd + 500);
    hs.hold('stroke', total - hs.t, (t) => stroke(t, t0b));
    if (ho.t < total) ho.hold('smooth', total - ho.t, (t) => smoothAt(t));
    lookPts.push({ t: 0, p: V(xc, top, zc) }, { t: tSh - 100, p: grabAt.clone().add(V(m * 0.05, 0, 0.05)) }, { t: tRel + 100, p: V(xc, top, zc) });
    pitch.to(0, 1, 4);
    lw.to(0, 1, 0.75);
    held.push({ object: 'iron', side: s, t0: 0, t1: -1 });
  } else if (spec.kind === 'fold') {
    // ---- a shirt out of the basket, shaken, laid, the sides in, in half, patted, onto the stack ----
    const Lt = CHORE_PROPS.laundry, Sh = CHORE_PROPS.shirt, P = CHORES.fold, St = Lt.stack;
    seat.h = Lt.top;
    const top = Lt.top, t1 = Sh.t;
    const O = V(m * Lt.spot.x, top + 0.003, Lt.spot.z);
    /** A shirt-local point (+X its left, -Y toward the hem, +Z up off the table) on the table. */
    const W = (lx: number, ly: number, lz = 0) => V(O.x + lx, O.y + lz, O.z - ly);
    const cols = Object.fromEntries(CLOTH_COLS.map((c) => [c, new Track(c === 'hand' ? 1 : c === 'one' ? 1 : c === 'bunch' ? 1 : 0)])) as Record<(typeof CLOTH_COLS)[number], Track>;
    clothCols = cols;
    const G = Sh.grip, hx = SHIRT_HINGE.x, hy = SHIRT_HINGE.y;
    const pinch: HandPt = [...CHORE_HAND.pinch] as HandPt;
    const pin = (sd: 'l' | 'r', pt: Vector3, fingers: Vector3, palm: Vector3) => byPalm(sd, pt, pinch, fingers, palm, 25);
    const hangAt = (sd: 'l' | 'r', dy = 0) => V(k_(sd) * G, 1.38 + dy, 0.17);
    const hangG = (sd: 'l' | 'r', dy = 0) => pin(sd, hangAt(sd, dy), V(-k_(sd) * 0.15, 0.85, 0.3), V(0, -0.15, 1));
    const restOn = (sd: 'l' | 'r'): GoalFn => () => byPalm(sd, V(k_(sd) * 0.2, top + 0.02, Lt.near + 0.07), PALM_PT, V(-k_(sd) * 0.2, -0.2, 1), V(0, -1, 0.05), 25);
    const hf = lines[fs], hw = lines[s];
    // the free hand into the basket, out with the shirt by a shoulder, up in front
    const basket = V(m * (Lt.basket.x - 0.05), top + 0.08, Lt.basket.z);
    hf.hold('reach@grab', 1, () => pin(fs, basket.clone().add(V(0, 0.08, -0.04)), V(-m * 0.3, -0.6, 0.7), V(0, -1, 0.1)));
    hw.hold('rest', 1, restOn(s));
    lean.to(0, 1, 8);
    twist.to(0, P.reach, m * 18);
    hf.move('grab', P.reach, () => pin(fs, basket, V(-m * 0.3, -0.6, 0.7), V(0, -1, 0.1)), 120);
    const tGrab = hf.t;
    lookPts.push({ t: 0, p: basket.clone() });
    // (out of the basket: the shirt hangs from the one hand, bunched, and unfurls as it comes up)
    hf.move('hang', P.pull, () => hangG(fs));
    cols.bunch.to(tGrab, tGrab + P.pull, 0.35);
    twist.to(tGrab, tGrab + P.pull, 0);
    lean.to(tGrab, tGrab + P.pull, 4);
    lookPts.push({ t: tGrab + 200, p: V(0, 1.2, 0.3) });
    const tUp = hf.t;
    if (tUp - P.join + 150 > hw.t) hw.hold('rest', tUp - P.join + 150 - hw.t, restOn(s));
    hw.move('hang', P.join, () => hangG(s));
    const tJoin = hw.t;
    if (tJoin > hf.t) hf.hold('hang', tJoin - hf.t, () => hangG(fs));
    cols.one.to(tJoin - 150, tJoin, 0);
    cols.bunch.to(tJoin - 200, tJoin, 0);
    // the shake: a quick lift and snap down
    const shakeDy = (t: number) => { const u = clamp01((t - tJoin) / P.shake); return 0.06 * Math.sin(2 * Math.PI * u) * (1 - u) - 0.03 * Math.sin(Math.PI * u); };
    for (const sd of [fs, s] as const) lines[sd].hold('hang', P.shake, (t) => hangG(sd, shakeDy(t)));
    cols.shake.to(tJoin, tJoin + 120, 1).to(tJoin + P.shake - 120, tJoin + P.shake + 200, 0);
    ev.shake = [Math.round(tJoin), Math.round(tJoin + P.shake)];
    const tLay = tJoin + P.shake;
    // laid: forward and over (the hem swinging out over the table), then down and back to the near edge
    const airAt = (sd: 'l' | 'r') => V(k_(sd) * G * 0.98, 1.3, 0.34);
    const laidAt = (sd: 'l' | 'r') => W(k_(sd) * G, 0, 0.007);
    for (const sd of [fs, s] as const) {
      lines[sd].move('air@hang', P.lay[0], () => pin(sd, airAt(sd), V(-k_(sd) * 0.1, 0.4, 0.9), V(0, -0.6, 0.8)));
      lines[sd].move(`laid${sd}`, P.lay[1], () => pin(sd, laidAt(sd), V(-k_(sd) * 0.1, -0.35, 0.95), V(0, -1, 0.2)), 80);
    }
    cols.lay.to(tLay, tLay + P.lay[0], 70).to(tLay + P.lay[0], tLay + P.lay[0] + P.lay[1], 90);
    cols.hand.to(tLay + P.lay[0] + 40, tLay + P.lay[0] + P.lay[1], 0);
    lean.to(tLay, tLay + P.lay[0] + P.lay[1], P.lean);
    lookPts.push({ t: tLay + 150, p: W(0, -0.25) });
    // the palms smooth it flat, outward from the middle
    const tSm = tLay + P.lay[0] + P.lay[1] + 80;
    for (const sd of [fs, s] as const) {
      const kk = k_(sd);
      lines[sd].move(`smooth${sd}`, 260, () => byPalm(sd, W(kk * 0.05, -0.2, 0.01), PALM_PT, V(kk * 0.3, -0.1, 1), V(0, -1, 0.05), 25));
      lines[sd].move(`smooth${sd}`, P.smooth, () => byPalm(sd, W(kk * 0.14, -0.27, 0.01), PALM_PT, V(kk * 0.3, -0.1, 1), V(0, -1, 0.05), 25));
    }
    let t = tSm + 260 + P.smooth;
    // the side folds: the edge pinched, lifted over the hinge to ~130 deg and let go (it flops flat); the other palm holds the shirt
    const holdG = (sd: 'l' | 'r', ly: number, layer: number): GoalFn => () => byPalm(sd, W(-k_(sd) * 0.03, ly, 0.008 + layer * t1), PALM_PT, V(-k_(sd) * 0.1, -0.1, 1), V(0, -1, 0.05), 25);
    const sideFold = (sd: 'l' | 'r') => {
      const sx = k_(sd), col = sx > 0 ? cols.sl : cols.sr;
      const rr0 = Sh.sw - 0.012, ly = -0.24;
      const edge = (th: number) => V(O.x + sx * hx + sx * rr0 * Math.cos((th * Math.PI) / 180), top + 0.008 + rr0 * Math.sin((th * Math.PI) / 180), O.z - ly);
      const goalAt = (th: number) => {
        const ax = V(0, 0, 1);
        const palm = rotAbout(V(0, -1, 0.1), ax, sx * th * 0.45), fingers = rotAbout(V(-sx * 0.7, -0.2, 0.6), ax, sx * th * 0.45);
        return pin(sd, edge(th), fingers, palm);
      };
      const L1 = lines[sd], L2 = lines[other(sd)];
      L1.move(`edge${sd}`, 420, () => goalAt(0), 100);
      const ta = L1.t;
      if (ta > L2.t) L2.hold(`hold${other(sd)}`, ta - L2.t, holdG(other(sd), -0.27, 0));
      col.to(ta, ta + P.side, 0.72).to(ta + P.side, ta + P.side + P.flop, 1);
      L1.hold(`edge${sd}`, P.side, (tt) => goalAt(180 * col.at(tt)));
      L1.move(`away${sd}`, P.away, () => { const g = goalAt(130); return { ...g, pt: g.pt.clone().add(V(-sx * 0.03, 0.06, -0.02)) }; });
      L2.hold(`hold${other(sd)}`, P.side + P.flop, holdG(other(sd), -0.27, 0));
      ev.folds.push({ kind: 'side', t0: Math.round(ta), t1: Math.round(ta + P.side + P.flop) });
      lookPts.push({ t: ta - 300, p: edge(60) });
      return ta + P.side + P.flop;
    };
    for (const sd of [fs, s] as const) if (lines[sd].t < t) lines[sd].hold(`smooth${sd}`, t - lines[sd].t, () => byPalm(sd, W(k_(sd) * 0.14, -0.27, 0.01), PALM_PT, V(k_(sd) * 0.3, -0.1, 1), V(0, -1, 0.05), 25));
    t = sideFold(fs);
    t = sideFold(s);
    // the half fold: both hands pinch the collar end, lift it over the middle (~125 deg) and let go onto the hem half
    const hr = -hy;
    const collar = (sd: 'l' | 'r', th: number) => { const a = (th * Math.PI) / 180; return V(O.x + k_(sd) * 0.06, top + 0.014 + hr * Math.sin(a), O.z + hr - hr * Math.cos(a)); };
    const halfG = (sd: 'l' | 'r', th: number) => {
      const ax = V(1, 0, 0);
      return pin(sd, collar(sd, th), rotAbout(V(-k_(sd) * 0.15, -0.3, 0.95), ax, -th * 0.4), rotAbout(V(0, -1, 0.15), ax, -th * 0.4));
    };
    for (const sd of [fs, s] as const) { const Ln = lines[sd]; if (Ln.t < t) Ln.hold(`hold${sd}`, t - Ln.t, holdG(sd, -0.27, 1)); Ln.move(`collar${sd}`, 450, () => halfG(sd, 0), 100); }
    const tH = Math.max(lines.l.t, lines.r.t);
    cols.half.to(tH, tH + P.half, 0.7).to(tH + P.half, tH + P.half + P.flop, 1);
    for (const sd of [fs, s] as const) {
      const Ln = lines[sd];
      if (Ln.t < tH) Ln.hold(`collar${sd}`, tH - Ln.t, () => halfG(sd, 0));
      Ln.hold(`collar${sd}`, P.half, (tt) => halfG(sd, 180 * cols.half.at(tt)));
      Ln.move(`away${sd}`, P.away, () => { const g = halfG(sd, 126); return { ...g, pt: g.pt.clone().add(V(0, 0.05, -0.05)) }; });
    }
    ev.folds.push({ kind: 'half', t0: Math.round(tH), t1: Math.round(tH + P.half + P.flop) });
    lookPts.push({ t: tH - 300, p: W(0, -0.3) });
    // a pat on the folded shirt, both palms
    const bundle = W(0, -0.75 * Sh.L, 0.006 * 4);
    const patG = (sd: 'l' | 'r', dy: number): Goal => byPalm(sd, bundle.clone().add(V(k_(sd) * 0.05, dy + 0.01, 0)), PALM_PT, V(-k_(sd) * 0.15, -0.1, 1), V(0, -1, 0.05), 25);
    for (const sd of [fs, s] as const) lines[sd].move(`pat${sd}`, 320, (tt) => patG(sd, 0.012 * Math.abs(Math.sin((2 * Math.PI * tt) / 520))), P.pat);
    t = Math.max(lines.l.t, lines.r.t);
    // onto the stack: the working hand pinches the bundle's side and slides / lifts it over, the free hand back to the edge
    const to = V(m * St.x, top + St.n0 * St.h + 0.002, St.z - 0.75 * Sh.L);
    const goT = cols.go;
    const sideOf = (u: number) => {
      const base = O.clone().lerp(to, u).add(V(0, 0.07 * Math.sin(Math.PI * u), 0));
      return V(base.x - m * (hx + 0.012), base.y + 0.016, base.z + 0.75 * Sh.L);
    };
    const carryG = (u: number) => frameGoal(s, sideOf(u), pinch, V(m, 0, 0), V(0, 1, 0.15), 25);
    hw.move('carry', 380, () => carryG(0), 80);
    const tC = hw.t;
    if (hf.t < tC) hf.hold(`pat${fs}`, tC - hf.t, (tt) => patG(fs, 0));
    hf.move('rest', 500, restOn(fs));
    goT.to(tC, tC + P.carry, 1);
    hw.hold('carry', P.carry, (tt) => carryG(goT.at(tt)));
    twist.to(tC - 200, tC + P.carry, -m * 16);
    lookPts.push({ t: tC - 200, p: to.clone().add(V(0, 0, 0.3)) });
    hw.move('patstack', 260, () => byPalm(s, V(to.x, to.y + 0.03, to.z + 0.75 * Sh.L), PALM_PT, V(m * 0.15, -0.1, 1), V(0, -1, 0.05), 25), P.set);
    ev.stacked = Math.round(tC + P.carry);
    hw.move('rest', 500, restOn(s));
    total = Math.round(hw.t + 500);
    twist.to(hw.t - 500, hw.t, 0);
    lean.to(hw.t - 500, hw.t + 200, 6);
    if (hf.t < total) hf.hold('rest', total - hf.t, restOn(fs));
    lw.to(0, 1, 0.8);
    held.push({ object: 'shirt', side: fs, t0: Math.round(tGrab), t1: -1, cloth: { path: [], lay: [O.x, O.y, O.z], to: [to.x, to.y, to.z], first: fs } });
  } else {
    // ---- the can by its top handle: over the first pot, tipped to pour, upright, side steps to the second, again ----
    const Pl = CHORE_PROPS.plants, P = CHORES.water, CA = CHORE_HAND.can;
    seat.h = 0;
    const pots: [number, number][] = [[k * Pl.x, Pl.z], [k * (Pl.x + Pl.gap), Pl.z]];
    seat.chore.pots = pots;
    const soil = Pl.stand + Pl.pot.h - Pl.soil;
    const tilt = new Track(0);
    tiltT = tilt;
    const canG = (pt: Vector3, e: HandPt, a: number): Goal => {
      const r = (a * Math.PI) / 180;
      const fw = V(0, -Math.sin(r), Math.cos(r)), upv = V(0, Math.cos(r), Math.sin(r));
      return fzGoal(s, pt, e, upv.negate(), fw, 20);
    };
    const carry: GoalFn = (_t, g) => canG(g.pos.hips.clone().add(V(k * 0.2, -0.08, 0.2)), CA.grip, 0);
    const pourAt = (i: number, t: number, t0: number) => {
      const ph = (2 * Math.PI * (t - t0)) / 1400;
      return V(pots[i][0] + 0.025 * Math.cos(ph), soil + 0.16, pots[i][1] - 0.03 + 0.02 * Math.sin(ph));
    };
    const hs = lines[s];
    hs.hold('carry', 350, carry);
    let t = 350;
    const pour = (i: number) => {
      const tA = t;
      hs.move('pour', P.lift, () => canG(pourAt(i, tA + P.lift, tA + P.lift), CA.spout.tip, 0));
      const t0 = hs.t, dur = rr(P.pour);
      tilt.to(t0, t0 + P.tilt, P.tiltDeg);
      for (let q = 0; q < Math.floor(dur / 700); q++) tilt.to(t0 + P.tilt + q * 700, t0 + P.tilt + q * 700 + 350, P.tiltDeg + 4).to(t0 + P.tilt + q * 700 + 350, t0 + P.tilt + (q + 1) * 700, P.tiltDeg - 2);
      tilt.to(t0 + P.tilt + dur, t0 + P.tilt + dur + P.untilt, 0);
      hs.hold('pour', P.tilt + dur + P.untilt, (tt) => canG(pourAt(i, tt, t0), CA.spout.tip, tilt.at(tt)));
      lean.to(tA, t0, P.lean).to(hs.t, hs.t + P.lower, 3);
      pitch.to(tA, t0, 6).to(hs.t, hs.t + P.lower, 0);
      lookPts.push({ t: tA, p: V(pots[i][0], soil + 0.05, pots[i][1]) });
      hs.move('carry', P.lower, carry);
      t = hs.t;
    };
    pour(0);
    // two side steps toward the second plant (the lead foot first, the other closing up)
    lookPts.push({ t: t - 200, p: V(pots[1][0], soil + 0.1, pots[1][1]) });
    for (let c = 0; c < 2; c++) {
      const cx = k * P.stride * (c + 1);
      steps.push({ s, t0: t, t1: t + P.step, to: footSpot(C, s, { x: cx, z: 0, yaw: 0 }) });
      steps.push({ s: fs, t0: t + P.step - 120, t1: t + 2 * P.step - 120, to: footSpot(C, fs, { x: cx, z: 0, yaw: 0 }) });
      ev.steps.push([Math.round(t), Math.round(t + 2 * P.step - 120)]);
      t += 2 * P.step - 60;
    }
    t += 120;
    hs.hold('carry', t - hs.t, carry);
    pour(1);
    total = Math.round(t + 650);
    hs.hold('carry', total - hs.t, carry);
    lw.to(0, 1, 0.85);
  }

  // ---------- frames ----------
  total = Math.max(total, 1500);
  const keys: ChoreKey[] = [];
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
    if (b && t > b.t - 260) return a.p.clone().lerp(b.p, ss((t - (b.t - 260)) / 260));
    return a.p.clone();
  };
  const feet = feetOf(C, steps), pel = pelvisOf(C, feet);
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  const prevWrist: Partial<Record<'l' | 'r', Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const clothPath: [number, ...number[]][] = [];
  const tiltPath: [number, number][] = [];
  for (let i = 0; i <= nF; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const Lv = lean.at(tt);
    const look = lookAtT(tt);
    const F: DFrame = { px: pel.x(tt), pz: pel.z(tt) - 0.0022 * Lv, hy: C.hyStand, yaw: 0, lean: Lv, twist: twist.at(tt), legs: feet.at(tt), arms: { l: REST, r: REST }, ...(look ? { look: { pt: look, w: lw.at(tt) } } : {}) };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    for (const sd of [s, fs] as const) {
      if (!lines[sd].segs.length) continue;
      if (sd === fs) g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        const key = `${sd}:${name.includes('@') ? name.split('@')[1] : name}`;
        let c = grips.get(key);
        if (!c) { c = bestGrip(j, root, goal); grips.set(key, c); }
        return gripped(goal, c);
      };
      const { goal, moving } = lines[sd].at(tt, g, fix);
      let r = solveGoal(j, root, goal, prevWrist[sd]);
      if (prevWrist[sd] && r.err > 0.006) { const r2 = solveGoal(j, root, goal); if (r2.err < r.err - 0.004) r = r2; }
      for (const nm of ARM_J[sd]) j[nm] = r.arm[nm] as Euler;
      prevWrist[sd] = r.arm[`${sd}_wrist`] as Euler;
      if (sd === s && !moving) e = Math.round(r.err * 10000) / 10000;
    }
    addHead(j, { pitch: pitch.at(tt) });
    let out = j;
    if (tt < CHORES.blendIn) {
      // out of the start pose into the chore (the upper body slerped in)
      out = { ...j } as JointPose;
      const w = ss(tt / CHORES.blendIn);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    const tk = Math.round(tt);
    keys.push({ tMs: tk, joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === nF ? 'pose' : 'hold' });
    errs.push(e);
    if (clothCols) clothPath.push([tk, ...CLOTH_COLS.map((c) => r3(clothCols![c].at(tt)))]);
    if (tiltT) tiltPath.push([tk, tiltT.at(tt)]);
  }
  if (clothCols) {
    const sh = held.find((h) => h.object === 'shirt')!;
    sh.cloth!.path = thinRows(clothPath);
    sh.cloth!.lay = sh.cloth!.lay.map(r3) as [number, number, number];
    sh.cloth!.to = sh.cloth!.to.map(r3) as [number, number, number];
  }
  if (tiltT) {
    // the pours: the can tipped past 25 deg
    let open: number | undefined;
    for (const [tk, a] of tiltPath) {
      if (a > 25 && open === undefined) open = tk;
      if (a <= 25 && open !== undefined) { ev.pours.push([open, tk]); open = undefined; }
    }
    if (open !== undefined) ev.pours.push([open, Math.round(total)]);
    held.push({ object: 'can', side: s, t0: 0, t1: -1, pour: { on: ev.pours.map((w) => [w[0] + 120, w[1]] as [number, number]), floor: r3(CHORE_PROPS.plants.stand + CHORE_PROPS.plants.pot.h - CHORE_PROPS.plants.soil) } });
  }
  return { keys, durationMs: Math.round(total), beatMs, seat, held, events: ev, err: errs };
}

/** Drops the rows a straight line through their neighbours gives (every column within 0.002). */
function thinRows(a: [number, ...number[]][]): [number, ...number[]][] {
  if (a.length <= 2) return a;
  const o: [number, ...number[]][] = [a[0]];
  for (let i = 1; i < a.length - 1; i++) {
    const p = o[o.length - 1], n = a[i + 1], c = a[i];
    const u = (c[0] - p[0]) / Math.max(1e-6, n[0] - p[0]);
    if (c.some((x, q) => q > 0 && Math.abs(p[q] + (n[q] - p[q]) * u - x) > (q === 4 ? 0.2 : 0.002))) o.push(c);
  }
  o.push(a[a.length - 1]);
  return o;
}

/** A staged chore of the clip (clip.chore, compile.ts; absolute ms): its window, kind and working hand, its events; dyn = it steps (the judge's moving support). */
export interface ClipChore {
  kind: ChoreKind; side: 'l' | 'r'; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  strokes?: number; circles?: number; plates?: [number, number][]; pours?: [number, number][]; folds?: { kind: string; t0: number; t1: number }[]; steps?: [number, number][]; shift?: [number, number]; stacked?: number;
}
