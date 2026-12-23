// Marching and standing to attention (docs/marchpray.md): "march like a soldier", "march in place" (mark time),
// "salute and march", "stand at attention" (and a "goose step", only when named) are staged for the whole clip,
// solved per frame on the fall pass's body model.
//
// Why: the router's picks were the library's 'march' legs (a left-knee-up still with an in-place knee alternation,
// legcycle.ts) under swing_forward / swing_back arm stills and a proud_chest spine (audit; out/marchpray/before, seeds
// 5101-5106). "march like a soldier" never travelled (6/6 'stay' beats), the arms were frozen (no counter-swing), the
// rhythm was the leg cycle's ~1.85 steps/s with no halt; "stand at attention" was self-correct customs.
//
// The drill (run frame: +z forward, +x the character's left):
//   - attention: heels together (feet ~14 cm apart at the ankles, toes turned out ~12 deg each), the left foot brought
//     in to the right with a knee lift and a stamp, the arms straight at the sides (thumbs along the seams), the chest
//     out, the chin up, the eyes front; held still (a slow breath only);
//   - march: steps off with the left foot at 116-120 paces / min (500-520 ms a pace) and ~0.55 m a pace, the swing knee
//     driven up (the foot ~19 cm off the floor mid-swing) and planted heel first, the pelvis carried level and straight
//     ahead (no trunk lean or twist, ~1 cm of side sway); the arms swing straight (elbows ~10 deg) opposite to the legs,
//     the front hand up to shoulder height (~80-85 deg), the back one ~35 deg behind, crisply (a short hold at each end);
//   - in place (mark time): the same cadence with the knees higher (the thigh ~55-60 deg), the feet coming back to
//     their own spots;
//   - goose step (named only): the swing leg straight, kicked up to ~55 deg with the toes pointed, planted flat;
//   - salute: the right hand to the brow (face-reach.touchFace 'salute': the fingertips at the outer brow, the elbow
//     out), held ~1.3 s, cut away to the side; "salute and march" salutes at the halt first and then marches off;
//   - the halt: on the last pace the trailing foot is brought in beside the leading one with a knee lift and a stamp,
//     the arms snap to the sides, held at attention.
// Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, OFFSETS, eulerToQuat, quatToEuler, type JointPose } from './skeleton.js';
import { ankleFrom } from './gait.js';
import { solveBody, type ArmDir, type Body, type LegPlant } from './fall.js';
import { armSwing, ctxOf, type Ctx } from './ball.js';
import { touchFace } from './face-reach.js';

/** false = the old behaviour (the beats' picks: the 'march' leg cycle; env HUMANOID_MARCH=0). */
export const MARCH_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_MARCH !== '0' };

export type MarchKind = 'march' | 'attention';
export interface MarchSpec {
  /** march: paces (forward, or in place); attention: come to attention and hold it. */
  kind: MarchKind;
  /** Mark time on the spot (no travel). */
  inPlace: boolean;
  /** A salute (the right hand to the brow) at the halt before marching off / while at attention. */
  salute: boolean;
  /** A straight-legged goose step (only when the words name it). */
  goose: boolean;
  /** A named number of paces ("march ten steps"). */
  paces?: number;
}

// ---------- words ----------
const MARCH_W = /\bmarch(?:es|ed|ing)?\b|\bquick[- ]march\w*|\bmark(?:s|ed|ing)? time\b|\bgoose[- ]?step\w*/;
/** The month, a protest's / time's march, a song: left alone. */
const NOT_MARCH = /\b(?:in|of|on|since|until|till|by|early|late|mid|this|last|next|every|during|through|from|before|after)\s+march\b|\bmarch\s+(?:madness|\d+\w*|first|second|third|fourth|fifth|the\s+\d+\w*|of\s+(?:time|progress|history|the\s+penguins|science|technology|civilization|the\s+years|events)|break|equinox|hare)\b|\bthe march of\b|\bmarch(?:es|ed|ing)? (?:on|toward|towards) (?:washington|rome|progress)\b|\bmarching orders\b|\bsteal (?:a )?march\b|\bmarch\s+\d|\bwedding march\b|\bfuneral march\b|\bmarching band\b/;
/** Staged elsewhere (stairs, an instrument, a robot, a ball, a door, a dance, water, a carried load): left alone. */
const OTHER_W = /\bstairs?\b|\bstaircase\b|\bsteps? (?:up|down)\b|\bladder\b|\bdrum\w*|\btrumpet\w*|\bbugle\w*|\bflute\w*|\bguitar\w*|\bbagpipe\w*|\brobot\w*|\bball\b|\bdoor\w*|\bdanc\w*|\bswim\w*|\bwater\b|\bcarr(?:y|ies|ied|ying)\b|\bflag\b|\brifle\b|\bgun\b|\bsword\b|\bbaton\b|\bkneel\w*|\bknelt\b|\bpray\w*/;
const ATTN_W = /\b(?:stand|stands|standing|stood|snap(?:s|ped|ping)?|come|comes|came|coming|spring(?:s|ing)?|sprang|jump(?:s|ed|ing)?|stay(?:s|ed|ing)?|be|get|gets|got)\s+(?:\w+\s+){0,2}?(?:to|at|into)\s+attention\b|\bat attention\b|^\s*(?:ten[- ]?)?(?:hut|attention)!*\s*$/;
const SALUTE_W = /\bsalut(?:e|es|ed|ing)\b/;
const IN_PLACE_W = /\bin place\b|\bon the spot\b|\bon the same spot\b|\bmark(?:s|ed|ing)? time\b|\bstationary\b|\bwithout (?:moving|going) (?:forward|anywhere)\b|\bin position\b/;
const GOOSE_W = /\bgoose[- ]?step\w*/;
const N_W: Record<string, number> = { four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, sixteen: 16, twenty: 20 };

/** The march / attention a prompt names, or undefined. */
export function marchOf(text: string): MarchSpec | undefined {
  const s = (text ?? '').toLowerCase();
  if (OTHER_W.test(s)) return undefined;
  const march = MARCH_W.test(s) && !NOT_MARCH.test(s);
  const attn = ATTN_W.test(s);
  if (!march && !attn) return undefined;
  const spec: MarchSpec = { kind: march ? 'march' : 'attention', inPlace: IN_PLACE_W.test(s), salute: SALUTE_W.test(s), goose: GOOSE_W.test(s) };
  const m = /\b(\d{1,2}|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|sixteen|twenty)\s+(?:paces|steps|strides)\b/.exec(s);
  if (m && march) { const n = /^\d+$/.test(m[1]) ? Number(m[1]) : N_W[m[1]]; if (n >= 2 && n <= 24) spec.paces = n; }
  return spec;
}

interface BeatLike { beatIndex: number; hand?: string; timing?: { moveMs?: number; holdMs?: number } }
interface PlanLike { beats: { index: number; phrase: string }[] }
export interface MarchBeat { beatIndex: number; budgetMs?: number }
export interface MarchRun { spec: MarchSpec; beats: MarchBeat[] }

/** The march run: every beat of the clip (the prompt names the march; the drill takes the whole clip). */
export function marchRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): MarchRun | undefined {
  if (!MARCH_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec = marchOf(d.prompt);
  if (!spec) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })) };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function marchParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- helpers ----------
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const HIPS_Y = OFFSETS.hips[1];
/** Hip to ankle at full stretch the solve allows a flat foot (m). */
const REACH = 0.814;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const ramp = (t: number, a: number, b: number) => ss((t - a) / Math.max(1, b - a));
const bump = (t: number, a: number, b: number) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));

/** Monotone cubic through (t, v) keys (Fritsch-Carlson; flat beyond the ends; a key that turns back is a held extreme). */
export function track(keys: readonly (readonly [number, number])[]): (x: number) => number {
  const ks = [...keys].sort((a, b) => a[0] - b[0]).filter((k, i, a) => i === 0 || k[0] - a[i - 1][0] > 1e-6);
  const n = ks.length;
  const xs = ks.map((k) => k[0]), ys = ks.map((k) => k[1]);
  if (n === 1) return () => ys[0];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m: number[] = [0];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(0);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

/** A foot on the floor (or lifted `lift` m) at (x, z), pitched (+ = the heel up), turned `yaw` deg (+ = toes to the left). */
const plant = (x: number, z: number, pitch = 0, lift = 0, yaw = 0): LegPlant => ({ kind: 'plant', x, z, pitch, lift, yaw });
/** A free ankle at world point A with the foot at pitch p: as a plant with lift. */
function footAt(A: Vector3, pitch: number, yaw = 0): LegPlant {
  const a0 = ankleFrom({ x: 0, z: 0, yaw }, pitch).pos;
  return { kind: 'plant', x: A.x - a0.x, z: A.z - a0.z, pitch, yaw, lift: A.y - a0.y };
}
/** A planted foot's ankle (world). */
const ankleOf = (lg: LegPlant) => { const a = ankleFrom({ x: lg.x, z: lg.z, yaw: lg.yaw ?? 0 }, lg.pitch).pos; a.y += lg.lift ?? 0; return a; };
/** A planted foot's pitch so its ankle is within REACH of the hip (at least p0: the heel comes up, the toe stays). */
function reachPitch(lg: LegPlant, hip: Vector3, p0: number): number {
  for (let p = Math.max(0, p0); p <= 58; p += 0.5) {
    const a = ankleFrom({ x: lg.x, z: lg.z, yaw: lg.yaw ?? 0 }, p).pos;
    if (a.distanceTo(hip) <= REACH) return p;
  }
  return 58;
}
/** The hip joints (world) of a level pelvis at (px, hy, pz). */
const hipAt = (s: 'l' | 'r', px: number, hy: number, pz: number) => V(px + OFFSETS[`${s}_hip`][0], hy + OFFSETS[`${s}_hip`][1], pz + OFFSETS[`${s}_hip`][2]);

// ---------- the drill's constants ----------
/** The drill (m, ms, deg): attention's half stance and toe-out, the march's half track, the pace, the arm swing. */
export const DRILL = {
  attnX: 0.07, toeOut: 12, trackX: 0.085, pace: 0.52, paceMs: 510,
  /** The swing foot's lift mid-swing: travelling, in place, the stamp at attention / the halt. */
  lift: 0.23, liftInPlace: 0.32, liftStamp: 0.26,
  /** The front arm (deg forward: the hand to shoulder height), the back arm (deg back), the elbows' bend. */
  armFwd: 82, armBack: 35, elbow: 10,
  /** The chest out / the chin up (deg). */
  chest: 3, chin: 5,
} as const;

/** A frame of the drill. */
interface MFrame {
  px: number; pz: number; hy: number;
  /** Trunk pitch (deg, + forward) and roll. */
  lean: number; roll: number;
  legs: { l: LegPlant; r: LegPlant };
  /** Arm swing angles (deg, + forward) and elbow bends. */
  arm: { l: [number, number]; r: [number, number] };
  /** The arms' attention (thumbs on the seams: the arm hangs straight, a little behind). */
  attn: number;
  /** The right hand's salute weight (0..1). */
  salute: number;
  /** Chest out / chin up weights (0..1). */
  posture: number;
  /** A slow breath (deg of chest pitch). */
  breath: number;
}

/** The arms hanging at attention: straight down, a touch behind and in, the thumbs forward. */
const ATTN_ARM: ArmDir = { kind: 'dir', upper: [0.07, -1, -0.03], fore: [0.05, -1, 0.0] };

// ---------- the routine ----------
export interface MarchKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface MarchRoutine {
  keys: MarchKey[];
  durationMs: number;
  beatMs: Map<number, [number, number]>;
  /** Events (ms): the stamps (attention, the halt), each pace's foot strike, the salute's window, the march's window. */
  events: { stamps: number[]; strikes: [number, 'l' | 'r'][]; salute?: [number, number]; march?: [number, number]; halt?: number };
  /** The pace (ms), the paces taken, the travel (run frame z, m). */
  paceMs: number; paces: number; travel: number;
}
export interface MarchInput { run: MarchRun; from: JointPose; rest: JointPose; seed?: number }

interface Swing { foot: 'l' | 'r'; t0: number; t1: number; z0: number; z1: number; x0: number; x1: number; lift: number; yaw0: number; yaw1: number; stamp?: boolean }

/** Plans and solves the drill's frames. Pure. */
export function marchRoutine(inp: MarchInput): MarchRoutine {
  const { run, rest } = inp;
  const sp = run.spec;
  const seed = inp.seed ?? 0;
  const R = rng(seed * 53 + 11);
  const C: Ctx = ctxOf(rest);
  const budget = run.beats.reduce((a, b) => a + (b.budgetMs ?? 0), 0);
  const P = DRILL.paceMs * (0.98 + 0.04 * R()) * (sp.inPlace ? 1.02 : 1);
  const S = sp.inPlace ? 0 : DRILL.pace * (0.96 + 0.08 * R());
  const footRest = C.foot;
  // the attention stance: heels together beside the right foot's spot (the left foot is brought in to it)
  const zb = footRest.r.z;
  const attnL = { x: footRest.r.x + 2 * DRILL.attnX, z: zb }, attnR = { x: footRest.r.x, z: zb };
  const midX = (attnL.x + attnR.x) / 2;
  const track0 = { l: midX + DRILL.trackX, r: midX - DRILL.trackX };
  const swings: Swing[] = [];
  const stamps: number[] = [];
  // 1. come to attention: the left foot in to the right, a knee lift and a stamp
  const tA0 = 220 + 60 * R(), tA1 = tA0 + 460;
  swings.push({ foot: 'l', t0: tA0, t1: tA1, x0: footRest.l.x, x1: attnL.x, z0: footRest.l.z, z1: attnL.z, lift: DRILL.liftStamp * 0.9, yaw0: 0, yaw1: DRILL.toeOut, stamp: true });
  stamps.push(tA1);
  let t = tA1 + 520 + 160 * R();
  // 2. the salute (at the halt, before stepping off / while at attention)
  let salute: [number, number] | undefined;
  if (sp.salute) {
    const s0 = t, s1 = s0 + 1300 + 250 * R();
    salute = [s0, s1];
    t = s1 + 320 + 450;
  }
  // 3. the paces
  const strikes: [number, 'l' | 'r'][] = [];
  let march: [number, number] | undefined;
  let halt: number | undefined;
  let paces = 0;
  if (sp.kind === 'march') {
    const n0 = sp.paces ?? (sp.inPlace ? 12 + 2 * Math.floor(R() * 3) : 8 + 2 * Math.floor(R() * 3));
    // (a longer clip asked for: more paces, up to 20)
    const n = sp.paces ? n0 : Math.min(20, Math.max(n0, Math.round(((budget || 0) - 3000) / P)) & ~1 || n0);
    paces = n;
    const tStep = t;
    const sw = 0.82 * P;
    const pos: Record<'l' | 'r', { x: number; z: number; yaw: number }> = { l: { x: attnL.x, z: zb, yaw: DRILL.toeOut }, r: { x: attnR.x, z: zb, yaw: -DRILL.toeOut } };
    for (let i = 0; i < n; i++) {
      const f: 'l' | 'r' = i % 2 === 0 ? 'l' : 'r';
      const t0 = tStep + i * P, t1 = t0 + sw;
      const z1 = zb + (sp.inPlace ? 0 : (i + 1) * S);
      // in place: the feet keep their own spots on the track; the first pace off attention moves out onto it
      const x1 = track0[f];
      swings.push({ foot: f, t0, t1, x0: pos[f].x, x1, z0: pos[f].z, z1, lift: sp.inPlace ? DRILL.liftInPlace : DRILL.lift, yaw0: pos[f].yaw, yaw1: sx(f) * 4 });
      pos[f] = { x: x1, z: z1, yaw: sx(f) * 4 };
      strikes.push([t1, f]);
    }
    // the halt: the trailing foot in beside the leading one, a knee lift and a stamp
    const f: 'l' | 'r' = n % 2 === 0 ? 'l' : 'r';
    const lead = other(f);
    const t0 = tStep + n * P + 40, t1 = t0 + 0.9 * P;
    const xLead = pos[lead].x, zLead = pos[lead].z;
    const x1 = xLead + sx(f) * 2 * DRILL.attnX;
    swings.push({ foot: f, t0, t1, x0: pos[f].x, x1, z0: pos[f].z, z1: zLead, lift: DRILL.liftStamp, yaw0: pos[f].yaw, yaw1: sx(f) * DRILL.toeOut, stamp: true });
    stamps.push(t1);
    halt = t1;
    march = [tStep, t1];
    t = t1 + 900 + 250 * R();
  } else {
    // attention held (a slow breath), a little longer when the beats ask for it
    t = Math.max(t + 1800, Math.min(t + 4000, budget || 0));
  }
  const dur = t;
  // ---- per-foot tracks: where each foot is (planted between swings) ----
  const footAt0 = (s: 'l' | 'r', tt: number): { leg: LegPlant; swinging: number } => {
    const mine = swings.filter((w) => w.foot === s);
    let x = footRest[s].x, z = footRest[s].z, yaw = 0;
    for (const w of mine) {
      if (tt <= w.t0) break;
      if (tt < w.t1) {
        const u = (tt - w.t0) / (w.t1 - w.t0);
        // horizontal: the knee drives the foot forward in the first two thirds; the stamp comes straight down
        const wh = w.stamp ? ss(u / 0.7) : ss(Math.pow(u, 0.72));
        // (in place the knee drives the foot a little forward of its spot and back down onto it)
        const ax = lerp(w.x0, w.x1, wh), az = lerp(w.z0, w.z1, wh) + (sp.inPlace && !w.stamp ? 0.13 * Math.sin(Math.PI * u) ** 1.2 : 0);
        // vertical: up fast to the knee's peak (~40%), held, down to the strike (a stamp: hard and late)
        const up = w.stamp ? Math.sin(Math.PI * Math.min(1, u / 0.84)) ** 0.7 * (u < 0.84 ? 1 : 0) : Math.sin(Math.PI * Math.pow(u, 0.85)) ** 0.75;
        const lift = w.lift * up;
        // the foot: off the toe (heel up) at lift-off, toe a little down in the air, flat (a heel strike travelling) at the strike
        const pitch = sp.goose ? 30 * Math.sin(Math.PI * u) - 6 * bump(u, 0.75, 1) : 18 * (1 - ss(u / 0.25)) + 10 * bump(u, 0.15, 0.85) - (sp.inPlace || w.stamp ? 0 : 7 * bump(u, 0.72, 1));
        const yw = lerp(w.yaw0, w.yaw1, ss(u));
        // the ankle point of a foot at (ax, az) with that pitch, lifted
        const base = ankleFrom({ x: ax, z: az, yaw: yw }, 0).pos;
        let A = V(base.x, base.y + lift, base.z);
        if (sp.goose && !w.stamp) {
          // the straight leg: the ankle on a circle about the hip (kicked up to ~55 deg), eased onto the lift-off and
          // strike points at the ends
          const hip = hipAt(s, pxT(tt), C.hyStand, pzT(tt));
          const th = (55 * Math.sin(Math.PI * Math.pow(u, 0.8)) ** 0.9 - 10 * (1 - u)) * DEG;
          const arc = (th0: number) => V(hip.x, hip.y - 0.8 * Math.cos(th0), hip.z + 0.8 * Math.sin(th0));
          const a0 = ankleFrom({ x: w.x0, z: w.z0, yaw: w.yaw0 }, 0).pos, a1 = ankleFrom({ x: w.x1, z: w.z1, yaw: w.yaw1 }, 0).pos;
          const c = arc(th);
          const hip0 = hipAt(s, pxT(w.t0), C.hyStand, pzT(w.t0)), hip1 = hipAt(s, pxT(w.t1), C.hyStand, pzT(w.t1));
          const e0 = a0.clone().sub(V(hip0.x, hip0.y - 0.8 * Math.cos(-10 * DEG), hip0.z + 0.8 * Math.sin(-10 * DEG)));
          const e1 = a1.clone().sub(V(hip1.x, hip1.y - 0.8, hip1.z));
          A = c.add(e0.multiplyScalar(1 - ss(u))).add(e1.multiplyScalar(ss(u)));
          A.x = lerp(w.x0, w.x1, ss(u)) + (a0.x - w.x0);
          A.y = Math.max(A.y, base.y);
        }
        return { leg: footAt(A, Math.max(-8, pitch), yw), swinging: up };
      }
      x = w.x1; z = w.z1; yaw = w.yaw1;
    }
    return { leg: plant(x, z, 0, 0, yaw), swinging: 0 };
  };
  // ---- the pelvis: over the feet, carried level straight ahead ----
  const ankle0 = { x: (footRest.l.x + footRest.r.x) / 2, z: (footRest.l.z + footRest.r.z) / 2 };
  const pzKeys: [number, number][] = [[0, 0]];
  const pxKeys: [number, number][] = [[0, 0]];
  {
    // attention: the weight onto the right foot while the left is in the air, then between the heels
    pxKeys.push([tA0, 0], [tA0 + 160, footRest.r.x - ankle0.x + 0.035], [tA1 - 60, footRest.r.x - ankle0.x + 0.035], [tA1 + 160, midX - ankle0.x]);
    if (march) {
      const pos = { l: { x: attnL.x, z: zb }, r: { x: attnR.x, z: zb } };
      pzKeys.push([march[0], 0]);
      pxKeys.push([march[0], midX - ankle0.x]);
      for (const w of swings.slice(1)) {
        pos[w.foot] = { x: w.x1, z: w.z1 };
        const st = other(w.foot);
        // mid-swing: over the stance foot (a small side sway); at the strike: between the feet, a little toward the front
        pxKeys.push([(w.t0 + w.t1) / 2, lerp((pos.l.x + pos.r.x) / 2, pos[st].x, 0.22) - ankle0.x]);
        pzKeys.push([w.t1, (pos.l.z + pos.r.z) / 2 + (w.stamp ? 0 : 0.06 * Math.sign(S)) - ankle0.z]);
        pxKeys.push([w.t1, (pos.l.x + pos.r.x) / 2 - ankle0.x]);
      }
      // the last strike's lean-in settles over the closed feet
      const zEnd = (pos.l.z + pos.r.z) / 2 - ankle0.z;
      pzKeys.push([march[1] + 250, zEnd]);
    }
  }
  const pzT = track(pzKeys), pxT = track(pxKeys);
  // ---- the arms: straight swings opposite to the legs, crisp at the ends ----
  const armK: Record<'l' | 'r', [number, number][]> = { l: [[0, 0]], r: [[0, 0]] };
  if (march) {
    const F = DRILL.armFwd * (sp.goose ? 0.9 : 1) + 4 * (R() - 0.5), B = -DRILL.armBack;
    armK.l.push([march[0], 0]); armK.r.push([march[0], 0]);
    for (const w of swings.slice(1, 1 + strikes.length)) {
      // the arm opposite the swinging foot is forward, held a moment (crisp), then swings through: travelling at the
      // foot's strike (the leg forward), in place at its knee's peak
      const ts = sp.inPlace ? w.t0 + 0.42 * (w.t1 - w.t0) : w.t1;
      armK[other(w.foot)].push([ts - 45, F], [ts + 25, F]);
      armK[w.foot].push([ts - 45, B], [ts + 25, B]);
    }
    // the halt: the arms cut to the sides as the closing foot comes in
    armK.l.push([halt! - 40, 0]); armK.r.push([halt! - 40, 0]);
  }
  const armT = { l: track(armK.l), r: track(armK.r) };
  const frameAt = (tt: number): MFrame => {
    const L = footAt0('l', tt), Rr = footAt0('r', tt);
    const px = pxT(tt) + ankle0.x * 0, pz = pzT(tt);
    // the pelvis stays level; the stamp and the strike's knee give a little
    const give = stamps.reduce((a, s0) => a + 0.012 * bump(tt, s0 - 20, s0 + 160), 0) + strikes.reduce((a, [s0]) => a + 0.008 * bump(tt, s0 - 30, s0 + 140), 0);
    const hy = C.hyStand - 0.001 - give;
    const posture = ramp(tt, tA0 - 100, tA1);
    const attn = ramp(tt, tA0, tA1 + 60) * (march ? 1 - ramp(tt, march[0] - 80, march[0] + 120) + ramp(tt, halt! - 160, halt! + 40) : 1);
    const lean = march && !sp.inPlace ? 1.2 * ramp(tt, march[0], march[0] + 600) * (1 - ramp(tt, halt! - 300, halt!)) : 0;
    const roll = 0;
    const salW = salute ? ramp(tt, salute[0], salute[0] + 320) * (1 - ramp(tt, salute[1], salute[1] + 300)) : 0;
    const breath = (march && tt > march[0] && tt < halt!) ? 0 : 0.5 * Math.sin((2 * Math.PI * tt) / 3600);
    return { px, pz, hy, lean, roll, legs: { l: L.leg, r: Rr.leg }, arm: { l: [armT.l(tt), DRILL.elbow], r: [armT.r(tt), DRILL.elbow] }, attn, salute: salW, posture, breath };
  };
  // ---- solve ----
  const n = Math.max(1, Math.round(dur / FRAME_MS));
  const beatMs = new Map<number, [number, number]>();
  const bs = run.beats;
  // beats: the first to attention (and the salute), the rest share the paces, the last ends at the halt's hold
  const inEnd = march ? march[0] : Math.min(dur, tA1 + 400);
  const moveEnd = march ? halt! : dur;
  if (bs.length === 1) beatMs.set(bs[0].beatIndex, [0, dur]);
  else if (bs.length === 2) { beatMs.set(bs[0].beatIndex, [0, inEnd]); beatMs.set(bs[1].beatIndex, [inEnd, dur]); }
  else {
    beatMs.set(bs[0].beatIndex, [0, inEnd]);
    const mid = bs.slice(1, -1);
    mid.forEach((b, i) => beatMs.set(b.beatIndex, [inEnd + ((moveEnd - inEnd) * i) / mid.length, inEnd + ((moveEnd - inEnd) * (i + 1)) / mid.length]));
    beatMs.set(bs[bs.length - 1].beatIndex, [moveEnd, dur]);
  }
  const beatAt = (tt: number) => { for (const [bi, [a, b]] of beatMs) if (tt >= a - 1e-6 && tt <= b + 1e-6) return bi; return bs[bs.length - 1].beatIndex; };
  const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
  const keys: MarchKey[] = [];
  for (let i = 1; i <= n; i++) {
    const tt = (dur * i) / n;
    const F = frameAt(tt);
    const j = solveDrill(C, F);
    let jj = j.joints;
    const wIn = tt < 300 ? ss(tt / 300) : 1;
    if (wIn < 1) {
      const j2 = { ...jj } as JointPose;
      for (const nm of UPPER) j2[nm] = slerpE(inp.from[nm], jj[nm], wIn);
      jj = j2;
    }
    keys.push({ tMs: Math.round(tt), joints: jj, root: j.root, beatIndex: beatAt(tt), kind: tt >= dur - 1e-6 ? 'pose' : 'hold' });
  }
  // each beat ends on a pose key (the last frame of its window)
  for (let i = 0; i < keys.length - 1; i++) if (keys[i + 1].beatIndex !== keys[i].beatIndex) keys[i].kind = 'pose';
  for (const [bi, w] of beatMs) beatMs.set(bi, [Math.round(w[0]), Math.round(w[1])]);
  const last = keys[keys.length - 1];
  return {
    keys, durationMs: Math.round(dur), beatMs,
    events: { stamps: stamps.map(Math.round), strikes: strikes.map(([a, f]) => [Math.round(a), f] as [number, 'l' | 'r']), ...(salute ? { salute: [Math.round(salute[0]), Math.round(salute[1] + 300)] as [number, number] } : {}), ...(march ? { march: [Math.round(march[0]), Math.round(march[1])] as [number, number] } : {}), ...(halt !== undefined ? { halt: Math.round(halt) } : {}) },
    paceMs: Math.round(P), paces, travel: Math.round((last?.root.z ?? 0) * 1000) / 1000,
  };
}

/** One frame of the drill: the stance through solveBody (planted feet kept reachable), the arms, the posture, the salute. */
function solveDrill(C: Ctx, F: MFrame): { joints: JointPose; root: { x: number; y: number; z: number; yaw: number } } {
  const lean = F.lean;
  const chestOut = DRILL.chest * F.posture;
  const pelvis: Euler = [lean * 0.45, 0, F.roll];
  const spine: Euler = [lean * 0.32 - chestOut * 0.35, 0, -F.roll * 0.5];
  const chest: Euler = [lean * 0.23 - chestOut * 0.65 - F.breath, 0, -F.roll * 0.3];
  const legs = { l: { ...F.legs.l }, r: { ...F.legs.r } };
  // the pelvis no higher than the flat (lifted or front) feet reach; a trailing planted foot comes up onto its toe
  let hy = F.hy;
  for (const s of ['l', 'r'] as const) {
    const lg = legs[s];
    const a = ankleOf(lg);
    if ((lg.lift ?? 0) > 0.002 || a.z >= F.pz - 0.04) {
      const hip = hipAt(s, F.px, hy, F.pz);
      const dxz = Math.hypot(hip.x - a.x, hip.z - a.z);
      const maxY = a.y + Math.sqrt(Math.max(0, REACH * REACH - dxz * dxz)) - OFFSETS[`${s}_hip`][1];
      if (hy > maxY) hy = maxY;
    }
  }
  for (const s of ['l', 'r'] as const) if (!((legs[s].lift ?? 0) > 0.002)) legs[s].pitch = reachPitch(legs[s], hipAt(s, F.px, hy, F.pz), legs[s].pitch);
  const swingArm = (s: 'l' | 'r'): ArmDir => {
    const [a, el] = F.arm[s];
    const sw = armSwing(a, el, 0.2);
    if (F.attn <= 0.001) return sw;
    // blend toward the attention arm (straight at the side)
    const mixD = (p: [number, number, number], q: [number, number, number]): [number, number, number] => { const v = V(...p).normalize().lerp(V(...q).normalize(), F.attn).normalize(); return [v.x, v.y, v.z]; };
    return { kind: 'dir', upper: mixD(sw.upper, ATTN_ARM.upper), fore: mixD(sw.fore, ATTN_ARM.fore) };
  };
  const B: Body = { px: F.px, pz: F.pz, hy, yaw: 0, pelvis, spine, chest, neck: [0, 0, 0], head: [0, 0, 0], legs, arms: { l: swingArm('l'), r: swingArm('r') }, ground: 'lift' };
  const fr = solveBody(B, C.rest, undefined, 'lift');
  const j = { ...fr.joints } as JointPose;
  // the head level (the trunk's pitch taken out), the chin up a little
  const trunk = pelvis[0] + spine[0] + chest[0];
  const chin = DRILL.chin * F.posture;
  j.neck = [-trunk * 0.5 - chin * 0.45, 0, 0];
  j.head = [-trunk * 0.5 - chin * 0.55, 0, 0];
  if (F.salute > 0.001) {
    const sal = touchFace(j, 'r', 'salute', { lean: 0 });
    if (sal) for (const nm of ['r_shoulder', 'r_elbow', 'r_wrist'] as JointName[]) j[nm] = slerpE(j[nm], sal.joints[nm], ss(F.salute));
  }
  return { joints: j, root: { ...fr.root } };
}

/** A staged march / attention (clip.march, compile.ts; absolute ms): its window (the judge's moving support: the paces, the stamps). */
export interface ClipMarch {
  kind: MarchKind; t0: number; t1: number; air: [number, number][]; dyn: boolean;
  inPlace?: boolean; salute?: boolean; goose?: boolean;
  paceMs: number; paces: number;
  events: MarchRoutine['events'];
}
