// The moonwalk, tai chi and a runner's stretches (docs/flow.md): "do the moonwalk" / "moonwalk", "do tai chi" /
// "practice tai chi" / "tai chi in the park" and "stretch before running" / "warm up before a run" / "do some
// stretches" / "stretch your legs" are staged for the whole clip, solved per frame.
//
// Why (audit 1223g, out/mtcs/before seeds 6101-6106): the moonwalk card's poses popped the knees in place, the root
// travelled 0.1-0.2 m and no foot slid, so there was no backward glide. "do tai chi" got a bow stance with pushing
// hands (a slow lunge / punch) or a squat; nothing circled. "stretch before running" got an overhead reach and a knee
// lift or running in place: no hand ever held a foot, no lunge, no hamstring or calf stretch.
//
// The body is solved per frame on door.ts's standing model (solveDoorFrame: fall.solveBody, the feet planted, lifted
// or stepping), the planted legs re-solved exactly onto their plants (gait.solveLeg), a raised leg placed by its knee
// and ankle (chair.aimLeg), the head aimed (handlook.aimHead) with offsets on top, then the hands through table.ts's
// grip solve on goals read off the posed body:
//   - moonwalk: from a parallel stance one heel rises (the knee bends forward over the toe), the flat foot slides back
//     past it; at each pop the sliding foot's heel comes up as the other heel drops and that foot slides back in turn.
//     12-13 slides of 0.5-0.56 m (the feet 0.25-0.28 m apart at the turn-overs), the pelvis gliding back at a steady
//     0.42-0.48 m/s over 3.0-3.4 m, upright, the arms hanging with a small swing; at the end the feet come together and
//     the body rises onto both toes (a toe stand), held, and settles;
//   - tai chi: the commencement (the left foot steps out to shoulder width; the arms float up to shoulder height,
//     wrists leading, and press down as the knees bend), two cycles of cloud hands (the weight shifting side to side
//     with the waist turning, the hands passing in front of the face and the belly in vertical circles, the eyes on the
//     upper hand), a brush-knee step (the weight back, a heel-first step into a bow stance, one hand brushing past the
//     knee while the other pushes forward from the ear), the closing (the weight back, the foot back in, the hands
//     crossing and floating down, the knees straightening); every body and hand path a C1 spline, slow (13-14 s);
//   - stretch: a standing quad stretch on each leg (the weight over the standing leg, the heel drawn up to the glute,
//     the same-side hand holding the ankle, the free arm out for balance), a runner's lunge (the back heel pressed down,
//     the back leg straight: the calf) flowing back into a half split (the front leg straight, its toes up, a hip hinge,
//     the hands slid down to the shin: the hamstring), then an arm-across-chest shoulder stretch on each arm.
// No mocap; ordinary timings. Pure; browser-safe.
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
import { projectFeasible } from './anatomy/feasible.js';
import { slerpEuler } from './motionlib/adapt.js';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** false = the old behaviour (the beats' picks / the moonwalk card; env HUMANOID_MOONWALK=0). */
export const MOONWALK_STAGING = { on: env?.HUMANOID_MOONWALK !== '0' };
/** false = the old behaviour (env HUMANOID_TAICHI=0). */
export const TAICHI_STAGING = { on: env?.HUMANOID_TAICHI !== '0' };
/** false = the old behaviour (env HUMANOID_STRETCH=0). */
export const STRETCH_STAGING = { on: env?.HUMANOID_STRETCH !== '0' };

export type FlowKind = 'moonwalk' | 'taichi' | 'stretch';
export interface FlowSpec {
  kind: FlowKind;
  /** moonwalk: the foot whose heel rises first; tai chi: the foot that steps out / forward; stretch: the first leg / arm. */
  side: 'l' | 'r';
}

// ---------- words ----------
const MOON_W = /\bmoon\s?-?walk(?:s|ed|ing|er|ers)?\b|\bback\s?slides?\b/;
/** Not the dance: a walk on the moon, an astronaut, the moon landing. */
const NOT_MOON = /\b(?:on|across|over)\s+the\s+(?:moon|lunar)\b|\blunar\b|\bastronauts?\b|\bspace\s?suits?\b|\bmoon\s+landing\b|\bapollo\b|\bzero[- ]g(?:ravity)?\b|\blow[- ]gravity\b/;
const TAICHI_W = /\bt'?ai[- ]?ch'?i\b|\btaichi\b|\btai[- ]?ji(?:quan)?\b/;
const NOT_TAICHI = /\bchai\b/;
const STRETCH_W = new RegExp([
  // "do some stretches", "do a few leg stretches", "doing stretches"
  `\\b(?:do|does|doing|did|done)\\s+(?:some|a\\s+few|a\\s+couple\\s+of|a|your|his|her|their|my|the|my|light|quick)?\\s*(?:\\w+\\s+)?stretch(?:es|ing)\\b`,
  // "stretch your legs", "stretch out the hamstrings"
  `\\bstretch(?:es|ed|ing)?\\s+(?:out\\s+)?(?:your|his|her|their|my|the|both)?\\s*(?:legs|hamstrings?|quads?|quadriceps|calves|calf|thighs|muscles)\\b`,
  // "stretch before running", "stretching after a run"
  `\\bstretch(?:es|ed|ing)?\\b[^.;]{0,25}\\b(?:before|after|for)\\s+(?:a\\s+|the\\s+|your\\s+|my\\s+|going\\s+(?:for\\s+)?(?:a\\s+)?)?(?:run|runs|running|jog|jogging|race|sprint\\w*|marathon|workout|training)\\b`,
  // "warm up before a run", "warm-up for a jog"
  `\\bwarm(?:s|ed|ing)?[- ]?up\\b[^.;]{0,25}\\b(?:before|for)\\s+(?:a\\s+|the\\s+|your\\s+|my\\s+|going\\s+(?:for\\s+)?(?:a\\s+)?)?(?:run|runs|running|jog|jogging|race|sprint\\w*|marathon)\\b`,
  `\\b(?:runner'?s|pre-?run|post-?run|warm-?up|leg|quad|hamstring|calf)\\s+stretch(?:es|ing)?\\b`,
  `\\bstretching\\s+(?:routine|exercises?|session)\\b`,
].join('|'));
/** Not a stretch of the body: a figure of speech, a distance, a car. */
const NOT_STRETCH = /\bstretch(?:es|ed|ing)?\s+the\s+truth\b|\bstretch\s+goals?\b|\bstretch(?:es)?\s+of\b|\b(?:run|runs|drive|drives|walk|walks|swim|swims|cycle|ride)\s+(?:a|the|that|this)\s+stretch\b|\bhome\s+stretch\b|\bstretch\s+limo\w*|\bat\s+a\s+stretch\b|\bstretch\s+(?:marks?|fabric|jeans|pants|denim|wrap|film)\b|\bstretch(?:es|ed|ing)?\s+(?:the|my|your|his|her|their)\s+(?:budget|money|imagination|patience|rules?|limits?)\b/;
const LEFT_W = /\bleft\s+(?:leg|foot|arm|hand|side)\b/;
const RIGHT_W = /\bright\s+(?:leg|foot|arm|hand|side)\b/;

/** The staged act a prompt names, or undefined. */
export function flowOf(text: string): FlowSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (!s.trim()) return undefined;
  const hits: [FlowKind, number][] = [];
  if (MOONWALK_STAGING.on && !NOT_MOON.test(s)) { const i = s.search(MOON_W); if (i >= 0) hits.push(['moonwalk', i]); }
  if (TAICHI_STAGING.on && !NOT_TAICHI.test(s)) { const i = s.search(TAICHI_W); if (i >= 0) hits.push(['taichi', i]); }
  if (STRETCH_STAGING.on && !NOT_STRETCH.test(s)) { const i = s.search(STRETCH_W); if (i >= 0) hits.push(['stretch', i]); }
  if (!hits.length) return undefined;
  hits.sort((a, b) => a[1] - b[1]);
  const kind = hits[0][0];
  const side: 'l' | 'r' = kind === 'taichi' ? (RIGHT_W.test(s) && !LEFT_W.test(s) ? 'r' : 'l') : LEFT_W.test(s) && !RIGHT_W.test(s) ? 'l' : 'r';
  return { kind, side };
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface FlowBeat { beatIndex: number; budgetMs?: number }
export interface FlowRun { spec: FlowSpec; beats: FlowBeat[] }

/** The run: every beat of the clip (the prompt names the act; it is the whole clip). */
export function flowRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): FlowRun | undefined {
  if (!d.plan || !d.beats.length) return undefined;
  const spec = flowOf(d.prompt);
  if (!spec) return undefined;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function flowParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/**
 * Timing and geometry (ms, m, deg).
 *   moonwalk: the toe foot's heel 38-42 deg up, a turn-over (pop) 150 ms, a half-cycle (one slide) 560-620 ms, the feet
 *     0.25-0.28 m apart at a turn-over (a slide 2x that), 13 slides (the first and the last half ones), the pelvis 4.5
 *     cm down; the toe stand 52 deg on both feet, 0.7-0.8 s;
 *   tai chi: the stance 0.13-0.15 m out each side, the knees 9-11 cm down; the arms to shoulder height; cloud hands'
 *     cycle 2.05-2.3 s, the hands' sweep +-0.22-0.26 m, the weight +-0.075 m, the waist turn +-20 deg (+ the chest's
 *     12); the brush-knee step 0.40 m forward; 2 cycles;
 *   stretch: the quad hold 1.0-1.2 s (the thigh 3 deg forward, the knee bent 138 deg), the lunge 0.72-0.76 m (the
 *     pelvis 0.68 of the way, the lean 32 deg), the half split's lean 66-70 deg, the holds 1.0-1.2 s; the shoulder
 *     stretch 0.8-0.9 s per arm.
 */
export const MOONWALK = { pitch: [38, 42] as const, pop: 150, half: [560, 620] as const, d: [0.25, 0.28] as const, slides: 13, dip: 0.045, toe: 52, toeHold: [700, 800] as const };
export const TAICHI = { elbow: -70, out: [0.13, 0.15] as const, dip: [0.09, 0.11] as const, cycle: [2000, 2200] as const, sweep: [0.22, 0.26] as const, shift: 0.075, turn: 20, chest: 12, step: 0.4, cycles: 2 };
export const STRETCH = { quadHold: [800, 900] as const, thigh: -20, knee: 145, grip: [0.07, 0.03] as const, point: 45, quadLean: -3, quadRoll: -3, lunge: [0.72, 0.76] as const, lungeAt: 0.68, lungeLean: 32, splitLean: [66, 70] as const, splitDip: 0.16, toesUp: 10, hold: [800, 900] as const, shoulderHold: [550, 650] as const };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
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
const ARM_J: Record<'l' | 'r', JointName[]> = { l: ['l_shoulder', 'l_elbow', 'l_wrist'], r: ['r_shoulder', 'r_elbow', 'r_wrist'] };
const LEG_J: Record<'l' | 'r', JointName[]> = { l: ['l_hip', 'l_knee', 'l_ankle'], r: ['r_hip', 'r_knee', 'r_ankle'] };
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const REST: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };
function rng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
type Root = { x: number; y: number; z: number; yaw: number };
type Side = 'l' | 'r';

/**
 * Keyed values: a cubic Hermite through the keys at their times, the tangents Catmull-Rom's (the neighbours' slope),
 * zero at the ends and at a key marked stop (a hold).
 */
class Keys {
  k: { t: number; v: number[]; stop: boolean }[] = [];
  add(t: number, v: number | number[], stop = false): this {
    const vv = typeof v === 'number' ? [v] : v;
    const i = this.k.findIndex((x) => Math.abs(x.t - t) < 0.5);
    if (i >= 0) this.k[i] = { t, v: vv, stop };
    else { this.k.push({ t, v: vv, stop }); this.k.sort((a, b) => a.t - b.t); }
    return this;
  }
  /** The value at t (a vector). */
  v(t: number): number[] {
    const k = this.k;
    if (t <= k[0].t) return k[0].v;
    const n = k.length;
    if (t >= k[n - 1].t) return k[n - 1].v;
    let i = 0;
    while (i < n - 2 && t >= k[i + 1].t) i++;
    const a = k[i], b = k[i + 1], h = b.t - a.t, u = (t - a.t) / h;
    const tan = (j: number, c: number) => { const x = k[j]; if (x.stop || j === 0 || j === n - 1) return 0; return (k[j + 1].v[c] - k[j - 1].v[c]) / (k[j + 1].t - k[j - 1].t); };
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    return a.v.map((av, c) => h00 * av + h10 * h * tan(i, c) + h01 * b.v[c] + h11 * h * tan(i + 1, c));
  }
  /** The value at t (a scalar). */
  at(t: number): number { return this.v(t)[0]; }
}
interface Tr { at(t: number): number }
const cst = (v: number): Tr => ({ at: () => v });

// ---------- frames of the posed body ----------
interface Fr { o: Vector3; r: Vector3; u: Vector3; f: Vector3 }
const frameOf = (g: FkResult, j: 'chest' | 'hips' | 'head'): Fr => ({ o: g.pos[j].clone(), r: V(1, 0, 0).applyQuaternion(g.rot[j]), u: V(0, 1, 0).applyQuaternion(g.rot[j]), f: V(0, 0, 1).applyQuaternion(g.rot[j]) });
const at = (F: Fr, x: number, y: number, z: number) => F.o.clone().addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z);
const dir = (F: Fr, x: number, y: number, z: number) => V(0, 0, 0).addScaledVector(F.r, x).addScaledVector(F.u, y).addScaledVector(F.f, z).normalize();
function fnGoal(s: Side, pt: Vector3, e: HandPt, f: Vector3, n: Vector3, sw = 20): Goal {
  const F = f.clone().normalize();
  return { side: s, pt, e, fingers: F, palm: ortho(n, F), sw };
}
/** The hand as it is (the arm at rest from the body solve). */
function asIs(g: FkResult, s: Side): Goal {
  const q = g.rot[`${s}_wrist`];
  const palm = V(-k_(s), 0, 0).applyQuaternion(q), fingers = V(0, -1, 0).applyQuaternion(q);
  const pt = g.pos[`${s}_wrist`].clone().addScaledVector(fingers, PALM_PT[1]).add(V(0, 0, PALM_PT[2]).applyQuaternion(q));
  return { side: s, pt, e: PALM_PT, fingers, palm, sw: 20 };
}

// ---------- the routine ----------
export interface FlowKey { tMs: number; joints: JointPose; root: Root; beatIndex: number; kind: 'pose' | 'hold' }
export interface FlowEvents {
  /** moonwalk: the slides [side, t0, t1] (the foot flat and gliding back), the turn-overs, the glide, the toe stand. */
  slides: [Side, number, number][]; pops: number[]; glide?: [number, number]; toe?: [number, number];
  /** tai chi / stretch: the named phases (ms) and the holds (stretch: the hand on its target). */
  phases: Record<string, [number, number]>;
  /** The steps (a foot off the floor, with the weight's transfer either side): a moving support. */
  steps: [number, number][];
}
export interface FlowRoutine {
  keys: FlowKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  events: FlowEvents;
  /** The judge's moving support (the moonwalk's glide and toe stand). */
  dyn: boolean;
  /** Per key: the worst holding hand's effector miss (m; NaN = no hand holding). */
  err: number[]; pen: number[];
}
export interface FlowInput { run: FlowRun; from: JointPose; rest: JointPose; seed?: number }

interface FStep { s: Side; t0: number; t1: number; to: { x: number; z: number }; arc: number }
/** A raised leg placed per frame: the knee and the ankle (run frame), the ankle's plantar flexion, by weight w. */
interface LegPlace { s: Side; w: number; knee: Vector3; ankle: Vector3; point: number }

/** The program a kind gives the frame loop. */
interface Prog {
  total: number;
  dyn: boolean;
  /** The pelvis (run frame x / z), its height under standing (m), the trunk (deg: lean + forward, roll, twist + left), the heading. */
  px: Tr; pz: Tr; dip: Tr; lean: Tr; roll: Tr; twist: Tr; yaw: Tr;
  /** Head offsets (deg: pitch + down, yaw + left, roll); the look's weight; the look point (pelvis-relative, y absolute). */
  hp: Tr; hy: Tr; hr: Tr; lw: Tr; look: (t: number) => Vector3;
  steps: FStep[]; lift: Record<Side, Tr>; fpitch: Record<Side, Tr>;
  legFix?: (t: number, g: FkResult) => LegPlace | undefined;
  /** A standing leg straightened (the pelvis raised until its knee is ~176 deg), by weight. */
  straight?: (t: number) => { s: Side; w: number } | undefined;
  /** Arms posed by direction (the moonwalk's hanging arms) instead of the hand lines. */
  armDir?: (t: number, s: Side) => ArmDir;
  /** The hand solved first at t (the second's goal may read the first's arm). */
  first: (t: number) => Side;
  ev: FlowEvents;
}
interface Ctx2 {
  C: ReturnType<typeof ctxOf>;
  R: () => number;
  rr: (a: readonly [number, number]) => number;
  lines: Record<Side, HandLine>;
  go: (sd: Side, t0: number, name: string, dur: number, fn: GoalFn, holdMs?: number) => void;
  holdTo: (sd: Side, t1: number) => void;
  restG: (sd: Side) => GoalFn;
  /** The rest stance's hand (palm point, fingers, palm normal) in the pelvis frame. */
  restHand: Record<Side, { p: Vector3; f: Vector3; n: Vector3 }>;
}

export function flowRoutine(inp: FlowInput): FlowRoutine {
  const { run, rest } = inp;
  const spec = run.spec;
  const R = rng((inp.seed ?? 0) * 7919 + 7307);
  const rr = (a: readonly [number, number]) => lerp(a[0], a[1], R());
  const C = ctxOf(rest);
  const lines: Record<Side, HandLine> = { l: new HandLine(), r: new HandLine() };
  const restG = (sd: Side): GoalFn => (_t, g) => asIs(g, sd);
  const cur: Record<Side, { name: string; fn: GoalFn }> = { l: { name: 'rest', fn: restG('l') }, r: { name: 'rest', fn: restG('r') } };
  const holdTo = (sd: Side, t1: number) => { const L = lines[sd]; if (t1 > L.t) L.hold(cur[sd].name, t1 - L.t, cur[sd].fn); };
  const go = (sd: Side, t0: number, name: string, dur: number, fn: GoalFn, holdMs = 0) => { holdTo(sd, t0); lines[sd].move(name, dur, fn, holdMs); cur[sd] = { name, fn }; };
  lines.l.hold('rest', 1, restG('l'));
  lines.r.hold('rest', 1, restG('r'));
  const g0 = fkFull(rest, { x: 0, y: C.hyStand, z: 0, yaw: 0 });
  const restHand = {} as Ctx2['restHand'];
  for (const sd of ['l', 'r'] as const) {
    const a = asIs(g0, sd);
    restHand[sd] = { p: a.pt.clone().sub(g0.pos.hips), f: a.fingers.clone(), n: a.palm.clone() };
  }
  const X: Ctx2 = { C, R, rr, lines, go, holdTo, restG, restHand };
  const prog = spec.kind === 'moonwalk' ? moonwalkProg(X, spec) : spec.kind === 'taichi' ? taichiProg(X, spec) : stretchProg(X, spec);
  const total = Math.round(prog.total);
  for (const sd of ['l', 'r'] as const) holdTo(sd, total + 50);
  for (const st of prog.steps) if (st.arc > 0) prog.ev.steps.push([Math.max(0, Math.round(st.t0 - 200)), Math.min(total, Math.round(st.t1 + 200))]);

  // ---------- frames ----------
  const keys: FlowKey[] = [];
  const errs: number[] = [], pens: number[] = [];
  const beatMs = new Map<number, [number, number]>();
  {
    const tot = run.beats.reduce((a, b) => a + (b.budgetMs ?? 1500), 0);
    let acc = 0;
    for (const b of run.beats) { const a = (acc / tot) * total; acc += b.budgetMs ?? 1500; beatMs.set(b.beatIndex, [Math.round(a), Math.round((acc / tot) * total)]); }
  }
  const beatAt = (tt: number) => { for (const [b, [a, z]] of beatMs) if (tt >= a && tt < z) return b; return run.beats[run.beats.length - 1].beatIndex; };
  const init = { l: { x: C.foot.l.x, z: C.foot.l.z }, r: { x: C.foot.r.x, z: C.foot.r.z } };
  const by = { l: prog.steps.filter((x) => x.s === 'l').sort((a, b) => a.t0 - b.t0), r: prog.steps.filter((x) => x.s === 'r').sort((a, b) => a.t0 - b.t0) };
  const footAt = (sd: Side, tt: number): LegPlant => {
    let c = init[sd];
    let arc = 0;
    for (const st of by[sd]) {
      if (tt >= st.t1) { c = st.to; continue; }
      if (tt > st.t0) {
        const u = clamp01((tt - st.t0) / (st.t1 - st.t0));
        const w = ss(u);
        c = { x: lerp(c.x, st.to.x, w), z: lerp(c.z, st.to.z, w) };
        arc = st.arc * Math.sin(Math.PI * u) ** 0.8;
      }
      break;
    }
    const pitch = prog.fpitch[sd].at(tt) + (arc > 0 ? 6 * arc / 0.05 : 0);
    // (a foot on its heel, the toes up, keeps its pitch: door.ts's reach search would put it flat; a hair of lift skips it)
    return { kind: 'plant', x: c.x, z: c.z, pitch, yaw: 0, lift: Math.max(prog.lift[sd].at(tt) + arc, pitch < -0.5 ? 1e-4 : 0) };
  };
  const nF = Math.max(1, Math.ceil(total / FRAME_MS));
  const prevWrist: Partial<Record<Side, Euler>> = {};
  const grips = new Map<string, Grip>();
  const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
  const toLocal = (root: Root, p: Vector3) => yawV(-root.yaw, V(p.x - root.x, 0, p.z - root.z)).setY(p.y - root.y);
  const tgtW = V(0, 1.4, 2.6);
  for (let i = 0; i <= nF; i++) {
    const tt = Math.min(total, i * FRAME_MS);
    const fl = footAt('l', tt), fr = footAt('r', tt);
    const yaw = prog.yaw.at(tt);
    const arms = { l: prog.armDir?.(tt, 'l') ?? REST, r: prog.armDir?.(tt, 'r') ?? REST };
    const F: DFrame = { px: prog.px.at(tt), pz: prog.pz.at(tt), hy: C.hyStand - prog.dip.at(tt), yaw, lean: prog.lean.at(tt), roll: prog.roll.at(tt), twist: prog.twist.at(tt), legs: { l: fl, r: fr }, arms };
    const sv = solveDoorFrame(C, F, {});
    const j = { ...sv.joints } as JointPose;
    const root = sv.root;
    const lf0 = prog.legFix?.(tt, fkFull(j, root));
    // a standing leg straightened: the pelvis up over its planted foot (door.ts keeps a soft knee)
    const st = prog.straight?.(tt);
    if (st && st.w > 0.001) {
      const pl = st.s === 'l' ? fl : fr;
      const a = ankleFrom({ x: pl.x, z: pl.z, yaw: 0 }, pl.pitch);
      a.pos.y += pl.lift ?? 0;
      const hip = fkFull(j, root).pos[`${st.s}_hip`];
      const dxz = Math.hypot(hip.x - a.pos.x, hip.z - a.pos.z);
      const want = Math.sqrt(Math.max(0, STRAIGHT_LEN ** 2 - dxz * dxz)) + a.pos.y;
      root.y += Math.max(0, want - hip.y) * st.w;
    }
    // the planted legs exactly on their plants (door.ts's soft model lets them drift)
    for (const [sd, pl] of [['l', fl], ['r', fr]] as const) {
      if (lf0 && lf0.s === sd && lf0.w >= 0.999) continue;
      const a = ankleFrom({ x: pl.x, z: pl.z, yaw: 0 }, pl.pitch);
      a.pos.y += pl.lift ?? 0;
      solveLeg(j, root, sd, a.pos, a.q);
    }
    // a raised leg placed on its knee and ankle
    const lf = prog.legFix?.(tt, fkFull(j, root));
    if (lf && lf.w > 0.001) {
      const jj = { ...j } as JointPose;
      aimLeg(jj, root, lf.s, lf.knee, lf.ankle, lf.point);
      const pj = projectFeasible(jj);
      for (const nm of LEG_J[lf.s]) j[nm] = lf.w >= 0.999 ? pj[nm] : slerpE(j[nm], pj[nm], ss(lf.w));
    }
    const lp = prog.look(tt);
    tgtW.set(F.px + lp.x, lp.y, F.pz + lp.z);
    const lwt = prog.lw.at(tt);
    if (lwt > 0.001) {
      const a = aimHead(j, toLocal(root, tgtW));
      j.neck = slerpEuler(j.neck, a.neck, lwt);
      j.head = slerpEuler(j.head, a.head, lwt);
    }
    addHead(j, { pitch: prog.hp.at(tt), yaw: prog.hy.at(tt), roll: prog.hr.at(tt) });
    let g: FkResult = fkFull(j, root);
    let e = NaN;
    const rootL: Root = { x: 0, y: root.y, z: 0, yaw: 0 };
    const loc = (gl: Goal): Goal => ({ ...gl, pt: yawV(-root.yaw, V(gl.pt.x - root.x, 0, gl.pt.z - root.z)).setY(gl.pt.y), fingers: yawV(-root.yaw, gl.fingers), palm: yawV(-root.yaw, gl.palm), ...(gl.axis ? { axis: yawV(-root.yaw, gl.axis) } : {}) });
    const first = prog.first(tt), second = other(first);
    if (!prog.armDir) for (const sd of [first, second] as const) {
      if (sd === second) g = fkFull(j, root);
      const fix = (name: string, goal: Goal): Goal => {
        if (name.startsWith('!') || name === 'rest') return goal;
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
      const nm0 = lines[sd].segs.find((x) => tt >= x.t0 && tt < x.t1)?.name ?? '';
      if (!moving && nm0 !== 'rest') e = Math.max(Number.isNaN(e) ? 0 : e, Math.round(r.err * 10000) / 10000);
    }
    let out = j;
    if (tt < 300) {
      out = { ...j } as JointPose;
      const w = ss(tt / 300);
      for (const nm of UPPER) out[nm] = slerpE(inp.from[nm], j[nm], w);
    }
    keys.push({ tMs: Math.round(tt), joints: out, root: { ...root }, beatIndex: beatAt(tt), kind: i === nF ? 'pose' : 'hold' });
    errs.push(e);
    const gq = fkFull(out, root);
    pens.push(Math.round(Math.max(handInHead(gq, 'l'), handInHead(gq, 'r')) * 10000) / 10000);
  }
  // an arm whose solution flips between two frames is eased across the flip (react.ts)
  for (const sd of ['l', 'r'] as const) {
    const pos = keys.map((key) => { const gg = fkFull(key.joints, key.root); return { s: gg.pos[`${sd}_shoulder`].clone(), e: gg.pos[`${sd}_elbow`].clone(), w: gg.pos[`${sd}_wrist`].clone() }; });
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
  return { keys, durationMs: total, beatMs, events: prog.ev, dyn: prog.dyn, err: errs, pen: pens };
}

// ---------- the moonwalk ----------
function moonwalkProg(X: Ctx2, spec: FlowSpec): Prog {
  const { C, rr } = X;
  const P = MOONWALK;
  const toe0 = spec.side, sl0 = other(toe0);
  const pitch = rr(P.pitch), half = rr(P.half), d = rr(P.d);
  const n = P.slides;
  const lift = { l: new Track(0), r: new Track(0) };
  const fp = { l: new Track(0), r: new Track(0) };
  const steps: FStep[] = [];
  const ev: FlowEvents = { slides: [], pops: [], phases: {}, steps: [] };
  const z = { l: C.foot.l.z, r: C.foot.r.z };
  const x = { l: C.foot.l.x * 0.85, r: C.foot.r.x * 0.85 };
  // the set: the feet a little narrower, the toe foot's heel up
  const tSet = 250;
  for (const sd of ['l', 'r'] as const) steps.push({ s: sd, t0: tSet - 150, t1: tSet + 150, to: { x: x[sd], z: z[sd] }, arc: 0 });
  fp[toe0].to(tSet, tSet + 300, pitch);
  // the slides: the flat foot back past the toe foot; at a pop the heels change over and the other foot slides
  let t = tSet + 380;
  const g0 = t;
  let toe = toe0, sl = sl0;
  const pz = new Keys(), px = new Keys();
  px.add(0, 0).add(tSet + 300, 0);
  pz.add(0, 0).add(g0 - 80, 0, true);
  for (let i = 0; i < n; i++) {
    const halfSlide = i === 0 || i === n - 1;
    const dur = halfSlide ? half * 0.62 : half;
    const target = z[toe] - (i === n - 1 ? 0 : d);
    const a0 = t + (i === 0 ? 0 : P.pop * 0.55), a1 = t + dur;
    steps.push({ s: sl, t0: a0, t1: a1, to: { x: x[sl], z: target }, arc: 0 });
    ev.slides.push([sl, Math.round(a0 - (i === 0 ? 0 : P.pop * 0.55)), Math.round(a1)]);
    z[sl] = target;
    t = a1;
    if (i < n - 1) {
      // the pop: the slider's heel comes up, the toe foot's heel down (it slides next)
      fp[sl].to(t, t + P.pop, pitch);
      fp[toe].to(t, t + P.pop, 0);
      ev.pops.push(Math.round(t));
      [toe, sl] = [sl, toe];
    }
  }
  const g1 = t;
  // the pelvis glides back steadily from the first slide's start to the last one's end (eased in and out)
  const travel = (z.l + z.r) / 2 - (C.foot.l.z + C.foot.r.z) / 2;
  const ramp = 260;
  const vz = travel / (g1 - g0 - ramp);
  pz.add(g0 + ramp, vz * ramp / 2).add(g1 - ramp, vz * (g1 - g0 - 1.5 * ramp)).add(g1 + 60, travel, true);
  ev.glide = [Math.round(g0), Math.round(g1)];
  // the toe foot's heel down; the feet together; up onto both toes (the toe stand), held, down
  fp[toe].to(g1, g1 + 200, 0);
  const tT = g1 + 320, hold = rr(P.toeHold);
  fp.l.to(tT, tT + 260, P.toe);
  fp.r.to(tT, tT + 260, P.toe);
  ev.toe = [Math.round(tT + 260), Math.round(tT + 260 + hold)];
  fp.l.to(tT + 260 + hold, tT + 260 + hold + 380, 0);
  fp.r.to(tT + 260 + hold, tT + 260 + hold + 380, 0);
  const tEnd = tT + 260 + hold + 380;
  // the pelvis: down a little through the glide (the toe knee bends), a lift at each pop; up in the toe stand
  const dip = new Keys().add(0, 0).add(tSet, 0).add(g0, P.dip, true).add(g1, P.dip, true).add(tT, P.dip * 0.6).add(tT + 260, -0.055, true).add(tT + 260 + hold, -0.055, true).add(tEnd, 0.005).add(tEnd + 300, 0, true);
  const popBob = (tt: number) => { let v = 0; for (const p of ev.pops) { const u = (tt - p) / P.pop; if (u > 0 && u < 2) v += 0.008 * Math.sin(Math.PI * u / 2); } return v; };
  // the pelvis over the toe foot a little (the weight on it)
  const sway = (tt: number) => {
    let w = 0;
    for (const [sd, a, b] of ev.slides) { if (tt >= a - 100 && tt <= b + 100) { const u = ss((tt - a + 100) / 200) * (1 - ss((tt - b + 100) / 200)); w = -k_(sd) * 0.018 * u; break; } }
    return w;
  };
  // the arms hang, a small swing in time with the slides (the arm on the sliding foot's side forward)
  const swing = (tt: number, s: Side) => {
    let v = 0;
    for (const [sd, a, b] of ev.slides) if (tt >= a && tt <= b) { v = (sd === s ? 1 : -1) * Math.sin(Math.PI * (tt - a) / (b - a)); break; }
    return v;
  };
  const armW = new Track(0).to(g0 - 200, g0 + 200, 1).to(g1 - 100, g1 + 200, 0);
  const total = tEnd + 450;
  return {
    total, dyn: true,
    px: { at: (tt) => px.at(tt) + sway(tt) }, pz, dip: { at: (tt) => dip.at(tt) - popBob(tt) }, lean: new Track(0).to(tSet, g0, 3).to(tT, tT + 260, 1).to(tEnd, tEnd + 300, 0), roll: cst(0), twist: cst(0), yaw: cst(0),
    hp: new Track(0).to(tT, tT + 260, -6).to(tEnd, tEnd + 300, 0), hy: cst(0), hr: new Track(0).to(tT, tT + 260, k_(toe0) * 8).to(tEnd, tEnd + 300, 0), lw: new Track(0).to(0, 300, 0.5), look: () => V(0, 1.5, 3),
    steps, lift, fpitch: fp,
    armDir: (tt, s) => {
      const w = armW.at(tt) * swing(tt, s);
      const toeUp = clamp01((tt - tT) / 260) * (1 - clamp01((tt - tT - 260 - hold) / 380));
      return { kind: 'dir', upper: [0.13 + 0.12 * toeUp, -1, -0.02 + 0.16 * w], fore: [0.1 + 0.15 * toeUp, -1, 0.2 + 0.28 * w + 0.1 * toeUp] };
    },
    first: () => 'r', ev,
  };
}

// ---------- tai chi ----------
function taichiProg(X: Ctx2, spec: FlowSpec): Prog {
  const { C, rr } = X;
  const T = TAICHI;
  const L = spec.side, Rr = other(L), kL = k_(L);
  const out = rr(T.out), dip0 = rr(T.dip), cyc = rr(T.cycle), X0 = rr(T.sweep), n = T.cycles;
  const lift = { l: new Track(0), r: new Track(0) };
  const fp = { l: new Track(0), r: new Track(0) };
  const steps: FStep[] = [];
  const ev: FlowEvents = { slides: [], pops: [], phases: {}, steps: [] };
  const px = new Keys(), pz = new Keys(), dip = new Keys(), yaw = new Keys(), twist = new Keys(), lean = new Keys();
  const H: Record<Side, Keys> = { l: new Keys(), r: new Keys() };
  /** A hand key (pelvis frame: x left, y over the hips joint, z forward; the fingers, the palm normal). */
  const hk = (s: Side, t: number, p: [number, number, number], f: [number, number, number], nrm: [number, number, number], stop = false) => {
    const fv = V(...f).normalize(), nv = ortho(V(...nrm), fv);
    H[s].add(t, [...p, fv.x, fv.y, fv.z, nv.x, nv.y, nv.z], stop);
  };
  const RH = X.restHand;
  const restKey = (s: Side, t: number) => hk(s, t, [RH[s].p.x, RH[s].p.y, RH[s].p.z], [RH[s].f.x, RH[s].f.y, RH[s].f.z], [RH[s].n.x, RH[s].n.y, RH[s].n.z], true);
  const fx = { l: C.foot.l.x, r: C.foot.r.x }, fz = { l: C.foot.l.z, r: C.foot.r.z };
  const both = (fn: (s: Side, k: number) => void) => { fn('l', 1); fn('r', -1); };

  // ---- commencement ----
  both((s) => restKey(s, 0));
  both((s) => restKey(s, 800));
  for (const k of [px, pz, yaw, twist, lean]) k.add(0, 0, true);
  dip.add(0, 0, true).add(300, 0.02, true);
  // the weight onto the other foot, the lead foot out to the side, back to the middle
  px.add(250, 0, true).add(650, fx[Rr] * 0.95, true);
  steps.push({ s: L, t0: 650, t1: 1150, to: { x: fx[L] + kL * out, z: fz[L] }, arc: 0.04 });
  fp[L].to(650, 850, 8).to(1000, 1150, 0);
  px.add(1550, kL * out / 2, true);
  ev.phases.commence = [0, 0];
  // the arms float up (wrists leading), then press down as the knees bend
  both((s, k) => hk(s, 1550, [k * 0.2, 0.12, 0.24], [0, -0.85, 0.5], [0, -0.4, -0.9]));
  both((s, k) => hk(s, 2250, [k * 0.21, 0.4, 0.4], [k * -0.05, -0.15, 1], [0, -1, 0.05]));
  both((s, k) => hk(s, 3250, [k * 0.21, 0.04, 0.3], [k * -0.1, 0, 1], [0, -1, 0], true));
  dip.add(2250, 0.025).add(3250, dip0, true);
  pz.add(1550, 0, true);
  ev.phases.commence = [0, 3250];

  // ---- cloud hands ----
  const c0 = 3800, cy = 0.33, Ry = 0.22, w = 0.075, zc = 0.42;
  const cx = kL * out / 2;
  const cloud = (s: Side, th: number): { p: [number, number, number]; f: [number, number, number]; n: [number, number, number] } => {
    const k = k_(s);
    // (the lead hand: up on the far side, across at the top toward its own side, down there, back across the bottom)
    const h = s === L ? Math.sin(th) : -Math.sin(th);
    const xx = cx + kL * (-X0 * Math.cos(th)) + (s === L ? kL * w : -kL * w);
    const top = (h + 1) / 2;
    return {
      p: [xx, cy + Ry * h, zc - 0.05 * h],
      f: [lerp(-k * 0.75, -k * 0.45, top), lerp(-0.35, 0.85, top), lerp(0.4, 0.2, top)],
      n: [lerp(0, -k * 0.2, top), lerp(0.25, -0.05, top), -1],
    };
  };
  const th0 = 1.5 * Math.PI;
  // into the first position: the following hand up in front of the face, the lead hand low
  both((s) => { const c = cloud(s, th0); hk(s, c0, c.p, c.f, c.n); });
  const nk = 8 * n;
  for (let q = 1; q <= nk; q++) {
    const th = th0 + (2 * Math.PI * q) / 8;
    const tq = c0 + (cyc * q) / 8;
    both((s) => { const c = cloud(s, th); hk(s, tq, c.p, c.f, c.n, q === nk); });
  }
  for (let q = 0; q <= 4 * n; q++) {
    const th = th0 + (2 * Math.PI * q) / 4, tq = c0 + (cyc * q) / 4;
    // the weight and the waist follow the hands toward the lead side (+ cos)
    const c = -Math.cos(th);
    px.add(tq, cx + kL * T.shift * c, q === 0 || q === 4 * n);
    yaw.add(tq, kL * T.turn * c, q === 0 || q === 4 * n);
    twist.add(tq, kL * T.chest * c, q === 0 || q === 4 * n);
    dip.add(tq, dip0 + 0.012 * Math.abs(c), q === 4 * n);
  }
  const c1 = c0 + n * cyc;
  ev.phases.clouds = [c0, Math.round(c1)];

  // ---- brush knee (the lead foot steps forward) ----
  const b0 = c1, step = T.step;
  const fL = { x: fx[L] + kL * (out - 0.02), z: fz[L] + step };
  // the weight onto the back foot, the waist turned to the back side; the hands circle: the back hand down and up by the ear, the lead hand across to the chest
  px.add(b0 + 800, fx[Rr] * 0.9 + kL * 0.0, true);
  yaw.add(b0 + 800, -kL * 18);
  twist.add(b0 + 800, -kL * 10);
  hk(Rr, b0 + 650, [-kL * 0.26, 0.24, 0.24], [0, -0.3, 0.9], [kL * 0.4, 0.5, -0.2]);
  hk(Rr, b0 + 1200, [-kL * 0.27, 0.45, 0.14], [kL * 0.1, 1, 0.2], [kL * 0.35, 0, 1]);
  hk(L, b0 + 950, [-kL * 0.04, 0.34, 0.3], [-kL, 0, 0.35], [0, -1, 0]);
  // the step: heel first, then the foot down
  steps.push({ s: L, t0: b0 + 850, t1: b0 + 1450, to: fL, arc: 0.05 });
  fp[L].to(b0 + 1250, b0 + 1450, -12).to(b0 + 1550, b0 + 1800, 0);
  yaw.add(b0 + 1450, kL * 4);
  twist.add(b0 + 1450, 0);
  pz.add(b0 + 1450, 0.02, true);
  // the weight forward into the bow stance: the lead hand brushes past the knee, the back hand pushes forward
  const bowZ = lerp(fz[Rr], fL.z, 0.66), bowX = lerp(fx[Rr], fL.x, 0.62);
  px.add(b0 + 2450, bowX, true);
  pz.add(b0 + 2450, bowZ, true);
  yaw.add(b0 + 2450, 0, true);
  twist.add(b0 + 2450, 0, true);
  dip.add(b0 + 800, dip0 + 0.01).add(b0 + 2450, dip0 + 0.025, true);
  lean.add(b0 + 1450, 0).add(b0 + 2450, 4, true);
  hk(L, b0 + 1900, [kL * 0.1, 0.04, 0.36], [kL * 0.2, -0.1, 1], [0, -1, 0]);
  hk(L, b0 + 2450, [kL * 0.27, -0.06, 0.2], [kL * 0.1, -0.1, 1], [0, -1, 0], true);
  hk(Rr, b0 + 1900, [-kL * 0.17, 0.45, 0.3], [0, 1, 0.3], [kL * 0.2, 0, 1]);
  hk(Rr, b0 + 2450, [-kL * 0.05, 0.42, 0.52], [0, 1, 0.2], [0, 0.1, 1], true);
  const b1 = b0 + 2450;
  ev.phases.brush = [Math.round(b0), Math.round(b1)];

  // ---- closing ----
  const e0 = b1;
  // the weight back, the hands drawn in and crossed in front of the chest
  px.add(e0 + 700, fx[Rr] * 0.95, true);
  pz.add(e0 + 700, fz[Rr] + 0.03, true);
  hk(L, e0 + 750, [-kL * 0.03, 0.32, 0.4], [-kL * 0.6, 0.7, 0.3], [0, 0, -1]);
  hk(Rr, e0 + 750, [kL * 0.03, 0.35, 0.43], [kL * 0.6, 0.7, 0.3], [0, 0, -1]);
  // the lead foot back beside the other at the open stance; to the middle
  steps.push({ s: L, t0: e0 + 750, t1: e0 + 1200, to: { x: fx[L] + kL * out, z: fz[L] }, arc: 0.04 });
  px.add(e0 + 1400, cx, true);
  pz.add(e0 + 1400, 0, true);
  // the hands apart and floating down, the knees straightening
  both((s, k) => hk(s, e0 + 1450, [k * 0.2, 0.3, 0.38], [k * -0.05, 0, 1], [0, -1, 0]));
  both((s, k) => hk(s, e0 + 2100, [k * 0.21, 0.02, 0.26], [k * -0.05, -0.2, 1], [0, -1, 0]));
  dip.add(e0 + 1400, dip0 * 0.8).add(e0 + 2150, 0.015, true);
  // the lead foot in to the rest stance, the hands down to the sides
  px.add(e0 + 2150, fx[Rr] * 0.9, true);
  steps.push({ s: L, t0: e0 + 2200, t1: e0 + 2600, to: { x: fx[L], z: fz[L] }, arc: 0.035 });
  px.add(e0 + 2850, 0, true);
  both((s) => restKey(s, e0 + 2800));
  dip.add(e0 + 2850, 0, true);
  const total = e0 + 2950;
  ev.phases.close = [Math.round(e0), Math.round(total)];
  for (const k of [yaw, twist, lean]) k.add(total, 0, true);
  pz.add(total, 0, true);

  // the hands: their splines in the pelvis frame (the start's heading; y over the hips joint)
  for (const s of ['l', 'r'] as const) {
    const fn: GoalFn = (tt, g) => {
      const v = H[s].v(tt);
      const o = g.pos.hips;
      return fnGoal(s, V(o.x + v[0], o.y + v[1], o.z + v[2]), PALM_PT, V(v[3], v[4], v[5]), V(v[6], v[7], v[8]), TAICHI.elbow);
    };
    X.lines[s].segs = [];
    X.lines[s].t = 0;
    X.lines[s].hold('!form', total + 60, fn);
  }
  // the eyes on the upper hand through the clouds, ahead otherwise
  const lw = new Track(0.4).to(c0 - 400, c0, 0.65).to(c1 - 300, c1 + 200, 0.45);
  const look = (tt: number) => {
    if (tt < c0 - 400 || tt > c1 + 200) return V(0, 1.45, 3);
    const a = H.l.v(tt), b = H.r.v(tt), u = a[1] > b[1] ? a : b;
    return V(u[0] * 3.2, C.hyStand - dip.at(tt) + u[1] + 0.05, Math.max(0.6, u[2] * 3.2));
  };
  return {
    total, dyn: false,
    px, pz, dip, lean, roll: cst(0), twist, yaw,
    hp: cst(0), hy: cst(0), hr: cst(0), lw, look,
    steps, lift, fpitch: fp, first: () => L, ev,
  };
}

// ---------- the stretches ----------
function stretchProg(X: Ctx2, spec: FlowSpec): Prog {
  const { C, rr, go } = X;
  const S = STRETCH;
  const a = spec.side, b = other(a);
  const lift = { l: new Track(0), r: new Track(0) };
  const fp = { l: new Track(0), r: new Track(0) };
  const steps: FStep[] = [];
  const ev: FlowEvents = { slides: [], pops: [], phases: {}, steps: [] };
  const px = new Track(0), pz = new Track(0), dip = new Track(0), lean = new Track(0), roll = new Track(0);
  const hp = new Track(0), lw = new Track(0.4);
  const fx = { l: C.foot.l.x, r: C.foot.r.x }, fz = { l: C.foot.l.z, r: C.foot.r.z };
  /** The quad windows: the raised leg's weight (0 down, 1 folded), by side. */
  const fold: Record<Side, Track> = { l: new Track(0), r: new Track(0) };
  const pull: Record<Side, Track> = { l: new Track(0), r: new Track(0) };
  const straightW: Record<Side, Track> = { l: new Track(0), r: new Track(0) };
  /** The raised leg's knee and ankle when folded (run frame), from the hip on the posed body. */
  const quadPlace = (s: Side, g: FkResult, tt: number): { knee: Vector3; ankle: Vector3 } => {
    const hip = g.pos[`${s}_hip`];
    const f = V(0, 0, 1), u = V(0, 1, 0);
    const a1 = (S.thigh - 5 * pull[s].at(tt)) * DEG, a2 = a1 - S.knee * DEG;
    const d1 = u.clone().multiplyScalar(-Math.cos(a1)).addScaledVector(f, Math.sin(a1));
    const d2 = u.clone().multiplyScalar(-Math.cos(a2)).addScaledVector(f, Math.sin(a2));
    const knee = hip.clone().addScaledVector(d1, THIGH).add(V(-k_(s) * 0.01, 0, 0));
    return { knee, ankle: knee.clone().addScaledVector(d2, SHIN) };
  };
  // the hand round the instep of the folded foot (the palm on its top, just in front of the ankle), the fingers round its inside
  const ankleG = (s: Side): GoalFn => (_t, g) => {
    const an = g.pos[`${s}_ankle`], q = g.rot[`${s}_ankle`];
    const k = k_(s);
    const up = V(0, 1, 0).applyQuaternion(q), fwd = V(0, 0, 1).applyQuaternion(q);
    const p = an.clone().addScaledVector(fwd, S.grip[0]).addScaledVector(up, S.grip[1]);
    return fnGoal(s, p, PALM_PT, V(-k, 0, 0).applyQuaternion(q).addScaledVector(fwd, 0.3), up.clone().negate(), 30);
  };
  // the free arm out to the side for balance, a little down
  const sideG = (s: Side): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    return fnGoal(s, at(Cf, k * 0.62, -0.08, 0.08), PALM_PT, dir(Cf, k, -0.25, 0.1), dir(Cf, 0, -1, 0), 20);
  };
  let t = 150;
  // ---- the quad stretches: a, then b ----
  for (const s of [a, b] as const) {
    const st = other(s);
    const q0 = t;
    // the weight over the standing foot, its leg straightened
    px.to(q0, q0 + 450, fx[st] * 0.95);
    roll.to(q0, q0 + 450, S.quadRoll * k_(s));
    straightW[st].to(q0 + 100, q0 + 500, 1);
    // the foot off the floor (the heel first), then the heel up behind to the glute; the hand to the instep
    fp[s].to(q0 + 250, q0 + 450, 25);
    lift[s].to(q0 + 300, q0 + 450, 0.03);
    fold[s].to(q0 + 400, q0 + 1050, 1);
    go(s, q0 + 800, 'ankle', 320, ankleG(s));
    go(st, q0 + 400, 'side', 650, sideG(st));
    lean.to(q0 + 400, q0 + 1050, S.quadLean);
    const hold = rr(S.quadHold);
    const h0 = q0 + 1150, h1 = h0 + hold;
    // the knee drawn back a little in the hold
    pull[s].to(h0, h0 + 400, 1);
    ev.phases[`quad_${s}`] = [Math.round(h0), Math.round(h1)];
    // release: the hand off, the foot down (the last few cm straight down), the weight back to the middle
    go(s, h1, 'rest', 420, X.restG(s));
    go(st, h1, 'rest', 500, X.restG(st));
    pull[s].to(h1, h1 + 200, 0);
    fold[s].to(h1 + 60, h1 + 780, 0);
    lift[s].to(h1 + 780, h1 + 920, 0);
    fp[s].to(h1 + 740, h1 + 920, 0);
    lean.to(h1 + 60, h1 + 780, 0);
    straightW[st].to(h1 + 450, h1 + 800, 0);
    px.to(h1 + 780, h1 + 1080, 0);
    roll.to(h1 + 550, h1 + 950, 0);
    t = h1 + 820;
  }
  // ---- the lunge (the calf of the back leg a) into the half split (the hamstring of the front leg b) ----
  const l0 = t + 50;
  const len = rr(S.lunge);
  const front = { x: fx[b] * 0.85, z: fz[b] + len };
  // the weight onto the back foot, the front foot steps forward
  px.to(l0 - 150, l0 + 250, fx[a] * 0.85);
  steps.push({ s: b, t0: l0 + 150, t1: l0 + 600, to: front, arc: 0.05 });
  fp[b].to(l0 + 400, l0 + 600, -8).to(l0 + 600, l0 + 750, 0);
  // into the lunge: the pelvis forward (the back leg straight, its heel down), the hands onto the front thigh
  const lz = fz[a] + S.lungeAt * len;
  const backAnkle = ankleFrom({ x: fx[a], z: fz[a], yaw: 0 }, 0).pos;
  const hipLz = Math.sqrt(Math.max(0, STRAIGHT_LEN ** 2 - (lz - backAnkle.z) ** 2)) + backAnkle.y;
  const lungeDip = C.hyStand - (hipLz + 0.05) + 0.02;
  px.to(l0 + 550, l0 + 1000, (fx[a] + front.x) / 2);
  pz.to(l0 + 550, l0 + 1000, lz);
  dip.to(l0 + 550, l0 + 1000, lungeDip);
  lean.to(l0 + 550, l0 + 1000, S.lungeLean);
  // the palms on top of the front thigh (side by side)
  const thighG = (s: Side, along: number): GoalFn => (_t, g) => {
    const hip = g.pos[`${b}_hip`], kn = g.pos[`${b}_knee`];
    const th = kn.clone().sub(hip).normalize();
    const up = ortho(V(0, 1, 0), th);
    const p = hip.clone().lerp(kn, along).addScaledVector(up, 0.065).add(V(k_(s) * 0.035, 0, 0));
    return fnGoal(s, p, PALM_PT, th.clone().add(V(-k_(s) * 0.25, 0, 0)), up.clone().negate(), 25);
  };
  go(b, l0 + 580, 'thigh', 450, thighG(b, 0.55));
  go(a, l0 + 620, 'thigh2', 450, thighG(a, 0.42));
  const ch = rr(S.hold);
  ev.phases.calf = [Math.round(l0 + 1070), Math.round(l0 + 1070 + ch)];
  // back into the half split: the pelvis back and down, the front leg straight with its toes up, the hinge forward,
  // the hands slid down to the shin
  const s0 = l0 + 1070 + ch, s1 = s0 + 750;
  const splitLean = rr(S.splitLean);
  const sDip = S.splitDip;
  const frontAnk = ankleFrom({ x: front.x, z: front.z, yaw: 0 }, -S.toesUp).pos;
  const hipY = C.hyStand - sDip - 0.045;
  const sz = Math.max(fz[a] + 0.1, frontAnk.z - Math.sqrt(Math.max(0, (STRAIGHT_LEN * 0.95) ** 2 - (hipY - frontAnk.y) ** 2)) - 0.02);
  pz.to(s0, s1, sz);
  dip.to(s0, s1, sDip);
  lean.to(s0 + 100, s1, splitLean);
  fp[b].to(s0 + 100, s1, -S.toesUp);
  // (the palms just above the knee, on the front thigh: the shin is out of reach of a 66-70 deg hinge on this body)
  go(b, s0 + 150, 'shin', 600, thighG(b, 0.9));
  go(a, s0 + 200, 'shin2', 600, thighG(a, 0.8));
  hp.to(s0 + 200, s1, 10);
  const hh = rr(S.hold);
  ev.phases.hamstring = [Math.round(s1 + 50), Math.round(s1 + 50 + hh)];
  // up: the hands off, the trunk up, the pelvis back between the feet (both legs within reach), the toes down; then
  // the front foot steps back as the weight moves over the back foot
  const u0 = s1 + 50 + hh;
  go(b, u0, 'rest', 500, X.restG(b));
  go(a, u0, 'rest', 500, X.restG(a));
  const mz = fz[a] + 0.45 * len;
  const midY = Math.sqrt(Math.max(0, (STRAIGHT_LEN * 0.985) ** 2 - (front.z - mz) ** 2)) + backAnkle.y;
  lean.to(u0, u0 + 550, 0);
  pz.to(u0, u0 + 400, mz);
  dip.to(u0 + 200, u0 + 550, C.hyStand - (midY + 0.05));
  fp[b].to(u0, u0 + 400, 0);
  hp.to(u0, u0 + 450, 0);
  steps.push({ s: b, t0: u0 + 550, t1: u0 + 1050, to: { x: fx[b], z: fz[b] }, arc: 0.05 });
  px.to(u0 + 300, u0 + 650, fx[a] * 0.9);
  pz.to(u0 + 550, u0 + 1050, fz[a] + 0.02);
  dip.to(u0 + 600, u0 + 1100, 0);
  px.to(u0 + 1000, u0 + 1300, 0);
  pz.to(u0 + 1050, u0 + 1300, 0);
  t = u0 + 1150;
  // ---- the shoulder stretches: arm a across the chest, the other forearm pressing it in; then b ----
  const acrossG = (s: Side): GoalFn => (_t, g) => {
    const Cf = frameOf(g, 'chest'), k = k_(s);
    return fnGoal(s, at(Cf, -k * 0.27, 0.13, 0.17), PALM_PT, dir(Cf, -k, 0.05, -0.1), dir(Cf, 0, 0, -1), 0);
  };
  const pressG = (s: Side, arm: Side): GoalFn => (_t, g) => {
    const el = g.pos[`${arm}_elbow`], wr = g.pos[`${arm}_wrist`];
    const p = el.clone().lerp(wr, 0.12).add(V(0, -0.01, 0.06));
    return fnGoal(s, p, PALM_PT, V(0, 1, 0.1), V(0, 0, -1), 20);
  };
  const across: [Side, number, number][] = [];
  for (const [arm, helper] of [[a, b], [b, a]] as const) {
    const p0 = t;
    go(arm, p0, 'across', 430, acrossG(arm));
    go(helper, p0 + 100, `press_${arm}`, 400, pressG(helper, arm));
    lw.to(p0, p0 + 400, 0.3);
    const ph = rr(S.shoulderHold);
    ev.phases[`shoulder_${arm}`] = [Math.round(p0 + 520), Math.round(p0 + 520 + ph)];
    go(helper, p0 + 520 + ph, 'rest', 360, X.restG(helper));
    go(arm, p0 + 560 + ph, 'rest', 400, X.restG(arm));
    across.push([arm, p0 - 1, p0 + 520 + ph + 400]);
    t = p0 + 520 + ph + 240;
  }
  const total = t + 300;
  return {
    total, dyn: false,
    px, pz, dip, lean, roll, twist: cst(0), yaw: cst(0),
    hp, hy: cst(0), hr: cst(0), lw, look: (tt) => (tt > s0 && tt < u0 + 300 ? V(0, 0.15, 1.2) : V(0, 1.45, 3)),
    steps, lift, fpitch: fp,
    legFix: (tt, g) => {
      for (const s of ['l', 'r'] as const) {
        const w = fold[s].at(tt);
        if (w > 0.001) { const pl = quadPlace(s, g, tt); return { s, w, knee: pl.knee, ankle: pl.ankle, point: S.point }; }
      }
      return undefined;
    },
    straight: (tt) => {
      for (const s of ['l', 'r'] as const) { const w = straightW[s].at(tt); if (w > 0.001) return { s, w }; }
      return undefined;
    },
    // (in a shoulder stretch the arm across first: the helper hand reads its elbow)
    first: (tt) => { for (const [arm, w0, w1] of across) if (tt >= w0 && tt < w1) return arm; return a; }, ev,
  };
}

/** A staged moonwalk / tai chi form / stretch of the clip (clip.flow, compile.ts; absolute ms): its window, kind, side; dyn: the moonwalk's moving support; steps: a tai chi form's / a stretch's steps (a moving support there only); slides: a foot flat and gliding on the floor on purpose (the judge's foot_sliding skips that foot there); phases: the named parts. */
export interface ClipFlow {
  kind: FlowKind; side: Side; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  slides?: [Side, number, number][]; pops?: number[]; glide?: [number, number]; toe?: [number, number];
  phases?: Record<string, [number, number]>;
  /** The steps of a tai chi form / a stretch (a foot off the floor, the weight moving across): the judge's moving support there only. */
  steps?: [number, number][];
}
export { handPoint as flowHandPoint };
