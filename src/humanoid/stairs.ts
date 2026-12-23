// Stairs (docs/stairs.md): "walk up the stairs", "walk down the stairs", "run up the stairs", "go upstairs", "climb
// the staircase" are staged on a staircase prop (props.ts STAIRS: 8 risers of 17 cm, 28 cm treads, a top landing),
// solved per frame: the feet are put flat on the treads step over step, the body rises (or lowers) one riser per
// step, the swing foot lifts over the nosing with a high knee (ascent) or reaches down toe first while the stance knee
// bends (descent), the trunk leans in a little, the arms swing, the gaze is on the steps ahead.
//
// Why: the walk is a flat gait (gait.ts) and grounding puts the lowest contact on y = 0, so "walk up the stairs" was a
// flat walk with march / lean_forward picks: no rise, no stair, no higher knee (audit 2026-12-23d, s3401-3403).
//
// The staircase is a height field in the prop's frame (props.ts stairHeightLocal) shared by this solve, the checks
// (judge/checks.ts, through props.ts terrainAt) and the renderer. The run plays raw to the clip's end (a real-motion
// window): the root carries the height of its own (State.y), the layers' stance / grounding would put it on the floor.
// Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName, Tempo } from './types.js';
import { JOINTS } from './types.js';
import { DEG, FOOT_HEEL, FOOT_TOE, JOINT_LIMITS, OFFSETS, fkFull, groundOffset, type JointPose } from './skeleton.js';
import { ankleFrom, solveLeg } from './gait.js';
import { lookAt, solveArm, type HandTarget } from './floorreach.js';
import { slerpEuler } from './motionlib/adapt.js';
import { STAIRS, LADDER, stairHeightLocal } from './props.js';

/** false = the old behaviour (a flat walk; env HUMANOID_STAIRS=0). */
export const STAIRS_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_STAIRS !== '0' };

export type StairKind = 'up' | 'down' | 'ladder';
export type StairPace = 'walk' | 'run';
export interface StairBeat {
  beatIndex: number;
  /** pre: stands before the climb (at the top of a descent); climb: on the stairs; post: stands at the end of it. */
  role: 'pre' | 'climb' | 'post';
  budgetMs?: number;
  tempo?: Tempo | string;
}
export interface StairRun { kind: StairKind; pace: StairPace; beats: StairBeat[]; /** risers (stairs) or rungs climbed (ladder) */ n: number; /** the run starts at the clip's start (a descent starts on the top landing) */ startsTop: boolean }

// ---------- words ----------
const STAIR_N = /\b(?:stairs?|staircases?|stairways?|stairwells?|flights? of (?:stairs|steps)|upstairs|downstairs)\b|\b(?:up|down) (?:the |a |some |those |these )?(?:\w+ )?steps\b/;
const LADDER_N = /\bladders?\b/;
const UP_W = /\b(?:up|upstairs|ascend\w*|climb\w*|mount\w*)\b/;
const DOWN_W = /\b(?:down|downstairs|descend\w*)\b/;
const MOVE_V = /\b(?:walk\w*|run\w*|ran|jog\w*|sprint\w*|dash\w*|rac(?:e|es|ed|ing)|hurr\w*|rush\w*|climb\w*|go(?:es|ing)?|went|head\w*|trudg\w*|march\w*|stomp\w*|tiptoe\w*|creep\w*|sneak\w*|ascend\w*|descend\w*|step\w*|bound\w*|bolt\w*|scrambl\w*|make (?:\w+ )?way|makes (?:\w+ )?way|take|takes|taking|limp\w*|stroll\w*|plod\w*|skip\w*|hop\w*|mount\w*)\b/;
/** Not a climb: sitting / lying / falling on the stairs (fall.ts and chair.ts own those), pointing at them. */
const NOT_CLIMB = /\b(?:sit\w*|sat|seated|lie|lies|lying|lay|fall\w*|fell|trip\w*|tumbl\w*|slip\w*|point\w* (?:at|to)|look\w* (?:at|up at|down at))\b[^.;]{0,30}\b(?:stairs?|steps|ladder)\b/;
const RUN_W = /\b(?:run\w*|ran|jog\w*|sprint\w*|dash\w*|rac(?:e|es|ed|ing)|hurr\w*|rush\w*|bound\w*|bolt\w*|scrambl\w*|quickly|fast)\b/;
/** A beat that ends the climb: at the top / bottom, pausing, looking around. */
const END_BEAT = /\b(?:reach\w*|arriv\w*|at the (?:top|bottom)|on the (?:landing|top)|pauses?|paus\w*|stops?|stopp\w*|catch\w* (?:\w+ )?breath|looks? (?:around|back|out|down)|rests?|resting|settl\w*|stands?|standing|waits?)\b/;
/** Getting ready before the climb (on the spot). */
const PREP_BEAT = /\b(?:ready|readies|readying|prepar\w*|about to|gets? set|looks? (?:up|upward|down|toward|at)|eyes?|glanc\w*|launch\w*|leans? (?:into|forward to)|takes? a (?:deep )?breath|pauses?)\b/;
const NUMS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

/** The prompt climbs stairs / a ladder: its kind and pace, or undefined. */
export function stairKindOf(prompt: string): { kind: StairKind; pace: StairPace; n?: number } | undefined {
  const s = prompt.toLowerCase();
  if (NOT_CLIMB.test(s)) return undefined;
  const ladder = LADDER_N.test(s);
  if (!ladder && !STAIR_N.test(s)) return undefined;
  if (!MOVE_V.test(s) && !/\b(?:upstairs|downstairs)\b/.test(s)) return undefined;
  const pace: StairPace = RUN_W.test(s) ? 'run' : 'walk';
  const m = s.match(/\b(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (?:steps|stairs|rungs)\b/);
  const n0 = m ? (NUMS[m[1]] ?? Number(m[1])) : undefined;
  const n = n0 !== undefined && n0 >= 2 && n0 <= 14 ? n0 : undefined;
  if (ladder) {
    if (DOWN_W.test(s) && !UP_W.test(s.replace(/\bclimb\w* down\b/, ' '))) return undefined;
    return { kind: 'ladder', pace: 'walk', ...(n ? { n } : {}) };
  }
  const down = DOWN_W.test(s) && !/\bup\b|\bupstairs\b|\bascend\w*/.test(s);
  const up = UP_W.test(s) || /\bupstairs\b/.test(s);
  if (!down && !up) return undefined;
  return { kind: down ? 'down' : 'up', pace, ...(n ? { n } : {}) };
}

interface BeatLike { beatIndex: number; root?: string; poses?: Partial<Record<string, string>>; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { prompt?: string; beats: { index: number; phrase: string }[]; script?: { beats: { action: string; body?: Partial<Record<string, string>> }[] } }

/**
 * The stair run of a decision: from the beat that sets off up / down the stairs (its words, else the first stepping
 * beat, else the first beat) to the clip's end; a descent covers the whole clip (it starts on the top landing). The
 * beats after the climb that stop / reach the top / look around stand at the end of it. Undefined when the prompt
 * does not climb.
 */
export function stairRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): StairRun | undefined {
  if (!STAIRS_STAGING.on) return undefined;
  const k = stairKindOf(d.prompt ?? '');
  if (!k) return undefined;
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  if (!beats.length) return undefined;
  const words = (b: BeatLike) => `${d.plan.script?.beats[b.beatIndex]?.action ?? ''} ; ${d.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? ''}`.toLowerCase();
  const climbs = (b: BeatLike) => {
    const w = words(b);
    return /\b(?:climb\w*|ascend\w*|descend\w*|rungs?|upstairs|downstairs)\b/.test(w) || ((UP_W.test(w) || DOWN_W.test(w)) && (STAIR_N.test(w) || LADDER_N.test(w) || MOVE_V.test(w)));
  };
  // a beat on the spot that gets ready ("looks up, ready to climb", "leans forward to launch into the climb") is before it
  const prep = (b: BeatLike) => (b.root ?? 'stay') === 'stay' && PREP_BEAT.test(words(b)) && !/\b(?:climbs?|walks?|runs?|goes|heads?|steps?|starts?|begins?|sets? off)\b (?:\w+ )?(?:up|down)\b|\bstarts? (?:climbing|walking|running)\b/.test(words(b));
  let k0 = beats.findIndex((b) => climbs(b) && !prep(b) && !NOT_CLIMB.test(words(b)));
  if (k0 < 0) k0 = beats.findIndex((b) => (b.root ?? 'stay') !== 'stay');
  if (k0 < 0) k0 = beats.findIndex((b) => !prep(b));
  if (k0 < 0) k0 = 0;
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const out: StairBeat[] = [];
  const startsTop = k.kind === 'down';
  // the get-ready beats just before the climb stand at its foot (a descent: every beat before it, at the top)
  let p0 = k0;
  if (startsTop) p0 = 0;
  else while (p0 > 0 && prep(beats[p0 - 1])) p0--;
  for (let i = p0; i < k0; i++) out.push({ beatIndex: beats[i].beatIndex, role: 'pre', budgetMs: budget(beats[i]), tempo: beats[i].tempo });
  let post = false;
  for (let i = k0; i < beats.length; i++) {
    const b = beats[i];
    const w = words(b);
    if (i > k0 && !post) post = !climbs(b) && (b.root ?? 'stay') === 'stay' || (END_BEAT.test(w) && !/\b(?:continu\w*|keeps?|on up|on down|further)\b/.test(w) && (b.root ?? 'stay') === 'stay');
    out.push({ beatIndex: b.beatIndex, role: post ? 'post' : 'climb', budgetMs: budget(b), tempo: b.tempo });
  }
  const n = k.n ?? (k.kind === 'ladder' ? 6 : STAIRS.n);
  return { kind: k.kind, pace: k.pace, beats: out, n, startsTop };
}

/** Parts the stair staging drives on every beat of its run (self-correct keeps them). */
export function stairParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- timing and shape ----------
const TEMPO_K: Record<string, number> = { snappy: 0.88, normal: 1, slow: 1.25 };
/**
 * Per pace / direction: step time (ms, one foot to the next tread; stair ascent ~85-95 steps/min against ~105 on the
 * flat, descent a little slower and careful), swing share of the step, trunk lean (deg, + = forward), the knee dip of
 * the stance (m), the swing foot's extra lift (m), the arm swing (deg at the shoulder) and the elbow bend (deg).
 */
export const STAIR_SHAPE = {
  up: { stepMs: 680, swing: 0.74, lean: 8, dip: 0.02, lift: 0.05, arm: 11, elbow: 14, push: 14, land: 0 },
  upRun: { stepMs: 400, swing: 0.84, lean: 17, dip: 0.05, lift: 0.06, arm: 30, elbow: 75, push: 24, land: 8 },
  down: { stepMs: 700, swing: 0.7, lean: 2, dip: 0.03, lift: 0.03, arm: 8, elbow: 12, push: 14, land: 12 },
  downRun: { stepMs: 470, swing: 0.8, lean: 4, dip: 0.04, lift: 0.03, arm: 22, elbow: 60, push: 24, land: 18 },
} as const;
/** Ascent: the first riser this far ahead of the standing ankles (m); descent: the top nosing this far ahead of them. */
export const STAIR_START = { upRiser: 0.3, downNosing: 0.24 } as const;
/** The swing foot's sole keeps this clear of the treads and nosings (m). */
const CLEAR = 0.025;

const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const swingEase = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : 0.35 * u + 0.65 * u * u * (3 - 2 * u));
const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const ARMS: JointName[] = ['l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', ...ARMS];
const THIGH = Math.abs(OFFSETS.l_knee[1]);
const SHIN = Math.abs(OFFSETS.l_ankle[1]);
const LEG_MAX = (THIGH + SHIN) * 0.999;
const X = V(1, 0, 0), Y = V(0, 1, 0);
const _qx = new Quaternion();
function footQuat(pitchDeg: number): Quaternion {
  return new Quaternion().setFromAxisAngle(Y, 0).multiply(_qx.setFromAxisAngle(X, pitchDeg * DEG));
}
const innerClamp = (n: JointName, e: Euler): Euler => {
  const lim = JOINT_LIMITS[n];
  return [0, 1, 2].map((i) => (lim[i][1] - lim[i][0] < 1.5 ? Math.min(lim[i][1], Math.max(lim[i][0], e[i])) : Math.min(lim[i][1] - 0.5, Math.max(lim[i][0] + 0.5, e[i])))) as Euler;
};
/** Gaussian smoothing of a frame series (sigma in frames), edges held. */
function smooth(v: number[], sigma: number): number[] {
  if (sigma <= 0) return v.slice();
  const r = Math.ceil(sigma * 3);
  const w = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  return v.map((_, i) => {
    let a = 0, s = 0;
    for (let k = -r; k <= r; k++) { const x = v[Math.min(v.length - 1, Math.max(0, i + k))]; a += x * w[k + r]; s += w[k + r]; }
    return a / s;
  });
}

/** The staircase in the run's character frame (x = left, z = forward, the floor the run starts on at y = 0 for an ascent). */
export interface StairGeom {
  kind: StairKind;
  n: number;
  /** The prop (character frame): its origin (the foot of the first riser) and yaw (0 = up the flight is forward). */
  origin: { x: number; z: number; yaw: number };
  /** Start height of the run (m): 0 for an ascent, the landing for a descent. */
  y0: number;
  heightAt(x: number, z: number): number;
}

export function stairGeom(kind: StairKind, n: number): StairGeom {
  const T = STAIRS.tread, R = STAIRS.rise;
  if (kind === 'down') {
    const oz = STAIR_START.downNosing + (n - 1) * T;
    return { kind, n, origin: { x: 0, z: oz, yaw: 180 }, y0: n * R, heightAt: (x, z) => stairHeightLocal(n, -x, oz - z) };
  }
  const oz = STAIR_START.upRiser;
  return { kind, n, origin: { x: 0, z: oz, yaw: 0 }, y0: 0, heightAt: (x, z) => stairHeightLocal(n, x, z - oz) };
}

/** A foothold (character frame): the flat-foot ankle projection and the tread height under it. */
interface Hold { x: number; z: number; y: number }

/** Footholds of the climb in order (step k lands on holds[k-1]); the last one brings the trailing foot alongside. */
function holdsOf(g: StairGeom, xs: { lead: number; trail: number }): Hold[] {
  const T = STAIRS.tread, R = STAIRS.rise, n = g.n;
  const out: Hold[] = [];
  for (let k = 1; k <= n + 1; k++) {
    const x = k % 2 ? xs.lead : xs.trail;
    if (g.kind === 'down') {
      const d = STAIR_START.downNosing;
      // the ball of the foot near the nosing (the toe 2 cm back from it), the heel well on the tread; then the floor
      out.push(k <= n - 1 ? { x, z: d + k * T - 0.19, y: g.y0 - k * R } : { x, z: d + (n - 1) * T + 0.16, y: 0 });
    } else {
      const zr = STAIR_START.upRiser;
      // the heel 2 cm in front of the riser, the toes 4 cm short of the next one; the landing a little further on
      out.push(k <= n - 1 ? { x, z: zr + (k - 1) * T + 0.07, y: k * R } : { x, z: zr + (n - 1) * T + 0.14, y: n * R });
    }
  }
  return out;
}

export interface StairKey { tMs: number; joints: JointPose; offset: { x: number; z: number }; y: number; beatIndex: number; kind: 'pose' | 'hold' }
export interface StairRoutine {
  keys: StairKey[];
  durationMs: number;
  geom: StairGeom;
  /** Each beat's time window (ms from the run's start). */
  beatMs: Map<number, [number, number]>;
  /** Footstep landings (ms from the run's start) with their hold, per step. */
  steps: { foot: 'l' | 'r'; t0: number; t1: number; hold: Hold }[];
  /** The climb's [first toe-off, last landing] (ms). */
  climbMs: [number, number];
}
export interface StairInput { run: StairRun; from: JointPose; rest: JointPose; seed?: number }

interface FootState { ankle: Vector3; q: Quaternion; planted: boolean; level: number; swingU: number; pitch: number; hold?: Hold }

/** Plans the stair run's frames. Pure. */
export function stairRoutine(inp: StairInput): StairRoutine {
  if (inp.run.kind === 'ladder') return ladderRoutine(inp);
  const { run, rest } = inp;
  const down = run.kind === 'down';
  const shape = down ? (run.pace === 'run' ? STAIR_SHAPE.downRun : STAIR_SHAPE.down) : run.pace === 'run' ? STAIR_SHAPE.upRun : STAIR_SHAPE.up;
  const climbBeats = run.beats.filter((b) => b.role === 'climb');
  const tempo = climbBeats[0]?.tempo ?? 'normal';
  const P = Math.round(shape.stepMs * (run.pace === 'run' ? 1 : TEMPO_K[tempo] ?? 1));
  const S = Math.round(P * shape.swing);
  const g = stairGeom(run.kind, run.n);
  // the start: the feet of the pose the run starts from (standing, grounded)
  const g0 = groundOffset(inp.from, ZERO);
  const gRest = groundOffset(rest, ZERO);
  const f0 = fkFull(inp.from, { ...ZERO, y: g0 });
  const lead: 'l' | 'r' = (inp.seed ?? 0) % 2 ? 'l' : 'r';
  const trail: 'l' | 'r' = lead === 'l' ? 'r' : 'l';
  const xOf = (s: 'l' | 'r') => f0.pos[`${s}_ankle`].x;
  const start: Record<'l' | 'r', Hold> = { l: { x: xOf('l'), z: f0.pos.l_ankle.z, y: g.y0 }, r: { x: xOf('r'), z: f0.pos.r_ankle.z, y: g.y0 } };
  const holds = holdsOf(g, { lead: xOf(lead), trail: xOf(trail) });
  // the time line: pre beats (standing at the top of a descent), a weight shift, the steps, the settle, post beats
  const pre = run.beats.filter((b) => b.role === 'pre');
  const post = run.beats.filter((b) => b.role === 'post');
  const preMs = pre.map((b) => Math.max(900, Math.min(2500, b.budgetMs ?? 1200)));
  const T0 = preMs.reduce((a, b) => a + b, 0) + 260;
  const steps = holds.map((h, i) => {
    const foot = i % 2 ? trail : lead;
    const t0 = T0 + i * P;
    // the last step (the trailing foot alongside on the landing / the floor) is a shorter, unhurried one
    const t1 = t0 + (i === holds.length - 1 ? Math.round(S * 0.9) : S);
    return { foot, t0, t1, hold: h };
  });
  const climbEnd = steps[steps.length - 1].t1;
  const settle = 550;
  const postMs = post.map((b) => Math.max(900, Math.min(2500, b.budgetMs ?? 1200)));
  const dur = climbEnd + settle + postMs.reduce((a, b) => a + b, 0) + (post.length ? 0 : 350);
  const nF = Math.ceil(dur / FRAME_MS) + 1;
  const times = Array.from({ length: nF }, (_, i) => Math.min(dur, Math.round(i * FRAME_MS)));
  // per foot: its swings in order
  const swingsOf = (s: 'l' | 'r') => steps.filter((x) => x.foot === s);
  const env = (t: number) => ss((t - (T0 - 200)) / (P * 0.6)) * (1 - ss((t - climbEnd) / settle));
  const footAt = (s: 'l' | 'r', t: number): FootState => {
    const sw = swingsOf(s);
    let prev: Hold = start[s];
    let tOn = -1e9;
    for (let i = 0; i < sw.length; i++) {
      const w = sw[i];
      if (t < w.t0) {
        // planted on prev until w.t0: the heel rises into the push-off; a descent's landing rolls the heel down
        const push = shape.push * ss((t - (w.t0 - P * 0.32)) / (P * 0.32));
        const land = shape.land * (1 - ss((t - tOn) / (P * 0.24)));
        const pitch = Math.max(push, land);
        const a = ankleFrom({ x: prev.x, z: prev.z, yaw: 0 }, pitch);
        return { ankle: a.pos.add(V(0, prev.y, 0)), q: a.q, planted: true, level: prev.y, swingU: 0, pitch, hold: prev };
      }
      if (t < w.t1) {
        const u = (t - w.t0) / (w.t1 - w.t0);
        const A = ankleFrom({ x: prev.x, z: prev.z, yaw: 0 }, shape.push);
        A.pos.y += prev.y;
        const B = ankleFrom({ x: w.hold.x, z: w.hold.z, yaw: 0 }, shape.land);
        B.pos.y += w.hold.y;
        const up = w.hold.y > prev.y + 0.01, level = Math.abs(w.hold.y - prev.y) <= 0.01;
        // ascent: up first (the knee lifts, the shin swings back a little), then forward over the nosing onto the
        // tread; descent: forward off the nosing at the height of the tread below, then down onto the next one
        const zp = level ? swingEase(u) : up ? swingEase(clamp01((u - 0.2) / 0.8)) : swingEase(clamp01((u - 0.02) / 0.72));
        const yp = level ? 0 : up ? ss(clamp01(u / 0.5)) : ss(clamp01((u - 0.42) / 0.58));
        const back = up ? -0.025 * Math.sin(Math.PI * clamp01(u / 0.45)) : 0;
        const bump = (level ? 0.03 : shape.lift) * Math.sin(Math.PI * u);
        const ankle = V(lerp(A.pos.x, B.pos.x, zp), lerp(A.pos.y, B.pos.y, yp) + bump, lerp(A.pos.z, B.pos.z, zp) + back);
        // the foot: off the toe, toes up through the swing (clearing the nosing), then flat (ascent) / toe first (descent)
        const mid = up ? -4 : level ? 0 : 18;
        const pitch = u < 0.42 ? lerp(shape.push, mid, ss(u / 0.42)) : lerp(mid, shape.land, ss((u - 0.42) / 0.5));
        return { ankle, q: footQuat(pitch), planted: false, level: lerp(prev.y, w.hold.y, u), swingU: u, pitch };
      }
      prev = w.hold;
      tOn = w.t1;
    }
    const land = shape.land * (1 - ss((t - tOn) / (P * 0.24)));
    const a = ankleFrom({ x: prev.x, z: prev.z, yaw: 0 }, land);
    return { ankle: a.pos.add(V(0, prev.y, 0)), q: a.q, planted: true, level: prev.y, swingU: 0, pitch: land, hold: prev };
  };
  // swing clearance: the sole (heel, ball, toe) kept CLEAR above the treads and nosings under it
  const sole = [FOOT_HEEL, [0, FOOT_HEEL[1], 0.06], [0, FOOT_TOE[1], 0.12], FOOT_TOE] as [number, number, number][];
  const feet = times.map((t) => ({ l: footAt('l', t), r: footAt('r', t) }));
  for (const s of ['l', 'r'] as const) {
    const raise = feet.map((f) => {
      const ft = f[s];
      if (ft.planted) return 0;
      let d = 0;
      for (const c of sole) {
        const p = V(...c).applyQuaternion(ft.q).add(ft.ankle);
        // the tread under the point and just ahead of it (the riser the toe moves toward)
        const h = Math.max(g.heightAt(p.x, p.z), g.heightAt(p.x, p.z + 0.02), g.heightAt(p.x, p.z - 0.01));
        // (the clearance closes to 0 as the foot comes down onto its own tread)
        d = Math.max(d, h + CLEAR * Math.min(1, ft.swingU / 0.15, (1 - ft.swingU) / 0.25) - p.y);
      }
      return Math.max(0, d);
    });
    // spread the raise over its neighbours so the path stays smooth, never below what is needed
    const dil = raise.map((_, i) => Math.max(...raise.slice(Math.max(0, i - 3), i + 4)));
    const sm = smooth(dil, 2);
    feet.forEach((f, i) => { if (!f[s].planted) f[s].ankle.y += Math.max(raise[i], sm[i] * ss((1 - f[s].swingU) / 0.2)); });
  }
  // the pelvis: one riser per step (the lower of the two feet's levels, the swing foot's interpolated), the middle of
  // the feet, swayed over the stance foot; smoothed
  const sig = (P * 0.22) / FRAME_MS;
  const Lr = feet.map((f) => Math.min(f.l.level, f.r.level));
  const zr = feet.map((f) => (f.l.ankle.z + f.r.ankle.z) / 2 + (down ? -0.03 : 0.02));
  const xr = feet.map((f) => {
    const mid = (f.l.ankle.x + f.r.ankle.x) / 2;
    const st = !f.l.planted ? f.r : !f.r.planted ? f.l : undefined;
    const u = !f.l.planted ? f.l.swingU : !f.r.planted ? f.r.swingU : 0;
    return st ? mid + 0.28 * (st.ankle.x - mid) * Math.sin(Math.PI * u) : mid;
  });
  const L = smooth(Lr, sig), PZ = smooth(zr, sig), PX = smooth(xr, sig * 0.8);
  // the pelvis starts where the start pose has it (its x / z over the feet) and blends into the stair path
  const px0 = f0.pos.hips.x, pz0 = f0.pos.hips.z;
  const spreadRef = 0.5;
  const trunkOf = (j: JointPose, lean: number, twist: number) => {
    j.hips = [0.5 * lean, twist, 0];
    j.spine = [0.3 * lean, -0.55 * twist, 0];
    j.chest = [0.2 * lean, -0.45 * twist, 0];
  };
  const rootY: number[] = [];
  const roots: { x: number; z: number }[] = [];
  const yMaxAll: number[] = [];
  const bodies: JointPose[] = [];
  for (let i = 0; i < nF; i++) {
    const t = times[i];
    const e = env(t);
    const f = feet[i];
    const spread = (f.l.ankle.z - f.r.ankle.z) / spreadRef;
    const j = { ...rest } as JointPose;
    trunkOf(j, shape.lean * e, -4 * spread * e);
    const x = lerp(px0, PX[i], ss(t / 500)), z = lerp(pz0, PZ[i], ss(t / 500));
    // (from the start pose's own height, a crouch say, to standing)
    const yNom = lerp(g0, gRest, ss(t / 600)) + L[i] - shape.dip * e;
    // the planted legs must reach their feet
    let yMax = Infinity;
    const fk0 = fkFull(j, { x, y: 0, z, yaw: 0 });
    for (const s of ['l', 'r'] as const) {
      const ft = f[s];
      if (!ft.planted) continue;
      const hp = fk0.pos[`${s}_hip`];
      const horiz = Math.hypot(hp.x - ft.ankle.x, hp.z - ft.ankle.z);
      yMax = Math.min(yMax, ft.ankle.y - hp.y + Math.sqrt(Math.max(0, LEG_MAX * LEG_MAX * 0.985 - horiz * horiz)));
    }
    rootY.push(Math.min(yNom, yMax));
    yMaxAll.push(yMax);
    roots.push({ x, z });
    bodies.push(j);
  }
  const Ys = smooth(rootY, 1.5).map((y, i) => Math.min(y, yMaxAll[i]));
  // the pose per frame
  const keys: StairKey[] = [];
  const beatMs = new Map<number, [number, number]>();
  // beat windows: pre beats, the climb shared out between the climbing beats, the post beats
  {
    let tb = 0;
    pre.forEach((b, i) => { beatMs.set(b.beatIndex, [tb, tb + preMs[i]]); tb += preMs[i]; });
    const cl = climbBeats.length ? climbBeats : [];
    const climbEndAll = climbEnd + settle + (post.length ? 0 : 350);
    const wts = cl.map((b) => Math.max(400, b.budgetMs ?? 2000));
    const tot = wts.reduce((a, b) => a + b, 0) || 1;
    cl.forEach((b, i) => { const d = ((climbEndAll - tb) * wts[i]) / tot; beatMs.set(b.beatIndex, [Math.round(tb), Math.round(tb + d)]); tb += d; });
    tb = climbEndAll;
    post.forEach((b, i) => { beatMs.set(b.beatIndex, [Math.round(tb), Math.round(tb + postMs[i])]); tb += postMs[i]; });
  }
  const beatAt = (t: number) => {
    let bi = run.beats[0].beatIndex;
    for (const b of run.beats) { const w = beatMs.get(b.beatIndex); if (w && t >= w[0]) bi = b.beatIndex; }
    return bi;
  };
  for (let i = 0; i < nF; i++) {
    const t = times[i];
    const e = env(t);
    const f = feet[i];
    const j = bodies[i];
    const root = { x: roots[i].x, y: Ys[i], z: roots[i].z, yaw: 0 };
    // breathing while standing still
    const still = 1 - e;
    if (still > 0.01) j.chest = [j.chest[0] - still * 0.9 * Math.sin((2 * Math.PI * t) / 3800), j.chest[1], j.chest[2]];
    for (const s of ['l', 'r'] as const) {
      solveLeg(j, root, s, f[s].ankle, f[s].q);
      // a planted foot whose shin is past the ankle's dorsiflexion (a descent's stance knee bent far forward) comes up
      // onto its ball, pivoting about the toe (it stays on the tread)
      const ft = f[s], h = ft.hold, an = `${s}_ankle` as JointName;
      if (ft.planted && h) {
        let pitch = ft.pitch;
        for (let it = 0; it < 12 && j[an][0] < JOINT_LIMITS[an][0][0] + 2; it++) {
          pitch += 3;
          const a = ankleFrom({ x: h.x, z: h.z, yaw: 0 }, pitch);
          solveLeg(j, root, s, a.pos.add(V(0, h.y, 0)), a.q);
        }
      } else if (!ft.planted) {
        // a swing foot the ankle's range turned (toes down past the plan): lifted until its sole clears again
        for (let it = 0; it < 4; it++) {
          const fk = fkFull(j, root);
          let d = 0;
          for (const c of sole) {
            const p = V(...c).applyQuaternion(fk.rot[an]).add(fk.pos[an]);
            d = Math.max(d, g.heightAt(p.x, p.z) + CLEAR * 0.6 * Math.min(1, ft.swingU / 0.15, (1 - ft.swingU) / 0.25) - p.y);
          }
          if (d < 0.002) break;
          ft.ankle.y += d;
          solveLeg(j, root, s, ft.ankle, ft.q);
        }
      }
    }
    // the arms swing in opposition to the legs (a run's arms bent and driving)
    const spread = clamp01(Math.abs((f.l.ankle.z - f.r.ankle.z) / spreadRef)) * Math.sign(f.l.ankle.z - f.r.ankle.z);
    const add = (n: JointName, v: [number, number, number]) => { j[n] = [j[n][0] + v[0], j[n][1] + v[1], j[n][2] + v[2]]; };
    add('l_shoulder', [shape.arm * spread * e, 0, 0]);
    add('r_shoulder', [-shape.arm * spread * e, 0, 0]);
    add('l_elbow', [-(shape.elbow + 10 * Math.max(0, -spread)) * e, 0, 0]);
    add('r_elbow', [-(shape.elbow + 10 * Math.max(0, spread)) * e, 0, 0]);
    // the gaze: on the steps ~1.3 m ahead (a descent looks further down), ahead once at the end
    const fk1 = fkFull(j, root);
    const hz = fk1.pos.head.z;
    const ahead = down ? 1.05 : 1.35;
    const gz = hz + ahead;
    const tgtOn = V(0, g.heightAt(0, gz) + 0.05, gz);
    const tgtAhead = V(0, fk1.pos.head.y - 0.05, hz + 3);
    // (on the flight from the start: up at it from its foot, down it from the top)
    const look = ss(t / 700) * (1 - ss((t - climbEnd) / settle));
    const tgt = tgtAhead.clone().lerp(tgtOn, look);
    const lk = lookAt(j, root, tgt);
    j.neck = lk.neck; j.head = lk.head;
    // the upper body blends in from the pose the run starts from
    const w = ss(t / 450);
    if (w < 1) for (const n of UPPER) j[n] = slerpEuler(inp.from[n], j[n], w);
    for (const n of JOINTS) j[n] = innerClamp(n, j[n]);
    const moving = t > T0 - 250 && t < climbEnd + settle;
    keys.push({ tMs: t, joints: j, offset: { x: root.x, z: root.z }, y: root.y, beatIndex: beatAt(t), kind: moving ? 'pose' : 'hold' });
  }
  return { keys, durationMs: dur, geom: g, beatMs, steps: steps.map((s) => ({ foot: s.foot, t0: s.t0, t1: s.t1, hold: s.hold })), climbMs: [steps[0].t0, climbEnd] };
}

// ---------- the ladder ----------
/**
 * Climbing a ladder (props.ts LADDER: rungs every 30 cm, leaning back 15 deg): the hands grasp rungs in front of the
 * face, the feet stand on rungs, and the climber goes up a rung at a time with the diagonal pattern (right hand with
 * left foot, then the other pair), the hips kept close to the ladder. Solved per frame like the stairs.
 */
function ladderRoutine(inp: StairInput): StairRoutine {
  const { run, rest } = inp;
  const tempo = run.beats.find((b) => b.role === 'climb')?.tempo ?? 'normal';
  const P = Math.round(820 * (TEMPO_K[tempo] ?? 1));
  const rung = LADDER.rung, lean = LADDER.lean * DEG;
  const g0 = groundOffset(inp.from, ZERO);
  const f0 = fkFull(inp.from, { ...ZERO, y: g0 });
  // the ladder's foot (its bottom rail ends) 0.3 m ahead of the ankles: a rung at height y is at z = zl + y tan(lean)
  const zl = 0.32;
  const rungZ = (y: number) => zl + y * Math.tan(lean);
  const g: StairGeom = { kind: 'ladder', n: run.n, origin: { x: 0, z: zl, yaw: 0 }, y0: 0, heightAt: () => 0 };
  const lead: 'l' | 'r' = (inp.seed ?? 0) % 2 ? 'l' : 'r';
  const other = (s: 'l' | 'r'): 'l' | 'r' => (s === 'l' ? 'r' : 'l');
  const post = run.beats.filter((b) => b.role === 'post');
  const pre = run.beats.filter((b) => b.role === 'pre');
  const preMs = pre.map((b) => Math.max(900, Math.min(2500, b.budgetMs ?? 1200)));
  const T0 = preMs.reduce((a, b) => a + b, 0) + 300;
  // moves: first both hands up onto rungs at chest / head height, then foot / hand pairs a rung at a time
  // feet: rung index (0 = the floor); hands: rung index
  const footRung: Record<'l' | 'r', number> = { l: 0, r: 0 };
  const handRung: Record<'l' | 'r', number> = { l: 0, r: 0 };
  type LMove = { limb: 'foot' | 'hand'; side: 'l' | 'r'; from: number; to: number; t0: number; t1: number };
  const moves: LMove[] = [];
  const handStart = Math.round(1.25 / rung); // the first grasp ~1.25 m up (in front of the chest / face)
  let t = T0;
  moves.push({ limb: 'hand', side: lead, from: 0, to: handStart + 1, t0: t, t1: t + 420 }); handRung[lead] = handStart + 1;
  moves.push({ limb: 'hand', side: other(lead), from: 0, to: handStart, t0: t + 180, t1: t + 600 }); handRung[other(lead)] = handStart;
  t += 650;
  const climbTo = run.n;
  let side: 'l' | 'r' = other(lead);
  // each cycle: a foot up one rung (two rungs for the lower foot), then the same-side... diagonal hand up two rungs
  while (Math.max(footRung.l, footRung.r) < climbTo) {
    const f = side;
    const fFrom = footRung[f];
    const fTo = Math.max(footRung.l, footRung.r) + 1;
    // (a longer move, two rungs up off the floor, takes longer)
    const Pm = Math.round(P * (1 + 0.45 * Math.max(0, fTo - fFrom - 1)));
    moves.push({ limb: 'foot', side: f, from: fFrom, to: fTo, t0: t, t1: t + Math.round(Pm * 0.55) });
    footRung[f] = fTo;
    const h = other(f);
    const hTo = Math.max(handRung.l, handRung.r) + 1;
    moves.push({ limb: 'hand', side: h, from: handRung[h], to: hTo, t0: t + Math.round(Pm * 0.45), t1: t + Math.round(Pm * 0.95) });
    handRung[h] = hTo;
    t += Pm;
    side = other(side);
  }
  // the other foot comes up alongside
  const last = side;
  if (footRung[last] < Math.max(footRung.l, footRung.r)) {
    moves.push({ limb: 'foot', side: last, from: footRung[last], to: Math.max(footRung.l, footRung.r), t0: t, t1: t + Math.round(P * 0.55) });
    footRung[last] = Math.max(footRung.l, footRung.r);
    t += P;
  }
  const climbEnd = t;
  const postMs = post.map((b) => Math.max(900, Math.min(2500, b.budgetMs ?? 1200)));
  const dur = climbEnd + 400 + postMs.reduce((a, b) => a + b, 0) + (post.length ? 0 : 500);
  const nF = Math.ceil(dur / FRAME_MS) + 1;
  const times = Array.from({ length: nF }, (_, i) => Math.min(dur, Math.round(i * FRAME_MS)));
  const xOf = (s: 'l' | 'r') => f0.pos[`${s}_ankle`].x;
  const startFoot = (s: 'l' | 'r') => f0.pos[`${s}_ankle`].clone();
  // a foot on rung k: the ball of the foot on the rung (the ankle behind and above it), the sole level
  const footOn = (s: 'l' | 'r', k: number): { pos: Vector3; pitch: number } => {
    if (k === 0) return { pos: startFoot(s), pitch: 0 };
    const y = k * rung;
    return { pos: V(Math.sign(xOf(s)) * 0.12, y + 0.016 + 0.08, rungZ(y) - 0.11), pitch: 0 };
  };
  const handOn = (s: 'l' | 'r', k: number): Vector3 => { const y = k * rung; return V((s === 'l' ? 1 : -1) * 0.19, y, rungZ(y) - 0.01); };
  const limbAt = (limb: 'foot' | 'hand', s: 'l' | 'r', tt: number): { pos: Vector3; u: number; k: number; moving: boolean } | undefined => {
    const ms = moves.filter((m) => m.limb === limb && m.side === s);
    let k = 0;
    for (const m of ms) {
      if (tt < m.t0) break;
      if (tt < m.t1) {
        const u = (tt - m.t0) / (m.t1 - m.t0);
        if (limb === 'foot') {
          const A = footOn(s, m.from).pos, B = footOn(s, m.to).pos;
          // back off the rung, up, and onto the next (the toes clear the rung)
          const p = A.clone().lerp(B, ss(u));
          p.z -= 0.08 * Math.sin(Math.PI * u);
          p.y += 0.04 * Math.sin(Math.PI * u);
          return { pos: p, u, k: m.to, moving: true };
        }
        const A = m.from === 0 ? undefined : handOn(s, m.from), B = handOn(s, m.to);
        if (!A) return { pos: B, u: ss(u), k: m.to, moving: true };
        const p = A.clone().lerp(B, ss(u));
        p.z -= 0.07 * Math.sin(Math.PI * u);
        return { pos: p, u, k: m.to, moving: true };
      }
      k = m.to;
    }
    if (limb === 'foot') return { pos: footOn(s, k).pos, u: 1, k, moving: false };
    return k === 0 ? undefined : { pos: handOn(s, k), u: 1, k, moving: false };
  };
  const keys: StairKey[] = [];
  const beatMs = new Map<number, [number, number]>();
  const climbBeats = run.beats.filter((b) => b.role === 'climb');
  {
    let tb = 0;
    pre.forEach((b, i) => { beatMs.set(b.beatIndex, [tb, tb + preMs[i]]); tb += preMs[i]; });
    const ce = climbEnd + 400 + (post.length ? 0 : 500);
    const wts = climbBeats.map((b) => Math.max(400, b.budgetMs ?? 2000));
    const tot = wts.reduce((a, b) => a + b, 0) || 1;
    const ce0 = tb;
    climbBeats.forEach((b, i) => { const d = ((ce - ce0) * wts[i]) / tot; beatMs.set(b.beatIndex, [Math.round(tb), Math.round(tb + d)]); tb += d; });
    tb = ce;
    post.forEach((b, i) => { beatMs.set(b.beatIndex, [Math.round(tb), Math.round(tb + postMs[i])]); tb += postMs[i]; });
  }
  const beatAt = (tt: number) => {
    let bi = run.beats[0].beatIndex;
    for (const b of run.beats) { const w = beatMs.get(b.beatIndex); if (w && tt >= w[0]) bi = b.beatIndex; }
    return bi;
  };
  // the pelvis: over the feet, ~0.25 m behind the rails, at the height the lower foot's leg allows (knees bent)
  const pelvisRaw = times.map((tt) => {
    const fl = limbAt('foot', 'l', tt)!, fr = limbAt('foot', 'r', tt)!;
    // the body stands up on the higher foot (the moving foot's own path: the support rises continuously), as far
    // as the lower leg reaches (below)
    return { y: Math.max(fl.pos.y, fr.pos.y) - 0.1 * ss((tt - T0) / 600), x: (fl.pos.x + fr.pos.x) / 2 };
  });
  const PY = smooth(pelvisRaw.map((p) => p.y), 6);
  const PXs = smooth(pelvisRaw.map((p) => p.x), 6);
  const trunkJ = (tt: number) => {
    const on = ss((tt - T0) / 600);
    const j = { ...rest } as JointPose;
    // the trunk upright to slightly forward, close to the ladder
    j.hips = [6 * on, 0, 0]; j.spine = [2 * on, 0, 0]; j.chest = [0, 0, 0];
    return j;
  };
  const footQ = (ft: { moving: boolean; u: number }) => footQuat(ft.moving ? -10 * Math.sin(Math.PI * ft.u) : 0);
  // pass 1: the nominal pelvis (over the feet, ~0.3 m behind the rails at hip height), the planted legs' reach and
  // how far a knee would come through the ladder's plane
  const nom = times.map((tt, i) => {
    const on = ss((tt - T0) / 600);
    const fy = PY[i];
    const root = { x: lerp(f0.pos.hips.x, PXs[i], on), y: g0 + fy - (startFoot('l').y - 0.08) - 0.08 - 0.06 * on, z: lerp(f0.pos.hips.z, rungZ(fy + 0.9) - 0.3, on), yaw: 0 };
    const j = trunkJ(tt);
    const fk0 = fkFull(j, root);
    let yMax = Infinity;
    // (both legs, the moving one too: its path rises, so the limit it sets lets the body up continuously)
    for (const s of ['l', 'r'] as const) {
      const ft = limbAt('foot', s, tt)!;
      const hp = fk0.pos[`${s}_hip`];
      const horiz = Math.hypot(hp.x - ft.pos.x, hp.z - ft.pos.z);
      yMax = Math.min(yMax, ft.pos.y - hp.y + root.y + Math.sqrt(Math.max(0, LEG_MAX * LEG_MAX * 0.97 - horiz * horiz)));
    }
    root.y = Math.min(root.y, yMax);
    for (const s of ['l', 'r'] as const) { const ft = limbAt('foot', s, tt)!; solveLeg(j, root, s, ft.pos, footQ(ft)); }
    const f = fkFull(j, root);
    let viol = 0;
    for (const s of ['l', 'r'] as const) { const kn = f.pos[`${s}_knee`]; viol = Math.max(viol, kn.z - (rungZ(kn.y) - 0.07)); }
    return { root, yMax, viol: on * viol };
  });
  const Ys = smooth(nom.map((n) => n.root.y), 4).map((y, i) => Math.min(y, nom[i].yMax));
  const back = nom.map((n) => n.viol);
  const backD = smooth(back.map((_, i) => Math.max(0, ...back.slice(Math.max(0, i - 9), i + 10))), 3);
  for (let i = 0; i < nF; i++) {
    const tt = times[i];
    const j = trunkJ(tt);
    const root = { ...nom[i].root, y: Ys[i], z: nom[i].root.z - backD[i] };
    const y = root.y;
    for (const s of ['l', 'r'] as const) {
      const ft = limbAt('foot', s, tt)!;
      solveLeg(j, root, s, ft.pos, footQ(ft));
    }
    // hands: on their rungs (or reaching up to the first ones)
    for (const s of ['l', 'r'] as const) {
      const h = limbAt('hand', s, tt);
      if (!h) continue;
      const f = fkFull(j, root);
      const k = s === 'l' ? 1 : -1;
      let p = h.pos;
      if (h.moving && h.k === handStart + (s === lead ? 1 : 0) && h.u < 1) {
        // the first reach: from the hanging hand up to the rung
        const hang = f.pos[`${s}_wrist`].clone();
        p = hang.lerp(h.pos, h.u);
      }
      const arm = solveArmTo(j, root, s, p);
      for (const n of ARMS) if (n.startsWith(s) && arm[n]) j[n] = arm[n] as Euler;
    }
    // the head: up at the next rung the hand goes to, a glance down at a foot now and then
    const f1 = fkFull(j, root);
    const tgt = V(0, f1.pos.head.y + 0.35, rungZ(f1.pos.head.y + 0.35));
    // at the top: a look over the shoulder, down at the ground left behind, and back to the ladder
    if (tt > climbEnd + 300) {
      const u = (tt - climbEnd - 300) / 2600;
      const a = Math.sin(Math.PI * clamp01(u)) * (u < 1 ? 1 : 0);
      const side = Math.sin(2 * Math.PI * clamp01(u)) >= 0 ? 1 : -1;
      tgt.lerp(V(side * 1.6, root.y - 0.4, f1.pos.head.z - 0.6), 0.85 * a);
    }
    const lk = lookAt(j, root, tgt);
    j.neck = lk.neck; j.head = lk.head;
    const w = ss(tt / 400);
    if (w < 1) for (const n of UPPER) j[n] = slerpEuler(inp.from[n], j[n], w);
    for (const n of JOINTS) j[n] = innerClamp(n, j[n]);
    keys.push({ tMs: tt, joints: j, offset: { x: root.x, z: root.z }, y, beatIndex: beatAt(tt), kind: tt < climbEnd + 200 ? 'pose' : 'hold' });
  }
  const steps = moves.filter((m) => m.limb === 'foot').map((m) => ({ foot: m.side, t0: m.t0, t1: m.t1, hold: { x: 0, z: rungZ(m.to * rung), y: m.to * rung } }));
  return { keys, durationMs: dur, geom: g, beatMs, steps, climbMs: [T0, climbEnd] };
}

/** An arm onto a rung: the palm on it from above-behind, the fingers over it (floorreach.solveArm, one swivel). */
function solveArmTo(j: JointPose, root: typeof ZERO, s: 'l' | 'r', target: Vector3): Partial<JointPose> {
  const k = s === 'l' ? 1 : -1;
  const t: HandTarget = { side: s, point: target, at: 'palm', fingers: V(-k * 0.15, 0.35, 0.92).normalize(), palm: V(0, -0.3, 1).normalize() };
  return solveArm(j, root, t, [0]).arm as Partial<JointPose>;
}
